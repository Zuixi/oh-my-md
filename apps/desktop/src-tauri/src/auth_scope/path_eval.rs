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

/// Whether every component of a root-relative path is visible. Dotfiles and
/// dot-directories are never reached through a recursive grant.
pub(super) fn has_visible_components(relative: &Path) -> bool {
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
}
