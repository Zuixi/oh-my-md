use super::*;
use std::fs;
use std::path::{Path, PathBuf};

fn write_test_file(dir: &Path, name: &str, bytes: &[u8]) -> PathBuf {
    let path = dir.join(name);
    fs::write(&path, bytes).unwrap();
    path
}

fn path_string(path: &Path) -> String {
    path.to_string_lossy().into_owned()
}

#[test]
fn streaming_probe_version_uncached_matches_blake3_across_chunk_boundaries() {
    let dir = tempfile::tempdir().unwrap();
    let multi_chunk = vec![b'a'; 64 * 1024 + 137];
    let cases: [(&str, &[u8]); 3] = [
        ("empty.md", b""),
        ("small.md", b"hello markdown\n"),
        ("large.md", &multi_chunk),
    ];

    for (name, bytes) in cases {
        let file = write_test_file(dir.path(), name, bytes);
        let canonical = fs::canonicalize(&file).unwrap();
        let resolved_path = canonical.to_string_lossy().into_owned();
        let version = probe_version_uncached(&canonical, &resolved_path, &file).unwrap();
        assert_eq!(
            version.resolved_path,
            crate::auth_scope::display_path_string(&canonical)
        );
        assert_eq!(version.fingerprint, fingerprint(bytes));
    }
}

#[test]
fn version_cache_lru_eviction_retains_recently_accessed_entries() {
    let cache = DocumentVersionCache::default();
    assert_eq!(MAX_VERSION_CACHE_ENTRIES, 512);

    let first = PathBuf::from("/tmp/doc-0.md");
    let second = PathBuf::from("/tmp/doc-1.md");
    for idx in 0..MAX_VERSION_CACHE_ENTRIES {
        let path = PathBuf::from(format!("/tmp/doc-{idx}.md"));
        cache.record_verified(
            &path,
            1_000 + idx as i128,
            10,
            DocumentVersion {
                resolved_path: path.to_string_lossy().into_owned(),
                fingerprint: format!("v1:{idx}"),
            },
        );
    }

    // Touch doc-0 so it becomes the most recently used entry; doc-1 is now LRU.
    assert!(cache.get_if_fresh(&first, 1_000, 10).is_some());

    // Inserting entry 512 must evict doc-1 (LRU), not doc-0 (recently hit).
    let overflow = PathBuf::from("/tmp/doc-overflow.md");
    cache.record_verified(
        &overflow,
        9_999,
        10,
        DocumentVersion {
            resolved_path: "/tmp/doc-overflow.md".into(),
            fingerprint: "v1:overflow".into(),
        },
    );

    let inner = cache.inner.lock().unwrap();
    assert_eq!(inner.entries.len(), MAX_VERSION_CACHE_ENTRIES);
    assert!(
        inner.entries.contains_key(&first),
        "recently accessed tab must stay cached"
    );
    assert!(inner.entries.contains_key(&overflow));
    assert!(
        !inner.entries.contains_key(&second),
        "least-recently-used tab must be evicted"
    );
}

#[test]
fn read_document_primes_cache_for_stat_only_version_probe() {
    let dir = tempfile::tempdir().unwrap();
    let file = write_test_file(dir.path(), "read-prime.md", b"# Hello\nworld\n");
    let path = path_string(&file);
    let cache = DocumentVersionCache::default();

    let snapshot = read_document_with_cache(&path, Some(&cache)).unwrap();
    let DiskSnapshot::Existing { version, .. } = snapshot else {
        panic!("expected Existing snapshot");
    };
    assert_eq!(version.fingerprint, fingerprint(b"# Hello\nworld\n"));

    // Replace the cached fingerprint with a sentinel while keeping disk stat:
    // an immediate version probe must hit the primed entry without re-reading.
    {
        let mut inner = cache.inner.lock().unwrap();
        let entry = inner
            .entries
            .get_mut(&file)
            .expect("read_document must prime cache");
        assert_eq!(entry.version, version);
        entry.version.fingerprint = "v1:primed-sentinel".into();
    }

    match read_document_version_cached(&cache, &path).unwrap() {
        ExpectedDocumentVersion::Existing { version: probed } => {
            assert_eq!(probed.fingerprint, "v1:primed-sentinel");
        }
        other => panic!("expected Existing cached version, got {other:?}"),
    }
}

