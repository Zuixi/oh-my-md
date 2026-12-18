//! Pre-`canonicalize` Windows UNC reparse-point guard and standalone broad-root bounds.
//!
//! Why pre-`canonicalize` inspection matters on Windows:
//! `std::fs::canonicalize` opens the target without `FILE_FLAG_OPEN_REPARSE_POINT`
//! so the NT kernel follows NTFS symlinks and junctions before returning the final
//! path. If a repository contains a symlink or junction pointing at `\\attacker\share`,
//! calling `canonicalize` first triggers an outbound SMB connection (leaking NTLM
//! hashes) before post-`canonicalize` root containment can reject the target.
//! Inspecting reparse targets locally with `symlink_metadata` + `read_link`
//! (`FSCTL_GET_REPARSE_POINT`) blocks untrusted UNC hops with zero network traffic.

#[cfg(windows)]
use std::path::PathBuf;
use std::path::{Component, Path};

#[cfg(windows)]
const MAX_REPARSE_HOPS: usize = 32;
/// Win32 `IsReparseTagNameSurrogate` bit (`winnt.h`): set on path-redirecting
/// reparse points (symlinks `0xA000_000C`, junctions/mount points `0xA000_0003`),
/// clear on non-redirecting NTFS filter tags (OneDrive Cloud Files `0x9000_xxxx`,
/// WOF compression `0x8000_0017`, NTFS dedup `0x8000_0013`).
#[cfg(windows)]
const REPARSE_TAG_NAME_SURROGATE_BIT: u32 = 0x2000_0000;

/// Returns `true` when `canonical_doc_dir` is a filesystem/drive root (`/`, `C:\`)
/// or `$HOME` — the exact directories `authorize_requested_workspace_dir` refuses
/// to promote to a recursive workspace root.
pub(crate) fn is_broad_standalone_dir_with_home(
    canonical_doc_dir: &Path,
    canonical_home: Option<&Path>,
) -> bool {
    if canonical_doc_dir.parent().is_none() {
        return true;
    }
    canonical_home.is_some_and(|home| paths_equal_platform(canonical_doc_dir, home))
}

fn paths_equal_platform(a: &Path, b: &Path) -> bool {
    super::strip_prefix_components(a, b).is_some_and(|rem| rem.as_os_str().is_empty())
}

/// Checks whether a relative path inside a `Standalone` document directory is
/// permitted. Ordinary project folders allow visible descendants; broad roots
/// (`$HOME` and `/` / `C:\`) allow only direct sibling images (`./dd.png`) and
/// the document's `assets/` subtree (`./assets/pasted.png`).
pub(crate) fn is_allowed_standalone_relative(canonical_doc_dir: &Path, relative: &Path) -> bool {
    let home = dirs::home_dir().and_then(|dir| std::fs::canonicalize(dir).ok());
    is_allowed_standalone_relative_with_home(canonical_doc_dir, relative, home.as_deref())
}

pub(crate) fn is_allowed_standalone_relative_with_home(
    canonical_doc_dir: &Path,
    relative: &Path,
    canonical_home: Option<&Path>,
) -> bool {
    if relative.as_os_str().is_empty() || !super::has_strictly_visible_normal_components(relative) {
        return false;
    }
    if !is_broad_standalone_dir_with_home(canonical_doc_dir, canonical_home) {
        return true;
    }
    let mut comps = relative.components();
    let Some(Component::Normal(first)) = comps.next() else {
        return false;
    };
    if comps.next().is_none() {
        return true;
    }
    first.to_string_lossy().eq_ignore_ascii_case("assets")
}

/// Verifies before `std::fs::canonicalize` that resolving `candidate` does not
/// traverse a symlink or reparse point into an untrusted Windows UNC / device path.
pub(crate) fn reject_untrusted_reparse_to_unc(
    _window_label: &str,
    _base_dir: &Path,
    _candidate: &Path,
) -> Result<(), ()> {
    #[cfg(not(windows))]
    {
        Ok(())
    }
    #[cfg(windows)]
    {
        reject_untrusted_reparse_to_unc_windows(_window_label, _base_dir, _candidate)
    }
}

#[cfg(windows)]
fn is_name_surrogate_reparse_tag(tag: u32) -> bool {
    (tag & REPARSE_TAG_NAME_SURROGATE_BIT) != 0
}

