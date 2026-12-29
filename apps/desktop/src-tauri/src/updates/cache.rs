use std::collections::HashSet;
use std::future::Future;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use tauri::Manager;
use tauri_plugin_updater::Update;

use super::download::{self, DownloadError, Outcome};
use super::state::VerifiedUpdate;
use super::UpdateDownloadEvent;

pub(super) const MAX_UPDATE_BYTES: u64 = 512 * 1024 * 1024;
pub(super) const UPDATER_CHECK_TIMEOUT: Duration = Duration::from_secs(60);
pub(super) const UPDATER_VERIFY_TIMEOUT: Duration = Duration::from_secs(30);
pub(super) const UPDATER_DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(10 * 60);
pub(super) const UPDATE_CACHE_DIR_NAME: &str = "updates";
pub(super) const VERIFY_RETRY_MAX_ATTEMPTS: usize = 3;
pub(super) const NETWORK_RETRY_MAX_ATTEMPTS: usize = 2;
pub(super) const NETWORK_RETRY_BACKOFF: Duration = Duration::from_secs(1);
pub(crate) const CANCELLED_ERROR: &str = "update download cancelled";
const PROGRESS_UNKNOWN_TOTAL_STEP_BYTES: u64 = 256 * 1024;
const VERIFY_READ_CHUNK_BYTES: usize = 64 * 1024;
const VERIFY_INITIAL_CAP_BYTES: usize = 8 * 1024 * 1024;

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
            notified.as_mut().enable();
            if self.is_cancelled() {
                return;
            }
            notified.await;
        }
    }
}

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

pub(super) fn update_cache_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_cache_dir()
        .map(|dir| dir.join(UPDATE_CACHE_DIR_NAME))
        .map_err(|error| format!("failed to resolve update cache directory: {error}"))
}

pub(crate) fn cache_key(version: &str, target: &str, signature: &str) -> String {
    let hash = blake3::hash(format!("{version}\0{target}\0{signature}").as_bytes()).to_hex();
    format!("{version}-{target}-{hash}")
}

pub(super) fn update_cache_key(update: &Update) -> String {
    cache_key(&update.version, &update.target, &update.signature)
}

pub(super) fn cache_path_for(cache_dir: &Path, update: &Update) -> PathBuf {
    cache_dir.join(format!("{}.part", update_cache_key(update)))
}

pub(super) fn ready_path_for(cache_dir: &Path, update: &Update) -> PathBuf {
    cache_dir.join(format!("{}.ready", update_cache_key(update)))
}

fn ready_backup_path(ready_path: &Path) -> PathBuf {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let name = ready_path
        .file_name()
        .and_then(|value| value.to_str())
        .unwrap_or("update.ready");
    ready_path.with_file_name(format!(".{}-{}.{name}.old", std::process::id(), nanos))
}

fn replace_file_atomic(source: &Path, target: &Path) -> Result<(), String> {
    match std::fs::rename(source, target) {
        Ok(()) => Ok(()),
        Err(first) => {
            if !cfg!(windows) {
                return Err(format!("failed to finalize verified update file: {first}"));
            }
            if std::fs::symlink_metadata(target)
                .map(|meta| meta.is_dir())
                .unwrap_or(false)
            {
                return Err(format!("failed to finalize verified update file: {first}"));
            }
            let backup = ready_backup_path(target);
            if let Err(backup_err) = std::fs::rename(target, &backup) {
                return Err(format!(
                    "failed to finalize verified update file: {first} (backup rename failed: {backup_err})"
                ));
            }
            match std::fs::rename(source, target) {
                Ok(()) => {
                    let _ = std::fs::remove_file(&backup);
                    Ok(())
                }
                Err(retry) => {
                    let _ = std::fs::rename(&backup, target);
                    Err(format!("failed to finalize verified update file: {retry}"))
                }
            }
        }
    }
}

pub(crate) async fn promote_to_ready(part_path: &Path, ready_path: &Path) -> Result<(), String> {
    let src = part_path.to_path_buf();
    let dst = ready_path.to_path_buf();
    let backup = download::beside(part_path, "backup");
    tauri::async_runtime::spawn_blocking(move || {
        replace_file_atomic(&src, &dst)?;
        let _ = std::fs::remove_file(&backup);
        Ok(())
    })
    .await
    .map_err(|error| format!("update promotion task failed: {error}"))?
}

