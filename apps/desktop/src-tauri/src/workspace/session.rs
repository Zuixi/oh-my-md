//! Per-window session shards persisted in `session.json`.
//!
//! All windows share one file under `config_dir()`, serialized by
//! [`SessionFileLock`]. A small stat-validated in-memory cache eliminates the
//! redundant disk read + JSON parse when `save_session_state` reads the
//! existing shard for validation immediately before calling `save_session_shard`.

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::SystemTime;

use crate::auth_scope::simplify_path_str;
use crate::windows::WindowBounds;

use super::config_dir;

/// `session.json` schema marker. A file without this exact value is a legacy
/// v1 flat SavedSessionState and reads as `main`'s payload; the next save
/// persists it as a schema-2 shard (migration on first read).
const SESSION_SCHEMA_VERSION: u64 = 2;

/// Public because the diagnostics bundle copies the same file: a second
/// literal there would silently stop finding it after a rename.
pub const SESSION_FILE_NAME: &str = "session.json";

const MAX_CACHED_SESSIONS: usize = 16;

/// Serializes read-modify-write cycles over `session.json`: all windows
/// share one file, so concurrent shard saves from different webviews must
/// not interleave their read-modify-write windows. Managed in lib.rs; the
/// `_at` store functions stay lock-free so tests can drive them directly.
#[derive(Default)]
pub struct SessionFileLock(Mutex<()>);

impl SessionFileLock {
    pub(crate) fn lock(&self) -> std::sync::MutexGuard<'_, ()> {
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }
}

/// One window's persisted shard. `payload` is the frontend's
/// `SavedSessionState` JSON embedded verbatim; bounds/maximized are captured
/// by the save command for restore.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
struct SessionShard {
    payload: serde_json::Value,
    #[serde(default)]
    bounds: Option<WindowBounds>,
    #[serde(default)]
    maximized: bool,
}

/// On-disk shape: `{ "schema": 2, "windows": { "<label>": <shard> } }`.
/// BTreeMap keeps the serialized file deterministic across saves.
#[derive(Serialize)]
struct SessionFile<'a> {
    schema: u64,
    windows: &'a BTreeMap<String, SessionShard>,
}

/// In-memory view of the session file. Missing, unreadable, and malformed
/// files all read as an empty snapshot (the flat store's tolerance); the
/// next save rewrites a clean v2 file.
#[derive(Clone, Default)]
struct SessionSnapshot {
    windows: BTreeMap<String, SessionShard>,
}

/// A restored window's label and geometry, consumed by the restore flow.
#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SessionWindowEntry {
    pub label: String,
    pub bounds: Option<WindowBounds>,
    pub maximized: bool,
}

#[derive(Clone, Copy, PartialEq, Eq)]
struct FileStamp {
    len: u64,
    modified: SystemTime,
}

struct CachedSession {
    path: PathBuf,
    stamp: FileStamp,
    snapshot: SessionSnapshot,
}

static SESSION_CACHE: Mutex<Vec<CachedSession>> = Mutex::new(Vec::new());

fn session_file_at(root: &Path) -> PathBuf {
    root.join(SESSION_FILE_NAME)
}

fn file_stamp(path: &Path) -> Option<FileStamp> {
    let metadata = fs::metadata(path).ok()?;
    let modified = metadata.modified().ok()?;
    Some(FileStamp {
        len: metadata.len(),
        modified,
    })
}

fn invalidate_cached_session(path: &Path) {
    let mut cache = SESSION_CACHE.lock().unwrap_or_else(|e| e.into_inner());
    cache.retain(|entry| entry.path != path);
}

fn store_cached_session(path: PathBuf, stamp: FileStamp, snapshot: SessionSnapshot) {
    let mut cache = SESSION_CACHE.lock().unwrap_or_else(|e| e.into_inner());
    cache.retain(|entry| entry.path != path);
    if cache.len() >= MAX_CACHED_SESSIONS {
        cache.remove(0);
    }
    cache.push(CachedSession {
        path,
        stamp,
        snapshot,
    });
}

fn normalize_string_field(map: &mut serde_json::Map<String, serde_json::Value>, key: &str) {
    if let Some(serde_json::Value::String(text)) = map.get_mut(key) {
        if !text.is_empty() {
            *text = simplify_path_str(text);
        }
    }
}

