mod cache;
mod download;
mod policy;
mod state;
mod transport;

use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

use tauri::Manager;
use tauri_plugin_updater::Update;

#[cfg(test)]
use cache::{cache_key, cancellable, should_retry_after_verify_failure, CancelToken};
use cache::{
    cache_path_for, cleanup_all_cache_files, cleanup_stale_cache_files, existing_checkpoint_bytes,
    handle_verify_failure, probe_ready, promote_to_ready, read_verified_bytes_blocking,
    ready_path_for, run_with_network_retries, run_with_timeout, update_cache_dir, update_cache_key,
    verify_file, ProgressThrottle, ReadyProbe, VerifyError, CANCELLED_ERROR, MAX_UPDATE_BYTES,
    NETWORK_RETRY_BACKOFF, NETWORK_RETRY_MAX_ATTEMPTS, UPDATER_CHECK_TIMEOUT,
    UPDATER_DOWNLOAD_TIMEOUT, UPDATER_VERIFY_TIMEOUT, VERIFY_RETRY_MAX_ATTEMPTS,
};
pub(crate) use policy::{PrepareUpdateRestartResult, UpdateCapability};
pub(crate) use state::UpdateManager;
use state::{
    ActiveDownloadGuard, CheckingGuard, InstallingGuard, VerifiedUpdate, NO_VERIFIED_UPDATE_ERROR,
};
use transport::{build_updater, download_client, validate_download_url};
#[cfg(test)]
use transport::{check_redirect, ensure_crypto_provider, parse_endpoints};

#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct UpdateProcessStatus {
    pub(crate) checking: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) last_checked_at_ms: Option<u64>,
}

#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct UpdateCheckInfo {
    pub(crate) generation: u64,
    pub(crate) current_version: String,
    pub(crate) version: String,
    pub(crate) notes: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) published_at: Option<String>,
    pub(crate) cached_bytes: u64,
    pub(crate) already_downloaded: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub(crate) enum UpdateDownloadEvent {
    #[serde(rename_all = "camelCase")]
    Connecting { downloaded: u64 },
    #[serde(rename_all = "camelCase")]
    Progress {
        downloaded: u64,
        #[serde(skip_serializing_if = "Option::is_none")]
        total: Option<u64>,
        resumed: bool,
    },
    #[serde(rename_all = "camelCase")]
    Verifying {
        downloaded: u64,
        #[serde(skip_serializing_if = "Option::is_none")]
        total: Option<u64>,
    },
    #[serde(rename_all = "camelCase")]
    Finished {
        downloaded: u64,
        #[serde(skip_serializing_if = "Option::is_none")]
        total: Option<u64>,
    },
}

fn published_at_string(update: &Update) -> Option<String> {
    update
        .raw_json
        .get("pub_date")
        .and_then(serde_json::Value::as_str)
        .map(str::to_owned)
        .or_else(|| update.date.map(|date| date.to_string()))
}

fn now_epoch_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

async fn probe_local_update_state(
    cache_dir: &Path,
    update: &Update,
) -> (Option<VerifiedUpdate>, u64) {
    let probe =
        match tokio::time::timeout(UPDATER_VERIFY_TIMEOUT, probe_ready(cache_dir, update, None))
            .await
        {
            Ok(probe) => probe,
            Err(_) => {
                log::warn!("timed out verifying cached update artifact during check");
                ReadyProbe::Absent
            }
        };
    match probe {
        ReadyProbe::Verified(verified) => {
            let len = verified.len;
            (Some(*verified), len)
        }
        ReadyProbe::Absent | ReadyProbe::Cancelled => {
            let cached_bytes = existing_checkpoint_bytes(&cache_path_for(cache_dir, update)).await;
            (None, cached_bytes)
        }
    }
}

#[tauri::command]
pub(crate) fn update_capability(_app: tauri::AppHandle) -> UpdateCapability {
    policy::resolve_update_capability()
}

#[tauri::command]
pub(crate) async fn prepare_update_restart(app: tauri::AppHandle) -> PrepareUpdateRestartResult {
    policy::run_prepare_update_restart(app).await
}

#[tauri::command]
pub(crate) fn update_status(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
) -> UpdateProcessStatus {
    app.state::<UpdateManager>().status(window.label())
}

