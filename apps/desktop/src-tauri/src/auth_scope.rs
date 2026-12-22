//! Per-window filesystem authorization.
//!
//! The previous process-global root list outlived every window that asked for
//! it: closing a workspace left its directory readable by any surviving (or
//! future) webview. Scope now belongs to the window label that requested it and
//! is dropped in `WindowEvent::Destroyed`.
//!
//! Grants come only from trusted Rust origins: a native dialog pick, a CLI/OS
//! open, native drag-drop, or a path already persisted in settings/session. The
//! webview can never grant itself a path — `allow_workspace_dir`,
//! `save_settings`, `save_session_state`, and `save_recent_files` validate
//! against existing grants or persisted state instead.

use std::collections::{BTreeMap, HashSet, VecDeque};
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};

mod path_eval;
mod persisted;
mod reparse_guard;
#[cfg(test)]
use path_eval::absolute_path;
use path_eval::{
    access_mode_keys, file_grant_keys, lexical_path, parent_and_name, paths_match_simplified,
    root_grants,
};
pub(crate) use path_eval::{
    canonical_directory, canonical_parent_and_name, decode_markdown_segment_once,
    display_path_string, document_directory_for_assets, has_markdown_extension,
    has_strictly_visible_normal_components, has_uri_scheme, has_visible_components,
    is_single_normal_component, is_windows_drive_path, is_windows_drive_segment,
    is_windows_reserved_stem, reject_traversal, resolve_canonical_with_missing_tail,
    simplify_path_str, strip_prefix_components, workspace_directory, SegmentDecodeError,
};
#[cfg(test)]
use persisted::validate_session_value_for_save;
pub use persisted::{
    authorize_from_session_json, authorize_from_settings_json, validate_session_json_for_save,
    validate_settings_json_for_save,
};
#[cfg(test)]
pub(crate) use reparse_guard::is_allowed_standalone_relative_with_home;
pub(crate) use reparse_guard::{is_allowed_standalone_relative, reject_untrusted_reparse_to_unc};

/// Scope for call sites with no window; never means "anything is allowed".
const INTERNAL_SCOPE: &str = "test";
const MAX_DESTROYED_WINDOW_TOMBSTONES: usize = 1024;
const WINDOW_DESTROYED: &str = "window has been destroyed";

const FILE_UNAUTHORIZED: &str = "path is outside the authorized workspace";
const WORKSPACE_UNAUTHORIZED: &str = "workspace directory was not authorized by user selection";
const CSS_UNAUTHORIZED: &str = "custom CSS path is outside authorized scope";
const EXPORT_UNAUTHORIZED: &str = "export path is outside authorized scope";
const SESSION_UNAUTHORIZED: &str = "session state contains unauthorized path";
const DOCUMENT_READ_ONLY: &str = "document is read-only";

// Mutation-gate rejections (`assert_workspace_entry_mutable`).
const HIDDEN_ENTRY: &str = "workspace entry name must not start with '.'";
const SYMLINK_ENTRY: &str = "symbolic links cannot be modified in a workspace";
const NON_MARKDOWN_ENTRY: &str = "only markdown files and folders can be modified in a workspace";
const SPECIAL_ENTRY: &str = "special files cannot be modified in a workspace";
const WORKSPACE_ROOT_ENTRY: &str = "the workspace root itself cannot be renamed or deleted";

#[derive(Debug, Default)]
struct WindowAuth {
    roots: Vec<PathBuf>,
    /// Pre-canonicalization simplified paths of trusted workspace roots (for
    /// pure-memory lexical pre-checks before `canonicalize`, e.g. macOS `/var`).
    lexical_roots: Vec<PathBuf>,
    files: Vec<PathBuf>,
    /// Canonical paths of documents this window currently has open, recorded
    /// from successful host reads/saves. Promoted to file-level grants when the
    /// workspace root is replaced, and removed by `revoke_document_file_if_inactive`.
    opened_documents: Vec<PathBuf>,
    css_files: Vec<PathBuf>,
    export_targets: Vec<PathBuf>,
    /// Documents the host opened read-only (huge tier). Lives and dies with the
    /// window, like every other grant.
    read_only_files: Vec<PathBuf>,
}

