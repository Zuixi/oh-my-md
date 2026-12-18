//! Guarded document-relative link resolution and native user-consent prompts.
//!
//! Resolves relative, workspace-rooted, and same-document `#anchor` links from
//! an authorized editor document without trusting renderer path guessing:
//! - In-scope Markdown targets open immediately with zero prompts.
//! - Out-of-scope Markdown targets (such as `../README.md` outside an opened
//!   chapter subfolder, or sibling files next to a standalone document) mint a
//!   standalone file grant only after the user confirms a native OS dialog
//!   whose message formats the canonical target path in Rust.
//! - Non-Markdown regular files block dangerous executable/launcher extensions
//!   and hidden dotfiles, and require native OS confirmation before delegating
//!   to the system default application.
//! - Untrusted Windows UNC shares (`\\server\share`) and URI schemes are
//!   rejected in pure memory before touching the filesystem, preventing
//!   zero-click outbound SMB/NTLM handshakes.

use std::borrow::Cow;
use std::path::{Path, PathBuf};

use serde::Serialize;
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
use tauri_plugin_opener::OpenerExt;

use crate::auth_scope::{
    decode_markdown_segment_once, display_path_string, has_markdown_extension, has_uri_scheme,
    is_lexically_in_workspace_roots, is_single_normal_component, is_windows_drive_path,
    is_windows_drive_segment, is_windows_reserved_stem, reject_untrusted_reparse_to_unc,
};

struct TrustedLinkDialogCopy {
    open_markdown_title: &'static str,
    open_markdown_body: &'static str,
    open_external_title: &'static str,
    open_external_body: &'static str,
    confirm_label: &'static str,
    cancel_label: &'static str,
}

const COPY_EN: TrustedLinkDialogCopy = TrustedLinkDialogCopy {
    open_markdown_title: "Open Linked Markdown Document",
    open_markdown_body:
        "This link points to a Markdown document outside the current folder. Open it in oh-my-md?",
    open_external_title: "Open Linked File",
    open_external_body: "Open this linked file with the default system application?",
    confirm_label: "Open",
    cancel_label: "Cancel",
};

const COPY_ZH: TrustedLinkDialogCopy = TrustedLinkDialogCopy {
    open_markdown_title: "打开链接的 Markdown 文档",
    open_markdown_body: "此链接指向当前文件夹范围之外的 Markdown 文档，是否在 oh-my-md 中打开？",
    open_external_title: "打开链接的文件",
    open_external_body: "是否使用系统默认应用程序打开此链接文件？",
    confirm_label: "打开",
    cancel_label: "取消",
};

fn trusted_dialog_copy(locale: Option<&str>) -> &'static TrustedLinkDialogCopy {
    if locale.is_some_and(|code| code.trim().to_ascii_lowercase().starts_with("zh")) {
        &COPY_ZH
    } else {
        &COPY_EN
    }
}

