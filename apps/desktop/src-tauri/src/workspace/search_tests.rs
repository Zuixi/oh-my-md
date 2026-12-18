use super::*;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Condvar, Mutex};

fn tmp(name: &str) -> PathBuf {
    std::env::temp_dir().join(format!("omd-ws-search-{}-{}", std::process::id(), name))
}

fn reset_dir(path: &Path) {
    fs::remove_dir_all(path).ok();
    fs::create_dir_all(path).unwrap();
    crate::auth_scope::authorize_workspace_root("test", path).unwrap();
}

fn path_string(path: &Path) -> String {
    path.to_string_lossy().into_owned()
}

fn sparse_file(path: &Path, len: u64) {
    let file = fs::File::create(path).unwrap();
    file.set_len(len).unwrap();
}

#[test]
fn searches_markdown_lines() {
    let root = tmp("search");
    reset_dir(&root);
    fs::write(root.join("a.md"), "alpha\nfind me\n").unwrap();
    let response =
        search_markdown_sync(&root.to_string_lossy(), "find", false, Some("test")).unwrap();
    assert_eq!(response.hits.len(), 1);
    assert_eq!(response.hits[0].line, 2);
    assert_eq!(response.hits[0].start, 0);
    assert_eq!(response.hits[0].end, 4);
    fs::remove_dir_all(root).ok();
}

#[test]
#[ignore = "advisory workspace search benchmark"]
fn workspace_search_parallelism_benchmark() {
    let root = tmp("search-parallelism-benchmark");
    reset_dir(&root);
    let content = std::iter::repeat_n("benchmark line", 199)
        .chain(std::iter::once("needle"))
        .collect::<Vec<_>>()
        .join("\n");
    for index in 0..1_000 {
        fs::write(root.join(format!("f{index:04}.md")), &content).unwrap();
    }

    let started = std::time::Instant::now();
    let response =
        search_markdown_sync(&path_string(&root), "needle", false, Some("test")).unwrap();
    let elapsed = started.elapsed();
    eprintln!(
        "workspace search 1000x200: {:.2}ms",
        elapsed.as_secs_f64() * 1000.0
    );
    assert_eq!(response.hits.len(), MAX_SEARCH_HITS);
    assert!(response.truncated);

    fs::remove_dir_all(root).ok();
}

#[test]
fn search_matches_case_insensitive_by_default() {
    let root = tmp("search-case");
    reset_dir(&root);
    fs::write(root.join("note.md"), "Hello world\n").unwrap();
    let response =
        search_markdown_sync(&root.to_string_lossy(), "hello", false, Some("test")).unwrap();
    assert_eq!(response.hits.len(), 1);
    assert_eq!(response.hits[0].line, 1);
    fs::remove_dir_all(root).ok();
}

#[test]
fn search_case_sensitive_respects_case() {
    let root = tmp("search-case-sens");
    reset_dir(&root);
    fs::write(root.join("note.md"), "Hello\nhello\n").unwrap();
    let response =
        search_markdown_sync(&root.to_string_lossy(), "hello", true, Some("test")).unwrap();
    assert_eq!(response.hits.len(), 1);
    assert_eq!(response.hits[0].line, 2);
    fs::remove_dir_all(root).ok();
}

#[test]
fn search_skips_hidden_files() {
    let root = tmp("search-hidden");
    reset_dir(&root);
    fs::write(root.join("visible.md"), "needle").unwrap();
    fs::write(root.join(".secret.md"), "needle").unwrap();
    let response =
        search_markdown_sync(&root.to_string_lossy(), "needle", false, Some("test")).unwrap();
    assert_eq!(response.hits.len(), 1);
    assert!(response.hits[0].path.ends_with("visible.md"));
    fs::remove_dir_all(root).ok();
}

