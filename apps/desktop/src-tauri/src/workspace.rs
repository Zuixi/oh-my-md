use serde::Serialize;
use std::fs;
use std::path::{Path, PathBuf};

use crate::auth_scope::{
    assert_dir_authorized, assert_workspace_entry_mutable, canonical_parent_and_name,
    has_markdown_extension, reject_traversal,
};

mod recovery;
pub use recovery::{
    clear_recovery, list_recoveries, read_recovery, recovery_dir, write_recovery, RecoveryContents,
    RecoveryRecord,
};

mod search;
#[allow(unused_imports)]
pub use search::SearchHit;
pub use search::{
    drop_window_searches, list_markdown_files, search_markdown, QuickOpenResponse, SearchResponse,
};
#[cfg(test)]
pub(crate) use search::{list_markdown_files_sync, search_markdown_sync};

mod session;
#[allow(unused_imports)]
pub use session::SessionWindowEntry;
pub use session::{
    list_session_windows, remove_session_shard, save_session_shard, session_payload_for,
    SessionFileLock, SESSION_FILE_NAME,
};

mod snapshots;
pub use snapshots::{
    clear_snapshots, list_snapshots, read_snapshot, snapshot_document, SnapshotEntry,
};

// Serializes tests that mutate OMD_CONFIG_DIR / OMD_RECOVERY_DIR so parallel
// runs cannot observe each other's env vars (config_dir() reads them live).

#[cfg(test)]
#[path = "test_config.rs"]
mod test_config;
#[cfg(test)]
pub(crate) use test_config::config_env_guard;

const MARKDOWN_FILE_EXTENSION: &str = "md";

const MAX_SEARCH_HITS: usize = 500;

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
pub struct DirEntry {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
}

// Must match `identifier` in tauri.conf.json; the log plugin already resolves
// its LogDir from the same identifier, so config and logs share one root.
const APP_DATA_DIR_NAME: &str = "md.ohmy.desktop";

pub fn config_dir() -> PathBuf {
    if let Ok(dir) = std::env::var("OMD_CONFIG_DIR") {
        return PathBuf::from(dir);
    }
    // The OS may purge temp dirs at any time; user state must live in app data.
    dirs::data_dir()
        .unwrap_or_else(std::env::temp_dir)
        .join(APP_DATA_DIR_NAME)
}

fn legacy_config_dir() -> PathBuf {
    std::env::temp_dir().join("oh-my-md-config")
}

fn legacy_recovery_dir() -> PathBuf {
    std::env::temp_dir().join("oh-my-md-recovery")
}

/// One-time move of pre-app-data state out of the temp dir. File-level and
/// idempotent: an interrupted run leaves the remainder for the next launch,
/// and a rerun never overwrites an already-migrated file.
pub fn migrate_legacy_config() -> Result<(), String> {
    // Env overrides pin directories for tests and dev; never touch them.
    if std::env::var_os("OMD_CONFIG_DIR").is_some()
        || std::env::var_os("OMD_RECOVERY_DIR").is_some()
    {
        return Ok(());
    }
    migrate_dir_files(&legacy_config_dir(), &config_dir())?;
    migrate_dir_files(&legacy_recovery_dir(), &recovery_dir())
}

fn migrate_dir_files(legacy: &Path, target: &Path) -> Result<(), String> {
    if !legacy.is_dir() {
        return Ok(());
    }
    fs::create_dir_all(target).map_err(|e| e.to_string())?;
    for entry in fs::read_dir(legacy).map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        if !entry.file_type().map_err(|e| e.to_string())?.is_file() {
            continue;
        }
        let dest = target.join(entry.file_name());
        if dest.exists() {
            continue;
        }
        move_file(&entry.path(), &dest)?;
    }
    // Only removes when empty; a leftover subdir keeps the dir for a rerun.
    fs::remove_dir(legacy).ok();
    Ok(())
}

fn move_file(from: &Path, to: &Path) -> Result<(), String> {
    if fs::rename(from, to).is_ok() {
        return Ok(());
    }
    // Cross-volume fallback: copy first, delete only after the copy lands.
    fs::copy(from, to).map_err(|e| e.to_string())?;
    fs::remove_file(from).map_err(|e| e.to_string())
}

// --- Version-history snapshots -------------------------------------------------

