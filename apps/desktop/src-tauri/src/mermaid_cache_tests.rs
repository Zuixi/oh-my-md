use super::*;
use std::fs::File;
use std::thread;
use std::time::Duration;

fn sample_key(ch: char) -> String {
    std::iter::repeat_n(ch, MERMAID_DISK_CACHE_KEY_HEX_LEN).collect()
}

fn sample_entry(label: &str) -> MermaidCacheEntry {
    MermaidCacheEntry {
        id: "omd-mmd-1".into(),
        svg: format!(
            "<svg id=\"omd-mmd-1\" width=\"640\" height=\"320\" viewBox=\"0 0 640 320\"><g><text>{label}</text></g></svg>"
        ),
        dimensions: Some(MermaidCachedDimensions {
            width: 640.0,
            height: 320.0,
        }),
    }
}

#[test]
fn validates_strict_64_char_lowercase_hex_keys() {
    assert!(is_valid_key(&sample_key('a')));
    assert!(is_valid_key(
        "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
    ));
    assert!(!is_valid_key(""));
    assert!(!is_valid_key("abc"));
    assert!(!is_valid_key(&sample_key('A')));
    assert!(!is_valid_key(&format!("../{}", &sample_key('a')[3..])));
    assert!(!is_valid_key(&format!("{}/a", &sample_key('a')[..62])));
    assert!(!is_valid_key(&format!("{}0", sample_key('a'))));
}

#[test]
fn serializes_entry_and_dimensions_with_camel_case_json_fields() {
    let json = serde_json::to_string(&sample_entry("ok")).expect("entry serializes");
    assert!(json.contains("\"id\":\"omd-mmd-1\""), "{json}");
    assert!(json.contains("\"svg\":\"<svg"), "{json}");
    assert!(
        json.contains("\"dimensions\":{\"width\":640.0,\"height\":320.0}"),
        "{json}"
    );

    let envelope = DiskEnvelope {
        schema_version: ENVELOPE_SCHEMA_VERSION,
        id: "omd-mmd-2".into(),
        svg: "<svg></svg>".into(),
        dimensions: None,
    };
    let env_json = serde_json::to_string(&envelope).expect("envelope serializes");
    assert!(env_json.contains("\"schemaVersion\":1"), "{env_json}");
    assert!(!env_json.contains("schema_version"), "{env_json}");

    let stored_dim = StoredDimension {
        width: 320.0,
        height: 160.0,
        updated_at_ms: 42,
    };
    let dim_json = serde_json::to_string(&stored_dim).expect("stored dim serializes");
    assert!(dim_json.contains("\"updatedAtMs\":42"), "{dim_json}");
    assert!(!dim_json.contains("updated_at_ms"), "{dim_json}");
}

#[test]
fn put_get_dimensions_and_clear_round_trip() {
    let dir = tempfile::tempdir().expect("tempdir");
    let key = sample_key('1');
    let entry = sample_entry("flowchart");

    assert_eq!(read_entry_from(dir.path(), &key).unwrap(), None);
    write_entry_to(dir.path(), &key, entry.clone()).unwrap();

    let loaded = read_entry_from(dir.path(), &key).unwrap();
    assert_eq!(loaded, Some(entry));

    let dims = read_dimensions_from(dir.path()).unwrap();
    assert_eq!(
        dims.get(&key),
        Some(&MermaidCachedDimensions {
            width: 640.0,
            height: 320.0,
        })
    );

    // Overwriting with `dimensions: None` removes the stale dimension record.
    write_entry_to(
        dir.path(),
        &key,
        MermaidCacheEntry {
            id: "omd-mmd-1".into(),
            svg: "<svg id=\"omd-mmd-1\"></svg>".into(),
            dimensions: None,
        },
    )
    .unwrap();
    assert!(!read_dimensions_from(dir.path()).unwrap().contains_key(&key));

    clear_cache_dir(dir.path()).unwrap();
    assert_eq!(read_entry_from(dir.path(), &key).unwrap(), None);
    assert!(read_dimensions_from(dir.path()).unwrap().is_empty());
}

