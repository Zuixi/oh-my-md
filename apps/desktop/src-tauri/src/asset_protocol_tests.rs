use super::*;
use std::fs;
use std::sync::atomic::{AtomicUsize, Ordering};

/// Minimal valid 1x1 transparent PNG (67 bytes) so `infer::get` matches `image/png`.
pub(super) const TINY_PNG: &[u8] = &[
    0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D, 0x49, 0x48, 0x44, 0x52,
    0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1F, 0x15, 0xC4,
    0x89, 0x00, 0x00, 0x00, 0x0A, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9C, 0x63, 0x00, 0x01, 0x00, 0x00,
    0x05, 0x00, 0x01, 0x0D, 0x0A, 0x2D, 0xB4, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4E, 0x44, 0xAE,
    0x42, 0x60, 0x82,
];

/// Minimal valid 1x1 24-bit BMP (58 bytes: 14-byte file header + 40-byte BITMAPINFOHEADER + 4-byte pixel row).
const TINY_BMP: &[u8] = &[
    b'B', b'M', 58, 0, 0, 0, 0, 0, 0, 0, 54, 0, 0, 0, // BITMAPFILEHEADER (offset = 54)
    40, 0, 0, 0, // DIB size = 40 (BITMAPINFOHEADER)
    1, 0, 0, 0, // width = 1
    1, 0, 0, 0, // height = 1
    1, 0, // planes = 1
    24, 0, // bpp = 24
    0, 0, 0, 0, // BI_RGB
    4, 0, 0, 0, // image size = 4
    0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, // ppm & palette
    0xFF, 0xFF, 0xFF, 0x00, // 1 pixel + row padding
];

pub(super) fn unique_label(prefix: &str) -> String {
    static SEQ: AtomicUsize = AtomicUsize::new(1);
    format!("editor-{prefix}-{}", SEQ.fetch_add(1, Ordering::Relaxed))
}

pub(super) fn req(method: Method, uri_path: &str) -> Request<Vec<u8>> {
    Request::builder()
        .method(method)
        .uri(format!("http://omdasset.localhost{uri_path}"))
        .body(Vec::new())
        .unwrap()
}

pub(super) fn assert_security_headers(resp: &Response<Vec<u8>>) {
    assert_eq!(resp.headers()[header::CACHE_CONTROL], "no-store");
    assert_eq!(resp.headers()[header::X_CONTENT_TYPE_OPTIONS], "nosniff");
    assert_eq!(resp.headers()[header::VARY], "Origin");
    assert!(
        !resp
            .headers()
            .contains_key(header::ACCESS_CONTROL_ALLOW_ORIGIN),
        "wildcard CORS must never be emitted without a trusted Origin"
    );
    assert_eq!(
        resp.headers()[header::ACCESS_CONTROL_ALLOW_METHODS],
        "GET, HEAD, OPTIONS"
    );
}

