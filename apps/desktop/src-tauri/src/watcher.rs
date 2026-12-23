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
    /// Fast in-memory per-window watch sets and destroyed-window tombstones.
    /// Never held across OS watcher syscalls so `WindowEvent::Destroyed` on
    /// the main thread can synchronously record teardown without blocking.
    /// Lock ordering is always `os` -> `sets` (never `sets` -> `os`).
    sets: Mutex<PureWatchSets>,
    /// Serializes OS watcher creation and `watch`/`unwatch` syscalls off
    /// the main thread.
    os: Mutex<OsWatcherState>,
}

#[derive(Default)]
struct OsWatcherState {
    watcher: Option<notify::RecommendedWatcher>,
    watched: Vec<PathBuf>,
    watched_snapshot: Arc<RwLock<Vec<PathBuf>>>,
}

/// Pure per-window watch-set bookkeeping. The OS watcher never sees windows;
/// it tracks the union of these sets, so a second window opening a folder
/// extends watching instead of replacing the first window's watches.
#[derive(Default)]
pub struct PureWatchSets {
    per_window: HashMap<String, Vec<PathBuf>>,
    closed_windows: HashSet<String>,
}

impl PureWatchSets {
    /// Replace one window's set. Returns `false` and installs nothing if the
    /// window has already been destroyed, closing the race between an in-flight
    /// `watch_paths` task and `WindowEvent::Destroyed`.
    ///
    /// Oversize input is clamped to `MAX_WATCHED_PATHS` defensively; the
    /// command boundary rejects it before this runs, and the cap is per window
    /// because every invoke carries exactly one window's paths.
    pub fn set(&mut self, window: &str, paths: Vec<PathBuf>) -> bool {
        if self.closed_windows.contains(window) {
            return false;
        }
        let mut paths = paths;
        paths.truncate(MAX_WATCHED_PATHS);
        self.per_window.insert(window.to_string(), paths);
        true
    }

    /// Remove a live window's set after its webview reloads, without recording
    /// a destroyed tombstone: the reloaded page may install new watches.
    pub fn clear_window(&mut self, window: &str) {
        self.per_window.remove(window);
    }