#[tauri::command]
pub(crate) async fn update_check(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
) -> Result<Option<UpdateCheckInfo>, String> {
    policy::enforce_check_capability(&policy::resolve_update_capability())
        .map_err(|error| error.to_string())?;
    let install_supported = policy::resolve_update_capability().install;
    let label = window.label().to_owned();
    let manager = app.state::<UpdateManager>();
    let gate = manager.check_gate(&label);
    let _gate = gate.lock().await;
    manager.lock_state().begin_check(&label);
    let _checking_guard = CheckingGuard::new(&manager, label.clone());

    let updater = build_updater(&app)?;
    let checked = tokio::time::timeout(UPDATER_CHECK_TIMEOUT, updater.check())
        .await
        .map_err(|_| "update check timed out".to_string())?
        .map_err(|error| format!("update check failed: {error}"))?;
    let checked_at = now_epoch_ms();

    let Some(update) = checked else {
        let cache_lock = manager.cache_lock();
        let _cache_guard = cache_lock.lock().await;
        manager.lock_state().record_no_update(&label, checked_at);
        if manager.lock_state().can_clean_all_cache() {
            if let Ok(dir) = update_cache_dir(&app) {
                if let Err(error) = cleanup_all_cache_files(&dir).await {
                    log::warn!("failed to clean leftover update cache files: {error}");
                }
            }
        }
        return Ok(None);
    };

    let published_at = published_at_string(&update);
    let current_version = update.current_version.clone();
    let version = update.version.clone();
    let notes = update.body.clone().unwrap_or_default();

    let (generation, already_downloaded, cached_bytes) = if install_supported {
        let cache_lock = manager.cache_lock();
        let _cache_guard = cache_lock.lock().await;
        let (verified_state, cached_bytes) = match update_cache_dir(&app) {
            Ok(dir) => probe_local_update_state(&dir, &update).await,
            Err(_) => (None, 0),
        };
        let (generation, already_downloaded) =
            manager
                .lock_state()
                .record_update(&label, checked_at, update, verified_state);
        (generation, already_downloaded, cached_bytes)
    } else {
        let (generation, already_downloaded) = manager
            .lock_state()
            .record_update(&label, checked_at, update, None);
        (generation, already_downloaded, 0)
    };

    Ok(Some(UpdateCheckInfo {
        generation,
        current_version,
        version,
        notes,
        published_at,
        cached_bytes,
        already_downloaded,
    }))
}

