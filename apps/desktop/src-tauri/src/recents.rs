//! Recent-file list persistence.
//!
//! The list used to live in `localStorage`, so the webview both wrote it and
//! re-read it as "trusted": whatever it stored came back as a path the editor
//! was willing to open. It now lives in `config_dir/recents.json`, is validated
//! on write (authorized for the calling window, or already persisted), and every
//! loaded entry is granted to the window that asked for it.

use std::collections::HashMap;
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{LazyLock, Mutex, MutexGuard};

const RECENTS_FILE_NAME: &str = "recents.json";

/// Serializes read/write of `recents.json` and caches the parsed list per
/// `recents_path()` so menu/save validation avoids redundant disk reads while
/// staying isolated across `OMD_CONFIG_DIR` overrides in tests.
static RECENTS_LOCK: LazyLock<Mutex<HashMap<PathBuf, Vec<String>>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

static MENU_GENERATION: MenuGenerationGate = MenuGenerationGate::new();

struct MenuGenerationGate {
    next_ticket: AtomicU64,
    latest_valid: AtomicU64,
}

impl MenuGenerationGate {
    const fn new() -> Self {
        Self {
            next_ticket: AtomicU64::new(0),
            latest_valid: AtomicU64::new(0),
        }
    }

    fn next_ticket(&self) -> u64 {
        self.next_ticket.fetch_add(1, Ordering::SeqCst) + 1
    }

    fn claim_if_latest(&self, ticket: u64) -> bool {
        self.latest_valid.fetch_max(ticket, Ordering::SeqCst) < ticket
    }

    fn is_current(&self, ticket: u64) -> bool {
        self.latest_valid.load(Ordering::SeqCst) == ticket
    }
}

fn lock() -> MutexGuard<'static, HashMap<PathBuf, Vec<String>>> {
    RECENTS_LOCK
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn recents_path() -> PathBuf {
    crate::workspace::config_dir().join(RECENTS_FILE_NAME)
}

/// A recent entry is an absolute path without `.`/`..` components. Anything else
/// is a caller bug or an injection attempt, never a document.
fn valid_recent_path(path: &str) -> bool {
    !path.is_empty()
        && Path::new(path).is_absolute()
        && !Path::new(path)
            .components()
            .any(|component| matches!(component, Component::CurDir | Component::ParentDir))
}

fn read_persisted() -> Vec<String> {
    let Ok(raw) = std::fs::read_to_string(recents_path()) else {
        return Vec::new();
    };
    let Ok(paths) = serde_json::from_str::<Vec<String>>(&raw) else {
        // A corrupt list is not worth failing a startup over: the user loses
        // ordering, not documents, and the next save rewrites it.
        return Vec::new();
    };
    let mut out = Vec::with_capacity(paths.len().min(crate::MAX_RECENT_FILES));
    for raw_path in paths {
        if !valid_recent_path(&raw_path) {
            continue;
        }
        let simplified = crate::auth_scope::simplify_path_str(&raw_path);
        if !out.contains(&simplified) {
            out.push(simplified);
            if out.len() >= crate::MAX_RECENT_FILES {
                break;
            }
        }
    }
    out
}

fn cached_persisted(cache: &mut HashMap<PathBuf, Vec<String>>) -> Vec<String> {
    let key = recents_path();
    if let Some(paths) = cache.get(&key) {
        return paths.clone();
    }
    let paths = read_persisted();
    cache.insert(key, paths.clone());
    paths
}

fn write_persisted_locked(
    cache: &mut HashMap<PathBuf, Vec<String>>,
    paths: &[String],
) -> Result<(), String> {
    let directory = crate::workspace::config_dir();
    std::fs::create_dir_all(&directory).map_err(|error| error.to_string())?;
    let json = serde_json::to_string(paths).map_err(|error| error.to_string())?;
    let path = recents_path();
    crate::atomic_write(&path, json.as_bytes())?;
    cache.insert(path, paths.to_vec());
    Ok(())
}

