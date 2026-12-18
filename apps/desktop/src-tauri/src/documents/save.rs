use std::fs::{self, File, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};

#[path = "save_meta.rs"]
mod save_meta;

use save_meta::maybe_sweep_parent;
#[cfg(test)]
pub(crate) use save_meta::maybe_sweep_parent_with;
pub(crate) use save_meta::{copy_metadata, sync_parent};

use super::{
    fingerprint, normalized_path_string, probe_disk, resolve_document_target, resolve_path_key,
    stat_cache_key, validate_requested, version_cache, DiskProbe, DocumentCoordinator,
    DocumentError, DocumentVersion, DocumentVersionCache, ExpectedDocumentVersion, ResolvedTarget,
    SaveDocumentResult, SaveDurability,
};
use crate::logging::path_field;

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum DiskVersionProbe {
    Missing,
    Existing {
        version: DocumentVersion,
        node_is_symlink: bool,
    },
    DanglingSymlink,
}

/// Streaming version-only disk probe (64 KiB fixed buffer into blake3, O(1) RAM,
/// zero UTF-8 validation or line counting) for guarded-save happy paths.
pub(crate) fn probe_disk_version(path: &Path) -> Result<DiskVersionProbe, DocumentError> {
    let (resolved, node_is_symlink) = match resolve_document_target(path)? {
        ResolvedTarget::Missing => return Ok(DiskVersionProbe::Missing),
        ResolvedTarget::DanglingSymlink => return Ok(DiskVersionProbe::DanglingSymlink),
        ResolvedTarget::Existing {
            resolved,
            node_is_symlink,
        } => (resolved, node_is_symlink),
    };
    let resolved_path = normalized_path_string(&resolved)?;
    let version = version_cache::probe_version_uncached(&resolved, &resolved_path, path)?;
    Ok(DiskVersionProbe::Existing {
        version,
        node_is_symlink,
    })
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum VersionCheck {
    Match,
    Conflict(SaveDocumentResult),
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum VerifiedDiskState {
    MatchMissing,
    MatchExisting { resolved_path: String },
    Conflict(SaveDocumentResult),
}

enum DiskVersionRef<'a> {
    Missing,
    DanglingSymlink,
    Existing {
        version: &'a DocumentVersion,
        node_is_symlink: bool,
    },
}

enum FastVersionCheck {
    MatchMissing,
    MatchExisting { resolved_path: String },
    Conflict(SaveDocumentResult),
    NeedsSnapshotForConflict,
}

fn compare_version_parts(
    expected: &ExpectedDocumentVersion,
    disk: DiskVersionRef<'_>,
    requested_path: &str,
) -> FastVersionCheck {
    match (expected, disk) {
        (ExpectedDocumentVersion::Missing, DiskVersionRef::Missing) => {
            FastVersionCheck::MatchMissing
        }
        (
            ExpectedDocumentVersion::Missing,
            DiskVersionRef::Existing {
                node_is_symlink: false,
                ..
            },
        ) => FastVersionCheck::NeedsSnapshotForConflict,
        (ExpectedDocumentVersion::Missing, DiskVersionRef::Existing { .. })
        | (ExpectedDocumentVersion::Missing, DiskVersionRef::DanglingSymlink) => {
            FastVersionCheck::Conflict(SaveDocumentResult::UnexpectedSymlinkConflict {
                requested_path: crate::auth_scope::simplify_path_str(requested_path),
            })
        }
        (ExpectedDocumentVersion::Existing { .. }, DiskVersionRef::Missing) => {
            FastVersionCheck::Conflict(SaveDocumentResult::DeletedConflict {
                requested_path: crate::auth_scope::simplify_path_str(requested_path),
            })
        }
        (ExpectedDocumentVersion::Existing { .. }, DiskVersionRef::DanglingSymlink) => {
            FastVersionCheck::Conflict(SaveDocumentResult::PathChangedConflict {
                requested_path: crate::auth_scope::simplify_path_str(requested_path),
            })
        }
        (
            ExpectedDocumentVersion::Existing { version },
            DiskVersionRef::Existing {
                version: disk_ver, ..
            },
        ) => {
            if crate::auth_scope::simplify_path_str(&version.resolved_path)
                != crate::auth_scope::simplify_path_str(&disk_ver.resolved_path)
            {
                FastVersionCheck::Conflict(SaveDocumentResult::PathChangedConflict {
                    requested_path: crate::auth_scope::simplify_path_str(requested_path),
                })
            } else if version.fingerprint != disk_ver.fingerprint {
                FastVersionCheck::NeedsSnapshotForConflict
            } else {
                FastVersionCheck::MatchExisting {
                    resolved_path: disk_ver.resolved_path.clone(),
                }
            }
        }
    }
}

pub(crate) fn compare_expected(
    expected: &ExpectedDocumentVersion,
    probe: &DiskProbe,
    requested_path: &str,
) -> VersionCheck {
    let disk_ref = match probe {
        DiskProbe::Missing => DiskVersionRef::Missing,
        DiskProbe::DanglingSymlink => DiskVersionRef::DanglingSymlink,
        DiskProbe::Existing {
            snapshot,
            node_is_symlink,
        } => DiskVersionRef::Existing {
            version: &snapshot.version,
            node_is_symlink: *node_is_symlink,
        },
    };
    match compare_version_parts(expected, disk_ref, requested_path) {
        FastVersionCheck::MatchMissing | FastVersionCheck::MatchExisting { .. } => {
            VersionCheck::Match
        }
        FastVersionCheck::Conflict(result) => VersionCheck::Conflict(result),
        FastVersionCheck::NeedsSnapshotForConflict => {
            let DiskProbe::Existing { snapshot, .. } = probe else {
                unreachable!("snapshot required only for Existing probe");
            };
            match expected {
                ExpectedDocumentVersion::Missing => {
                    VersionCheck::Conflict(SaveDocumentResult::CreatedConflict {
                        disk: snapshot.clone(),
                    })
                }
                ExpectedDocumentVersion::Existing { .. } => {
                    VersionCheck::Conflict(SaveDocumentResult::ContentConflict {
                        disk: snapshot.clone(),
                    })
                }
            }
        }
    }
}

fn check_disk_version(
    expected: &ExpectedDocumentVersion,
    path: &Path,
    requested_path: &str,
) -> Result<VerifiedDiskState, DocumentError> {
    check_disk_version_with_hook(expected, path, requested_path, &|| {})
}

pub(crate) fn check_disk_version_with_hook(
    expected: &ExpectedDocumentVersion,
    path: &Path,
    requested_path: &str,
    fallback_hook: &(dyn Fn() + Sync),
) -> Result<VerifiedDiskState, DocumentError> {
    let probe = probe_disk_version(path)?;
    let disk_ref = match &probe {
        DiskVersionProbe::Missing => DiskVersionRef::Missing,
        DiskVersionProbe::DanglingSymlink => DiskVersionRef::DanglingSymlink,
        DiskVersionProbe::Existing {
            version,
            node_is_symlink,
        } => DiskVersionRef::Existing {
            version,
            node_is_symlink: *node_is_symlink,
        },
    };
    match compare_version_parts(expected, disk_ref, requested_path) {
        FastVersionCheck::MatchMissing => Ok(VerifiedDiskState::MatchMissing),
        FastVersionCheck::MatchExisting { resolved_path } => {
            Ok(VerifiedDiskState::MatchExisting { resolved_path })
        }
        FastVersionCheck::Conflict(result) => Ok(VerifiedDiskState::Conflict(result)),
        FastVersionCheck::NeedsSnapshotForConflict => {
            fallback_hook();
            let fallback_probe = probe_disk(path)?;
            match compare_expected(expected, &fallback_probe, requested_path) {
                VersionCheck::Conflict(result) => Ok(VerifiedDiskState::Conflict(result)),
                VersionCheck::Match => match fallback_probe {
                    DiskProbe::Missing => Ok(VerifiedDiskState::MatchMissing),
                    DiskProbe::Existing { snapshot, .. } => Ok(VerifiedDiskState::MatchExisting {
                        resolved_path: snapshot.version.resolved_path,
                    }),
                    DiskProbe::DanglingSymlink => Err(DocumentError::Internal(
                        "unexpected dangling symlink after a matching compare".into(),
                    )),
                },
            }
        }
    }
}

pub(crate) struct StagedIdentity {
    stat: Option<(i128, u64)>,
    #[cfg(unix)]
    ino: Option<u64>,
}

pub(crate) fn capture_staged_identity(file: &File) -> StagedIdentity {
    let metadata = file.metadata().ok();
    #[cfg(unix)]
    let ino = {
        use std::os::unix::fs::MetadataExt;
        metadata.as_ref().map(|meta| meta.ino())
    };
    StagedIdentity {
        stat: metadata.as_ref().and_then(stat_cache_key),
        #[cfg(unix)]
        ino,
    }
}

pub(crate) fn verify_published_metadata(
    requested_path: &Path,
    staged: &StagedIdentity,
    expected_size: u64,
) -> Option<(i128, u64)> {
    let (staged_mtime, staged_size) = staged.stat?;
    if staged_size != expected_size {
        return None;
    }
    let published = fs::metadata(requested_path).ok()?;
    let (pub_mtime, pub_size) = stat_cache_key(&published)?;
    if pub_mtime != staged_mtime || pub_size != staged_size || pub_size != expected_size {
        return None;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if staged.ino? != published.ino() {
            return None;
        }
    }
    Some((pub_mtime, pub_size))
}

pub(crate) fn update_version_cache_after_publish(
    version_cache: Option<&DocumentVersionCache>,
    requested_path: &Path,
    staged_identity: &StagedIdentity,
    expected_size: u64,
    version: &DocumentVersion,
) {
    let Some(cache) = version_cache else {
        return;
    };
    match verify_published_metadata(requested_path, staged_identity, expected_size) {
        Some((mtime_ns, size)) => {
            cache.record_verified(requested_path, mtime_ns, size, version.clone());
        }
        // Evict any pre-save entry so a coarse-mtime filesystem cannot keep
        // serving the stale pre-save fingerprint after verification fails.
        None => cache.evict(requested_path),
    }
}

#[cfg(test)]
pub(crate) fn guarded_save(
    coordinator: &DocumentCoordinator,
    path: &str,
    contents: &str,
    expected: &ExpectedDocumentVersion,
) -> Result<SaveDocumentResult, DocumentError> {
    guarded_save_with_hook_and_cache(coordinator, None, path, contents, expected, &|| {})
}

pub(crate) fn guarded_save_with_cache(
    coordinator: &DocumentCoordinator,
    version_cache: Option<&DocumentVersionCache>,
    path: &str,
    contents: &str,
    expected: &ExpectedDocumentVersion,
) -> Result<SaveDocumentResult, DocumentError> {
    guarded_save_with_hook_and_cache(coordinator, version_cache, path, contents, expected, &|| {})
}

#[cfg(test)]
pub(crate) fn guarded_save_with_hook(
    coordinator: &DocumentCoordinator,
    path: &str,
    contents: &str,
    expected: &ExpectedDocumentVersion,
    hook: &(dyn Fn() + Sync),
) -> Result<SaveDocumentResult, DocumentError> {
    guarded_save_with_hook_and_cache(coordinator, None, path, contents, expected, hook)
}

fn guarded_save_with_hook_and_cache(
    coordinator: &DocumentCoordinator,
    version_cache: Option<&DocumentVersionCache>,
    path: &str,
    contents: &str,
    expected: &ExpectedDocumentVersion,
    hook: &(dyn Fn() + Sync),
) -> Result<SaveDocumentResult, DocumentError> {
    // Rendered once from the requested string, so one helper escapes every
    // boundary line — the begin, both terminal successes, and the failure.
    // `validate_requested` does not normalize, so this is byte-identical to the
    // parsed buffer's field and is available even when parsing fails.
    let field = path_field(Path::new(path));

    // Every document write, from every route, passes through here. The whole
    // fallible body — validation, path resolution, the probes, metadata copy,
    // and the writes — sits in one block so *every* `Err` leaves a terminal
    // line. A pre-write failure used to leave nothing at all (validation and
    // `resolve_path_key`) or a dangling `save begin` (`probe_disk`: a document
    // changed externally to non-UTF-8 never reaches the write), and the user
    // sees only the save-failed banner.
    let started = std::time::Instant::now();
    let result = 'save: {
        let path_buf = match validate_requested(path) {
            Ok(path_buf) => path_buf,
            Err(error) => break 'save Err(error),
        };
        let path_key = match resolve_path_key(&path_buf) {
            Ok(path_key) => path_key,
            Err(error) => break 'save Err(error),
        };
        let lock = coordinator.lock_for(&path_key);
        let _guard = lock.lock().unwrap_or_else(|poisoned| poisoned.into_inner());

        // Written after the per-path lock at Debug, so normal Info logs emit a
        // single `save ok` line while verbose logs retain the pre-write marker.
        log::debug!("save begin {field}");

        let check = match check_disk_version(expected, &path_buf, path) {
            Ok(check) => check,
            Err(error) => break 'save Err(error),
        };
        match check {
            VerifiedDiskState::Conflict(result) => {
                // The terminal match below records this conflict once. Nothing
                // was written, so this is a state transition rather than an error.
                break 'save Ok(result);
            }
            VerifiedDiskState::MatchMissing => {
                create_missing(&path_buf, path, contents, expected, hook, version_cache)
            }
            VerifiedDiskState::MatchExisting { resolved_path } => replace_existing(
                &path_buf,
                path,
                &resolved_path,
                contents,
                expected,
                hook,
                version_cache,
            ),
        }
    };

    match result {
        // `durability` is `Copy`, so matching by value keeps `result` whole for
        // the `return` at the end of the arm.
        Ok(SaveDocumentResult::Saved { durability, .. }) => {
            // `durability` belongs in the record: a save whose directory sync
            // failed is reported to the user as a transient warning and, before
            // this, was indistinguishable from a fully durable write here.
            log::info!(
                "save ok {field} bytes={} duration_ms={} durability={}",
                contents.len(),
                started.elapsed().as_millis(),
                durability_kind(durability)
            );
            result
        }
        // The second compare inside the write can still find a conflict; the
        // write is abandoned with nothing published, so this is not a failure.
        Ok(result) => {
            log::info!("save conflict {field}");
            Ok(result)
        }
        // One arm for every failure, and the only `error` line this module
        // writes: an `Err` must never leave the log silent or a bare begin.
        Err(error) => {
            log::error!("save failed {field} error={error}");
            Err(error)
        }
    }
}

