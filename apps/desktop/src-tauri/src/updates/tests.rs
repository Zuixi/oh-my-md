use std::time::Duration;

use super::download::Outcome;
use super::*;

#[test]
fn update_process_status_and_check_info_serialize_camel_case() {
    assert_eq!(
        serde_json::to_string(&UpdateProcessStatus {
            checking: false,
            last_checked_at_ms: None,
        })
        .unwrap(),
        r#"{"checking":false}"#
    );
    assert_eq!(
        serde_json::to_string(&UpdateProcessStatus {
            checking: true,
            last_checked_at_ms: Some(1_700_000_000_000),
        })
        .unwrap(),
        r#"{"checking":true,"lastCheckedAtMs":1700000000000}"#
    );

    assert_eq!(
        serde_json::to_string(&UpdateCheckInfo {
            generation: 1,
            current_version: "0.1.8".into(),
            version: "0.1.9".into(),
            notes: "Bug fixes".into(),
            published_at: None,
            cached_bytes: 0,
        })
        .unwrap(),
        r#"{"generation":1,"currentVersion":"0.1.8","version":"0.1.9","notes":"Bug fixes","cachedBytes":0}"#
    );
    assert_eq!(
        serde_json::to_string(&UpdateCheckInfo {
            generation: 2,
            current_version: "0.1.8".into(),
            version: "0.1.9".into(),
            notes: "Release".into(),
            published_at: Some("2026-12-07T00:00:00Z".into()),
            cached_bytes: 4096,
        })
        .unwrap(),
        r#"{"generation":2,"currentVersion":"0.1.8","version":"0.1.9","notes":"Release","publishedAt":"2026-12-07T00:00:00Z","cachedBytes":4096}"#
    );
}

#[test]
fn update_download_event_variants_serialize_camel_case() {
    assert_eq!(
        serde_json::to_string(&UpdateDownloadEvent::Connecting { downloaded: 1024 }).unwrap(),
        r#"{"kind":"connecting","downloaded":1024}"#
    );
    assert_eq!(
        serde_json::to_string(&UpdateDownloadEvent::Progress {
            downloaded: 500,
            total: Some(1000),
            resumed: true,
        })
        .unwrap(),
        r#"{"kind":"progress","downloaded":500,"total":1000,"resumed":true}"#
    );
    assert_eq!(
        serde_json::to_string(&UpdateDownloadEvent::Progress {
            downloaded: 500,
            total: None,
            resumed: false,
        })
        .unwrap(),
        r#"{"kind":"progress","downloaded":500,"resumed":false}"#
    );
    assert_eq!(
        serde_json::to_string(&UpdateDownloadEvent::Verifying {
            downloaded: 1000,
            total: Some(1000),
        })
        .unwrap(),
        r#"{"kind":"verifying","downloaded":1000,"total":1000}"#
    );
    assert_eq!(
        serde_json::to_string(&UpdateDownloadEvent::Verifying {
            downloaded: 1000,
            total: None,
        })
        .unwrap(),
        r#"{"kind":"verifying","downloaded":1000}"#
    );
    assert_eq!(
        serde_json::to_string(&UpdateDownloadEvent::Finished {
            downloaded: 1000,
            total: Some(1000),
        })
        .unwrap(),
        r#"{"kind":"finished","downloaded":1000,"total":1000}"#
    );
    assert_eq!(
        serde_json::to_string(&UpdateDownloadEvent::Finished {
            downloaded: 1000,
            total: None,
        })
        .unwrap(),
        r#"{"kind":"finished","downloaded":1000}"#
    );
}

#[test]
fn cache_identity_follows_version_target_and_signature_not_url() {
    let first = cache_key("0.2.0", "windows-x86_64", "sig-alpha");
    assert_eq!(first, cache_key("0.2.0", "windows-x86_64", "sig-alpha"));
    assert_ne!(first, cache_key("0.2.0", "windows-x86_64", "sig-beta"));
    assert_ne!(first, cache_key("0.2.0", "darwin-aarch64", "sig-alpha"));
    assert_ne!(first, cache_key("0.2.1", "windows-x86_64", "sig-alpha"));
}

#[tokio::test]
async fn cleanup_stale_cache_files_keeps_current_checkpoint_and_backup() {
    let dir = tempfile::tempdir().unwrap();
    let current = dir.path().join("current.part");
    for name in [
        "current.part",
        "current.part.backup",
        "current.part.full",
        "old.part",
        "old.part.backup",
    ] {
        tokio::fs::write(dir.path().join(name), b"x").await.unwrap();
    }
    for keep in ["unrelated.json", "unrelated.ready"] {
        tokio::fs::write(dir.path().join(keep), b"{}")
            .await
            .unwrap();
    }

    cleanup_stale_cache_files(&current).await.unwrap();

    assert!(current.exists());
    assert!(dir.path().join("current.part.backup").exists());
    assert!(dir.path().join("unrelated.json").exists());
    assert!(dir.path().join("unrelated.ready").exists());
    for name in ["current.part.full", "old.part", "old.part.backup"] {
        assert!(!dir.path().join(name).exists(), "{name} should be removed");
    }
}

