//! Content-addressed persistent Mermaid SVG & intrinsic dimension cache stored
//! under the OS-standard `app_cache_dir()/mermaid-svg-v1/`.
//!
//! Security & durability invariants:
//! - Keys must be exact 64-char lowercase hex digests (`[0-9a-f]{64}`); no raw
//!   renderer paths ever enter this module.
//! - Every write and read validates envelope schema, byte caps, finite positive
//!   dimensions, and structural SVG safety rules (`mermaid_svg_safety.rs`).
//! - Reads reject symlinks and non-regular files (using `scoped_io::open_regular_file`
//!   so POSIX FIFOs cannot block `spawn_blocking` workers) and enforce a strict
//!   post-read byte cap via `Read::take(max + 1)`.
//! - Writes go through `crate::atomic_write` so concurrent windows never observe
//!   torn JSON files; corrupt or untrusted disk entries self-heal by returning
//!   `None`, unlinking themselves, and pruning their `dimensions.json` key.

use std::collections::HashMap;
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tauri::Manager;

#[path = "mermaid_svg_safety.rs"]
mod svg_safety;

pub(crate) const MERMAID_DISK_CACHE_KEY_HEX_LEN: usize = 64;
pub(crate) const MERMAID_DISK_CACHE_MAX_SVG_BYTES: u64 = 1024 * 1024;
pub(crate) const MERMAID_DISK_CACHE_MAX_ENVELOPE_BYTES: u64 = 1536 * 1024;
pub(crate) const MERMAID_DISK_CACHE_MAX_TOTAL_BYTES: u64 = 32 * 1024 * 1024;
pub(crate) const MERMAID_DISK_CACHE_MAX_ENTRIES: usize = 512;
pub(crate) const MERMAID_DISK_CACHE_MAX_DIMENSIONS: usize = 1024;
pub(crate) const MERMAID_DISK_CACHE_MAX_ID_BYTES: usize = 128;
pub(crate) const MERMAID_DISK_CACHE_MAX_DIMENSION_PX: u32 = 100000;