/// The stable word for a save's durability, used only in the log record (the
/// wire shape stays the serde enum on `SaveDocumentResult`).
fn durability_kind(durability: SaveDurability) -> &'static str {
    match durability {
        SaveDurability::Durable => "durable",
        SaveDurability::DirectorySyncFailed => "directorySyncFailed",
    }
}

/// The log target this module's boundary lines carry, exposed so a test can
/// filter the facade capture by it. `env!("CARGO_PKG_NAME")` is the bin name
/// (`omd`), not the lib name (`omd_lib`) `module_path!()` reports.
#[cfg(test)]
pub(crate) fn log_target() -> &'static str {
    module_path!()
}

fn publish_existing(
    temp: tempfile::NamedTempFile,
    resolved_target: &Path,
) -> Result<bool, io::Error> {
    match temp.persist(resolved_target) {
        Ok(_) => Ok(false),
        Err(first) if cfg!(windows) => {
            crate::replace_existing(first.file, resolved_target)?;
            Ok(true)
        }
        Err(first) => Err(first.error),
    }
}

fn replace_existing(
    requested_path: &Path,
    requested_path_str: &str,
    resolved_target_str: &str,
    contents: &str,
    expected: &ExpectedDocumentVersion,
    hook: &(dyn Fn() + Sync),
    version_cache: Option<&DocumentVersionCache>,
) -> Result<SaveDocumentResult, DocumentError> {
    let resolved_target = PathBuf::from(resolved_target_str);
    let parent = resolved_target
        .parent()
        .ok_or_else(|| invalid_path("resolved target has no parent directory"))?;

    let mut temp = tempfile::NamedTempFile::new_in(parent)
        .map_err(|error| map_write_io_error(requested_path, error))?;
    temp.write_all(contents.as_bytes())
        .map_err(|error| map_write_io_error(requested_path, error))?;
    copy_metadata(&resolved_target, temp.path())?;
    temp.flush()
        .map_err(|error| map_write_io_error(requested_path, error))?;
    temp.as_file()
        .sync_all()
        .map_err(|error| map_write_io_error(requested_path, error))?;

    hook();

    match check_disk_version(expected, requested_path, requested_path_str)? {
        VerifiedDiskState::Conflict(result) => return Ok(result),
        VerifiedDiskState::MatchMissing => {
            return Err(DocumentError::Internal(
                "unexpected missing target for existing version".into(),
            ));
        }
        VerifiedDiskState::MatchExisting { .. } => {}
    }

    // Capture staged stat (+ Unix inode) before publish, then verify the
    // published path matches both before priming `DocumentVersionCache`.
    let staged_identity = capture_staged_identity(temp.as_file());
    // The shared helper returns io::Error (including the Windows backup-rename
    // fallback), so map_write_io_error can still classify PermissionDenied for
    // the recovery UI; it also logs the requested path alongside the error.
    let used_backup_fallback = publish_existing(temp, &resolved_target)
        .map_err(|error| map_write_io_error(requested_path, error))?;

    let resolved_path = normalized_path_string(&resolved_target)?;
    let version = saved_version(&resolved_path, contents);
    update_version_cache_after_publish(
        version_cache,
        requested_path,
        &staged_identity,
        contents.len() as u64,
        &version,
    );
    let durability = sync_parent(parent);
    // DATA-06: a crash between the Windows backup rename and the persist can
    // leave `.omd-save-*.tmp` / `.omd-save-backup` siblings next to the
    // document. Gate routine sweeps per parent dir to avoid scanning large
    // folders on every autosave, but sweep immediately when the Windows
    // backup-rename fallback actually executes.
    maybe_sweep_parent(parent, used_backup_fallback);
    Ok(SaveDocumentResult::Saved {
        version,
        durability,
        asset_token: None,
    })
}

