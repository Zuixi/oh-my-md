//! Version-probe cache for `stat_document`'s poll loop.
//!
//! Extracted from `documents.rs` to keep both modules under the size limit; the
//! cache and its keying rules are the only thing here.

use std::collections::HashMap;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::UNIX_EPOCH;

use super::*;

pub(crate) const MAX_VERSION_CACHE_ENTRIES: usize = 512;
const VERSION_PROBE_BUFFER_BYTES: usize = 64 * 1024;

/// Stat-first version probe cache (Spec 05b §14.9).
///
/// The background poll and the watcher probe every open tab on each round; a
/// full read plus blake3 per round keeps a 50 MB file generating IO and
/// allocation pressure. The cache records `requested path → (mtime_ns, size,
/// version)` from the previous probe: matching stat data returns the cached
/// `DocumentVersion` without reading, a mismatch does the full read plus blake3
/// and refills the entry. Entries are bounded by `MAX_VERSION_CACHE_ENTRIES`
/// with LRU eviction so active tabs stay pinned. There is no TTL and no
/// explicit invalidation — stat agreement *is* the contract.
///
/// Accepted residual risk: on a coarse-mtime filesystem (HFS+ has 1 s
/// granularity) an external write of the same size inside one timestamp goes
/// unnoticed until the next stat change; likewise a symlink retargeted to a
/// different file with exactly the same (mtime_ns, size). APFS/ext4/NTFS all
/// have nanosecond or 100 ns granularity.
#[derive(Clone, Default)]
pub struct DocumentVersionCache {
    pub(crate) inner: Arc<Mutex<VersionCacheInner>>,
}

#[derive(Default)]
pub(crate) struct VersionCacheInner {
    pub(crate) entries: HashMap<PathBuf, CachedVersionStat>,
    clock: u64,
    stamps: HashMap<PathBuf, u64>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct CachedVersionStat {
    pub(crate) mtime_ns: i128,
    pub(crate) size: u64,
    pub(crate) version: DocumentVersion,
}

fn cache_path_key(path: &Path) -> PathBuf {
    PathBuf::from(crate::auth_scope::display_path_string(path))
}

impl DocumentVersionCache {
    /// Records a verified `(mtime_ns, size) -> DocumentVersion` entry,
    /// evicting the least-recently-used entry when at capacity.
    pub(crate) fn record_verified(
        &self,
        path: &Path,
        mtime_ns: i128,
        size: u64,
        version: DocumentVersion,
    ) {
        let key = cache_path_key(path);
        let mut inner = self
            .inner
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        inner.clock = inner.clock.wrapping_add(1);
        let stamp = inner.clock;
        if !inner.entries.contains_key(&key) && inner.entries.len() >= MAX_VERSION_CACHE_ENTRIES {
            if let Some(evict_key) = inner
                .entries
                .keys()
                .min_by_key(|k| inner.stamps.get(*k).copied().unwrap_or(0))
                .cloned()
            {
                inner.entries.remove(&evict_key);
                inner.stamps.remove(&evict_key);
            }
        }
        inner.entries.insert(
            key.clone(),
            CachedVersionStat {
                mtime_ns,
                size,
                version,
            },
        );
        inner.stamps.insert(key, stamp);
    }

    pub(crate) fn get_if_fresh(
        &self,
        path: &Path,
        mtime_ns: i128,
        size: u64,
    ) -> Option<DocumentVersion> {
        let key = cache_path_key(path);
        let mut inner = self
            .inner
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let version = {
            let entry = inner.entries.get(&key)?;
            if !version_stat_matches(entry, mtime_ns, size) {
                return None;
            }
            entry.version.clone()
        };
        inner.clock = inner.clock.wrapping_add(1);
        let stamp = inner.clock;
        inner.stamps.insert(key, stamp);
        Some(version)
    }

    pub(crate) fn evict(&self, path: &Path) {
        let key = cache_path_key(path);
        let canonical_key = std::fs::canonicalize(path)
            .ok()
            .map(|canon| cache_path_key(&canon));
        let mut inner = self
            .inner
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        inner.entries.remove(&key);
        inner.stamps.remove(&key);
        if let Some(canon_key) = canonical_key.filter(|k| k != &key) {
            inner.entries.remove(&canon_key);
            inner.stamps.remove(&canon_key);
        }
    }