#[tokio::test]
async fn cancel_token_cancels_in_flight_async_stage_cleanly() {
    let pre = CancelToken::new();
    pre.cancel();
    let pre_err = cancellable(&pre, async { Ok::<(), String>(()) })
        .await
        .unwrap_err();
    assert!(pre_err.contains("cancelled"), "{pre_err}");

    let live = CancelToken::new();
    let trigger = live.clone();
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_millis(15)).await;
        trigger.cancel();
    });
    let live_err = cancellable(&live, async {
        tokio::time::sleep(Duration::from_secs(5)).await;
        Ok::<(), String>(())
    })
    .await
    .unwrap_err();
    assert!(live_err.contains("cancelled"), "{live_err}");
}

#[test]
fn progress_throttle_emits_on_percent_and_256kib_steps_and_clamps_overflow() {
    let mut throttle = ProgressThrottle::default();
    assert_eq!(
        throttle.report(0, Some(1000), false),
        Some(UpdateDownloadEvent::Progress {
            downloaded: 0,
            total: Some(1000),
            resumed: false,
        })
    );
    assert_eq!(throttle.report(9, Some(1000), false), None);
    assert_eq!(
        throttle.report(10, Some(1000), false),
        Some(UpdateDownloadEvent::Progress {
            downloaded: 10,
            total: Some(1000),
            resumed: false,
        })
    );
    assert!(throttle.report(1000, Some(1000), false).is_some());
    assert_eq!(throttle.report(1200, Some(1000), false), None);

    let mut unknown = ProgressThrottle::default();
    assert!(unknown.report(0, None, false).is_some());
    assert_eq!(unknown.report(128 * 1024, None, false), None);
    assert_eq!(
        unknown.report(256 * 1024, None, false),
        Some(UpdateDownloadEvent::Progress {
            downloaded: 256 * 1024,
            total: None,
            resumed: false,
        })
    );
    assert_eq!(unknown.report(512 * 1024 - 1, None, false), None);
    assert!(unknown.report(512 * 1024, None, false).is_some());
}

#[test]
fn parse_endpoints_supports_multiple_urls_and_rejects_invalid_configs() {
    let parsed = parse_endpoints(&[
        serde_json::json!("https://zuixi.github.io/oh-my-md/updates/stable/latest.json"),
        serde_json::json!("https://mirror.example.com/oh-my-md/latest.json"),
    ])
    .unwrap();
    assert_eq!(parsed.len(), 2);
    assert!(parse_endpoints(&[]).is_err());
    assert!(parse_endpoints(&[serde_json::json!("not a url")]).is_err());
    assert!(parse_endpoints(&[serde_json::json!(42)]).is_err());
}

#[test]
fn verify_failure_retry_policy_retries_resumed_or_unknown_length_only() {
    let fresh_known = Outcome {
        resumed: false,
        total: Some(100),
        downloaded: 100,
    };
    assert!(!should_retry_after_verify_failure(&fresh_known, 0));

    let resumed = Outcome {
        resumed: true,
        total: Some(100),
        downloaded: 100,
    };
    assert!(should_retry_after_verify_failure(&resumed, 0));
    assert!(should_retry_after_verify_failure(&resumed, 1));
    assert!(!should_retry_after_verify_failure(&resumed, 2));

    let unknown_total = Outcome {
        resumed: false,
        total: None,
        downloaded: 100,
    };
    assert!(should_retry_after_verify_failure(&unknown_total, 0));
    assert!(should_retry_after_verify_failure(&unknown_total, 1));
    assert!(!should_retry_after_verify_failure(&unknown_total, 2));
}

#[tokio::test]
async fn run_with_timeout_bounds_stalled_downloads_and_preserves_cancellation() {
    let token = CancelToken::new();
    let err = run_with_timeout(
        Duration::from_millis(25),
        &token,
        std::future::pending::<Result<(), String>>(),
    )
    .await
    .unwrap_err();
    assert_eq!(err, "update download timed out");

    let cancelled = CancelToken::new();
    cancelled.cancel();
    let err = run_with_timeout(
        Duration::from_millis(25),
        &cancelled,
        std::future::pending::<Result<(), String>>(),
    )
    .await
    .unwrap_err();
    assert_eq!(err, CANCELLED_ERROR);
}