#[cfg(test)]
fn write_persisted(paths: &[String]) -> Result<(), String> {
    let mut cache = lock();
    write_persisted_locked(&mut cache, paths)
}

fn normalize_and_validate_recent_paths(
    window_label: &str,
    paths: &[String],
    persisted: &[String],
) -> Result<Vec<String>, String> {
    if paths.len() > crate::MAX_RECENT_FILES {
        return Err("too many recent files".into());
    }
    let mut normalized = Vec::with_capacity(paths.len());
    for path in paths {
        if !valid_recent_path(path) {
            return Err("recent path is invalid".into());
        }
        let simplified = crate::auth_scope::simplify_path_str(path);
        if !persisted.iter().any(|entry| entry == &simplified)
            && crate::auth_scope::assert_file_or_workspace_authorized(
                Some(window_label),
                Path::new(&simplified),
            )
            .is_err()
        {
            return Err("recent path was not authorized".into());
        }
        if !normalized.contains(&simplified) {
            normalized.push(simplified);
        }
    }
    Ok(normalized)
}

/// Validates a list the native menu is about to show. Every path must either be
/// authorized for the calling window or already be in the persisted file —
/// otherwise a compromised renderer could seed the menu with arbitrary paths and
/// rely on the menu item to open them.
fn validate_recent_paths_on_blocking(
    window_label: &str,
    paths: &[String],
) -> Result<Vec<String>, String> {
    let persisted = {
        let mut cache = lock();
        cached_persisted(&mut cache)
    };
    normalize_and_validate_recent_paths(window_label, paths, &persisted)
}

#[cfg(test)]
pub fn validate_recent_paths_for_menu(window_label: &str, paths: &[String]) -> Result<(), String> {
    validate_recent_paths_on_blocking(window_label, paths).map(|_| ())
}

/// Reads the persisted list and grants every entry to the asking window, so a
/// recent file opens after a restart without a dialog.
fn load_for_window(window_label: &str) -> Vec<String> {
    let paths = {
        let mut cache = lock();
        cached_persisted(&mut cache)
    };
    for path in &paths {
        let _ = crate::auth_scope::authorize_document_file(window_label, Path::new(path));
    }
    paths
}

/// Re-authorizes one persisted recent entry for the asking window at the
/// moment it is opened. Covers closing a tab, switching folders, and opening
/// in a second window without trusting a renderer-supplied path list.
fn authorize_recent_file_for_window(window_label: &str, path: &str) -> Result<(), String> {
    if !valid_recent_path(path) {
        return Err("recent path is invalid".into());
    }
    let requested = crate::auth_scope::simplify_path_str(path);
    let persisted = {
        let mut cache = lock();
        cached_persisted(&mut cache)
    };
    let Some(entry) = persisted.iter().find(|entry| **entry == requested) else {
        return Err("path is not a recent file".into());
    };
    crate::auth_scope::authorize_standalone_document_file(window_label, Path::new(entry))
        .map(|_| ())
        .map_err(|error| format!("recent file authorization failed: {error}"))
}

pub async fn set_recent_files(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    paths: Vec<String>,
) -> Result<(), String> {
    let label = window.label().to_string();
    let ticket = MENU_GENERATION.next_ticket();
    let validated = crate::blocked("recent files", move || {
        validate_recent_paths_on_blocking(&label, &paths)
    })
    .await?;

    if !cfg!(target_os = "macos") {
        return Ok(());
    }
    if !MENU_GENERATION.claim_if_latest(ticket) {
        return Ok(());
    }

    let (tx, rx) = tokio::sync::oneshot::channel();
    let app_for_main = app.clone();
    app.run_on_main_thread(move || {
        let result = if MENU_GENERATION.is_current(ticket) {
            crate::menu::set_recent_files(&app_for_main, &validated)
        } else {
            Ok(())
        };
        let _ = tx.send(result);
    })
    .map_err(|error| error.to_string())?;
    rx.await
        .map_err(|error| format!("recent files menu update cancelled: {error}"))?
}