#[test]
fn serves_single_pass_decoded_unicode_and_rejects_double_encoded_or_slash_smuggling() {
    let dir = tempfile::tempdir().unwrap();
    let hidden_ancestor = dir.path().join(".worktrees").join("notes");
    fs::create_dir_all(hidden_ancestor.join("images")).unwrap();
    let doc = hidden_ancestor.join("readme.md");
    fs::write(&doc, "# doc").unwrap();
    fs::write(hidden_ancestor.join("dd.png"), TINY_PNG).unwrap();
    fs::write(hidden_ancestor.join("100%.png"), TINY_PNG).unwrap();
    fs::write(hidden_ancestor.join("100%20.png"), TINY_PNG).unwrap();
    fs::write(hidden_ancestor.join("images").join("OTA升级.png"), TINY_PNG).unwrap();

    let label = unique_label("unicode");
    crate::auth_scope::authorize_document_file(&label, &doc).unwrap();
    let registry = AssetTokenRegistry::default();
    let token = allow_document_assets_for_window(&registry, &label, &doc).unwrap();
    assert!(is_valid_token(&token));

    for path in [
        format!("/{token}/dd.png"),
        format!("/{token}/./dd.png"),
        format!("/{token}/./dd.png?cache=1#hero"),
        format!("/{token}/images/OTA%E5%8D%87%E7%BA%A7.png"),
        format!("/{token}/100%.png"),
        format!("/{token}/100%25.png"),
        format!("/{token}/100%2520.png"),
    ] {
        let resp = handle_request_for_caller(&registry, &label, &req(Method::GET, &path));
        assert_eq!(resp.status(), StatusCode::OK, "failed for {path}");
        assert_security_headers(&resp);
        assert_eq!(resp.headers()[header::CONTENT_TYPE], "image/png");
        assert_eq!(resp.body().as_slice(), TINY_PNG);
    }

    // Double-encoded UTF-8 is decoded only ONCE, so it does not match `OTA升级.png`.
    let double_encoded = handle_request_for_caller(
        &registry,
        &label,
        &req(
            Method::GET,
            &format!("/{token}/images/OTA%25E5%258D%2587%25E7%25BA%25A7.png"),
        ),
    );
    assert_eq!(double_encoded.status(), StatusCode::NOT_FOUND);

    // Percent-encoded slash inside a segment (`%2F`) is rejected before touching disk.
    let encoded_slash = handle_request_for_caller(
        &registry,
        &label,
        &req(Method::GET, &format!("/{token}/images%2FOTA升级.png")),
    );
    assert_eq!(encoded_slash.status(), StatusCode::FORBIDDEN);

    crate::auth_scope::revoke_window(&label);
}

#[test]
fn allows_parent_traversal_inside_workspace_but_blocks_standalone_and_root_escape() {
    let outer = tempfile::tempdir().unwrap();
    let outside_img = outer.path().join("outside.png");
    fs::write(&outside_img, TINY_PNG).unwrap();

    let ws_root = outer.path().join("workspace");
    let ws_sub = ws_root.join("docs");
    fs::create_dir_all(&ws_sub).unwrap();
    fs::write(ws_root.join("dd.png"), TINY_PNG).unwrap();
    let ws_doc = ws_sub.join("guide.md");
    fs::write(&ws_doc, "# guide").unwrap();

    let solo_dir = outer.path().join("standalone");
    fs::create_dir_all(&solo_dir).unwrap();
    fs::write(outer.path().join("dd.png"), TINY_PNG).unwrap();
    let solo_doc = solo_dir.join("solo.md");
    fs::write(&solo_doc, "# solo").unwrap();

    let ws_label = unique_label("ws");
    crate::auth_scope::authorize_workspace_root(&ws_label, &ws_root).unwrap();
    let registry = AssetTokenRegistry::default();
    let ws_token = allow_document_assets_for_window(&registry, &ws_label, &ws_doc).unwrap();

    let ok_parent = handle_request_for_caller(
        &registry,
        &ws_label,
        &req(Method::GET, &format!("/{ws_token}/../dd.png")),
    );
    assert_eq!(ok_parent.status(), StatusCode::OK);

    // Authorized workspace absolute path works, while outside absolute path never escapes workspace.
    let ws_img_abs =
        crate::auth_scope::display_path_string(&fs::canonicalize(ws_root.join("dd.png")).unwrap())
            .replace('\\', "/");
    let abs_uri = format!("/{ws_token}?src={}", encode_uri_component(&ws_img_abs));
    assert_eq!(
        handle_request_for_caller(&registry, &ws_label, &req(Method::GET, &abs_uri)).status(),
        StatusCode::OK
    );

    let outside_abs =
        crate::auth_scope::display_path_string(&fs::canonicalize(&outside_img).unwrap())
            .replace('\\', "/");
    let outside_uri = format!("/{ws_token}?src={}", encode_uri_component(&outside_abs));
    let outside_resp =
        handle_request_for_caller(&registry, &ws_label, &req(Method::GET, &outside_uri));
    assert!(
        matches!(
            outside_resp.status(),
            StatusCode::FORBIDDEN | StatusCode::NOT_FOUND
        ),
        "outside absolute path must never serve outside_img: got {}",
        outside_resp.status()
    );
    #[cfg(windows)]
    assert!(
        prepare_asset_request(&registry, &ws_label, &req(Method::GET, &outside_uri)).is_err(),
        "outside Windows drive absolute path must fail synchronously in pure memory before canonicalize"
    );

    for escape in ["../../outside.png", "../../missing-no-oracle.png"] {
        let resp = handle_request_for_caller(
            &registry,
            &ws_label,
            &req(Method::GET, &format!("/{ws_token}/{escape}")),
        );
        assert_eq!(resp.status(), StatusCode::FORBIDDEN, "escape: {escape}");
    }

    let solo_label = unique_label("solo");
    crate::auth_scope::authorize_document_file(&solo_label, &solo_doc).unwrap();
    let solo_token = allow_document_assets_for_window(&registry, &solo_label, &solo_doc).unwrap();
    for escape in ["../dd.png", "..%2Fdd.png", "../absent-no-oracle.png"] {
        let resp = handle_request_for_caller(
            &registry,
            &solo_label,
            &req(Method::GET, &format!("/{solo_token}/{escape}")),
        );
        assert_eq!(resp.status(), StatusCode::FORBIDDEN, "standalone: {escape}");
    }

    crate::auth_scope::revoke_window(&ws_label);
    crate::auth_scope::revoke_window(&solo_label);
}

