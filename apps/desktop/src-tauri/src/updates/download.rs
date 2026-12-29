//! Resumable HTTP Range downloader for update artifacts.
//!
//! Writes into a caller-chosen `.part` checkpoint and preserves previously
//! received bytes across broken connections, cancellation, or proxy fallbacks.

use std::path::{Path, PathBuf};

use reqwest::header::{ACCEPT, ACCEPT_ENCODING, CONTENT_LENGTH, CONTENT_RANGE, RANGE};
use reqwest::{Client, StatusCode};
use tokio::io::AsyncWriteExt;

/// How one download request completed: whether it resumed from a prior `.part`
/// checkpoint, the total length advertised by the server (if any), and the
/// final byte count on disk.
#[derive(Debug, PartialEq, Eq)]
pub(crate) struct Outcome {
    pub(crate) resumed: bool,
    pub(crate) total: Option<u64>,
    pub(crate) downloaded: u64,
}

/// Distinguishes transient transport/truncation failures (which may resume from
/// the flushed `.part` checkpoint) from permanent failures (HTTP 4xx, size cap
/// exceeded, insecure redirect, malformed headers, local filesystem errors).
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum DownloadError {
    Retryable(String),
    Fatal(String),
}

#[cfg(test)]
impl DownloadError {
    pub(crate) fn is_retryable(&self) -> bool {
        matches!(self, Self::Retryable(_))
    }

    pub(crate) fn into_message(self) -> String {
        match self {
            Self::Retryable(message) | Self::Fatal(message) => message,
        }
    }
}

impl std::fmt::Display for DownloadError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Retryable(message) | Self::Fatal(message) => f.write_str(message),
        }
    }
}