/// Self-heals Windows `\\?\` verbatim prefixes in `SavedSessionState` payloads
/// (`folder`, `openPaths`, `activePath`, and `hotExitTabs[].path`).
fn normalize_session_payload(payload: &mut serde_json::Value) {
    let Some(map) = payload.as_object_mut() else {
        return;
    };
    normalize_string_field(map, "folder");
    normalize_string_field(map, "activePath");
    if let Some(serde_json::Value::Array(paths)) = map.get_mut("openPaths") {
        for item in paths {
            if let serde_json::Value::String(text) = item {
                if !text.is_empty() {
                    *text = simplify_path_str(text);
                }
            }
        }
    }
    if let Some(serde_json::Value::Array(tabs)) = map.get_mut("hotExitTabs") {
        for tab in tabs {
            if let Some(tab_map) = tab.as_object_mut() {
                normalize_string_field(tab_map, "path");
            }
        }
    }
}

fn parse_session_snapshot(raw: &str) -> SessionSnapshot {
    let Ok(mut value) = serde_json::from_str::<serde_json::Value>(raw) else {
        return SessionSnapshot::default();
    };
    if value.get("schema").and_then(|schema| schema.as_u64()) == Some(SESSION_SCHEMA_VERSION) {
        let mut windows = BTreeMap::new();
        if let Some(entries) = value.get_mut("windows").and_then(|w| w.as_object_mut()) {
            for (label, entry) in entries.iter_mut() {
                // Skip a malformed shard instead of losing the whole file.
                if let Ok(mut shard) = serde_json::from_value::<SessionShard>(std::mem::take(entry))
                {
                    normalize_session_payload(&mut shard.payload);
                    windows.insert(label.clone(), shard);
                }
            }
        }
        SessionSnapshot { windows }
    } else if value.is_object() {
        // Legacy v1: the whole document is a single SavedSessionState owned
        // by `main`.
        normalize_session_payload(&mut value);
        SessionSnapshot {
            windows: BTreeMap::from([(
                "main".to_string(),
                SessionShard {
                    payload: value,
                    bounds: None,
                    maximized: false,
                },
            )]),
        }
    } else {
        SessionSnapshot::default()
    }
}

fn read_session_snapshot_with_cache_status(root: &Path) -> (SessionSnapshot, bool) {
    let file_path = session_file_at(root);
    let Some(stamp) = file_stamp(&file_path) else {
        invalidate_cached_session(&file_path);
        return (SessionSnapshot::default(), false);
    };
    {
        let cache = SESSION_CACHE.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(entry) = cache
            .iter()
            .find(|entry| entry.path == file_path && entry.stamp == stamp)
        {
            return (entry.snapshot.clone(), true);
        }
    }
    let Ok(raw) = fs::read_to_string(&file_path) else {
        invalidate_cached_session(&file_path);
        return (SessionSnapshot::default(), false);
    };
    let snapshot = parse_session_snapshot(&raw);
    store_cached_session(file_path, stamp, snapshot.clone());
    (snapshot, false)
}

fn read_session_snapshot_at(root: &Path) -> SessionSnapshot {
    read_session_snapshot_with_cache_status(root).0
}

fn write_session_snapshot_at(root: &Path, snapshot: &SessionSnapshot) -> Result<(), String> {
    fs::create_dir_all(root).map_err(|e| e.to_string())?;
    let file = SessionFile {
        schema: SESSION_SCHEMA_VERSION,
        windows: &snapshot.windows,
    };
    let json = serde_json::to_string(&file).map_err(|e| e.to_string())?;
    let file_path = session_file_at(root);
    crate::atomic_write(&file_path, json.as_bytes())?;
    if let Some(stamp) = file_stamp(&file_path) {
        store_cached_session(file_path, stamp, snapshot.clone());
    } else {
        invalidate_cached_session(&file_path);
    }
    Ok(())
}

fn session_payload_for_at(root: &Path, label: &str) -> Result<Option<String>, String> {
    read_session_snapshot_at(root)
        .windows
        .get(label)
        .map(|shard| serde_json::to_string(&shard.payload).map_err(|e| e.to_string()))
        .transpose()
}

fn save_session_shard_at(
    root: &Path,
    label: &str,
    contents: &str,
    bounds: Option<WindowBounds>,
    maximized: bool,
) -> Result<(), String> {
    let mut payload = serde_json::from_str(contents)
        .map_err(|e| format!("session payload is not valid JSON: {e}"))?;
    normalize_session_payload(&mut payload);
    let mut snapshot = read_session_snapshot_at(root);
    snapshot.windows.insert(
        label.to_string(),
        SessionShard {
            payload,
            bounds,
            maximized,
        },
    );
    write_session_snapshot_at(root, &snapshot)
}