// Read by the cross-layer drift guard in the desktop tests; the snapshot
// implementation lives in `workspace/snapshots.rs`.
const MAX_SNAPSHOTS_PER_FILE: usize = 20;

pub fn get_settings() -> Result<String, String> {
    let path = config_dir().join("settings.json");
    if !path.exists() {
        return Ok("{}".into());
    }
    fs::read_to_string(path).map_err(|e| e.to_string())
}

pub fn save_settings(contents: String) -> Result<(), String> {
    let dir = config_dir();
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    crate::atomic_write(&dir.join("settings.json"), contents.as_bytes())
}

fn validate_single_segment(name: &str) -> Result<&str, String> {
    if name.is_empty() || name == "." || name == ".." || name.contains('/') || name.contains('\\') {
        return Err("name must be a single path segment".into());
    }
    // `list_dir` hides dotfiles, and a recursive root grant must never reach one.
    if name.starts_with('.') {
        return Err("file or directory name must not start with '.'".into());
    }
    if Path::new(name).components().count() != 1 {
        return Err("name must be a single path segment".into());
    }
    Ok(name)
}

pub fn create_markdown(
    dir: String,
    name: String,
    window_label: Option<String>,
) -> Result<String, String> {
    let name = validate_single_segment(&name)?;
    if Path::new(name)
        .extension()
        .and_then(|extension| extension.to_str())
        != Some(MARKDOWN_FILE_EXTENSION)
    {
        return Err("markdown files must use a .md extension".into());
    }
    let parent = assert_dir_authorized(window_label.as_deref(), Path::new(&dir))?;
    let target = parent.join(name);
    if target.exists() {
        return Err("path already exists".into());
    }
    fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&target)
        .map_err(|e| e.to_string())?;
    Ok(target.to_string_lossy().into_owned())
}

pub fn create_dir(
    dir: String,
    name: String,
    window_label: Option<String>,
) -> Result<String, String> {
    let name = validate_single_segment(&name)?;
    let parent = assert_dir_authorized(window_label.as_deref(), Path::new(&dir))?;
    let target = parent.join(name);
    if target.exists() {
        return Err("path already exists".into());
    }
    fs::create_dir(&target).map_err(|e| e.to_string())?;
    Ok(target.to_string_lossy().into_owned())
}

#[cfg(any(target_os = "linux", target_os = "macos"))]
fn rename_no_replace(source: &Path, target: &Path) -> std::io::Result<()> {
    use std::ffi::CString;
    use std::os::unix::ffi::OsStrExt;

    let from = CString::new(source.as_os_str().as_bytes())?;
    let to = CString::new(target.as_os_str().as_bytes())?;
    #[cfg(target_os = "linux")]
    let result = unsafe {
        libc::renameat2(
            libc::AT_FDCWD,
            from.as_ptr(),
            libc::AT_FDCWD,
            to.as_ptr(),
            libc::RENAME_NOREPLACE,
        )
    };
    #[cfg(target_os = "macos")]
    let result = unsafe {
        libc::renameatx_np(
            libc::AT_FDCWD,
            from.as_ptr(),
            libc::AT_FDCWD,
            to.as_ptr(),
            libc::RENAME_EXCL,
        )
    };
    if result == 0 {
        Ok(())
    } else {
        Err(std::io::Error::last_os_error())
    }
}

#[cfg(windows)]
fn rename_no_replace(source: &Path, target: &Path) -> std::io::Result<()> {
    use windows::core::HSTRING;
    use windows::Win32::Storage::FileSystem::MoveFileW;

    unsafe { MoveFileW(&HSTRING::from(source), &HSTRING::from(target)) }
        .map_err(|_| std::io::Error::last_os_error())
}

#[cfg(not(any(target_os = "linux", target_os = "macos", windows)))]
fn rename_no_replace(_source: &Path, _target: &Path) -> std::io::Result<()> {
    Err(std::io::Error::new(
        std::io::ErrorKind::Unsupported,
        "no-overwrite rename is unavailable on this platform",
    ))
}

