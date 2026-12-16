//! Native filesystem watching. The watcher is an early-notification hint
//! only; save correctness is always settled by the fingerprint double-compare
//! in `documents` — a dropped event must never cause a silent overwrite.

use std::collections::{HashMap, HashSet};
use std::path::{Component, Path, PathBuf};
use std::sync::mpsc::{channel, Receiver};
use std::sync::{Arc, Mutex, RwLock};
use std::time::{Duration, Instant};

use notify::{RecursiveMode, Watcher};
use tauri::{AppHandle, Emitter, Manager};

// Mirrors the event name in apps/desktop/src/desktopServices.ts listenWorkspaceChange.
pub const WORKSPACE_CHANGED_EVENT: &str = "workspace-changed";

/// Coalescing window: bursts (git checkout, builds) arrive as one event.
const DEBOUNCE_MS: u64 = 300;
/// Upper bound on paths per emitted event; extras are dropped after the wait.
const MAX_EVENT_PATHS: usize = 200;
/// Guard for the watch-set command input.
pub const MAX_WATCHED_PATHS: usize = 64;

#[derive(Default)]
struct WatcherState {
    watcher: Option<notify::RecommendedWatcher>,
    watched: Vec<PathBuf>,
    watched_snapshot: Arc<RwLock<Vec<PathBuf>>>,
    sets: PureWatchSets,
}

/// Pure per-window watch-set bookkeeping. The OS watcher never sees windows;
/// it tracks the union of these sets, so a second window opening a folder
/// extends watching instead of replacing the first window's watches.
#[derive(Default)]
pub struct PureWatchSets {
    per_window: HashMap<String, Vec<PathBuf>>,
}

impl PureWatchSets {
    /// Replace one window's set. Oversize input is clamped to
    /// `MAX_WATCHED_PATHS` defensively; the command boundary rejects it
    /// before this runs, and the cap is per window because every invoke
    /// carries exactly one window's paths.
    pub fn set(&mut self, window: &str, paths: Vec<PathBuf>) {
        let mut paths = paths;
        paths.truncate(MAX_WATCHED_PATHS);
        self.per_window.insert(window.to_string(), paths);
    }

    /// Remove a destroyed window's set entirely.
    pub fn drop_window(&mut self, window: &str) {
        self.per_window.remove(window);
    }

    /// Sorted, deduplicated union of every window's set: exactly what the OS
    /// watcher must be watching right now.
    pub fn union(&self) -> Vec<PathBuf> {
        let mut all: Vec<PathBuf> = self.per_window.values().flatten().cloned().collect();
        all.sort();
        all.dedup();
        all
    }

    /// Routes a coalesced batch of changed paths to only the windows whose
    /// watched set covers each path (component-wise prefix match so `/notes-2`
    /// never leaks into a window watching `/notes`).
    pub fn deliveries_for(&self, batch: &[PathBuf]) -> Vec<(String, Vec<String>)> {
        let mut out = Vec::new();
        for (window, watched) in &self.per_window {
            let mut seen = HashSet::new();
            let paths: Vec<String> = batch
                .iter()
                .filter(|path| {
                    watched
                        .iter()
                        .any(|root| path.starts_with(root) || root.starts_with(path))
                })
                .filter_map(|path| {
                    let text = path.to_string_lossy().into_owned();
                    if seen.insert(text.clone()) {
                        Some(text)
                    } else {
                        None
                    }
                })
                .collect();
            if !paths.is_empty() {
                out.push((window.clone(), paths));
            }
        }
        out
    }
}

pub fn install(app: &AppHandle) {
    app.manage(Mutex::new(WatcherState::default()));
}

/// Pure watch-set diff so the transition stays unit-testable.
pub fn diff_watches(current: &[PathBuf], next: &[PathBuf]) -> (Vec<PathBuf>, Vec<PathBuf>) {
    let to_unwatch = current
        .iter()
        .filter(|path| !next.contains(path))
        .cloned()
        .collect();
    let to_watch = next
        .iter()
        .filter(|path| !current.contains(path))
        .cloned()
        .collect();
    (to_unwatch, to_watch)
}