/// Write access the host decided for one open document.
///
/// The renderer's `view.state.readOnly` only drives the UI: this value is set
/// from the byte size the host measured itself, so bypassing the frontend
/// policy cannot make a huge document writable.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AccessMode {
    ReadOnly,
    ReadWrite,
}

/// Which per-window list a grant/assert operates on (one code path, three scopes).
#[derive(Clone, Copy)]
enum PathKind {
    Files,
    Css,
    ExportTargets,
}

impl WindowAuth {
    fn paths(&self, kind: PathKind) -> &[PathBuf] {
        match kind {
            PathKind::Files => &self.files,
            PathKind::Css => &self.css_files,
            PathKind::ExportTargets => &self.export_targets,
        }
    }

    fn paths_mut(&mut self, kind: PathKind) -> &mut Vec<PathBuf> {
        match kind {
            PathKind::Files => &mut self.files,
            PathKind::Css => &mut self.css_files,
            PathKind::ExportTargets => &mut self.export_targets,
        }
    }
}

#[derive(Default)]
struct ScopeStore {
    scopes: BTreeMap<String, WindowAuth>,
    destroyed: HashSet<String>,
    destroyed_order: VecDeque<String>,
}

impl ScopeStore {
    fn get(&self, label: &str) -> Option<&WindowAuth> {
        self.scopes.get(label)
    }

    fn auth_mut(&mut self, label: &str) -> Result<&mut WindowAuth, String> {
        if self.destroyed.contains(label) {
            return Err(WINDOW_DESTROYED.into());
        }
        Ok(self.scopes.entry(label.to_string()).or_default())
    }

    fn mark_destroyed(&mut self, label: &str) {
        self.scopes.remove(label);
        if self.destroyed.insert(label.to_string()) {
            if self.destroyed_order.len() >= MAX_DESTROYED_WINDOW_TOMBSTONES {
                if let Some(oldest) = self.destroyed_order.pop_front() {
                    self.destroyed.remove(&oldest);
                }
            }
            self.destroyed_order.push_back(label.to_string());
        }
    }

    fn revive(&mut self, label: &str) {
        if self.destroyed.remove(label) {
            self.destroyed_order.retain(|item| item != label);
        }
    }
}

static SCOPES: LazyLock<Mutex<ScopeStore>> = LazyLock::new(|| Mutex::new(ScopeStore::default()));

fn scopes() -> std::sync::MutexGuard<'static, ScopeStore> {
    SCOPES
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn scope_label(window_label: Option<&str>) -> &str {
    window_label.unwrap_or(INTERNAL_SCOPE)
}

fn push_unique(list: &mut Vec<PathBuf>, path: PathBuf) {
    if !list.iter().any(|existing| existing == &path) {
        list.push(path);
    }
}

fn grant_path(window_label: &str, file: &Path, kind: PathKind) -> Result<PathBuf, String> {
    let resolved = resolve_canonical_with_missing_tail(file)?;
    let lexical = lexical_path(file);
    let mut store = scopes();
    let granted = store.auth_mut(window_label)?.paths_mut(kind);
    push_unique(granted, resolved.clone());
    if let Some(lexical) = lexical {
        push_unique(granted, lexical);
    }
    Ok(resolved)
}

fn assert_path(
    window_label: Option<&str>,
    file: &Path,
    kind: PathKind,
    message: &str,
) -> Result<PathBuf, String> {
    let target = resolve_canonical_with_missing_tail(file)?;
    let lexical = lexical_path(file);
    let store = scopes();
    let authorized = store.get(scope_label(window_label)).is_some_and(|auth| {
        let granted = auth.paths(kind);
        granted.contains(&target) || lexical.is_some_and(|path| granted.contains(&path))
    });
    if authorized {
        Ok(target)
    } else {
        Err(message.into())
    }
}

/// Grants `dir` (canonicalized) to one window's workspace scope.
pub fn authorize_workspace_root(window_label: &str, dir: &Path) -> Result<PathBuf, String> {
    let root = canonical_directory(dir)?;
    let lexical = PathBuf::from(display_path_string(dir));
    let mut store = scopes();
    let auth = store.auth_mut(window_label)?;
    push_unique(&mut auth.roots, root.clone());
    push_unique(&mut auth.lexical_roots, lexical);
    Ok(root)
}

