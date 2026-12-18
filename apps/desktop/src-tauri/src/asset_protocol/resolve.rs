//! Pure-memory lexical URI resolution, nofollow file reads, and strict web-image
//! MIME / magic-byte verification for `omdasset`.

use std::borrow::Cow;
use std::io::Read;
use std::path::{Path, PathBuf};

use http::{header, Response, StatusCode};

use super::{
    base_response, empty_response, PreparedAssetRequest, ALLOWED_IMAGE_EXTENSIONS,
    MAX_ASSET_IMAGE_BYTES, SVG_SANDBOX_CSP,
};
use crate::auth_scope::{
    decode_markdown_segment_once, has_uri_scheme, is_single_normal_component,
    is_windows_drive_segment, is_windows_reserved_stem, AssetDirScope, SegmentDecodeError,
};

fn decode_segment_once(raw_seg: &str, allow_win_drive: bool) -> Result<String, StatusCode> {
    decode_markdown_segment_once(raw_seg, allow_win_drive).map_err(|err| match err {
        SegmentDecodeError::MalformedOrNul => StatusCode::BAD_REQUEST,
        SegmentDecodeError::ForbiddenChar => StatusCode::FORBIDDEN,
    })
}

/// Pure-memory authoritative Markdown asset path resolver (zero filesystem syscalls).
pub(super) fn resolve_markdown_asset_src(
    window_label: &str,
    doc_dir: &Path,
    dir_scope: AssetDirScope,
    raw_markdown_src: &str,
) -> Result<PathBuf, StatusCode> {
    let trimmed = raw_markdown_src.trim_matches(|c: char| c.is_ascii_whitespace());
    let clean = trimmed
        .find(['#', '?'])
        .map_or(trimmed, |idx| &trimmed[..idx]);
    if clean.is_empty() || clean.contains('\0') {
        return Err(StatusCode::BAD_REQUEST);
    }
    if has_uri_scheme(clean) {
        return Err(StatusCode::FORBIDDEN);
    }

    let normalized: Cow<'_, str> = if cfg!(windows) && clean.contains('\\') {
        Cow::Owned(clean.replace('\\', "/"))
    } else {
        Cow::Borrowed(clean)
    };

    if normalized.starts_with("//") {
        if dir_scope != AssetDirScope::Workspace {
            return Err(StatusCode::FORBIDDEN);
        }
        let segments = decode_non_empty_segments(normalized.trim_start_matches('/'), false)?;
        #[cfg(windows)]
        {
            if segments.len() < 3
                || matches!(segments[0].as_str(), "." | "..")
                || matches!(segments[1].as_str(), "." | "..")
            {
                return Err(StatusCode::FORBIDDEN);
            }
            let unc_root = PathBuf::from(format!(r"\\{}\{}", segments[0], segments[1]));
            return fold_workspace_absolute_segments(window_label, unc_root, &segments[2..]);
        }
        #[cfg(not(windows))]
        {
            return fold_workspace_absolute_segments(window_label, PathBuf::from("/"), &segments);
        }
    }

    if normalized.starts_with('/') {
        if dir_scope != AssetDirScope::Workspace {
            return Err(StatusCode::FORBIDDEN);
        }
        let segments = decode_non_empty_segments(normalized.trim_start_matches('/'), false)?;
        #[cfg(not(windows))]
        if let Ok(abs_posix) =
            fold_workspace_absolute_segments(window_label, PathBuf::from("/"), &segments)
        {
            return Ok(abs_posix);
        }
        let Some(ws_root) = crate::auth_scope::matching_workspace_root(window_label, doc_dir)
        else {
            return Err(StatusCode::FORBIDDEN);
        };
        return fold_workspace_absolute_segments(window_label, ws_root, &segments);
    }

    let allow_drive = cfg!(windows) && dir_scope == AssetDirScope::Workspace;
    let segments = decode_non_empty_segments(&normalized, allow_drive)?;

    if cfg!(windows) && is_windows_drive_segment(&segments[0]) {
        if dir_scope != AssetDirScope::Workspace {
            return Err(StatusCode::FORBIDDEN);
        }
        let drive_root = PathBuf::from(format!(r"{}\", segments[0]));
        return fold_workspace_absolute_segments(window_label, drive_root, &segments[1..]);
    }

    let mut lexical = doc_dir.to_path_buf();
    for seg in &segments {
        match seg.as_str() {
            "" | "." => {}
            ".." => match dir_scope {
                AssetDirScope::Standalone => {
                    if lexical == doc_dir || !lexical.pop() {
                        return Err(StatusCode::FORBIDDEN);
                    }
                }
                AssetDirScope::Workspace => {
                    if !lexical.pop()
                        || !crate::auth_scope::is_lexically_in_workspace_roots(
                            window_label,
                            &lexical,
                            true,
                        )
                    {
                        return Err(StatusCode::FORBIDDEN);
                    }
                }
            },
            normal => {
                if normal.starts_with('.')
                    || !is_single_normal_component(normal)
                    || (cfg!(windows) && is_windows_reserved_stem(normal))
                {
                    return Err(StatusCode::FORBIDDEN);
                }
                lexical.push(normal);
            }
        }
    }

    if lexical == doc_dir {
        return Err(StatusCode::FORBIDDEN);
    }
    match dir_scope {
        AssetDirScope::Workspace => {
            if !crate::auth_scope::is_lexically_in_workspace_roots(window_label, &lexical, false) {
                return Err(StatusCode::FORBIDDEN);
            }
        }
        AssetDirScope::Standalone => {
            let Ok(relative) = lexical.strip_prefix(doc_dir) else {
                return Err(StatusCode::FORBIDDEN);
            };
            if !crate::auth_scope::is_allowed_standalone_relative(doc_dir, relative) {
                return Err(StatusCode::FORBIDDEN);
            }
        }
    }
    Ok(lexical)
}

fn decode_non_empty_segments(
    raw: &str,
    allow_first_win_drive: bool,
) -> Result<Vec<String>, StatusCode> {
    let mut out = Vec::new();
    for raw_seg in raw.split('/') {
        if raw_seg.is_empty() {
            continue;
        }
        let allow_drive = allow_first_win_drive && out.is_empty();
        out.push(decode_segment_once(raw_seg, allow_drive)?);
    }
    if out.is_empty() {
        return Err(StatusCode::BAD_REQUEST);
    }
    Ok(out)
}

fn fold_workspace_absolute_segments(
    window_label: &str,
    mut lexical: PathBuf,
    segments: &[String],
) -> Result<PathBuf, StatusCode> {
    for seg in segments {
        match seg.as_str() {
            "" | "." => {}
            ".." => {
                if !crate::auth_scope::is_lexically_in_workspace_roots(
                    window_label,
                    &lexical,
                    false,
                ) || !lexical.pop()
                    || !crate::auth_scope::is_lexically_in_workspace_roots(
                        window_label,
                        &lexical,
                        true,
                    )
                {
                    return Err(StatusCode::FORBIDDEN);
                }
            }
            normal => {
                if !is_single_normal_component(normal)
                    || (cfg!(windows) && is_windows_reserved_stem(normal))
                {
                    return Err(StatusCode::FORBIDDEN);
                }
                lexical.push(normal);
            }
        }
    }
    if !crate::auth_scope::is_lexically_in_workspace_roots(window_label, &lexical, false) {
        return Err(StatusCode::FORBIDDEN);
    }
    Ok(lexical)
}

fn map_canonicalize_error(error: std::io::Error) -> StatusCode {
    if error.kind() == std::io::ErrorKind::NotFound {
        StatusCode::NOT_FOUND
    } else {
        StatusCode::FORBIDDEN
    }
}

pub(crate) fn execute_asset_read(prepared: PreparedAssetRequest) -> Response<Vec<u8>> {
    use crate::auth_scope::AssetDirScope;

    let cors = prepared.cors_origin.as_deref();
    if crate::auth_scope::live_asset_dir_scope(&prepared.window_label, &prepared.doc_dir).is_none()
    {
        return empty_response(StatusCode::NOT_FOUND, cors);
    }
    if crate::auth_scope::reject_untrusted_reparse_to_unc(
        &prepared.window_label,
        &prepared.doc_dir,
        &prepared.candidate_path,
    )
    .is_err()
    {
        return empty_response(StatusCode::FORBIDDEN, cors);
    }

    let canonical = match std::fs::canonicalize(&prepared.candidate_path) {
        Ok(canonical) => canonical,
        Err(error) => return empty_response(map_canonicalize_error(error), cors),
    };
    if !crate::scoped_io::has_extension(&canonical, ALLOWED_IMAGE_EXTENSIONS) {
        return empty_response(StatusCode::FORBIDDEN, cors);
    }
    match prepared.dir_scope {
        AssetDirScope::Workspace => {
            if !crate::auth_scope::is_visible_in_workspace_roots(
                &prepared.window_label,
                &canonical,
                false,
            ) {
                return empty_response(StatusCode::FORBIDDEN, cors);
            }
        }
        AssetDirScope::Standalone => {
            let Ok(relative) = canonical.strip_prefix(&prepared.doc_dir) else {
                return empty_response(StatusCode::FORBIDDEN, cors);
            };
            if !crate::auth_scope::is_allowed_standalone_relative(&prepared.doc_dir, relative) {
                return empty_response(StatusCode::FORBIDDEN, cors);
            }
        }
    }

    serve_validated_image(&canonical, prepared.is_head, cors)
}

fn detect_validated_raster_mime(bytes: &[u8]) -> Option<&'static str> {
    let kind = infer::get(bytes)?;
    match kind.mime_type() {
        "image/png" if bytes.starts_with(b"\x89PNG\r\n\x1a\n") => Some("image/png"),
        "image/jpeg" if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) => Some("image/jpeg"),
        "image/gif"
            if bytes.len() >= 6 && (&bytes[..6] == b"GIF87a" || &bytes[..6] == b"GIF89a") =>
        {
            Some("image/gif")
        }
        "image/webp"
            if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" =>
        {
            Some("image/webp")
        }
        "image/avif"
            if bytes.len() >= 12
                && &bytes[4..8] == b"ftyp"
                && matches!(&bytes[8..12], b"avif" | b"avis") =>
        {
            Some("image/avif")
        }
        "image/vnd.microsoft.icon" | "image/x-icon"
            if bytes.len() >= 6
                && bytes[0..4] == [0x00, 0x00, 0x01, 0x00]
                && u16::from_le_bytes([bytes[4], bytes[5]]) >= 1 =>
        {
            Some("image/x-icon")
        }
        "image/bmp" if is_valid_bmp_header(bytes) => Some("image/bmp"),
        _ => None,
    }
}

