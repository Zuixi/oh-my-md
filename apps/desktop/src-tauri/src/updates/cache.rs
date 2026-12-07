//! Signature-keyed update cache, cancellation boundary, progress throttling,
//! and HTTP/updater client setup.

use std::future::Future;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

use tauri::Manager;
use tauri_plugin_updater::Update;

use super::download::{self, DownloadError, Outcome};
use super::UpdateDownloadEvent;

/// Hard ceiling on a single downloaded update artifact (512 MiB).
pub(super) const MAX_UPDATE_BYTES: u64 = 512 * 1024 * 1024;
/// Bounds TCP + TLS connection setup so a dead endpoint fails fast without
/// exhausting the overall check budget.
pub(super) const UPDATER_CONNECT_TIMEOUT: Duration = Duration::from_secs(15);
/// Bounds stalled socket reads during metadata checks and chunked downloads.
pub(super) const UPDATER_READ_TIMEOUT: Duration = Duration::from_secs(30);
pub(super) const UPDATER_CHECK_TIMEOUT: Duration = Duration::from_secs(60);
/// Bounds the entire `update_download` operation (retries + verification) so a
/// stalled or trickling endpoint cannot hold the process-wide download slot
/// indefinitely; partial bytes remain resumable on disk.
pub(super) const UPDATER_DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(10 * 60);
pub(super) const UPDATE_CACHE_DIR_NAME: &str = "updates";
pub(super) const VERIFY_RETRY_MAX_ATTEMPTS: usize = 3;
pub(super) const NETWORK_RETRY_MAX_ATTEMPTS: usize = 2;
pub(super) const NETWORK_RETRY_BACKOFF: Duration = Duration::from_secs(1);
pub(crate) const MAX_UPDATE_REDIRECTS: usize = 10;
pub(crate) const CANCELLED_ERROR: &str = "update download cancelled";
const PROGRESS_UNKNOWN_TOTAL_STEP_BYTES: u64 = 256 * 1024;
const UPDATER_USER_AGENT: &str = concat!("oh-my-md/", env!("CARGO_PKG_VERSION"));

/// Lightweight race-free cancellation token shared across download and verify
/// stages without pulling in extra crates.
#[derive(Clone, Default)]
pub(crate) struct CancelToken {
    inner: Arc<(AtomicBool, tokio::sync::Notify)>,
}

impl CancelToken {
    pub(crate) fn new() -> Self {
        Self::default()
    }

    pub(crate) fn cancel(&self) {
        self.inner.0.store(true, Ordering::SeqCst);
        self.inner.1.notify_waiters();
    }

    pub(crate) fn is_cancelled(&self) -> bool {
        self.inner.0.load(Ordering::SeqCst)
    }

    pub(crate) async fn cancelled(&self) {
        loop {
            let notified = self.inner.1.notified();
            tokio::pin!(notified);
            // Register the waiter before checking the flag so a concurrent
            // `cancel()` cannot slip between the check and `.await`.
            notified.as_mut().enable();
            if self.is_cancelled() {
                return;
            }
            notified.await;
        }
    }
}

/// Throttles download progress events to at most one per 1% step (or per
/// 256 KiB when `total` is unknown), always emitting the first update.
#[derive(Default)]
pub(crate) struct ProgressThrottle {
    last_step: Option<u64>,
    last_known_total: Option<bool>,
}

impl ProgressThrottle {
    pub(crate) fn report(
        &mut self,
        downloaded: u64,
        total: Option<u64>,
        resumed: bool,
    ) -> Option<UpdateDownloadEvent> {
        let known_total = matches!(total, Some(t) if t > 0);
        let step = match total {
            Some(t) if t > 0 => ((u128::from(downloaded.min(t)) * 100) / u128::from(t)) as u64,
            _ => downloaded / PROGRESS_UNKNOWN_TOTAL_STEP_BYTES,
        };
        if self.last_step == Some(step) && self.last_known_total == Some(known_total) {
            return None;
        }
        self.last_step = Some(step);
        self.last_known_total = Some(known_total);
        Some(UpdateDownloadEvent::Progress {
            downloaded,
            total,
            resumed,
        })
    }
}

