use super::*;

#[test]
fn update_manager_defaults_and_cancel_noop() {
    let manager = UpdateManager::default();
    assert_eq!(
        manager.status("main"),
        UpdateProcessStatus {
            checking: false,
            last_checked_at_ms: None,
        }
    );
    manager.cancel_download("main");
    manager.discard("main", None);
    manager.discard("main", Some(99));
    manager.forget_window("main");
}

#[test]
fn discard_advances_generation_and_blocks_stale_finish_download() {
    let mut state: UpdateState<&str, (&str, PathBuf)> = UpdateState::default();
    let same = |d: &(&str, PathBuf), p: &&str| d.0 == *p;

    let (gen1, _) = state.record_update("main", 100, "0.2.0", RecordVerified::Clear, same);
    let (_, active_gen, _) = state.begin_download("main", Some(gen1)).unwrap();

    state.discard("main", Some(gen1));
    assert_eq!(state.slots_by_window["main"].pending, None);
    assert_eq!(state.slots_by_window["main"].downloaded, None);
    assert_ne!(state.slots_by_window["main"].generation, gen1);

    assert_eq!(
        state.finish_download("main", active_gen, ("0.2.0", PathBuf::from("a.ready"))),
        Err(STALE_HANDLE_ERROR.to_string())
    );
    assert_eq!(state.slots_by_window["main"].downloaded, None);
}

#[test]
fn record_update_hydrates_preserves_on_io_error_and_clears_on_absent() {
    let mut state: UpdateState<&str, (&str, PathBuf)> = UpdateState::default();
    let same = |d: &(&str, PathBuf), p: &&str| d.0 == *p;
    let ready = ("0.2.0", PathBuf::from("0.2.0.ready"));

    let (gen1, already1) = state.record_update(
        "main",
        100,
        "0.2.0",
        RecordVerified::Verified(ready.clone()),
        same,
    );
    assert_eq!(gen1, 1);
    assert!(already1);

    let (gen2, already2) =
        state.record_update("main", 101, "0.2.0", RecordVerified::PreserveMatching, same);
    assert_eq!(gen2, 2);
    assert!(already2);
    assert_eq!(state.slots_by_window["main"].downloaded, Some(ready));

    let (gen3, already3) =
        state.record_update("main", 102, "0.2.1", RecordVerified::PreserveMatching, same);
    assert_eq!(gen3, 3);
    assert!(!already3);
    assert_eq!(state.slots_by_window["main"].downloaded, None);

    let (gen4, already4) = state.record_update("main", 103, "0.2.1", RecordVerified::Clear, same);
    assert_eq!(gen4, 4);
    assert!(!already4);
}

#[test]
fn active_cache_keys_and_complete_install_coordinate_across_windows() {
    let mut state: UpdateState<&str, (&str, PathBuf)> = UpdateState::default();
    let same = |d: &(&str, PathBuf), p: &&str| d.0 == *p;
    let shared_path = PathBuf::from("0.2.0.ready");

    let (gen_a, _) = state.record_update(
        "win-a",
        100,
        "0.2.0",
        RecordVerified::Verified(("0.2.0", shared_path.clone())),
        same,
    );
    let _ = state.record_update(
        "win-b",
        101,
        "0.2.0",
        RecordVerified::Verified(("0.2.0", shared_path.clone())),
        same,
    );
    let _ = state.record_update("win-c", 102, "0.2.1", RecordVerified::Clear, same);

    let mut keys = state.active_cache_keys(|p| (*p).to_string(), |d| d.0.to_string());
    keys.sort();
    assert_eq!(keys, vec!["0.2.0".to_string(), "0.2.1".to_string()]);

    let (_, install_gen) = state.begin_install("win-a", Some(gen_a)).unwrap();
    state.complete_install("win-a", install_gen, &shared_path, |item| &item.1);
    state.installing = false;

    assert_eq!(state.slots_by_window["win-a"].downloaded, None);
    assert_eq!(state.slots_by_window["win-a"].pending, None);
    assert_eq!(state.slots_by_window["win-b"].downloaded, None);
    assert_eq!(state.slots_by_window["win-c"].pending, Some("0.2.1"));
}