/// Replaces `window_label`'s workspace roots with `dir` (canonicalized) when switching
/// folders, dropping prior roots while preserving standalone `files` and `css_files`.
/// Still-open documents covered by an outgoing root become file-level grants so
/// their tabs keep working; every other file under the old roots loses access.
pub fn replace_workspace_root(window_label: &str, dir: &Path) -> Result<PathBuf, String> {
    let root = canonical_directory(dir)?;
    let lexical = PathBuf::from(display_path_string(dir));
    let mut store = scopes();
    let auth = store.auth_mut(window_label)?;
    let preserved: Vec<PathBuf> = auth
        .opened_documents
        .iter()
        .filter(|doc| auth.roots.iter().any(|old| root_grants(old, doc)))
        .cloned()
        .collect();
    auth.roots.clear();
    auth.roots.push(root.clone());
    auth.lexical_roots.clear();
    push_unique(&mut auth.lexical_roots, lexical);
    for doc in preserved {
        push_unique(&mut auth.files, doc);
    }
    Ok(root)
}

/// Grants one document file to a window. Called after a trusted pick or an OS
/// open so a standalone file (no workspace folder) stays editable.
pub fn authorize_document_file(window_label: &str, file: &Path) -> Result<PathBuf, String> {
    grant_path(window_label, file, PathKind::Files)
}

/// Grants `file` in `auth.files` ONLY when it is not already covered by one of
/// the window's authorized workspace `roots`, preventing workspace documents
/// from remaining in `auth.files` after workspace switches or closes.
pub fn authorize_standalone_document_file(
    window_label: &str,
    file: &Path,
) -> Result<PathBuf, String> {
    let resolved = resolve_canonical_with_missing_tail(file)?;
    let lexical = lexical_path(file);
    let mut store = scopes();
    let auth = store.auth_mut(window_label)?;
    if auth.roots.iter().any(|root| root_grants(root, &resolved)) {
        return Ok(resolved);
    }
    push_unique(&mut auth.files, resolved.clone());
    if let Some(lexical) = lexical {
        push_unique(&mut auth.files, lexical);
    }
    Ok(resolved)
}

/// Records a document this window has open (from a successful host read/save,
/// never a renderer path list) so replacing the workspace root can preserve it.
pub(crate) fn record_opened_document(window_label: &str, file: &Path) -> Result<PathBuf, String> {
    let resolved = resolve_canonical_with_missing_tail(file)?;
    let mut store = scopes();
    let auth = store.auth_mut(window_label)?;
    push_unique(&mut auth.opened_documents, resolved.clone());
    Ok(resolved)
}

/// Removes `document_path` from `SCOPES[window_label].files` when it is absent
/// from `active_paths` (leaving `roots` and `css_files` untouched), and returns
/// its canonical parent directory when potentially eligible for asset-token
/// revocation.
pub(crate) fn revoke_document_file_if_inactive(
    window_label: &str,
    document_path: &Path,
    active_paths: &[String],
) -> Option<PathBuf> {
    let doc_simplified = display_path_string(document_path);
    if active_paths
        .iter()
        .any(|ap| paths_match_simplified(&simplify_path_str(ap), &doc_simplified))
    {
        return None;
    }
    let doc_keys = file_grant_keys(document_path);
    let active_keys: HashSet<PathBuf> = active_paths
        .iter()
        .flat_map(|ap| file_grant_keys(Path::new(ap)))
        .collect();
    {
        let mut store = scopes();
        if let Some(auth) = store.scopes.get_mut(window_label) {
            auth.files
                .retain(|entry| active_keys.contains(entry) || !doc_keys.contains(entry));
            auth.opened_documents
                .retain(|entry| !doc_keys.contains(entry));
        }
    }
    document_directory_for_assets(document_path)
        .ok()
        .or_else(|| {
            resolve_canonical_with_missing_tail(document_path)
                .ok()
                .and_then(|p| p.parent().map(Path::to_path_buf))
        })
}

/// Grants one custom stylesheet to a window (native CSS picker, or the path
/// already persisted in settings).
pub fn authorize_custom_css(window_label: &str, file: &Path) -> Result<PathBuf, String> {
    grant_path(window_label, file, PathKind::Css)
}