async fn inspect_regular_file(path: &Path, label: &str) -> Result<Option<u64>, DownloadError> {
    match tokio::fs::symlink_metadata(path).await {
        Ok(metadata) => {
            if metadata.file_type().is_symlink() || !metadata.is_file() {
                return Err(DownloadError::Fatal(format!(
                    "{label} is not a regular file"
                )));
            }
            Ok(Some(metadata.len()))
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(DownloadError::Fatal(format!(
            "failed to inspect {label}: {error}"
        ))),
    }
}

async fn open_checkpoint_file(
    path: &Path,
    append: bool,
    error_prefix: &str,
) -> Result<tokio::fs::File, DownloadError> {
    let owned = path.to_path_buf();
    let file = tokio::task::spawn_blocking(move || {
        crate::scoped_io::open_regular_file_write_nofollow(&owned, append)
    })
    .await
    .map_err(|error| DownloadError::Fatal(format!("{error_prefix}: {error}")))?
    .map_err(|error| DownloadError::Fatal(format!("{error_prefix}: {error}")))?;
    Ok(tokio::fs::File::from_std(file))
}

pub(crate) async fn fetch(
    client: &Client,
    url: &str,
    path: &Path,
    max_bytes: u64,
    mut progress: impl FnMut(u64, Option<u64>, bool),
) -> Result<Outcome, DownloadError> {
    let backup = beside(path, "backup");
    let path_len = inspect_regular_file(path, "update checkpoint").await?;
    let backup_len = inspect_regular_file(&backup, "update checkpoint backup").await?;
    let mut offset = if path_len.is_none() && backup_len.is_some() {
        tokio::fs::rename(&backup, path).await.map_err(|error| {
            DownloadError::Fatal(format!(
                "failed to restore update checkpoint backup: {error}"
            ))
        })?;
        backup_len.unwrap_or(0)
    } else {
        if path_len.is_some() && backup_len.is_some() {
            let _ = tokio::fs::remove_file(&backup).await;
        }
        path_len.unwrap_or(0)
    };
    if offset > max_bytes {
        log::warn!(
            "resetting oversized update checkpoint ({offset} bytes > {max_bytes} byte limit)"
        );
        tokio::fs::remove_file(path).await.map_err(|error| {
            DownloadError::Fatal(format!(
                "failed to reset oversized update checkpoint: {error}"
            ))
        })?;
        offset = 0;
    }

    loop {
        let mut request = client
            .get(url)
            .header(ACCEPT, "application/octet-stream")
            // A byte offset is only meaningful for the raw representation.
            // Automatic content decoding would break Range alignment.
            .header(ACCEPT_ENCODING, "identity");
        if offset > 0 {
            request = request.header(RANGE, format!("bytes={offset}-"));
        }
        let response = request.send().await.map_err(|error| {
            let message = format!("update download request failed: {error}");
            if error.is_redirect() || error.is_builder() {
                DownloadError::Fatal(message)
            } else {
                DownloadError::Retryable(message)
            }
        })?;
        let status = response.status();

        if status == StatusCode::RANGE_NOT_SATISFIABLE && offset > 0 {
            let total = response
                .headers()
                .get(CONTENT_RANGE)
                .and_then(|value| value.to_str().ok())
                .and_then(unsatisfied_total);
            if let Some(total_len) = total {
                check_size_cap(total_len, max_bytes, "update artifact")?;
            }
            if total == Some(offset) {
                progress(offset, total, true);
                return Ok(Outcome {
                    resumed: true,
                    total,
                    downloaded: offset,
                });
            }
            tokio::fs::remove_file(path).await.map_err(|error| {
                DownloadError::Fatal(format!("failed to reset stale update checkpoint: {error}"))
            })?;
            offset = 0;
            continue;
        }

        if status == StatusCode::PARTIAL_CONTENT {
            let (start, total) = response
                .headers()
                .get(CONTENT_RANGE)
                .and_then(|value| value.to_str().ok())
                .and_then(partial_range)
                .ok_or_else(|| {
                    DownloadError::Fatal(
                        "update server sent an invalid Content-Range header".to_string(),
                    )
                })?;
            if start != offset {
                // Keep the partial file: another endpoint may resume it, and
                // appending a misaligned slice would corrupt the checkpoint.
                return Err(DownloadError::Fatal(format!(
                    "update server returned byte {start} while {offset} was requested"
                )));
            }
            if let Some(total_len) = total {
                check_size_cap(total_len, max_bytes, "update artifact")?;
            }
            if let Some(chunk_len) = content_length(&response) {
                let projected = offset
                    .checked_add(chunk_len)
                    .ok_or_else(|| DownloadError::Fatal("update size overflow".to_string()))?;
                check_size_cap(projected, max_bytes, "update artifact")?;
            }
            let resumed = offset > 0;
            progress(offset, total, resumed);
            let mut file =
                open_checkpoint_file(path, true, "failed to open update checkpoint for append")
                    .await?;
            let downloaded = append_body(
                &mut file,
                response,
                offset,
                total,
                max_bytes,
                resumed,
                &mut progress,
            )
            .await?;
            ensure_complete(downloaded, total)?;
            return Ok(Outcome {
                resumed,
                total,
                downloaded,
            });
        }

        if status == StatusCode::OK {
            let total = content_length(&response);
            if let Some(total_len) = total {
                check_size_cap(total_len, max_bytes, "update artifact")?;
            }
            progress(0, total, false);
            let downloaded = if offset > 0 {
                replace_with_full(response, path, total, max_bytes, &mut progress).await?
            } else {
                let mut file =
                    open_checkpoint_file(path, false, "failed to create update checkpoint").await?;
                let downloaded = append_body(
                    &mut file,
                    response,
                    0,
                    total,
                    max_bytes,
                    false,
                    &mut progress,
                )
                .await?;
                ensure_complete(downloaded, total)?;
                downloaded
            };
            return Ok(Outcome {
                resumed: false,
                total,
                downloaded,
            });
        }

        let message = format!("update download failed with HTTP {status}");
        if status.is_server_error()
            || status == StatusCode::REQUEST_TIMEOUT
            || status == StatusCode::TOO_MANY_REQUESTS
        {
            return Err(DownloadError::Retryable(message));
        }
        return Err(DownloadError::Fatal(message));
    }
}

fn content_length(response: &reqwest::Response) -> Option<u64> {
    response
        .headers()
        .get(CONTENT_LENGTH)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.parse().ok())
}

fn check_size_cap(size: u64, max_bytes: u64, label: &str) -> Result<(), DownloadError> {
    if size > max_bytes {
        return Err(DownloadError::Fatal(format!(
            "{label} ({size} bytes) exceeds maximum allowed size ({max_bytes} bytes)"
        )));
    }
    Ok(())
}