#[test]
fn redirect_policy_forbids_https_downgrade_and_caps_hops() {
    let https = |host: &str| url::Url::parse(&format!("https://{host}/pkg")).unwrap();
    let http = |host: &str| url::Url::parse(&format!("http://{host}/pkg")).unwrap();

    // HTTPS -> HTTP and HTTPS -> FTP are refused.
    assert_eq!(
        check_redirect(&[https("a.example")], &http("b.example")),
        Err("refusing insecure redirect from https")
    );
    assert_eq!(
        check_redirect(&[http("a.example"), https("b.example")], &http("c.example")),
        Err("refusing insecure redirect from https")
    );
    assert_eq!(
        check_redirect(
            &[https("a.example")],
            &url::Url::parse("ftp://b.example/pkg").unwrap()
        ),
        Err("refusing insecure redirect from https")
    );

    // Local HTTP -> HTTP and HTTPS -> HTTPS up to 9 previous hops are allowed.
    assert_eq!(
        check_redirect(&[http("127.0.0.1")], &http("127.0.0.1")),
        Ok(())
    );
    let nine_hops: Vec<_> = (0..9).map(|i| https(&format!("h{i}.example"))).collect();
    assert_eq!(check_redirect(&nine_hops, &https("final.example")), Ok(()));

    // 10 previous hops exceeds the cap.
    let ten_hops: Vec<_> = (0..10).map(|i| https(&format!("h{i}.example"))).collect();
    assert_eq!(
        check_redirect(&ten_hops, &https("too-far.example")),
        Err("too many redirects")
    );
}

#[tokio::test]
async fn verify_io_error_preserves_part_while_signature_error_removes_it() {
    let dir = tempfile::tempdir().unwrap();
    let resumed = Outcome {
        resumed: true,
        total: Some(10),
        downloaded: 10,
    };
    let fresh = Outcome {
        resumed: false,
        total: Some(10),
        downloaded: 10,
    };

    // IO read failure must keep `.part` intact on disk.
    let io_path = dir.path().join("io.part");
    tokio::fs::write(&io_path, b"0123456789").await.unwrap();
    let err =
        cache::handle_verify_failure(&io_path, VerifyError::Io("disk locked".into()), &resumed, 0)
            .await
            .unwrap_err();
    assert_eq!(err, "disk locked");
    assert!(io_path.exists(), "IO error must never delete .part");

    // Signature failure on resumed attempt 0 deletes `.part` and signals retry.
    let sig_retry_path = dir.path().join("sig-retry.part");
    tokio::fs::write(&sig_retry_path, b"corrupt").await.unwrap();
    let should_retry = cache::handle_verify_failure(
        &sig_retry_path,
        VerifyError::Signature("bad signature".into()),
        &resumed,
        0,
    )
    .await
    .unwrap();
    assert!(should_retry);
    assert!(!sig_retry_path.exists());

    // Signature failure on fresh known-length download deletes `.part` and fails.
    let sig_fail_path = dir.path().join("sig-fail.part");
    tokio::fs::write(&sig_fail_path, b"corrupt").await.unwrap();
    let err = cache::handle_verify_failure(
        &sig_fail_path,
        VerifyError::Signature("bad signature".into()),
        &fresh,
        0,
    )
    .await
    .unwrap_err();
    assert_eq!(err, "bad signature");
    assert!(!sig_fail_path.exists());
}

#[tokio::test]
async fn cleanup_all_cache_files_removes_leftover_checkpoints_and_tolerates_missing_dir() {
    let dir = tempfile::tempdir().unwrap();
    let missing = dir.path().join("does-not-exist");
    cache::cleanup_all_cache_files(&missing).await.unwrap();

    let leftover_part = dir.path().join("0.1.9-windows-x86_64-abc.part");
    let leftover_full = dir.path().join("0.1.9-windows-x86_64-abc.part.full");
    let leftover_backup = dir.path().join("0.1.9-windows-x86_64-abc.part.backup");
    let unrelated = dir.path().join("notes.txt");
    for file in [&leftover_part, &leftover_full, &leftover_backup, &unrelated] {
        tokio::fs::write(file, b"data").await.unwrap();
    }

    cache::cleanup_all_cache_files(dir.path()).await.unwrap();
    assert!(!leftover_part.exists());
    assert!(!leftover_full.exists());
    assert!(!leftover_backup.exists());
    assert!(unrelated.exists());
}

#[test]
fn updater_commands_enforce_capability_before_touching_state() {
    #[cfg(debug_assertions)]
    {
        let cap = policy::resolve_update_capability();
        assert!(policy::enforce_check_capability(&cap).is_err());
        assert!(policy::enforce_install_capability(&cap).is_err());
    }

    let source = include_str!("mod.rs");
    for (command, guard) in [
        (
            "pub(crate) async fn update_check(",
            "policy::enforce_check_capability(&policy::resolve_update_capability())",
        ),
        (
            "pub(crate) async fn update_download(",
            "policy::enforce_install_capability(&policy::resolve_update_capability())",
        ),
        (
            "pub(crate) async fn update_install(",
            "policy::enforce_install_capability(&policy::resolve_update_capability())",
        ),
    ] {
        let start = source
            .find(command)
            .unwrap_or_else(|| panic!("missing command signature {command}"));
        let body = &source[start..];
        let guard_pos = body
            .find(guard)
            .unwrap_or_else(|| panic!("{command} must call {guard}"));
        let state_pos = body
            .find("app.state::<UpdateManager>()")
            .unwrap_or_else(|| panic!("{command} must access UpdateManager"));
        assert!(
            guard_pos < state_pos,
            "{command} must enforce capability before accessing UpdateManager"
        );
    }
}
