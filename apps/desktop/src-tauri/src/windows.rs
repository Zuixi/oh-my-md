//! Multi-window host state: window registry, focus order (MRU), the
//! per-window mirror used by open-file routing, and the per-window
//! pending-open-files queue. Pure core — no Tauri types in the registry
//! itself so behavior is unit-testable on any host.

use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::sync::{LazyLock, Mutex};
use tauri::{Emitter, Manager};

pub use crate::window_bounds::WindowBounds;

/// Label prefix of the offscreen render windows the Windows/Linux exporters
/// build. They host one export document, have no IPC capability, and even
/// less of a session to flush — so they must never take part in editor-window
/// bookkeeping (focus MRU, flush rounds, session shards, menu targeting).
pub const EXPORT_WINDOW_PREFIX: &str = "omd-export-";

/// Editor windows are every window that is not an export render host. Labels
/// are `main` and `editor-N`; anything else the runtime reports is aux.
pub fn is_editor_window_label(label: &str) -> bool {
    !label.starts_with(EXPORT_WINDOW_PREFIX)
}

/// Per-window mirror of what the frontend last flushed. Routing decisions
/// tolerate staleness: the frontend owns tab truth, so a stale mirror at
/// worst opens a duplicate tab (the frontend still dedupes in-window via
/// findTabByPath).
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowMeta {
    pub open_paths: Vec<String>,
    pub folder: Option<String>,
}

/// Labels are `main` (config-declared) and `editor-N` from a counter seeded
/// from the highest restored label, so labels are deterministic across
/// restarts while the counter never collides with live labels.
#[derive(Default)]
pub struct WindowRegistry {
    labels: Vec<String>,
    mru: Vec<String>,
    metas: HashMap<String, WindowMeta>,
    /// Labels reserved on the calling thread for an off-thread `spawn_editor_window`
    /// whose webview has not yet attached. Routing hits these as pending targets so
    /// a multi-file open burst coalesces into one window instead of spawning N.
    pending_creates: HashSet<String>,
    counter: u64,
}

impl WindowRegistry {
    pub fn register(&mut self, label: &str) {
        crate::auth_scope::revive_window(label);
        if self.labels.iter().any(|l| l == label) {
            return;
        }
        if let Some(n) = label
            .strip_prefix("editor-")
            .and_then(|n| n.parse::<u64>().ok())
        {
            self.counter = self.counter.max(n);
        }
        self.labels.push(label.to_string());
        self.mru.insert(0, label.to_string());
    }

    pub fn unregister(&mut self, label: &str) {
        self.labels.retain(|l| l != label);
        self.mru.retain(|l| l != label);
        self.metas.remove(label);
        self.pending_creates.remove(label);
    }

    pub fn note_focused(&mut self, label: &str) {
        if !self.labels.iter().any(|l| l == label) {
            return;
        }
        self.mru.retain(|l| l != label);
        self.mru.insert(0, label.to_string());
    }

    pub fn focused(&self) -> Option<&str> {
        self.mru.first().map(|s| s.as_str())
    }

    pub fn next_label(&self) -> String {
        format!("editor-{}", self.counter + 1)
    }

    /// Atomically reserves a label before `WebviewWindowBuilder::build()` runs.
    /// Concurrent async window creations otherwise read the same `next_label()`
    /// and collide on `"editor-N"`. Rejects an already-registered explicit
    /// label so a duplicate request can never roll back an existing window's
    /// state. Callers must call `rollback_failed_window` on pre-build or
    /// enqueue failures.
    pub fn reserve_label(&mut self, requested: Option<&str>) -> Result<String, String> {
        if let Some(label) = requested {
            if self.labels.iter().any(|l| l == label) {
                return Err(format!("window label already registered: {label}"));
            }
            self.register(label);
            return Ok(label.to_string());
        }
        let label = self.next_label();
        self.register(&label);
        Ok(label)
    }

    /// Reserves a label for an asynchronous off-thread window build and marks
    /// it pending until `build()` attaches the handle (or rolls back on error).
    pub fn reserve_pending_label(&mut self, requested: Option<&str>) -> Result<String, String> {
        let label = self.reserve_label(requested)?;
        self.pending_creates.insert(label.clone());
        Ok(label)
    }