const CACHE_DIR_NAME: &str = "mermaid-svg-v1";
const ENTRIES_DIR_NAME: &str = "entries";
const DIMENSIONS_FILE_NAME: &str = "dimensions.json";
const ENVELOPE_SCHEMA_VERSION: u32 = 1;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MermaidCachedDimensions {
    pub width: f64,
    pub height: f64,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MermaidCacheEntry {
    pub id: String,
    pub svg: String,
    pub dimensions: Option<MermaidCachedDimensions>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct DiskEnvelope {
    schema_version: u32,
    id: String,
    svg: String,
    dimensions: Option<MermaidCachedDimensions>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StoredDimension {
    width: f64,
    height: f64,
    #[serde(default)]
    updated_at_ms: u64,
}

enum CappedRead {
    Missing,
    Reject { unlink: bool },
    Bytes(Vec<u8>),
    Io(std::io::Error),
}

fn cache_write_lock() -> &'static Mutex<()> {
    static LOCK: OnceLock<Mutex<()>> = OnceLock::new();
    LOCK.get_or_init(|| Mutex::new(()))
}

fn next_monotonic_ms() -> u64 {
    static LAST_TS: AtomicU64 = AtomicU64::new(0);
    let wall = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(1);
    let mut prev = LAST_TS.load(Ordering::Relaxed);
    loop {
        let next = wall.max(prev.saturating_add(1));
        match LAST_TS.compare_exchange_weak(prev, next, Ordering::SeqCst, Ordering::Relaxed) {
            Ok(_) => return next,
            Err(actual) => prev = actual,
        }
    }
}

pub(crate) fn is_valid_key(key: &str) -> bool {
    key.len() == MERMAID_DISK_CACHE_KEY_HEX_LEN
        && key.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

fn is_valid_dimensions(dim: &MermaidCachedDimensions) -> bool {
    let max_px = MERMAID_DISK_CACHE_MAX_DIMENSION_PX as f64;
    dim.width.is_finite()
        && dim.height.is_finite()
        && dim.width > 0.0
        && dim.height > 0.0
        && dim.width <= max_px
        && dim.height <= max_px
}

pub(crate) fn is_safe_svg(svg: &str) -> bool {
    svg_safety::is_safe_svg(svg, MERMAID_DISK_CACHE_MAX_SVG_BYTES)
}

fn validate_entry(entry: &MermaidCacheEntry) -> Result<(), String> {
    if entry.id.is_empty()
        || entry.id.len() > MERMAID_DISK_CACHE_MAX_ID_BYTES
        || !entry.id.bytes().all(|b| b.is_ascii_graphic())
    {
        return Err("invalid Mermaid cache entry id".into());
    }
    if !is_safe_svg(&entry.svg) {
        return Err("unsafe or malformed Mermaid SVG payload".into());
    }
    if let Some(dim) = &entry.dimensions {
        if !is_valid_dimensions(dim) {
            return Err("invalid Mermaid SVG dimensions".into());
        }
    }
    Ok(())
}

fn cache_root(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let base = app
        .path()
        .app_cache_dir()
        .map_err(|error| format!("unable to resolve app cache dir: {error}"))?;
    Ok(base.join(CACHE_DIR_NAME))
}

fn entry_path(root: &Path, key: &str) -> PathBuf {
    root.join(ENTRIES_DIR_NAME).join(format!("{key}.json"))
}

fn dimensions_path(root: &Path) -> PathBuf {
    root.join(DIMENSIONS_FILE_NAME)
}

/// Opens a cache file without following symlinks (`O_NOFOLLOW` on Unix) and
/// without blocking on POSIX FIFOs (`O_NONBLOCK` + `fstat`), closing the
/// symlink-swap TOCTOU window between `symlink_metadata` and `open`.
fn open_regular_file_nofollow(path: &Path) -> std::io::Result<(fs::File, fs::Metadata)> {
    #[cfg(unix)]
    {
        use std::os::fd::AsRawFd;
        use std::os::unix::fs::OpenOptionsExt;

        let file = fs::OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_NONBLOCK | libc::O_NOFOLLOW)
            .open(path)?;
        let metadata = file.metadata()?;
        if !metadata.is_file() {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidInput,
                "path is not a regular file",
            ));
        }
        let fd = file.as_raw_fd();
        let flags = unsafe { libc::fcntl(fd, libc::F_GETFL) };
        if flags >= 0 {
            let _ = unsafe { libc::fcntl(fd, libc::F_SETFL, flags & !libc::O_NONBLOCK) };
        }
        Ok((file, metadata))
    }
    #[cfg(not(unix))]
    {
        crate::scoped_io::open_regular_file(path)
    }
}

fn read_regular_file_capped(path: &Path, max_bytes: u64) -> CappedRead {
    let pre_meta = match fs::symlink_metadata(path) {
        Ok(meta) => meta,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return CappedRead::Missing,
        Err(error) => return CappedRead::Io(error),
    };
    let ft = pre_meta.file_type();
    if ft.is_symlink() {
        return CappedRead::Reject { unlink: true };
    }
    if !ft.is_file() {
        return CappedRead::Reject { unlink: false };
    }
    if pre_meta.len() > max_bytes {
        return CappedRead::Reject { unlink: true };
    }

    let (file, open_meta) = match open_regular_file_nofollow(path) {
        Ok(pair) => pair,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return CappedRead::Missing,
        #[cfg(unix)]
        Err(error) if error.raw_os_error() == Some(libc::ELOOP) => {
            return CappedRead::Reject { unlink: true };
        }
        Err(error) if error.kind() == std::io::ErrorKind::InvalidInput => {
            return CappedRead::Reject { unlink: false };
        }
        Err(error) => return CappedRead::Io(error),
    };
    if open_meta.len() > max_bytes {
        return CappedRead::Reject { unlink: true };
    }

    let mut bytes = Vec::with_capacity(open_meta.len().min(max_bytes) as usize);
    if let Err(error) = file
        .take(max_bytes.saturating_add(1))
        .read_to_end(&mut bytes)
    {
        return CappedRead::Io(error);
    }
    if (bytes.len() as u64) > max_bytes {
        return CappedRead::Reject { unlink: true };
    }
    CappedRead::Bytes(bytes)
}

fn self_heal_entry(root: &Path, path: &Path, key: &str, unlink: bool) {
    let _guard = cache_write_lock()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    if unlink {
        let _ = fs::remove_file(path);
    }
    if let Err(error) = prune_dimensions_keys_locked(root, &[key.to_string()]) {
        log::warn!("failed to prune dimensions for self-healed mermaid entry: {error}");
    }
}