#[test]
fn search_caps_results_and_marks_truncated() {
    let root = tmp("search-cap");
    reset_dir(&root);
    for i in 0..600 {
        fs::write(root.join(format!("f{i}.md")), "needle").unwrap();
    }
    let response =
        search_markdown_sync(&root.to_string_lossy(), "needle", false, Some("test")).unwrap();
    assert!(response.truncated);
    assert_eq!(response.hits.len(), MAX_SEARCH_HITS);
    fs::remove_dir_all(root).ok();
}

#[test]
fn search_exact_500_is_not_truncated_and_501_is_truncated() {
    let root = tmp("search-boundary-500-501");
    reset_dir(&root);
    for i in 0..MAX_SEARCH_HITS {
        fs::write(root.join(format!("f{i:04}.md")), "needle").unwrap();
    }

    let exact = search_markdown_sync(&path_string(&root), "needle", false, Some("test")).unwrap();
    assert_eq!(exact.hits.len(), MAX_SEARCH_HITS);
    assert!(!exact.truncated, "500 hits must not report truncated");

    fs::write(root.join("f9999.md"), "needle").unwrap();
    let over = search_markdown_sync(&path_string(&root), "needle", false, Some("test")).unwrap();
    assert_eq!(over.hits.len(), MAX_SEARCH_HITS);
    assert!(over.truncated, "501 hits must report truncated");
    assert!(over.hits.iter().all(|h| !h.path.ends_with("f9999.md")));

    fs::remove_dir_all(root).ok();
}

#[test]
fn cutoff_pruning_uses_str_ordering_for_hyphen_vs_separator() {
    let root = tmp("search-str-order");
    reset_dir(&root);
    fs::create_dir_all(root.join("00")).unwrap();
    fs::create_dir_all(root.join("a-1")).unwrap();
    fs::create_dir_all(root.join("a")).unwrap();
    fs::create_dir_all(root.join("b")).unwrap();

    // 499 hits in `00/`, plus 1 in `a-1/x.md` and 1 in `a/x.md` and 1 in `b/x.md`.
    // In `&str` order, `'-'` (45) < `'/'` (47) and `'\\'` (92), so `a-1/x.md` < `a/x.md` < `b/x.md`.
    // `Path::cmp` would wrongly order component `"a"` before `"a-1"`.
    for i in 0..(MAX_SEARCH_HITS - 1) {
        fs::write(root.join("00").join(format!("f{i:04}.md")), "needle").unwrap();
    }
    fs::write(root.join("a-1").join("x.md"), "needle").unwrap();
    fs::write(root.join("a").join("x.md"), "needle").unwrap();
    fs::write(root.join("b").join("x.md"), "needle").unwrap();

    for _ in 0..5 {
        let response =
            search_markdown_sync(&path_string(&root), "needle", false, Some("test")).unwrap();
        assert_eq!(response.hits.len(), MAX_SEARCH_HITS);
        assert!(response.truncated);
        let last = &response.hits[MAX_SEARCH_HITS - 1].path.replace('\\', "/");
        assert!(
            last.ends_with("a-1/x.md"),
            "expected a-1/x.md as 500th hit under &str ordering, got {last}"
        );
    }

    fs::remove_dir_all(root).ok();
}

#[test]
fn capped_search_retains_the_same_first_paths_regardless_of_worker_completion_order() {
    let root = tmp("search-deterministic-cap");
    reset_dir(&root);
    let slow_prefix = std::iter::repeat_n("no match here", 2_000)
        .chain(std::iter::once("needle"))
        .collect::<Vec<_>>()
        .join("\n");
    for index in 0..600 {
        let content = if index < 100 { &slow_prefix } else { "needle" };
        fs::write(root.join(format!("f{index:04}.md")), content).unwrap();
    }

    for _ in 0..5 {
        let response =
            search_markdown_sync(&path_string(&root), "needle", false, Some("test")).unwrap();
        assert_eq!(response.hits.len(), MAX_SEARCH_HITS);
        assert!(response.truncated);
        assert!(response.hits[0].path.ends_with("f0000.md"));
        assert_eq!(response.hits[0].line, 2_001);
        assert!(response.hits[499].path.ends_with("f0499.md"));
        assert_eq!(response.hits[499].line, 1);
        assert!(response.hits.iter().all(|hit| {
            let name = Path::new(&hit.path).file_name().unwrap().to_string_lossy();
            name.as_ref() <= "f0499.md"
        }));
    }

    fs::remove_dir_all(root).ok();
}

