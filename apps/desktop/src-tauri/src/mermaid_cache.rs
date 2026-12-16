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
//! - Writes go through `crate::scoped_io::atomic_write_disposable` so
//!   concurrent windows never observe torn JSON files without `fsync` overhead;
//!   corrupt or untrusted disk entries self-heal by returning `None`, unlinking
//!   themselves, and pruning their `dimensions.json` key.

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

struct EntryMeta {
    size_bytes: u64,
    mtime_ms: u128,
}

struct RootCacheState {
    dimensions: HashMap<String, StoredDimension>,
    entries: HashMap<String, EntryMeta>,
    total_bytes: u64,
}

fn cache_write_lock() -> &'static Mutex<HashMap<PathBuf, RootCacheState>> {
    static LOCK: OnceLock<Mutex<HashMap<PathBuf, RootCacheState>>> = OnceLock::new();
    LOCK.get_or_init(|| Mutex::new(HashMap::new()))
}

fn canonical_root(root: &Path) -> PathBuf {
    fs::canonicalize(root).unwrap_or_else(|_| root.to_path_buf())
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

enum EntryReadOutcome {
    Valid {
        entry: MermaidCacheEntry,
        size_bytes: u64,
    },
    Missing,
    Io(std::io::Error),
    Invalid {
        unlink: bool,
    },
}

fn try_read_entry_file(path: &Path) -> EntryReadOutcome {
    let bytes = match read_regular_file_capped(path, MERMAID_DISK_CACHE_MAX_ENVELOPE_BYTES) {
        CappedRead::Missing => return EntryReadOutcome::Missing,
        CappedRead::Reject { unlink } => return EntryReadOutcome::Invalid { unlink },
        CappedRead::Io(error) => return EntryReadOutcome::Io(error),
        CappedRead::Bytes(bytes) => bytes,
    };
    let size_bytes = bytes.len() as u64;
    let Ok(envelope) = serde_json::from_slice::<DiskEnvelope>(&bytes) else {
        return EntryReadOutcome::Invalid { unlink: true };
    };
    if envelope.schema_version != ENVELOPE_SCHEMA_VERSION {
        return EntryReadOutcome::Invalid { unlink: true };
    }
    let entry = MermaidCacheEntry {
        id: envelope.id,
        svg: envelope.svg,
        dimensions: envelope.dimensions,
    };
    if validate_entry(&entry).is_err() {
        return EntryReadOutcome::Invalid { unlink: true };
    }
    EntryReadOutcome::Valid { entry, size_bytes }
}

fn self_heal_entry(root: &Path, path: &Path, key: &str) -> Option<MermaidCacheEntry> {
    let mut cache_map = cache_write_lock()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let root_key = canonical_root(root);

    // Revalidate under the write lock before unlinking or pruning so a
    // concurrent `write_entry_to` that replaced the corrupt file is preserved.
    let unlink = match try_read_entry_file(path) {
        EntryReadOutcome::Valid { entry, size_bytes } => {
            if let Some(state) = cache_map.get_mut(&root_key) {
                if !state.entries.contains_key(key) {
                    state.entries.insert(
                        key.to_string(),
                        EntryMeta {
                            size_bytes,
                            mtime_ms: next_monotonic_ms() as u128,
                        },
                    );
                    state.total_bytes = state.total_bytes.saturating_add(size_bytes);
                }
            }
            return Some(entry);
        }
        EntryReadOutcome::Io(error) => {
            log::debug!("mermaid cache entry revalidation read failed: {error}");
            return None;
        }
        EntryReadOutcome::Missing => false,
        EntryReadOutcome::Invalid { unlink } => unlink,
    };

    if unlink {
        let _ = fs::remove_file(path);
    }
    if let Some(state) = cache_map.get_mut(&root_key) {
        if let Some(removed) = state.entries.remove(key) {
            state.total_bytes = state.total_bytes.saturating_sub(removed.size_bytes);
        }
        if state.dimensions.remove(key).is_some() {
            if let Err(error) = persist_dimensions_index_locked(root, &state.dimensions) {
                log::warn!("failed to prune dimensions for self-healed mermaid entry: {error}");
            }
        }
        return None;
    }
    if let Err(error) = prune_dimensions_keys_locked(root, &[key.to_string()]) {
        log::warn!("failed to prune dimensions for self-healed mermaid entry: {error}");
    }
    None
}

pub(crate) fn read_entry_from(root: &Path, key: &str) -> Result<Option<MermaidCacheEntry>, String> {
    if !is_valid_key(key) {
        return Err("invalid Mermaid cache key".into());
    }
    let path = entry_path(root, key);
    match try_read_entry_file(&path) {
        EntryReadOutcome::Valid { entry, .. } => Ok(Some(entry)),
        EntryReadOutcome::Missing => Ok(None),
        EntryReadOutcome::Io(error) => {
            log::debug!("mermaid cache entry read failed: {error}");
            Ok(None)
        }
        EntryReadOutcome::Invalid { .. } => Ok(self_heal_entry(root, &path, key)),
    }
}

#[derive(Clone, Copy)]
pub(crate) struct CacheQuota {
    pub(crate) max_entries: usize,
    pub(crate) max_total_bytes: u64,
}

const DEFAULT_CACHE_QUOTA: CacheQuota = CacheQuota {
    max_entries: MERMAID_DISK_CACHE_MAX_ENTRIES,
    max_total_bytes: MERMAID_DISK_CACHE_MAX_TOTAL_BYTES,
};

pub(crate) fn write_entry_to(
    root: &Path,
    key: &str,
    entry: MermaidCacheEntry,
) -> Result<(), String> {
    write_entry_to_with_quota(root, key, entry, DEFAULT_CACHE_QUOTA)
}

pub(crate) fn write_entry_to_with_quota(
    root: &Path,
    key: &str,
    entry: MermaidCacheEntry,
    quota: CacheQuota,
) -> Result<(), String> {
    if !is_valid_key(key) {
        return Err("invalid Mermaid cache key".into());
    }
    validate_entry(&entry)?;

    let entries_dir = root.join(ENTRIES_DIR_NAME);
    fs::create_dir_all(&entries_dir)
        .map_err(|error| format!("failed to create mermaid cache dir: {error}"))?;
    let root_key = canonical_root(root);

    let envelope = DiskEnvelope {
        schema_version: ENVELOPE_SCHEMA_VERSION,
        id: entry.id,
        svg: entry.svg,
        dimensions: entry.dimensions.clone(),
    };
    let serialized = serde_json::to_vec(&envelope)
        .map_err(|error| format!("failed to serialize mermaid cache entry: {error}"))?;
    let entry_size = serialized.len() as u64;
    if entry_size > MERMAID_DISK_CACHE_MAX_ENVELOPE_BYTES {
        return Err("serialized Mermaid cache entry exceeds size cap".into());
    }

    let mut cache_map = cache_write_lock()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let path = entry_path(root, key);
    crate::scoped_io::atomic_write_disposable(&path, &serialized)?;

    let state = cache_map
        .entry(root_key)
        .or_insert_with(|| hydrate_root_state(root, &entries_dir));
    let mtime_ms = next_monotonic_ms() as u128;
    if let Some(prev) = state.entries.insert(
        key.to_string(),
        EntryMeta {
            size_bytes: entry_size,
            mtime_ms,
        },
    ) {
        state.total_bytes = state.total_bytes.saturating_sub(prev.size_bytes);
    }
    state.total_bytes = state.total_bytes.saturating_add(entry_size);

    let mut dimensions_dirty = update_dimensions_in_state(state, key, entry.dimensions);
    if evict_to_quota_locked(root, state, key, quota) {
        dimensions_dirty = true;
    }
    if dimensions_dirty {
        if let Err(error) = persist_dimensions_index_locked(root, &state.dimensions) {
            log::warn!("failed to persist mermaid dimensions index: {error}");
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
            let mut cache_map = cache_write_lock()
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            let map = read_dimensions_index_locked(root);
            if let Some(state) = cache_map.get_mut(&canonical_root(root)) {
                state.dimensions = map.clone();
            }
            map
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
    crate::scoped_io::atomic_write_disposable(&dimensions_path(root), &bytes)
}

fn hydrate_root_state(root: &Path, entries_dir: &Path) -> RootCacheState {
    let dimensions = read_dimensions_index_locked(root);
    let mut entries = HashMap::new();
    let mut total_bytes = 0u64;
    if let Ok(read_dir) = fs::read_dir(entries_dir) {
        for entry in read_dir.flatten() {
            let path = entry.path();
            let Ok(meta) = fs::symlink_metadata(&path) else {
                continue;
            };
            if !meta.file_type().is_file() {
                continue;
            }
            let Some(key) = path
                .file_name()
                .and_then(|n| n.to_str())
                .and_then(|name| name.strip_suffix(".json"))
                .filter(|stem| is_valid_key(stem))
            else {
                continue;
            };
            let size_bytes = meta.len();
            let mtime_ms = meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map(|d| d.as_millis())
                .unwrap_or(0);
            total_bytes = total_bytes.saturating_add(size_bytes);
            entries.insert(
                key.to_string(),
                EntryMeta {
                    size_bytes,
                    mtime_ms,
                },
            );
        }
    }
    RootCacheState {
        dimensions,
        entries,
        total_bytes,
    }
}

fn update_dimensions_in_state(
    state: &mut RootCacheState,
    key: &str,
    dim: Option<MermaidCachedDimensions>,
) -> bool {
    match dim {
        Some(dim) => {
            state.dimensions.insert(
                key.to_string(),
                StoredDimension {
                    width: dim.width,
                    height: dim.height,
                    updated_at_ms: next_monotonic_ms(),
                },
            );
            while state.dimensions.len() > MERMAID_DISK_CACHE_MAX_DIMENSIONS {
                let Some(victim) = state
                    .dimensions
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
                state.dimensions.remove(&victim);
            }
            true
        }
        None => state.dimensions.remove(key).is_some(),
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

/// Evicts oldest entries from `state` until within both entry and byte caps,
/// never evicting `keep_key`. Returns `true` if `state.dimensions` was modified.
fn evict_to_quota_locked(
    root: &Path,
    state: &mut RootCacheState,
    keep_key: &str,
    quota: CacheQuota,
) -> bool {
    if state.entries.len() <= quota.max_entries && state.total_bytes <= quota.max_total_bytes {
        return false;
    }

    // Evict oldest-mtime files first with deterministic key tie-breaking,
    // while never evicting the entry just written.
    let mut candidates: Vec<(String, u64, u128)> = state
        .entries
        .iter()
        .filter(|(k, _)| k.as_str() != keep_key)
        .map(|(k, meta)| (k.clone(), meta.size_bytes, meta.mtime_ms))
        .collect();
    candidates.sort_by(|(ka, _, ma), (kb, _, mb)| ma.cmp(mb).then_with(|| ka.cmp(kb)));

    let mut dimensions_dirty = false;
    for (victim_key, victim_size, _) in candidates {
        if state.entries.len() <= quota.max_entries && state.total_bytes <= quota.max_total_bytes {
            break;
        }
        match fs::remove_file(entry_path(root, &victim_key)) {
            Ok(()) => {
                state.entries.remove(&victim_key);
                state.total_bytes = state.total_bytes.saturating_sub(victim_size);
                if state.dimensions.remove(&victim_key).is_some() {
                    dimensions_dirty = true;
                }
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                state.entries.remove(&victim_key);
                state.total_bytes = state.total_bytes.saturating_sub(victim_size);
                if state.dimensions.remove(&victim_key).is_some() {
                    dimensions_dirty = true;
                }
            }
            Err(error) => {
                log::warn!("failed to evict mermaid cache entry {victim_key}.json: {error}");
            }
        }
    }
    dimensions_dirty
}

pub(crate) fn clear_cache_dir(root: &Path) -> Result<(), String> {
    let mut cache_map = cache_write_lock()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    cache_map.remove(&canonical_root(root));
    cache_map.remove(root);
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