pub(crate) fn read_entry_from(root: &Path, key: &str) -> Result<Option<MermaidCacheEntry>, String> {
    if !is_valid_key(key) {
        return Err("invalid Mermaid cache key".into());
    }
    let path = entry_path(root, key);
    let bytes = match read_regular_file_capped(&path, MERMAID_DISK_CACHE_MAX_ENVELOPE_BYTES) {
        CappedRead::Missing => return Ok(None),
        CappedRead::Reject { unlink } => {
            self_heal_entry(root, &path, key, unlink);
            return Ok(None);
        }
        CappedRead::Io(error) => {
            log::debug!("mermaid cache entry read failed: {error}");
            return Ok(None);
        }
        CappedRead::Bytes(bytes) => bytes,
    };

    let Ok(envelope) = serde_json::from_slice::<DiskEnvelope>(&bytes) else {
        self_heal_entry(root, &path, key, true);
        return Ok(None);
    };
    if envelope.schema_version != ENVELOPE_SCHEMA_VERSION {
        self_heal_entry(root, &path, key, true);
        return Ok(None);
    }
    let entry = MermaidCacheEntry {
        id: envelope.id,
        svg: envelope.svg,
        dimensions: envelope.dimensions,
    };
    if validate_entry(&entry).is_err() {
        self_heal_entry(root, &path, key, true);
        return Ok(None);
    }
    Ok(Some(entry))
}

pub(crate) fn write_entry_to(
    root: &Path,
    key: &str,
    entry: MermaidCacheEntry,
) -> Result<(), String> {
    if !is_valid_key(key) {
        return Err("invalid Mermaid cache key".into());
    }
    validate_entry(&entry)?;

    let entries_dir = root.join(ENTRIES_DIR_NAME);
    fs::create_dir_all(&entries_dir)
        .map_err(|error| format!("failed to create mermaid cache dir: {error}"))?;

    let envelope = DiskEnvelope {
        schema_version: ENVELOPE_SCHEMA_VERSION,
        id: entry.id,
        svg: entry.svg,
        dimensions: entry.dimensions.clone(),
    };
    let serialized = serde_json::to_vec(&envelope)
        .map_err(|error| format!("failed to serialize mermaid cache entry: {error}"))?;
    if (serialized.len() as u64) > MERMAID_DISK_CACHE_MAX_ENVELOPE_BYTES {
        return Err("serialized Mermaid cache entry exceeds size cap".into());
    }

    let _guard = cache_write_lock()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let path = entry_path(root, key);
    crate::atomic_write(&path, &serialized)?;

    if let Err(error) = update_dimensions_index_locked(root, key, entry.dimensions) {
        log::warn!("failed to update mermaid dimensions index: {error}");
    }
    match enforce_quota_locked(&entries_dir, key) {
        Ok(evicted) if !evicted.is_empty() => {
            if let Err(error) = prune_dimensions_keys_locked(root, &evicted) {
                log::warn!("failed to prune evicted mermaid dimensions: {error}");
            }
        }
        Ok(_) => {}
        Err(error) => {
            log::warn!("failed to enforce mermaid cache quota: {error}");
        }
    }
    Ok(())
}

enum DimensionsRead {
    Valid(HashMap<String, StoredDimension>),
    Empty,
    Corrupt { unlink: bool },
}

fn try_read_dimensions_index(root: &Path) -> DimensionsRead {
    let path = dimensions_path(root);
    let bytes = match read_regular_file_capped(&path, MERMAID_DISK_CACHE_MAX_ENVELOPE_BYTES) {
        CappedRead::Bytes(bytes) => bytes,
        CappedRead::Reject { unlink } => return DimensionsRead::Corrupt { unlink },
        CappedRead::Missing => return DimensionsRead::Empty,
        CappedRead::Io(error) => {
            log::debug!("mermaid dimensions index read failed: {error}");
            return DimensionsRead::Empty;
        }
    };
    let Ok(parsed) = serde_json::from_slice::<HashMap<String, StoredDimension>>(&bytes) else {
        return DimensionsRead::Corrupt { unlink: true };
    };
    let mut valid: Vec<(String, StoredDimension)> = parsed
        .into_iter()
        .filter(|(k, v)| {
            is_valid_key(k)
                && is_valid_dimensions(&MermaidCachedDimensions {
                    width: v.width,
                    height: v.height,
                })
        })
        .collect();
    if valid.len() > MERMAID_DISK_CACHE_MAX_DIMENSIONS {
        // Keep newest entries deterministically when truncating oversized files.
        valid.sort_by(|(ka, va), (kb, vb)| {
            vb.updated_at_ms
                .cmp(&va.updated_at_ms)
                .then_with(|| kb.cmp(ka))
        });
        valid.truncate(MERMAID_DISK_CACHE_MAX_DIMENSIONS);
    }
    DimensionsRead::Valid(valid.into_iter().collect())
}

