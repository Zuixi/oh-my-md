use std::collections::HashMap;
use std::fs;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant, SystemTime};

use super::tests::{existing_expected, path_string_for, temp_dir};
use super::*;

#[test]
fn probe_disk_version_streams_blake3_without_utf8_validation() {
    let dir = temp_dir("perf-probe-version");
    let missing = dir.join("missing.md");
    assert_eq!(
        probe_disk_version(&missing).unwrap(),
        DiskVersionProbe::Missing
    );

    // Invalid UTF-8 bytes succeed in version-only streaming probe (unlike `probe_disk`).
    let binary = dir.join("binary.md");
    let raw_bytes = [0xff_u8, 0xfe, 0x00, b'a', b'b'];
    fs::write(&binary, raw_bytes).unwrap();
    let expected_resolved = fs::canonicalize(&binary)
        .unwrap()
        .to_string_lossy()
        .into_owned();
    assert_eq!(
        probe_disk_version(&binary).unwrap(),
        DiskVersionProbe::Existing {
            version: DocumentVersion {
                resolved_path: expected_resolved,
                fingerprint: fingerprint(&raw_bytes),
            },
            node_is_symlink: false,
        }
    );
    assert!(matches!(
        probe_disk(&binary),
        Err(DocumentError::NotUtf8(_))
    ));

    // Multi-chunk (> 64 KiB) streaming hash matches full-buffer `probe_disk`.
    let large = dir.join("large.md");
    let payload = "x".repeat(200 * 1024);
    fs::write(&large, &payload).unwrap();
    let DiskProbe::Existing { snapshot, .. } = probe_disk(&large).unwrap() else {
        panic!("expected Existing disk probe");
    };
    assert_eq!(
        probe_disk_version(&large).unwrap(),
        DiskVersionProbe::Existing {
            version: snapshot.version,
            node_is_symlink: false,
        }
    );
}

#[test]
fn streaming_double_compare_detects_conflicts_and_recompares_on_toctou_revert_or_delete() {
    let dir = temp_dir("perf-toctou");
    let file = dir.join("note.md");
    let path_str = path_string_for(&file);

    // 1. Revert TOCTOU: initial version probe sees content mismatch, concurrent writer
    // reverts back to `v1` before fallback `probe_disk` runs -> re-compare matches.
    fs::write(&file, "v1").unwrap();
    let v1_expected = existing_expected(&file);
    fs::write(&file, "v2").unwrap();
    let revert_file = file.clone();
    let reverted = check_disk_version_with_hook(&v1_expected, &file, &path_str, &move || {
        fs::write(&revert_file, "v1").unwrap();
    })
    .unwrap();
    assert_eq!(
        reverted,
        VerifiedDiskState::MatchExisting {
            resolved_path: fs::canonicalize(&file)
                .unwrap()
                .to_string_lossy()
                .into_owned(),
        }
    );

    // 2. Delete TOCTOU for Expected::Missing: initial probe sees file (`CreatedConflict`),
    // concurrent deleter removes it before fallback -> re-compare returns `MatchMissing`.
    fs::write(&file, "created").unwrap();
    let delete_file = file.clone();
    let deleted_for_missing = check_disk_version_with_hook(
        &ExpectedDocumentVersion::Missing,
        &file,
        &path_str,
        &move || {
            fs::remove_file(&delete_file).unwrap();
        },
    )
    .unwrap();
    assert_eq!(deleted_for_missing, VerifiedDiskState::MatchMissing);

    // 3. Delete TOCTOU for Expected::Existing: initial probe sees `ContentConflict`,
    // concurrent deleter removes it before fallback -> re-compare surfaces `DeletedConflict`.
    fs::write(&file, "v2").unwrap();
    let delete_file = file.clone();
    let deleted_for_existing =
        check_disk_version_with_hook(&v1_expected, &file, &path_str, &move || {
            fs::remove_file(&delete_file).unwrap();
        })
        .unwrap();
    assert_eq!(
        deleted_for_existing,
        VerifiedDiskState::Conflict(SaveDocumentResult::DeletedConflict {
            requested_path: path_str.clone(),
        })
    );

    // 4. Real ContentConflict and CreatedConflict still carry full disk snapshot.
    fs::write(&file, "theirs").unwrap();
    let content_conflict =
        check_disk_version_with_hook(&v1_expected, &file, &path_str, &|| {}).unwrap();
    assert!(matches!(
        content_conflict,
        VerifiedDiskState::Conflict(SaveDocumentResult::ContentConflict { disk })
            if disk.contents == "theirs"
    ));
    let created_conflict =
        check_disk_version_with_hook(&ExpectedDocumentVersion::Missing, &file, &path_str, &|| {})
            .unwrap();
    assert!(matches!(
        created_conflict,
        VerifiedDiskState::Conflict(SaveDocumentResult::CreatedConflict { disk })
            if disk.contents == "theirs"
    ));

    // 5. PathChangedConflict is returned without reading snapshot.
    let other_expected = ExpectedDocumentVersion::Existing {
        version: DocumentVersion {
            resolved_path: path_string_for(&dir.join("other.md")),
            fingerprint: fingerprint(b"theirs"),
        },
    };
    let path_changed =
        check_disk_version_with_hook(&other_expected, &file, &path_str, &|| {}).unwrap();
    assert_eq!(
        path_changed,
        VerifiedDiskState::Conflict(SaveDocumentResult::PathChangedConflict {
            requested_path: path_str,
        })
    );
}