#[test]
fn rejects_structural_svg_bypass_vectors_and_accepts_legitimate_mermaid_markup() {
    let dir = tempfile::tempdir().expect("tempdir");
    let key = sample_key('2');

    // Legitimate SVGs: diagram labels mentioning `onload =` / `javascript:`,
    // `#fragment` marker/style refs, and HTML-entity child combinators `&gt;`.
    for good_svg in [
        "<svg id=\"m1\"><g><text>onload = 1; javascript: foo</text></g></svg>",
        "<svg id=\"m2\"><style>#m2 .edge &gt; path { fill: #fff; marker-end: url(#arr); }</style><path marker-end=\"url(#arr)\"/></svg>",
        "<svg id=\"m3\"><!-- comment --><foreignObject><div><span>hello<br>world</span></div></foreignObject></svg>",
    ] {
        assert!(is_safe_svg(good_svg), "expected safe SVG: {good_svg}");
    }

    for bad_svg in [
        "<svg><script>alert(1)</script></svg>",
        "<svg onload=\"alert(1)\"></svg>",
        "<svg/onload=alert(1)></svg>",
        "<svg width=\"1\"onload=\"alert(1)\"></svg>",
        "<svg><image/onerror=alert(1)></image></svg>",
        "<svg><a href=\"javascript:alert(1)\">x</a></svg>",
        "<svg><a href=\"java&#115;cript:alert(1)\">x</a></svg>",
        "<svg><a href=\"java&#00000000115;cript:alert(1)\">x</a></svg>",
        "<svg><a href=\"javascript&colon;alert(1)\">x</a></svg>",
        "<svg><a href=\"https://evil.example\">x</a></svg>",
        "<svg><animate attributeName=\"href\" values=\"javascript&colon;alert(1)\"/></svg>",
        "<svg><set attributeName=\"href\" to=\"javascript:alert(1)\"/></svg>",
        "<svg><use href=\"data:image/svg+xml,%3Csvg%20onload%3Dalert(1)%3E\"/></svg>",
        "<svg><image href=\"https://evil.example/pixel.png\"/></svg>",
        "<svg><foreignObject><iframe src=\"https://evil.example/\"></iframe></foreignObject></svg>",
        "<svg><foreignObject><img srcset=\"https://evil.example/x 1x\"></foreignObject></svg>",
        "<svg><foreignObject><img srcset=\"#a 1x, https://evil.example/x 2x\"></foreignObject></svg>",
        "<svg xml:base=\"https://evil.example/\"><g/></svg>",
        "<svg><rect width=\"10\" height=\"10\" cursor=\"url(https://evil.example/x.cur)\"/></svg>",
        "<svg><style>body{background:url(https://evil.example/x)}</style></svg>",
        "<svg><style>body{background:url(https://evil.example/x}</style></svg>",
        "<svg><style>body{background:u/**/rl(https://evil.example/x)}</style></svg>",
        "<svg><style>body{background:\\75 rl(https://evil.example/x)}</style></svg>",
        "<svg><style>a{background:\\75\r\nrl(https://evil.example/x)}</style></svg>",
        "<svg><style>body{background:&#117;rl(https://evil.example/x)}</style></svg>",
        "<svg><style>@import url(https://evil.example/a.css);</style></svg>",
        "<svg><style>body{background:image-set(\"https://evil.example/x\" 1x)}</style></svg>",
        "<svg><foreignObject><div style=\"background:-webkit-image-set('https://evil.example/x' 1x)\">x</div></foreignObject></svg>",
        "<svg><style>s</style/><script>alert(1)</script></style></svg>",
        "<svg><style>s</style x><image href=\"x\" onerror=\"alert(1)\"></style></svg>",
        "<svg><style><script>alert(1)</script></style></svg>",
        "<svg><style><image href=\"x\" onerror=\"alert(1)\"></style></svg>",
        "<svg><!--><image href=\"x\" onerror=\"alert(1)\">--></svg>",
        "<svg><!---><script>alert(1)</script>--></svg>",
        "<svg><!-- --!><image href=\"x\" onerror=\"alert(1)\"> --></svg>",
        "<svgx></svg>",
        "<!DOCTYPE svg><svg></svg>",
        "<svg></svg><svg></svg>",
        "<div>not svg</div>",
        "<svg>unclosed",
        "",
    ] {
        let res = write_entry_to(
            dir.path(),
            &key,
            MermaidCacheEntry {
                id: "omd-1".into(),
                svg: bad_svg.into(),
                dimensions: None,
            },
        );
        assert!(res.is_err(), "expected error for {bad_svg:?}");
    }

    let bad_dim = write_entry_to(
        dir.path(),
        &key,
        MermaidCacheEntry {
            id: "omd-1".into(),
            svg: "<svg></svg>".into(),
            dimensions: Some(MermaidCachedDimensions {
                width: -10.0,
                height: 200.0,
            }),
        },
    );
    assert!(bad_dim.is_err());

    let bad_key = write_entry_to(dir.path(), "../escape", sample_entry("nope"));
    assert!(bad_key.is_err());
}

