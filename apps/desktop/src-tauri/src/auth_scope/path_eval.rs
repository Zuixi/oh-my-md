//! Pure path validation, canonicalization, and root-containment rules.

use std::ffi::OsString;
use std::path::{Component, Path, PathBuf};

/// What a recursive root grant may reach: never `Cargo.toml`, scripts, or bins.
const MARKDOWN_EXTENSIONS: [&str; 3] = ["md", "markdown", "mdx"];

/// Rejects `.`/`..` before any filesystem call: `canonicalize` alone resolves
/// `/docs/../etc` to `/etc`.
pub(crate) fn reject_traversal(path: &Path) -> Result<(), String> {
    if path
        .components()
        .any(|component| matches!(component, Component::ParentDir))
    {
        return Err("path must not contain traversal".into());
    }
    Ok(())
}

/// Absolute path without traversal components (workspace roots, assets).
/// `Path::components` folds away `.`, so a raw segment scan is needed.
pub(crate) fn absolute_path(path: &Path) -> Result<(), String> {
    let has_dot_segment = path
        .as_os_str()
        .to_string_lossy()
        .split(std::path::is_separator)
        .any(|segment| segment == "." || segment == "..");
    if !path.is_absolute()
        || has_dot_segment
        || path
            .components()
            .any(|component| matches!(component, Component::ParentDir))
    {
        return Err("path must be an absolute path without traversal".into());
    }
    Ok(())
}

pub(crate) fn canonical_directory(path: &Path) -> Result<PathBuf, String> {
    reject_traversal(path)?;
    let directory = std::fs::canonicalize(path).map_err(|e| e.to_string())?;
    if !directory.is_dir() {
        return Err("path is not a directory".into());
    }
    Ok(directory)
}

/// Canonical parent plus the final name. The name is not canonicalized: it may
/// legitimately not exist yet (create/rename/save-as).
pub(crate) fn canonical_parent_and_name(
    path: &Path,
) -> Result<(PathBuf, &std::ffi::OsStr), String> {
    reject_traversal(path)?;
    let name = path
        .file_name()
        .ok_or_else(|| "path must include a file or directory name".to_string())?;
    let parent = path
        .parent()
        .ok_or_else(|| "path must include a parent directory".to_string())?;
    Ok((canonical_directory(parent)?, name))
}

/// `canonical parent + name`: a symlinked document matches both through its
/// link node and through its resolved target.
pub(super) fn lexical_path(path: &Path) -> Option<PathBuf> {
    let (parent, name) = canonical_parent_and_name(path).ok()?;
    Some(parent.join(name))
}

pub(super) fn file_grant_keys(file: &Path) -> Vec<PathBuf> {
    let mut keys = Vec::with_capacity(2);
    if let Ok(resolved) = resolve_canonical_with_missing_tail(file) {
        keys.push(resolved);
    } else {
        keys.push(PathBuf::from(display_path_string(file)));
    }
    if let Some(lexical) = lexical_path(file) {
        if !keys.contains(&lexical) {
            keys.push(lexical);
        }
    }
    keys
}

/// The path forms one document can be granted under: its canonical form and,
/// for a symlinked node, the link itself. A path that cannot be resolved falls
/// back to its literal form, so an unclassifiable path is still matchable
/// rather than silently losing its read-only verdict.
pub(super) fn access_mode_keys(file: &Path) -> Vec<PathBuf> {
    let mut keys = Vec::with_capacity(2);
    match resolve_canonical_with_missing_tail(file) {
        Ok(resolved) => keys.push(resolved),
        Err(_) => keys.push(file.to_path_buf()),
    }
    if let Some(lexical) = lexical_path(file) {
        keys.push(lexical);
    }
    keys
}

pub(super) fn paths_match_simplified(a: &str, b: &str) -> bool {
    if cfg!(windows) {
        a.to_lowercase() == b.to_lowercase()
    } else {
        a == b
    }
}