    pub fn clear_pending_create(&mut self, label: &str) {
        self.pending_creates.remove(label);
    }

    pub fn is_pending_create(&self, label: &str) -> bool {
        self.pending_creates.contains(label)
    }

    pub fn set_meta(&mut self, label: &str, meta: WindowMeta) {
        if self.labels.iter().any(|l| l == label) {
            self.metas.insert(label.to_string(), meta);
        }
    }

    pub fn meta(&self, label: &str) -> Option<&WindowMeta> {
        self.metas.get(label)
    }

    /// Test-only introspection; non-test callers use mru_order/window_with_path.
    #[cfg(test)]
    pub fn labels(&self) -> &[String] {
        &self.labels
    }

    /// MRU order, most recently focused first. Read access for open-file
    /// routing: `pick_window` iterates this order so score ties resolve to
    /// the most recently used window.
    pub fn mru_order(&self) -> &[String] {
        &self.mru
    }

    pub fn window_with_path(&self, path: &str) -> Option<&str> {
        self.labels
            .iter()
            .find(|label| {
                self.metas
                    .get(*label)
                    .is_some_and(|m| m.open_paths.iter().any(|p| p == path))
            })
            .map(|s| s.as_str())
    }
}

/// Mirrors the event name in apps/desktop/src/desktopServices.ts listenOpenFile.
pub(crate) const OPEN_FILE_EVENT: &str = "open-file";

fn normalized(path: &str) -> String {
    path.replace('\\', "/")
}

/// Parent directory of a path after `\` → `/` normalization. Owned because
/// the normalization allocates; callers compare via `as_deref`.
fn parent_dir(path: &str) -> Option<String> {
    let n = normalized(path);
    n.rfind('/').map(|i| n[..i].to_string())
}

/// MarkText-style scoring, simplified: exact mirror match, else folder
/// containment (+5) and open-file sibling dirs (+1); ties fall to MRU
/// because iteration follows MRU order and only strictly-greater scores
/// displace the incumbent.
pub fn pick_window<'a>(registry: &'a WindowRegistry, path: &str) -> Option<&'a str> {
    if let Some(existing) = registry.window_with_path(path) {
        return Some(existing);
    }
    let target = normalized(path);
    let target_dir = parent_dir(path);
    let mut best: Option<(&str, i32)> = None;
    for label in registry.mru_order() {
        let Some(meta) = registry.meta(label) else {
            continue;
        };
        let mut score = 0;
        if let Some(folder) = meta.folder.as_deref() {
            let folder = normalized(folder);
            let folder = folder.trim_end_matches('/');
            // Separator boundary: "/docs" must not claim "/docs-extra/x.md".
            if target.starts_with(&format!("{folder}/")) {
                score += 5;
            }
        }
        if let Some(dir) = target_dir.as_deref() {
            score += meta
                .open_paths
                .iter()
                .filter(|p| parent_dir(p).as_deref() == Some(dir))
                .count() as i32;
        }
        if best.is_none_or(|(_, s)| score > s) {
            best = Some((label.as_str(), score));
        }
    }
    best.map(|(label, _)| label)
}

/// Open-file handoff queue, keyed by window label. `HashMap::new` is not a
/// const fn (RandomState seeds at runtime), hence the LazyLock.
const MAX_PENDING_OPEN_FILES: usize = 16;
static PENDING_OPEN_FILES: LazyLock<Mutex<HashMap<String, Vec<String>>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

/// Queues `path` for `label`'s webview. Launch-time and second-instance
/// opens can fire before the webview registered its listener, so paths wait
/// here until drained. Bounded per window and de-duplicated per window, so
/// a burst of repeats cannot evict distinct files.
pub(crate) fn queue_open_file(label: &str, path: &str) {
    let clean = crate::auth_scope::simplify_path_str(path);
    let mut pending = PENDING_OPEN_FILES.lock().unwrap_or_else(|e| e.into_inner());
    let queue = pending.entry(label.to_string()).or_default();
    if !queue.iter().any(|p| p == &clean) && queue.len() < MAX_PENDING_OPEN_FILES {
        queue.push(clean);
    }
}

/// Takes (drains) `label`'s queued open files in FIFO order. A second drain
/// sees nothing; other windows' queues are untouched.
pub(crate) fn take_pending(label: &str) -> Vec<String> {
    PENDING_OPEN_FILES
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .remove(label)
        .unwrap_or_default()
}