const BLOCKED_EXTERNAL_EXTENSIONS: &[&str] = &[
    "action",
    "app",
    "appimage",
    "application",
    "appref-ms",
    "bash",
    "bat",
    "cmd",
    "com",
    "command",
    "cpl",
    "csh",
    "desktop",
    "exe",
    "fish",
    "hta",
    "inf",
    "jar",
    "js",
    "jse",
    "ksh",
    "lnk",
    "msc",
    "msi",
    "msp",
    "pif",
    "ps1",
    "psm1",
    "reg",
    "scf",
    "scr",
    "sh",
    "url",
    "vbe",
    "vbs",
    "workflow",
    "wsf",
    "wsh",
    "zsh",
];

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum ResolvedDocumentLink {
    #[serde(rename_all = "camelCase")]
    OpenMarkdown {
        path: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        anchor: Option<String>,
    },
    OpenedExternal,
    Cancelled,
    #[serde(rename_all = "camelCase")]
    Missing {
        display_path: String,
    },
    #[serde(rename_all = "camelCase")]
    Blocked {
        display_path: String,
    },
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum LinkResolutionPlan {
    Immediate(ResolvedDocumentLink),
    ConfirmMarkdown {
        base_dir: PathBuf,
        lexical_target: PathBuf,
        canonical_target: PathBuf,
        display_path: String,
        anchor: Option<String>,
    },
    ConfirmExternalAttachment {
        base_dir: PathBuf,
        lexical_target: PathBuf,
        canonical_target: PathBuf,
        has_dot_segment: bool,
        display_path: String,
    },
}

#[tauri::command]
pub async fn resolve_document_link(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    base_document_path: String,
    raw_href: String,
    locale: Option<String>,
) -> Result<ResolvedDocumentLink, String> {
    let window_label = window.label().to_string();
    crate::blocked("resolve document link", move || {
        resolve_document_link_with(
            &window_label,
            Path::new(&base_document_path),
            &raw_href,
            locale.as_deref(),
            |title, message, confirm, cancel| {
                show_link_confirm_dialog(&app, &window, title, message, confirm, cancel)
            },
            |title, message, confirm, cancel| {
                show_link_confirm_dialog(&app, &window, title, message, confirm, cancel)
            },
            |display_path| {
                app.opener()
                    .open_path(display_path, None::<&str>)
                    .map_err(|error| error.to_string())
            },
        )
    })
    .await
}

fn show_link_confirm_dialog(
    app: &tauri::AppHandle,
    window: &tauri::WebviewWindow,
    title: &str,
    message: &str,
    confirm_label: &str,
    cancel_label: &str,
) -> bool {
    app.dialog()
        .message(message.to_owned())
        .title(title.to_owned())
        .parent(window)
        .kind(MessageDialogKind::Warning)
        .buttons(MessageDialogButtons::OkCancelCustom(
            confirm_label.to_owned(),
            cancel_label.to_owned(),
        ))
        .blocking_show()
}

pub(crate) fn resolve_document_link_with<FConfirmMd, FConfirmExt, FOpenExt>(
    window_label: &str,
    base_document_path: &Path,
    raw_href: &str,
    locale: Option<&str>,
    mut confirm_markdown: FConfirmMd,
    mut confirm_external: FConfirmExt,
    mut open_external: FOpenExt,
) -> Result<ResolvedDocumentLink, String>
where
    FConfirmMd: FnMut(&str, &str, &str, &str) -> bool,
    FConfirmExt: FnMut(&str, &str, &str, &str) -> bool,
    FOpenExt: FnMut(&str) -> Result<(), String>,
{
    let plan = classify_resolved_link_target(window_label, base_document_path, raw_href)?;
    let copy = trusted_dialog_copy(locale);

    match plan {
        LinkResolutionPlan::Immediate(outcome) => Ok(outcome),
        LinkResolutionPlan::ConfirmMarkdown {
            base_dir,
            lexical_target,
            canonical_target,
            display_path,
            anchor,
        } => {
            let message = format!("{}\n\n{display_path}", copy.open_markdown_body);
            if !confirm_markdown(
                copy.open_markdown_title,
                &message,
                copy.confirm_label,
                copy.cancel_label,
            ) {
                return Ok(ResolvedDocumentLink::Cancelled);
            }
            crate::auth_scope::assert_window_alive(window_label)?;
            // Re-verify on disk after modal prompt to close TOCTOU target swaps.
            let Some(verified) = reverify_confirmed_target(
                window_label,
                &base_dir,
                &lexical_target,
                &canonical_target,
            )?
            else {
                return Ok(ResolvedDocumentLink::Blocked { display_path });
            };
            if !has_markdown_extension(&verified) {
                return Ok(ResolvedDocumentLink::Blocked {
                    display_path: display_path_string(&verified),
                });
            }
            crate::auth_scope::authorize_standalone_document_file(window_label, &verified)?;
            Ok(ResolvedDocumentLink::OpenMarkdown {
                path: display_path_string(&verified),
                anchor,
            })
        }
        LinkResolutionPlan::ConfirmExternalAttachment {
            base_dir,
            lexical_target,
            canonical_target,
            has_dot_segment,
            display_path,
        } => {
            let message = format!("{}\n\n{display_path}", copy.open_external_body);
            if !confirm_external(
                copy.open_external_title,
                &message,
                copy.confirm_label,
                copy.cancel_label,
            ) {
                return Ok(ResolvedDocumentLink::Cancelled);
            }
            crate::auth_scope::assert_window_alive(window_label)?;
            // Re-verify on disk after modal prompt to close TOCTOU symlink swaps.
            let Some(verified) = reverify_confirmed_target(
                window_label,
                &base_dir,
                &lexical_target,
                &canonical_target,
            )?
            else {
                return Ok(ResolvedDocumentLink::Blocked { display_path });
            };
            let verified_display = display_path_string(&verified);
            if is_blocked_external_target(&lexical_target, &verified, has_dot_segment) {
                return Ok(ResolvedDocumentLink::Blocked {
                    display_path: verified_display,
                });
            }
            open_external(&verified_display)?;
            Ok(ResolvedDocumentLink::OpenedExternal)
        }
    }
}

fn reverify_confirmed_target(
    window_label: &str,
    base_dir: &Path,
    lexical_target: &Path,
    expected_canonical: &Path,
) -> Result<Option<PathBuf>, String> {
    if reject_untrusted_reparse_to_unc(window_label, base_dir, lexical_target).is_err() {
        return Ok(None);
    }
    let verified = match std::fs::canonicalize(lexical_target) {
        Ok(path) => path,
        Err(err) if is_missing_io_error(&err) => return Ok(None),
        Err(err) => return Err(err.to_string()),
    };
    if verified != expected_canonical
        || is_untrusted_canonical_unc(window_label, base_dir, &verified)
    {
        return Ok(None);
    }
    let meta = match std::fs::metadata(&verified) {
        Ok(m) => m,
        Err(err) if is_missing_io_error(&err) => return Ok(None),
        Err(err) => return Err(err.to_string()),
    };
    if !meta.is_file() {
        return Ok(None);
    }
    Ok(Some(verified))
}

/// Resolves and classifies `raw_href` relative to `base_document_path` without
/// invoking OS dialogs or external launchers.
pub(crate) fn classify_resolved_link_target(
    window_label: &str,
    base_document_path: &Path,
    raw_href: &str,
) -> Result<LinkResolutionPlan, String> {
    crate::auth_scope::assert_window_alive(window_label)?;
    let (base_dir, base_name) = crate::auth_scope::assert_file_or_workspace_authorized(
        Some(window_label),
        base_document_path,
    )?;
    let base_doc = base_dir.join(base_name);

    let trimmed = raw_href.trim_matches(|c: char| c.is_ascii_whitespace());
    if trimmed.is_empty() || trimmed.contains('\0') {
        return Err("link target must be non-empty without NUL bytes".into());
    }

    let (before_hash, has_hash, anchor) = match trimmed.split_once('#') {
        Some((before, frag)) => {
            let anchor = if frag.is_empty() {
                None
            } else {
                Some(format!("#{frag}"))
            };
            (before, true, anchor)
        }
        None => (trimmed, false, None),
    };
    let path_part = before_hash
        .split_once('?')
        .map_or(before_hash, |(before_q, _)| before_q);
    if path_part.is_empty() {
        if has_hash {
            return Ok(LinkResolutionPlan::Immediate(
                ResolvedDocumentLink::OpenMarkdown {
                    path: display_path_string(&base_doc),
                    anchor,
                },
            ));
        }
        return Err("link target path must not be empty".into());
    }

    if has_uri_scheme(path_part) {
        return Ok(blocked_plan(trimmed));
    }

    let normalized: Cow<'_, str> = if cfg!(windows) && path_part.contains('\\') {
        Cow::Owned(path_part.replace('\\', "/"))
    } else {
        Cow::Borrowed(path_part)
    };

    let Some((lexical_target, has_dot_segment)) =
        build_lexical_link_target(window_label, &base_dir, &normalized)
    else {
        return Ok(blocked_plan(trimmed));
    };

    if reject_untrusted_reparse_to_unc(window_label, &base_dir, &lexical_target).is_err() {
        return Ok(blocked_plan(trimmed));
    }

    let symlink_meta = match std::fs::symlink_metadata(&lexical_target) {
        Ok(meta) => meta,
        Err(err) if is_missing_io_error(&err) => {
            return Ok(LinkResolutionPlan::Immediate(
                ResolvedDocumentLink::Missing {
                    display_path: display_path_string(&lexical_target),
                },
            ));
        }
        Err(err) => return Err(err.to_string()),
    };

    let canonical = match std::fs::canonicalize(&lexical_target) {
        Ok(path) => path,
        Err(err) if is_missing_io_error(&err) || symlink_meta.file_type().is_symlink() => {
            return Ok(LinkResolutionPlan::Immediate(
                ResolvedDocumentLink::Missing {
                    display_path: display_path_string(&lexical_target),
                },
            ));
        }
        Err(err) => return Err(err.to_string()),
    };
    let display_path = display_path_string(&canonical);

    if is_untrusted_canonical_unc(window_label, &base_dir, &canonical) {
        return Ok(LinkResolutionPlan::Immediate(
            ResolvedDocumentLink::Blocked { display_path },
        ));
    }

    let target_meta = match std::fs::metadata(&canonical) {
        Ok(meta) => meta,
        Err(err) if is_missing_io_error(&err) => {
            return Ok(LinkResolutionPlan::Immediate(
                ResolvedDocumentLink::Missing { display_path },
            ));
        }
        Err(err) => return Err(err.to_string()),
    };
    if !target_meta.is_file() {
        return Ok(LinkResolutionPlan::Immediate(
            ResolvedDocumentLink::Blocked { display_path },
        ));
    }

    if has_markdown_extension(&canonical) {
        if crate::auth_scope::assert_file_or_workspace_authorized(Some(window_label), &canonical)
            .is_ok()
        {
            return Ok(LinkResolutionPlan::Immediate(
                ResolvedDocumentLink::OpenMarkdown {
                    path: display_path,
                    anchor,
                },
            ));
        }
        return Ok(LinkResolutionPlan::ConfirmMarkdown {
            base_dir,
            lexical_target,
            canonical_target: canonical,
            display_path,
            anchor,
        });
    }

    if is_blocked_external_target(&lexical_target, &canonical, has_dot_segment) {
        return Ok(LinkResolutionPlan::Immediate(
            ResolvedDocumentLink::Blocked { display_path },
        ));
    }

    Ok(LinkResolutionPlan::ConfirmExternalAttachment {
        base_dir,
        lexical_target,
        canonical_target: canonical,
        has_dot_segment,
        display_path,
    })
}