    /// Remove a destroyed window's set and record its tombstone so a racing
    /// `watch_paths` cannot re-insert watches for a dead window.
    pub fn drop_window(&mut self, window: &str) {
        self.per_window.remove(window);
        self.closed_windows.insert(window.to_string());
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
                    watched.iter().any(|root| {
                        strip_prefix_normalized(path, root).is_some()
                            || strip_prefix_normalized(root, path).is_some()
                    })
                })
                .filter_map(|path| {
                    let text = crate::auth_scope::display_path_string(path);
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
    app.manage(WatcherState::default());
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
            let state = app.state::<WatcherState>();
            let Ok(sets) = state.sets.lock() else {
                continue;
            };
            sets.deliveries_for(&batch)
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
    let state = app.state::<WatcherState>();
    let accepted = {
        let mut sets = state.sets.lock().map_err(|e| e.to_string())?;
        sets.set(window_label, paths.to_vec())
    };
    if !accepted {
        return Ok(());
    }
    let mut os = state.os.lock().map_err(|e| e.to_string())?;
    // The caller only needs the outcome; the target union a failure carries is
    // `drop_window_watches`' business, where it is the logged diagnostic.
    apply_union(app, &state.sets, &mut os)
        .map_err(|(e, _)| e)
        .map(|_| ())
}

/// Synchronously removes a destroyed window's watch set and tombstones its
/// label before reconciling the OS watcher off the main thread. A late
/// in-flight `watch_paths` therefore cannot re-insert watches for a dead
/// window, and the main thread never blocks on OS `unwatch` syscalls.
pub fn drop_window_watches(app: &AppHandle, label: &str) {
    {
        let state = app.state::<WatcherState>();
        let mut sets = state.sets.lock().unwrap_or_else(|e| e.into_inner());
        sets.drop_window(label);
    }
    let app = app.clone();
    let label = label.to_string();
    tauri::async_runtime::spawn_blocking(move || {
        reconcile_after_window_drop(&app, &label);
    });
}

/// Removes a live window's watch set on webview reload and reconciles the OS
/// watcher off the main thread, leaving the label usable for new watches.
pub fn clear_window_watches(app: &AppHandle, label: &str) {
    let state = app.state::<WatcherState>();
    state
        .sets
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clear_window(label);
    let handle = app.clone();
    let label = label.to_string();
    tauri::async_runtime::spawn_blocking(move || {
        reconcile_after_window_drop(&handle, &label);
    });
}

fn reconcile_after_window_drop(app: &AppHandle, label: &str) {
    let state = app.state::<WatcherState>();
    let mut os = match state.os.lock() {
        Ok(os) => os,
        Err(_) => return,
    };
    if os.watcher.is_none() {
        // The watcher is created lazily on first use, so no OS watches exist
        // to reconcile; syncing the bookkeeping is enough on a destroy path.
        let union = state.sets.lock().unwrap_or_else(|e| e.into_inner()).union();
        *os.watched_snapshot
            .write()
            .unwrap_or_else(|e| e.into_inner()) = union.clone();
        os.watched = union;
        return;
    }
    if let Err((e, target)) = apply_union(app, &state.sets, &mut os) {
        let fields = crate::logging::paths_field(&target);
        log::warn!("failed to reconcile watches after dropping window {label}: {e} {fields}");
    }
}

#[cfg(windows)]
fn os_str_eq_ignore_case(a: &std::ffi::OsStr, b: &std::ffi::OsStr) -> bool {
    if let (Some(sa), Some(sb)) = (a.to_str(), b.to_str()) {
        if sa.is_ascii() && sb.is_ascii() {
            return sa.eq_ignore_ascii_case(sb);
        }
    }
    a.to_string_lossy().to_lowercase() == b.to_string_lossy().to_lowercase()
}

#[cfg(windows)]
fn prefix_matches(a: std::path::Prefix<'_>, b: std::path::Prefix<'_>) -> bool {
    use std::path::Prefix;

    match (a, b) {
        (
            Prefix::VerbatimDisk(d1) | Prefix::Disk(d1),
            Prefix::VerbatimDisk(d2) | Prefix::Disk(d2),
        ) => d1.eq_ignore_ascii_case(&d2),
        (
            Prefix::VerbatimUNC(s1, sh1) | Prefix::UNC(s1, sh1),
            Prefix::VerbatimUNC(s2, sh2) | Prefix::UNC(s2, sh2),
        ) => os_str_eq_ignore_case(s1, s2) && os_str_eq_ignore_case(sh1, sh2),
        (Prefix::Verbatim(s1), Prefix::Verbatim(s2))
        | (Prefix::DeviceNS(s1), Prefix::DeviceNS(s2)) => os_str_eq_ignore_case(s1, s2),
        _ => a == b,
    }
}

fn component_matches(a: Component<'_>, b: Component<'_>) -> bool {
    #[cfg(windows)]
    {
        match (a, b) {
            (Component::Prefix(pa), Component::Prefix(pb)) => prefix_matches(pa.kind(), pb.kind()),
            (Component::Normal(na), Component::Normal(nb)) => os_str_eq_ignore_case(na, nb),
            _ => a == b,
        }
    }
    #[cfg(not(windows))]
    {
        a == b
    }
}

/// Component-wise `strip_prefix` that tolerates Windows `\\?\` verbatim
/// prefixes and case differences between `fs::canonicalize` roots and `notify`
/// event paths.
fn strip_prefix_normalized<'a>(path: &'a Path, root: &Path) -> Option<&'a Path> {
    let mut path_components = path.components();
    for root_component in root.components() {
        let path_component = path_components.next()?;
        if !component_matches(path_component, root_component) {
            return None;
        }
    }
    Some(path_components.as_path())
}

fn paths_equal_normalized(path: &Path, root: &Path) -> bool {
    strip_prefix_normalized(path, root).is_some_and(|rel| rel.as_os_str().is_empty())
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
    use notify::event::{CreateKind, ModifyKind, RemoveKind};
    use notify::EventKind;

    match kind {
        EventKind::Create(CreateKind::Folder) | EventKind::Remove(RemoveKind::Folder) => true,
        // File-only events for non-Markdown files cannot affect the Markdown
        // sidebar tree; reject them before issuing a `stat()` on the notify thread.
        EventKind::Create(CreateKind::File)
        | EventKind::Remove(RemoveKind::File)
        | EventKind::Modify(ModifyKind::Data(_) | ModifyKind::Metadata(_))
        | EventKind::Access(_) => false,
        // Deleted or renamed directories no longer exist on disk and may carry
        // dots in their name (e.g. `v1.0`); forward regardless of extension
        // (hidden and ignored segments were already filtered above).
        EventKind::Remove(RemoveKind::Any | RemoveKind::Other)
        | EventKind::Modify(ModifyKind::Name(_)) => true,
        // Ambiguous events (`Any`, `Other`, `Create(Any|Other)`, `Modify(Any|Other)`):
        // keep extensionless paths without statting, and fall back to `is_dir()`
        // for existing dot-named directories.
        EventKind::Any
        | EventKind::Other
        | EventKind::Create(CreateKind::Any | CreateKind::Other)
        | EventKind::Modify(ModifyKind::Any | ModifyKind::Other) => {
            path.extension().is_none() || path.is_dir()
        }
    }
}

