use super::*;

#[test]
fn pending_queue_is_per_window_bounded_and_deduped() {
    queue_open_file("main", "/tmp/a.md");
    queue_open_file("main", "/tmp/a.md"); // dedupe
    queue_open_file("editor-2", "/tmp/b.md");
    for i in 0..(MAX_PENDING_OPEN_FILES + 5) {
        queue_open_file("main", &format!("/tmp/m{i}.md"));
    }
    assert_eq!(take_pending("main").len(), MAX_PENDING_OPEN_FILES);
    assert!(take_pending("main").is_empty(), "drain consumes");
    assert_eq!(
        take_pending("editor-2"),
        vec!["/tmp/b.md".to_string()],
        "other window's queue untouched"
    );
}

#[test]
fn drop_pending_discards_only_that_windows_queue() {
    // Distinct labels from the other pending test: the queue map is a
    // shared static and cargo runs this module's tests in parallel.
    queue_open_file("editor-31", "/tmp/a.md");
    queue_open_file("editor-32", "/tmp/b.md");
    drop_pending("editor-31");
    assert!(
        take_pending("editor-31").is_empty(),
        "dropped queue drains nothing"
    );
    assert_eq!(
        take_pending("editor-32"),
        vec!["/tmp/b.md".to_string()],
        "other window's queue untouched"
    );
}

fn meta(paths: &[&str], folder: Option<&str>) -> WindowMeta {
    WindowMeta {
        open_paths: paths.iter().map(|s| s.to_string()).collect(),
        folder: folder.map(str::to_string),
    }
}

#[test]
fn only_non_export_labels_count_as_editor_windows() {
    assert!(is_editor_window_label("main"));
    assert!(is_editor_window_label("editor-12"));
    assert!(!is_editor_window_label(
        "omd-export-00112233445566778899aabbccddeeff"
    ));
    assert!(!is_editor_window_label(EXPORT_WINDOW_PREFIX));
}

#[test]
fn register_seeds_counter_from_editor_labels() {
    let mut r = WindowRegistry::default();
    r.register("main");
    r.register("editor-7");
    assert_eq!(r.next_label(), "editor-8");
}

#[test]
fn reserve_label_allocates_distinct_labels_before_build_completes() {
    let mut r = WindowRegistry::default();
    r.register("main");
    assert_eq!(r.reserve_label(None).unwrap(), "editor-1");
    assert_eq!(r.reserve_label(None).unwrap(), "editor-2");
    assert_eq!(r.reserve_label(Some("editor-9")).unwrap(), "editor-9");
    assert_eq!(r.reserve_label(None).unwrap(), "editor-10");
    assert_eq!(
        r.labels(),
        &["main", "editor-1", "editor-2", "editor-9", "editor-10"]
    );
}

#[test]
fn reserve_label_rejects_already_registered_explicit_label() {
    let mut r = WindowRegistry::default();
    r.register("main");
    r.register("editor-2");

    assert!(r.reserve_label(Some("main")).is_err());
    assert!(r.reserve_label(Some("editor-2")).is_err());
    assert_eq!(r.labels(), &["main", "editor-2"]);
    assert_eq!(r.next_label(), "editor-3");
}

#[test]
fn rollback_clears_registry_pending_marker_grants_and_queue() {
    let dir = tempfile::tempdir().unwrap();
    let doc = dir.path().join("note.md");
    std::fs::write(&doc, "hello").unwrap();
    let doc_str = doc.to_string_lossy().into_owned();

    let mut r = WindowRegistry::default();
    let label = r
        .reserve_pending_label(Some("editor-rollback-test"))
        .unwrap();
    assert!(r.is_pending_create(&label));
    crate::auth_scope::authorize_document_file(&label, &doc).unwrap();
    queue_open_file(&label, &doc_str);

    r.unregister(&label);
    rollback_window_side_effects(&label);

    assert!(r.labels().is_empty());
    assert!(!r.is_pending_create(&label));
    assert!(take_pending(&label).is_empty());
    assert!(
        crate::auth_scope::assert_file_or_workspace_authorized(Some(&label), &doc).is_err(),
        "failed window creation must revoke pre-granted document scope"
    );
}

#[test]
fn route_open_file_burst_with_no_live_window_coalesces_into_one_pending_window() {
    let mut r = WindowRegistry::default();
    // First file in a burst sees no window -> spawns one and reserves it pending.
    assert_eq!(
        decide_open_file_route(&r, "/docs/a.md", |_| false),
        OpenFileRoute::SpawnNew
    );
    let label = r.reserve_pending_label(None).unwrap();
    assert_eq!(label, "editor-1");

    // Subsequent files in the same native burst arrive before the webview attaches:
    // they must route to the pending window instead of spawning N duplicate windows.
    assert_eq!(
        decide_open_file_route(&r, "/docs/b.md", |_| false),
        OpenFileRoute::PendingWindow("editor-1".into())
    );
    assert_eq!(
        decide_open_file_route(&r, "/docs/c.md", |_| false),
        OpenFileRoute::PendingWindow("editor-1".into())
    );

    // Once the window attaches and clears its pending flag, routing delivers live.
    r.clear_pending_create(&label);
    assert_eq!(
        decide_open_file_route(&r, "/docs/d.md", |l| l == "editor-1"),
        OpenFileRoute::LiveWindow("editor-1".into())
    );
}