/// Grants one export destination to a window (native save-dialog pick).
pub fn authorize_export_target(window_label: &str, file: &Path) -> Result<PathBuf, String> {
    grant_path(window_label, file, PathKind::ExportTargets)
}

/// Requires `file` to be a stylesheet this window was allowed to read.
pub fn assert_custom_css_authorized(
    window_label: Option<&str>,
    file: &Path,
) -> Result<PathBuf, String> {
    assert_path(window_label, file, PathKind::Css, CSS_UNAUTHORIZED)
}

/// Requires `file` to be an export destination this window picked.
pub fn assert_export_target_authorized(
    window_label: Option<&str>,
    file: &Path,
) -> Result<PathBuf, String> {
    assert_path(
        window_label,
        file,
        PathKind::ExportTargets,
        EXPORT_UNAUTHORIZED,
    )
}

/// Drops everything `window_label` was granted and tombstones the label so
/// racing in-flight tasks cannot resurrect grants after `WindowEvent::Destroyed`.
pub fn revoke_window(window_label: &str) {
    scopes().mark_destroyed(window_label);
}

/// Clears any destroyed-window tombstone when `WindowRegistry` registers a
/// fresh window label.
pub(crate) fn revive_window(window_label: &str) {
    scopes().revive(window_label);
}

/// Rejects empty, auxiliary (`omd-export-*`), or tombstoned window labels.
pub(crate) fn assert_window_alive(window_label: &str) -> Result<(), String> {
    if window_label.is_empty() || !crate::windows::is_editor_window_label(window_label) {
        return Err(FILE_UNAUTHORIZED.into());
    }
    if scopes().destroyed.contains(window_label) {
        return Err(WINDOW_DESTROYED.into());
    }
    Ok(())
}

/// Returns the deepest granted workspace root covering `canonical_dir`, if any.
pub(crate) fn matching_workspace_root(window_label: &str, canonical_dir: &Path) -> Option<PathBuf> {
    let store = scopes();
    store.get(window_label).and_then(|auth| {
        auth.roots
            .iter()
            .filter(|root| canonical_dir == *root || canonical_dir.starts_with(root))
            .max_by_key(|root| root.as_os_str().len())
            .cloned()
    })
}

/// Requires `dir` to be inside one of this window's workspace roots.
///
/// Listing, search, create, rename, and delete all funnel through here, so
/// refusing a hidden component once closes `/ws/.git` and `/ws/.env` for every
/// caller instead of per command. The rejection reuses the out-of-scope message
/// so a probe cannot tell "hidden" from "not granted".
pub fn assert_dir_authorized(window_label: Option<&str>, dir: &Path) -> Result<PathBuf, String> {
    let canonical = canonical_directory(dir)?;
    if !reaches_visible_root(scope_label(window_label), &canonical) {
        return Err(FILE_UNAUTHORIZED.into());
    }
    Ok(canonical)
}

/// An entry that passed the mutation gate: the entry's own path and the
/// metadata taken without following a symlink. The parent is the canonical
/// directory the caller already resolved.
pub(crate) struct MutableEntry {
    pub target: PathBuf,
    pub metadata: std::fs::Metadata,
}

/// The one gate for rename and delete.
///
/// The parent must be an authorized workspace directory, and the entry itself a
/// visible Markdown file or a visible subdirectory. Refusing symlinks stops a
/// link planted in a workspace from turning a rename into a move of
/// `~/.ssh/id_rsa`; refusing non-Markdown files stops
/// `rename("/ws/.env", "leak.md")` from laundering a hidden secret into a
/// readable document.
pub(crate) fn assert_workspace_entry_mutable(
    window_label: Option<&str>,
    parent: &Path,
    name: impl AsRef<Path>,
) -> Result<MutableEntry, String> {
    let name = name.as_ref();
    let parent = assert_dir_authorized(window_label, parent)?;
    if name.as_os_str().to_string_lossy().starts_with('.') {
        return Err(HIDDEN_ENTRY.into());
    }
    let target = parent.join(name);
    let metadata = std::fs::symlink_metadata(&target).map_err(|error| error.to_string())?;
    if metadata.file_type().is_symlink() {
        return Err(SYMLINK_ENTRY.into());
    }
    if metadata.is_file() {
        if !has_markdown_extension(&target) {
            return Err(NON_MARKDOWN_ENTRY.into());
        }
        // A read-only document is not mutable either: rename and trash both
        // detach the bytes the host classified (trash is a delete). Also check
        // the already-fetched on-disk size so a renderer that skips stat/read
        // cannot bypass the threshold by directly renaming or trashing.
        if metadata.len() >= crate::documents::OPEN_READONLY_THRESHOLD_BYTES
            || is_document_read_only(window_label, &target)
        {
            return Err(DOCUMENT_READ_ONLY.into());
        }
    } else if metadata.is_dir() {
        // A visible folder may legitimately hold `.DS_Store` or images, so its
        // contents are not inspected. Only the root itself is off limits:
        // renaming or trashing it would detach every grant in the window.
        if is_granted_root(scope_label(window_label), &canonical_directory(&target)?) {
            return Err(WORKSPACE_ROOT_ENTRY.into());
        }
    } else {
        return Err(SPECIAL_ENTRY.into());
    }
    Ok(MutableEntry { target, metadata })
}