/// Canonical form that tolerates a path which does not exist (yet).
///
/// A save-as/export target has no inode, and a document whose folder was deleted
/// while its tab is open must still resolve to *itself* so the read answers
/// `Missing` instead of `PermissionDenied`. Canonicalizing the deepest existing
/// ancestor and re-appending the missing tail serves both, and keeps symlink and
/// macOS `/private/var` aliases aligned with what a later save reports back.
pub(crate) fn resolve_canonical_with_missing_tail(path: &Path) -> Result<PathBuf, String> {
    reject_traversal(path)?;
    absolute_path(path)?;
    if let Ok(resolved) = std::fs::canonicalize(path) {
        return Ok(resolved);
    }
    for ancestor in path.ancestors() {
        let Ok(existing) = std::fs::canonicalize(ancestor) else {
            continue;
        };
        if !existing.is_dir() {
            continue;
        }
        let tail = path
            .strip_prefix(ancestor)
            .map_err(|error| error.to_string())?;
        return Ok(existing.join(tail));
    }
    Err("path has no resolvable ancestor directory".into())
}

pub(crate) fn has_markdown_extension(path: &Path) -> bool {
    path.extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| {
            MARKDOWN_EXTENSIONS
                .iter()
                .any(|allowed| ext.eq_ignore_ascii_case(allowed))
        })
}

/// Maximum UTF-16 code units in a classic non-verbatim Win32 path (`MAX_PATH - 1`).
#[cfg(any(windows, test))]
const WIN32_SAFE_PATH_UTF16_MAX: usize = 259;

/// `allow_workspace_dir` root: absolute, no traversal, existing directory.
pub(crate) fn workspace_directory(path: &Path) -> Result<PathBuf, String> {
    absolute_path(path)
        .map_err(|_| "workspace path must be an absolute path without traversal".to_string())?;
    std::fs::canonicalize(path).map_err(|e| format!("failed to resolve workspace directory: {e}"))
}

/// Directory the asset protocol needs in scope: the canonical parent.
pub(crate) fn document_directory_for_assets(document_path: &Path) -> Result<PathBuf, String> {
    absolute_path(document_path)
        .map_err(|_| "document path must be an absolute path without traversal".to_string())?;
    let parent = document_path
        .parent()
        .ok_or_else(|| "document path must have a parent directory".to_string())?;
    std::fs::canonicalize(parent).map_err(|e| format!("failed to resolve document directory: {e}"))
}

/// Matches a two-byte Windows drive segment such as `"C:"`.
pub(crate) fn is_windows_drive_segment(segment: &str) -> bool {
    let bytes = segment.as_bytes();
    bytes.len() == 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':'
}

/// Matches a Windows drive-rooted path (`C:/...` or `C:\...`), which must not
/// be misclassified as a URI scheme.
pub(crate) fn is_windows_drive_path(raw: &str) -> bool {
    let bytes = raw.as_bytes();
    bytes.len() >= 3
        && bytes[0].is_ascii_alphabetic()
        && bytes[1] == b':'
        && matches!(bytes[2], b'/' | b'\\')
}

/// Matches RFC 3986 `scheme:` prefixes (`http:`, `https:`, `data:`,
/// `javascript:`, `file:`, etc.) before any path separator, excluding Windows
/// drive paths (`C:/...`, `C:\...`).
pub(crate) fn has_uri_scheme(raw: &str) -> bool {
    if is_windows_drive_path(raw) {
        return false;
    }
    let first_sep = raw.find(['/', '\\']).unwrap_or(raw.len());
    let Some((scheme, _)) = raw[..first_sep].split_once(':') else {
        return false;
    };
    let mut bytes = scheme.bytes();
    let Some(first) = bytes.next() else {
        return false;
    };
    first.is_ascii_alphabetic()
        && bytes.all(|b| b.is_ascii_alphanumeric() || matches!(b, b'+' | b'-' | b'.'))
}