/// Returns whether a raw `notify` event path should enter the debouncer.
/// Drops VCS, dependency, build, staging, and hidden paths inside watched
/// directories while keeping explicitly watched standalone files, directory
/// mutations, and Markdown files flowing.
pub fn should_forward_path(path: &Path, kind: notify::EventKind, watched: &[PathBuf]) -> bool {
    if watched
        .iter()
        .any(|root| paths_equal_normalized(path, root))
    {
        return true;
    }
    let components_to_check = watched
        .iter()
        .filter_map(|root| strip_prefix_normalized(path, root))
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
/// diff, then publish the actually-watched set to `os.watched` and
/// `os.watched_snapshot`.
///
/// The failure carries the desired target union as well as the error so
/// callers can log what this reconcile was trying to sync, while `os.watched`
/// and `os.watched_snapshot` always match what the OS watcher actually holds.
fn apply_union(
    app: &AppHandle,
    sets: &Mutex<PureWatchSets>,
    os: &mut OsWatcherState,
) -> Result<Vec<PathBuf>, (String, Vec<PathBuf>)> {
    let union = sets.lock().unwrap_or_else(|e| e.into_inner()).union();

    if os.watcher.is_none() {
        if union.is_empty() {
            os.watched.clear();
            os.watched_snapshot
                .write()
                .unwrap_or_else(|e| e.into_inner())
                .clear();
            return Ok(union);
        }
        let (sender, receiver) = channel();
        let watched_snapshot = Arc::clone(&os.watched_snapshot);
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
        os.watcher = Some(watcher);
        os.watched = Vec::new();
    }

    let (to_unwatch, to_watch) = diff_watches(&os.watched, &union);
    let watcher = os
        .watcher
        .as_mut()
        .expect("watcher was just created or already present");
    let mut actual_watched = os.watched.clone();
    for path in &to_unwatch {
        let _ = watcher.unwatch(path);
        actual_watched.retain(|existing| existing != path);
    }
    let mut first_error: Option<String> = None;
    for path in &to_watch {
        match watcher.watch(path, RecursiveMode::Recursive) {
            Ok(()) => actual_watched.push(path.clone()),
            Err(error) => {
                if first_error.is_none() {
                    first_error = Some(error.to_string());
                }
            }
        }
    }
    actual_watched.sort();
    actual_watched.dedup();
    os.watched = actual_watched.clone();
    *os.watched_snapshot
        .write()
        .unwrap_or_else(|e| e.into_inner()) = actual_watched;
    if let Some(error) = first_error {
        return Err((error, union));
    }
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

    #[test]
    fn late_set_after_drop_window_is_rejected_and_installs_zero_watches() {
        let mut state = PureWatchSets::default();
        assert!(state.set("editor-2", vec![p("/a")]));
        state.drop_window("editor-2");
        assert!(state.union().is_empty());

        // A racing `watch_paths` arriving after `WindowEvent::Destroyed` must
        // be rejected so dead windows never re-insert OS watches.
        assert!(!state.set("editor-2", vec![p("/a"), p("/b")]));
        assert!(state.union().is_empty());
        assert!(state.deliveries_for(&[p("/a/doc.md")]).is_empty());

        // Other live windows are unaffected.
        assert!(state.set("main", vec![p("/c")]));
        assert_eq!(state.union(), vec![p("/c")]);
    }

    #[test]
    fn clear_window_drops_watches_without_tombstoning_the_label() {
        let mut state = PureWatchSets::default();
        assert!(state.set("editor-2", vec![p("/a")]));
        state.clear_window("editor-2");
        assert!(state.union().is_empty());
        // The reloaded window may install a fresh watch set under the same label.
        assert!(state.set("editor-2", vec![p("/b")]));
        assert_eq!(state.union(), vec![p("/b")]);
    }

    #[test]
    fn path_filter_forwards_deleted_and_renamed_dot_named_directories() {
        use notify::event::{ModifyKind, RemoveKind, RenameMode};
        use notify::EventKind;

        let watched = vec![p("/notes")];
        let dot_dir = Path::new("/notes/v1.0");
        for kind in [
            EventKind::Remove(RemoveKind::Any),
            EventKind::Remove(RemoveKind::Other),
            EventKind::Modify(ModifyKind::Name(RenameMode::From)),
            EventKind::Modify(ModifyKind::Name(RenameMode::To)),
            EventKind::Modify(ModifyKind::Name(RenameMode::Any)),
        ] {
            assert!(
                should_forward_path(dot_dir, kind, &watched),
                "expected dot-named dir event to be forwarded: {kind:?}"
            );
            // Hidden and ignored segments must still be dropped even for delete/rename.
            for ignored in [
                "/notes/.git/v1.0",
                "/notes/node_modules/v1.0",
                "/notes/.hidden/v1.0",
                "/notes/.omd-save-123.tmp",
            ] {
                assert!(
                    !should_forward_path(Path::new(ignored), kind, &watched),
                    "expected ignored path {ignored} to be dropped for {kind:?}"
                );
            }
        }
    }

    #[test]
    fn path_filter_fast_rejects_file_only_non_markdown_events() {
        use notify::event::{
            AccessKind, CreateKind, DataChange, MetadataKind, ModifyKind, RemoveKind,
        };
        use notify::EventKind;

        let dir = std::env::temp_dir().join(format!("omd-watch-fast-{}", std::process::id()));
        let sub = dir.join("subdir");
        std::fs::create_dir_all(&sub).unwrap();
        let watched = vec![dir.clone()];

        for kind in [
            EventKind::Create(CreateKind::File),
            EventKind::Remove(RemoveKind::File),
            EventKind::Modify(ModifyKind::Data(DataChange::Content)),
            EventKind::Modify(ModifyKind::Metadata(MetadataKind::WriteTime)),
            EventKind::Access(AccessKind::Any),
        ] {
            assert!(
                !should_forward_path(&dir.join("image.png"), kind, &watched),
                "expected non-md file event dropped: {kind:?}"
            );
            assert!(
                !should_forward_path(&dir.join("Makefile"), kind, &watched),
                "expected extensionless non-md file event dropped: {kind:?}"
            );
            // Even when the path happens to be an existing directory on disk,
            // file-only EventKinds return false before `path.is_dir()`.
            assert!(
                !should_forward_path(&sub, kind, &watched),
                "file-only event should reject before stat(): {kind:?}"
            );
            // Markdown files still pass regardless of EventKind.
            assert!(
                should_forward_path(&dir.join("note.md"), kind, &watched),
                "expected markdown file event kept: {kind:?}"
            );
        }

        std::fs::remove_dir_all(&dir).ok();
    }

    #[cfg(windows)]
    #[test]
    fn windows_verbatim_and_case_mismatched_roots_strip_hidden_ancestors_and_deliver() {
        use notify::event::{DataChange, ModifyKind};
        use notify::EventKind;

        let canonical_root = p(r"\\?\C:\Users\Dev\.worktrees\ws");
        let standalone = p(r"\\?\C:\Users\Dev\.worktrees\solo.txt");
        let watched = vec![canonical_root.clone(), standalone.clone()];

        let doc_event = Path::new(r"c:\users\dev\.worktrees\ws\doc.md");
        assert!(
            should_forward_path(
                doc_event,
                EventKind::Modify(ModifyKind::Data(DataChange::Content)),
                &watched
            ),
            "Windows non-verbatim, case-mismatched event inside hidden ancestor must forward"
        );
        assert!(
            !should_forward_path(
                Path::new(r"C:\Users\Dev\.worktrees\ws\.git\HEAD"),
                EventKind::Any,
                &watched
            ),
            "hidden segment inside workspace must still be dropped"
        );
        assert!(
            should_forward_path(
                Path::new(r"c:\users\dev\.worktrees\solo.txt"),
                EventKind::Modify(ModifyKind::Data(DataChange::Content)),
                &watched
            ),
            "explicitly watched standalone file must match across verbatim/case differences"
        );

        let mut sets = PureWatchSets::default();
        assert!(sets.set("main", vec![canonical_root]));
        let deliveries = sets.deliveries_for(&[
            doc_event.to_path_buf(),
            p(r"\\?\C:\Users\Dev\.worktrees\ws\verbatim.md"),
            p(r"\\?\UNC\filesrv\share\ws\unc.md"),
            p(r"C:\Users\Dev\.worktrees\ws-other\doc.md"),
        ]);
        assert_eq!(deliveries.len(), 1);
        assert_eq!(deliveries[0].0, "main");
        assert_eq!(
            deliveries[0].1,
            vec![
                doc_event.to_string_lossy().into_owned(),
                r"C:\Users\Dev\.worktrees\ws\verbatim.md".to_string(),
            ]
        );

        let mut unc_sets = PureWatchSets::default();
        assert!(unc_sets.set("unc-win", vec![p(r"\\?\UNC\filesrv\share\ws")]));
        let unc_deliveries = unc_sets.deliveries_for(&[p(r"\\?\UNC\filesrv\share\ws\unc.md")]);
        assert_eq!(
            unc_deliveries,
            vec![(
                "unc-win".to_string(),
                vec![r"\\filesrv\share\ws\unc.md".to_string()]
            )]
        );
    }
}