#[test]
fn blocks_untrusted_unc_ntlm_probes_and_windows_ads_or_backslash_segments_in_pure_memory() {
    let dir = tempfile::tempdir().unwrap();
    let ws = dir.path();
    let doc = ws.join("note.md");
    fs::write(&doc, "# note").unwrap();
    fs::write(ws.join("dd.png"), TINY_PNG).unwrap();

    let label = unique_label("unc-guard");
    crate::auth_scope::authorize_workspace_root(&label, ws).unwrap();
    let registry = AssetTokenRegistry::default();
    let token = allow_document_assets_for_window(&registry, &label, &doc).unwrap();

    // `prepare_asset_request` executes ZERO filesystem syscalls; all of these
    // must be rejected synchronously before `spawn_blocking` / `canonicalize`.
    for zero_click_probe in [
        format!("/{token}///192.0.2.1/share/leak.png"),
        format!("/{token}///attacker.evil/ntlm/leak.png"),
        format!("/{token}//etc/passwd"),
    ] {
        let early = prepare_asset_request(&registry, &label, &req(Method::GET, &zero_click_probe));
        let Err(resp) = early else {
            panic!("expected synchronous pure-memory rejection for {zero_click_probe}");
        };
        assert_eq!(resp.status(), StatusCode::FORBIDDEN);
    }

    // Root-relative `/assets/logo.png` inside an authorized workspace resolves
    // against `matching_workspace_root` across Windows, macOS, and Linux, while
    // standalone files reject `/...` synchronously with 403.
    fs::create_dir_all(ws.join("assets")).unwrap();
    fs::create_dir_all(ws.join("docs")).unwrap();
    fs::write(ws.join("assets").join("logo.png"), TINY_PNG).unwrap();
    let sub_doc = ws.join("docs").join("sub.md");
    fs::write(&sub_doc, "# sub").unwrap();
    let sub_token = allow_document_assets_for_window(&registry, &label, &sub_doc).unwrap();
    let root_rel = handle_request_for_caller(
        &registry,
        &label,
        &req(
            Method::GET,
            &format!("/{sub_token}?src=%2Fassets%2Flogo.png"),
        ),
    );
    assert_eq!(root_rel.status(), StatusCode::OK);

    let solo_label = unique_label("unc-solo");
    crate::auth_scope::authorize_document_file(&solo_label, &doc).unwrap();
    let solo_token = allow_document_assets_for_window(&registry, &solo_label, &doc).unwrap();
    let solo_root_rel = prepare_asset_request(
        &registry,
        &solo_label,
        &req(Method::GET, &format!("/{solo_token}//etc/passwd.png")),
    );
    assert_eq!(solo_root_rel.err().unwrap().status(), StatusCode::FORBIDDEN);
    crate::auth_scope::revoke_window(&solo_label);

    #[cfg(windows)]
    {
        let unc_img_link = ws.join("unc-leak.png");
        if std::os::windows::fs::symlink_file(r"\\192.0.2.1\share\leak.png", &unc_img_link).is_ok()
        {
            let started = std::time::Instant::now();
            let resp = handle_request_for_caller(
                &registry,
                &label,
                &req(Method::GET, &format!("/{token}?src=unc-leak.png")),
            );
            assert_eq!(resp.status(), StatusCode::FORBIDDEN);
            assert!(
                started.elapsed() < std::time::Duration::from_millis(500),
                "UNC symlink asset rejection took {:?}; canonicalize must never contact SMB",
                started.elapsed()
            );
        }
    }

    // Broad standalone roots (`$HOME` and drive/filesystem root) allow only
    // direct sibling images (`./dd.png`) and `./assets/**`, blocking arbitrary
    // recursive subdirectories (`Desktop/id.png`, `Downloads/passport.png`).
    let simulated_home = fs::canonicalize(ws).unwrap();
    assert!(crate::auth_scope::is_allowed_standalone_relative_with_home(
        &simulated_home,
        Path::new("dd.png"),
        Some(&simulated_home),
    ));
    assert!(crate::auth_scope::is_allowed_standalone_relative_with_home(
        &simulated_home,
        Path::new("assets/pasted.png"),
        Some(&simulated_home),
    ));
    assert!(
        !crate::auth_scope::is_allowed_standalone_relative_with_home(
            &simulated_home,
            Path::new("Desktop/secret.png"),
            Some(&simulated_home),
        )
    );
    assert!(
        !crate::auth_scope::is_allowed_standalone_relative_with_home(
            &simulated_home,
            Path::new("Downloads/nested/id.png"),
            Some(&simulated_home),
        )
    );

    #[cfg(windows)]
    for win_smuggle in [
        format!("/{token}/%5C%5Cattacker.evil%5Cshare%5Cleak.png"),
        format!("/{token}/sub%5Cdd.png"),
        format!("/{token}/dd.png:zone.png"),
        format!("/{token}/dd.png%3Astream.png"),
        format!("/{token}/C%3A%5CWindows%5Cwin.png"),
    ] {
        let early = prepare_asset_request(&registry, &label, &req(Method::GET, &win_smuggle));
        let Err(resp) = early else {
            panic!("expected synchronous Windows segment rejection for {win_smuggle}");
        };
        assert_eq!(resp.status(), StatusCode::FORBIDDEN);
    }

    crate::auth_scope::revoke_window(&label);
}