#[test]
fn parallel_search_never_exceeds_the_cap_with_many_hits_per_file() {
    let root = tmp("search-parallel-cap");
    reset_dir(&root);
    let content = std::iter::repeat_n("needle", 40)
        .collect::<Vec<_>>()
        .join("\n");
    for index in 0..64 {
        fs::write(root.join(format!("f{index:02}.md")), &content).unwrap();
    }

    let response =
        search_markdown_sync(&path_string(&root), "needle", false, Some("test")).unwrap();
    assert_eq!(response.hits.len(), MAX_SEARCH_HITS);
    assert!(response.truncated);
    assert!(response.hits.windows(2).all(|pair| {
        pair[0].path < pair[1].path
            || (pair[0].path == pair[1].path && pair[0].line <= pair[1].line)
    }));
    fs::remove_dir_all(root).ok();
}

#[test]
fn newer_search_cancels_in_flight_walker_for_same_window() {
    let root = tmp("search-cancel");
    reset_dir(&root);
    for i in 0..16 {
        fs::write(root.join(format!("f{i:02}.md")), "needle").unwrap();
    }
    crate::auth_scope::authorize_workspace_root("cancel-win", &root).unwrap();

    #[derive(Default)]
    struct Gate {
        entered: bool,
        resumed: bool,
    }
    let gate = Arc::new((Mutex::new(Gate::default()), Condvar::new()));
    let visited_by_stale = Arc::new(AtomicUsize::new(0));

    let root_bg = path_string(&root);
    let gate_bg = Arc::clone(&gate);
    let visited_bg = Arc::clone(&visited_by_stale);
    let handle = std::thread::spawn(move || {
        let hook = |_: &Path| {
            visited_bg.fetch_add(1, Ordering::Relaxed);
            let (lock, cvar) = &*gate_bg;
            let mut state = lock.lock().unwrap();
            if !state.entered {
                state.entered = true;
                cvar.notify_all();
            }
            while !state.resumed {
                state = cvar.wait(state).unwrap();
            }
        };
        search_markdown_with_hook(&root_bg, "needle", false, Some("cancel-win"), Some(&hook))
    });

    {
        let (lock, cvar) = &*gate;
        let mut state = lock.lock().unwrap();
        while !state.entered {
            state = cvar.wait(state).unwrap();
        }
    }

    let newer =
        search_markdown_sync(&path_string(&root), "needle", false, Some("cancel-win")).unwrap();
    assert_eq!(newer.hits.len(), 16);

    {
        let (lock, cvar) = &*gate;
        let mut state = lock.lock().unwrap();
        state.resumed = true;
        cvar.notify_all();
    }

    let stale = handle.join().unwrap().unwrap();
    assert!(stale.hits.is_empty(), "cancelled search returns empty hits");
    assert!(!stale.truncated);
    assert!(
        visited_by_stale.load(Ordering::Relaxed) < 16,
        "cancelled walker should quit before visiting all files"
    );

    fs::remove_dir_all(root).ok();
}