/// Drops `label`'s queue outright instead of draining it. Called when a
/// window is destroyed: a window torn down before its webview drained must
/// not leak stale paths into a future window reusing the label.
pub(crate) fn drop_pending(label: &str) {
    PENDING_OPEN_FILES
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .remove(label);
}

/// Mirrors a saved session payload into the registry so open-file routing
/// sees each window's latest open paths/folder without an extra IPC round.
/// Called by the `save_session_state` command after the shard lands.
pub fn update_meta_from_payload(app: &tauri::AppHandle, label: &str, payload_json: &str) {
    let meta = meta_from_payload(payload_json);
    let registry = app.state::<Mutex<WindowRegistry>>();
    registry
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .set_meta(label, meta);
}

/// Pure payload → mirror extraction. The payload is the frontend's
/// `SavedSessionState` JSON (`openPaths`/`folder`/`activePath`); anything
/// malformed or wrong-typed degrades to an empty mirror rather than guessing.
fn meta_from_payload(payload_json: &str) -> WindowMeta {
    let Ok(value) = serde_json::from_str::<serde_json::Value>(payload_json) else {
        return WindowMeta::default();
    };
    WindowMeta {
        open_paths: value
            .get("openPaths")
            .and_then(|paths| paths.as_array())
            .map(|paths| {
                paths
                    .iter()
                    .filter_map(|path| path.as_str().map(crate::auth_scope::simplify_path_str))
                    .collect()
            })
            .unwrap_or_default(),
        folder: value
            .get("folder")
            .and_then(|folder| folder.as_str())
            .map(crate::auth_scope::simplify_path_str),
    }
}

/// Options for creating an editor window. Defaults describe the plain
/// `new-window` case: fresh `editor-N` label, 800x600, no queued files.
#[derive(Debug, Default)]
pub struct CreateWindowOptions {
    /// Restore path only: reuse a label from the session snapshot.
    pub label: Option<String>,
    pub initial_paths: Vec<String>,
    pub bounds: Option<WindowBounds>,
    pub maximized: bool,
    /// `None` reads `settings.json`; `Some(theme)` reuses a pre-resolved
    /// startup theme (`Some(None)` = system, `Some(Some(t))` = light/dark).
    pub(crate) theme: Option<Option<tauri::Theme>>,
}

fn resolve_window_theme(
    override_theme: Option<Option<tauri::Theme>>,
    fallback: impl FnOnce() -> Option<tauri::Theme>,
) -> Option<tauri::Theme> {
    match override_theme {
        Some(theme) => theme,
        None => fallback(),
    }
}

/// Reverts pre-build window side effects (`auth_scope` and pending open queue).
/// Kept separate from `WindowRegistry::unregister` so callers drop the registry
/// mutex before touching other global locks.
fn rollback_window_side_effects(label: &str) {
    crate::auth_scope::revoke_window(label);
    drop_pending(label);
}

fn rollback_failed_window<R: tauri::Runtime>(app: &tauri::AppHandle<R>, label: &str) {
    {
        let registry = app.state::<Mutex<WindowRegistry>>();
        registry
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .unregister(label);
    }
    rollback_window_side_effects(label);
}

/// Authorizes and queues trusted native initial opens for `label` before its
/// webview can mount and drain `take_pending`.
fn prime_trusted_initial_opens(label: &str, initial_paths: &[String]) {
    for path in initial_paths {
        if let Err(error) =
            crate::auth_scope::authorize_document_file(label, std::path::Path::new(path))
        {
            log::warn!("initial open authorization failed: {error}");
        }
        queue_open_file(label, path);
    }
}