#[test]
fn parent_sweep_cooldown_throttles_until_expiry_or_forced_backup_fallback() {
    let cache = Mutex::new(HashMap::new());
    let dir_a = temp_dir("perf-sweep-a");
    let dir_b = temp_dir("perf-sweep-b");
    let sweeps = AtomicUsize::new(0);
    let cooldown = Duration::from_secs(3600);
    let t0 = Instant::now();

    let run = |dir: &Path, now: Instant, force: bool| {
        maybe_sweep_parent_with(&cache, dir, now, cooldown, force, |_| {
            sweeps.fetch_add(1, Ordering::SeqCst);
            0
        })
    };

    assert!(run(&dir_a, t0, false));
    assert_eq!(sweeps.load(Ordering::SeqCst), 1);

    // Consecutive save in the same directory within cooldown skips `read_dir` sweep.
    assert!(!run(&dir_a, t0 + Duration::from_secs(60), false));
    assert_eq!(sweeps.load(Ordering::SeqCst), 1);

    // A different parent directory sweeps independently.
    assert!(run(&dir_b, t0 + Duration::from_secs(60), false));
    assert_eq!(sweeps.load(Ordering::SeqCst), 2);

    // Forced sweep (Windows backup-rename fallback) bypasses cooldown immediately.
    assert!(run(&dir_a, t0 + Duration::from_secs(120), true));
    assert_eq!(sweeps.load(Ordering::SeqCst), 3);

    // Cooldown resets from the forced sweep, then triggers again after 1 hour.
    assert!(!run(&dir_a, t0 + Duration::from_secs(3650), false));
    assert_eq!(sweeps.load(Ordering::SeqCst), 3);
    assert!(run(&dir_a, t0 + Duration::from_secs(3720), false));
    assert_eq!(sweeps.load(Ordering::SeqCst), 4);
}

#[test]
fn consecutive_guarded_saves_throttle_parent_directory_sweep() {
    let coordinator = DocumentCoordinator::default();
    let dir = temp_dir("perf-save-sweep-throttle");
    let file = dir.join("note.md");
    fs::write(&file, "v0").unwrap();
    let expected = existing_expected(&file);

    let stale_first = dir.join(".tmpSTALE1");
    fs::write(&stale_first, "leftover").unwrap();
    let backdated = SystemTime::now() - crate::temp_sweep::STALE_TEMP_AGE * 2;
    fs::OpenOptions::new()
        .write(true)
        .open(&stale_first)
        .unwrap()
        .set_modified(backdated)
        .unwrap();

    let SaveDocumentResult::Saved { version, .. } =
        guarded_save(&coordinator, &path_string_for(&file), "v1", &expected).unwrap()
    else {
        panic!("expected first save to succeed");
    };
    assert!(
        !stale_first.exists(),
        "first save in parent dir must sweep stale staging files"
    );

    // Place a second stale sibling; the second save in the same parent must
    // skip sweeping because the 1-hour cooldown is active.
    let stale_second = dir.join(".tmpSTALE2");
    fs::write(&stale_second, "leftover").unwrap();
    fs::OpenOptions::new()
        .write(true)
        .open(&stale_second)
        .unwrap()
        .set_modified(backdated)
        .unwrap();

    let second = guarded_save(
        &coordinator,
        &path_string_for(&file),
        "v2",
        &ExpectedDocumentVersion::Existing { version },
    )
    .unwrap();
    assert!(matches!(second, SaveDocumentResult::Saved { .. }));
    assert!(
        stale_second.exists(),
        "second consecutive save in same parent dir must throttle temp_sweep"
    );
}