fn read_dimensions_index_locked(root: &Path) -> HashMap<String, StoredDimension> {
    match try_read_dimensions_index(root) {
        DimensionsRead::Valid(map) => map,
        DimensionsRead::Empty => HashMap::new(),
        DimensionsRead::Corrupt { unlink } => {
            if unlink {
                let _ = fs::remove_file(dimensions_path(root));
            }
            HashMap::new()
        }
    }
}

pub(crate) fn read_dimensions_from(
    root: &Path,
) -> Result<HashMap<String, MermaidCachedDimensions>, String> {
    let stored = match try_read_dimensions_index(root) {
        DimensionsRead::Valid(map) => map,
        DimensionsRead::Empty => HashMap::new(),
        DimensionsRead::Corrupt { .. } => {
            // Revalidate under the write lock before removing so a concurrent
            // atomic update cannot be unlinked by a stale reader.
            let _guard = cache_write_lock()
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            read_dimensions_index_locked(root)
        }
    };
    Ok(stored
        .into_iter()
        .map(|(k, v)| {
            (
                k,
                MermaidCachedDimensions {
                    width: v.width,
                    height: v.height,
                },
            )
        })
        .collect())
}

fn persist_dimensions_index_locked(
    root: &Path,
    index: &HashMap<String, StoredDimension>,
) -> Result<(), String> {
    let bytes = serde_json::to_vec(index)
        .map_err(|error| format!("failed to serialize mermaid dimensions: {error}"))?;
    crate::atomic_write(&dimensions_path(root), &bytes)
}

fn update_dimensions_index_locked(
    root: &Path,
    key: &str,
    dim: Option<MermaidCachedDimensions>,
) -> Result<(), String> {
    let mut index = read_dimensions_index_locked(root);
    match dim {
        Some(dim) => {
            index.insert(
                key.to_string(),
                StoredDimension {
                    width: dim.width,
                    height: dim.height,
                    updated_at_ms: next_monotonic_ms(),
                },
            );
            while index.len() > MERMAID_DISK_CACHE_MAX_DIMENSIONS {
                let Some(victim) = index
                    .iter()
                    .filter(|(k, _)| k.as_str() != key)
                    .min_by(|(ka, va), (kb, vb)| {
                        va.updated_at_ms
                            .cmp(&vb.updated_at_ms)
                            .then_with(|| ka.cmp(kb))
                    })
                    .map(|(k, _)| k.clone())
                else {
                    break;
                };
                index.remove(&victim);
            }
            persist_dimensions_index_locked(root, &index)
        }
        None => {
            if index.remove(key).is_some() {
                persist_dimensions_index_locked(root, &index)?;
            }
            Ok(())
        }
    }
}

fn prune_dimensions_keys_locked(root: &Path, keys: &[String]) -> Result<(), String> {
    if keys.is_empty() || !dimensions_path(root).exists() {
        return Ok(());
    }
    let mut index = read_dimensions_index_locked(root);
    let mut changed = false;
    for key in keys {
        if index.remove(key).is_some() {
            changed = true;
        }
    }
    if changed {
        persist_dimensions_index_locked(root, &index)?;
    }
    Ok(())
}