/// Verifies that `segment` parses as a single `Component::Normal` entry.
pub(crate) fn is_single_normal_component(segment: &str) -> bool {
    let mut comps = Path::new(segment).components();
    matches!(comps.next(), Some(Component::Normal(_))) && comps.next().is_none()
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum SegmentDecodeError {
    MalformedOrNul,
    ForbiddenChar,
}

/// Single-pass percent-decoder for one `/` path segment from Markdown `src` or
/// `href`, rejecting NUL bytes, `%2F` slash smuggling, and (on Windows) `%5C`
/// backslash smuggling or NTFS ADS `:` colons.
pub(crate) fn decode_markdown_segment_once(
    raw_seg: &str,
    allow_win_drive: bool,
) -> Result<String, SegmentDecodeError> {
    let decoded = percent_encoding::percent_decode_str(raw_seg)
        .decode_utf8()
        .map_err(|_| SegmentDecodeError::MalformedOrNul)?;
    if decoded.contains('\0') {
        return Err(SegmentDecodeError::MalformedOrNul);
    }
    if decoded.contains('/') {
        return Err(SegmentDecodeError::ForbiddenChar);
    }
    if cfg!(windows) {
        if decoded.contains('\\') {
            return Err(SegmentDecodeError::ForbiddenChar);
        }
        if decoded.contains(':') && !(allow_win_drive && is_windows_drive_segment(&decoded)) {
            return Err(SegmentDecodeError::ForbiddenChar);
        }
    }
    Ok(decoded.into_owned())
}

/// Simplifies a safe Windows verbatim UNC path (`\\?\UNC\server\share\...`) to
/// standard UNC (`\\server\share\...`), matching frontend `plainPath()`.
/// Keeps the verbatim prefix when the path exceeds Win32 length limits, has
/// trailing dots/spaces, traversal segments, forward slashes, or reserved Win32
/// device stems (`CON`, `NUL`, `COM1`, `LPT1`, etc.).
#[cfg(any(windows, test))]
pub(crate) fn simplify_windows_verbatim_unc(raw: &str) -> Option<String> {
    let rest = raw.strip_prefix(r"\\?\UNC\")?;
    if rest.contains('/') || rest.bytes().any(|b| b < 0x20) {
        return None;
    }
    let candidate = format!(r"\\{rest}");
    if candidate.encode_utf16().count() > WIN32_SAFE_PATH_UTF16_MAX {
        return None;
    }
    let parts: Vec<&str> = rest.split('\\').collect();
    if parts.len() < 2 || parts[0].is_empty() || parts[1].is_empty() {
        return None;
    }
    for (idx, part) in parts.iter().enumerate() {
        if part.is_empty() {
            // Allow at most a single trailing backslash on `\\server\share\`.
            if idx + 1 == parts.len() && parts.len() == 3 {
                continue;
            }
            return None;
        }
        if *part == "." || *part == ".." || part.ends_with(' ') || part.ends_with('.') {
            return None;
        }
        if idx >= 2 && is_windows_reserved_stem(part) {
            return None;
        }
    }
    Some(candidate)
}

pub(crate) fn is_windows_reserved_stem(segment: &str) -> bool {
    let stem = segment
        .split('.')
        .next()
        .unwrap_or(segment)
        .trim_end_matches(' ');
    let upper = stem.to_uppercase();
    matches!(
        upper.as_str(),
        "CON"
            | "PRN"
            | "AUX"
            | "NUL"
            | "CONIN$"
            | "CONOUT$"
            | "COM1"
            | "COM2"
            | "COM3"
            | "COM4"
            | "COM5"
            | "COM6"
            | "COM7"
            | "COM8"
            | "COM9"
            | "COM\u{00B9}"
            | "COM\u{00B2}"
            | "COM\u{00B3}"
            | "LPT1"
            | "LPT2"
            | "LPT3"
            | "LPT4"
            | "LPT5"
            | "LPT6"
            | "LPT7"
            | "LPT8"
            | "LPT9"
            | "LPT\u{00B9}"
            | "LPT\u{00B2}"
            | "LPT\u{00B3}"
    )
}

/// Converts a filesystem path to a user-facing UTF-8 string without Windows
/// `\\?\` or safe `\\?\UNC\` verbatim prefixes.
pub(crate) fn display_path_string(path: &Path) -> String {
    let simplified = dunce::simplified(path).to_string_lossy().into_owned();
    #[cfg(windows)]
    if let Some(unc) = simplify_windows_verbatim_unc(&simplified) {
        return unc;
    }
    simplified
}

/// Normalizes a raw path string for IPC return values and persisted state,
/// preserving an empty string as-is.
pub(crate) fn simplify_path_str(raw: &str) -> String {
    if raw.is_empty() {
        String::new()
    } else {
        display_path_string(Path::new(raw))
    }
}

#[cfg(windows)]
fn os_str_eq_ignore_case(a: &std::ffi::OsStr, b: &std::ffi::OsStr) -> bool {
    if let (Some(sa), Some(sb)) = (a.to_str(), b.to_str()) {
        if sa.is_ascii() && sb.is_ascii() {
            return sa.eq_ignore_ascii_case(sb);
        }
    }
    a.to_string_lossy().to_lowercase() == b.to_string_lossy().to_lowercase()
}

#[cfg(windows)]
fn prefix_matches(a: std::path::Prefix<'_>, b: std::path::Prefix<'_>) -> bool {
    use std::path::Prefix;

    match (a, b) {
        (
            Prefix::VerbatimDisk(d1) | Prefix::Disk(d1),
            Prefix::VerbatimDisk(d2) | Prefix::Disk(d2),
        ) => d1.eq_ignore_ascii_case(&d2),
        (
            Prefix::VerbatimUNC(s1, sh1) | Prefix::UNC(s1, sh1),
            Prefix::VerbatimUNC(s2, sh2) | Prefix::UNC(s2, sh2),
        ) => os_str_eq_ignore_case(s1, s2) && os_str_eq_ignore_case(sh1, sh2),
        (Prefix::Verbatim(s1), Prefix::Verbatim(s2))
        | (Prefix::DeviceNS(s1), Prefix::DeviceNS(s2)) => os_str_eq_ignore_case(s1, s2),
        _ => a == b,
    }
}

/// Pure-memory component-wise `strip_prefix` (zero filesystem syscalls).
/// Matches Windows drive and UNC prefixes across verbatim (`\\?\`) and plain
/// forms case-insensitively.
pub(crate) fn strip_prefix_components<'a>(path: &'a Path, root: &Path) -> Option<&'a Path> {
    let mut path_components = path.components();
    for root_component in root.components() {
        let path_component = path_components.next()?;
        #[cfg(windows)]
        let matched = match (path_component, root_component) {
            (Component::Prefix(pa), Component::Prefix(pb)) => prefix_matches(pa.kind(), pb.kind()),
            (Component::Normal(na), Component::Normal(nb)) => os_str_eq_ignore_case(na, nb),
            _ => path_component == root_component,
        };
        #[cfg(not(windows))]
        let matched = path_component == root_component;
        if !matched {
            return None;
        }
    }
    Some(path_components.as_path())
}