#[test]
fn search_and_quick_open_prune_node_modules_and_skip_oversized_markdown_in_non_git_dir() {
    let root = tmp("search-prune-oversized");
    reset_dir(&root);
    fs::write(root.join("keep.md"), "needle\n").unwrap();
    fs::write(root.join(".gitignore"), "ignored_dir/\n").unwrap();
    fs::create_dir_all(root.join("ignored_dir")).unwrap();
    fs::write(root.join("ignored_dir/skip.md"), "needle\n").unwrap();
    fs::create_dir_all(root.join("node_modules/pkg")).unwrap();
    fs::write(root.join("node_modules/pkg/readme.md"), "needle\n").unwrap();
    // Oversized non-markdown should not matter; oversized markdown must be skipped.
    sparse_file(&root.join("huge.md"), MAX_FILE_BYTES + 1);
    sparse_file(&root.join("huge.bin"), MAX_FILE_BYTES + 1024);

    let search = search_markdown_sync(&path_string(&root), "needle", false, Some("test")).unwrap();
    assert_eq!(search.hits.len(), 1);
    assert!(search.hits[0].path.ends_with("keep.md"));

    let listed = list_markdown_files_sync(&path_string(&root), Some("test")).unwrap();
    assert_eq!(listed.paths.len(), 1);
    assert!(listed.paths[0].ends_with("keep.md"));
    assert!(!listed.truncated);

    fs::remove_dir_all(root).ok();
}

#[test]
fn search_truncates_long_lines_and_reports_offsets() {
    let root = tmp("search-truncate");
    reset_dir(&root);
    let long = format!("prefix {} needle", "a".repeat(500));
    fs::write(root.join("long.md"), &long).unwrap();
    let response =
        search_markdown_sync(&root.to_string_lossy(), "needle", false, Some("test")).unwrap();
    let hit = &response.hits[0];
    assert!(hit.text.len() <= MAX_LINE_BYTES + 6);
    let units: Vec<u16> = hit.text.encode_utf16().skip(hit.start).take(6).collect();
    assert_eq!(units, "needle".encode_utf16().collect::<Vec<_>>());
    fs::remove_dir_all(root).ok();
}

#[test]
fn search_reports_utf16_offsets_across_emoji() {
    let root = tmp("search-emoji");
    reset_dir(&root);
    fs::write(root.join("emoji.md"), "🦀 needle\n").unwrap();
    let response =
        search_markdown_sync(&root.to_string_lossy(), "needle", false, Some("test")).unwrap();
    let hit = &response.hits[0];
    assert_eq!(hit.start, 3);
    assert_eq!(hit.end, 9);
    fs::remove_dir_all(root).ok();
}

#[test]
fn search_response_json_uses_plain_field_names() {
    let response = SearchResponse {
        hits: vec![SearchHit {
            path: "/a.md".into(),
            line: 1,
            text: "x needle y".into(),
            start: 2,
            end: 8,
        }],
        truncated: false,
    };
    let json = serde_json::to_string(&response).unwrap();
    for key in [
        "\"path\"",
        "\"line\"",
        "\"text\"",
        "\"start\"",
        "\"end\"",
        "\"hits\"",
        "\"truncated\"",
    ] {
        assert!(json.contains(key), "missing {key} in {json}");
    }
}

