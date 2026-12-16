//! Narrow file commands for the two paths the frontend legitimately moves
//! outside the document pipeline: custom CSS in, exported HTML out.
//!
//! The previous `read_file`/`write_file` pair accepted any absolute path, so a
//! compromised webview could read (`~/.ssh/id_rsa`) or atomically replace any
//! file the user could write. Each command now pins the extension, the shape,
//! the size cap, and the per-window grant the native picker recorded.

use std::io::{Read, Write};
use std::path::{Component, Path, PathBuf};

/// Custom CSS is a stylesheet, not a data channel: 1 MiB is far beyond any
/// hand-written theme.
pub const MAX_CUSTOM_CSS_BYTES: u64 = 1024 * 1024;

const CSS_EXTENSION: &str = "css";
const HTML_EXTENSIONS: [&str; 2] = ["html", "htm"];
const MAX_INITIAL_READ_CAPACITY_BYTES: usize = 16 * 1024 * 1024;
const FALLIBLE_READ_CHUNK_BYTES: usize = 64 * 1024;

/// Reads `reader` to EOF using fallible allocations (`try_reserve`) so a huge,
/// sparse, or corrupted file under memory pressure returns `ErrorKind::OutOfMemory`
/// instead of aborting the process. Initial preallocation is capped at 16 MiB
/// regardless of `size_hint`.
pub(crate) fn read_all_fallible<R: Read>(
    reader: &mut R,
    size_hint: u64,
) -> std::io::Result<Vec<u8>> {
    let initial_cap = usize::try_from(size_hint)
        .unwrap_or(MAX_INITIAL_READ_CAPACITY_BYTES)
        .min(MAX_INITIAL_READ_CAPACITY_BYTES);
    let mut bytes = Vec::new();
    bytes.try_reserve_exact(initial_cap).map_err(|error| {
        std::io::Error::new(
            std::io::ErrorKind::OutOfMemory,
            format!("failed to reserve {initial_cap} bytes for file read: {error}"),
        )
    })?;

    let mut chunk = [0u8; FALLIBLE_READ_CHUNK_BYTES];
    loop {
        match reader.read(&mut chunk) {
            Ok(0) => return Ok(bytes),
            Ok(n) => {
                bytes.try_reserve(n).map_err(|error| {
                    std::io::Error::new(
                        std::io::ErrorKind::OutOfMemory,
                        format!("failed to grow read buffer by {n} bytes: {error}"),
                    )
                })?;
                bytes.extend_from_slice(&chunk[..n]);
            }
            Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(error) => return Err(error),
        }
    }
}

/// Allocates a zero-filled `Vec<u8>` fallibly so large export bitmaps return a
/// typed error under memory pressure instead of aborting the process.
#[cfg(any(target_os = "macos", test))]
pub(crate) fn try_alloc_zeroed(len: usize, label: &str) -> Result<Vec<u8>, String> {
    let mut buf = Vec::new();
    buf.try_reserve_exact(len)
        .map_err(|error| format!("insufficient memory for {label} ({len} bytes): {error}"))?;
    buf.resize(len, 0);
    Ok(buf)
}

/// Copies `slice` into an owned `Vec<u8>` using fallible reservation so large
/// snapshot pixel buffers never trigger an allocator abort on OOM.
#[cfg(any(target_os = "linux", test))]
pub(crate) fn try_copy_slice(slice: &[u8], label: &str) -> Result<Vec<u8>, String> {
    let mut buf = Vec::new();
    buf.try_reserve_exact(slice.len()).map_err(|error| {
        format!(
            "insufficient memory for {label} ({} bytes): {error}",
            slice.len()
        )
    })?;
    buf.extend_from_slice(slice);
    Ok(buf)
}

#[tauri::command]
pub async fn read_custom_css(window: tauri::WebviewWindow, path: String) -> Result<String, String> {
    let label = window.label().to_string();
    tauri::async_runtime::spawn_blocking(move || read_custom_css_authorized(&label, &path))
        .await
        .map_err(|error| format!("read task failed: {error}"))?
}

/// Authorization gate plus shape checks, split out so the whole body is testable
/// without a live webview. Only a path this window picked in the native CSS
/// dialog (or already persisted in settings) may be read.
pub(crate) fn read_custom_css_authorized(window_label: &str, path: &str) -> Result<String, String> {
    let target = Path::new(path);
    validate_target(target)?;
    crate::auth_scope::assert_custom_css_authorized(Some(window_label), target)?;
    read_custom_css_impl(path)
}