#[tauri::command]
pub(crate) async fn update_download(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    generation: Option<u64>,
    on_event: tauri::ipc::Channel<UpdateDownloadEvent>,
) -> Result<(), String> {
    policy::enforce_install_capability(&policy::resolve_update_capability())
        .map_err(|error| error.to_string())?;
    let label = window.label().to_owned();
    let manager = app.state::<UpdateManager>();
    let (pending, checked_generation, token) =
        manager.lock_state().begin_download(&label, generation)?;
    let _active_guard = ActiveDownloadGuard(&manager);
    validate_download_url(&pending.download_url)?;

    run_with_timeout(UPDATER_DOWNLOAD_TIMEOUT, &token, async {
        let cache_dir = update_cache_dir(&app)?;
        let path = cache_path_for(&cache_dir, &pending);
        let ready_path = ready_path_for(&cache_dir, &pending);
        let cache_lock = manager.cache_lock();

        let initial_cached = {
            let _cache_guard = cache_lock.lock().await;
            tokio::fs::create_dir_all(&cache_dir)
                .await
                .map_err(|error| format!("failed to create update cache directory: {error}"))?;
            let keep_keys = manager
                .lock_state()
                .active_cache_keys(update_cache_key, |item| update_cache_key(&item.update));
            if let Err(error) = cleanup_stale_cache_files(&cache_dir, &keep_keys).await {
                log::warn!("failed to clean stale update cache files: {error}");
            }
            if let Ok(meta) = tokio::fs::symlink_metadata(&ready_path).await {
                if meta.is_file() && meta.len() > 0 && meta.len() <= MAX_UPDATE_BYTES {
                    let _ = on_event.send(UpdateDownloadEvent::Verifying {
                        downloaded: meta.len(),
                        total: Some(meta.len()),
                    });
                }
            }
            match probe_ready(&cache_dir, &pending, Some(token.clone())).await {
                ReadyProbe::Verified(verified) => {
                    if token.is_cancelled() {
                        return Err(CANCELLED_ERROR.to_string());
                    }
                    let len = verified.len;
                    manager
                        .lock_state()
                        .finish_download(&label, checked_generation, *verified)?;
                    let _ = on_event.send(UpdateDownloadEvent::Finished {
                        downloaded: len,
                        total: Some(len),
                    });
                    return Ok(());
                }
                ReadyProbe::Cancelled => return Err(CANCELLED_ERROR.to_string()),
                ReadyProbe::Absent => existing_checkpoint_bytes(&path).await,
            }
        };

        let _ = on_event.send(UpdateDownloadEvent::Connecting {
            downloaded: initial_cached,
        });
        let client = download_client()?;

        for attempt in 0..VERIFY_RETRY_MAX_ATTEMPTS {
            let outcome = run_with_network_retries(
                &token,
                NETWORK_RETRY_MAX_ATTEMPTS,
                NETWORK_RETRY_BACKOFF,
                |_| {
                    let mut throttle = ProgressThrottle::default();
                    let progress_channel = on_event.clone();
                    download::fetch(
                        &client,
                        pending.download_url.as_str(),
                        &path,
                        MAX_UPDATE_BYTES,
                        move |downloaded, total, resumed| {
                            if let Some(event) = throttle.report(downloaded, total, resumed) {
                                let _ = progress_channel.send(event);
                            }
                        },
                    )
                },
            )
            .await?;

            if token.is_cancelled() {
                return Err(CANCELLED_ERROR.to_string());
            }
            let _ = on_event.send(UpdateDownloadEvent::Verifying {
                downloaded: outcome.downloaded,
                total: outcome.total,
            });

            match verify_file(pending.clone(), path.clone(), Some(token.clone())).await {
                Ok(len) => {
                    if token.is_cancelled() {
                        return Err(CANCELLED_ERROR.to_string());
                    }
                    let _cache_guard = cache_lock.lock().await;
                    if token.is_cancelled() {
                        return Err(CANCELLED_ERROR.to_string());
                    }
                    promote_to_ready(&path, &ready_path).await?;
                    manager.lock_state().finish_download(
                        &label,
                        checked_generation,
                        VerifiedUpdate {
                            update: pending,
                            path: ready_path,
                            len,
                        },
                    )?;
                    let _ = on_event.send(UpdateDownloadEvent::Finished {
                        downloaded: len,
                        total: Some(len),
                    });
                    return Ok(());
                }
                Err(VerifyError::Cancelled) => return Err(CANCELLED_ERROR.to_string()),
                Err(error) => {
                    if handle_verify_failure(&path, error, &outcome, attempt).await? {
                        continue;
                    }
                }
            }
        }

        Err("update download did not produce a verified package".to_string())
    })
    .await
}

#[tauri::command]
pub(crate) fn update_cancel_download(app: tauri::AppHandle, window: tauri::WebviewWindow) {
    app.state::<UpdateManager>().cancel_download(window.label());
}

#[tauri::command]
pub(crate) async fn update_install(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    generation: Option<u64>,
) -> Result<(), String> {
    policy::enforce_install_capability(&policy::resolve_update_capability())
        .map_err(|error| error.to_string())?;
    let label = window.label().to_owned();
    let manager = app.state::<UpdateManager>();
    let (verified, install_generation) = manager.lock_state().begin_install(&label, generation)?;
    let _installing_guard = InstallingGuard(&manager);

    let VerifiedUpdate { update, path, .. } = verified;
    let install_path = path.clone();
    let install_result = tauri::async_runtime::spawn_blocking(move || {
        let bytes = read_verified_bytes_blocking(&update, &install_path, None)?;
        update
            .install(bytes)
            .map_err(|error| VerifyError::Io(format!("update install failed: {error}")))
    })
    .await
    .map_err(|error| format!("update install task failed: {error}"))?;

    match install_result {
        Ok(()) => {}
        Err(VerifyError::Missing(_)) => {
            let cache_lock = manager.cache_lock();
            let _cache_guard = cache_lock.lock().await;
            manager
                .lock_state()
                .clear_downloaded_path(&path, |item| &item.path);
            return Err(NO_VERIFIED_UPDATE_ERROR.to_string());
        }
        Err(error) => return Err(error.into_message()),
    }

    let cache_lock = manager.cache_lock();
    let _cache_guard = cache_lock.lock().await;
    let _ = tokio::fs::remove_file(&path).await;
    manager
        .lock_state()
        .complete_install(&label, install_generation, &path, |item| &item.path);
    Ok(())
}

#[tauri::command]
pub(crate) fn update_discard(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    generation: Option<u64>,
) {
    app.state::<UpdateManager>()
        .discard(window.label(), generation);
}

#[cfg(test)]
mod tests;