#[test]
fn per_window_slots_isolate_check_status_gates_discard_cancel_and_forget() {
    let mut state: UpdateState<&str, (&str, PathBuf)> = UpdateState::default();
    let same = |d: &(&str, PathBuf), p: &&str| d.0 == *p;

    let gate_a = state.check_gate("win-a");
    let gate_b = state.check_gate("win-b");
    assert!(!Arc::ptr_eq(&gate_a, &gate_b));
    assert!(Arc::ptr_eq(&gate_a, &state.check_gate("win-a")));

    state.begin_check("win-a");
    assert!(state.status("win-a").checking);
    assert!(!state.status("win-b").checking);

    let (gen_a, already_a) =
        state.record_update("win-a", 100, "0.2.0", RecordVerified::Clear, same);
    assert!(!already_a);
    state.end_check("win-a");
    assert_eq!(
        state.status("win-a"),
        UpdateProcessStatus {
            checking: false,
            last_checked_at_ms: Some(100),
        }
    );
    assert_eq!(
        state.status("win-b"),
        UpdateProcessStatus {
            checking: false,
            last_checked_at_ms: None,
        }
    );

    let (_, _, token_a) = state.begin_download("win-a", Some(gen_a)).unwrap();

    state.cancel_download("win-b");
    assert!(!token_a.is_cancelled());
    let (gen_b, _) = state.record_update("win-b", 101, "0.2.0", RecordVerified::Clear, same);
    state.record_no_update("win-b", 102);
    assert_eq!(state.status("win-b").last_checked_at_ms, Some(102));
    assert_eq!(state.status("win-a").last_checked_at_ms, Some(100));
    state.discard("win-b", None);
    state.forget_window("win-b");
    assert!(!token_a.is_cancelled());
    assert!(state.slots_by_window.contains_key("win-a"));
    assert!(!state.slots_by_window.contains_key("win-b"));
    assert!(!state.check_gates.contains_key("win-b"));
    assert_eq!(state.slots_by_window["win-a"].pending, Some("0.2.0"));

    let ready_a = ("0.2.0", PathBuf::from("0.2.0.ready"));
    state
        .finish_download("win-a", gen_a, ready_a.clone())
        .unwrap();
    state.active_download = None;
    let (gen_b2, _) = state.record_update("win-b", 103, "0.2.1", RecordVerified::Clear, same);
    assert_eq!(gen_b, 1);
    assert_eq!(gen_b2, 1);
    assert_eq!(state.slots_by_window["win-a"].downloaded, Some(ready_a));
    assert_eq!(state.slots_by_window["win-b"].downloaded, None);

    let (_, _, token_a2) = state.begin_download("win-a", Some(gen_a)).unwrap();
    state.forget_window("win-a");
    assert!(token_a2.is_cancelled());
    assert!(!state.slots_by_window.contains_key("win-a"));
    assert!(!state.check_gates.contains_key("win-a"));
    assert_eq!(state.slots_by_window["win-b"].pending, Some("0.2.1"));
}

#[test]
fn generation_mismatch_is_rejected_on_download_and_install() {
    let mut state: UpdateState<&str, (&str, PathBuf)> = UpdateState::default();
    let same = |d: &(&str, PathBuf), p: &&str| d.0 == *p;

    let (gen1, _) = state.record_update("main", 100, "0.2.0", RecordVerified::Clear, same);
    let (gen2, _) = state.record_update("main", 101, "0.2.1", RecordVerified::Clear, same);
    assert_ne!(gen1, gen2);

    assert_eq!(
        state.begin_download("main", Some(gen1)).err(),
        Some(STALE_HANDLE_ERROR.to_string())
    );
    let (_, active_gen, _) = state.begin_download("main", Some(gen2)).unwrap();
    assert_eq!(active_gen, gen2);

    assert_eq!(
        state.finish_download("main", gen1, ("0.2.0", PathBuf::from("0.2.0.ready"))),
        Err(STALE_HANDLE_ERROR.to_string())
    );
    state
        .finish_download("main", gen2, ("0.2.1", PathBuf::from("0.2.1.ready")))
        .unwrap();
    state.active_download = None;

    assert_eq!(
        state.begin_install("main", Some(gen1)),
        Err(STALE_HANDLE_ERROR.to_string())
    );
    assert_eq!(
        state.begin_install("unknown", Some(gen2)),
        Err(STALE_HANDLE_ERROR.to_string())
    );
}

#[test]
fn install_failure_preserves_verified_slot_for_retry_and_success_clears_it() {
    let mut state: UpdateState<&str, (&str, PathBuf)> = UpdateState::default();
    let same = |d: &(&str, PathBuf), p: &&str| d.0 == *p;
    let ready_path = PathBuf::from("0.2.0.ready");
    let ready = ("0.2.0", ready_path.clone());

    let (gen, _) = state.record_update("main", 100, "0.2.0", RecordVerified::Clear, same);
    let _ = state.begin_download("main", Some(gen)).unwrap();
    state.finish_download("main", gen, ready.clone()).unwrap();
    state.active_download = None;

    let (verified, install_gen) = state.begin_install("main", Some(gen)).unwrap();
    assert_eq!(verified, ready);
    assert_eq!(install_gen, gen);
    assert!(state.installing);
    assert!(state.begin_install("main", Some(gen)).is_err());
    state.installing = false;

    assert_eq!(
        state.slots_by_window["main"].downloaded,
        Some(ready.clone())
    );
    assert_eq!(state.slots_by_window["main"].pending, Some("0.2.0"));

    let (retried, retry_gen) = state.begin_install("main", Some(gen)).unwrap();
    assert_eq!(retried, ready);
    state.complete_install("main", retry_gen, &ready_path, |item| &item.1);
    state.installing = false;
    assert_eq!(state.slots_by_window["main"].downloaded, None);
    assert_eq!(state.slots_by_window["main"].pending, None);
}

#[test]
fn can_clean_all_cache_only_when_no_window_holds_or_runs_an_update() {
    let mut state: UpdateState<&str, (&str, PathBuf)> = UpdateState::default();
    let same = |d: &(&str, PathBuf), p: &&str| d.0 == *p;
    assert!(state.can_clean_all_cache());

    let (gen, _) = state.record_update("win-a", 100, "0.2.0", RecordVerified::Clear, same);
    assert!(!state.can_clean_all_cache());

    state.record_no_update("win-b", 101);
    assert!(!state.can_clean_all_cache());

    let _ = state.begin_download("win-a", Some(gen)).unwrap();
    state.record_no_update("win-a", 102);
    assert!(!state.can_clean_all_cache());
    state.active_download = None;
    assert!(state.can_clean_all_cache());

    state.installing = true;
    assert!(!state.can_clean_all_cache());
    state.installing = false;
    assert!(state.can_clean_all_cache());
}