#[test]
fn enforces_webview_binding_cors_allowlist_and_sec_fetch_dest_gate() {
    let dir = tempfile::tempdir().unwrap();
    let doc = dir.path().join("note.md");
    fs::write(&doc, "# note").unwrap();
    fs::write(dir.path().join("ok.png"), TINY_PNG).unwrap();

    let owner = unique_label("owner");
    let intruder = unique_label("intruder");
    crate::auth_scope::authorize_document_file(&owner, &doc).unwrap();
    crate::auth_scope::authorize_document_file(&intruder, &doc).unwrap();
    let registry = AssetTokenRegistry::default();
    let owner_token = allow_document_assets_for_window(&registry, &owner, &doc).unwrap();

    // Another editor window or an auxiliary `omd-export-*` window cannot read `owner`'s token.
    for wrong_caller in [intruder.as_str(), "omd-export-deadbeef"] {
        let resp = handle_request_for_caller(
            &registry,
            wrong_caller,
            &req(Method::GET, &format!("/{owner_token}/ok.png")),
        );
        assert_eq!(resp.status(), StatusCode::FORBIDDEN);
    }

    // Trusted app origins are reflected with `Vary: Origin`.
    for trusted_origin in [
        "tauri://localhost",
        "http://tauri.localhost",
        "https://tauri.localhost",
        "http://127.0.0.1:9420",
    ] {
        let r = Request::builder()
            .method(Method::GET)
            .uri(format!("http://omdasset.localhost/{owner_token}/ok.png"))
            .header(header::ORIGIN, trusted_origin)
            .body(Vec::new())
            .unwrap();
        let resp = handle_request_for_caller(&registry, &owner, &r);
        assert_eq!(resp.status(), StatusCode::OK);
        assert_eq!(
            resp.headers()[header::ACCESS_CONTROL_ALLOW_ORIGIN],
            trusted_origin
        );
        assert_eq!(resp.headers()[header::VARY], "Origin");
    }

    // Untrusted origins never receive `Access-Control-Allow-Origin`.
    for untrusted in ["https://evil.example", "null", "http://omdasset.localhost"] {
        let r = Request::builder()
            .method(Method::OPTIONS)
            .uri(format!("http://omdasset.localhost/{owner_token}/ok.png"))
            .header(header::ORIGIN, untrusted)
            .body(Vec::new())
            .unwrap();
        let resp = handle_request_for_caller(&registry, &owner, &r);
        assert_eq!(resp.status(), StatusCode::NO_CONTENT);
        assert!(!resp
            .headers()
            .contains_key(header::ACCESS_CONTROL_ALLOW_ORIGIN));
    }

    // Navigation / frame / object embedding via `Sec-Fetch-Dest` is blocked with 403.
    for dest in ["document", "iframe", "frame", "object", "embed"] {
        let r = Request::builder()
            .method(Method::GET)
            .uri(format!("http://omdasset.localhost/{owner_token}/ok.png"))
            .header("Sec-Fetch-Dest", dest)
            .body(Vec::new())
            .unwrap();
        let resp = handle_request_for_caller(&registry, &owner, &r);
        assert_eq!(resp.status(), StatusCode::FORBIDDEN, "dest={dest}");
    }

    // Legitimate `Sec-Fetch-Dest: image` and `empty` (`fetch()`) succeed.
    for dest in ["image", "empty"] {
        let r = Request::builder()
            .method(Method::GET)
            .uri(format!("http://omdasset.localhost/{owner_token}/ok.png"))
            .header("Sec-Fetch-Dest", dest)
            .body(Vec::new())
            .unwrap();
        let resp = handle_request_for_caller(&registry, &owner, &r);
        assert_eq!(resp.status(), StatusCode::OK, "dest={dest}");
    }

    crate::auth_scope::revoke_window(&owner);
    crate::auth_scope::revoke_window(&intruder);
}