fn same_entry_case_change(source: &Path, target: &Path) -> Result<bool, String> {
    let (Some(old), Some(new)) = (
        source.file_name().and_then(|name| name.to_str()),
        target.file_name().and_then(|name| name.to_str()),
    ) else {
        return Ok(false);
    };
    if old == new || !target.exists() {
        return Ok(false);
    }
    // A distinct hard link or symlink at the target must remain a collision.
    for entry in fs::read_dir(source.parent().unwrap()).map_err(|e| e.to_string())? {
        if entry.map_err(|e| e.to_string())?.file_name() == new {
            return Ok(false);
        }
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        let from = fs::symlink_metadata(source).map_err(|e| e.to_string())?;
        let to = fs::symlink_metadata(target).map_err(|e| e.to_string())?;
        Ok(from.dev() == to.dev() && from.ino() == to.ino())
    }
    #[cfg(not(unix))]
    {
        Ok(fs::canonicalize(source).map_err(|e| e.to_string())?
            == fs::canonicalize(target).map_err(|e| e.to_string())?)
    }
}

fn rename_case_only(source: &Path, target: &Path) -> Result<(), String> {
    let stage = tempfile::Builder::new()
        .prefix(".omd-rename-")
        .tempfile_in(source.parent().unwrap())
        .map_err(|e| e.to_string())?;
    let stage_path = stage.path().to_path_buf();
    stage.close().map_err(|e| e.to_string())?;
    rename_no_replace(source, &stage_path).map_err(|e| e.to_string())?;
    if let Err(error) = rename_no_replace(&stage_path, target) {
        if let Err(rollback) = rename_no_replace(&stage_path, source) {
            return Err(format!(
                "rename failed: {error}; original remains at {} (restore failed: {rollback})",
                stage_path.display()
            ));
        }
        return Err(error.to_string());
    }
    Ok(())
}

pub fn rename_path(
    from: String,
    to_name: String,
    window_label: Option<String>,
) -> Result<String, String> {
    let to_name = validate_single_segment(&to_name)?;
    let (parent, current_name) = canonical_parent_and_name(Path::new(&from))?;
    // Renames mutate the workspace tree, so they need the workspace root grant
    // (a single-document grant is version history, not folder management) plus
    // the entry gate: hidden, non-Markdown, and symlinked sources are refused.
    let entry = assert_workspace_entry_mutable(window_label.as_deref(), &parent, current_name)?;
    if entry.metadata.is_file() && !has_markdown_extension(Path::new(to_name)) {
        return Err("markdown files must keep a markdown extension".into());
    }
    let source = entry.target;
    let target = parent.join(to_name);
    if source == target {
        return Ok(source.to_string_lossy().into_owned());
    }
    if let Err(error) = rename_no_replace(&source, &target) {
        if !same_entry_case_change(&source, &target)? {
            return Err(error.to_string());
        }
        rename_case_only(&source, &target)?;
    }
    Ok(target.to_string_lossy().into_owned())
}

pub fn delete_path(path: String, window_label: Option<String>) -> Result<(), String> {
    let (parent, name) = canonical_parent_and_name(Path::new(&path))?;
    // Refuses hidden names, non-Markdown files, symlinks, and the root itself;
    // a missing target still fails here too. Trash, never unlink.
    let entry = assert_workspace_entry_mutable(window_label.as_deref(), &parent, name)?;
    trash::delete(&entry.target).map_err(|e| e.to_string())
}

pub async fn list_dir(path: String, window_label: Option<String>) -> Result<Vec<DirEntry>, String> {
    tauri::async_runtime::spawn_blocking(move || list_dir_sync(&path, window_label.as_deref()))
        .await
        .map_err(|error| format!("directory listing task failed: {error}"))?
}

pub(crate) fn list_dir_sync(
    path: &str,
    window_label: Option<&str>,
) -> Result<Vec<DirEntry>, String> {
    reject_traversal(Path::new(path))?;
    // SEC-04: listing is a read of the workspace tree, so it needs the same
    // grant as a mutation. Canonicalization also rejects a non-directory.
    let root = &assert_dir_authorized(window_label, Path::new(path))?;
    let mut entries = Vec::new();
    for entry in fs::read_dir(root).map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        let file_type = entry.file_type().map_err(|e| e.to_string())?;
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.starts_with('.') {
            continue;
        }
        let is_dir = file_type.is_dir();
        if !is_dir && !has_markdown_extension(Path::new(&name)) {
            continue;
        }
        entries.push(DirEntry {
            name,
            path: entry.path().to_string_lossy().into_owned(),
            is_dir,
        });
    }
    entries.sort_by(|a, b| b.is_dir.cmp(&a.is_dir).then(a.name.cmp(&b.name)));
    Ok(entries)
}