/// Builds the native window for an already-reserved `label`. Must not run
/// synchronously inside a WebView2 IPC or Win32 event callback on Windows
/// (wry#583); callers outside `.setup()` run via `spawn_blocking`.
///
/// Off the main thread, `builder.build()` returns once `CreateWindow` is
/// enqueued on the event loop; `rollback_failed_window` therefore handles
/// pre-build and enqueue failures (not asynchronous native creation failures
/// that happen later on the event-loop thread).
fn build_editor_window<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    label: &str,
    opts: &CreateWindowOptions,
) -> tauri::Result<()> {
    app.state::<crate::asset_protocol::AssetTokenRegistry>()
        .revive_window(label);
    let theme = resolve_window_theme(opts.theme, || {
        crate::startup_window_theme(&crate::workspace::get_settings().unwrap_or_default())
    });
    let mut builder =
        tauri::WebviewWindowBuilder::new(app, label, tauri::WebviewUrl::App("index.html".into()))
            .title("oh-my-md")
            .theme(theme);
    // Match `main`'s WebView2 browser flags so secondary windows reuse the same
    // environment: HideCursorWhileTyping keeps the pointer visible in Save-As
    // dialogs, and disabling msWebOOUI/msPdfOOUI/msSmartScreenProtection trims
    // browser UI unnecessary for a local editor (re-verify on Windows before changing).
    #[cfg(target_os = "windows")]
    if let Some(args) = &app.config().app.windows[0].additional_browser_args {
        builder = builder.additional_browser_args(args);
    }
    match opts.bounds {
        // The builder takes logical pixels; `builder_geometry` migrates a
        // legacy physical shard and clamps an offscreen placement first.
        Some(b) => {
            let (x, y, width, height) = crate::window_bounds::builder_geometry(app, b);
            builder = builder.position(x, y).inner_size(width, height);
        }
        None => builder = builder.inner_size(800.0, 600.0),
    }
    builder = builder.maximized(opts.maximized);
    if let Err(error) = builder.build() {
        rollback_failed_window(app, label);
        return Err(error);
    }
    Ok(())
}

/// Creates an editor window, reserving its label and priming any trusted native
/// initial opens before building so the new webview never races `take_pending`.
/// Safe to call directly in `.setup()`; event callbacks must use
/// [`spawn_editor_window`] so Windows never re-enters WebView2/Win32 loops.
pub fn create_editor_window<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    opts: &CreateWindowOptions,
) -> tauri::Result<String> {
    let label = {
        let registry = app.state::<Mutex<WindowRegistry>>();
        let mut guard = registry.lock().unwrap_or_else(|e| e.into_inner());
        guard.reserve_label(opts.label.as_deref()).map_err(|_| {
            tauri::Error::WindowLabelAlreadyExists(opts.label.clone().unwrap_or_default())
        })?
    };
    prime_trusted_initial_opens(&label, &opts.initial_paths);
    build_editor_window(app, &label, opts)?;
    Ok(label)
}

/// Creates an editor window requested by an existing renderer window via IPC.
/// Validates caller authority before reserving a label, copies grants and
/// queues `paths` before `build()`, and rolls back pre-build/enqueue failures.
pub fn create_editor_window_for_caller<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    caller: &str,
    paths: &[String],
) -> Result<String, String> {
    // Pre-validate before reserving so a refused handoff never advances the
    // label counter; `copy_authorized_files_to_window` re-validates atomically
    // in case the caller window was revoked concurrently.
    for path in paths {
        crate::auth_scope::assert_file_or_workspace_authorized(Some(caller), Path::new(path))?;
    }
    let label = {
        let registry = app.state::<Mutex<WindowRegistry>>();
        let mut guard = registry.lock().unwrap_or_else(|e| e.into_inner());
        guard.reserve_label(None)?
    };
    if let Err(error) = crate::auth_scope::copy_authorized_files_to_window(caller, &label, paths) {
        rollback_failed_window(app, &label);
        return Err(error);
    }
    for path in paths {
        queue_open_file(&label, path);
    }
    build_editor_window(app, &label, &CreateWindowOptions::default())
        .map_err(|error| error.to_string())?;
    Ok(label)
}

/// Replays persisted session window shards during `.setup()`, reusing the
/// pre-read `startup_theme` so restored windows skip redundant `settings.json` IO.
pub(crate) fn restore_session_windows(app: &tauri::AppHandle, startup_theme: Option<tauri::Theme>) {
    let session_windows = {
        // Same lock contract as get_session_state: a save's atomic rename must
        // not race this read.
        let lock = app.state::<crate::workspace::SessionFileLock>();
        let _guard = lock.lock();
        crate::workspace::list_session_windows()
    };
    match session_windows {
        Ok(entries) => {
            for entry in &entries {
                if entry.label == "main" {
                    if let Some(window) = app.get_webview_window("main") {
                        if let Some(bounds) = entry.bounds {
                            crate::window_bounds::apply_bounds(&window, bounds);
                        }
                        if entry.maximized {
                            let _ = window.maximize();
                        }
                    }
                    continue;
                }
                if let Err(e) = create_editor_window(
                    app,
                    &CreateWindowOptions {
                        label: Some(entry.label.clone()),
                        initial_paths: Vec::new(),
                        bounds: entry.bounds,
                        maximized: entry.maximized,
                        theme: Some(startup_theme),
                    },
                ) {
                    log::warn!("session restore for window {} failed: {e}", entry.label);
                }
            }
        }
        Err(e) => log::warn!("session restore listing failed: {e}"),
    }
}