#[test]
fn blocks_hidden_files_non_image_extensions_and_forged_bmp_gif_webp_headers() {
    let dir = tempfile::tempdir().unwrap();
    let ws = dir.path();
    fs::create_dir_all(ws.join(".git")).unwrap();
    fs::create_dir_all(ws.join("sub/.hidden")).unwrap();
    let doc = ws.join("note.md");
    fs::write(&doc, "# secret markdown").unwrap();
    fs::write(ws.join(".git/secret.png"), TINY_PNG).unwrap();
    fs::write(ws.join("sub/.hidden/secret.png"), TINY_PNG).unwrap();
    fs::write(ws.join(".secret.png"), TINY_PNG).unwrap();
    fs::write(ws.join(".env"), "API_KEY=secret").unwrap();
    fs::write(ws.join("config.json"), r#"{"token":"secret"}"#).unwrap();
    fs::write(ws.join("id_rsa"), "-----BEGIN OPENSSH PRIVATE KEY-----").unwrap();
    fs::write(ws.join("BM_notes.txt"), "BM confidential text notes").unwrap();
    fs::write(ws.join("forged.png"), "plain text masquerading as png").unwrap();
    fs::write(
        ws.join("forged.bmp"),
        "BM confidential text notes masquerading as a 32-byte BMP header!",
    )
    .unwrap();
    fs::write(ws.join("forged.gif"), "GIF000not-a-real-gif89a").unwrap();
    fs::write(ws.join("forged.webp"), "RIFF\x10\x00\x00\x00WAVEfmt ").unwrap();
    fs::write(ws.join("real.bmp"), TINY_BMP).unwrap();

    let label = unique_label("content-gate");
    crate::auth_scope::authorize_workspace_root(&label, ws).unwrap();
    let registry = AssetTokenRegistry::default();
    let token = allow_document_assets_for_window(&registry, &label, &doc).unwrap();

    // Disallowed lexical extensions fail synchronously before touching disk.
    for non_img in ["note.md", "config.json", "id_rsa", "BM_notes.txt", "sub"] {
        assert!(
            prepare_asset_request(
                &registry,
                &label,
                &req(Method::GET, &format!("/{token}/{non_img}"))
            )
            .is_err(),
            "{non_img} must be rejected synchronously by lexical extension allowlist"
        );
    }

    for forbidden in [
        ".git/secret.png",
        "sub/.hidden/secret.png",
        ".secret.png",
        ".env",
        "note.md",
        "config.json",
        "id_rsa",
        "BM_notes.txt",
        "forged.png",
        "forged.bmp",
        "forged.gif",
        "forged.webp",
        "sub",
    ] {
        let resp = handle_request_for_caller(
            &registry,
            &label,
            &req(Method::GET, &format!("/{token}/{forbidden}")),
        );
        assert_eq!(
            resp.status(),
            StatusCode::FORBIDDEN,
            "{forbidden} must be 403 Forbidden"
        );
    }

    let ok_bmp = handle_request_for_caller(
        &registry,
        &label,
        &req(Method::GET, &format!("/{token}/real.bmp")),
    );
    assert_eq!(ok_bmp.status(), StatusCode::OK);
    assert_eq!(ok_bmp.headers()[header::CONTENT_TYPE], "image/bmp");

    let missing = handle_request_for_caller(
        &registry,
        &label,
        &req(Method::GET, &format!("/{token}/absent.png")),
    );
    assert_eq!(missing.status(), StatusCode::NOT_FOUND);

    crate::auth_scope::revoke_window(&label);
}

#[test]
fn blocks_symlink_escape_outside_authorized_root() {
    let outer = tempfile::tempdir().unwrap();
    let secret_img = outer.path().join("outside-secret.png");
    fs::write(&secret_img, TINY_PNG).unwrap();

    let doc_dir = outer.path().join("notes");
    fs::create_dir_all(&doc_dir).unwrap();
    let doc = doc_dir.join("note.md");
    fs::write(&doc, "# note").unwrap();
    let link_path = doc_dir.join("escaped.png");

    #[cfg(unix)]
    std::os::unix::fs::symlink(&secret_img, &link_path).unwrap();
    #[cfg(windows)]
    if std::os::windows::fs::symlink_file(&secret_img, &link_path).is_err() {
        return;
    }

    let label = unique_label("symlink");
    crate::auth_scope::authorize_workspace_root(&label, &doc_dir).unwrap();
    let registry = AssetTokenRegistry::default();
    let token = allow_document_assets_for_window(&registry, &label, &doc).unwrap();

    let resp = handle_request_for_caller(
        &registry,
        &label,
        &req(Method::GET, &format!("/{token}/escaped.png")),
    );
    assert_eq!(resp.status(), StatusCode::FORBIDDEN);
    crate::auth_scope::revoke_window(&label);
}

fn encode_uri_component(raw: &str) -> String {
    const ENCODE_SET: &percent_encoding::AsciiSet = &percent_encoding::NON_ALPHANUMERIC
        .remove(b'-')
        .remove(b'_')
        .remove(b'.')
        .remove(b'!')
        .remove(b'~')
        .remove(b'*')
        .remove(b'\'')
        .remove(b'(')
        .remove(b')');
    percent_encoding::utf8_percent_encode(raw, ENCODE_SET).to_string()
}

#[test]
fn serves_primary_query_src_protocol_and_convert_file_src_encoded_fallback() {
    let outer = tempfile::tempdir().unwrap();
    let ws = outer.path().join("book");
    let ch1 = ws.join("ch1");
    let imgs = ws.join("images");
    fs::create_dir_all(&ch1).unwrap();
    fs::create_dir_all(&imgs).unwrap();

    let doc = ch1.join("01.md");
    fs::write(&doc, "# ch1").unwrap();
    fs::write(imgs.join("C#-logo.png"), TINY_PNG).unwrap();
    fs::write(imgs.join("my pic.png"), TINY_PNG).unwrap();
    fs::write(imgs.join("a+b c.png"), TINY_PNG).unwrap();
    fs::write(imgs.join("OTA升级.png"), TINY_PNG).unwrap();
    fs::write(imgs.join("foo%20bar.png"), TINY_PNG).unwrap();

    let label = unique_label("query-src");
    crate::auth_scope::authorize_workspace_root(&label, &ws).unwrap();
    let registry = AssetTokenRegistry::default();
    let token = allow_document_assets_for_window(&registry, &label, &doc).unwrap();

    let valid_raw_srcs = [
        " ../images/C%23-logo.png#dark?v=1 ",
        "../images/C%23-logo.png?v=1#dark",
        "../images/my%20pic.png",
        "../images/my pic.png",
        "../images/a+b%20c.png",
        "../images/a+b c.png",
        "../images/OTA升级.png",
        "../images/OTA%E5%8D%87%E7%BA%A7.png",
        "../images/foo%2520bar.png",
    ];
    for raw_src in valid_raw_srcs {
        let uri = format!("/{token}?src={}", encode_uri_component(raw_src));
        let resp = handle_request_for_caller(&registry, &label, &req(Method::GET, &uri));
        assert_eq!(resp.status(), StatusCode::OK, "query src failed: {raw_src}");
        assert_eq!(resp.body().as_slice(), TINY_PNG);
    }

    #[cfg(windows)]
    {
        let win_backslash = r"..\images\C%23-logo.png#theme";
        let uri = format!("/{token}?src={}", encode_uri_component(win_backslash));
        let resp = handle_request_for_caller(&registry, &label, &req(Method::GET, &uri));
        assert_eq!(resp.status(), StatusCode::OK);
    }

    // Compatibility fallback when `convertFileSrc("${token}/${rel}", "omdasset")`
    // percent-encoded the separator slash into `/<token>%2F<rel>`.
    let fallback_arg = encode_uri_component(&format!("{token}/../images/OTA升级.png"));
    let fallback_resp = handle_request_for_caller(
        &registry,
        &label,
        &req(Method::GET, &format!("/{fallback_arg}")),
    );
    assert_eq!(fallback_resp.status(), StatusCode::OK);

    // URI schemes, untrusted UNC hosts, `%2F` segment smuggling, and workspace
    // escapes via `?src=` fail synchronously in pure memory before `canonicalize`.
    for blocked_src in [
        "https://evil.example/a.png",
        "http://127.0.0.1/a.png",
        "data:image/png;base64,AAAA",
        "javascript:alert(1)",
        "file:///etc/passwd.png",
        "//192.0.2.1/share/leak.png",
        r"\\attacker.evil\ntlm\leak.png",
        "../images%2FC#-logo.png",
        "../../outside.png",
    ] {
        #[cfg(not(windows))]
        if blocked_src.starts_with('\\') {
            continue;
        }
        let uri = format!("/{token}?src={}", encode_uri_component(blocked_src));
        let early = prepare_asset_request(&registry, &label, &req(Method::GET, &uri));
        let Err(resp) = early else {
            panic!("expected synchronous pure-memory rejection for ?src={blocked_src}");
        };
        assert_eq!(
            resp.status(),
            StatusCode::FORBIDDEN,
            "unexpected status for {blocked_src}"
        );
    }

    // Empty `?src=` or missing `?src=` returns 400 Bad Request; invalid token returns 404.
    assert_eq!(
        handle_request_for_caller(
            &registry,
            &label,
            &req(Method::GET, &format!("/{token}?src="))
        )
        .status(),
        StatusCode::BAD_REQUEST
    );
    assert_eq!(
        handle_request_for_caller(&registry, &label, &req(Method::GET, &format!("/{token}")))
            .status(),
        StatusCode::BAD_REQUEST
    );
    assert_eq!(
        handle_request_for_caller(
            &registry,
            &label,
            &req(Method::GET, "/not-a-valid-token?src=ok.png")
        )
        .status(),
        StatusCode::NOT_FOUND
    );

    crate::auth_scope::revoke_window(&label);
}

#[test]
fn prune_unscoped_for_window_evicts_replaced_workspace_tokens_and_keeps_standalone_tokens() {
    let outer = tempfile::tempdir().unwrap();
    let ws_old = outer.path().join("ws-old");
    let ws_new = outer.path().join("ws-new");
    let solo_dir = outer.path().join("solo");
    for d in [&ws_old, &ws_new, &solo_dir] {
        fs::create_dir_all(d).unwrap();
        fs::write(d.join("doc.md"), "# doc").unwrap();
        fs::write(d.join("pic.png"), TINY_PNG).unwrap();
    }

    let label = unique_label("prune-switch");
    crate::auth_scope::authorize_workspace_root(&label, &ws_old).unwrap();
    crate::auth_scope::authorize_standalone_document_file(&label, &solo_dir.join("doc.md"))
        .unwrap();

    let registry = AssetTokenRegistry::default();
    let old_tok =
        allow_document_assets_for_window(&registry, &label, &ws_old.join("doc.md")).unwrap();
    let solo_tok =
        allow_document_assets_for_window(&registry, &label, &solo_dir.join("doc.md")).unwrap();

    crate::auth_scope::replace_workspace_root(&label, &ws_new).unwrap();
    registry.prune_unscoped_for_window(&label);

    assert!(
        registry.resolve(&old_tok).is_none(),
        "switched-out workspace token must be evicted"
    );
    assert!(
        registry.resolve(&solo_tok).is_some(),
        "standalone tab token must survive workspace switch"
    );
    assert_eq!(
        handle_request_for_caller(
            &registry,
            &label,
            &req(Method::GET, &format!("/{old_tok}?src=pic.png")),
        )
        .status(),
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        handle_request_for_caller(
            &registry,
            &label,
            &req(Method::GET, &format!("/{solo_tok}?src=pic.png")),
        )
        .status(),
        StatusCode::OK
    );

    crate::auth_scope::revoke_window(&label);
}

#[test]
fn reset_window_drops_tokens_without_tombstoning_the_label() {
    let dir = tempfile::tempdir().unwrap();
    let doc = dir.path().join("note.md");
    fs::write(&doc, "# doc").unwrap();
    let label = unique_label("reload-reset");
    crate::auth_scope::authorize_document_file(&label, &doc).unwrap();
    let registry = AssetTokenRegistry::default();
    let token = allow_document_assets_for_window(&registry, &label, &doc).unwrap();
    assert!(registry.resolve(&token).is_some());

    registry.reset_window(&label);
    assert!(registry.resolve(&token).is_none());

    // The reloaded webview label is still alive and can mint fresh tokens.
    let fresh = allow_document_assets_for_window(&registry, &label, &doc).unwrap();
    assert!(registry.resolve(&fresh).is_some());

    // A destroyed window stays tombstoned: reset cannot revive it.
    registry.drop_window(&label);
    registry.reset_window(&label);
    assert!(allow_document_assets_for_window(&registry, &label, &doc).is_err());
    crate::auth_scope::revoke_window(&label);
}