#[test]
fn enforces_raw_svg_cap_and_serialized_envelope_cap_independently() {
    let dir = tempfile::tempdir().expect("tempdir");
    let key = sample_key('b');

    // Quote-heavy SVG just under 1 MiB expands past 1 MiB after JSON escaping,
    // yet stays well under the 1.5 MiB envelope ceiling and must succeed.
    let quote_body = "a=\"b\" ".repeat(80_000); // ~480 KB raw, ~640 KB JSON
    let quote_svg = format!("<svg><g {quote_body}/></svg>");
    assert!((quote_svg.len() as u64) < MERMAID_DISK_CACHE_MAX_SVG_BYTES);
    write_entry_to(
        dir.path(),
        &key,
        MermaidCacheEntry {
            id: "omd-quote".into(),
            svg: quote_svg,
            dimensions: None,
        },
    )
    .expect("quote-heavy SVG under 1 MiB should persist within 1.5 MiB envelope cap");

    // Raw SVG exceeding 1 MiB UTF-8 must be rejected.
    let over_raw = format!(
        "<svg><text>{}</text></svg>",
        "x".repeat(MERMAID_DISK_CACHE_MAX_SVG_BYTES as usize)
    );
    assert!(write_entry_to(
        dir.path(),
        &key,
        MermaidCacheEntry {
            id: "omd-over".into(),
            svg: over_raw,
            dimensions: None,
        },
    )
    .is_err());

    // Raw SVG <= 1 MiB whose JSON-escaped envelope exceeds 1.5 MiB (quotes double to \").
    let extreme_quotes = format!("<svg><text>{}</text></svg>", "\"".repeat(850_000));
    assert!((extreme_quotes.len() as u64) < MERMAID_DISK_CACHE_MAX_SVG_BYTES);
    assert!(write_entry_to(
        dir.path(),
        &key,
        MermaidCacheEntry {
            id: "omd-env-over".into(),
            svg: extreme_quotes,
            dimensions: None,
        },
    )
    .is_err());
}

