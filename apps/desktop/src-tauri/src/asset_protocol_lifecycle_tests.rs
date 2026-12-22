use super::tests::{assert_security_headers, req, unique_label, TINY_PNG};
use super::*;
use std::fs;
use std::thread;

#[test]
fn validates_image_svg_rejecting_scripts_foreign_object_and_namespace_bypasses() {
    let dir = tempfile::tempdir().unwrap();
    let doc = dir.path().join("diagram.md");
    fs::write(&doc, "# svg").unwrap();
    let clean_svg = "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n\
        <svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 16 16\"><circle cx=\"8\" cy=\"8\" r=\"6\"/></svg>";
    fs::write(dir.path().join("clean.SVG"), clean_svg).unwrap();
    fs::write(
        dir.path().join("xss-script.svg"),
        "<svg xmlns=\"http://www.w3.org/2000/svg\"><script>alert(1)</script></svg>",
    )
    .unwrap();
    fs::write(
        dir.path().join("xss-ns.svg"),
        "<svg xmlns:s=\"http://www.w3.org/2000/svg\"><s:script>alert(1)</s:script></svg>",
    )
    .unwrap();
    fs::write(
        dir.path().join("xss-fo.svg"),
        "<svg xmlns=\"http://www.w3.org/2000/svg\"><foreignObject><div>hi</div></foreignObject></svg>",
    )
    .unwrap();
    fs::write(
        dir.path().join("xss-onload.svg"),
        "<svg onload=\"alert(1)\"></svg>",
    )
    .unwrap();
    fs::write(
        dir.path().join("svg-in-png.png"),
        "<svg xmlns=\"http://www.w3.org/2000/svg\"></svg>",
    )
    .unwrap();

    let label = unique_label("svg");
    crate::auth_scope::authorize_document_file(&label, &doc).unwrap();
    let registry = AssetTokenRegistry::default();
    let token = allow_document_assets_for_window(&registry, &label, &doc).unwrap();

    let ok = handle_request_for_caller(
        &registry,
        &label,
        &req(Method::GET, &format!("/{token}/clean.SVG")),
    );
    assert_eq!(ok.status(), StatusCode::OK);
    assert_eq!(ok.headers()[header::CONTENT_TYPE], "image/svg+xml");
    assert_eq!(
        ok.headers()["content-security-policy"],
        "default-src 'none'; img-src data:; style-src 'unsafe-inline'; sandbox"
    );
    assert_eq!(ok.body().as_slice(), clean_svg.as_bytes());

    for bad in [
        "xss-script.svg",
        "xss-ns.svg",
        "xss-fo.svg",
        "xss-onload.svg",
        "svg-in-png.png",
    ] {
        let resp = handle_request_for_caller(
            &registry,
            &label,
            &req(Method::GET, &format!("/{token}/{bad}")),
        );
        assert_eq!(resp.status(), StatusCode::FORBIDDEN, "{bad} must be 403");
    }

    crate::auth_scope::revoke_window(&label);
}

#[test]
fn rejects_oversized_images_with_413_and_supports_head_options_and_405() {
    let dir = tempfile::tempdir().unwrap();
    let doc = dir.path().join("note.md");
    fs::write(&doc, "# note").unwrap();
    fs::write(dir.path().join("ok.png"), TINY_PNG).unwrap();

    let huge = dir.path().join("huge.png");
    let mut huge_bytes = TINY_PNG.to_vec();
    huge_bytes.resize((MAX_ASSET_IMAGE_BYTES as usize) + 1, 0);
    fs::write(&huge, &huge_bytes).unwrap();

    let label = unique_label("http");
    crate::auth_scope::authorize_document_file(&label, &doc).unwrap();
    let registry = AssetTokenRegistry::default();
    let token = allow_document_assets_for_window(&registry, &label, &doc).unwrap();

    let too_large = handle_request_for_caller(
        &registry,
        &label,
        &req(Method::GET, &format!("/{token}/huge.png")),
    );
    assert_eq!(too_large.status(), StatusCode::PAYLOAD_TOO_LARGE);
    assert_security_headers(&too_large);

    let head = handle_request_for_caller(
        &registry,
        &label,
        &req(Method::HEAD, &format!("/{token}/ok.png")),
    );
    assert_eq!(head.status(), StatusCode::OK);
    assert_eq!(head.headers()[header::CONTENT_TYPE], "image/png");
    assert_eq!(
        head.headers()[header::CONTENT_LENGTH],
        TINY_PNG.len().to_string()
    );
    assert!(head.body().is_empty());

    let options = handle_request_for_caller(
        &registry,
        &label,
        &req(Method::OPTIONS, &format!("/{token}/ok.png")),
    );
    assert_eq!(options.status(), StatusCode::NO_CONTENT);
    assert_security_headers(&options);

    let post = handle_request_for_caller(
        &registry,
        &label,
        &req(Method::POST, &format!("/{token}/ok.png")),
    );
    assert_eq!(post.status(), StatusCode::METHOD_NOT_ALLOWED);

    let bad_utf8 = handle_request_for_caller(
        &registry,
        &label,
        &req(Method::GET, &format!("/{token}/%FF.png")),
    );
    assert_eq!(bad_utf8.status(), StatusCode::BAD_REQUEST);

    let nul = handle_request_for_caller(
        &registry,
        &label,
        &req(Method::GET, &format!("/{token}/a%00b.png")),
    );
    assert_eq!(nul.status(), StatusCode::BAD_REQUEST);

    crate::auth_scope::revoke_window(&label);
}