fn is_file_or_workspace_authorized(
    auth: &WindowAuth,
    target: &Path,
    lexical: Option<&Path>,
) -> bool {
    let explicit = auth
        .files
        .iter()
        .any(|existing| existing == target || lexical.is_some_and(|path| existing == path));
    // Symlink-escape invariant: only canonical `target` may match workspace `roots`.
    let inside_root = auth.roots.iter().any(|root| root_grants(root, target));
    explicit || inside_root
}

/// A document this window may read or write: an explicit file grant, or a
/// Markdown file inside a granted workspace root.
pub fn assert_file_or_workspace_authorized(
    window_label: Option<&str>,
    file_path: &Path,
) -> Result<(PathBuf, OsString), String> {
    let target = resolve_canonical_with_missing_tail(file_path)?;
    let lexical = lexical_path(file_path);
    let authorized = {
        let scopes = scopes();
        scopes
            .get(scope_label(window_label))
            .is_some_and(|auth| is_file_or_workspace_authorized(auth, &target, lexical.as_deref()))
    };
    if !authorized {
        return Err(FILE_UNAUTHORIZED.into());
    }
    parent_and_name(&target)
}

/// Records whether this window opened `file` read-only.
///
/// Crate-internal on purpose: a `#[tauri::command]` wrapper here would let a
/// compromised renderer clear its own protection. Only the host's own
/// stat/read results may call this.
pub fn set_document_access_mode(window_label: &str, file: &Path, mode: AccessMode) {
    {
        let store = scopes();
        if store.destroyed.contains(window_label) {
            return;
        }
        if mode == AccessMode::ReadWrite
            && store
                .get(window_label)
                .is_none_or(|auth| auth.read_only_files.is_empty())
        {
            return;
        }
    }
    let keys = access_mode_keys(file);
    let mut store = scopes();
    let Ok(auth) = store.auth_mut(window_label) else {
        return;
    };
    for key in keys {
        match mode {
            AccessMode::ReadOnly => push_unique(&mut auth.read_only_files, key),
            AccessMode::ReadWrite => auth.read_only_files.retain(|existing| existing != &key),
        }
    }
}

/// Whether this window opened `file` read-only; another window's verdict for
/// the same file never applies here.
pub fn is_document_read_only(window_label: Option<&str>, file_path: &Path) -> bool {
    let keys = access_mode_keys(file_path);
    let scopes = scopes();
    scopes
        .get(scope_label(window_label))
        .is_some_and(|auth| keys.iter().any(|key| auth.read_only_files.contains(key)))
}