fn enforce_quota_locked(entries_dir: &Path, keep_key: &str) -> Result<Vec<String>, String> {
    let keep_name = format!("{keep_key}.json");
    let mut records: Vec<(PathBuf, String, u64, SystemTime, bool)> = Vec::new();
    let mut total_bytes: u64 = 0;

    let read_dir = fs::read_dir(entries_dir)
        .map_err(|error| format!("failed to scan mermaid cache dir: {error}"))?;
    for entry in read_dir.flatten() {
        let path = entry.path();
        let Ok(meta) = fs::symlink_metadata(&path) else {
            continue;
        };
        if !meta.file_type().is_file() {
            continue;
        }
        let file_name = path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("")
            .to_string();
        let size = meta.len();
        let mtime = meta.modified().unwrap_or(UNIX_EPOCH);
        let is_keep = file_name == keep_name;
        total_bytes = total_bytes.saturating_add(size);
        records.push((path, file_name, size, mtime, is_keep));
    }

    if records.len() <= MERMAID_DISK_CACHE_MAX_ENTRIES
        && total_bytes <= MERMAID_DISK_CACHE_MAX_TOTAL_BYTES
    {
        return Ok(Vec::new());
    }

    // Evict oldest-mtime files first with deterministic filename tie-breaking,
    // while never evicting the entry just written.
    records.sort_by(
        |(_, name_a, _, mtime_a, keep_a), (_, name_b, _, mtime_b, keep_b)| {
            keep_a
                .cmp(keep_b)
                .then_with(|| mtime_a.cmp(mtime_b))
                .then_with(|| name_a.cmp(name_b))
        },
    );

    let mut count = records.len();
    let mut evicted_keys = Vec::new();
    for (path, file_name, size, _, is_keep) in records {
        if count <= MERMAID_DISK_CACHE_MAX_ENTRIES
            && total_bytes <= MERMAID_DISK_CACHE_MAX_TOTAL_BYTES
        {
            break;
        }
        if is_keep {
            continue;
        }
        match fs::remove_file(&path) {
            Ok(()) => {
                count = count.saturating_sub(1);
                total_bytes = total_bytes.saturating_sub(size);
                if let Some(stem) = file_name.strip_suffix(".json") {
                    if is_valid_key(stem) {
                        evicted_keys.push(stem.to_string());
                    }
                }
            }
            Err(error) => {
                log::warn!("failed to evict mermaid cache entry {file_name}: {error}");
            }
        }
    }
    Ok(evicted_keys)
}

pub(crate) fn clear_cache_dir(root: &Path) -> Result<(), String> {
    let _guard = cache_write_lock()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    match fs::remove_dir_all(root) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(format!("failed to clear mermaid cache: {error}")),
    }
}

/// Removes abandoned `atomic_write` staging files from the Mermaid disk cache
/// root and `entries/` subdirectory during startup housekeeping.
pub(crate) fn sweep_stale_staging(app: &tauri::AppHandle) -> usize {
    let Ok(root) = cache_root(app) else {
        return 0;
    };
    sweep_stale_staging_in(&root, crate::temp_sweep::STALE_TEMP_AGE)
}

pub(crate) fn sweep_stale_staging_in(root: &Path, max_age: Duration) -> usize {
    crate::temp_sweep::sweep_stale_entries_older_than(root, max_age)
        + crate::temp_sweep::sweep_stale_entries_older_than(&root.join(ENTRIES_DIR_NAME), max_age)
}

#[tauri::command]
pub async fn mermaid_cache_get(
    app: tauri::AppHandle,
    key: String,
) -> Result<Option<MermaidCacheEntry>, String> {
    let root = cache_root(&app)?;
    crate::blocked("mermaid cache get", move || read_entry_from(&root, &key)).await
}

#[tauri::command]
pub async fn mermaid_cache_put(
    app: tauri::AppHandle,
    key: String,
    entry: MermaidCacheEntry,
) -> Result<(), String> {
    let root = cache_root(&app)?;
    crate::blocked("mermaid cache put", move || {
        write_entry_to(&root, &key, entry)
    })
    .await
}

#[tauri::command]
pub async fn mermaid_cache_dimensions(
    app: tauri::AppHandle,
) -> Result<HashMap<String, MermaidCachedDimensions>, String> {
    let root = cache_root(&app)?;
    crate::blocked("mermaid cache dimensions", move || {
        read_dimensions_from(&root)
    })
    .await
}

#[tauri::command]
pub async fn mermaid_cache_clear(app: tauri::AppHandle) -> Result<(), String> {
    let root = cache_root(&app)?;
    crate::blocked("mermaid cache clear", move || clear_cache_dir(&root)).await
}

#[cfg(test)]
#[path = "mermaid_cache_tests.rs"]
mod tests;