#[test]
fn revoke_document_assets_respects_active_siblings_and_tombstones_prevent_resurrection() {
    let dir = tempfile::tempdir().unwrap();
    let solo_a = dir.path().join("a.md");
    let solo_b = dir.path().join("b.md");
    let css = dir.path().join("theme.css");
    fs::write(&solo_a, "# a").unwrap();
    fs::write(&solo_b, "# b").unwrap();
    fs::write(&css, ":root{}").unwrap();
    fs::write(dir.path().join("pic.png"), TINY_PNG).unwrap();

    let label = unique_label("revoke");
    crate::auth_scope::authorize_document_file(&label, &solo_a).unwrap();
    crate::auth_scope::authorize_document_file(&label, &solo_b).unwrap();
    crate::auth_scope::authorize_custom_css(&label, &css).unwrap();

    let registry = AssetTokenRegistry::default();
    let tok_a = allow_document_assets_for_window(&registry, &label, &solo_a).unwrap();
    let tok_b = allow_document_assets_for_window(&registry, &label, &solo_b).unwrap();
    assert_eq!(tok_a, tok_b);

    // Closing `a.md` while `b.md` remains active removes `a.md` from `auth.files`
    // while keeping the shared directory token alive for `b.md`.
    let active_b = vec![crate::auth_scope::display_path_string(&solo_b)];
    revoke_document_assets_for_window(&registry, &label, &solo_a, &active_b);
    assert!(crate::auth_scope::assert_file_or_workspace_authorized(Some(&label), &solo_a).is_err());
    assert!(crate::auth_scope::assert_file_or_workspace_authorized(Some(&label), &solo_b).is_ok());
    assert_eq!(
        handle_request_for_caller(
            &registry,
            &label,
            &req(Method::GET, &format!("/{tok_b}/pic.png"))
        )
        .status(),
        StatusCode::OK
    );

    // Closing `b.md` with no remaining active tabs in that folder purges the token
    // immediately while leaving `custom_css` untouched.
    revoke_document_assets_for_window(&registry, &label, &solo_b, &[]);
    assert!(registry.resolve(&tok_b).is_none());
    assert!(crate::auth_scope::assert_custom_css_authorized(Some(&label), &css).is_ok());

    // Destroyed-window tombstone blocks post-destroy token resurrection.
    registry.drop_window(&label);
    crate::auth_scope::revoke_window(&label);
    let canonical_dir = fs::canonicalize(dir.path()).unwrap();
    assert!(registry
        .grant_or_reuse(&label, canonical_dir.clone())
        .is_err());
    registry.revive_window(&label);
    assert!(registry.grant_or_reuse(&label, canonical_dir).is_ok());
}