pub(super) async fn existing_checkpoint_bytes(path: &Path) -> u64 {
    if let Ok(meta) = tokio::fs::symlink_metadata(path).await {
        if meta.is_file() && meta.len() <= MAX_UPDATE_BYTES {
            return meta.len();
        }
    }
    let backup = download::beside(path, "backup");
    tokio::fs::symlink_metadata(backup)
        .await
        .ok()
        .filter(|meta| meta.is_file() && meta.len() <= MAX_UPDATE_BYTES)
        .map(|meta| meta.len())
        .unwrap_or(0)
}

async fn cleanup_cache_dir(directory: &Path, keep: &HashSet<String>) -> Result<(), String> {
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
        let text = name.to_string_lossy();
        if keep.contains(text.as_ref()) {
            continue;
        }
        if text.ends_with(".part")
            || text.ends_with(".ready")
            || text.ends_with(".full")
            || text.ends_with(".backup")
            || text.ends_with(".old")
        {
            let _ = tokio::fs::remove_file(entry.path()).await;
        }
    }
    Ok(())
}

pub(crate) async fn cleanup_stale_cache_files(
    directory: &Path,
    keep_keys: &[String],
) -> Result<(), String> {
    let mut keep = HashSet::with_capacity(keep_keys.len() * 3);
    for key in keep_keys {
        keep.insert(format!("{key}.part"));
        keep.insert(format!("{key}.part.backup"));
        keep.insert(format!("{key}.ready"));
    }
    cleanup_cache_dir(directory, &keep).await
}

pub(crate) async fn cleanup_all_cache_files(directory: &Path) -> Result<(), String> {
    cleanup_cache_dir(directory, &HashSet::new()).await
}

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

#[derive(Debug, PartialEq, Eq)]
pub(super) enum VerifyError {
    Cancelled,
    Missing(String),
    Io(String),
    Signature(String),
}

impl VerifyError {
    pub(super) fn message(&self) -> &str {
        match self {
            Self::Cancelled => CANCELLED_ERROR,
            Self::Missing(message) | Self::Io(message) | Self::Signature(message) => message,
        }
    }

    pub(super) fn into_message(self) -> String {
        match self {
            Self::Cancelled => CANCELLED_ERROR.to_string(),
            Self::Missing(message) | Self::Io(message) | Self::Signature(message) => message,
        }
    }
}

pub(super) enum ReadyProbe {
    Verified(Box<VerifiedUpdate>),
    Absent,
    Cancelled,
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
        VerifyError::Cancelled | VerifyError::Missing(_) | VerifyError::Io(_) => {
            VerifyFailureAction::PreserveAndFail
        }
        VerifyError::Signature(_) => {
            if should_retry_after_verify_failure(outcome, attempt) {
                VerifyFailureAction::RemoveAndRetry
            } else {
                VerifyFailureAction::RemoveAndFail
            }
        }
    }
}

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
            let _ = tokio::fs::remove_file(download::beside(path, "backup")).await;
            Ok(true)
        }
        VerifyFailureAction::RemoveAndFail => {
            let _ = tokio::fs::remove_file(path).await;
            let _ = tokio::fs::remove_file(download::beside(path, "backup")).await;
            Err(error.into_message())
        }
    }
}