#[test]
fn self_heals_corrupt_wrong_schema_oversize_and_tampered_entries_and_prunes_dimensions() {
    let dir = tempfile::tempdir().expect("tempdir");
    let key_corrupt = sample_key('3');
    let key_tampered = sample_key('4');
    let key_schema = sample_key('5');
    let key_oversize = sample_key('6');

    // Seed valid entries so dimensions.json tracks them first.
    for key in [&key_corrupt, &key_tampered, &key_schema, &key_oversize] {
        write_entry_to(dir.path(), key, sample_entry("seed")).unwrap();
    }

    fs::write(entry_path(dir.path(), &key_corrupt), b"{not valid json").unwrap();
    assert_eq!(read_entry_from(dir.path(), &key_corrupt).unwrap(), None);
    assert!(!entry_path(dir.path(), &key_corrupt).exists());

    let tampered_json = serde_json::json!({
        "schemaVersion": ENVELOPE_SCHEMA_VERSION,
        "id": "omd-1",
        "svg": "<svg/onload=alert(1)></svg>",
        "dimensions": null
    });
    fs::write(
        entry_path(dir.path(), &key_tampered),
        tampered_json.to_string(),
    )
    .unwrap();
    assert_eq!(read_entry_from(dir.path(), &key_tampered).unwrap(), None);
    assert!(!entry_path(dir.path(), &key_tampered).exists());

    let wrong_schema = serde_json::json!({
        "schemaVersion": ENVELOPE_SCHEMA_VERSION + 99,
        "id": "omd-1",
        "svg": "<svg></svg>",
        "dimensions": null
    });
    fs::write(
        entry_path(dir.path(), &key_schema),
        wrong_schema.to_string(),
    )
    .unwrap();
    assert_eq!(read_entry_from(dir.path(), &key_schema).unwrap(), None);
    assert!(!entry_path(dir.path(), &key_schema).exists());

    fs::write(
        entry_path(dir.path(), &key_oversize),
        vec![b' '; MERMAID_DISK_CACHE_MAX_ENVELOPE_BYTES as usize + 64],
    )
    .unwrap();
    assert_eq!(read_entry_from(dir.path(), &key_oversize).unwrap(), None);
    assert!(!entry_path(dir.path(), &key_oversize).exists());

    // Self-healed keys must have been pruned from dimensions.json.
    let dims = read_dimensions_from(dir.path()).unwrap();
    for key in [&key_corrupt, &key_tampered, &key_schema, &key_oversize] {
        assert!(
            !dims.contains_key(key),
            "pruned dimension expected for {key}"
        );
    }

    // Corrupt or oversize dimensions.json self-heals to an empty map.
    fs::write(dimensions_path(dir.path()), b"{broken").unwrap();
    assert!(read_dimensions_from(dir.path()).unwrap().is_empty());
    assert!(!dimensions_path(dir.path()).exists());

    // Legacy dimensions.json entries without `updatedAtMs` still deserialize cleanly.
    let legacy = serde_json::json!({
        sample_key('7'): { "width": 300.0, "height": 150.0 }
    });
    fs::write(dimensions_path(dir.path()), legacy.to_string()).unwrap();
    assert_eq!(
        read_dimensions_from(dir.path())
            .unwrap()
            .get(&sample_key('7')),
        Some(&MermaidCachedDimensions {
            width: 300.0,
            height: 150.0
        })
    );
}

#[cfg(unix)]
#[test]
fn rejects_symlink_cache_entries_and_dimensions_files() {
    use std::os::unix::fs::symlink;

    let dir = tempfile::tempdir().expect("tempdir");
    let entries_dir = dir.path().join(ENTRIES_DIR_NAME);
    fs::create_dir_all(&entries_dir).unwrap();

    let outside = dir.path().join("outside.json");
    fs::write(&outside, b"{}").unwrap();

    let key = sample_key('8');
    let link_path = entry_path(dir.path(), &key);
    symlink(&outside, &link_path).unwrap();
    assert_eq!(read_entry_from(dir.path(), &key).unwrap(), None);
    assert!(fs::symlink_metadata(&link_path).is_err());
    assert!(outside.exists(), "target file must never be deleted");

    let dim_link = dimensions_path(dir.path());
    symlink(&outside, &dim_link).unwrap();
    assert!(read_dimensions_from(dir.path()).unwrap().is_empty());
    assert!(fs::symlink_metadata(&dim_link).is_err());
}