/// A document this window may write: authorized, not opened read-only, and not
/// already at or above the read-only size threshold on disk.
///
/// Resolves the path and acquires the scope lock once, and checks the on-disk
/// size directly so a renderer that skips `stat_document` / `read_document`
/// cannot bypass the read-only tier by invoking write commands directly.
/// Reads keep using `assert_file_or_workspace_authorized`, so a read-only
/// document still opens, exports, and resolves its assets.
pub fn assert_file_writable(
    window_label: Option<&str>,
    file_path: &Path,
) -> Result<(PathBuf, OsString), String> {
    let target = resolve_canonical_with_missing_tail(file_path)?;
    let lexical = lexical_path(file_path);
    let (authorized, read_only) = {
        let scopes = scopes();
        match scopes.get(scope_label(window_label)) {
            Some(auth) => {
                let authorized = is_file_or_workspace_authorized(auth, &target, lexical.as_deref());
                let read_only = auth.read_only_files.contains(&target)
                    || lexical
                        .as_ref()
                        .is_some_and(|path| auth.read_only_files.contains(path));
                (authorized, read_only)
            }
            None => (false, false),
        }
    };
    if !authorized {
        return Err(FILE_UNAUTHORIZED.into());
    }
    if read_only || exceeds_read_only_threshold(&target) {
        return Err(DOCUMENT_READ_ONLY.into());
    }
    parent_and_name(&target)
}

fn exceeds_read_only_threshold(path: &Path) -> bool {
    std::fs::metadata(path).is_ok_and(|meta| {
        meta.is_file() && meta.len() >= crate::documents::OPEN_READONLY_THRESHOLD_BYTES
    })
}

#[cfg(test)]
fn is_inside_root(scope: &str, canonical: &Path) -> bool {
    let scopes = scopes();
    scopes.get(scope).is_some_and(|auth| {
        auth.roots
            .iter()
            .any(|root| canonical == root || canonical.starts_with(root))
    })
}

/// Live authorization scope for an `omdasset` directory token.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum AssetDirScope {
    /// `doc_dir` is a visible directory inside one of the window's workspace roots.
    Workspace,
    /// `doc_dir` is the parent directory of an explicitly granted document file.
    Standalone,
}

/// Re-verifies that `window_label` currently holds a live workspace or
/// standalone-file grant covering `canonical_doc_dir`.
pub(crate) fn live_asset_dir_scope(
    window_label: &str,
    canonical_doc_dir: &Path,
) -> Option<AssetDirScope> {
    let scopes = scopes();
    let auth = scopes.get(window_label)?;
    let in_visible_root = auth.roots.iter().any(|root| {
        canonical_doc_dir
            .strip_prefix(root)
            .is_ok_and(has_visible_components)
    });
    if in_visible_root {
        return Some(AssetDirScope::Workspace);
    }
    if auth
        .files
        .iter()
        .any(|file| file.parent() == Some(canonical_doc_dir))
    {
        return Some(AssetDirScope::Standalone);
    }
    None
}

/// Pure-memory lexical check (zero filesystem syscalls) verifying that
/// `lexical_path` starts with one of `window_label`'s live workspace roots and
/// has only visible normal relative components. Must succeed before calling
/// `std::fs::canonicalize` on any absolute or UNC asset path.
pub(crate) fn is_lexically_in_workspace_roots(
    window_label: &str,
    lexical_path: &Path,
    allow_root_itself: bool,
) -> bool {
    let store = scopes();
    store.get(window_label).is_some_and(|auth| {
        auth.roots
            .iter()
            .chain(auth.lexical_roots.iter())
            .any(|root| {
                let Some(relative) = strip_prefix_components(lexical_path, root) else {
                    return false;
                };
                (allow_root_itself || !relative.as_os_str().is_empty())
                    && has_strictly_visible_normal_components(relative)
            })
    })
}

/// Checks whether `canonical_path` lies inside at least one authorized
/// workspace root of `window_label` with only visible relative components.
/// When `allow_root_itself` is false, `canonical_path` must be a descendant.
pub(crate) fn is_visible_in_workspace_roots(
    window_label: &str,
    canonical_path: &Path,
    allow_root_itself: bool,
) -> bool {
    let scopes = scopes();
    scopes.get(window_label).is_some_and(|auth| {
        auth.roots.iter().any(|root| {
            let Ok(relative) = canonical_path.strip_prefix(root) else {
                return false;
            };
            (allow_root_itself || !relative.as_os_str().is_empty())
                && has_visible_components(relative)
        })
    })
}

/// The root itself, or a descendant whose components relative to the root are
/// all visible. Only the relative part is checked, so a grant whose own path
/// lives under a hidden ancestor (`~/.worktrees/notes`) stays usable.
fn reaches_visible_root(scope: &str, canonical: &Path) -> bool {
    let scopes = scopes();
    scopes.get(scope).is_some_and(|auth| {
        auth.roots.iter().any(|root| {
            canonical
                .strip_prefix(root)
                .is_ok_and(has_visible_components)
        })
    })
}