#[test]
fn ensure_window_coalesces_while_pending_and_ignores_stale_dead_labels() {
    let mut r = WindowRegistry::default();
    assert_eq!(
        decide_ensure_window(&r, |_| false),
        EnsureWindowAction::SpawnNew
    );

    let pending = r.reserve_pending_label(None).unwrap();
    assert_eq!(
        decide_ensure_window(&r, |_| false),
        EnsureWindowAction::WaitPending
    );

    // Once pending is cleared, a label whose webview is dead (e.g. closed
    // before Destroyed ran) must NOT suppress spawning a replacement window.
    r.clear_pending_create(&pending);
    assert_eq!(
        decide_ensure_window(&r, |_| false),
        EnsureWindowAction::SpawnNew
    );
    assert_eq!(
        decide_open_file_route(&r, "/docs/a.md", |_| false),
        OpenFileRoute::SpawnNew
    );
    assert_eq!(
        decide_ensure_window(&r, |l| l == pending),
        EnsureWindowAction::FocusLive(pending)
    );
}

#[test]
fn register_is_idempotent_and_unregister_prunes_everywhere() {
    let mut r = WindowRegistry::default();
    r.register("main");
    r.register("main");
    r.note_focused("main");
    assert_eq!(r.labels(), &["main".to_string()]);
    r.unregister("main");
    assert!(r.labels().is_empty());
    assert_eq!(r.focused(), None);
    assert!(r.meta("main").is_none());
}

#[test]
fn mru_moves_focused_window_first() {
    let mut r = WindowRegistry::default();
    r.register("main");
    r.register("editor-2");
    r.register("editor-3");
    assert_eq!(r.focused(), Some("editor-3"));
    r.note_focused("main");
    assert_eq!(r.focused(), Some("main"));
    r.note_focused("unknown"); // no-op for unregistered labels
    assert_eq!(r.focused(), Some("main"));
}

#[test]
fn pick_window_prefers_exact_match_then_folder_then_mru() {
    let mut r = WindowRegistry::default();
    r.register("main");
    r.set_meta("main", meta(&["/docs/a.md"], Some("/docs")));
    r.register("editor-2");
    r.set_meta("editor-2", meta(&["/notes/b.md"], Some("/notes")));
    // MRU tie-break favors editor-2
    r.note_focused("editor-2");
    // exact mirror match wins even unfocused
    assert_eq!(pick_window(&r, "/docs/a.md"), Some("main"));
    // folder containment +5 beats sibling-dir +1
    assert_eq!(pick_window(&r, "/docs/new.md"), Some("main"));
    // sibling dir of editor-2's open file (+1) beats nothing; MRU also editor-2
    assert_eq!(pick_window(&r, "/notes/c.md"), Some("editor-2"));
    // no signal at all -> MRU window
    assert_eq!(pick_window(&r, "/other/x.md"), Some("editor-2"));
    // and an empty registry has no opinion
    assert_eq!(pick_window(&WindowRegistry::default(), "/other/x.md"), None);
}

#[test]
fn folder_match_requires_separator_boundary() {
    let mut r = WindowRegistry::default();
    r.register("main");
    r.set_meta("main", meta(&[], Some("/docs")));
    // "/docs-extra/x.md" must NOT count as inside "/docs"; still the MRU
    // fallback here because main is the only window
    assert_eq!(pick_window(&r, "/docs-extra/x.md"), Some("main"));
    // prove the +5 did not come from a prefix bug: with a competitor the
    // boundary decides
    r.register("editor-2");
    r.set_meta("editor-2", meta(&["/docs-extra/y.md"], None));
    assert_eq!(pick_window(&r, "/docs-extra/x.md"), Some("editor-2"));
}

#[test]
fn window_with_path_matches_exact_mirror_entry() {
    let mut r = WindowRegistry::default();
    r.register("main");
    r.set_meta("main", meta(&["/tmp/a.md"], None));
    r.register("editor-2");
    r.set_meta("editor-2", meta(&[], Some("/tmp/docs")));
    assert_eq!(r.window_with_path("/tmp/a.md"), Some("main"));
    assert_eq!(r.window_with_path("/tmp/other.md"), None);
}

#[test]
fn meta_from_payload_parses_paths_and_folder_tolerantly() {
    let parsed =
        meta_from_payload(r#"{"folder":"/d","openPaths":["/a.md","/b.md"],"activePath":"/a.md"}"#);
    assert_eq!(
        parsed.open_paths,
        vec!["/a.md".to_string(), "/b.md".to_string()]
    );
    assert_eq!(parsed.folder.as_deref(), Some("/d"));

    // Malformed JSON and wrong-typed fields degrade to an empty mirror
    // instead of panicking or guessing.
    assert_eq!(meta_from_payload("not json"), WindowMeta::default());
    assert_eq!(
        meta_from_payload(r#"{"openPaths":"nope","folder":7}"#),
        WindowMeta::default()
    );
    assert_eq!(meta_from_payload("{}"), WindowMeta::default());
}