async fn replace_with_full(
    response: reqwest::Response,
    path: &Path,
    total: Option<u64>,
    max_bytes: u64,
    progress: &mut impl FnMut(u64, Option<u64>, bool),
) -> Result<u64, DownloadError> {
    let temporary = beside(path, "full");
    let backup = beside(path, "backup");
    inspect_regular_file(&temporary, "temporary update file").await?;
    let mut created_temp = false;
    let result = async {
        let mut file =
            open_checkpoint_file(&temporary, false, "failed to create temporary update file")
                .await?;
        created_temp = true;
        let downloaded =
            append_body(&mut file, response, 0, total, max_bytes, false, progress).await?;
        ensure_complete(downloaded, total)?;
        drop(file);
        if inspect_regular_file(&backup, "update checkpoint backup")
            .await?
            .is_some()
        {
            let _ = tokio::fs::remove_file(&backup).await;
        }
        let had_old = inspect_regular_file(path, "update checkpoint")
            .await?
            .is_some();
        if had_old {
            tokio::fs::rename(path, &backup).await.map_err(|error| {
                DownloadError::Fatal(format!("failed to back up previous checkpoint: {error}"))
            })?;
        }
        if let Err(error) = tokio::fs::rename(&temporary, path).await {
            if had_old {
                let _ = tokio::fs::rename(&backup, path).await;
            }
            return Err(DownloadError::Fatal(format!(
                "failed to promote completed update file: {error}"
            )));
        }
        if had_old {
            let _ = tokio::fs::remove_file(&backup).await;
        }
        Ok(downloaded)
    }
    .await;
    if result.is_err() && created_temp {
        let _ = tokio::fs::remove_file(&temporary).await;
    }
    result
}

/// Returns a sibling of `path` whose name has `suffix` appended after its full
/// extension sequence, e.g. `update.part` + `full` -> `update.part.full`.
pub(crate) fn beside(path: &Path, suffix: &str) -> PathBuf {
    let mut name = path.file_name().unwrap_or_default().to_os_string();
    name.push(format!(".{suffix}"));
    path.with_file_name(name)
}

/// Copies one response body into the persistent file and reports absolute
/// progress, including bytes recovered from an earlier attempt.
async fn append_body(
    file: &mut tokio::fs::File,
    mut response: reqwest::Response,
    offset: u64,
    total: Option<u64>,
    max_bytes: u64,
    resumed: bool,
    progress: &mut impl FnMut(u64, Option<u64>, bool),
) -> Result<u64, DownloadError> {
    let mut downloaded = offset;
    let body = loop {
        match response.chunk().await {
            Ok(Some(chunk)) => {
                let next = downloaded.checked_add(chunk.len() as u64);
                if next.is_none_or(|n| n > max_bytes) {
                    break Err(DownloadError::Fatal(format!(
                        "update download exceeds maximum allowed size ({max_bytes} bytes)"
                    )));
                }
                file.write_all(&chunk).await.map_err(|error| {
                    DownloadError::Fatal(format!("failed to write update chunk: {error}"))
                })?;
                downloaded = next.unwrap();
                progress(downloaded, total, resumed);
            }
            Ok(None) => break Ok(()),
            Err(error) => {
                break Err(DownloadError::Retryable(format!(
                    "update download stream failed: {error}"
                )));
            }
        }
    };
    // Tokio performs file writes on a blocking pool: flush even on stream
    // errors so every received byte lands on disk before a resume measures it.
    let flush_result = file.flush().await.map_err(|error| {
        DownloadError::Fatal(format!("failed to flush update checkpoint: {error}"))
    });
    body?;
    flush_result?;
    file.sync_all().await.map_err(|error| {
        DownloadError::Fatal(format!("failed to sync update checkpoint: {error}"))
    })?;
    Ok(downloaded)
}

/// Rejects a body that ended before the advertised length instead of sending a
/// truncated artifact into verification.
fn ensure_complete(downloaded: u64, total: Option<u64>) -> Result<(), DownloadError> {
    match total {
        Some(total) if downloaded < total => Err(DownloadError::Retryable(format!(
            "update download ended at {downloaded} of {total} bytes"
        ))),
        Some(total) if downloaded > total => Err(DownloadError::Fatal(format!(
            "update download received {downloaded} bytes, exceeding expected {total}"
        ))),
        _ => Ok(()),
    }
}

/// Parses `bytes start-end/total`, returning the start offset and known total.
pub(crate) fn partial_range(value: &str) -> Option<(u64, Option<u64>)> {
    let value = value.strip_prefix("bytes ")?;
    let (range, total) = value.split_once('/')?;
    let (start, end) = range.split_once('-')?;
    let start: u64 = start.parse().ok()?;
    let end: u64 = end.parse().ok()?;
    if end < start {
        return None;
    }
    let total = if total == "*" {
        None
    } else {
        Some(total.parse().ok()?)
    };
    Some((start, total))
}

/// Parses the total from a `bytes */total` unsatisfied-range response.
pub(crate) fn unsatisfied_total(value: &str) -> Option<u64> {
    value.strip_prefix("bytes */")?.parse().ok()
}

#[cfg(test)]
#[path = "download_tests.rs"]
mod tests;
