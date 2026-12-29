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

#[cfg(windows)]
fn is_disallowed_reparse_tag(reparse_tag: u32) -> bool {
    // WinNT `IsReparseTagNameSurrogate(tag)` (`0x2000_0000`) covers NTFS
    // symlinks (`IO_REPARSE_TAG_SYMLINK`), junctions/mount points
    // (`IO_REPARSE_TAG_MOUNT_POINT`), and WSL symlinks (`IO_REPARSE_TAG_LX_SYMLINK`).
    // Also reject AppExecLink and AF_UNIX socket reparse tags.
    const NAME_SURROGATE_BIT: u32 = 0x2000_0000;
    const IO_REPARSE_TAG_APPEXECLINK: u32 = 0x8000_001B;
    const IO_REPARSE_TAG_AF_UNIX: u32 = 0x8000_0023;
    (reparse_tag & NAME_SURROGATE_BIT) != 0
        || reparse_tag == IO_REPARSE_TAG_APPEXECLINK
        || reparse_tag == IO_REPARSE_TAG_AF_UNIX
}

#[cfg(windows)]
fn verify_disk_regular_handle(file: &std::fs::File) -> std::io::Result<bool> {
    use std::os::windows::fs::MetadataExt;
    use std::os::windows::io::AsRawHandle;
    use windows::Win32::Foundation::HANDLE;
    use windows::Win32::Storage::FileSystem::{
        FileAttributeTagInfo, GetFileInformationByHandleEx, GetFileType,
        FILE_ATTRIBUTE_REPARSE_POINT, FILE_ATTRIBUTE_TAG_INFO, FILE_TYPE_DISK,
    };

    let handle = HANDLE(file.as_raw_handle());
    if unsafe { GetFileType(handle) } != FILE_TYPE_DISK {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            "path is not a disk regular file",
        ));
    }
    let metadata = file.metadata()?;
    if (metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT.0) == 0 {
        return Ok(false);
    }
    let mut tag_info = FILE_ATTRIBUTE_TAG_INFO::default();
    unsafe {
        GetFileInformationByHandleEx(
            handle,
            FileAttributeTagInfo,
            (&mut tag_info as *mut FILE_ATTRIBUTE_TAG_INFO).cast(),
            std::mem::size_of::<FILE_ATTRIBUTE_TAG_INFO>() as u32,
        )
    }
    .map_err(|e| std::io::Error::other(format!("reparse tag query failed: {e}")))?;
    if (tag_info.FileAttributes & FILE_ATTRIBUTE_REPARSE_POINT.0) != 0
        && is_disallowed_reparse_tag(tag_info.ReparseTag)
    {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            "symbolic link or reparse point rejected",
        ));
    }
    Ok((tag_info.FileAttributes & FILE_ATTRIBUTE_REPARSE_POINT.0) != 0)
}

pub(crate) fn open_regular_file_nofollow(
    path: &Path,
) -> std::io::Result<(std::fs::File, std::fs::Metadata)> {
    #[cfg(unix)]
    {
        use std::os::fd::AsRawFd;
        use std::os::unix::fs::OpenOptionsExt;

        let file = std::fs::OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_NONBLOCK | libc::O_NOFOLLOW)
            .open(path)?;
        let metadata = file.metadata()?;
        if !metadata.is_file() {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidInput,
                "path is not a regular file",
            ));
        }
        let fd = file.as_raw_fd();
        let flags = unsafe { libc::fcntl(fd, libc::F_GETFL) };
        if flags >= 0 {
            let _ = unsafe { libc::fcntl(fd, libc::F_SETFL, flags & !libc::O_NONBLOCK) };
        }
        Ok((file, metadata))
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        use windows::Win32::Storage::FileSystem::FILE_FLAG_OPEN_REPARSE_POINT;

        let probe = std::fs::OpenOptions::new()
            .read(true)
            .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT.0)
            .open(path)?;
        let has_benign_filter_reparse = verify_disk_regular_handle(&probe)?;
        let file = if has_benign_filter_reparse {
            drop(probe);
            let reopened = std::fs::File::open(path)?;
            let _ = verify_disk_regular_handle(&reopened)?;
            reopened
        } else {
            probe
        };
        let metadata = file.metadata()?;
        if !metadata.is_file() {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidInput,
                "path is not a regular file",
            ));
        }
        Ok((file, metadata))
    }
    #[cfg(not(any(unix, windows)))]
    {
        open_regular_file(path)
    }
}