/// Spawns editor-window creation off the event-loop thread. Reserves the label
/// and primes initial opens synchronously on the calling thread so rapid native
/// bursts (macOS `RunEvent::Opened`, multi-arg `single_instance`, repeated Dock
/// clicks) immediately see the in-flight window instead of spawning duplicates.
pub fn spawn_editor_window<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    opts: CreateWindowOptions,
) {
    let label = {
        let registry = app.state::<Mutex<WindowRegistry>>();
        let mut guard = registry.lock().unwrap_or_else(|e| e.into_inner());
        match guard.reserve_pending_label(opts.label.as_deref()) {
            Ok(label) => label,
            Err(error) => {
                log::warn!("create editor window failed: {error}");
                return;
            }
        }
    };
    prime_trusted_initial_opens(&label, &opts.initial_paths);
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || match build_editor_window(&app, &label, &opts) {
        Ok(()) => {
            let registry = app.state::<Mutex<WindowRegistry>>();
            registry
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .clear_pending_create(&label);
        }
        Err(error) => log::warn!("create editor window failed: {error}"),
    });
}

#[derive(Debug, PartialEq, Eq)]
enum OpenFileRoute {
    LiveWindow(String),
    PendingWindow(String),
    SpawnNew,
}

fn decide_open_file_route(
    registry: &WindowRegistry,
    path: &str,
    mut is_live: impl FnMut(&str) -> bool,
) -> OpenFileRoute {
    let target = pick_window(registry, path)
        .map(str::to_string)
        .or_else(|| registry.focused().map(str::to_string));
    match target {
        Some(label) if is_live(&label) => OpenFileRoute::LiveWindow(label),
        Some(label) if registry.is_pending_create(&label) => OpenFileRoute::PendingWindow(label),
        _ => OpenFileRoute::SpawnNew,
    }
}

#[derive(Debug, PartialEq, Eq)]
enum EnsureWindowAction {
    FocusLive(String),
    WaitPending,
    SpawnNew,
}

fn decide_ensure_window(
    registry: &WindowRegistry,
    mut is_live: impl FnMut(&str) -> bool,
) -> EnsureWindowAction {
    match registry.focused().map(str::to_string) {
        Some(label) if is_live(&label) => EnsureWindowAction::FocusLive(label),
        Some(label) if registry.is_pending_create(&label) => EnsureWindowAction::WaitPending,
        _ => EnsureWindowAction::SpawnNew,
    }
}

/// Routes one open-file request to the best window: the pick_window score,
/// falling back to the focused (MRU) window when nothing scores. The chosen
/// window is shown and focused, the path is queued (the webview may not have
/// its listener registered yet), and a targeted event pokes already-running
/// webviews. With an in-flight window creation already reserved, the path
/// joins that window's queue instead of spawning a second window; with no live
/// or pending window at all, a new window is spawned carrying the file.
pub fn route_open_file(app: &tauri::AppHandle, path: &str) {
    let clean = crate::auth_scope::simplify_path_str(path);
    let path = clean.as_str();
    let decision = {
        let registry = app.state::<Mutex<WindowRegistry>>();
        let guard = registry.lock().unwrap_or_else(|e| e.into_inner());
        decide_open_file_route(&guard, path, |label| {
            app.get_webview_window(label).is_some()
        })
    };
    match decision {
        OpenFileRoute::LiveWindow(label) => {
            if let Some(window) = app.get_webview_window(&label) {
                let _ = window.show();
                let _ = window.set_focus();
                // OS open / single-instance / drag-drop routed a path the user did
                // not pick through this window's dialog, so the grant happens here,
                // on the trusted Rust side.
                if let Err(error) = crate::auth_scope::authorize_document_file(
                    window.label(),
                    std::path::Path::new(path),
                ) {
                    log::warn!("open-file authorization failed: {error}");
                }
                queue_open_file(window.label(), path);
                let _ = app.emit_to(window.label(), OPEN_FILE_EVENT, path);
            }
        }
        OpenFileRoute::PendingWindow(label) => {
            if let Err(error) =
                crate::auth_scope::authorize_document_file(&label, std::path::Path::new(path))
            {
                log::warn!("open-file authorization failed: {error}");
            }
            queue_open_file(&label, path);
        }
        OpenFileRoute::SpawnNew => {
            // No live or in-flight window: spawn off the event-loop thread.
            spawn_editor_window(
                app,
                CreateWindowOptions {
                    initial_paths: vec![path.to_string()],
                    ..Default::default()
                },
            );
        }
    }
}