#[test]
fn evicts_oldest_entries_deterministically_for_entry_and_byte_caps_and_prunes_dimensions() {
    let dir = tempfile::tempdir().expect("tempdir");
    let entries_dir = dir.path().join(ENTRIES_DIR_NAME);
    fs::create_dir_all(&entries_dir).unwrap();

    let base_time = SystemTime::now() - Duration::from_secs(3600);
    let oldest_key = format!("{:064x}", 1usize);
    let oldest_path = entry_path(dir.path(), &oldest_key);
    let oldest_file = File::create(&oldest_path).unwrap();
    oldest_file.set_modified(base_time).unwrap();
    drop(oldest_file);

    // Seed dimensions.json with oldest_key so we verify quota eviction prunes it.
    let mut seeded_dims = HashMap::new();
    seeded_dims.insert(
        oldest_key.clone(),
        StoredDimension {
            width: 200.0,
            height: 100.0,
            updated_at_ms: 1,
        },
    );
    persist_dimensions_index_locked(dir.path(), &seeded_dims).unwrap();

    for i in 2..=MERMAID_DISK_CACHE_MAX_ENTRIES {
        let k = format!("{i:064x}");
        let p = entry_path(dir.path(), &k);
        let f = File::create(&p).unwrap();
        f.set_modified(base_time + Duration::from_secs(i as u64))
            .unwrap();
    }

    let newest_key = format!("{:064x}", MERMAID_DISK_CACHE_MAX_ENTRIES + 1);
    write_entry_to(dir.path(), &newest_key, sample_entry("fresh")).unwrap();

    assert!(!oldest_path.exists(), "oldest entry must be evicted");
    assert!(entry_path(dir.path(), &newest_key).exists());
    assert!(
        !read_dimensions_from(dir.path())
            .unwrap()
            .contains_key(&oldest_key),
        "evicted key must be pruned from dimensions.json"
    );

    // Total-byte cap eviction: seed >32 MiB of large files and write one new entry.
    clear_cache_dir(dir.path()).unwrap();
    fs::create_dir_all(&entries_dir).unwrap();
    let chunk = vec![b'x'; 1_024 * 1_024]; // 1 MiB each
    let victim_key = format!("{:064x}", 10usize);
    for i in 10..44usize {
        let k = format!("{i:064x}");
        let p = entry_path(dir.path(), &k);
        fs::write(&p, &chunk).unwrap();
        File::options()
            .write(true)
            .open(&p)
            .unwrap()
            .set_modified(base_time + Duration::from_secs(i as u64))
            .unwrap();
    }
    let keep_key = format!("{:064x}", 999usize);
    write_entry_to(dir.path(), &keep_key, sample_entry("keep")).unwrap();
    assert!(!entry_path(dir.path(), &victim_key).exists());
    assert!(entry_path(dir.path(), &keep_key).exists());
}

#[test]
fn evicts_oldest_dimension_deterministically_and_handles_concurrent_reads_and_writes() {
    let dir = tempfile::tempdir().expect("tempdir");

    // Pre-populate dimensions.json at exact cap with deterministic timestamps.
    let mut index = HashMap::new();
    let oldest_dim_key = format!("{:064x}", 1usize);
    for i in 1..=MERMAID_DISK_CACHE_MAX_DIMENSIONS {
        index.insert(
            format!("{i:064x}"),
            StoredDimension {
                width: 300.0,
                height: 150.0,
                updated_at_ms: i as u64,
            },
        );
    }
    persist_dimensions_index_locked(dir.path(), &index).unwrap();

    let extra_key = format!("{:064x}", MERMAID_DISK_CACHE_MAX_DIMENSIONS + 1);
    write_entry_to(dir.path(), &extra_key, sample_entry("cap")).unwrap();
    let dims = read_dimensions_from(dir.path()).unwrap();
    assert_eq!(dims.len(), MERMAID_DISK_CACHE_MAX_DIMENSIONS);
    assert!(!dims.contains_key(&oldest_dim_key));
    assert!(dims.contains_key(&extra_key));

    // Concurrent writers and readers must not fail or observe torn JSON.
    let root = dir.path().to_path_buf();
    let handles: Vec<_> = (0..4)
        .map(|tid| {
            let root = root.clone();
            thread::spawn(move || {
                for j in 0..8 {
                    let key = format!("{:064x}", 5000 + tid * 10 + j);
                    let entry = sample_entry(&format!("t{tid}-{j}"));
                    write_entry_to(&root, &key, entry.clone()).unwrap();
                    assert_eq!(read_entry_from(&root, &key).unwrap(), Some(entry));
                }
            })
        })
        .collect();
    for handle in handles {
        handle.join().unwrap();
    }
}