#[test]
fn deduplicates_per_window_dir_enforces_256_lru_and_revokes_on_window_or_scope_drop() {
    let base = tempfile::tempdir().unwrap();
    let label_a = unique_label("lru-a");
    let label_b = unique_label("lru-b");
    crate::auth_scope::authorize_workspace_root(&label_a, base.path()).unwrap();
    crate::auth_scope::authorize_workspace_root(&label_b, base.path()).unwrap();

    let registry = AssetTokenRegistry::default();
    let mut tokens = Vec::with_capacity(MAX_ASSET_DIRS_PER_WINDOW);
    for idx in 0..MAX_ASSET_DIRS_PER_WINDOW {
        let sub = base.path().join(format!("dir-{idx:03}"));
        fs::create_dir_all(&sub).unwrap();
        fs::write(sub.join("a.md"), "# a").unwrap();
        fs::write(sub.join("b.md"), "# b").unwrap();
        fs::write(sub.join("pic.png"), TINY_PNG).unwrap();
        let t1 = allow_document_assets_for_window(&registry, &label_a, &sub.join("a.md")).unwrap();
        let t2 = allow_document_assets_for_window(&registry, &label_a, &sub.join("b.md")).unwrap();
        assert_eq!(t1, t2, "same (window, canonical_dir) must reuse token");
        tokens.push((sub, t1));
    }

    let token_b0 =
        allow_document_assets_for_window(&registry, &label_b, &tokens[0].0.join("a.md")).unwrap();
    assert_ne!(token_b0, tokens[0].1);

    let refreshed =
        allow_document_assets_for_window(&registry, &label_a, &tokens[0].0.join("a.md")).unwrap();
    assert_eq!(refreshed, tokens[0].1);

    // Serving an image through `resolve` also refreshes LRU recency under the
    // shared read lock so an active tab (`tokens[1]`) is not evicted ahead of
    // an idle tab (`tokens[2]`).
    assert_eq!(
        handle_request_for_caller(
            &registry,
            &label_a,
            &req(Method::GET, &format!("/{}/pic.png", tokens[1].1))
        )
        .status(),
        StatusCode::OK
    );

    let extra = base.path().join("dir-256");
    fs::create_dir_all(&extra).unwrap();
    fs::write(extra.join("a.md"), "# extra").unwrap();
    fs::write(extra.join("pic.png"), TINY_PNG).unwrap();
    let extra_token =
        allow_document_assets_for_window(&registry, &label_a, &extra.join("a.md")).unwrap();

    assert_eq!(
        handle_request_for_caller(
            &registry,
            &label_a,
            &req(Method::GET, &format!("/{}/pic.png", tokens[0].1))
        )
        .status(),
        StatusCode::OK
    );
    assert_eq!(
        handle_request_for_caller(
            &registry,
            &label_a,
            &req(Method::GET, &format!("/{}/pic.png", tokens[1].1))
        )
        .status(),
        StatusCode::OK
    );
    let evicted_resp = handle_request_for_caller(
        &registry,
        &label_a,
        &Request::builder()
            .method(Method::HEAD)
            .uri(format!(
                "http://omdasset.localhost/{}?src=pic.png",
                tokens[2].1
            ))
            .header(header::ORIGIN, "http://tauri.localhost")
            .body(Vec::new())
            .unwrap(),
    );
    assert_eq!(evicted_resp.status(), StatusCode::NOT_FOUND);
    assert_eq!(
        evicted_resp
            .headers()
            .get(super::OMDASSET_TOKEN_STATUS_HEADER)
            .and_then(|v| v.to_str().ok()),
        Some(super::OMDASSET_TOKEN_EXPIRED)
    );
    assert_eq!(
        evicted_resp
            .headers()
            .get(header::ACCESS_CONTROL_EXPOSE_HEADERS)
            .and_then(|v| v.to_str().ok()),
        Some(super::OMDASSET_TOKEN_STATUS_HEADER)
    );

    let missing_file_resp = handle_request_for_caller(
        &registry,
        &label_a,
        &Request::builder()
            .method(Method::HEAD)
            .uri(format!(
                "http://omdasset.localhost/{}?src=absent.png",
                tokens[0].1
            ))
            .header(header::ORIGIN, "http://tauri.localhost")
            .body(Vec::new())
            .unwrap(),
    );
    assert_eq!(missing_file_resp.status(), StatusCode::NOT_FOUND);
    assert!(missing_file_resp
        .headers()
        .get(super::OMDASSET_TOKEN_STATUS_HEADER)
        .is_none());
    assert_eq!(
        handle_request_for_caller(
            &registry,
            &label_a,
            &req(Method::GET, &format!("/{extra_token}/pic.png"))
        )
        .status(),
        StatusCode::OK
    );

    registry.drop_window(&label_a);
    assert_eq!(
        handle_request_for_caller(
            &registry,
            &label_a,
            &req(Method::GET, &format!("/{extra_token}/pic.png"))
        )
        .status(),
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        handle_request_for_caller(
            &registry,
            &label_b,
            &req(Method::GET, &format!("/{token_b0}/pic.png"))
        )
        .status(),
        StatusCode::OK
    );

    crate::auth_scope::revoke_window(&label_b);
    assert_eq!(
        handle_request_for_caller(
            &registry,
            &label_b,
            &req(Method::GET, &format!("/{token_b0}/pic.png"))
        )
        .status(),
        StatusCode::NOT_FOUND
    );
    crate::auth_scope::revoke_window(&label_a);
}

