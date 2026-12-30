use super::*;
use std::fs;
use std::sync::atomic::{AtomicUsize, Ordering};

fn unique_label(prefix: &str) -> String {
    static SEQ: AtomicUsize = AtomicUsize::new(1);
    format!(
        "editor-links-{prefix}-{}",
        SEQ.fetch_add(1, Ordering::Relaxed)
    )
}

#[test]
fn resolved_document_link_serializes_exact_camel_case_wire_variants() {
    let open_with_anchor = serde_json::to_string(&ResolvedDocumentLink::OpenMarkdown {
        path: "/book/README.md".into(),
        anchor: Some("#intro".into()),
    })
    .unwrap();
    assert_eq!(
        open_with_anchor,
        r##"{"kind":"openMarkdown","path":"/book/README.md","anchor":"#intro"}"##
    );

    let open_no_anchor = serde_json::to_string(&ResolvedDocumentLink::OpenMarkdown {
        path: "/book/README.md".into(),
        anchor: None,
    })
    .unwrap();
    assert_eq!(
        open_no_anchor,
        r#"{"kind":"openMarkdown","path":"/book/README.md"}"#
    );

    assert_eq!(
        serde_json::to_string(&ResolvedDocumentLink::OpenedExternal).unwrap(),
        r#"{"kind":"openedExternal"}"#
    );
    assert_eq!(
        serde_json::to_string(&ResolvedDocumentLink::Cancelled).unwrap(),
        r#"{"kind":"cancelled"}"#
    );
    assert_eq!(
        serde_json::to_string(&ResolvedDocumentLink::Missing {
            display_path: "/book/missing.md".into(),
        })
        .unwrap(),
        r#"{"kind":"missing","displayPath":"/book/missing.md"}"#
    );
    assert_eq!(
        serde_json::to_string(&ResolvedDocumentLink::Blocked {
            display_path: "/book/run.exe".into(),
        })
        .unwrap(),
        r#"{"kind":"blocked","displayPath":"/book/run.exe"}"#
    );
}

#[test]
fn rejects_unauthorized_base_document_and_destroyed_or_aux_windows() {
    let dir = tempfile::tempdir().unwrap();
    let doc = dir.path().join("01.md");
    let target = dir.path().join("02.md");
    fs::write(&doc, "# 01").unwrap();
    fs::write(&target, "# 02").unwrap();

    let label = unique_label("unauth");
    // `doc` was never granted to `label`.
    assert!(classify_resolved_link_target(&label, &doc, "./02.md").is_err());

    crate::auth_scope::authorize_document_file(&label, &doc).unwrap();
    assert!(classify_resolved_link_target("omd-export-1234", &doc, "./02.md").is_err());

    crate::auth_scope::revoke_window(&label);
    assert!(classify_resolved_link_target(&label, &doc, "./02.md").is_err());
}