/// Installs `rustls`'s `ring` crypto provider (shared with
/// `tauri-plugin-updater`) before building any `reqwest::Client` under
/// `rustls-no-provider`, avoiding a second TLS/crypto backend.
pub(crate) fn ensure_crypto_provider() {
    if rustls::crypto::CryptoProvider::get_default().is_none() {
        #[allow(deprecated)]
        let _ = rustls::crypto::ring::default_provider().install_default();
    }
}

/// Validates one HTTP redirect hop: enforces the hop limit and forbids any
/// HTTPS-to-non-HTTPS downgrade while keeping local HTTP test redirects valid.
pub(crate) fn check_redirect(previous: &[url::Url], next: &url::Url) -> Result<(), &'static str> {
    if previous.len() >= MAX_UPDATE_REDIRECTS {
        return Err("too many redirects");
    }
    if previous.iter().any(|url| url.scheme() == "https") && next.scheme() != "https" {
        return Err("refusing insecure redirect from https");
    }
    Ok(())
}

/// Custom redirect policy shared by both metadata checks and artifact downloads.
pub(crate) fn update_redirect_policy() -> reqwest::redirect::Policy {
    reqwest::redirect::Policy::custom(|attempt| {
        match check_redirect(attempt.previous(), attempt.url()) {
            Ok(()) => attempt.follow(),
            Err(reason) => attempt.error(reason),
        }
    })
}

pub(super) fn download_client() -> Result<reqwest::Client, String> {
    ensure_crypto_provider();
    reqwest::Client::builder()
        .user_agent(UPDATER_USER_AGENT)
        .connect_timeout(UPDATER_CONNECT_TIMEOUT)
        .read_timeout(UPDATER_READ_TIMEOUT)
        .redirect(update_redirect_policy())
        .build()
        .map_err(|error| format!("failed to build update HTTP client: {error}"))
}

pub(crate) fn parse_endpoints(raw: &[serde_json::Value]) -> Result<Vec<url::Url>, String> {
    let mut endpoints = Vec::with_capacity(raw.len());
    for entry in raw {
        let text = entry
            .as_str()
            .ok_or_else(|| "updater endpoint must be a string".to_string())?;
        let parsed = url::Url::parse(text)
            .map_err(|error| format!("invalid updater endpoint {text}: {error}"))?;
        endpoints.push(parsed);
    }
    if endpoints.is_empty() {
        return Err("updater endpoints are not configured".to_string());
    }
    Ok(endpoints)
}

fn configured_endpoints(app: &tauri::AppHandle) -> Result<Vec<url::Url>, String> {
    let raw = app
        .config()
        .plugins
        .0
        .get("updater")
        .and_then(|value| value.get("endpoints"))
        .and_then(serde_json::Value::as_array)
        .ok_or_else(|| "updater endpoints are not configured".to_string())?;
    parse_endpoints(raw)
}

pub(super) fn build_updater(
    app: &tauri::AppHandle,
) -> Result<tauri_plugin_updater::Updater, String> {
    use tauri_plugin_updater::UpdaterExt;
    ensure_crypto_provider();
    let endpoints = configured_endpoints(app)?;
    app.updater_builder()
        .configure_client(|builder| {
            builder
                .user_agent(UPDATER_USER_AGENT)
                .connect_timeout(UPDATER_CONNECT_TIMEOUT)
                .read_timeout(UPDATER_READ_TIMEOUT)
                .redirect(update_redirect_policy())
        })
        .endpoints(endpoints)
        .map_err(|error| format!("invalid updater endpoints: {error}"))?
        .build()
        .map_err(|error| format!("failed to build updater: {error}"))
}

pub(super) fn update_cache_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_cache_dir()
        .map(|dir| dir.join(UPDATE_CACHE_DIR_NAME))
        .map_err(|error| format!("failed to resolve update cache directory: {error}"))
}

/// Stable cache identity keyed by signed artifact metadata rather than URL, so
/// future mirror endpoints resume the same `.part` checkpoint seamlessly.
pub(crate) fn cache_key(version: &str, target: &str, signature: &str) -> String {
    let hash = blake3::hash(format!("{version}\0{target}\0{signature}").as_bytes()).to_hex();
    format!("{version}-{target}-{hash}")
}