fn spawn_event_loop(app: AppHandle, receiver: Receiver<PathBuf>) {
    std::thread::spawn(move || loop {
        let first = match receiver.recv() {
            Ok(path) => path,
            Err(_) => return,
        };
        let mut batch = vec![first];
        let deadline = Instant::now() + Duration::from_millis(DEBOUNCE_MS);
        while let Ok(path) =
            receiver.recv_timeout(deadline.saturating_duration_since(Instant::now()))
        {
            if batch.len() < MAX_EVENT_PATHS {
                batch.push(path);
            }
        }
        let deliveries = {
            let state_guard = app.state::<Mutex<WatcherState>>();
            let Ok(state) = state_guard.lock() else {
                continue;
            };
            state.sets.deliveries_for(&batch)
        };
        for (label, paths) in deliveries {
            let _ = app.emit_to(&label, WORKSPACE_CHANGED_EVENT, paths);
        }
    });
}

/// Replace one window's watched path set; the OS watcher is reconciled to the
/// union of all windows' sets. Paths must already be canonical. Creating the
/// OS watcher and the debounce thread happens lazily on first use.
pub fn set_watched_paths(
    app: &AppHandle,
    window_label: &str,
    paths: &[PathBuf],
) -> Result<(), String> {
    let state_guard = app.state::<Mutex<WatcherState>>();
    let mut state = state_guard.lock().map_err(|e| e.to_string())?;
    state.sets.set(window_label, paths.to_vec());
    // The caller only needs the outcome; the target union a failure carries is
    // `drop_window_watches`' business, where it is the logged diagnostic.
    apply_union(app, &mut state).map_err(|(e, _)| e).map(|_| ())
}

/// Remove a destroyed window's set and reconcile off the main thread: a watch
/// is released only when no surviving window still needs it. Best-effort like
/// every watcher path — a failed reconcile is logged, never fatal to teardown.
pub fn drop_window_watches(app: &AppHandle, label: &str) {
    let app = app.clone();
    let label = label.to_string();
    tauri::async_runtime::spawn_blocking(move || {
        drop_window_watches_blocking(&app, &label);
    });
}

fn drop_window_watches_blocking(app: &AppHandle, label: &str) {
    let state_guard = app.state::<Mutex<WatcherState>>();
    let mut state = match state_guard.lock() {
        Ok(state) => state,
        Err(_) => return,
    };
    state.sets.drop_window(label);
    if state.watcher.is_none() {
        // The watcher is created lazily on first use, so no OS watches exist
        // to reconcile; syncing the bookkeeping is enough on a destroy path.
        let union = state.sets.union();
        *state
            .watched_snapshot
            .write()
            .unwrap_or_else(|e| e.into_inner()) = union.clone();
        state.watched = union;
        return;
    }
    if let Err((e, target)) = apply_union(app, &mut state) {
        // Log the *target* union, not `state.watched`: a failed reconcile
        // returns before assigning, so `state.watched` is the previous set — it
        // still holds the just-dropped window's paths and omits exactly the
        // paths this reconcile failed to add. The field is therefore the
        // desired watch set at the time of failure; the error names what failed.
        let fields = crate::logging::paths_field(&target);
        log::warn!("failed to reconcile watches after dropping window {label}: {e} {fields}");
    }
}

fn is_ignored_watch_component(name: &str) -> bool {
    name == ".git"
        || name == "node_modules"
        || name == "target"
        || name.starts_with(".tmp")
        || name.starts_with(".omd-save-")
        || name.starts_with(".omd-rename-")
        || name.starts_with('.')
}

fn is_dir_event(path: &Path, kind: notify::EventKind) -> bool {
    if matches!(
        kind,
        notify::EventKind::Create(notify::event::CreateKind::Folder)
            | notify::EventKind::Remove(notify::event::RemoveKind::Folder)
    ) {
        return true;
    }
    if path.is_dir() {
        return true;
    }
    // Deleted/renamed directories no longer exist on disk and often arrive as
    // `Remove(Any)` or `Modify(Name(_))`; keep extensionless non-file events.
    path.extension().is_none()
        && !matches!(
            kind,
            notify::EventKind::Create(notify::event::CreateKind::File)
                | notify::EventKind::Remove(notify::event::RemoveKind::File)
                | notify::EventKind::Modify(notify::event::ModifyKind::Data(_))
                | notify::EventKind::Modify(notify::event::ModifyKind::Metadata(_))
        )
}