fn remove_session_shard_at(root: &Path, label: &str) -> Result<(), String> {
    let mut snapshot = read_session_snapshot_at(root);
    if snapshot.windows.remove(label).is_none() {
        // Nothing changed; skip the disk write.
        return Ok(());
    }
    write_session_snapshot_at(root, &snapshot)
}

fn list_session_windows_at(root: &Path) -> Result<Vec<SessionWindowEntry>, String> {
    let mut entries: Vec<SessionWindowEntry> = read_session_snapshot_at(root)
        .windows
        .into_iter()
        .map(|(label, shard)| SessionWindowEntry {
            label,
            bounds: shard.bounds,
            maximized: shard.maximized,
        })
        .collect();
    entries.sort_by_key(|entry| session_window_order(&entry.label));
    Ok(entries)
}

/// Deterministic restore order: `main` first, then `editor-N` ascending by N
/// (numeric — "editor-10" must not sort before "editor-2"), other labels
/// last in lexicographic order.
fn session_window_order(label: &str) -> (u8, u64, String) {
    if label == "main" {
        (0, 0, String::new())
    } else if let Some(n) = label
        .strip_prefix("editor-")
        .and_then(|n| n.parse::<u64>().ok())
    {
        (1, n, String::new())
    } else {
        (2, 0, label.to_string())
    }
}

pub fn session_payload_for(label: &str) -> Result<Option<String>, String> {
    session_payload_for_at(&config_dir(), label)
}

pub fn save_session_shard(
    label: &str,
    contents: &str,
    bounds: Option<WindowBounds>,
    maximized: bool,
) -> Result<(), String> {
    save_session_shard_at(&config_dir(), label, contents, bounds, maximized)
}

/// Session-close cleanup, called from the CloseRequested flush finisher.
pub fn remove_session_shard(label: &str) -> Result<(), String> {
    remove_session_shard_at(&config_dir(), label)
}