#[test]
fn quick_open_response_serializes_plain_field_names() {
    let response = QuickOpenResponse {
        paths: vec!["/notes/a.md".into()],
        truncated: true,
    };
    let json = serde_json::to_string(&response).unwrap();
    assert_eq!(json, r#"{"paths":["/notes/a.md"],"truncated":true}"#);
}

#[test]
fn quick_open_lists_markdown_only_sorted_without_hidden() {
    let root = tmp("quick-open");
    reset_dir(&root);
    fs::create_dir_all(root.join("sub")).unwrap();
    fs::write(root.join("b.md"), "b").unwrap();
    fs::write(root.join("sub/a.md"), "a").unwrap();
    fs::write(root.join("note.txt"), "x").unwrap();
    fs::write(root.join(".hidden.md"), "h").unwrap();

    let response = list_markdown_files_sync(&path_string(&root), Some("test")).unwrap();

    assert_eq!(response.paths.len(), 2);
    // Normalize path separators for cross-platform comparison.
    let p0 = response.paths[0].replace('\\', "/");
    let p1 = response.paths[1].replace('\\', "/");
    assert!(p0.ends_with("b.md"), "expected b.md, got: {p0}");
    assert!(p1.ends_with("sub/a.md"), "expected sub/a.md, got: {p1}");
    assert!(!response.truncated);

    // A missing root walks to nothing (matching search), traversal is rejected.
    let missing = list_markdown_files_sync(&path_string(&root.join("nope")), Some("test")).unwrap();
    assert!(missing.paths.is_empty());
    assert!(list_markdown_files_sync(
        &root.join("..").join("elsewhere").to_string_lossy(),
        Some("test")
    )
    .is_err());
    fs::remove_dir_all(root).ok();
}

#[test]
fn collect_file_hits_stops_at_the_local_limit() {
    let matcher = build_matcher("needle", false).unwrap();
    let hits = collect_file_hits(
        Path::new("/notes/a.md"),
        "needle\nneedle\nneedle\n",
        &matcher,
        2,
    );
    assert_eq!(hits.len(), 2);
    assert_eq!(hits[0].line, 1);
    assert_eq!(hits[1].line, 2);
}

#[test]
fn collect_file_hits_preserves_utf16_offsets_and_truncated_text() {
    let matcher = build_matcher("needle", false).unwrap();
    let content = format!("🦀 {} needle", "a".repeat(500));
    let hits = collect_file_hits(Path::new("/notes/a.md"), &content, &matcher, 10);
    let hit = &hits[0];
    let selected: Vec<u16> = hit
        .text
        .encode_utf16()
        .skip(hit.start)
        .take(hit.end - hit.start)
        .collect();
    assert_eq!(selected, "needle".encode_utf16().collect::<Vec<_>>());
}

#[test]
fn drop_window_searches_cancels_active_generation_and_preserves_other_windows() {
    let root = tmp("search-drop-window");
    reset_dir(&root);
    for i in 0..16 {
        fs::write(root.join(format!("f{i:02}.md")), "needle").unwrap();
    }
    crate::auth_scope::authorize_workspace_root("drop-win-a", &root).unwrap();
    crate::auth_scope::authorize_workspace_root("drop-win-b", &root).unwrap();

    // Hold an active slot for window B so we can assert it stays untouched.
    let canonical_root = fs::canonicalize(&root).unwrap();
    let other_guard = begin_search_generation(Some("drop-win-b"), &canonical_root);
    assert!(other_guard.is_active());

    #[derive(Default)]
    struct Gate {
        entered: bool,
        resumed: bool,
    }
    let gate = Arc::new((Mutex::new(Gate::default()), Condvar::new()));
    let visited = Arc::new(AtomicUsize::new(0));

    let root_bg = path_string(&root);
    let gate_bg = Arc::clone(&gate);
    let visited_bg = Arc::clone(&visited);
    let handle = std::thread::spawn(move || {
        let hook = |_: &Path| {
            visited_bg.fetch_add(1, Ordering::Relaxed);
            let (lock, cvar) = &*gate_bg;
            let mut state = lock.lock().unwrap();
            if !state.entered {
                state.entered = true;
                cvar.notify_all();
            }
            while !state.resumed {
                state = cvar.wait(state).unwrap();
            }
        };
        search_markdown_with_hook(&root_bg, "needle", false, Some("drop-win-a"), Some(&hook))
    });

    {
        let (lock, cvar) = &*gate;
        let mut state = lock.lock().unwrap();
        while !state.entered {
            state = cvar.wait(state).unwrap();
        }
    }

    drop_window_searches("drop-win-a");

    // Window A's slots are removed immediately; window B's active slot is unaffected.
    {
        let map = SEARCH_GENERATIONS.get().unwrap().lock().unwrap();
        assert!(!map.keys().any(|(label, _)| label == "drop-win-a"));
        assert!(map.keys().any(|(label, _)| label == "drop-win-b"));
    }
    assert!(
        other_guard.is_active(),
        "dropping window A must not cancel window B's active search"
    );

    {
        let (lock, cvar) = &*gate;
        let mut state = lock.lock().unwrap();
        state.resumed = true;
        cvar.notify_all();
    }

    let cancelled = handle.join().unwrap().unwrap();
    assert!(cancelled.hits.is_empty());
    assert!(!cancelled.truncated);
    assert!(
        visited.load(Ordering::Relaxed) < 16,
        "dropped window's walker should quit early"
    );

    drop(other_guard);
    {
        let map = SEARCH_GENERATIONS.get().unwrap().lock().unwrap();
        assert!(
            !map.keys().any(|(label, _)| label == "drop-win-b"),
            "completed search guard must remove its uncontested slot"
        );
    }

    fs::remove_dir_all(root).ok();
}

#[test]
fn completed_searches_do_not_leak_generation_slots_across_folder_switches() {
    let dir_a = tmp("search-slot-a");
    let dir_b = tmp("search-slot-b");
    reset_dir(&dir_a);
    reset_dir(&dir_b);
    fs::write(dir_a.join("a.md"), "needle").unwrap();
    fs::write(dir_b.join("b.md"), "needle").unwrap();
    crate::auth_scope::authorize_workspace_root("slot-leak-win", &dir_a).unwrap();
    crate::auth_scope::authorize_workspace_root("slot-leak-win", &dir_b).unwrap();

    assert_eq!(
        search_markdown_sync(&path_string(&dir_a), "needle", false, Some("slot-leak-win"))
            .unwrap()
            .hits
            .len(),
        1
    );
    assert_eq!(
        search_markdown_sync(&path_string(&dir_b), "needle", false, Some("slot-leak-win"))
            .unwrap()
            .hits
            .len(),
        1
    );

    let map = SEARCH_GENERATIONS.get().unwrap().lock().unwrap();
    assert!(
        !map.keys().any(|(label, _)| label == "slot-leak-win"),
        "completed searches must not retain idle generation slots"
    );

    fs::remove_dir_all(dir_a).ok();
    fs::remove_dir_all(dir_b).ok();
}

#[test]
fn search_and_quick_open_skip_extensionless_files_named_like_markdown_extensions() {
    let root = tmp("search-extensionless-md");
    reset_dir(&root);
    fs::write(root.join("md"), "needle").unwrap();
    fs::write(root.join("mdx"), "needle").unwrap();
    fs::write(root.join("markdown"), "needle").unwrap();
    fs::write(root.join("real.md"), "needle").unwrap();

    let search = search_markdown_sync(&path_string(&root), "needle", false, Some("test")).unwrap();
    assert_eq!(search.hits.len(), 1);
    assert!(search.hits[0].path.ends_with("real.md"));

    let listed = list_markdown_files_sync(&path_string(&root), Some("test")).unwrap();
    assert_eq!(listed.paths.len(), 1);
    assert!(listed.paths[0].ends_with("real.md"));

    fs::remove_dir_all(root).ok();
}

#[test]
fn workspace_relative_sort_key_orders_nested_paths_monotonically_across_verbatim_roots() {
    let win_verbatim_root = Path::new(r"\\?\C:\Users\Dev\workspace");
    let short_late = win_verbatim_root.join("z_last").join("short.md");
    let long_early = win_verbatim_root
        .join("00_first")
        .join("a".repeat(220))
        .join("deep.md");
    let key_early = workspace_relative_sort_key(win_verbatim_root, &long_early);
    let key_late = workspace_relative_sort_key(win_verbatim_root, &short_late);
    assert!(
        key_early < key_late,
        "workspace-relative sort key must order 00_first/... before z_last/... even past 260 chars: {key_early} vs {key_late}"
    );
}
