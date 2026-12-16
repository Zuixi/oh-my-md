//! Filesystem metadata preservation, parent directory durability sync, and
//! throttled post-save staging sweep helpers for guarded document saves.

use std::collections::HashMap;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};

use super::super::{DocumentError, SaveDurability};

const MAX_SWEEP_COOLDOWN_ENTRIES: usize = 256;
const PARENT_SWEEP_COOLDOWN: Duration = crate::temp_sweep::STALE_TEMP_AGE;

static PARENT_SWEEP_TIMESTAMPS: LazyLock<Mutex<HashMap<PathBuf, Instant>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

#[cfg(target_os = "macos")]
const REQUIRED_XATTRS: [&str; 2] = [
    "com.apple.FinderInfo",
    "com.apple.metadata:_kMDItemUserTags",
];

#[cfg(target_os = "macos")]
const SKIPPED_XATTRS: [&str; 2] = ["com.apple.quarantine", "com.apple.provenance"];

pub(crate) fn copy_metadata(source: &Path, dest: &Path) -> Result<(), DocumentError> {
    let metadata = fs::metadata(source).map_err(|error| map_metadata_error(source, error))?;
    fs::set_permissions(dest, metadata.permissions())
        .map_err(|error| map_metadata_error(dest, error))?;

    #[cfg(unix)]
    copy_xattrs(source, dest)?;

    Ok(())
}

#[cfg(unix)]
fn copy_xattrs(source: &Path, dest: &Path) -> Result<(), DocumentError> {
    let names = match xattr::list(source) {
        Ok(names) => names.collect::<Vec<_>>(),
        Err(error) => {
            eprintln!(
                "[documents] xattr list failed for {}: {error}",
                source.display()
            );
            Vec::new()
        }
    };

    for name in names {
        let name_str = name.to_string_lossy();

        #[cfg(target_os = "macos")]
        if SKIPPED_XATTRS
            .iter()
            .any(|skipped| *skipped == name_str.as_ref())
        {
            continue;
        }

        let value = match xattr::get(source, &name) {
            Ok(Some(value)) => value,
            Ok(None) => continue,
            Err(error) => {
                #[cfg(target_os = "macos")]
                if is_required_xattr(&name_str) {
                    return Err(metadata_failed(format!(
                        "failed to read required xattr {name_str} on {}: {error}",
                        source.display()
                    )));
                }
                eprintln!("[documents] xattr read failed: name={name_str} error={error}");
                continue;
            }
        };

        if let Err(error) = xattr::set(dest, &name, &value) {
            #[cfg(target_os = "macos")]
            if is_required_xattr(&name_str) {
                return Err(metadata_failed(format!(
                    "failed to write required xattr {name_str} on {}: {error}",
                    dest.display()
                )));
            }
            eprintln!("[documents] xattr write failed: name={name_str} error={error}");
        }
    }

    Ok(())
}

#[cfg(target_os = "macos")]
fn is_required_xattr(name: &str) -> bool {
    REQUIRED_XATTRS.contains(&name)
}

#[cfg(target_os = "macos")]
fn metadata_failed(message: impl Into<String>) -> DocumentError {
    DocumentError::MetadataFailed(message.into())
}

fn map_metadata_error(path: &Path, error: io::Error) -> DocumentError {
    eprintln!("[documents] metadata error: path={path:?} error={error}");
    if error.kind() == io::ErrorKind::PermissionDenied {
        DocumentError::PermissionDenied(error.to_string())
    } else {
        DocumentError::MetadataFailed(error.to_string())
    }
}

pub(crate) fn sync_parent(parent: &Path) -> SaveDurability {
    // On Windows, FlushFileBuffers (called by sync_all) requires write access
    // to the handle, but directories cannot be opened with write access, so a
    // real directory sync is not available. NTFS already provides strong
    // durability guarantees, so a present directory is treated as durable.
    // A missing directory still downgrades: durability cannot be guaranteed if
    // the parent does not exist.
    #[cfg(windows)]
    {
        if !parent.is_dir() {
            eprintln!("[documents] parent sync failed for {}", parent.display());
            return SaveDurability::DirectorySyncFailed;
        }
        SaveDurability::Durable
    }
    #[cfg(not(windows))]
    match fs::File::open(parent).and_then(|dir| dir.sync_all()) {
        Ok(()) => SaveDurability::Durable,
        Err(error) => {
            eprintln!(
                "[documents] parent sync failed for {}: {error}",
                parent.display()
            );
            SaveDurability::DirectorySyncFailed
        }
    }
}

pub(super) fn maybe_sweep_parent(parent: &Path, force: bool) {
    maybe_sweep_parent_with(
        &PARENT_SWEEP_TIMESTAMPS,
        parent,
        Instant::now(),
        PARENT_SWEEP_COOLDOWN,
        force,
        crate::temp_sweep::sweep_stale_entries,
    );
}

pub(crate) fn maybe_sweep_parent_with(
    cache: &Mutex<HashMap<PathBuf, Instant>>,
    parent: &Path,
    now: Instant,
    cooldown: Duration,
    force: bool,
    sweep_fn: impl FnOnce(&Path) -> usize,
) -> bool {
    let should_sweep = {
        let mut map = cache
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let expired = map
            .get(parent)
            .is_none_or(|last| now.saturating_duration_since(*last) >= cooldown);
        if force || expired {
            if !map.contains_key(parent) && map.len() >= MAX_SWEEP_COOLDOWN_ENTRIES {
                if let Some(oldest_key) =
                    map.iter().min_by_key(|(_, &ts)| ts).map(|(k, _)| k.clone())
                {
                    map.remove(&oldest_key);
                }
            }
            map.insert(parent.to_path_buf(), now);
            true
        } else {
            false
        }
    };
    if should_sweep {
        sweep_fn(parent);
    }
    should_sweep
}