pub(crate) fn open_regular_file_write_nofollow(
    path: &Path,
    append: bool,
) -> std::io::Result<std::fs::File> {
    #[cfg(unix)]
    {
        use std::os::fd::AsRawFd;
        use std::os::unix::fs::OpenOptionsExt;

        let mut options = std::fs::OpenOptions::new();
        options.custom_flags(libc::O_NONBLOCK | libc::O_NOFOLLOW);
        if append {
            options.append(true);
        } else {
            options.create(true).write(true);
        }
        let file = options.open(path)?;
        if !file.metadata()?.is_file() {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidInput,
                "path is not a regular file",
            ));
        }
        let fd = file.as_raw_fd();
        let flags = unsafe { libc::fcntl(fd, libc::F_GETFL) };
        if flags >= 0 {
            let _ = unsafe { libc::fcntl(fd, libc::F_SETFL, flags & !libc::O_NONBLOCK) };
        }
        if !append {
            file.set_len(0)?;
        }
        Ok(file)
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        use windows::Win32::Storage::FileSystem::{
            FILE_FLAG_OPEN_REPARSE_POINT, FILE_GENERIC_WRITE, FILE_READ_ATTRIBUTES, FILE_WRITE_DATA,
        };

        let write_access = |append_mode: bool| -> u32 {
            if append_mode {
                (FILE_GENERIC_WRITE.0 & !FILE_WRITE_DATA.0) | FILE_READ_ATTRIBUTES.0
            } else {
                FILE_GENERIC_WRITE.0 | FILE_READ_ATTRIBUTES.0
            }
        };

        let open_existing = |append_mode: bool| -> std::io::Result<std::fs::File> {
            let access = write_access(append_mode);
            let probe = std::fs::OpenOptions::new()
                .access_mode(access)
                .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT.0)
                .open(path)?;
            let has_benign_filter_reparse = verify_disk_regular_handle(&probe)?;
            let file = if has_benign_filter_reparse {
                drop(probe);
                let reopened = std::fs::OpenOptions::new().access_mode(access).open(path)?;
                let _ = verify_disk_regular_handle(&reopened)?;
                reopened
            } else {
                probe
            };
            if !file.metadata()?.is_file() {
                return Err(std::io::Error::new(
                    std::io::ErrorKind::InvalidInput,
                    "path is not a regular file",
                ));
            }
            Ok(file)
        };

        if append {
            return open_existing(true);
        }
        match std::fs::OpenOptions::new()
            .write(true)
            .access_mode(write_access(false))
            .create_new(true)
            .open(path)
        {
            Ok(file) => {
                let _ = verify_disk_regular_handle(&file)?;
                if !file.metadata()?.is_file() {
                    return Err(std::io::Error::new(
                        std::io::ErrorKind::InvalidInput,
                        "path is not a regular file",
                    ));
                }
                Ok(file)
            }
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {
                let file = open_existing(false)?;
                file.set_len(0)?;
                Ok(file)
            }
            Err(error) => Err(error),
        }
    }
    #[cfg(not(any(unix, windows)))]
    {
        if let Ok(meta) = std::fs::symlink_metadata(path) {
            if meta.file_type().is_symlink() || !meta.is_file() {
                return Err(std::io::Error::new(
                    std::io::ErrorKind::InvalidInput,
                    "path is not a regular file",
                ));
            }
        }
        let mut options = std::fs::OpenOptions::new();
        if append {
            options.append(true);
        } else {
            options.create(true).write(true).truncate(true);
        }
        let file = options.open(path)?;
        if !file.metadata()?.is_file() {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidInput,
                "path is not a regular file",
            ));
        }
        Ok(file)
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
#[path = "scoped_io_tests.rs"]
mod tests;