#[test]
fn resolves_in_scope_markdown_fast_path_anchors_and_percent_encoded_hash_filenames() {
    let outer = tempfile::tempdir().unwrap();
    let book = outer.path().join(".worktrees").join("book");
    let ch1 = book.join("ch1");
    let ch2 = book.join("ch2");
    fs::create_dir_all(&ch1).unwrap();
    fs::create_dir_all(&ch2).unwrap();

    let root_readme = book.join("README.md");
    let doc_ch1 = ch1.join("01.md");
    let csharp_doc = ch2.join("C# 指南.md");
    fs::write(&root_readme, "# Book").unwrap();
    fs::write(&doc_ch1, "# Ch1").unwrap();
    fs::write(&csharp_doc, "# C#").unwrap();

    let label = unique_label("in-scope");
    crate::auth_scope::authorize_workspace_root(&label, &book).unwrap();

    // Same-document `#anchor` and bare `#`.
    let doc_display = display_path_string(&fs::canonicalize(&doc_ch1).unwrap());
    assert_eq!(
        classify_resolved_link_target(&label, &doc_ch1, " #section-1 ").unwrap(),
        LinkResolutionPlan::Immediate(ResolvedDocumentLink::OpenMarkdown {
            path: doc_display.clone(),
            anchor: Some("#section-1".into()),
        })
    );
    assert_eq!(
        classify_resolved_link_target(&label, &doc_ch1, "#").unwrap(),
        LinkResolutionPlan::Immediate(ResolvedDocumentLink::OpenMarkdown {
            path: doc_display,
            anchor: None,
        })
    );

    // `%23`, `%20`, Unicode, `?query`, and `#anchor` inside an authorized workspace
    // open immediately with ZERO prompts.
    let mut md_prompts = 0;
    let mut ext_prompts = 0;
    let resolved = resolve_document_link_with(
        &label,
        &doc_ch1,
        "../ch2/C%23%20指南.md?rev=2#第1节-C%23",
        None,
        |_, _, _, _| {
            md_prompts += 1;
            false
        },
        |_, _, _, _| {
            ext_prompts += 1;
            false
        },
        |_| panic!("markdown must not invoke external opener"),
    )
    .unwrap();
    assert_eq!((md_prompts, ext_prompts), (0, 0));
    assert_eq!(
        resolved,
        ResolvedDocumentLink::OpenMarkdown {
            path: display_path_string(&fs::canonicalize(&csharp_doc).unwrap()),
            anchor: Some("#第1节-C%23".into()),
        }
    );

    // Root-leading `/README.md` resolves against the matching workspace root (`book`).
    assert_eq!(
        classify_resolved_link_target(&label, &doc_ch1, "/README.md#toc").unwrap(),
        LinkResolutionPlan::Immediate(ResolvedDocumentLink::OpenMarkdown {
            path: display_path_string(&fs::canonicalize(&root_readme).unwrap()),
            anchor: Some("#toc".into()),
        })
    );

    crate::auth_scope::revoke_window(&label);
}

#[test]
fn prompts_for_out_of_scope_parent_markdown_and_grants_only_after_confirmation() {
    // Issue #115: opening `book/ch1/01.md` promotes `book/ch1` as workspace root,
    // leaving `book/README.md` (`../README.md`) outside `auth.roots`.
    let outer = tempfile::tempdir().unwrap();
    let book = outer.path().join("book");
    let ch1 = book.join("ch1");
    fs::create_dir_all(&ch1).unwrap();
    let parent_readme = book.join("README.md");
    let doc_ch1 = ch1.join("01.md");
    fs::write(&parent_readme, "# Book TOC").unwrap();
    fs::write(&doc_ch1, "[目录](../README.md#目录)").unwrap();

    let label = unique_label("issue-115");
    crate::auth_scope::authorize_workspace_root(&label, &ch1).unwrap();
    let expected_readme = display_path_string(&fs::canonicalize(&parent_readme).unwrap());

    // Cancelling the prompt returns `Cancelled` and grants nothing; prompt text
    // comes exclusively from Rust's closed locale table (`zh` / `en`).
    let mut seen_message = String::new();
    let cancelled = resolve_document_link_with(
        &label,
        &doc_ch1,
        "../README.md#目录",
        Some("zh-CN"),
        |title, msg, confirm, cancel| {
            assert_eq!(title, "打开链接的 Markdown 文档");
            assert_eq!(confirm, "打开");
            assert_eq!(cancel, "取消");
            seen_message = msg.to_owned();
            false
        },
        |_, _, _, _| panic!("unexpected external prompt"),
        |_| panic!("unexpected external open"),
    )
    .unwrap();
    assert_eq!(cancelled, ResolvedDocumentLink::Cancelled);
    assert!(
        seen_message.ends_with(&format!("\n\n{expected_readme}")),
        "Rust must append canonical display_path to dialog message: {seen_message}"
    );
    assert!(
        crate::auth_scope::assert_file_or_workspace_authorized(Some(&label), &parent_readme)
            .is_err(),
        "cancelled prompt must never grant target file"
    );

    // Post-dialog TOCTOU guard: if the target Markdown file is replaced with a
    // symlink to another file while the confirmation dialog is open, block and do not grant.
    let decoy = book.join("decoy.md");
    let swapped = book.join("swapped.md");
    fs::write(&decoy, "# Decoy").unwrap();
    fs::write(&swapped, "# Secret").unwrap();
    let toctou = resolve_document_link_with(
        &label,
        &doc_ch1,
        "../decoy.md",
        Some("en"),
        |_, _, _, _| {
            let _ = fs::remove_file(&decoy);
            #[cfg(unix)]
            std::os::unix::fs::symlink(&swapped, &decoy).unwrap();
            #[cfg(windows)]
            if std::os::windows::fs::symlink_file(&swapped, &decoy).is_err() {
                // Without symlink privilege, replace with a directory so post-dialog file check fails.
                fs::create_dir_all(&decoy).unwrap();
            }
            true
        },
        |_, _, _, _| false,
        |_| Ok(()),
    )
    .unwrap();
    assert!(
        matches!(toctou, ResolvedDocumentLink::Blocked { .. }),
        "expected Blocked on post-dialog TOCTOU swap, got {toctou:?}"
    );
    assert!(
        crate::auth_scope::assert_file_or_workspace_authorized(Some(&label), &swapped).is_err()
    );

    // Confirming the prompt authorizes `parent_readme` as a standalone file.
    let confirmed = resolve_document_link_with(
        &label,
        &doc_ch1,
        "../README.md#目录",
        Some("zh"),
        |_, _, _, _| true,
        |_, _, _, _| false,
        |_| Ok(()),
    )
    .unwrap();
    assert_eq!(
        confirmed,
        ResolvedDocumentLink::OpenMarkdown {
            path: expected_readme.clone(),
            anchor: Some("#目录".into()),
        }
    );
    assert!(
        crate::auth_scope::assert_file_or_workspace_authorized(Some(&label), &parent_readme)
            .is_ok()
    );

    // A second click now takes the zero-dialog fast path because it is authorized.
    assert_eq!(
        classify_resolved_link_target(&label, &doc_ch1, "../README.md").unwrap(),
        LinkResolutionPlan::Immediate(ResolvedDocumentLink::OpenMarkdown {
            path: expected_readme,
            anchor: None,
        })
    );

    crate::auth_scope::revoke_window(&label);
}