fn is_granted_root(scope: &str, canonical: &Path) -> bool {
    let scopes = scopes();
    scopes
        .get(scope)
        .is_some_and(|auth| auth.roots.iter().any(|root| root == canonical))
}

/// A workspace root or a visible folder inside one. Existence is not required: a
/// folder deleted while its tab is open must still validate its session shard.
fn is_authorized_directory(window_label: Option<&str>, directory: &Path) -> bool {
    resolve_canonical_with_missing_tail(directory)
        .is_ok_and(|target| reaches_visible_root(scope_label(window_label), &target))
}

/// A watch target, only when it exists and belongs to this window's scope.
pub fn authorized_watch_path(window_label: &str, path: &Path) -> Option<PathBuf> {
    reject_traversal(path).ok()?;
    let canonical = std::fs::canonicalize(path).ok()?;
    let scopes = scopes();
    let auth = scopes.get(window_label)?;
    let inside_root = auth
        .roots
        .iter()
        .any(|root| canonical == *root || canonical.starts_with(root));
    if inside_root || auth.files.contains(&canonical) {
        Some(canonical)
    } else {
        None
    }
}

/// Validates a webview-requested workspace grant. Only two requests are
/// legitimate: a folder a trusted Rust origin already granted (native picker,
/// restored session), or — for the first standalone file of an empty window —
/// that file's own parent folder, which is how the sidebar reveals a lone
/// document. The filesystem root and `$HOME` are never promoted implicitly, so a
/// compromised webview cannot turn the user profile into a workspace. The second
/// value says whether to widen the asset scope recursively.
pub fn authorize_requested_workspace_dir(
    window_label: &str,
    path: &Path,
) -> Result<(PathBuf, bool), String> {
    let directory = workspace_directory(path)?;
    let lexical = PathBuf::from(display_path_string(path));
    let mut store = scopes();
    let auth = store.auth_mut(window_label)?;
    if auth.roots.contains(&directory) {
        push_unique(&mut auth.lexical_roots, lexical);
        return Ok((directory, true));
    }
    let home = dirs::home_dir().and_then(|home| std::fs::canonicalize(home).ok());
    let standalone_parent = auth.roots.is_empty()
        && directory.parent().is_some()
        && home.as_deref() != Some(directory.as_path())
        && auth
            .files
            .iter()
            .any(|file| file.parent() == Some(directory.as_path()));
    if !standalone_parent {
        return Err(WORKSPACE_UNAUTHORIZED.into());
    }
    auth.roots.push(directory.clone());
    push_unique(&mut auth.lexical_roots, lexical);
    Ok((directory, true))
}

/// Whether `document_path` lives in a workspace root; standalone answers false.
#[cfg(test)]
pub fn is_document_inside_workspace(window_label: Option<&str>, document_path: &Path) -> bool {
    resolve_canonical_with_missing_tail(document_path)
        .is_ok_and(|target| is_inside_root(scope_label(window_label), &target))
}

/// Asset scope is recursive and serves files back to the webview, so only a
/// document this window opened/saved (or one inside its root) may widen it.
pub fn authorized_document_directory(
    window_label: Option<&str>,
    document_path: &Path,
) -> Result<PathBuf, String> {
    assert_file_or_workspace_authorized(window_label, document_path)?;
    document_directory_for_assets(document_path)
}

/// Hands opens from one window to another; every path must already be
/// authorized for the source window.
pub fn copy_authorized_files_to_window(
    from_label: &str,
    to_label: &str,
    paths: &[String],
) -> Result<(), String> {
    for path in paths {
        assert_file_or_workspace_authorized(Some(from_label), Path::new(path))?;
    }
    for path in paths {
        authorize_document_file(to_label, Path::new(path))?;
    }
    Ok(())
}

/// Grants a crash-recovery record's document path to the window adopting it.
pub fn authorize_recovered_paths<'a>(window_label: &str, paths: impl IntoIterator<Item = &'a str>) {
    for path in paths {
        let _ = authorize_document_file(window_label, Path::new(path));
    }
}

#[cfg(test)]
#[path = "auth_scope_tests.rs"]
mod tests;