/// Returns whether a raw `notify` event path should enter the debouncer.
/// Drops VCS, dependency, build, staging, and hidden paths inside watched
/// directories while keeping explicitly watched standalone files, directory
/// mutations, and Markdown files flowing.
pub fn should_forward_path(path: &Path, kind: notify::EventKind, watched: &[PathBuf]) -> bool {
    if watched.iter().any(|root| root == path) {
        return true;
    }
    let components_to_check = watched
        .iter()
        .filter_map(|root| path.strip_prefix(root).ok())
        .min_by_key(|rel| rel.components().count())
        .unwrap_or(path);
    for component in components_to_check.components() {
        if let Component::Normal(segment) = component {
            if is_ignored_watch_component(&segment.to_string_lossy()) {
                return false;
            }
        }
    }
    crate::auth_scope::has_markdown_extension(path) || is_dir_event(path, kind)
}

/// Reconcile the OS watcher to the union of all window sets via the pure
/// diff, then record that union as watched.
///
/// The failure carries the target union as well as the error: `state.watched`
/// is only advanced on full success, so on failure it is the previous set and
/// cannot answer "what was this reconcile trying to sync?".
fn apply_union(
    app: &AppHandle,
    state: &mut WatcherState,
) -> Result<Vec<PathBuf>, (String, Vec<PathBuf>)> {
    let union = state.sets.union();

    if state.watcher.is_none() {
        let (sender, receiver) = channel();
        let watched_snapshot = Arc::clone(&state.watched_snapshot);
        let watcher =
            notify::recommended_watcher(move |result: Result<notify::Event, notify::Error>| {
                if let Ok(event) = result {
                    let kind = event.kind;
                    let Ok(watched) = watched_snapshot.read() else {
                        return;
                    };
                    for path in event.paths {
                        if should_forward_path(&path, kind, &watched) {
                            let _ = sender.send(path);
                        }
                    }
                }
            })
            .map_err(|e| (e.to_string(), union.clone()))?;
        spawn_event_loop(app.clone(), receiver);
        state.watcher = Some(watcher);
        state.watched = Vec::new();
    }

    *state
        .watched_snapshot
        .write()
        .unwrap_or_else(|e| e.into_inner()) = union.clone();
    let (to_unwatch, to_watch) = diff_watches(&state.watched, &union);
    let watcher = state
        .watcher
        .as_mut()
        .expect("watcher was just created or already present");
    for path in &to_unwatch {
        let _ = watcher.unwatch(path);
    }
    for path in &to_watch {
        watcher
            .watch(path, RecursiveMode::Recursive)
            .map_err(|e| (e.to_string(), union.clone()))?;
    }
    state.watched = union.clone();
    Ok(union)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn p(text: &str) -> PathBuf {
        PathBuf::from(text)
    }

    #[test]
    fn diff_watches_adds_removes_and_keeps_paths() {
        let (unwatch, watch) = diff_watches(&[p("/a"), p("/b")], &[p("/b"), p("/c")]);
        assert_eq!(unwatch, vec![p("/a")]);
        assert_eq!(watch, vec![p("/c")]);
    }

    #[test]
    fn diff_watches_is_noop_for_reordered_sets() {
        let (unwatch, watch) = diff_watches(&[p("/a"), p("/b")], &[p("/b"), p("/a")]);
        assert!(unwatch.is_empty());
        assert!(watch.is_empty());
    }

    #[test]
    fn max_watched_paths_is_bounded() {
        assert_eq!(MAX_WATCHED_PATHS, 64);
    }

    #[test]
    fn union_of_two_windows_keeps_both_sets() {
        let mut state = PureWatchSets::default();
        state.set("main", vec![p("/a")]);
        state.set("editor-2", vec![p("/b")]);
        assert_eq!(state.union(), vec![p("/a"), p("/b")]);
        state.set("main", vec![p("/a"), p("/c")]);
        assert_eq!(state.union(), vec![p("/a"), p("/b"), p("/c")]);
        state.drop_window("editor-2");
        assert_eq!(state.union(), vec![p("/a"), p("/c")]);
    }

    #[test]
    fn shared_path_survives_one_window_dropping_it() {
        let mut state = PureWatchSets::default();
        state.set("main", vec![p("/shared")]);
        state.set("editor-2", vec![p("/shared")]);
        state.drop_window("editor-2");
        assert_eq!(state.union(), vec![p("/shared")]);
    }

    #[test]
    fn set_clamps_each_window_to_the_cap_independently() {
        let mut state = PureWatchSets::default();
        let oversized: Vec<PathBuf> = (0..=MAX_WATCHED_PATHS)
            .map(|i| p(&format!("/w/{i}")))
            .collect();
        state.set("main", oversized);
        state.set("editor-2", vec![p("/b")]);
        // The cap bounds each window's own set; the union is uncapped because
        // the guard is per command input and every invoke is a single window.
        assert_eq!(state.per_window["main"].len(), MAX_WATCHED_PATHS);
        assert_eq!(state.union().len(), MAX_WATCHED_PATHS + 1);
    }

    #[test]
    fn deliveries_route_events_only_to_windows_watching_that_path() {
        let mut state = PureWatchSets::default();
        state.set("main", vec![p("/notes")]);
        state.set("editor-2", vec![p("/notes-2"), p("/solo/doc.md")]);

        let deliveries = state.deliveries_for(&[
            p("/notes/a.md"),
            p("/notes/a.md"),
            p("/notes-2/b.md"),
            p("/solo/doc.md"),
            p("/unrelated/c.md"),
        ]);
        let by_window: HashMap<String, Vec<String>> = deliveries.into_iter().collect();
        assert_eq!(
            by_window.get("main"),
            Some(&vec!["/notes/a.md".to_string()]),
            "/notes-2 must not match /notes"
        );
        assert_eq!(
            by_window.get("editor-2"),
            Some(&vec![
                "/notes-2/b.md".to_string(),
                "/solo/doc.md".to_string(),
            ])
        );
    }

    #[test]
    fn path_filter_drops_vcs_build_staging_and_hidden_paths() {
        let watched = vec![p("/notes")];
        let kind = notify::EventKind::Any;
        for noisy in [
            "/notes/.git/index",
            "/notes/node_modules/pkg/README.md",
            "/notes/target/debug/x",
            "/notes/.omd-save-123.tmp",
            "/notes/.omd-rename-abc",
            "/notes/.tmpA1B2C3",
            "/notes/.hidden/secret.md",
            "/notes/.env",
            "/notes/assets/image.png",
        ] {
            assert!(
                !should_forward_path(Path::new(noisy), kind, &watched),
                "expected noisy path to be dropped: {noisy}"
            );
        }
    }

    #[test]
    fn path_filter_keeps_markdown_subdirs_hidden_workspace_ancestors_and_standalone_files() {
        let watched = vec![
            p("/notes"),
            p("/home/user/.worktrees/ws"),
            p("/solo/standalone.txt"),
            p("/solo/.dotfile.md"),
        ];
        let kind = notify::EventKind::Any;
        for relevant in [
            "/notes/readme.md",
            "/notes/sub/guide.markdown",
            "/notes/sub/component.mdx",
            "/notes/sub",
            "/home/user/.worktrees/ws/doc.md",
            "/solo/standalone.txt",
            "/solo/.dotfile.md",
        ] {
            assert!(
                should_forward_path(Path::new(relevant), kind, &watched),
                "expected path to be kept: {relevant}"
            );
        }
    }

    #[test]
    fn path_filter_keeps_existing_directory_even_with_dots_in_name() {
        let dir = std::env::temp_dir().join(format!("omd-watch-dir-{}", std::process::id()));
        let sub = dir.join("v1.0");
        std::fs::create_dir_all(&sub).unwrap();
        let watched = vec![dir.clone()];

        assert!(should_forward_path(&sub, notify::EventKind::Any, &watched));
        std::fs::remove_dir_all(&dir).ok();
    }
}