#[test]
fn standalone_document_prompts_for_sibling_markdown_and_reports_missing_targets() {
    let dir = tempfile::tempdir().unwrap();
    let solo_a = dir.path().join("01.md");
    let solo_b = dir.path().join("02.md");
    fs::write(&solo_a, "# 01").unwrap();
    fs::write(&solo_b, "# 02").unwrap();

    let label = unique_label("standalone");
    crate::auth_scope::authorize_document_file(&label, &solo_a).unwrap();

    assert!(matches!(
        classify_resolved_link_target(&label, &solo_a, "./02.md").unwrap(),
        LinkResolutionPlan::ConfirmMarkdown { .. }
    ));

    let missing = classify_resolved_link_target(&label, &solo_a, "./absent.md#sec").unwrap();
    match missing {
        LinkResolutionPlan::Immediate(ResolvedDocumentLink::Missing { display_path }) => {
            assert!(display_path.ends_with("absent.md"), "{display_path}");
            assert!(!display_path.starts_with(r"\\?\"), "{display_path}");
        }
        other => panic!("expected Missing, got {other:?}"),
    }

    crate::auth_scope::revoke_window(&label);
}

#[test]
fn blocks_untrusted_unc_schemes_dotfiles_directories_and_executables_while_confirming_safe_attachments(
) {
    let dir = tempfile::tempdir().unwrap();
    let ws = dir.path();
    let sub = ws.join("sub");
    let dot_dir = ws.join(".git");
    fs::create_dir_all(&sub).unwrap();
    fs::create_dir_all(&dot_dir).unwrap();

    let doc = ws.join("index.md");
    fs::write(&doc, "# index").unwrap();
    fs::write(ws.join(".env"), "SECRET=1").unwrap();
    fs::write(dot_dir.join("config"), "[core]").unwrap();
    fs::write(ws.join("arch.pdf"), b"%PDF-1.7").unwrap();
    fs::write(ws.join("LICENSE"), b"Apache-2.0").unwrap();

    let dangerous_files = [
        "payload.EXE",
        "install.msi",
        "script.bat",
        "script.cmd",
        "run.ps1",
        "shortcut.lnk",
        "portal.url",
        "code.js",
        "macro.vbs",
        "app.jar",
        "deploy.sh",
        "login.command",
        "bundle.AppImage",
        "entry.desktop",
    ];
    for name in dangerous_files {
        fs::write(ws.join(name), b"bin").unwrap();
    }

    let label = unique_label("security");
    crate::auth_scope::authorize_workspace_root(&label, ws).unwrap();

    // Pure-memory scheme, UNC, and segment blocks (zero outbound SMB probes).
    let pure_memory_blocked = [
        "javascript:alert(1)",
        "vbscript:msgbox(1)",
        "data:text/html,<script>alert(1)</script>",
        "file:///etc/passwd",
        "smb://192.0.2.1/share/README.md",
        "//192.0.2.1/share/README.md",
        "//attacker.evil/ntlm/arch.pdf",
        "sub%2Farch.pdf",
    ];
    for href in pure_memory_blocked {
        assert!(
            matches!(
                classify_resolved_link_target(&label, &doc, href).unwrap(),
                LinkResolutionPlan::Immediate(ResolvedDocumentLink::Blocked { .. })
            ),
            "expected pure-memory Blocked for {href}"
        );
    }

    #[cfg(windows)]
    for win_blocked in [
        r"\\192.0.2.1\share\README.md",
        "%5C%5Cattacker.evil%5Cshare%5Cdoc.md",
        "arch.pdf:zone.identifier",
        "arch.pdf%3Astream",
        "CON.txt",
    ] {
        assert!(
            matches!(
                classify_resolved_link_target(&label, &doc, win_blocked).unwrap(),
                LinkResolutionPlan::Immediate(ResolvedDocumentLink::Blocked { .. })
            ),
            "expected Windows Blocked for {win_blocked}"
        );
    }

    // Directories, dotfiles, dot-directories, and dangerous executables are Blocked.
    for on_disk_blocked in ["./sub", ".", ".env", "./.git/config"]
        .into_iter()
        .chain(dangerous_files)
    {
        assert!(
            matches!(
                classify_resolved_link_target(&label, &doc, on_disk_blocked).unwrap(),
                LinkResolutionPlan::Immediate(ResolvedDocumentLink::Blocked { .. })
            ),
            "expected on-disk Blocked for {on_disk_blocked}"
        );
    }

    // Safe non-executable attachments (`arch.pdf`, `LICENSE`) require confirmation
    // before invoking the external opener.
    let expected_pdf = display_path_string(&fs::canonicalize(ws.join("arch.pdf")).unwrap());
    let mut opened: Vec<String> = Vec::new();
    let cancelled = resolve_document_link_with(
        &label,
        &doc,
        "./arch.pdf",
        None,
        |_, _, _, _| panic!("unexpected markdown prompt"),
        |_, msg, _, _| {
            assert!(msg.ends_with(&format!("\n\n{expected_pdf}")), "{msg}");
            false
        },
        |path| {
            opened.push(path.to_owned());
            Ok(())
        },
    )
    .unwrap();
    assert_eq!(cancelled, ResolvedDocumentLink::Cancelled);
    assert!(opened.is_empty());

    let confirmed = resolve_document_link_with(
        &label,
        &doc,
        "./arch.pdf",
        None,
        |_, _, _, _| false,
        |_, _, _, _| true,
        |path| {
            opened.push(path.to_owned());
            Ok(())
        },
    )
    .unwrap();
    assert_eq!(confirmed, ResolvedDocumentLink::OpenedExternal);
    assert_eq!(opened, vec![expected_pdf]);

    #[cfg(windows)]
    {
        let unc_symlink = ws.join("unc-leak.md");
        if std::os::windows::fs::symlink_file(r"\\192.0.2.1\share\README.md", &unc_symlink).is_ok()
        {
            let started = std::time::Instant::now();
            let outcome = classify_resolved_link_target(&label, &doc, "./unc-leak.md").unwrap();
            assert!(
                matches!(
                    outcome,
                    LinkResolutionPlan::Immediate(ResolvedDocumentLink::Blocked { .. })
                ),
                "Windows symlink to untrusted UNC must be Blocked before canonicalize: {outcome:?}"
            );
            assert!(
                started.elapsed() < std::time::Duration::from_millis(500),
                "UNC symlink rejection took {:?}; canonicalize must never contact SMB",
                started.elapsed()
            );
        }
    }

    assert!(matches!(
        classify_resolved_link_target(&label, &doc, "./LICENSE").unwrap(),
        LinkResolutionPlan::ConfirmExternalAttachment { .. }
    ));

    crate::auth_scope::revoke_window(&label);
}

#[test]
fn trusted_link_dialog_copy_routes_all_four_locales_and_rejects_partial_subtags() {
    let en = trusted_dialog_copy(Some("en"));
    let zh = trusted_dialog_copy(Some("zh-CN"));
    let ja = trusted_dialog_copy(Some("ja"));
    let ja_jp = trusted_dialog_copy(Some("ja-JP"));
    let ko = trusted_dialog_copy(Some("ko"));
    let ko_kr = trusted_dialog_copy(Some("ko-KR"));

    assert_eq!(zh.open_markdown_title, "打开链接的 Markdown 文档");
    assert_eq!(zh.confirm_label, "打开");
    assert_eq!(zh.cancel_label, "取消");

    assert_eq!(
        ja.open_markdown_title,
        "リンク先のMarkdownドキュメントを開く"
    );
    assert_eq!(ja.open_external_title, "リンク先のファイルを開く");
    assert_eq!(ja.confirm_label, "開く");
    assert_eq!(ja.cancel_label, "キャンセル");
    assert_eq!(ja_jp.open_markdown_title, ja.open_markdown_title);
    assert_eq!(ja_jp.open_external_body, ja.open_external_body);

    assert_eq!(ko.open_markdown_title, "연결된 Markdown 문서 열기");
    assert_eq!(ko.open_external_title, "연결된 파일 열기");
    assert_eq!(ko.confirm_label, "열기");
    assert_eq!(ko.cancel_label, "취소");
    assert_eq!(ko_kr.open_markdown_title, ko.open_markdown_title);
    assert_eq!(ko_kr.open_external_body, ko.open_external_body);

    for fallback in [None, Some(""), Some("jam"), Some("kok"), Some("fr-FR")] {
        let copy = trusted_dialog_copy(fallback);
        assert_eq!(copy.open_markdown_title, en.open_markdown_title);
        assert_eq!(copy.open_markdown_body, en.open_markdown_body);
        assert_eq!(copy.open_external_title, en.open_external_title);
        assert_eq!(copy.open_external_body, en.open_external_body);
        assert_eq!(copy.confirm_label, en.confirm_label);
        assert_eq!(copy.cancel_label, en.cancel_label);
    }

    let outer = tempfile::tempdir().unwrap();
    let book = outer.path().join("book");
    let ch1 = book.join("ch1");
    fs::create_dir_all(&ch1).unwrap();
    let parent_readme = book.join("README.md");
    let doc_ch1 = ch1.join("01.md");
    fs::write(&parent_readme, "# Book").unwrap();
    fs::write(&doc_ch1, "# Ch1").unwrap();

    let label = unique_label("locale-prompts");
    crate::auth_scope::authorize_workspace_root(&label, &ch1).unwrap();

    for (code, expected_title, expected_confirm, expected_cancel) in [
        (
            "ja",
            ja.open_markdown_title,
            ja.confirm_label,
            ja.cancel_label,
        ),
        (
            "ko",
            ko.open_markdown_title,
            ko.confirm_label,
            ko.cancel_label,
        ),
        (
            "zh-CN",
            zh.open_markdown_title,
            zh.confirm_label,
            zh.cancel_label,
        ),
        (
            "jam",
            en.open_markdown_title,
            en.confirm_label,
            en.cancel_label,
        ),
        (
            "kok",
            en.open_markdown_title,
            en.confirm_label,
            en.cancel_label,
        ),
        (
            "de-DE",
            en.open_markdown_title,
            en.confirm_label,
            en.cancel_label,
        ),
    ] {
        let outcome = resolve_document_link_with(
            &label,
            &doc_ch1,
            "../README.md",
            Some(code),
            |title, _, confirm, cancel| {
                assert_eq!(title, expected_title, "locale={code}");
                assert_eq!(confirm, expected_confirm, "locale={code}");
                assert_eq!(cancel, expected_cancel, "locale={code}");
                false
            },
            |_, _, _, _| panic!("unexpected external prompt"),
            |_| panic!("unexpected external open"),
        )
        .unwrap();
        assert_eq!(outcome, ResolvedDocumentLink::Cancelled);
    }

    crate::auth_scope::revoke_window(&label);
}