fn is_valid_bmp_header(bytes: &[u8]) -> bool {
    if bytes.len() < 26 || &bytes[0..2] != b"BM" || bytes[6..10] != [0, 0, 0, 0] {
        return false;
    }
    let pixel_offset = u32::from_le_bytes([bytes[10], bytes[11], bytes[12], bytes[13]]);
    let dib_size = u32::from_le_bytes([bytes[14], bytes[15], bytes[16], bytes[17]]);
    if !matches!(dib_size, 12 | 40 | 52 | 56 | 108 | 124) {
        return false;
    }
    let Some(min_offset) = 14_u32.checked_add(dib_size) else {
        return false;
    };
    pixel_offset >= min_offset && (pixel_offset as usize) <= bytes.len()
}

fn serve_validated_image(
    canonical_target: &Path,
    is_head: bool,
    cors_origin: Option<&str>,
) -> Response<Vec<u8>> {
    let (file, metadata) = match crate::scoped_io::open_regular_file_nofollow(canonical_target) {
        Ok(opened) => opened,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return empty_response(StatusCode::NOT_FOUND, cors_origin);
        }
        Err(_) => return empty_response(StatusCode::FORBIDDEN, cors_origin),
    };
    if metadata.len() > MAX_ASSET_IMAGE_BYTES {
        return empty_response(StatusCode::PAYLOAD_TOO_LARGE, cors_origin);
    }

    let mut limited = file.take(MAX_ASSET_IMAGE_BYTES + 1);
    let size_hint = metadata.len().min(MAX_ASSET_IMAGE_BYTES + 1);
    let bytes = match crate::scoped_io::read_all_fallible(&mut limited, size_hint) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == std::io::ErrorKind::OutOfMemory => {
            return empty_response(StatusCode::PAYLOAD_TOO_LARGE, cors_origin);
        }
        Err(_) => return empty_response(StatusCode::FORBIDDEN, cors_origin),
    };
    if (bytes.len() as u64) > MAX_ASSET_IMAGE_BYTES {
        return empty_response(StatusCode::PAYLOAD_TOO_LARGE, cors_origin);
    }

    if let Some(mime) = detect_validated_raster_mime(&bytes) {
        let content_len = bytes.len();
        let body = if is_head { Vec::new() } else { bytes };
        return base_response(StatusCode::OK, cors_origin)
            .header(header::CONTENT_TYPE, mime)
            .header(header::CONTENT_LENGTH, content_len.to_string())
            .body(body)
            .expect("valid raster image response");
    }

    if crate::scoped_io::has_extension(canonical_target, &["svg"]) {
        let Ok(svg_text) = std::str::from_utf8(&bytes) else {
            return empty_response(StatusCode::FORBIDDEN, cors_origin);
        };
        if !crate::mermaid_svg_safety::validate_image_svg(svg_text) {
            return empty_response(StatusCode::FORBIDDEN, cors_origin);
        }
        let content_len = bytes.len();
        let body = if is_head { Vec::new() } else { bytes };
        return base_response(StatusCode::OK, cors_origin)
            .header(header::CONTENT_TYPE, "image/svg+xml")
            .header(header::CONTENT_LENGTH, content_len.to_string())
            .header(
                header::HeaderName::from_static("content-security-policy"),
                SVG_SANDBOX_CSP,
            )
            .body(body)
            .expect("valid svg image response");
    }

    empty_response(StatusCode::FORBIDDEN, cors_origin)
}
