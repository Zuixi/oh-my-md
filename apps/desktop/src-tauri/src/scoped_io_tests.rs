use super::*;
use std::fs;

fn tmp(name: &str) -> std::path::PathBuf {
    let dir = std::env::temp_dir().join(format!("omd-scoped-{}-{name}", std::process::id()));
    fs::remove_dir_all(&dir).ok();
    fs::create_dir_all(&dir).unwrap();
    dir
}

fn path_string(path: &Path) -> String {
    path.to_string_lossy().into_owned()
}

#[test]
fn custom_css_round_trips_and_accepts_uppercase_extensions() {
    let dir = tmp("css");
    let css = dir.join("theme.CSS");
    fs::write(&css, ":root{--a:1}").unwrap();

    assert_eq!(
        read_custom_css_impl(&path_string(&css)).unwrap(),
        ":root{--a:1}"
    );
    fs::remove_dir_all(dir).ok();
}

#[test]
fn custom_css_rejects_traversal_wrong_extension_directories_and_oversize() {
    let dir = tmp("css-bad");
    let css = dir.join("theme.css");
    fs::write(&css, "a{}").unwrap();

    assert!(read_custom_css_impl("/tmp/../etc/passwd").is_err());
    assert!(read_custom_css_impl(&path_string(&dir.join("theme.txt"))).is_err());
    assert!(read_custom_css_impl(&path_string(&dir)).is_err());
    assert!(read_custom_css_impl("relative/theme.css").is_err());

    let huge = dir.join("huge.css");
    let file = fs::File::create(&huge).unwrap();
    file.set_len(MAX_CUSTOM_CSS_BYTES + 1).unwrap();
    let error = read_custom_css_impl(&path_string(&huge)).unwrap_err();
    assert!(error.contains("size limit"), "unexpected error: {error}");

    fs::remove_dir_all(dir).ok();
}

#[test]
fn exported_html_is_written_atomically_with_unicode_paths() {
    let dir = tmp("导出-目录");
    let target = dir.join("文档-🦀.html");

    write_exported_html_impl(&path_string(&target), "<p>hi</p>".into()).unwrap();
    assert_eq!(fs::read_to_string(&target).unwrap(), "<p>hi</p>");

    // A second export replaces the file and leaves no staging sibling.
    write_exported_html_impl(&path_string(&target), "<p>bye</p>".into()).unwrap();
    assert_eq!(fs::read_to_string(&target).unwrap(), "<p>bye</p>");
    assert_eq!(fs::read_dir(&dir).unwrap().count(), 1);

    fs::remove_dir_all(dir).ok();
}

#[test]
fn exported_html_accepts_htm_and_rejects_guessed_or_missing_extensions() {
    let dir = tmp("html-ext");
    for name in ["doc.html", "doc.HTM"] {
        assert!(write_exported_html_impl(&path_string(&dir.join(name)), "x".into()).is_ok());
    }
    for name in ["doc", "doc.txt", "doc.pdf", "doc.html.exe"] {
        assert!(
            write_exported_html_impl(&path_string(&dir.join(name)), "x".into()).is_err(),
            "{name} must be refused"
        );
    }
    fs::remove_dir_all(dir).ok();
}

#[test]
fn exported_html_rejects_a_directory_target_and_traversal() {
    let dir = tmp("html-dir");
    let as_directory = dir.join("folder.html");
    fs::create_dir(&as_directory).unwrap();

    assert!(write_exported_html_impl(&path_string(&as_directory), "x".into()).is_err());
    assert!(write_exported_html_impl(
        &path_string(&dir.join("..").join("escape.html")),
        "x".into()
    )
    .is_err());
    fs::remove_dir_all(dir).ok();
}

#[test]
fn exported_html_respects_the_shared_export_size_cap() {
    let dir = tmp("html-cap");
    let oversized = "a".repeat(crate::export::MAX_EXPORT_HTML_BYTES + 1);
    let error =
        write_exported_html_impl(&path_string(&dir.join("huge.html")), oversized).unwrap_err();

    assert!(error.contains("size limit"), "unexpected error: {error}");
    assert!(!dir.join("huge.html").exists());
    fs::remove_dir_all(dir).ok();
}

