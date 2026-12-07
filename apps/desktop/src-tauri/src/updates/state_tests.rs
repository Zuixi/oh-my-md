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
fn discard_ignores_stale_generation_and_clears_matching_or_unconditional() {
    let mut slots: UpdateSlots<&str, Vec<u8>> = UpdateSlots::default();
    let first_gen = slots.advance_generation();
    slots.pending = Some("0.1.9");
    slots.downloaded = Some(vec![1, 2, 3]);

    // A second check advances the generation before the previous handle closes.
    let second_gen = slots.advance_generation();
    slots.pending = Some("0.2.0");
    slots.downloaded = Some(vec![4, 5, 6]);

    // Closing the superseded handle must not wipe the newer check's state.
    slots.discard(Some(first_gen));
    assert_eq!(slots.pending, Some("0.2.0"));
    assert_eq!(slots.downloaded, Some(vec![4, 5, 6]));

    // Closing the active generation clears both pending and downloaded slots.
    slots.discard(Some(second_gen));
    assert_eq!(slots.pending, None);
    assert_eq!(slots.downloaded, None);

    // An unconditional discard (None) always clears both slots.
    let _ = slots.advance_generation();
    slots.pending = Some("0.2.1");
    slots.downloaded = Some(vec![7, 8, 9]);
    slots.discard(None);
    assert_eq!(slots.pending, None);
    assert_eq!(slots.downloaded, None);
}

#[test]
fn per_window_slots_isolate_check_status_gates_discard_cancel_and_forget() {
    let mut state: UpdateState<&str, (&str, u64)> = UpdateState::default();
    let same = |d: &(&str, u64), p: &&str| d.0 == *p;

    // Checking status, last-checked timestamp, and check gates are isolated per window.
    let gate_a = state.check_gate("win-a");
    let gate_b = state.check_gate("win-b");
    assert!(!Arc::ptr_eq(&gate_a, &gate_b));
    assert!(Arc::ptr_eq(&gate_a, &state.check_gate("win-a")));

    state.begin_check("win-a");
    assert!(state.status("win-a").checking);
    assert!(!state.status("win-b").checking);

    let gen_a = state.record_update("win-a", 100, "0.2.0", same);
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

    let (_, _, token_a, _) = state.begin_download("win-a", Some(gen_a), same).unwrap();

    // Window B cancelling or checking/discarding/closing must not touch Window A.
    state.cancel_download("win-b");
    assert!(!token_a.is_cancelled());
    let gen_b = state.record_update("win-b", 101, "0.2.0", same);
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

    // Window A finishes its download; Window B checking fresh stays isolated.
    state
        .finish_download("win-a", gen_a, ("0.2.0", 64))
        .unwrap();
    state.active_download = None;
    let gen_b2 = state.record_update("win-b", 103, "0.2.1", same);
    assert_eq!(gen_b, 1);
    assert_eq!(gen_b2, 1);
    assert_eq!(
        state.slots_by_window["win-a"].downloaded,
        Some(("0.2.0", 64))
    );
    assert_eq!(state.slots_by_window["win-b"].downloaded, None);

    // Forgetting Window A cancels its active download and removes only Window A.
    let (_, _, token_a2, _) = state.begin_download("win-a", Some(gen_a), same).unwrap();
    state.forget_window("win-a");
    assert!(token_a2.is_cancelled());
    assert!(!state.slots_by_window.contains_key("win-a"));
    assert!(!state.check_gates.contains_key("win-a"));
    assert_eq!(state.slots_by_window["win-b"].pending, Some("0.2.1"));
}

#[test]
fn generation_mismatch_is_rejected_on_download_and_install() {
    let mut state: UpdateState<&str, (&str, u64)> = UpdateState::default();
    let same = |d: &(&str, u64), p: &&str| d.0 == *p;

    let gen1 = state.record_update("main", 100, "0.2.0", same);
    let gen2 = state.record_update("main", 101, "0.2.1", same);
    assert_ne!(gen1, gen2);

    assert_eq!(
        state.begin_download("main", Some(gen1), same).err(),
        Some(STALE_HANDLE_ERROR.to_string())
    );
    let (_, active_gen, _, _) = state.begin_download("main", Some(gen2), same).unwrap();
    assert_eq!(active_gen, gen2);

    // A stale generation cannot store a download or start an install.
    assert_eq!(
        state.finish_download("main", gen1, ("0.2.0", 12)),
        Err(STALE_HANDLE_ERROR.to_string())
    );
    state.finish_download("main", gen2, ("0.2.1", 42)).unwrap();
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
    let mut state: UpdateState<&str, (&str, u64)> = UpdateState::default();
    let same = |d: &(&str, u64), p: &&str| d.0 == *p;

    let gen = state.record_update("main", 100, "0.2.0", same);
    let _ = state.begin_download("main", Some(gen), same).unwrap();
    state.finish_download("main", gen, ("0.2.0", 128)).unwrap();
    state.active_download = None;

    // First install attempt starts and fails (guard resets `installing = false`).
    let (verified, install_gen) = state.begin_install("main", Some(gen)).unwrap();
    assert_eq!(verified, ("0.2.0", 128));
    assert_eq!(install_gen, gen);
    assert!(state.installing);
    assert!(state.begin_install("main", Some(gen)).is_err());
    state.installing = false;

    // Verified slot and pending entry must still be intact for retry.
    assert_eq!(
        state.slots_by_window["main"].downloaded,
        Some(("0.2.0", 128))
    );
    assert_eq!(state.slots_by_window["main"].pending, Some("0.2.0"));

    // Retry succeeds and clears only this window's slots.
    let (retried, retry_gen) = state.begin_install("main", Some(gen)).unwrap();
    assert_eq!(retried, ("0.2.0", 128));
    state.complete_install("main", retry_gen);
    state.installing = false;
    assert_eq!(state.slots_by_window["main"].downloaded, None);
    assert_eq!(state.slots_by_window["main"].pending, None);
}

#[test]
fn can_clean_all_cache_only_when_no_window_holds_or_runs_an_update() {
    let mut state: UpdateState<&str, (&str, u64)> = UpdateState::default();
    let same = |d: &(&str, u64), p: &&str| d.0 == *p;
    assert!(state.can_clean_all_cache());

    let gen = state.record_update("win-a", 100, "0.2.0", same);
    assert!(!state.can_clean_all_cache());

    // Another window finding no update must not sweep while win-a still has a pending update.
    state.record_no_update("win-b", 101);
    assert!(!state.can_clean_all_cache());

    let _ = state.begin_download("win-a", Some(gen), same).unwrap();
    state.record_no_update("win-a", 102);
    // Active download still blocks cache sweep.
    assert!(!state.can_clean_all_cache());
    state.active_download = None;
    assert!(state.can_clean_all_cache());

    // Active install also blocks cache sweep.
    state.installing = true;
    assert!(!state.can_clean_all_cache());
    state.installing = false;
    assert!(state.can_clean_all_cache());
}