#[tauri::command]
pub async fn get_recent_files(window: tauri::WebviewWindow) -> Result<Vec<String>, String> {
    let label = window.label().to_string();
    crate::blocked("recent files", move || Ok(load_for_window(&label))).await
}

#[tauri::command]
pub async fn authorize_recent_file(
    window: tauri::WebviewWindow,
    path: String,
) -> Result<(), String> {
    let label = window.label().to_string();
    crate::blocked("recent file authorization", move || {
        authorize_recent_file_for_window(&label, &path)
    })
    .await
}

#[tauri::command]
pub async fn save_recent_files(
    window: tauri::WebviewWindow,
    paths: Vec<String>,
) -> Result<(), String> {
    let label = window.label().to_string();
    crate::blocked("recent files", move || {
        let persisted = {
            let mut cache = lock();
            cached_persisted(&mut cache)
        };
        let normalized = normalize_and_validate_recent_paths(&label, &paths, &persisted)?;
        let mut cache = lock();
        write_persisted_locked(&mut cache, &normalized)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::workspace::config_env_guard;

    fn tmp(name: &str) -> PathBuf {
        let path = std::env::temp_dir().join(format!("omd-recents-{}-{name}", std::process::id()));
        std::fs::remove_dir_all(&path).ok();
        std::fs::create_dir_all(&path).unwrap();
        path
    }

    /// Redirects the config dir for one test and returns both directories.
    fn isolated(name: &str) -> (PathBuf, PathBuf) {
        let config = tmp(&format!("{name}-config"));
        std::env::set_var("OMD_CONFIG_DIR", &config);
        (tmp(&format!("{name}-notes")), config)
    }

    fn cleanup(notes: &Path, config: &Path) {
        std::env::remove_var("OMD_CONFIG_DIR");
        std::fs::remove_dir_all(config).ok();
        std::fs::remove_dir_all(notes).ok();
    }

    fn path_string(path: &Path) -> String {
        path.to_string_lossy().into_owned()
    }

    #[test]
    fn recent_paths_round_trip_through_the_config_file() {
        let _guard = config_env_guard();
        let (notes, config) = isolated("roundtrip");
        let paths = vec![
            path_string(&notes.join("a.md")),
            path_string(&notes.join("b.md")),
        ];

        write_persisted(&paths).unwrap();

        assert_eq!(read_persisted(), paths);
        assert!(recents_path().starts_with(&config));
        cleanup(&notes, &config);
    }

    #[test]
    fn missing_and_corrupt_state_degrade_to_an_empty_list() {
        let _guard = config_env_guard();
        let (notes, config) = isolated("degrade");
        assert!(read_persisted().is_empty());

        std::fs::write(
            recents_path().parent().unwrap().join(RECENTS_FILE_NAME),
            "not json {{{",
        )
        .unwrap();
        assert!(read_persisted().is_empty());

        // Entries that are not absolute paths are dropped on read, and the list
        // is capped so a hostile file cannot grow it without bound.
        let poisoned: Vec<String> = std::iter::once("relative.md".to_string())
            .chain(
                (0..crate::MAX_RECENT_FILES + 5)
                    .map(|i| path_string(&notes.join(format!("{i}.md")))),
            )
            .collect();
        std::fs::write(recents_path(), serde_json::to_string(&poisoned).unwrap()).unwrap();
        let loaded = read_persisted();
        assert_eq!(loaded.len(), crate::MAX_RECENT_FILES);
        assert!(!loaded.iter().any(|path| path == "relative.md"));
        cleanup(&notes, &config);
    }

    #[test]
    fn malformed_and_oversized_lists_are_refused() {
        let _guard = config_env_guard();
        let (notes, config) = isolated("refuse");
        let too_many: Vec<String> = (0..crate::MAX_RECENT_FILES + 1)
            .map(|i| path_string(&notes.join(format!("{i}.md"))))
            .collect();

        assert!(validate_recent_paths_for_menu("recents-w", &too_many).is_err());
        assert!(validate_recent_paths_for_menu("recents-w", &[String::new()]).is_err());
        assert!(validate_recent_paths_for_menu("recents-w", &["relative.md".into()]).is_err());
        assert!(validate_recent_paths_for_menu(
            "recents-w",
            &[path_string(&notes.join("../etc.md"))]
        )
        .is_err());
        // A path the window never opened is not a recent file yet.
        assert!(
            validate_recent_paths_for_menu("recents-w", &[path_string(&notes.join("a.md"))])
                .is_err()
        );

        crate::auth_scope::authorize_document_file("recents-w", &notes.join("a.md")).unwrap();
        assert!(
            validate_recent_paths_for_menu("recents-w", &[path_string(&notes.join("a.md"))])
                .is_ok()
        );
        cleanup(&notes, &config);
    }

    #[test]
    fn a_persisted_path_stays_valid_for_another_window() {
        let _guard = config_env_guard();
        let (notes, config) = isolated("persisted");
        let doc = notes.join("kept.md");
        std::fs::write(&doc, "x").unwrap();
        let paths = vec![path_string(&doc)];

        // A second window has no grant for the file, but the list is already on
        // disk, so re-saving it stays allowed (it can only shrink, never grow).
        write_persisted(&paths).unwrap();

        assert!(validate_recent_paths_for_menu("other-w", &paths).is_ok());
        assert!(
            validate_recent_paths_for_menu("other-w", &[path_string(&notes.join("new.md"))])
                .is_err()
        );
        cleanup(&notes, &config);
    }

    #[test]
    fn loading_grants_every_persisted_path_to_the_asking_window() {
        let _guard = config_env_guard();
        let (notes, config) = isolated("grant");
        let doc = notes.join("opened.md");
        std::fs::write(&doc, "x").unwrap();
        let paths = vec![path_string(&doc)];
        write_persisted(&paths).unwrap();

        assert_eq!(load_for_window("load-w"), paths);
        assert!(
            crate::auth_scope::assert_file_or_workspace_authorized(Some("load-w"), &doc).is_ok()
        );
        // Only the asking window is granted.
        assert!(
            crate::auth_scope::assert_file_or_workspace_authorized(Some("other-w"), &doc).is_err()
        );
        cleanup(&notes, &config);
    }

    #[test]
    fn persisted_cache_is_isolated_across_config_dir_changes() {
        let _guard = config_env_guard();
        let (notes_a, config_a) = isolated("cache-a");
        let doc_a = notes_a.join("a.md");
        std::fs::write(&doc_a, "a").unwrap();
        let paths_a = vec![path_string(&doc_a)];
        write_persisted(&paths_a).unwrap();
        assert_eq!(load_for_window("iso-a"), paths_a);

        // Switch OMD_CONFIG_DIR to a second directory: cached entries from A
        // must never leak into B.
        let (notes_b, config_b) = isolated("cache-b");
        assert!(load_for_window("iso-b").is_empty());
        assert!(validate_recent_paths_for_menu("iso-b", &paths_a).is_err());

        cleanup(&notes_a, &config_a);
        cleanup(&notes_b, &config_b);
    }

    #[test]
    fn reopening_a_closed_recent_reauthorizes_only_persisted_entries() {
        let _guard = config_env_guard();
        let (notes, config) = isolated("reopen");
        let recent = notes.join("recent.md");
        let other = notes.join("other.md");
        std::fs::write(&recent, "x").unwrap();
        std::fs::write(&other, "y").unwrap();
        let paths = vec![path_string(&recent)];
        write_persisted(&paths).unwrap();

        let label = "recent-reopen-w";
        load_for_window(label);
        assert!(
            crate::auth_scope::assert_file_or_workspace_authorized(Some(label), &recent).is_ok()
        );
        crate::auth_scope::revoke_document_file_if_inactive(label, &recent, &[]);
        assert!(
            crate::auth_scope::assert_file_or_workspace_authorized(Some(label), &recent).is_err()
        );

        authorize_recent_file_for_window(label, &path_string(&recent)).unwrap();
        assert!(
            crate::auth_scope::assert_file_or_workspace_authorized(Some(label), &recent).is_ok()
        );

        // A second window or a post-switch window re-authorizes from the same list.
        let other_root = notes.join("other-root");
        std::fs::create_dir_all(&other_root).unwrap();
        crate::auth_scope::replace_workspace_root(label, &other_root).unwrap();
        authorize_recent_file_for_window("recent-second-w", &path_string(&recent)).unwrap();
        assert!(crate::auth_scope::assert_file_or_workspace_authorized(
            Some("recent-second-w"),
            &recent
        )
        .is_ok());

        let error = authorize_recent_file_for_window(label, &path_string(&other)).unwrap_err();
        assert!(error.contains("not a recent file"), "{error}");
        assert!(
            crate::auth_scope::assert_file_or_workspace_authorized(Some(label), &other).is_err()
        );
        crate::auth_scope::revoke_window(label);
        crate::auth_scope::revoke_window("recent-second-w");
        cleanup(&notes, &config);
    }

    #[test]
    fn set_recent_files_rejects_unauthorized_paths_fail_closed() {
        let _guard = config_env_guard();
        let (notes, config) = isolated("fail-closed");
        let unauthorized = notes.join("secret.md");
        std::fs::write(&unauthorized, "secret").unwrap();

        let err = validate_recent_paths_on_blocking("unauth-win", &[path_string(&unauthorized)])
            .unwrap_err();
        assert!(err.contains("not authorized"), "{err}");

        cleanup(&notes, &config);
    }

    #[test]
    fn menu_generation_gate_drops_stale_and_invalid_completions() {
        let gate = MenuGenerationGate::new();
        let t1 = gate.next_ticket();
        let t2 = gate.next_ticket();
        let t3_invalid = gate.next_ticket();

        // An invalid newer ticket never claims a generation, so t2 can still land.
        assert!(!gate.is_current(t3_invalid));
        assert!(gate.claim_if_latest(t2));
        assert!(gate.is_current(t2));

        // Stale t1 finishing after t2 is rejected both at claim and on main-thread check.
        assert!(!gate.claim_if_latest(t1));
        assert!(!gate.is_current(t1));
        assert!(gate.is_current(t2));
    }

    #[test]
    fn self_heals_verbatim_paths_in_recents_and_still_authorizes() {
        let _guard = config_env_guard();
        let (notes, config) = isolated("self-heal");
        let doc = notes.join("verbatim.md");
        std::fs::write(&doc, "# v").unwrap();
        let canonical = std::fs::canonicalize(&doc).unwrap();
        let expected = crate::auth_scope::display_path_string(&canonical);

        std::fs::write(
            recents_path(),
            serde_json::to_string(&vec![canonical.to_string_lossy().into_owned()]).unwrap(),
        )
        .unwrap();

        let loaded = load_for_window("heal-w");
        assert_eq!(loaded, vec![expected.clone()]);
        assert!(!loaded[0].starts_with(r"\\?\"));
        assert!(
            crate::auth_scope::assert_file_or_workspace_authorized(Some("heal-w"), &doc).is_ok()
        );
        assert_eq!(
            validate_recent_paths_on_blocking(
                "heal-w",
                &[canonical.to_string_lossy().into_owned()]
            )
            .unwrap(),
            vec![expected]
        );
        cleanup(&notes, &config);
    }
}