#[cfg(windows)]
fn reparse_tag_for_path(path: &Path) -> Option<u32> {
    use std::os::windows::ffi::OsStrExt;
    use windows::core::PCWSTR;
    use windows::Win32::Storage::FileSystem::{FindClose, FindFirstFileW, WIN32_FIND_DATAW};

    // Strip any trailing separator so `FindFirstFileW` queries the directory
    // entry itself rather than enumerating inside it.
    let mut wide: Vec<u16> = path.as_os_str().encode_wide().collect();
    while wide.last() == Some(&(b'\\' as u16)) || wide.last() == Some(&(b'/' as u16)) {
        wide.pop();
    }
    if wide.is_empty() {
        return None;
    }
    wide.push(0);
    let mut data = WIN32_FIND_DATAW::default();
    // SAFETY: `wide` is NUL-terminated UTF-16 and `data` is valid writable storage;
    // the returned search handle is closed unconditionally before returning.
    let handle = unsafe { FindFirstFileW(PCWSTR(wide.as_ptr()), &mut data) }.ok()?;
    let _ = unsafe { FindClose(handle) };
    Some(data.dwReserved0)
}

#[cfg(windows)]
fn strip_ascii_prefix_ignore_case<'a>(text: &'a str, prefix: &str) -> Option<&'a str> {
    let head = text.get(..prefix.len())?;
    head.eq_ignore_ascii_case(prefix)
        .then(|| &text[prefix.len()..])
}