pub(super) fn cache_path_for(cache_dir: &Path, update: &Update) -> PathBuf {
    let key = cache_key(&update.version, &update.target, &update.signature);
    cache_dir.join(format!("{key}.part"))
}

pub(super) async fn existing_checkpoint_bytes(path: &Path) -> u64 {
    if let Ok(meta) = tokio::fs::metadata(path).await {
        return meta.len();
    }
    let backup = download::beside(path, "backup");
    tokio::fs::metadata(backup)
        .await
        .map(|meta| meta.len())
        .unwrap_or(0)
}

async fn cleanup_cache_dir(directory: &Path, keep: &[&std::ffi::OsStr]) -> Result<(), String> {
    let mut entries = match tokio::fs::read_dir(directory).await {
        Ok(entries) => entries,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(error) => {
            return Err(format!("failed to read update cache directory: {error}"));
        }
    };
    while let Some(entry) = entries
        .next_entry()
        .await
        .map_err(|error| format!("failed to scan update cache directory: {error}"))?
    {
        let file_type = entry
            .file_type()
            .await
            .map_err(|error| format!("failed to inspect cache entry: {error}"))?;
        if !file_type.is_file() {
            continue;
        }
        let name = entry.file_name();
        if keep.contains(&name.as_os_str()) {
            continue;
        }
        let text = name.to_string_lossy();
        if text.ends_with(".part") || text.ends_with(".full") || text.ends_with(".backup") {
            let _ = tokio::fs::remove_file(entry.path()).await;
        }
    }
    Ok(())
}

/// Keeps the active artifact's `.part` and `.part.backup` files while removing
/// stale checkpoints and temporary files from other releases.
pub(crate) async fn cleanup_stale_cache_files(path: &Path) -> Result<(), String> {
    let Some(directory) = path.parent() else {
        return Ok(());
    };
    let backup = download::beside(path, "backup");
    let mut keep = Vec::with_capacity(2);
    if let Some(name) = path.file_name() {
        keep.push(name);
    }
    if let Some(name) = backup.file_name() {
        keep.push(name);
    }
    cleanup_cache_dir(directory, &keep).await
}

/// Removes all updater checkpoint files (`.part`, `.full`, `.backup`) from
/// `directory` when no update is pending or active, reclaiming leftover files
/// left behind on Windows where NSIS exits the old process before post-install
/// cleanup runs.
pub(crate) async fn cleanup_all_cache_files(directory: &Path) -> Result<(), String> {
    cleanup_cache_dir(directory, &[]).await
}

/// Resolves `future` unless `token` is cancelled first, returning `None` on
/// cancellation so typed errors do not need a synthetic cancelled variant.
pub(crate) async fn run_cancellable<T>(
    token: &CancelToken,
    future: impl Future<Output = T>,
) -> Option<T> {
    if token.is_cancelled() {
        return None;
    }
    tokio::select! {
        biased;
        _ = token.cancelled() => None,
        result = future => Some(result),
    }
}

/// Runs one fallible async stage until it finishes or the token is cancelled.
#[cfg(test)]
pub(crate) async fn cancellable<T>(
    token: &CancelToken,
    future: impl Future<Output = Result<T, String>>,
) -> Result<T, String> {
    match run_cancellable(token, future).await {
        Some(result) => result,
        None => Err(CANCELLED_ERROR.to_string()),
    }
}

/// Runs one async download stage within `timeout`, preserving explicit
/// cancellation when both race.
pub(crate) async fn run_with_timeout<T>(
    timeout: Duration,
    token: &CancelToken,
    future: impl Future<Output = Result<T, String>>,
) -> Result<T, String> {
    match tokio::time::timeout(timeout, future).await {
        Ok(result) => result,
        Err(_) => {
            if token.is_cancelled() {
                Err(CANCELLED_ERROR.to_string())
            } else {
                Err("update download timed out".to_string())
            }
        }
    }
}