/// Checks in pure memory whether `relative` contains only visible `Normal`
/// components (no `.`-prefixed names, no `..`, no root/prefix resets).
pub(crate) fn has_strictly_visible_normal_components(relative: &Path) -> bool {
    relative.components().all(|component| match component {
        Component::Normal(seg) => !seg.to_string_lossy().starts_with('.'),
        _ => false,
    })
}

/// Whether every component of a root-relative path is visible. Dotfiles and
/// dot-directories are never reached through a recursive grant.
pub(crate) fn has_visible_components(relative: &Path) -> bool {
    !relative
        .components()
        .any(|component| component.as_os_str().to_string_lossy().starts_with('.'))
}

/// A root is recursive, so it refuses hidden paths (`.ssh/id_rsa`) and non-Markdown.
pub(super) fn root_grants(root: &Path, target: &Path) -> bool {
    let Ok(relative) = target.strip_prefix(root) else {
        return false;
    };
    !relative.as_os_str().is_empty()
        && has_visible_components(relative)
        && has_markdown_extension(target)
}

pub(super) fn parent_and_name(target: &Path) -> Result<(PathBuf, OsString), String> {
    let name = target
        .file_name()
        .ok_or_else(|| "path must include a file name".to_string())?
        .to_os_string();
    let parent = target
        .parent()
        .ok_or_else(|| "path must include a parent directory".to_string())?
        .to_path_buf();
    Ok((parent, name))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn absolute_path_rejects_dot_segments_with_any_platform_separator() {
        let base = std::env::temp_dir();
        assert!(absolute_path(&base.join("notes")).is_ok());
        assert!(absolute_path(&base.join(".").join("notes")).is_err());
        assert!(absolute_path(&base.join("..").join("notes")).is_err());

        let base_forward = base.to_string_lossy().replace('\\', "/");
        let trimmed = base_forward.trim_end_matches('/');
        assert!(absolute_path(Path::new(&format!("{trimmed}/notes/doc.md"))).is_ok());
        assert!(absolute_path(Path::new(&format!("{trimmed}/notes/./doc.md"))).is_err());
        assert!(absolute_path(Path::new(&format!("{trimmed}/notes/../doc.md"))).is_err());
    }

    #[test]
    fn display_path_string_and_simplify_path_str_strip_verbatim_prefixes() {
        assert_eq!(simplify_path_str(""), "");

        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("note.md");
        std::fs::write(&file, "# ok").unwrap();
        let canonical = std::fs::canonicalize(&file).unwrap();
        let display = display_path_string(&canonical);
        assert!(
            !display.starts_with(r"\\?\"),
            "canonical display path must not leak verbatim prefix: {display}"
        );
        assert_eq!(simplify_path_str(&canonical.to_string_lossy()), display);

        #[cfg(windows)]
        {
            assert_eq!(
                simplify_path_str(r"\\?\C:\Users\Dev\Notes\OTA升级.md"),
                r"C:\Users\Dev\Notes\OTA升级.md"
            );
            assert_eq!(
                simplify_path_str(r"\\?\UNC\filesrv\team\Notes\OTA升级.md"),
                r"\\filesrv\team\Notes\OTA升级.md"
            );
            // Reserved Win32 device stems keep their verbatim prefix safely.
            assert_eq!(simplify_path_str(r"\\?\C:\CON.md"), r"\\?\C:\CON.md");
            assert_eq!(
                simplify_path_str(r"\\?\UNC\filesrv\team\CON.md"),
                r"\\?\UNC\filesrv\team\CON.md"
            );
        }

        // Cross-platform unit coverage of the pure verbatim-UNC simplifier.
        assert_eq!(
            simplify_windows_verbatim_unc(r"\\?\UNC\server\share\docs\guide.md").as_deref(),
            Some(r"\\server\share\docs\guide.md")
        );
        assert!(simplify_windows_verbatim_unc(r"\\?\UNC\server\share\NUL.txt").is_none());
        assert!(simplify_windows_verbatim_unc(r"\\?\UNC\server\share\trailing. ").is_none());
        assert!(simplify_windows_verbatim_unc(r"\\?\UNC\server\share\trailing.").is_none());
        assert!(simplify_windows_verbatim_unc(r"\\?\UNC\server\share\..\escape.md").is_none());
        let long_unc = format!(r"\\?\UNC\server\share\{}.md", "a".repeat(260));
        assert!(simplify_windows_verbatim_unc(&long_unc).is_none());
    }
}