/// Focuses the MRU window (also unminimizing it) or creates an empty one.
/// Used by no-arg second launches and the macOS dock-icon Reopen event,
/// where there is no file to route but the user expects a visible window.
pub fn ensure_window(app: &tauri::AppHandle) {
    let action = {
        let registry = app.state::<Mutex<WindowRegistry>>();
        let guard = registry.lock().unwrap_or_else(|e| e.into_inner());
        decide_ensure_window(&guard, |label| app.get_webview_window(label).is_some())
    };
    match action {
        EnsureWindowAction::FocusLive(label) => {
            if let Some(window) = app.get_webview_window(&label) {
                let _ = window.show();
                let _ = window.unminimize();
                let _ = window.set_focus();
            }
        }
        EnsureWindowAction::WaitPending => {}
        EnsureWindowAction::SpawnNew => {
            spawn_editor_window(app, CreateWindowOptions::default());
        }
    }
}

/// Resolves one raw CLI arg to a canonical markdown path: strips `file://`
/// and stray quotes, joins relative args against `cwd` (or the process
/// working directory), and canonicalizes. Non-markdown or unresolvable args
/// return None. Shared by the launch argv loop and the second-instance
/// callback; routing the result is the caller's choice.
pub(crate) fn resolve_open_arg(raw_arg: &str, cwd: Option<&str>) -> Option<String> {
    let clean = raw_arg
        .strip_prefix("file://")
        .unwrap_or(raw_arg)
        .trim_matches('"');
    let path = Path::new(clean);
    let resolved = if path.is_relative() {
        if let Some(base) = cwd {
            Path::new(base).join(path)
        } else if let Ok(base) = std::env::current_dir() {
            base.join(path)
        } else {
            path.to_path_buf()
        }
    } else {
        path.to_path_buf()
    };
    if !crate::documents::is_markdown_path(&resolved) {
        return None;
    }
    let canonical = std::fs::canonicalize(&resolved).unwrap_or(resolved);
    Some(crate::auth_scope::display_path_string(&canonical))
}

#[cfg(test)]
mod theme_tests {
    use super::*;

    #[test]
    fn create_window_options_theme_distinguishes_unset_system_and_explicit() {
        let default_opts = CreateWindowOptions::default();
        assert_eq!(default_opts.theme, None);

        // Unset (`None`) reads settings.json fallback.
        let mut read_count = 0;
        let resolved_unset = resolve_window_theme(None, || {
            read_count += 1;
            Some(tauri::Theme::Dark)
        });
        assert_eq!(read_count, 1);
        assert_eq!(resolved_unset, Some(tauri::Theme::Dark));

        // Explicit `"system"` (`Some(None)`) does not re-read settings.json.
        let resolved_system = resolve_window_theme(Some(None), || {
            read_count += 1;
            Some(tauri::Theme::Dark)
        });
        assert_eq!(read_count, 1);
        assert_eq!(resolved_system, None);

        // Explicit theme (`Some(Some(Light))`) does not re-read settings.json.
        let resolved_light = resolve_window_theme(Some(Some(tauri::Theme::Light)), || {
            read_count += 1;
            Some(tauri::Theme::Dark)
        });
        assert_eq!(read_count, 1);
        assert_eq!(resolved_light, Some(tauri::Theme::Light));
    }
}

#[cfg(test)]
#[path = "windows_tests.rs"]
mod tests;