pub(super) fn read_bounded_regular_file(
    path: &Path,
    max_bytes: u64,
    cancel: Option<&CancelToken>,
) -> Result<Vec<u8>, VerifyError> {
    if cancel.is_some_and(CancelToken::is_cancelled) {
        return Err(VerifyError::Cancelled);
    }
    let (mut file, meta) = crate::scoped_io::open_regular_file_nofollow(path).map_err(|error| {
        let message = format!("failed to open update file: {error}");
        if error.kind() == std::io::ErrorKind::NotFound {
            VerifyError::Missing(message)
        } else {
            VerifyError::Io(message)
        }
    })?;
    let declared = meta.len();
    if declared == 0 {
        return Err(VerifyError::Signature("update file is empty".to_string()));
    }
    if declared > max_bytes {
        return Err(VerifyError::Signature(format!(
            "update file ({declared} bytes) exceeds maximum allowed size ({max_bytes} bytes)"
        )));
    }
    let initial_cap = usize::try_from(declared)
        .unwrap_or(VERIFY_INITIAL_CAP_BYTES)
        .min(VERIFY_INITIAL_CAP_BYTES);
    let mut bytes = Vec::new();
    bytes.try_reserve(initial_cap).map_err(|error| {
        VerifyError::Io(format!(
            "failed to allocate memory for update file: {error}"
        ))
    })?;

    let mut chunk = [0u8; VERIFY_READ_CHUNK_BYTES];
    loop {
        if cancel.is_some_and(CancelToken::is_cancelled) {
            return Err(VerifyError::Cancelled);
        }
        match file.read(&mut chunk) {
            Ok(0) => break,
            Ok(n) => {
                let next_len = (bytes.len() as u64).saturating_add(n as u64);
                if next_len > max_bytes {
                    return Err(VerifyError::Signature(format!(
                        "update file exceeds maximum allowed size ({max_bytes} bytes)"
                    )));
                }
                bytes.try_reserve(n).map_err(|error| {
                    VerifyError::Io(format!(
                        "failed to allocate memory for update file: {error}"
                    ))
                })?;
                bytes.extend_from_slice(&chunk[..n]);
            }
            Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(error) => {
                return Err(VerifyError::Io(format!(
                    "failed to read update file: {error}"
                )));
            }
        }
    }
    if cancel.is_some_and(CancelToken::is_cancelled) {
        return Err(VerifyError::Cancelled);
    }
    Ok(bytes)
}

pub(super) fn read_verified_bytes_blocking(
    update: &Update,
    path: &Path,
    cancel: Option<&CancelToken>,
) -> Result<Vec<u8>, VerifyError> {
    let bytes = read_bounded_regular_file(path, MAX_UPDATE_BYTES, cancel)?;
    update.verify(&bytes).map_err(|error| {
        VerifyError::Signature(format!("update signature verification failed: {error}"))
    })?;
    if cancel.is_some_and(CancelToken::is_cancelled) {
        return Err(VerifyError::Cancelled);
    }
    Ok(bytes)
}

pub(super) async fn verify_file(
    update: Update,
    path: PathBuf,
    cancel: Option<CancelToken>,
) -> Result<u64, VerifyError> {
    tauri::async_runtime::spawn_blocking(move || {
        let bytes = read_verified_bytes_blocking(&update, &path, cancel.as_ref())?;
        Ok(bytes.len() as u64)
    })
    .await
    .map_err(|error| VerifyError::Io(format!("update verification task failed: {error}")))?
}

pub(super) async fn probe_ready(
    cache_dir: &Path,
    update: &Update,
    cancel: Option<CancelToken>,
) -> ReadyProbe {
    let ready_path = ready_path_for(cache_dir, update);
    let meta = match tokio::fs::symlink_metadata(&ready_path).await {
        Ok(meta) => meta,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return ReadyProbe::Absent,
        Err(error) => {
            log::warn!("failed to inspect ready update file: {error}");
            return ReadyProbe::Absent;
        }
    };
    if !meta.is_file() || meta.len() == 0 || meta.len() > MAX_UPDATE_BYTES {
        if meta.is_file() {
            let _ = tokio::fs::remove_file(&ready_path).await;
        }
        return ReadyProbe::Absent;
    }
    match verify_file(update.clone(), ready_path.clone(), cancel).await {
        Ok(len) => ReadyProbe::Verified(Box::new(VerifiedUpdate {
            update: update.clone(),
            path: ready_path,
            len,
        })),
        Err(VerifyError::Cancelled) => ReadyProbe::Cancelled,
        Err(VerifyError::Missing(_)) => ReadyProbe::Absent,
        Err(VerifyError::Signature(_)) => {
            let _ = tokio::fs::remove_file(&ready_path).await;
            ReadyProbe::Absent
        }
        Err(VerifyError::Io(message)) => {
            log::warn!("failed to verify ready update file: {message}");
            ReadyProbe::Absent
        }
    }
}

pub(crate) fn should_retry_after_verify_failure(outcome: &Outcome, attempt: usize) -> bool {
    (outcome.resumed || outcome.total.is_none()) && attempt + 1 < VERIFY_RETRY_MAX_ATTEMPTS
}