#[cfg(windows)]
fn normalize_nt_reparse_target(raw: PathBuf) -> Result<PathBuf, ()> {
    let lossy = raw.to_string_lossy();
    if let Some(rest) = strip_ascii_prefix_ignore_case(&lossy, r"\??\UNC\") {
        return Ok(PathBuf::from(format!(r"\\?\UNC\{rest}")));
    }
    if let Some(rest) = strip_ascii_prefix_ignore_case(&lossy, r"\??\") {
        let bytes = rest.as_bytes();
        if bytes.len() >= 3
            && bytes[0].is_ascii_alphabetic()
            && bytes[1] == b':'
            && bytes[2] == b'\\'
        {
            return Ok(PathBuf::from(format!(r"\\?\{rest}")));
        }
        return Err(());
    }
    if lossy.starts_with(r"\\.\")
        || strip_ascii_prefix_ignore_case(&lossy, r"\\?\GLOBALROOT").is_some()
        || strip_ascii_prefix_ignore_case(&lossy, r"\\?\Volume").is_some()
    {
        return Err(());
    }
    Ok(raw)
}

#[cfg(windows)]
fn is_untrusted_unc_or_device(window_label: &str, base_dir: &Path, path: &Path) -> bool {
    use std::path::Prefix;

    let lossy = path.to_string_lossy();
    if lossy.starts_with(r"\??\") || lossy.starts_with(r"\\.\") {
        return true;
    }
    let Some(Component::Prefix(target_prefix)) = path.components().next() else {
        return false;
    };
    let (target_server, target_share) = match target_prefix.kind() {
        Prefix::Disk(_) | Prefix::VerbatimDisk(_) => return false,
        Prefix::UNC(server, share) | Prefix::VerbatimUNC(server, share) => (server, share),
        Prefix::Verbatim(_) | Prefix::DeviceNS(_) => return true,
    };
    if target_server.is_empty() || target_share.is_empty() {
        return true;
    }
    if let Some(Component::Prefix(base_prefix)) = base_dir.components().next() {
        if let Prefix::UNC(bs, bsh) | Prefix::VerbatimUNC(bs, bsh) = base_prefix.kind() {
            if bs
                .to_string_lossy()
                .eq_ignore_ascii_case(&target_server.to_string_lossy())
                && bsh
                    .to_string_lossy()
                    .eq_ignore_ascii_case(&target_share.to_string_lossy())
            {
                return false;
            }
        }
    }
    !super::is_lexically_in_workspace_roots(window_label, path, true)
}

#[cfg(windows)]
fn reject_untrusted_reparse_to_unc_windows(
    window_label: &str,
    base_dir: &Path,
    candidate: &Path,
) -> Result<(), ()> {
    use std::os::windows::fs::MetadataExt;
    use windows::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;

    let mut current = candidate.to_path_buf();
    for _ in 0..=MAX_REPARSE_HOPS {
        if is_untrusted_unc_or_device(window_label, base_dir, &current) {
            return Err(());
        }
        let mut prefix = PathBuf::new();
        let mut redirected: Option<PathBuf> = None;
        let comps: Vec<Component<'_>> = current.components().collect();

        for (idx, comp) in comps.iter().enumerate() {
            prefix.push(comp.as_os_str());
            if matches!(comp, Component::Prefix(_) | Component::RootDir) {
                continue;
            }
            let meta = match std::fs::symlink_metadata(&prefix) {
                Ok(m) => m,
                Err(err)
                    if matches!(
                        err.kind(),
                        std::io::ErrorKind::NotFound | std::io::ErrorKind::NotADirectory
                    ) =>
                {
                    return Ok(());
                }
                Err(_) => return Err(()),
            };
            let has_reparse_attr = (meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT.0) != 0;
            let is_symlink = meta.file_type().is_symlink();
            if !has_reparse_attr && !is_symlink {
                continue;
            }
            if !is_symlink {
                // Non-name-surrogate NTFS reparse points (OneDrive Cloud Files,
                // WOF compression, Dedup) do not redirect path traversal.
                let tag = reparse_tag_for_path(&prefix).ok_or(())?;
                if !is_name_surrogate_reparse_tag(tag) {
                    continue;
                }
            }

            let raw_target = std::fs::read_link(&prefix).map_err(|_| ())?;
            let normalized_target = normalize_nt_reparse_target(raw_target)?;
            let resolved_hop = if normalized_target.is_absolute() {
                normalized_target
            } else {
                let parent = prefix.parent().ok_or(())?;
                parent.join(normalized_target)
            };
            if is_untrusted_unc_or_device(window_label, base_dir, &resolved_hop) {
                return Err(());
            }
            let mut next = resolved_hop;
            for rem in &comps[idx + 1..] {
                next.push(rem.as_os_str());
            }
            redirected = Some(next);
            break;
        }

        match redirected {
            Some(next) => current = next,
            None => return Ok(()),
        }
    }
    Err(())
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;

    #[test]
    fn reparse_tag_distinguishes_name_surrogates_from_cloud_placeholder_tags() {
        // Symlink and mount-point / NTFS junction tags are name surrogates.
        assert!(is_name_surrogate_reparse_tag(0xA000_000C)); // IO_REPARSE_TAG_SYMLINK
        assert!(is_name_surrogate_reparse_tag(0xA000_0003)); // IO_REPARSE_TAG_MOUNT_POINT
                                                             // OneDrive Cloud Files, WOF, and NTFS Dedup are not name surrogates.
        assert!(!is_name_surrogate_reparse_tag(0x9000_001A)); // IO_REPARSE_TAG_CLOUD
        assert!(!is_name_surrogate_reparse_tag(0x9000_101A)); // IO_REPARSE_TAG_CLOUD_1
        assert!(!is_name_surrogate_reparse_tag(0x8000_0017)); // IO_REPARSE_TAG_WOF
        assert!(!is_name_surrogate_reparse_tag(0x8000_0013)); // IO_REPARSE_TAG_DEDUP
    }

    #[test]
    fn normalizes_nt_reparse_targets_and_blocks_untrusted_unc_or_device_paths() {
        let unc = normalize_nt_reparse_target(PathBuf::from(r"\??\unc\evil\share\pic.png"))
            .expect("NT UNC target normalizes for containment check");
        assert_eq!(unc, PathBuf::from(r"\\?\UNC\evil\share\pic.png"));
        assert!(is_untrusted_unc_or_device(
            "reparse-unit",
            Path::new(r"C:\project\docs"),
            &unc
        ));

        let local_drive = normalize_nt_reparse_target(PathBuf::from(r"\??\C:\project\img.png"))
            .expect("NT drive target normalizes");
        assert_eq!(local_drive, PathBuf::from(r"\\?\C:\project\img.png"));
        assert!(!is_untrusted_unc_or_device(
            "reparse-unit",
            Path::new(r"C:\project\docs"),
            &local_drive
        ));

        for device in [
            r"\\.\PhysicalDrive0",
            r"\\?\globalroot\Device\HarddiskVolume1\a.png",
            r"\\?\volume{1234}\a.png",
            r"\??\Pipe\foo",
        ] {
            assert!(
                normalize_nt_reparse_target(PathBuf::from(device)).is_err(),
                "expected device/NT namespace target to be rejected: {device}"
            );
        }
    }
}