#[cfg(test)]
#[path = "workspace_mutation_tests.rs"]
mod mutation_tests;

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp(name: &str) -> PathBuf {
        std::env::temp_dir().join(format!("omd-ws-{}-{}", std::process::id(), name))
    }

    fn reset_dir(path: &Path) {
        fs::remove_dir_all(path).ok();
        fs::create_dir_all(path).unwrap();
        crate::auth_scope::authorize_workspace_root("test", path).unwrap();
    }

    fn path_string(path: &Path) -> String {
        path.to_string_lossy().into_owned()
    }

    fn canonical_string(path: &Path) -> String {
        fs::canonicalize(path)
            .unwrap()
            .to_string_lossy()
            .into_owned()
    }

    #[test]
    fn list_dir_rejects_traversal() {
        assert!(list_dir_sync("/tmp/../etc", Some("test")).is_err());
    }

    #[test]
    fn lists_markdown_and_directories_only() {
        let root = tmp("list");
        reset_dir(&root);
        fs::create_dir_all(root.join("sub")).unwrap();
        fs::write(root.join("note.md"), "hi").unwrap();
        fs::write(root.join("skip.txt"), "no").unwrap();
        fs::write(root.join("md"), "extensionless").unwrap();
        fs::write(root.join("mdx"), "extensionless").unwrap();
        fs::write(root.join("markdown"), "extensionless").unwrap();
        let entries = list_dir_sync(&root.to_string_lossy(), Some("test")).unwrap();
        let names: Vec<_> = entries.iter().map(|e| e.name.as_str()).collect();
        assert!(names.contains(&"sub"));
        assert!(names.contains(&"note.md"));
        assert!(!names.contains(&"skip.txt"));
        assert!(!names.contains(&"md"));
        assert!(!names.contains(&"mdx"));
        assert!(!names.contains(&"markdown"));
        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn create_markdown_creates_an_empty_md_file() {
        let root = tmp("create-markdown");
        reset_dir(&root);

        let created =
            create_markdown(path_string(&root), "draft.md".into(), Some("test".into())).unwrap();

        assert_eq!(created, canonical_string(&root.join("draft.md")));
        assert_eq!(fs::read_to_string(created).unwrap(), "");
        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn create_markdown_rejects_invalid_names_and_overwrite() {
        let root = tmp("create-markdown-invalid");
        reset_dir(&root);
        fs::write(root.join("draft.md"), "existing").unwrap();

        assert!(create_markdown(
            path_string(&root),
            "../draft.md".into(),
            Some("test".into())
        )
        .is_err());
        assert!(create_markdown(
            path_string(&root),
            "nested/draft.md".into(),
            Some("test".into())
        )
        .is_err());
        assert!(
            create_markdown(path_string(&root), "draft.txt".into(), Some("test".into())).is_err()
        );
        assert!(
            create_markdown(path_string(&root), "draft.md".into(), Some("test".into())).is_err()
        );

        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn create_dir_creates_a_directory() {
        let root = tmp("create-dir");
        reset_dir(&root);

        let created = create_dir(path_string(&root), "notes".into(), Some("test".into())).unwrap();

        assert_eq!(created, canonical_string(&root.join("notes")));
        assert!(Path::new(&created).is_dir());
        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn rename_path_renames_markdown_files_without_overwrite() {
        let root = tmp("rename-path");
        reset_dir(&root);
        let source = root.join("draft.md");
        fs::write(&source, "hello").unwrap();
        fs::write(root.join("taken.md"), "occupied").unwrap();

        assert!(rename_path(path_string(&source), "renamed".into(), Some("test".into())).is_err());
        assert!(rename_path(path_string(&source), "taken.md".into(), Some("test".into())).is_err());

        let renamed = rename_path(
            path_string(&source),
            "renamed.md".into(),
            Some("test".into()),
        )
        .unwrap();

        assert_eq!(renamed, canonical_string(&root.join("renamed.md")));
        assert_eq!(fs::read_to_string(&renamed).unwrap(), "hello");
        assert!(!source.exists());
        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn rename_path_changes_only_case_for_file_and_directory() {
        let root = tmp("rename-case");
        reset_dir(&root);
        let file = root.join("draft.md");
        fs::write(&file, "hello").unwrap();
        let renamed =
            rename_path(path_string(&file), "DRAFT.md".into(), Some("test".into())).unwrap();
        assert_eq!(
            renamed,
            path_string(&root.canonicalize().unwrap().join("DRAFT.md"))
        );
        assert_eq!(fs::read_to_string(&renamed).unwrap(), "hello");
        assert!(fs::read_dir(&root)
            .unwrap()
            .any(|entry| entry.unwrap().file_name() == "DRAFT.md"));
        let directory = root.join("notes");
        fs::create_dir(&directory).unwrap();
        fs::write(directory.join("child.md"), "child").unwrap();
        let renamed =
            rename_path(path_string(&directory), "NOTES".into(), Some("test".into())).unwrap();
        assert_eq!(
            fs::read_to_string(Path::new(&renamed).join("child.md")).unwrap(),
            "child"
        );
        assert!(fs::read_dir(&root)
            .unwrap()
            .any(|entry| entry.unwrap().file_name() == "NOTES"));
        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn rename_path_never_replaces_a_distinct_target() {
        let root = tmp("rename-no-replace");
        reset_dir(&root);
        let source = root.join("draft.md");
        let target = root.join("taken.md");
        fs::write(&source, "original").unwrap();
        fs::write(&target, "keep").unwrap();
        assert!(rename_no_replace(&source, &target).is_err());
        assert!(rename_path(path_string(&source), "taken.md".into(), Some("test".into())).is_err());
        assert_eq!(fs::read_to_string(&source).unwrap(), "original");
        assert_eq!(fs::read_to_string(&target).unwrap(), "keep");

        let alias = root.join("DRAFT.md");
        if fs::hard_link(&source, &alias).is_ok() {
            assert!(
                rename_path(path_string(&source), "DRAFT.md".into(), Some("test".into())).is_err()
            );
            assert_eq!(fs::read_to_string(&alias).unwrap(), "original");
        }
        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn case_only_staging_restores_the_source_when_target_is_taken() {
        let root = tmp("rename-case-rollback");
        reset_dir(&root);
        let source = root.join("source.md");
        let target = root.join("taken.md");
        fs::write(&source, "original").unwrap();
        fs::write(&target, "keep").unwrap();

        assert!(rename_case_only(&source, &target).is_err());
        assert_eq!(fs::read_to_string(&source).unwrap(), "original");
        assert_eq!(fs::read_to_string(&target).unwrap(), "keep");
        assert_eq!(fs::read_dir(&root).unwrap().count(), 2);
        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn delete_path_rejects_missing_targets() {
        let root = tmp("delete-missing");
        reset_dir(&root);

        assert!(delete_path(path_string(&root.join("absent.md")), Some("test".into())).is_err());

        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn mutations_reject_paths_outside_authorized_workspace() {
        let root = tmp("unauthorized");
        fs::remove_dir_all(&root).ok();
        fs::create_dir_all(&root).unwrap();

        assert!(
            create_markdown(path_string(&root), "draft.md".into(), Some("test".into())).is_err()
        );
        assert!(create_dir(path_string(&root), "notes".into(), Some("test".into())).is_err());
        let file = root.join("draft.md");
        fs::write(&file, "hello").unwrap();
        assert!(rename_path(path_string(&file), "other.md".into(), Some("test".into())).is_err());
        assert!(delete_path(path_string(&file), Some("test".into())).is_err());
        assert!(file.exists());

        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn settings_and_session_roundtrip() {
        let _guard = config_env_guard();
        let dir = tmp("config");
        reset_dir(&dir);
        std::env::set_var("OMD_CONFIG_DIR", &dir);

        assert_eq!(get_settings().unwrap(), "{}");
        assert_eq!(session_payload_for("main").unwrap(), None);

        save_settings(r#"{"fontSize":18}"#.into()).unwrap();
        assert_eq!(get_settings().unwrap(), r#"{"fontSize":18}"#);

        save_session_shard("main", r#"{"folder":"/test"}"#, None, false).unwrap();
        assert_eq!(
            session_payload_for("main").unwrap().unwrap(),
            r#"{"folder":"/test"}"#
        );

        std::env::remove_var("OMD_CONFIG_DIR");
        fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn listing_and_quick_open_reject_paths_outside_authorized_roots() {
        // SEC-04: these three commands used to skip authorization entirely, so
        // any webview could enumerate (and then search) the whole disk.
        let unauthorized = tmp("sec04-list");
        fs::remove_dir_all(&unauthorized).ok();
        fs::create_dir_all(&unauthorized).unwrap();
        fs::write(unauthorized.join("secret.md"), "secret").unwrap();

        assert!(list_dir_sync(&path_string(&unauthorized), Some("editor-sec04")).is_err());
        assert!(search_markdown_sync(
            &path_string(&unauthorized),
            "secret",
            false,
            Some("editor-sec04")
        )
        .is_err());
        assert!(
            list_markdown_files_sync(&path_string(&unauthorized), Some("editor-sec04")).is_err()
        );

        // After the owning window is granted the root, all three work again.
        crate::auth_scope::authorize_workspace_root("editor-sec04", &unauthorized).unwrap();
        assert_eq!(
            list_dir_sync(&path_string(&unauthorized), Some("editor-sec04"))
                .unwrap()
                .len(),
            1
        );
        assert_eq!(
            search_markdown_sync(
                &path_string(&unauthorized),
                "secret",
                false,
                Some("editor-sec04")
            )
            .unwrap()
            .hits
            .len(),
            1
        );
        assert_eq!(
            list_markdown_files_sync(&path_string(&unauthorized), Some("editor-sec04"))
                .unwrap()
                .paths
                .len(),
            1
        );

        fs::remove_dir_all(unauthorized).ok();
    }

    #[test]
    fn a_grant_for_one_window_does_not_authorize_another() {
        let root = tmp("sec04-per-window");
        fs::create_dir_all(&root).unwrap();
        crate::auth_scope::authorize_workspace_root("editor-own", &root).unwrap();

        assert!(list_dir_sync(&path_string(&root), Some("editor-own")).is_ok());
        assert!(list_dir_sync(&path_string(&root), Some("editor-other")).is_err());

        // Destroying the owning window revokes its access and nothing else.
        crate::auth_scope::revoke_window("editor-own");
        assert!(list_dir_sync(&path_string(&root), Some("editor-own")).is_err());
        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn migrate_dir_files_moves_legacy_files_idempotently() {
        let legacy = tmp("migrate-legacy");
        let target = tmp("migrate-target");
        reset_dir(&legacy);
        reset_dir(&target);
        fs::write(legacy.join("settings.json"), r#"{"fontSize":18}"#).unwrap();
        fs::write(legacy.join("session.json"), r#"{"folder":"/notes"}"#).unwrap();

        migrate_dir_files(&legacy, &target).unwrap();

        assert_eq!(
            fs::read_to_string(target.join("settings.json")).unwrap(),
            r#"{"fontSize":18}"#
        );
        assert_eq!(
            fs::read_to_string(target.join("session.json")).unwrap(),
            r#"{"folder":"/notes"}"#
        );
        assert!(!legacy.exists());

        // A rerun with a stale leftover never overwrites the migrated file.
        fs::create_dir_all(&legacy).unwrap();
        fs::write(legacy.join("settings.json"), r#"{"stale":true}"#).unwrap();
        migrate_dir_files(&legacy, &target).unwrap();
        assert_eq!(
            fs::read_to_string(target.join("settings.json")).unwrap(),
            r#"{"fontSize":18}"#
        );

        fs::remove_dir_all(&legacy).ok();
        fs::remove_dir_all(&target).ok();
    }

    #[test]
    fn migrate_dir_files_keeps_non_empty_legacy_dirs() {
        let legacy = tmp("migrate-legacy-nested");
        let target = tmp("migrate-target-nested");
        reset_dir(&legacy);
        reset_dir(&target);
        fs::write(legacy.join("untitled_1"), "draft").unwrap();
        fs::create_dir_all(legacy.join("sub")).unwrap();

        migrate_dir_files(&legacy, &target).unwrap();

        assert!(target.join("untitled_1").is_file());
        // The leftover subdir keeps the legacy dir in place for a rerun.
        assert!(legacy.is_dir());

        fs::remove_dir_all(&legacy).ok();
        fs::remove_dir_all(&target).ok();
    }
}