fn blocked_plan(raw_display: &str) -> LinkResolutionPlan {
    LinkResolutionPlan::Immediate(ResolvedDocumentLink::Blocked {
        display_path: raw_display.to_owned(),
    })
}

fn is_missing_io_error(err: &std::io::Error) -> bool {
    matches!(
        err.kind(),
        std::io::ErrorKind::NotFound | std::io::ErrorKind::NotADirectory
    )
}

fn is_blocked_external_target(
    lexical_target: &Path,
    canonical_target: &Path,
    has_dot_segment: bool,
) -> bool {
    if has_dot_segment {
        return true;
    }
    if canonical_target
        .file_name()
        .is_some_and(|name| name.to_string_lossy().starts_with('.'))
        || lexical_target
            .file_name()
            .is_some_and(|name| name.to_string_lossy().starts_with('.'))
    {
        return true;
    }
    crate::scoped_io::has_extension(lexical_target, BLOCKED_EXTERNAL_EXTENSIONS)
        || crate::scoped_io::has_extension(canonical_target, BLOCKED_EXTERNAL_EXTENSIONS)
}

fn decode_link_segments(raw: &str, allow_first_win_drive: bool) -> Option<Vec<String>> {
    let mut out = Vec::new();
    for raw_seg in raw.split('/') {
        if raw_seg.is_empty() {
            continue;
        }
        let allow_drive = allow_first_win_drive && out.is_empty();
        out.push(decode_markdown_segment_once(raw_seg, allow_drive).ok()?);
    }
    Some(out)
}