/// Opens `path` only if it is a regular file, without blocking on POSIX FIFOs.
///
/// A plain `File::open` on a writerless named pipe (`mkfifo`) blocks forever
/// inside `open(2)` before `file.metadata()` can run, whereas checking
/// `fs::metadata` before `File::open` has a swap window. Opening with
/// `O_NONBLOCK` on Unix returns immediately, `fstat` validates the open fd, and
/// `fcntl` clears `O_NONBLOCK` before returning the handle to callers.
pub(crate) fn open_regular_file(
    path: &Path,
) -> std::io::Result<(std::fs::File, std::fs::Metadata)> {
    #[cfg(unix)]
    {
        use std::os::fd::AsRawFd;
        use std::os::unix::fs::OpenOptionsExt;

        let file = std::fs::OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_NONBLOCK)
            .open(path)?;
        let metadata = file.metadata()?;
        if !metadata.is_file() {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidInput,
                "path is not a regular file",
            ));
        }
        // Clear O_NONBLOCK on the verified regular-file descriptor.
        let fd = file.as_raw_fd();
        let flags = unsafe { libc::fcntl(fd, libc::F_GETFL) };
        if flags >= 0 {
            let _ = unsafe { libc::fcntl(fd, libc::F_SETFL, flags & !libc::O_NONBLOCK) };
        }
        Ok((file, metadata))
    }
    #[cfg(not(unix))]
    {
        let pre = std::fs::metadata(path)?;
        if !pre.is_file() {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidInput,
                "path is not a regular file",
            ));
        }
        let file = std::fs::File::open(path)?;
        let metadata = file.metadata()?;
        if !metadata.is_file() {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidInput,
                "path is not a regular file",
            ));
        }
        Ok((file, metadata))
    }
}

fn read_custom_css_impl(path: &str) -> Result<String, String> {
    let target = Path::new(path);
    validate_target(target)?;
    if !has_extension(target, &[CSS_EXTENSION]) {
        return Err("custom CSS must use a .css extension".into());
    }
    // `theme.css` can be a symlink to any file on disk (`~/.ssh/id_rsa`), so the
    // name proves nothing. Resolve first, apply every check — extension,
    // regular file, size cap — to the resolved path, and read through the open
    // handle so a swap between validation and open cannot win the race.
    let canonical = std::fs::canonicalize(target).map_err(|e| e.to_string())?;
    if !has_extension(&canonical, &[CSS_EXTENSION]) {
        return Err("custom CSS target must use a .css extension".into());
    }
    let (file, metadata) = open_regular_file(&canonical).map_err(|e| {
        if e.kind() == std::io::ErrorKind::InvalidInput {
            "custom CSS path is not a regular file".to_string()
        } else {
            e.to_string()
        }
    })?;
    if metadata.len() > MAX_CUSTOM_CSS_BYTES {
        return Err(format!(
            "custom CSS exceeds the {} byte size limit",
            MAX_CUSTOM_CSS_BYTES
        ));
    }
    let mut contents = String::new();
    file.take(MAX_CUSTOM_CSS_BYTES + 1)
        .read_to_string(&mut contents)
        .map_err(|e| e.to_string())?;
    if contents.len() as u64 > MAX_CUSTOM_CSS_BYTES {
        return Err(format!(
            "custom CSS exceeds the {} byte size limit",
            MAX_CUSTOM_CSS_BYTES
        ));
    }
    Ok(contents)
}

#[tauri::command]
pub async fn write_exported_html(
    window: tauri::WebviewWindow,
    path: String,
    contents: String,
) -> Result<(), String> {
    let label = window.label().to_string();
    tauri::async_runtime::spawn_blocking(move || {
        write_exported_html_authorized(&label, &path, contents)
    })
    .await
    .map_err(|error| format!("write task failed: {error}"))?
}

/// Authorization gate for the HTML export write: the destination must be a path
/// this window picked in the native export dialog.
pub(crate) fn write_exported_html_authorized(
    window_label: &str,
    path: &str,
    contents: String,
) -> Result<(), String> {
    let target = Path::new(path);
    validate_target(target)?;
    crate::auth_scope::assert_export_target_authorized(Some(window_label), target)?;
    write_exported_html_impl(path, contents)
}

fn write_exported_html_impl(path: &str, contents: String) -> Result<(), String> {
    let target = Path::new(path);
    validate_target(target)?;
    if !has_extension(target, &HTML_EXTENSIONS) {
        // Never guess an extension: a stray extension would make the file open
        // in an unrelated handler on every platform.
        return Err("exported HTML must use a .html or .htm extension".into());
    }
    // `atomic_write` renames onto the target, so a pre-existing symlink would
    // overwrite whatever it points at instead of creating the export. An export
    // target is always a fresh file, never a link.
    if let Ok(existing) = std::fs::symlink_metadata(target) {
        if existing.file_type().is_symlink() {
            return Err("exported HTML path must not be a symlink".into());
        }
        if existing.is_dir() {
            return Err("exported HTML path is a directory".into());
        }
    }
    if contents.len() > crate::export::MAX_EXPORT_HTML_BYTES {
        return Err(format!(
            "export HTML exceeds the {} byte size limit",
            crate::export::MAX_EXPORT_HTML_BYTES
        ));
    }
    // `atomic_write` stages its temp file inside the parent, so a missing
    // directory must fail before anything is created.
    if !target.parent().is_some_and(Path::is_dir) {
        return Err("exported HTML directory does not exist".into());
    }
    crate::atomic_write(target, contents.as_bytes())
}