    /// Primes the cache after a full read only when pre-read and post-read
    /// stats on `resolved` agree and match `byte_length`.
    pub(crate) fn prime_if_consistent(
        &self,
        requested: &Path,
        resolved: &Path,
        pre_stat: Option<(i128, u64)>,
        byte_length: u64,
        version: &DocumentVersion,
    ) {
        let post_stat = std::fs::metadata(resolved)
            .ok()
            .as_ref()
            .and_then(stat_cache_key);
        if let Some((mtime_ns, size)) = verify_consistent_stat(pre_stat, post_stat, byte_length) {
            self.record_verified(requested, mtime_ns, size, version.clone());
        }
    }
}

/// Cache key (mtime_ns, size) from the target metadata. Platforms without a
/// usable `modified()` return None: the cache is bypassed and the read is full.
pub(crate) fn stat_cache_key(metadata: &std::fs::Metadata) -> Option<(i128, u64)> {
    let modified = metadata.modified().ok()?;
    let mtime_ns = match modified.duration_since(UNIX_EPOCH) {
        Ok(duration) => i128::try_from(duration.as_nanos()).ok()?,
        Err(error) => -i128::try_from(error.duration().as_nanos()).ok()?,
    };
    Some((mtime_ns, metadata.len()))
}

/// Pure check: does the disk stat agree with the cached entry?
pub(crate) fn version_stat_matches(entry: &CachedVersionStat, mtime_ns: i128, size: u64) -> bool {
    entry.mtime_ns == mtime_ns && entry.size == size
}

/// Verifies pre/post read stat agreement and exact byte length before priming.
pub(crate) fn verify_consistent_stat(
    pre: Option<(i128, u64)>,
    post: Option<(i128, u64)>,
    byte_length: u64,
) -> Option<(i128, u64)> {
    let (pre_mtime, pre_size) = pre?;
    let (post_mtime, post_size) = post?;
    if pre_mtime == post_mtime && pre_size == post_size && post_size == byte_length {
        Some((post_mtime, post_size))
    } else {
        None
    }
}

pub(crate) fn read_document_version_cached(
    cache: &DocumentVersionCache,
    path: &str,
) -> Result<ExpectedDocumentVersion, DocumentError> {
    let path_buf = validate_requested(path)?;
    // Existence and symlink handling match probe_disk_raw; the target metadata
    // is read first for the stat check. A missing file is a normal answer and
    // evicts the entry, so the map cannot grow unbounded across many files.
    let node_metadata = match std::fs::symlink_metadata(&path_buf) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            cache.evict(&path_buf);
            return Ok(ExpectedDocumentVersion::Missing);
        }
        Err(error) => return Err(map_read_io_error(&path_buf, error)),
    };
    let node_is_symlink = node_metadata.file_type().is_symlink();
    let resolved = match std::fs::canonicalize(&path_buf) {
        Ok(resolved) => resolved,
        Err(error) if error.kind() == io::ErrorKind::NotFound && node_is_symlink => {
            cache.evict(&path_buf);
            return Err(read_failed("symbolic link target is missing"));
        }
        Err(error) => return Err(map_read_io_error(&path_buf, error)),
    };
    let resolved_path = normalized_path_string(&resolved)?;
    let metadata =
        std::fs::metadata(&resolved).map_err(|error| map_read_io_error(&path_buf, error))?;
    require_regular_file(&metadata, &path_buf)?;
    let Some((mtime_ns, size)) = stat_cache_key(&metadata) else {
        // No reliable mtime: neither read nor refill the cache; read fully.
        let version = probe_version_uncached(&resolved, &resolved_path, &path_buf)?;
        return Ok(ExpectedDocumentVersion::Existing { version });
    };

    // Cache-hit path: table lookup plus clone under the lock, no IO. A write
    // landing right after the stat is caught by the next round's mismatch.
    if let Some(version) = cache.get_if_fresh(&path_buf, mtime_ns, size) {
        return Ok(ExpectedDocumentVersion::Existing { version });
    }

    // Miss: full read plus blake3. Two concurrent probes can reach this line;
    // the duplicate read is idempotent and each refills its own stat-checked
    // pairing, which is harmless.
    let version = probe_version_uncached(&resolved, &resolved_path, &path_buf)?;
    // Re-stat after the read (double check): only a pairing whose stat is
    // unchanged is cached. A write landing mid-read makes the (stat, version)
    // pairing untrustworthy; a later redundant read beats caching a mismatch
    // (a mismatch can only cause extra misses, never a wrong hit).
    if let Ok(after) = std::fs::metadata(&resolved) {
        if let Some((mtime_ns_after, size_after)) = stat_cache_key(&after) {
            if mtime_ns_after == mtime_ns && size_after == size {
                cache.record_verified(&path_buf, mtime_ns, size, version.clone());
            }
        }
    }
    Ok(ExpectedDocumentVersion::Existing { version })
}

pub(crate) fn probe_version_uncached(
    resolved: &Path,
    resolved_path: &str,
    error_path: &Path,
) -> Result<DocumentVersion, DocumentError> {
    let (mut file, _metadata) = open_regular_document(resolved, error_path)?;
    let mut hasher = blake3::Hasher::new();
    let mut buf = [0u8; VERSION_PROBE_BUFFER_BYTES];
    loop {
        let read = match file.read(&mut buf) {
            Ok(0) => break,
            Ok(n) => n,
            Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
            Err(error) => return Err(map_read_io_error(error_path, error)),
        };
        hasher.update(&buf[..read]);
    }
    Ok(DocumentVersion {
        resolved_path: crate::auth_scope::simplify_path_str(resolved_path),
        fingerprint: format!("{FINGERPRINT_PREFIX}{}", hasher.finalize().to_hex()),
    })
}

#[cfg(test)]
#[path = "version_cache_tests.rs"]
mod version_cache_tests;