#[test]
fn sweeps_stale_staging_files_from_cache_root_and_entries_dir() {
    let dir = tempfile::tempdir().expect("tempdir");
    let entries_dir = dir.path().join(ENTRIES_DIR_NAME);
    fs::create_dir_all(&entries_dir).unwrap();

    let root_tmp = dir.path().join(".tmpabc123");
    let entry_tmp = entries_dir.join(".tmpdef456");
    let live_entry = entry_path(dir.path(), &sample_key('c'));
    fs::write(&root_tmp, b"partial").unwrap();
    fs::write(&entry_tmp, b"partial").unwrap();
    fs::write(&live_entry, b"{}").unwrap();

    let removed = sweep_stale_staging_in(dir.path(), Duration::ZERO);
    assert_eq!(removed, 2);
    assert!(!root_tmp.exists());
    assert!(!entry_tmp.exists());
    assert!(live_entry.exists());
}

#[test]
fn steady_state_overflow_evicts_deterministically_and_prunes_dimensions_via_memory_index() {
    let dir = tempfile::tempdir().expect("tempdir");
    const TEST_MAX_ENTRIES: usize = 12;
    let entry_quota = CacheQuota {
        max_entries: TEST_MAX_ENTRIES,
        max_total_bytes: MERMAID_DISK_CACHE_MAX_TOTAL_BYTES,
    };

    // Fill to exact entry cap using write_entry_to_with_quota directly.
    for i in 1..=TEST_MAX_ENTRIES {
        let key = format!("{i:064x}");
        write_entry_to_with_quota(
            dir.path(),
            &key,
            sample_entry(&format!("e{i}")),
            entry_quota,
        )
        .unwrap();
    }

    // Overwriting an existing key must keep entry count at cap and total_bytes exact.
    let updated_key = format!("{:064x}", 2usize);
    write_entry_to_with_quota(
        dir.path(),
        &updated_key,
        sample_entry(&"updated-".repeat(20)),
        entry_quota,
    )
    .unwrap();
    {
        let map = cache_write_lock().lock().unwrap();
        let state = map.get(&canonical_root(dir.path())).expect("hydrated root");
        assert_eq!(state.entries.len(), TEST_MAX_ENTRIES);
        let disk_sum: u64 = state
            .entries
            .keys()
            .map(|k| fs::metadata(entry_path(dir.path(), k)).unwrap().len())
            .sum();
        assert_eq!(state.total_bytes, disk_sum);
        assert_eq!(
            state.entries.get(&updated_key).unwrap().size_bytes,
            fs::metadata(entry_path(dir.path(), &updated_key))
                .unwrap()
                .len()
        );
    }

    // Writing one new entry overflows TEST_MAX_ENTRIES and evicts key 1 (oldest, since key 2 was overwritten).
    let oldest_key = format!("{:064x}", 1usize);
    let overflow_key = format!("{:064x}", TEST_MAX_ENTRIES + 1);
    write_entry_to_with_quota(
        dir.path(),
        &overflow_key,
        sample_entry("overflow"),
        entry_quota,
    )
    .unwrap();

    assert!(!entry_path(dir.path(), &oldest_key).exists());
    assert!(entry_path(dir.path(), &updated_key).exists());
    assert!(entry_path(dir.path(), &overflow_key).exists());
    assert!(!read_dimensions_from(dir.path())
        .unwrap()
        .contains_key(&oldest_key));

    // Steady-state byte-cap overflow via write_entry_to_with_quota (~8 KiB valid SVGs, 24 KiB cap).
    clear_cache_dir(dir.path()).unwrap();
    let payload = "x".repeat(8 * 1024);
    let large_svg = format!("<svg><text>{payload}</text></svg>");
    let byte_quota = CacheQuota {
        max_entries: MERMAID_DISK_CACHE_MAX_ENTRIES,
        max_total_bytes: 24 * 1024,
    };
    for i in 1..=6usize {
        let key = format!("{i:064x}");
        write_entry_to_with_quota(
            dir.path(),
            &key,
            MermaidCacheEntry {
                id: "omd-large".into(),
                svg: large_svg.clone(),
                dimensions: Some(MermaidCachedDimensions {
                    width: 800.0,
                    height: 400.0,
                }),
            },
            byte_quota,
        )
        .unwrap();
    }
    {
        let map = cache_write_lock().lock().unwrap();
        let state = map.get(&canonical_root(dir.path())).expect("hydrated root");
        assert!(state.total_bytes <= byte_quota.max_total_bytes);
    }
    let first_large = format!("{:064x}", 1usize);
    let last_large = format!("{:064x}", 6usize);
    assert!(!entry_path(dir.path(), &first_large).exists());
    assert!(entry_path(dir.path(), &last_large).exists());
    assert!(!read_dimensions_from(dir.path())
        .unwrap()
        .contains_key(&first_large));
}