/// Absolute path with no `.`/`..` components: the dialogs return exactly that,
/// so anything else is a caller bug or an injection attempt.
pub(crate) fn validate_target(target: &Path) -> Result<(), String> {
    if !target.is_absolute() {
        return Err("path must be absolute".into());
    }
    if target
        .components()
        .any(|component| matches!(component, Component::ParentDir | Component::CurDir))
    {
        return Err("path must not contain traversal".into());
    }
    Ok(())
}

pub(crate) fn has_extension(target: &Path, allowed: &[&str]) -> bool {
    target
        .extension()
        .and_then(|extension| extension.to_str())
        .is_some_and(|extension| {
            allowed
                .iter()
                .any(|allowed| extension.eq_ignore_ascii_case(allowed))
        })
}

#[derive(Copy, Clone, Eq, PartialEq)]
enum WriteDurability {
    Durable,
    Disposable,
}

fn atomic_write_impl(
    path: &Path,
    slices: &[&[u8]],
    durability: WriteDurability,
) -> Result<(), String> {
    let parent = match path.parent() {
        Some(parent) if !parent.as_os_str().is_empty() => parent,
        _ => Path::new("."),
    };
    let mut temporary = tempfile::NamedTempFile::new_in(parent)
        .map_err(|e| format!("failed to create temporary file: {e}"))?;
    for slice in slices {
        temporary
            .as_file_mut()
            .write_all(slice)
            .map_err(|e| format!("failed to write temporary file: {e}"))?;
    }
    temporary
        .flush()
        .map_err(|e| format!("failed to flush temporary file: {e}"))?;
    if durability == WriteDurability::Durable {
        temporary
            .as_file()
            .sync_all()
            .map_err(|e| format!("failed to sync temporary file: {e}"))?;
    }
    replace_existing(temporary, path)
        .map_err(|e| format!("failed to atomically replace destination: {e}"))?;
    if durability == WriteDurability::Durable {
        // Durability (RUST-06): the rename is only durable once the parent directory
        // entry is on disk. Best effort — a failure here must never fail a write
        // that already landed, and Windows cannot open the directory at all.
        #[cfg(not(windows))]
        if let Ok(directory) = std::fs::File::open(parent) {
            let _ = directory.sync_all();
        }
    }
    Ok(())
}

/// Writes `bytes` through a sibling tempfile and a rename, so a crash can never
/// leave a half-written document behind. `crate::atomic_write` still resolves.
pub(crate) fn atomic_write(path: &Path, bytes: &[u8]) -> Result<(), String> {
    atomic_write_slices(path, &[bytes])
}

/// Durable multi-slice atomic write without intermediate concatenation copies.
pub(crate) fn atomic_write_slices(path: &Path, slices: &[&[u8]]) -> Result<(), String> {
    atomic_write_impl(path, slices, WriteDurability::Durable)
}

/// Atomic write for disposable caches that self-heal on power loss.
/// Guarantees non-torn cross-window reads via temp-file + rename while omitting
/// expensive `sync_all()` barriers.
pub(crate) fn atomic_write_disposable(path: &Path, bytes: &[u8]) -> Result<(), String> {
    atomic_write_impl(path, &[bytes], WriteDurability::Disposable)
}

/// Returns io::Error (not a String) so callers that classify by `ErrorKind` —
/// e.g. save.rs mapping PermissionDenied to the recovery UI — keep the
/// persist-stage kind. `atomic_write` converts for the user.
pub(crate) fn replace_existing(
    temporary: tempfile::NamedTempFile,
    path: &Path,
) -> Result<(), std::io::Error> {
    match temporary.persist(path) {
        Ok(_) => Ok(()),
        Err(first) => {
            if !cfg!(windows) {
                return Err(first.error);
            }
            // Never rename an existing directory into a backup sibling: the
            // Windows fallback is strictly for regular files held open by an
            // indexer or antivirus scanner.
            if std::fs::symlink_metadata(path)
                .map(|meta| meta.is_dir())
                .unwrap_or(false)
            {
                return Err(first.error);
            }
            // Windows can refuse to rename over a destination another handle
            // holds (indexer, antivirus); retry via a backup rename so the write
            // still lands, restoring the original if the retry fails. The backup
            // is a unique sibling (pid + nanos) so targets differing only by
            // extension never share one name.
            let backup = save_backup_path(path);
            if let Err(rename_error) = std::fs::rename(path, &backup) {
                return Err(std::io::Error::other(format!(
                    "failed to atomically replace destination: {} (backup rename failed: {})",
                    first.error, rename_error
                )));
            }
            match first.file.persist(path) {
                Ok(_) => {
                    let _ = std::fs::remove_file(&backup);
                    Ok(())
                }
                Err(retry) => {
                    let _ = std::fs::rename(&backup, path);
                    Err(retry.error)
                }
            }
        }
    }
}

pub(crate) fn save_backup_path(path: &Path) -> PathBuf {
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let name = path.file_name().and_then(|n| n.to_str()).unwrap_or("doc");
    // The embedded document name lets `temp_sweep` recognise a backup that is
    // the last copy of a file a crash left mid-rename.
    let stamp = format!(".{}-{}", std::process::id(), nanos);
    path.with_file_name(format!("{stamp}.{name}.omd-save-backup"))
}

#[cfg(test)]
mod tests {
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
}