pub fn list_session_windows() -> Result<Vec<SessionWindowEntry>, String> {
    list_session_windows_at(&config_dir())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn session_shard_roundtrip_and_removal() {
        let root = tempfile::tempdir().unwrap();
        save_session_shard_at(
            root.path(),
            "main",
            r#"{"folder":null,"openPaths":["/a.md"],"activePath":"/a.md"}"#,
            None,
            false,
        )
        .unwrap();
        save_session_shard_at(
            root.path(),
            "editor-2",
            r#"{"folder":"/d","openPaths":[],"activePath":null}"#,
            Some(WindowBounds::logical(10, 20, 800, 600)),
            true,
        )
        .unwrap();
        // second save for the same label merges, not clobbers other windows
        save_session_shard_at(
            root.path(),
            "main",
            r#"{"folder":null,"openPaths":[],"activePath":null}"#,
            None,
            false,
        )
        .unwrap();
        assert_eq!(list_session_windows_at(root.path()).unwrap().len(), 2);
        assert_eq!(
            list_session_windows_at(root.path()).unwrap()[0].label,
            "main",
            "main is always first"
        );
        assert!(session_payload_for_at(root.path(), "editor-2")
            .unwrap()
            .unwrap()
            .contains("/d"));
        assert!(session_payload_for_at(root.path(), "editor-3")
            .unwrap()
            .is_none());
        remove_session_shard_at(root.path(), "editor-2").unwrap();
        assert!(session_payload_for_at(root.path(), "editor-2")
            .unwrap()
            .is_none());
    }

    #[test]
    fn legacy_session_file_migrates_to_main_shard() {
        let root = tempfile::tempdir().unwrap();
        std::fs::write(
            root.path().join("session.json"),
            r#"{"folder":"/tmp","openPaths":["/tmp/x.md"],"activePath":"/tmp/x.md"}"#,
        )
        .unwrap();
        let payload = session_payload_for_at(root.path(), "main").unwrap();
        assert!(payload.unwrap().contains("/tmp/x.md"));
    }

    #[test]
    fn session_windows_sort_main_first_then_editor_numbers_ascending() {
        let root = tempfile::tempdir().unwrap();
        // "editor-10" sorts before "editor-2" lexicographically; the store
        // must order by the numeric suffix instead.
        for label in ["editor-10", "editor-2", "zeta", "alpha", "main"] {
            save_session_shard_at(root.path(), label, "{}", None, false).unwrap();
        }
        let labels: Vec<String> = list_session_windows_at(root.path())
            .unwrap()
            .into_iter()
            .map(|entry| entry.label)
            .collect();
        assert_eq!(
            labels,
            vec!["main", "editor-2", "editor-10", "alpha", "zeta"]
        );
    }

    #[test]
    fn malformed_session_file_reads_as_empty_and_self_heals_on_save() {
        let root = tempfile::tempdir().unwrap();
        std::fs::write(root.path().join("session.json"), "not json {{{").unwrap();
        assert!(list_session_windows_at(root.path()).unwrap().is_empty());
        assert!(session_payload_for_at(root.path(), "main")
            .unwrap()
            .is_none());
        save_session_shard_at(root.path(), "main", r#"{"folder":null}"#, None, false).unwrap();
        let raw = fs::read_to_string(root.path().join("session.json")).unwrap();
        assert!(raw.contains(r#""schema":2"#), "save writes v2: {raw}");
        assert!(session_payload_for_at(root.path(), "main")
            .unwrap()
            .is_some());
    }

    #[test]
    fn window_bounds_and_entry_serialize_camel_case() {
        // IPC wire assertion (AGENTS.md casing rule). The bounds payload itself
        // is pinned in window_bounds.rs; this pins the shard envelope.
        assert_eq!(
            serde_json::to_string(&WindowBounds::physical(1, 2, 3, 4)).unwrap(),
            r#"{"x":1,"y":2,"width":3,"height":4,"logical":false}"#
        );
        assert_eq!(
            serde_json::to_string(&SessionWindowEntry {
                label: "editor-2".into(),
                bounds: None,
                maximized: true
            })
            .unwrap(),
            r#"{"label":"editor-2","bounds":null,"maximized":true}"#
        );
    }

    #[test]
    fn session_snapshot_cache_eliminates_redundant_read_and_refreshes_on_mutation() {
        let root = tempfile::tempdir().unwrap();
        save_session_shard_at(root.path(), "main", r#"{"openPaths":[]}"#, None, false).unwrap();

        let (snap, hit) = read_session_snapshot_with_cache_status(root.path());
        assert!(hit, "write populates cache for immediate validation/read");
        assert!(snap.windows.contains_key("main"));

        // Simulates save_session_state's read-validate-save sequence: after
        // removing from disk and reading once, the second read hits the cache.
        invalidate_cached_session(&session_file_at(root.path()));
        let (_, first_hit) = read_session_snapshot_with_cache_status(root.path());
        assert!(!first_hit);
        let (_, second_hit) = read_session_snapshot_with_cache_status(root.path());
        assert!(second_hit);

        // Removing a shard updates the cache so the next read reflects removal.
        remove_session_shard_at(root.path(), "main").unwrap();
        let (after_remove, hit_after_remove) = read_session_snapshot_with_cache_status(root.path());
        assert!(hit_after_remove);
        assert!(!after_remove.windows.contains_key("main"));
    }

    #[test]
    fn self_heals_verbatim_paths_in_persisted_session_shards() {
        let root = tempfile::tempdir().unwrap();
        let doc = root.path().join("note.md");
        fs::write(&doc, "# hi").unwrap();
        let canonical_dir = fs::canonicalize(root.path()).unwrap();
        let canonical_doc = fs::canonicalize(&doc).unwrap();
        let expected_dir = crate::auth_scope::display_path_string(&canonical_dir);
        let expected_doc = crate::auth_scope::display_path_string(&canonical_doc);

        let on_disk = serde_json::json!({
            "schema": 2,
            "windows": {
                "main": {
                    "payload": {
                        "folder": canonical_dir.to_string_lossy(),
                        "openPaths": [canonical_doc.to_string_lossy()],
                        "activePath": canonical_doc.to_string_lossy(),
                        "hotExitTabs": [
                            { "path": canonical_doc.to_string_lossy(), "title": "note.md" },
                            { "path": null, "title": "Untitled" }
                        ]
                    },
                    "bounds": null,
                    "maximized": false
                }
            }
        });
        fs::write(
            root.path().join(SESSION_FILE_NAME),
            serde_json::to_string(&on_disk).unwrap(),
        )
        .unwrap();

        let loaded: serde_json::Value = serde_json::from_str(
            &session_payload_for_at(root.path(), "main")
                .unwrap()
                .unwrap(),
        )
        .unwrap();
        assert_eq!(loaded["folder"].as_str(), Some(expected_dir.as_str()));
        assert_eq!(loaded["activePath"].as_str(), Some(expected_doc.as_str()));
        assert_eq!(loaded["openPaths"][0].as_str(), Some(expected_doc.as_str()));
        assert_eq!(
            loaded["hotExitTabs"][0]["path"].as_str(),
            Some(expected_doc.as_str())
        );
        assert!(loaded["hotExitTabs"][1]["path"].is_null());
    }
}