/// Retries transient download errors up to `max_retries` times with cancellable
/// backoff, stopping immediately on fatal errors or cancellation.
pub(crate) async fn run_with_network_retries<T, F, Fut>(
    token: &CancelToken,
    max_retries: usize,
    backoff: Duration,
    mut operation: F,
) -> Result<T, String>
where
    F: FnMut(usize) -> Fut,
    Fut: Future<Output = Result<T, DownloadError>>,
{
    for retry in 0..=max_retries {
        let Some(result) = run_cancellable(token, operation(retry)).await else {
            return Err(CANCELLED_ERROR.to_string());
        };
        match result {
            Ok(value) => return Ok(value),
            Err(DownloadError::Fatal(message)) => return Err(message),
            Err(DownloadError::Retryable(message)) => {
                if token.is_cancelled() {
                    return Err(CANCELLED_ERROR.to_string());
                }
                if retry >= max_retries {
                    return Err(message);
                }
                log::warn!(
                    "update download interrupted (retry {}/{}): {message}",
                    retry + 1,
                    max_retries
                );
                if run_cancellable(token, tokio::time::sleep(backoff))
                    .await
                    .is_none()
                {
                    return Err(CANCELLED_ERROR.to_string());
                }
            }
        }
    }
    Err("update download failed".to_string())
}

/// Distinguishes local IO read failures (keep `.part` intact) from cryptographic
/// signature failures (remove corrupt `.part`, optionally retrying from scratch).
#[derive(Debug, PartialEq, Eq)]
pub(super) enum VerifyError {
    Io(String),
    Signature(String),
}

impl VerifyError {
    pub(super) fn message(&self) -> &str {
        match self {
            Self::Io(message) | Self::Signature(message) => message,
        }
    }

    pub(super) fn into_message(self) -> String {
        match self {
            Self::Io(message) | Self::Signature(message) => message,
        }
    }
}

#[derive(Debug, PartialEq, Eq)]
pub(super) enum VerifyFailureAction {
    PreserveAndFail,
    RemoveAndRetry,
    RemoveAndFail,
}

pub(super) fn classify_verify_failure(
    error: &VerifyError,
    outcome: &Outcome,
    attempt: usize,
) -> VerifyFailureAction {
    match error {
        VerifyError::Io(_) => VerifyFailureAction::PreserveAndFail,
        VerifyError::Signature(_) => {
            if should_retry_after_verify_failure(outcome, attempt) {
                VerifyFailureAction::RemoveAndRetry
            } else {
                VerifyFailureAction::RemoveAndFail
            }
        }
    }
}

/// Applies the post-verification failure policy to `path`.
///
/// Returns `Ok(true)` when `.part` was deleted and the caller should retry a
/// fresh download, or `Err(message)` when verification is terminal.
pub(super) async fn handle_verify_failure(
    path: &Path,
    error: VerifyError,
    outcome: &Outcome,
    attempt: usize,
) -> Result<bool, String> {
    match classify_verify_failure(&error, outcome, attempt) {
        VerifyFailureAction::PreserveAndFail => Err(error.into_message()),
        VerifyFailureAction::RemoveAndRetry => {
            log::warn!(
                "update verification failed after resumed/unknown-length download (attempt {}): {}",
                attempt + 1,
                error.message()
            );
            let _ = tokio::fs::remove_file(path).await;
            Ok(true)
        }
        VerifyFailureAction::RemoveAndFail => {
            let _ = tokio::fs::remove_file(path).await;
            Err(error.into_message())
        }
    }
}

/// Verifies the minisign signature of `path` and drops the in-memory buffer
/// immediately, returning only the verified byte length.
pub(super) async fn verify_file(update: Update, path: PathBuf) -> Result<u64, VerifyError> {
    tauri::async_runtime::spawn_blocking(move || {
        let bytes = std::fs::read(&path)
            .map_err(|error| VerifyError::Io(format!("failed to read update file: {error}")))?;
        update.verify(&bytes).map_err(|error| {
            VerifyError::Signature(format!("update signature verification failed: {error}"))
        })?;
        Ok(bytes.len() as u64)
    })
    .await
    .map_err(|error| VerifyError::Io(format!("update verification task failed: {error}")))?
}

pub(crate) fn should_retry_after_verify_failure(outcome: &Outcome, attempt: usize) -> bool {
    (outcome.resumed || outcome.total.is_none()) && attempt + 1 < VERIFY_RETRY_MAX_ATTEMPTS
}