#[test]
fn exported_html_fails_before_staging_when_its_directory_is_absent() {
    let dir = tmp("html-parent");
    let missing = dir.join("absent").join("doc.html");

    let error = write_exported_html_impl(&path_string(&missing), "x".into()).unwrap_err();

    assert!(error.contains("directory"), "unexpected error: {error}");
    assert!(!dir.join("absent").exists(), "no directory may be created");
    fs::remove_dir_all(dir).ok();
}

#[test]
fn custom_css_and_export_targets_need_a_picked_path() {
    let dir = tmp("gate");
    let css = dir.join("theme.css");
    let html = dir.join("doc.html");
    fs::write(&css, ":root{}").unwrap();

    // A perfectly valid path is still refused while ungranted.
    let error = read_custom_css_authorized("gate-w", &path_string(&css)).unwrap_err();
    assert!(error.contains("authorized"), "unexpected error: {error}");
    assert!(write_exported_html_authorized("gate-w", &path_string(&html), "x".into()).is_err());
    assert!(!html.exists(), "a refused export must not write");

    crate::auth_scope::authorize_custom_css("gate-w", &css).unwrap();
    crate::auth_scope::authorize_export_target("gate-w", &html).unwrap();
    assert_eq!(
        read_custom_css_authorized("gate-w", &path_string(&css)).unwrap(),
        ":root{}"
    );
    write_exported_html_authorized("gate-w", &path_string(&html), "<p>x</p>".into()).unwrap();
    assert_eq!(fs::read_to_string(&html).unwrap(), "<p>x</p>");

    // Grants are per window and per destination.
    assert!(read_custom_css_authorized("other-w", &path_string(&css)).is_err());
    assert!(write_exported_html_authorized(
        "gate-w",
        &path_string(&dir.join("other.html")),
        "x".into()
    )
    .is_err());
    fs::remove_dir_all(dir).ok();
}

#[cfg(unix)]
#[test]
fn custom_css_rejects_a_symlink_whose_resolved_target_is_not_css() {
    use std::os::unix::fs::symlink;

    let dir = tmp("css-symlink");
    let secret = dir.join("secret.txt");
    fs::write(&secret, "private key material").unwrap();
    let evil = dir.join("evil.css");
    symlink(&secret, &evil).unwrap();

    let error = read_custom_css_impl(&path_string(&evil)).unwrap_err();
    assert!(error.contains("extension"), "unexpected error: {error}");

    // A symlink that resolves to a real stylesheet stays legitimate.
    let real = dir.join("real-theme.css");
    fs::write(&real, ":root{--a:1}").unwrap();
    let linked = dir.join("linked.css");
    symlink(&real, &linked).unwrap();
    assert_eq!(
        read_custom_css_impl(&path_string(&linked)).unwrap(),
        ":root{--a:1}"
    );
    fs::remove_dir_all(dir).ok();
}

#[cfg(unix)]
#[test]
fn exported_html_refuses_to_write_through_a_preexisting_symlink() {
    use std::os::unix::fs::symlink;

    let dir = tmp("html-symlink");
    let victim = dir.join("target.txt");
    fs::write(&victim, "precious").unwrap();
    let evil = dir.join("evil.html");
    symlink(&victim, &evil).unwrap();

    let error = write_exported_html_impl(&path_string(&evil), "<p>x</p>".into()).unwrap_err();

    assert!(error.contains("symlink"), "unexpected error: {error}");
    assert_eq!(fs::read_to_string(&victim).unwrap(), "precious");
    fs::remove_dir_all(dir).ok();
}

