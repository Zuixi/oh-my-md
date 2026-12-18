//! Streaming UTF-8 document reader and CodeMirror-compatible line counter.

use std::io::Read;

use super::{
    map_read_io_error, normalized_path_string, not_utf8, open_regular_document, read_failed,
    resolve_document_target, stat_cache_key, validate_requested, DocumentError, DocumentFileStats,
    DocumentOpenStream, DocumentVersion, DocumentVersionCache, OpenStreamEvent, ResolvedTarget,
    FINGERPRINT_PREFIX,
};

/// Line separator count matching CM's `DefaultSplit` (`/\r\n?|\n/`): every `\n`
/// is a separator and so is a lone `\r` (not followed by `\n`). `pending_cr`
/// carries a chunk-trailing `\r` across streaming chunk boundaries.
pub(super) fn count_line_separators(bytes: &[u8], pending_cr: bool) -> (u64, bool) {
    let mut separators = 0u64;
    let mut pending_cr = pending_cr;
    for &byte in bytes {
        match byte {
            b'\r' => {
                separators += 1;
                pending_cr = true;
            }
            b'\n' if pending_cr => pending_cr = false,
            b'\n' => separators += 1,
            _ => pending_cr = false,
        }
    }
    (separators, pending_cr)
}

/// Line count with the same convention as CM's `doc.lines` (empty text = 1).
pub(crate) fn count_lines(bytes: &[u8]) -> u64 {
    count_line_separators(bytes, false).0 + 1
}

#[cfg(test)]
pub(crate) fn read_document_streaming_blocking(
    path: &str,
    chunk_size: usize,
    on_event: &dyn Fn(OpenStreamEvent),
) -> Result<DocumentOpenStream, DocumentError> {
    read_document_streaming_with_cache(path, chunk_size, on_event, None)
}

pub(crate) fn read_document_streaming_with_cache(
    path: &str,
    chunk_size: usize,
    on_event: &dyn Fn(OpenStreamEvent),
    version_cache: Option<&DocumentVersionCache>,
) -> Result<DocumentOpenStream, DocumentError> {
    let path_buf = validate_requested(path)?;
    let requested_path = crate::auth_scope::display_path_string(&path_buf);
    let resolved = match resolve_document_target(&path_buf)? {
        ResolvedTarget::Missing => {
            if let Some(cache) = version_cache {
                cache.evict(&path_buf);
            }
            return Ok(DocumentOpenStream::Missing { requested_path });
        }
        ResolvedTarget::DanglingSymlink => {
            return Err(read_failed("symbolic link target is missing"))
        }
        ResolvedTarget::Existing { resolved, .. } => resolved,
    };
    let resolved_path = normalized_path_string(&resolved)?;
    let (mut file, file_metadata) = open_regular_document(&resolved, &path_buf)?;
    let pre_stat = stat_cache_key(&file_metadata);
    let byte_length = file_metadata.len();

    let mut hasher = blake3::Hasher::new();
    let mut newline_count: u64 = 0;
    let mut cr_pending = false;
    let mut bytes_read: u64 = 0;
    let mut carry: Vec<u8> = Vec::new();
    let mut index: u64 = 0;
    let mut buf = vec![0u8; chunk_size.max(1)];
    loop {
        let read = file
            .read(&mut buf)
            .map_err(|error| map_read_io_error(&path_buf, error))?;
        if read == 0 {
            break;
        }
        let bytes = &buf[..read];
        hasher.update(bytes);
        let (separators, pending) = count_line_separators(bytes, cr_pending);
        newline_count += separators;
        cr_pending = pending;
        bytes_read += read as u64;
        carry.extend_from_slice(bytes);
        // Back up to a UTF-8 codepoint boundary so split multibyte sequences
        // stay buffered for the next chunk.
        let mut send_len = carry.len();
        while send_len > 0 && carry[send_len - 1] & 0b1100_0000 == 0b1000_0000 {
            send_len -= 1;
        }
        if send_len > 0 && carry[send_len - 1] & 0b1100_0000 == 0b1100_0000 {
            send_len -= 1;
        }
        if send_len == 0 {
            continue;
        }
        let text = match std::str::from_utf8(&carry[..send_len]) {
            Ok(text) => text.to_owned(),
            Err(_) => return Err(not_utf8("document bytes are not valid UTF-8")),
        };
        carry.drain(..send_len);
        on_event(OpenStreamEvent::Chunk { index, text });
        index += 1;
        on_event(OpenStreamEvent::Progress {
            bytes_read,
            byte_length,
        });
    }
    if !carry.is_empty() {
        let text = match std::str::from_utf8(&carry) {
            Ok(text) => text.to_owned(),
            Err(_) => return Err(not_utf8("document bytes are not valid UTF-8")),
        };
        on_event(OpenStreamEvent::Chunk { index, text });
    }
    let version = DocumentVersion {
        resolved_path,
        fingerprint: format!("{FINGERPRINT_PREFIX}{}", hasher.finalize().to_hex()),
    };
    if let Some(cache) = version_cache {
        cache.prime_if_consistent(&path_buf, &resolved, pre_stat, bytes_read, &version);
    }
    let stats = DocumentFileStats {
        byte_length: bytes_read,
        line_count: newline_count + 1,
    };
    Ok(DocumentOpenStream::Existing {
        requested_path,
        version,
        stats,
        asset_token: None,
    })
}