#[test]
fn clear_cache_dir_invalidates_in_memory_state_for_fresh_writes() {
    let dir = tempfile::tempdir().expect("tempdir");
    let k1 = sample_key('1');
    let k2 = sample_key('2');

    write_entry_to(dir.path(), &k1, sample_entry("first")).unwrap();
    {
        let map = cache_write_lock().lock().unwrap();
        let state = map.get(&canonical_root(dir.path())).expect("hydrated root");
        assert_eq!(state.entries.len(), 1);
        assert!(state.dimensions.contains_key(&k1));
    }

    clear_cache_dir(dir.path()).unwrap();
    {
        let map = cache_write_lock().lock().unwrap();
        assert!(!map.contains_key(&canonical_root(dir.path())));
    }
    assert!(read_dimensions_from(dir.path()).unwrap().is_empty());

    write_entry_to(dir.path(), &k2, sample_entry("fresh")).unwrap();
    {
        let map = cache_write_lock().lock().unwrap();
        let state = map
            .get(&canonical_root(dir.path()))
            .expect("re-hydrated root");
        assert_eq!(state.entries.len(), 1);
        assert!(!state.entries.contains_key(&k1));
        assert!(state.entries.contains_key(&k2));
        assert!(!state.dimensions.contains_key(&k1));
        assert!(state.dimensions.contains_key(&k2));
    }
    let dims = read_dimensions_from(dir.path()).unwrap();
    assert_eq!(dims.len(), 1);
    assert!(dims.contains_key(&k2));
}

#[test]
fn external_deletion_and_corrupt_self_heal_reconcile_tracked_state() {
    let dir = tempfile::tempdir().expect("tempdir");
    let k_corrupt = format!("{:064x}", 1usize);
    let k_deleted = format!("{:064x}", 2usize);
    let k_live = format!("{:064x}", 3usize);

    write_entry_to(dir.path(), &k_corrupt, sample_entry("corrupt")).unwrap();
    write_entry_to(dir.path(), &k_deleted, sample_entry("deleted")).unwrap();
    write_entry_to(dir.path(), &k_live, sample_entry("live")).unwrap();

    // Corrupt k_corrupt on disk and trigger self-heal on read.
    fs::write(entry_path(dir.path(), &k_corrupt), b"{not-json").unwrap();
    assert_eq!(read_entry_from(dir.path(), &k_corrupt).unwrap(), None);
    {
        let map = cache_write_lock().lock().unwrap();
        let state = map.get(&canonical_root(dir.path())).expect("hydrated root");
        assert!(!state.entries.contains_key(&k_corrupt));
        assert!(!state.dimensions.contains_key(&k_corrupt));
        assert_eq!(state.entries.len(), 2);
    }

    // Externally delete k_deleted, then fill to cap + 1 so eviction encounters missing file.
    const TEST_MAX_ENTRIES: usize = 8;
    let quota = CacheQuota {
        max_entries: TEST_MAX_ENTRIES,
        max_total_bytes: MERMAID_DISK_CACHE_MAX_TOTAL_BYTES,
    };
    fs::remove_file(entry_path(dir.path(), &k_deleted)).unwrap();
    for i in 4..=(TEST_MAX_ENTRIES + 2) {
        let key = format!("{i:064x}");
        write_entry_to_with_quota(dir.path(), &key, sample_entry(&format!("fill-{i}")), quota)
            .unwrap();
    }
    {
        let map = cache_write_lock().lock().unwrap();
        let state = map.get(&canonical_root(dir.path())).expect("hydrated root");
        assert!(!state.entries.contains_key(&k_deleted));
        assert!(!state.dimensions.contains_key(&k_deleted));
        let disk_sum: u64 = state
            .entries
            .keys()
            .map(|k| fs::metadata(entry_path(dir.path(), k)).unwrap().len())
            .sum();
        assert_eq!(state.total_bytes, disk_sum);
    }
}