#[cfg(unix)]
#[test]
fn custom_css_rejects_writerless_fifo_without_blocking() {
    use std::ffi::CString;
    use std::os::unix::ffi::OsStrExt;

    let dir = tmp("css-fifo");
    let fifo = dir.join("pipe.css");
    let c_path = CString::new(fifo.as_os_str().as_bytes()).unwrap();
    assert_eq!(unsafe { libc::mkfifo(c_path.as_ptr(), 0o600) }, 0);

    let error = read_custom_css_impl(&path_string(&fifo)).unwrap_err();
    assert!(error.contains("regular file"), "unexpected error: {error}");
    fs::remove_dir_all(dir).ok();
}

#[test]
fn atomic_write_slices_writes_multiple_slices_and_replaces_without_temp_leftovers() {
    let dir = tmp("slices");
    let target = dir.join("draft.md");

    atomic_write_slices(
        &target,
        &[
            b"OMD-RECOVERY 1\n",
            br#"{"path":null}"#,
            b"\n",
            b"hello ",
            b"world",
        ],
    )
    .unwrap();
    assert_eq!(
        fs::read_to_string(&target).unwrap(),
        "OMD-RECOVERY 1\n{\"path\":null}\nhello world"
    );

    // Overwrite with empty slice and regular slice leaves clean file and 1 dir entry.
    atomic_write_slices(&target, &[b"".as_slice(), b"replaced".as_slice()]).unwrap();
    assert_eq!(fs::read_to_string(&target).unwrap(), "replaced");
    assert_eq!(fs::read_dir(&dir).unwrap().count(), 1);

    fs::remove_dir_all(dir).ok();
}