#[test]
fn streaming_read_primes_cache_for_stat_only_version_probe() {
    let dir = tempfile::tempdir().unwrap();
    let file = write_test_file(dir.path(), "stream-prime.md", b"streamed body\n");
    let path = path_string(&file);
    let cache = DocumentVersionCache::default();

    let opened = read_document_streaming_with_cache(&path, 4, &|_| {}, Some(&cache)).unwrap();
    let DocumentOpenStream::Existing { version, .. } = opened else {
        panic!("expected Existing stream");
    };

    {
        let mut inner = cache.inner.lock().unwrap();
        let entry = inner
            .entries
            .get_mut(&file)
            .expect("streaming read must prime cache");
        assert_eq!(entry.version, version);
        entry.version.fingerprint = "v1:stream-sentinel".into();
    }

    match read_document_version_cached(&cache, &path).unwrap() {
        ExpectedDocumentVersion::Existing { version: probed } => {
            assert_eq!(probed.fingerprint, "v1:stream-sentinel");
        }
        other => panic!("expected Existing cached version, got {other:?}"),
    }
}

#[test]
fn save_document_primes_cache_for_existing_and_new_files() {
    let dir = tempfile::tempdir().unwrap();
    let coordinator = DocumentCoordinator::default();
    let cache = DocumentVersionCache::default();

    // 1) Creating a missing file primes the cache.
    let created = dir.path().join("created.md");
    let created_str = path_string(&created);
    let save_created = super::save::guarded_save_with_cache(
        &coordinator,
        Some(&cache),
        &created_str,
        "first draft",
        &ExpectedDocumentVersion::Missing,
    )
    .unwrap();
    let SaveDocumentResult::Saved {
        version: created_ver,
        ..
    } = save_created
    else {
        panic!("expected Saved for new file");
    };
    {
        let mut inner = cache.inner.lock().unwrap();
        let entry = inner
            .entries
            .get_mut(&created)
            .expect("create save must prime cache");
        assert_eq!(entry.version, created_ver);
        entry.version.fingerprint = "v1:create-sentinel".into();
    }
    match read_document_version_cached(&cache, &created_str).unwrap() {
        ExpectedDocumentVersion::Existing { version } => {
            assert_eq!(version.fingerprint, "v1:create-sentinel");
        }
        other => panic!("expected cache hit, got {other:?}"),
    }

    // 2) Replacing an existing file primes the cache with the new stat/version.
    let updated_res = super::save::guarded_save_with_cache(
        &coordinator,
        Some(&cache),
        &created_str,
        "updated body!",
        &ExpectedDocumentVersion::Existing {
            version: created_ver,
        },
    )
    .unwrap();
    let SaveDocumentResult::Saved {
        version: updated_ver,
        ..
    } = updated_res
    else {
        panic!("expected Saved for replace");
    };
    {
        let mut inner = cache.inner.lock().unwrap();
        let entry = inner
            .entries
            .get_mut(&created)
            .expect("replace save must prime cache");
        assert_eq!(entry.version, updated_ver);
        entry.version.fingerprint = "v1:replace-sentinel".into();
    }
    match read_document_version_cached(&cache, &created_str).unwrap() {
        ExpectedDocumentVersion::Existing { version } => {
            assert_eq!(version.fingerprint, "v1:replace-sentinel");
        }
        other => panic!("expected cache hit, got {other:?}"),
    }
}