#[test]
fn separate_tempdir_roots_are_strictly_isolated() {
    let dir_a = tempfile::tempdir().expect("tempdir a");
    let dir_b = tempfile::tempdir().expect("tempdir b");
    let key_a = sample_key('a');
    let key_b = sample_key('b');

    write_entry_to(dir_a.path(), &key_a, sample_entry("root-a")).unwrap();
    write_entry_to(dir_b.path(), &key_b, sample_entry("root-b")).unwrap();

    clear_cache_dir(dir_a.path()).unwrap();

    assert_eq!(read_entry_from(dir_a.path(), &key_a).unwrap(), None);
    assert_eq!(
        read_entry_from(dir_b.path(), &key_b).unwrap(),
        Some(sample_entry("root-b"))
    );
    let dims_b = read_dimensions_from(dir_b.path()).unwrap();
    assert!(dims_b.contains_key(&key_b));
    assert!(!dims_b.contains_key(&key_a));
}

#[test]
fn self_heal_revalidates_under_lock_and_preserves_concurrent_valid_write() {
    let dir = tempfile::tempdir().expect("tempdir");
    let key = sample_key('e');
    let fresh = sample_entry("fresh-concurrent-write");

    // Simulate a concurrent `write_entry_to` that replaced a previously corrupt
    // file before a stale reader's `self_heal_entry` acquired `cache_write_lock`.
    write_entry_to(dir.path(), &key, fresh.clone()).unwrap();
    let path = entry_path(dir.path(), &key);
    let expected_size = fs::metadata(&path).unwrap().len();

    let healed = self_heal_entry(dir.path(), &path, &key);
    assert_eq!(
        healed,
        Some(fresh.clone()),
        "revalidation under lock must return the fresh valid entry"
    );
    assert!(
        path.exists(),
        "stale self-heal must never unlink a concurrently written valid entry"
    );
    assert_eq!(read_entry_from(dir.path(), &key).unwrap(), Some(fresh));
    assert!(read_dimensions_from(dir.path()).unwrap().contains_key(&key));
    {
        let map = cache_write_lock().lock().unwrap();
        let state = map.get(&canonical_root(dir.path())).expect("hydrated root");
        assert!(state.entries.contains_key(&key));
        assert_eq!(state.total_bytes, expected_size);
    }

    // When the file truly remains corrupt under the lock, self-heal still unlinks and prunes.
    fs::write(&path, b"{corrupt").unwrap();
    assert_eq!(self_heal_entry(dir.path(), &path, &key), None);
    assert!(!path.exists());
    assert!(!read_dimensions_from(dir.path()).unwrap().contains_key(&key));
    {
        let map = cache_write_lock().lock().unwrap();
        let state = map.get(&canonical_root(dir.path())).expect("hydrated root");
        assert!(!state.entries.contains_key(&key));
        assert_eq!(state.total_bytes, 0);
    }
}