#[test]
fn workspace_switch_keeps_open_document_assets_and_revokes_them_on_close() {
    let outer = tempfile::tempdir().unwrap();
    let root_a = outer.path().join("ws-a");
    let root_b = outer.path().join("ws-b");
    for dir in [&root_a, &root_b] {
        fs::create_dir_all(dir).unwrap();
    }
    let open_doc = root_a.join("open.md");
    let sibling = root_a.join("sibling.md");
    fs::write(&open_doc, "# open").unwrap();
    fs::write(&sibling, "# sibling").unwrap();
    fs::write(root_a.join("pic.png"), TINY_PNG).unwrap();

    let label = unique_label("switch-assets");
    crate::auth_scope::authorize_workspace_root(&label, &root_a).unwrap();
    let open_str = crate::auth_scope::display_path_string(&open_doc);
    crate::documents::authorize_opened_document(&label, &open_str, &open_str);
    let registry = AssetTokenRegistry::default();
    let token = allow_document_assets_for_window(&registry, &label, &open_doc).unwrap();

    crate::auth_scope::replace_workspace_root(&label, &root_b).unwrap();
    registry.prune_unscoped_for_window(&label);

    assert_eq!(
        handle_request_for_caller(
            &registry,
            &label,
            &req(Method::GET, &format!("/{token}?src=pic.png"))
        )
        .status(),
        StatusCode::OK
    );
    assert!(
        crate::auth_scope::assert_file_or_workspace_authorized(Some(&label), &sibling).is_err()
    );

    revoke_document_assets_for_window(&registry, &label, &open_doc, &[]);
    assert!(
        crate::auth_scope::assert_file_or_workspace_authorized(Some(&label), &open_doc).is_err()
    );
    assert!(registry.resolve(&token).is_none());
    assert_eq!(
        handle_request_for_caller(
            &registry,
            &label,
            &req(Method::GET, &format!("/{token}?src=pic.png"))
        )
        .status(),
        StatusCode::NOT_FOUND
    );
    crate::auth_scope::revoke_window(&label);
}

#[test]
fn concurrent_grants_reads_and_revocations_are_race_free() {
    let dir = tempfile::tempdir().unwrap();
    let doc = dir.path().join("shared.md");
    fs::write(&doc, "# shared").unwrap();
    fs::write(dir.path().join("img.png"), TINY_PNG).unwrap();

    let steady_label = unique_label("steady");
    let transient_label = unique_label("transient");
    crate::auth_scope::authorize_document_file(&steady_label, &doc).unwrap();
    crate::auth_scope::authorize_document_file(&transient_label, &doc).unwrap();

    let registry = AssetTokenRegistry::default();
    assert_eq!(
        registry.read_semaphore().available_permits(),
        MAX_CONCURRENT_ASSET_READS
    );
    let steady_token = allow_document_assets_for_window(&registry, &steady_label, &doc).unwrap();
    let transient_token =
        allow_document_assets_for_window(&registry, &transient_label, &doc).unwrap();

    thread::scope(|scope| {
        for idx in 0..8 {
            let reg = registry.clone();
            let doc_ref = &doc;
            let steady = &steady_label;
            let s_tok = &steady_token;
            let t_label = &transient_label;
            let t_tok = &transient_token;
            scope.spawn(move || {
                for round in 0..32 {
                    let minted = allow_document_assets_for_window(&reg, steady, doc_ref).unwrap();
                    assert_eq!(&minted, s_tok);
                    let resp = handle_request_for_caller(
                        &reg,
                        steady,
                        &req(Method::GET, &format!("/{s_tok}/img.png")),
                    );
                    assert_eq!(resp.status(), StatusCode::OK);
                    if idx == 0 && round == 8 {
                        reg.drop_window(t_label);
                    }
                    let t_status = handle_request_for_caller(
                        &reg,
                        t_label,
                        &req(Method::HEAD, &format!("/{t_tok}/img.png")),
                    )
                    .status();
                    assert!(matches!(t_status, StatusCode::OK | StatusCode::NOT_FOUND));
                }
            });
        }
    });

    assert_eq!(
        handle_request_for_caller(
            &registry,
            &transient_label,
            &req(Method::GET, &format!("/{transient_token}/img.png"))
        )
        .status(),
        StatusCode::NOT_FOUND
    );
    crate::auth_scope::revoke_window(&steady_label);
    crate::auth_scope::revoke_window(&transient_label);
}