fn fold_link_segments(mut lexical: PathBuf, segments: &[String]) -> Option<(PathBuf, bool)> {
    let mut has_dot_segment = false;
    for seg in segments {
        match seg.as_str() {
            "" | "." => {}
            ".." => {
                let _ = lexical.pop();
            }
            normal => {
                if !is_single_normal_component(normal)
                    || (cfg!(windows) && is_windows_reserved_stem(normal))
                {
                    return None;
                }
                if normal.starts_with('.') {
                    has_dot_segment = true;
                }
                lexical.push(normal);
            }
        }
    }
    Some((lexical, has_dot_segment))
}

fn build_lexical_link_target(
    window_label: &str,
    base_dir: &Path,
    normalized: &str,
) -> Option<(PathBuf, bool)> {
    if normalized.starts_with("//") {
        let segments = decode_link_segments(normalized.trim_start_matches('/'), false)?;
        #[cfg(windows)]
        {
            if segments.len() < 3
                || matches!(segments[0].as_str(), "." | "..")
                || matches!(segments[1].as_str(), "." | "..")
            {
                return None;
            }
            let unc_root = PathBuf::from(format!(r"\\{}\{}", segments[0], segments[1]));
            let (lexical, has_dot) = fold_link_segments(unc_root, &segments[2..])?;
            if !is_lexically_in_workspace_roots(window_label, &lexical, false) {
                return None;
            }
            return Some((lexical, has_dot));
        }
        #[cfg(not(windows))]
        {
            let (lexical, has_dot) = fold_link_segments(PathBuf::from("/"), &segments)?;
            if !is_lexically_in_workspace_roots(window_label, &lexical, false) {
                return None;
            }
            return Some((lexical, has_dot));
        }
    }

    if normalized.starts_with('/') {
        let segments = decode_link_segments(normalized.trim_start_matches('/'), false)?;
        if segments.is_empty() {
            return None;
        }
        #[cfg(not(windows))]
        if let Some((abs_posix, has_dot)) = fold_link_segments(PathBuf::from("/"), &segments) {
            if is_lexically_in_workspace_roots(window_label, &abs_posix, false) {
                return Some((abs_posix, has_dot));
            }
        }
        if let Some(ws_root) = crate::auth_scope::matching_workspace_root(window_label, base_dir) {
            return fold_link_segments(ws_root, &segments);
        }
        #[cfg(windows)]
        {
            let drive_root = windows_local_drive_root(base_dir)?;
            return fold_link_segments(drive_root, &segments);
        }
        #[cfg(not(windows))]
        {
            return fold_link_segments(PathBuf::from("/"), &segments);
        }
    }

    let allow_drive = cfg!(windows) && is_windows_drive_path(normalized);
    let segments = decode_link_segments(normalized, allow_drive)?;
    if segments.is_empty() {
        return None;
    }
    if cfg!(windows) && is_windows_drive_segment(&segments[0]) {
        if segments.len() < 2 {
            return None;
        }
        let drive_root = PathBuf::from(format!(r"{}\", segments[0]));
        return fold_link_segments(drive_root, &segments[1..]);
    }

    fold_link_segments(base_dir.to_path_buf(), &segments)
}

#[cfg(windows)]
fn windows_local_drive_root(path: &Path) -> Option<PathBuf> {
    use std::path::{Component, Prefix};

    match path.components().next()? {
        Component::Prefix(prefix) => match prefix.kind() {
            Prefix::Disk(drive) | Prefix::VerbatimDisk(drive) => {
                Some(PathBuf::from(format!(r"{}:\", char::from(drive))))
            }
            _ => None,
        },
        _ => None,
    }
}

fn is_untrusted_canonical_unc(_window_label: &str, _base_dir: &Path, _canonical: &Path) -> bool {
    #[cfg(windows)]
    {
        use std::path::{Component, Prefix};

        let Some(Component::Prefix(target_prefix)) = _canonical.components().next() else {
            return false;
        };
        let (target_server, target_share) = match target_prefix.kind() {
            Prefix::UNC(server, share) | Prefix::VerbatimUNC(server, share) => (server, share),
            _ => return false,
        };
        if let Some(Component::Prefix(base_prefix)) = _base_dir.components().next() {
            if let Prefix::UNC(bs, bsh) | Prefix::VerbatimUNC(bs, bsh) = base_prefix.kind() {
                if bs.eq_ignore_ascii_case(target_server) && bsh.eq_ignore_ascii_case(target_share)
                {
                    return false;
                }
            }
        }
        !is_lexically_in_workspace_roots(_window_label, _canonical, false)
    }
    #[cfg(not(windows))]
    {
        false
    }
}

#[cfg(test)]
#[path = "document_links_tests.rs"]
mod tests;
