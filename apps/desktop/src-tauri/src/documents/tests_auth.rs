//! Authorization tests for the document IPC gates.
//!
//! `documents.rs` is deliberately pure IO: every command authorizes first and
//! then hands its path to a `*_blocking` function, so the gate itself is what
//! these tests pin down. `authorize_document_ipc` is the single choke point for
//! reads, version probes, stats, streaming opens, and saves.

use super::*;

fn tmp(name: &str) -> PathBuf {
    let path = std::env::temp_dir().join(format!("omd-doc-auth-{}-{name}", std::process::id()));
    std::fs::remove_dir_all(&path).ok();
    std::fs::create_dir_all(&path).unwrap();
    path
}

fn write(path: &Path) {
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, "x").unwrap();
}

fn path_string(path: &Path) -> String {
    path.to_string_lossy().into_owned()
}

#[test]
fn an_ungranted_document_is_refused_before_any_io() {
    let root = tmp("ungranted");
    let doc = root.join("note.md");
    write(&doc);

    let error = authorize_document_ipc("doc-w", &path_string(&doc)).unwrap_err();

    assert!(
        matches!(error, DocumentError::PermissionDenied(_)),
        "unexpected error: {error:?}"
    );
    // The webview classifies rejections by this tag, so the wire shape is part
    // of the contract: a rename here would silently disable the error UI.
    let json = serde_json::to_string(&error).unwrap();
    assert!(
        json.starts_with(r#"{"code":"permissionDenied","#),
        "unexpected payload: {json}"
    );
    std::fs::remove_dir_all(root).ok();
}

#[test]
fn relative_and_traversal_paths_fail_validation_not_authorization() {
    assert!(matches!(
        authorize_document_ipc("doc-w", "relative/note.md"),
        Err(DocumentError::InvalidPath(_))
    ));
    assert!(matches!(
        authorize_document_ipc("doc-w", "/tmp/../etc/passwd.md"),
        Err(DocumentError::InvalidPath(_))
    ));
}

#[test]
fn a_granted_file_and_its_workspace_root_are_accepted() {
    let root = tmp("granted");
    let standalone = root.join("standalone.md");
    let inside = root.join("nested").join("inside.md");
    write(&standalone);
    write(&inside);

    crate::auth_scope::authorize_document_file("doc-w", &standalone).unwrap();
    assert!(authorize_document_ipc("doc-w", &path_string(&standalone)).is_ok());
    // A single-file grant does not reach a sibling.
    assert!(authorize_document_ipc("doc-w", &path_string(&inside)).is_err());

    crate::auth_scope::authorize_workspace_root("doc-w", &root).unwrap();
    assert!(authorize_document_ipc("doc-w", &path_string(&inside)).is_ok());
    crate::auth_scope::revoke_window("doc-w");
    std::fs::remove_dir_all(root).ok();
}

#[test]
fn a_workspace_root_never_opens_hidden_or_non_markdown_files() {
    let root = tmp("root-scope");
    let shared = root.join("note.md");
    let secrets = [
        root.join(".ssh").join("id_rsa"),
        root.join(".git").join("config"),
        root.join(".env"),
        root.join("Cargo.toml"),
    ];
    write(&shared);
    for path in &secrets {
        write(path);
    }
    crate::auth_scope::authorize_workspace_root("root-scope", &root).unwrap();

    assert!(authorize_document_ipc("root-scope", &path_string(&shared)).is_ok());
    for path in &secrets {
        assert!(
            authorize_document_ipc("root-scope", &path_string(path)).is_err(),
            "{path:?} must stay closed inside a workspace root"
        );
    }
    crate::auth_scope::revoke_window("root-scope");
    std::fs::remove_dir_all(root).ok();
}

#[test]
fn a_missing_document_is_authorized_so_reads_report_missing() {
    let root = tmp("missing");
    let doc = root.join("draft.md");
    crate::auth_scope::authorize_document_file("doc-missing", &doc).unwrap();

    // `read_document_blocking` answers Missing for this path; the gate must not
    // turn that into PermissionDenied before the probe runs.
    assert!(authorize_document_ipc("doc-missing", &path_string(&doc)).is_ok());
    assert!(matches!(
        read_document_blocking(&path_string(&doc)).unwrap(),
        DiskSnapshot::Missing { .. }
    ));
    crate::auth_scope::revoke_window("doc-missing");
    std::fs::remove_dir_all(root).ok();
}

#[test]
fn the_host_derives_read_only_from_the_byte_size_not_from_the_renderer() {
    let root = tmp("read-only-threshold");
    let doc = root.join("huge.md");
    write(&doc);
    crate::auth_scope::authorize_document_file("doc-ro", &doc).unwrap();
    let requested = path_string(&doc);

    // One byte under the threshold: an ordinary writable document.
    sync_read_only_mode(
        "doc-ro",
        &requested,
        None,
        OPEN_READONLY_THRESHOLD_BYTES - 1,
    );
    assert!(authorize_document_write_ipc("doc-ro", &requested).is_ok());

    // At the threshold the host itself refuses writes while reads stay open.
    sync_read_only_mode("doc-ro", &requested, None, OPEN_READONLY_THRESHOLD_BYTES);
    assert!(authorize_document_ipc("doc-ro", &requested).is_ok());
    assert!(matches!(
        authorize_document_write_ipc("doc-ro", &requested),
        Err(DocumentError::PermissionDenied(_))
    ));

    // A shrunken file (or a reload) clears the verdict again.
    sync_read_only_mode("doc-ro", &requested, None, 0);
    assert!(authorize_document_write_ipc("doc-ro", &requested).is_ok());
    crate::auth_scope::revoke_window("doc-ro");
    std::fs::remove_dir_all(root).ok();
}

#[test]
fn a_read_only_document_is_refused_by_the_save_gate_but_not_the_read_gate() {
    let root = tmp("read-only-save");
    let doc = root.join("note.md");
    write(&doc);
    crate::auth_scope::authorize_workspace_root("doc-ro-save", &root).unwrap();
    let requested = path_string(&doc);

    crate::auth_scope::set_document_access_mode(
        "doc-ro-save",
        &doc,
        crate::auth_scope::AccessMode::ReadOnly,
    );

    assert!(authorize_document_ipc("doc-ro-save", &requested).is_ok());
    assert!(matches!(
        authorize_document_write_ipc("doc-ro-save", &requested),
        Err(DocumentError::PermissionDenied(_))
    ));
    // A sibling in the same root is unaffected.
    let sibling = root.join("other.md");
    write(&sibling);
    assert!(authorize_document_write_ipc("doc-ro-save", &path_string(&sibling)).is_ok());
    crate::auth_scope::revoke_window("doc-ro-save");
    std::fs::remove_dir_all(root).ok();
}

#[test]
fn revoking_a_window_closes_its_documents() {
    let root = tmp("revoked");
    let doc = root.join("note.md");
    write(&doc);
    crate::auth_scope::authorize_document_file("doc-revoke", &doc).unwrap();
    assert!(authorize_document_ipc("doc-revoke", &path_string(&doc)).is_ok());

    crate::auth_scope::revoke_window("doc-revoke");

    assert!(matches!(
        authorize_document_ipc("doc-revoke", &path_string(&doc)),
        Err(DocumentError::PermissionDenied(_))
    ));
    std::fs::remove_dir_all(root).ok();
}

#[test]
fn document_results_normalize_verbatim_requested_paths() {
    let root = tmp("normalize-requested");
    let doc = root.join("note.md");
    write(&doc);
    let canonical = std::fs::canonicalize(&doc).unwrap();
    let canonical_raw = canonical.to_string_lossy().into_owned();
    let expected_display = crate::auth_scope::display_path_string(&canonical);
    assert!(!expected_display.starts_with(r"\\?\"));

    match stat_document_blocking(&canonical_raw).unwrap() {
        DocumentStat::Existing { requested_path, .. } => {
            assert_eq!(requested_path, expected_display);
        }
        other => panic!("unexpected stat: {other:?}"),
    }

    let expected_version = match read_document_blocking(&canonical_raw).unwrap() {
        DiskSnapshot::Existing {
            requested_path,
            version,
            ..
        } => {
            assert_eq!(requested_path, expected_display);
            ExpectedDocumentVersion::Existing { version }
        }
        other => panic!("unexpected snapshot: {other:?}"),
    };

    match read_document_streaming_blocking(&canonical_raw, 16, &|_| {}).unwrap() {
        DocumentOpenStream::Existing { requested_path, .. } => {
            assert_eq!(requested_path, expected_display);
        }
        other => panic!("unexpected stream: {other:?}"),
    }

    std::fs::remove_file(&doc).unwrap();
    let coordinator = DocumentCoordinator::default();
    match guarded_save(&coordinator, &canonical_raw, "mine", &expected_version).unwrap() {
        SaveDocumentResult::DeletedConflict { requested_path } => {
            assert_eq!(requested_path, expected_display);
        }
        other => panic!("unexpected save result: {other:?}"),
    }

    std::fs::remove_dir_all(root).ok();
}

#[test]
fn document_payloads_serialize_asset_token_as_camel_case_and_omit_none() {
    let ver = DocumentVersion {
        resolved_path: "/tmp/doc.md".into(),
        fingerprint: "v1:abc".into(),
    };
    let stats = DocumentFileStats {
        byte_length: 3,
        line_count: 1,
    };

    let existing_snap = ExistingDiskSnapshot {
        requested_path: "/tmp/doc.md".into(),
        contents: "abc".into(),
        version: ver.clone(),
        stats: stats.clone(),
        asset_token: Some("0123456789abcdef0123456789abcdef".into()),
    };
    let json_existing = serde_json::to_string(&existing_snap).unwrap();
    assert!(
        json_existing.contains(r#""assetToken":"0123456789abcdef0123456789abcdef""#),
        "{json_existing}"
    );
    assert!(!json_existing.contains("asset_token"), "{json_existing}");

    let disk_snap = DiskSnapshot::Existing {
        requested_path: "/tmp/doc.md".into(),
        contents: "abc".into(),
        version: ver.clone(),
        stats: stats.clone(),
        asset_token: Some("fedcba9876543210fedcba9876543210".into()),
    };
    let json_disk = serde_json::to_string(&disk_snap).unwrap();
    assert!(
        json_disk.contains(r#""assetToken":"fedcba9876543210fedcba9876543210""#),
        "{json_disk}"
    );
    assert!(!json_disk.contains("asset_token"), "{json_disk}");

    let stream_snap = DocumentOpenStream::Existing {
        requested_path: "/tmp/doc.md".into(),
        version: ver.clone(),
        stats,
        asset_token: Some("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa".into()),
    };
    let json_stream = serde_json::to_string(&stream_snap).unwrap();
    assert!(
        json_stream.contains(r#""assetToken":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa""#),
        "{json_stream}"
    );
    assert!(!json_stream.contains("asset_token"), "{json_stream}");

    let saved_some = SaveDocumentResult::Saved {
        version: ver.clone(),
        durability: SaveDurability::Durable,
        asset_token: Some("bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb".into()),
    };
    let json_saved = serde_json::to_string(&saved_some).unwrap();
    assert!(
        json_saved.contains(r#""assetToken":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb""#),
        "{json_saved}"
    );
    assert!(!json_saved.contains("asset_token"), "{json_saved}");

    let saved_none = SaveDocumentResult::Saved {
        version: ver,
        durability: SaveDurability::Durable,
        asset_token: None,
    };
    let json_saved_none = serde_json::to_string(&saved_none).unwrap();
    assert!(!json_saved_none.contains("assetToken"), "{json_saved_none}");
    assert!(
        !json_saved_none.contains("asset_token"),
        "{json_saved_none}"
    );
}

#[test]
fn resolved_paths_are_normalized_and_compare_accepts_verbatim_expected_versions() {
    let root = tmp("normalize-resolved");
    let doc = root.join("note.md");
    write(&doc);
    let canonical = std::fs::canonicalize(&doc).unwrap();
    let canonical_raw = canonical.to_string_lossy().into_owned();
    let expected_display = crate::auth_scope::display_path_string(&canonical);
    assert!(!expected_display.starts_with(r"\\?\"));

    let DiskSnapshot::Existing { version, .. } = read_document_blocking(&canonical_raw).unwrap()
    else {
        panic!("expected Existing snapshot");
    };
    assert_eq!(version.resolved_path, expected_display);

    let DocumentOpenStream::Existing {
        version: stream_ver,
        ..
    } = read_document_streaming_blocking(&canonical_raw, 16, &|_| {}).unwrap()
    else {
        panic!("expected Existing stream");
    };
    assert_eq!(stream_ver.resolved_path, expected_display);

    let cache = DocumentVersionCache::default();
    let ExpectedDocumentVersion::Existing {
        version: cached_ver,
    } = read_document_version_cached(&cache, &canonical_raw).unwrap()
    else {
        panic!("expected Existing version");
    };
    assert_eq!(cached_ver.resolved_path, expected_display);

    // An in-flight legacy verbatim `resolved_path` must not trigger a false PathChangedConflict.
    let legacy_expected = ExpectedDocumentVersion::Existing {
        version: DocumentVersion {
            resolved_path: canonical_raw,
            fingerprint: version.fingerprint,
        },
    };
    let coordinator = DocumentCoordinator::default();
    match guarded_save(&coordinator, &expected_display, "updated", &legacy_expected).unwrap() {
        SaveDocumentResult::Saved {
            version: saved_ver, ..
        } => {
            assert_eq!(saved_ver.resolved_path, expected_display);
        }
        other => panic!("expected Saved without false conflict, got {other:?}"),
    }

    std::fs::remove_dir_all(root).ok();
}

#[test]
fn authorize_opened_document_skips_file_grant_when_covered_by_workspace_root() {
    let ws = tmp("ws-vs-solo");
    let ws_doc = ws.join("inside.md");
    write(&ws_doc);
    let outside = tmp("outside-solo");
    let solo_doc = outside.join("solo.md");
    write(&solo_doc);

    crate::auth_scope::authorize_workspace_root("ws-solo-win", &ws).unwrap();
    let ws_str = crate::auth_scope::display_path_string(&ws_doc);
    authorize_opened_document("ws-solo-win", &ws_str, &ws_str);
    assert!(authorize_document_ipc("ws-solo-win", &ws_str).is_ok());

    let solo_str = crate::auth_scope::display_path_string(&solo_doc);
    authorize_opened_document("ws-solo-win", &solo_str, &solo_str);
    assert!(authorize_document_ipc("ws-solo-win", &solo_str).is_ok());

    crate::auth_scope::revoke_window("ws-solo-win");
    std::fs::remove_dir_all(ws).ok();
    std::fs::remove_dir_all(outside).ok();
}