#[test]
fn atomic_write_disposable_writes_and_replaces_without_temp_leftovers() {
    let dir = tmp("disposable");
    let target = dir.join("entry.json");

    atomic_write_disposable(&target, br#"{"v":1}"#).unwrap();
    assert_eq!(fs::read_to_string(&target).unwrap(), r#"{"v":1}"#);

    atomic_write_disposable(&target, br#"{"v":2}"#).unwrap();
    assert_eq!(fs::read_to_string(&target).unwrap(), r#"{"v":2}"#);
    assert_eq!(fs::read_dir(&dir).unwrap().count(), 1);

    fs::remove_dir_all(dir).ok();
}

#[test]
fn read_all_fallible_clamps_untrusted_size_hint_and_reads_multi_chunk_payload() {
    let payload = vec![b'a'; FALLIBLE_READ_CHUNK_BYTES * 2 + 123];
    let mut cursor = std::io::Cursor::new(payload.as_slice());
    // A forged or sparse u64::MAX hint must never panic or OOM-abort.
    let read = read_all_fallible(&mut cursor, u64::MAX).unwrap();
    assert_eq!(read, payload);
}

#[test]
fn try_alloc_zeroed_and_try_copy_slice_handle_success_and_oom() {
    let buf = try_alloc_zeroed(64, "test bitmap").unwrap();
    assert_eq!(buf.len(), 64);
    assert!(buf.iter().all(|&b| b == 0));

    let err = try_alloc_zeroed(usize::MAX, "oversized bitmap").unwrap_err();
    assert!(err.contains("insufficient memory"), "{err}");

    let copied = try_copy_slice(b"rgba-pixels", "test pixels").unwrap();
    assert_eq!(copied, b"rgba-pixels");
}

#[test]
fn open_regular_file_nofollow_reads_regular_files_and_rejects_directories_and_symlinks() {
    let dir = tmp("nofollow");
    let real = dir.join("real.png");
    fs::write(&real, b"hello").unwrap();

    let (mut file, meta) = open_regular_file_nofollow(&real).unwrap();
    assert_eq!(meta.len(), 5);
    let bytes = read_all_fallible(&mut file, meta.len()).unwrap();
    assert_eq!(bytes, b"hello");

    // Directories are never regular files.
    assert!(open_regular_file_nofollow(&dir).is_err());

    let link = dir.join("link.png");
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(&real, &link).unwrap();
        assert!(open_regular_file_nofollow(&link).is_err());
    }
    #[cfg(windows)]
    {
        if std::os::windows::fs::symlink_file(&real, &link).is_ok() {
            let err = open_regular_file_nofollow(&link).unwrap_err();
            assert_eq!(err.kind(), std::io::ErrorKind::InvalidInput);
        }
    }

    fs::remove_dir_all(dir).ok();
}

#[test]
fn open_regular_file_write_nofollow_writes_appends_truncates_and_rejects_symlinks() {
    use std::io::Write;

    let dir = tmp("write-nofollow");
    let target = dir.join("checkpoint.part");

    #[cfg(windows)]
    let assert_tag_query_allowed = |file: &std::fs::File| {
        use std::os::windows::io::AsRawHandle;
        use windows::Win32::Foundation::HANDLE;
        use windows::Win32::Storage::FileSystem::{
            FileAttributeTagInfo, GetFileInformationByHandleEx, FILE_ATTRIBUTE_TAG_INFO,
        };
        let mut tag_info = FILE_ATTRIBUTE_TAG_INFO::default();
        unsafe {
            GetFileInformationByHandleEx(
                HANDLE(file.as_raw_handle()),
                FileAttributeTagInfo,
                (&mut tag_info as *mut FILE_ATTRIBUTE_TAG_INFO).cast(),
                std::mem::size_of::<FILE_ATTRIBUTE_TAG_INFO>() as u32,
            )
        }
        .expect("write handle must allow FileAttributeTagInfo queries");
    };

    let mut created = open_regular_file_write_nofollow(&target, false).unwrap();
    #[cfg(windows)]
    assert_tag_query_allowed(&created);
    created.write_all(b"hello").unwrap();
    drop(created);
    assert_eq!(fs::read(&target).unwrap(), b"hello");

    let mut appended = open_regular_file_write_nofollow(&target, true).unwrap();
    #[cfg(windows)]
    assert_tag_query_allowed(&appended);
    appended.write_all(b"-world").unwrap();
    drop(appended);
    assert_eq!(fs::read(&target).unwrap(), b"hello-world");

    let mut truncated = open_regular_file_write_nofollow(&target, false).unwrap();
    #[cfg(windows)]
    assert_tag_query_allowed(&truncated);
    truncated.write_all(b"fresh").unwrap();
    drop(truncated);
    assert_eq!(fs::read(&target).unwrap(), b"fresh");

    assert!(open_regular_file_write_nofollow(&dir, false).is_err());
    assert!(open_regular_file_write_nofollow(&dir, true).is_err());

    let link = dir.join("link.part");
    let dangling_target = dir.join("does-not-exist.part");
    let dangling = dir.join("dangling.part");
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(&target, &link).unwrap();
        assert!(open_regular_file_write_nofollow(&link, false).is_err());
        assert!(open_regular_file_write_nofollow(&link, true).is_err());
        assert_eq!(fs::read(&target).unwrap(), b"fresh");

        std::os::unix::fs::symlink(&dangling_target, &dangling).unwrap();
        assert!(open_regular_file_write_nofollow(&dangling, false).is_err());
        assert!(!dangling_target.exists());
    }
    #[cfg(windows)]
    {
        if std::os::windows::fs::symlink_file(&target, &link).is_ok() {
            assert_eq!(
                open_regular_file_write_nofollow(&link, false)
                    .unwrap_err()
                    .kind(),
                std::io::ErrorKind::InvalidInput
            );
            assert_eq!(
                open_regular_file_write_nofollow(&link, true)
                    .unwrap_err()
                    .kind(),
                std::io::ErrorKind::InvalidInput
            );
            assert_eq!(fs::read(&target).unwrap(), b"fresh");
        }
        if std::os::windows::fs::symlink_file(&dangling_target, &dangling).is_ok() {
            assert_eq!(
                open_regular_file_write_nofollow(&dangling, false)
                    .unwrap_err()
                    .kind(),
                std::io::ErrorKind::InvalidInput
            );
            assert!(!dangling_target.exists());
        }
    }

    fs::remove_dir_all(dir).ok();
}