#[test]
fn read_and_save_reject_priming_when_post_stat_or_size_mismatches() {
    // Read-side pre/post consistency check rejects mismatched mtime, size, or byte length.
    assert!(verify_consistent_stat(Some((100, 10)), Some((101, 10)), 10).is_none());
    assert!(verify_consistent_stat(Some((100, 10)), Some((100, 11)), 10).is_none());
    assert!(verify_consistent_stat(Some((100, 10)), Some((100, 10)), 9).is_none());
    assert_eq!(
        verify_consistent_stat(Some((100, 10)), Some((100, 10)), 10),
        Some((100, 10))
    );

    // Save-side post-publish metadata verification rejects size/stat/inode mismatches.
    let dir = tempfile::tempdir().unwrap();
    let staged_file = write_test_file(dir.path(), "staged.md", b"expected");
    let handle = fs::File::open(&staged_file).unwrap();
    let staged_id = super::save::capture_staged_identity(&handle);

    let published = write_test_file(dir.path(), "published.md", b"expected");
    // Size mismatch against contents.len() rejects priming.
    assert!(
        super::save::verify_published_metadata(&published, &staged_id, 99).is_none(),
        "size != contents.len() must not prime"
    );

    // A distinct file with different bytes/size rejects priming.
    let tampered = write_test_file(dir.path(), "tampered.md", b"tampered-bytes");
    assert!(
        super::save::verify_published_metadata(&tampered, &staged_id, 8).is_none(),
        "post-publish stat mismatch must not prime"
    );

    // Identical staged file verifies cleanly.
    assert!(super::save::verify_published_metadata(&staged_file, &staged_id, 8).is_some());

    // When post-publish verification fails, any pre-save cache entry must be
    // evicted rather than left stale.
    let cache = DocumentVersionCache::default();
    let pre_save_version = DocumentVersion {
        resolved_path: path_string(&tampered),
        fingerprint: "v1:stale-pre-save".into(),
    };
    let (mtime_ns, size) = stat_cache_key(&fs::metadata(&tampered).unwrap()).unwrap();
    cache.record_verified(&tampered, mtime_ns, size, pre_save_version);
    assert!(cache.inner.lock().unwrap().entries.contains_key(&tampered));

    let post_save_version = DocumentVersion {
        resolved_path: path_string(&tampered),
        fingerprint: "v1:new-post-save".into(),
    };
    super::save::update_version_cache_after_publish(
        Some(&cache),
        &tampered,
        &staged_id,
        8,
        &post_save_version,
    );
    assert!(
        !cache.inner.lock().unwrap().entries.contains_key(&tampered),
        "failed post-publish metadata verification must evict any stale pre-save entry"
    );
}

#[test]
fn version_cache_normalizes_verbatim_and_plain_path_keys_for_lookup_and_evict() {
    let dir = tempfile::tempdir().unwrap();
    let file = write_test_file(dir.path(), "verbatim-key.md", b"cached body");
    let canonical = fs::canonicalize(&file).unwrap();
    let verbatim_str = canonical.to_string_lossy().into_owned();
    let plain_path = PathBuf::from(crate::auth_scope::display_path_string(&canonical));
    let (mtime_ns, size) = stat_cache_key(&fs::metadata(&canonical).unwrap()).unwrap();

    let cache = DocumentVersionCache::default();
    let sentinel = DocumentVersion {
        resolved_path: crate::auth_scope::display_path_string(&canonical),
        fingerprint: "v1:verbatim-hit".into(),
    };
    cache.record_verified(&canonical, mtime_ns, size, sentinel.clone());

    // Plain path lookup hits entry primed with canonical/verbatim PathBuf.
    assert_eq!(
        cache.get_if_fresh(&plain_path, mtime_ns, size),
        Some(sentinel)
    );
    match read_document_version_cached(&cache, &verbatim_str).unwrap() {
        ExpectedDocumentVersion::Existing { version } => {
            assert_eq!(version.fingerprint, "v1:verbatim-hit");
        }
        other => panic!("expected cache hit, got {other:?}"),
    }

    // Evicting via verbatim/canonical path clears the simplified entry cleanly.
    cache.evict(&canonical);
    assert!(cache.get_if_fresh(&plain_path, mtime_ns, size).is_none());
}

#[test]
fn version_stat_matches_requires_both_mtime_and_size_equality() {
    let entry = CachedVersionStat {
        mtime_ns: 100,
        size: 5,
        version: DocumentVersion {
            resolved_path: "/tmp/a.md".into(),
            fingerprint: "v1:x".into(),
        },
    };
    assert!(version_stat_matches(&entry, 100, 5));
    assert!(!version_stat_matches(&entry, 101, 5));
    assert!(!version_stat_matches(&entry, 100, 6));
}