fn create_missing(
    requested_path: &Path,
    requested_path_str: &str,
    contents: &str,
    expected: &ExpectedDocumentVersion,
    hook: &(dyn Fn() + Sync),
    version_cache: Option<&DocumentVersionCache>,
) -> Result<SaveDocumentResult, DocumentError> {
    let parent = requested_path
        .parent()
        .ok_or_else(|| invalid_path("document path has no parent directory"))?;

    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let temp_name = format!(".omd-save-{}-{}.tmp", std::process::id(), nanos);
    let temp_path = parent.join(temp_name);
    let _temp_guard = TempPath::new(temp_path.clone());

    let mut file = open_create_temp(&temp_path, requested_path)?;
    file.write_all(contents.as_bytes())
        .map_err(|error| map_write_io_error(requested_path, error))?;
    file.sync_all()
        .map_err(|error| map_write_io_error(requested_path, error))?;

    hook();

    match check_disk_version(expected, requested_path, requested_path_str)? {
        VerifiedDiskState::Conflict(result) => return Ok(result),
        VerifiedDiskState::MatchExisting { .. } => {
            return Err(DocumentError::Internal(
                "unexpected existing target for missing version".into(),
            ));
        }
        VerifiedDiskState::MatchMissing => {}
    }

    let staged_identity = capture_staged_identity(&file);
    match fs::hard_link(&temp_path, requested_path) {
        Ok(()) => {}
        Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {
            let probe = probe_disk(requested_path)?;
            return match compare_expected(expected, &probe, requested_path_str) {
                VersionCheck::Conflict(result) => Ok(result),
                VersionCheck::Match => Err(DocumentError::WriteFailed(
                    "target appeared with matching version during publish".into(),
                )),
            };
        }
        Err(error) => return Err(map_write_io_error(requested_path, error)),
    }

    let resolved = fs::canonicalize(requested_path)
        .map_err(|error| map_write_io_error(requested_path, error))?;
    let resolved_path = normalized_path_string(&resolved)?;
    let version = saved_version(&resolved_path, contents);
    update_version_cache_after_publish(
        version_cache,
        requested_path,
        &staged_identity,
        contents.len() as u64,
        &version,
    );
    let durability = sync_parent(parent);
    Ok(SaveDocumentResult::Saved {
        version,
        durability,
        asset_token: None,
    })
}

fn open_create_temp(temp_path: &Path, requested_path: &Path) -> Result<File, DocumentError> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;

        OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o666)
            .open(temp_path)
            .map_err(|error| map_write_io_error(requested_path, error))
    }
    #[cfg(not(unix))]
    {
        OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(temp_path)
            .map_err(|error| map_write_io_error(requested_path, error))
    }
}

fn saved_version(resolved_path: &str, contents: &str) -> DocumentVersion {
    DocumentVersion {
        resolved_path: resolved_path.to_owned(),
        fingerprint: fingerprint(contents.as_bytes()),
    }
}

struct TempPath {
    path: PathBuf,
}

impl TempPath {
    fn new(path: PathBuf) -> Self {
        Self { path }
    }
}

impl Drop for TempPath {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.path);
    }
}

fn invalid_path(message: &str) -> DocumentError {
    DocumentError::InvalidPath(message.into())
}

fn map_write_io_error(path: &Path, error: io::Error) -> DocumentError {
    eprintln!("[documents] write io error: path={path:?} error={error}");
    if error.kind() == io::ErrorKind::PermissionDenied {
        DocumentError::PermissionDenied(error.to_string())
    } else {
        DocumentError::WriteFailed(error.to_string())
    }
}
