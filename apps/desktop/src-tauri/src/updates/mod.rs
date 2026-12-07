//! Rust-owned automatic updater: capability policy, resumable signature-keyed
//! downloads, minisign verification, and two-stage install coordination.
//!
//! Downloading/verifying and installing are deliberately separate commands so
//! the editor can flush open documents before replacing binaries and never
//! restarts unexpectedly while a download finishes.

mod cache;
mod download;
mod policy;
mod state;

use std::time::{SystemTime, UNIX_EPOCH};

use tauri::Manager;
use tauri_plugin_updater::Update;

use cache::{
    build_updater, cache_path_for, download_client, existing_checkpoint_bytes,
    handle_verify_failure, run_cancellable, run_with_network_retries, run_with_timeout,
    update_cache_dir, verify_file, ProgressThrottle, VerifyError, CANCELLED_ERROR,
    MAX_UPDATE_BYTES, NETWORK_RETRY_BACKOFF, NETWORK_RETRY_MAX_ATTEMPTS, UPDATER_CHECK_TIMEOUT,
    UPDATER_DOWNLOAD_TIMEOUT, VERIFY_RETRY_MAX_ATTEMPTS,
};
#[cfg(test)]
use cache::{
    cache_key, cancellable, check_redirect, cleanup_stale_cache_files, ensure_crypto_provider,
    parse_endpoints, should_retry_after_verify_failure, CancelToken,
};
pub(crate) use policy::{PrepareUpdateRestartResult, UpdateCapability};
pub(crate) use state::UpdateManager;
use state::{ActiveDownloadGuard, CheckingGuard, InstallingGuard, VerifiedUpdate};

/// Wire payload for `update_status`.
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct UpdateProcessStatus {
    pub(crate) checking: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) last_checked_at_ms: Option<u64>,
}

/// Wire payload returned by `update_check` when a newer version is available.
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
}

/// Progress stream emitted by `update_download` over a Tauri IPC `Channel`.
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
        let should_clean = {
            let mut state = manager.lock_state();
            state.record_no_update(&label, checked_at);
            state.can_clean_all_cache()
        };
        if should_clean {
            if let Ok(dir) = update_cache_dir(&app) {
                if let Err(error) = cache::cleanup_all_cache_files(&dir).await {
                    log::warn!("failed to clean leftover update cache files: {error}");
                }
            }
        }
        return Ok(None);
    };

    let cached_bytes = match update_cache_dir(&app) {
        Ok(dir) => existing_checkpoint_bytes(&cache_path_for(&dir, &update)).await,
        Err(_) => 0,
    };
    let published_at = published_at_string(&update);
    let current_version = update.current_version.clone();
    let version = update.version.clone();
    let notes = update.body.clone().unwrap_or_default();

    let generation = manager.lock_state().record_update(
        &label,
        checked_at,
        update,
        VerifiedUpdate::matches_identity,
    );

    Ok(Some(UpdateCheckInfo {
        generation,
        current_version,
        version,
        notes,
        published_at,
        cached_bytes,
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
    let (pending, checked_generation, token, already_verified) = manager
        .lock_state()
        .begin_download(&label, generation, VerifiedUpdate::matches_identity)?;
    let _active_guard = ActiveDownloadGuard(&manager);

    run_with_timeout(UPDATER_DOWNLOAD_TIMEOUT, &token, async {
        if let Some(verified) = already_verified {
            let intact = tokio::fs::metadata(&verified.path)
                .await
                .ok()
                .is_some_and(|meta| meta.is_file() && meta.len() == verified.len);
            if intact {
                let _ = on_event.send(UpdateDownloadEvent::Connecting {
                    downloaded: verified.len,
                });
                let _ = on_event.send(UpdateDownloadEvent::Verifying {
                    downloaded: verified.len,
                    total: Some(verified.len),
                });
                let Some(verify_result) = run_cancellable(
                    &token,
                    verify_file(verified.update.clone(), verified.path.clone()),
                )
                .await
                else {
                    return Err(CANCELLED_ERROR.to_string());
                };
                match verify_result {
                    Ok(len) if len == verified.len => {
                        let _ = on_event.send(UpdateDownloadEvent::Finished {
                            downloaded: len,
                            total: Some(len),
                        });
                        return Ok(());
                    }
                    Ok(_) | Err(VerifyError::Signature(_)) => {
                        let _ = tokio::fs::remove_file(&verified.path).await;
                        manager
                            .lock_state()
                            .clear_stale_verified(&label, checked_generation);
                    }
                    Err(VerifyError::Io(message)) => return Err(message),
                }
            } else {
                manager
                    .lock_state()
                    .clear_stale_verified(&label, checked_generation);
            }
        }

        let cache_dir = update_cache_dir(&app)?;
        tokio::fs::create_dir_all(&cache_dir)
            .await
            .map_err(|error| format!("failed to create update cache directory: {error}"))?;
        let path = cache_path_for(&cache_dir, &pending);
        if let Err(error) = cache::cleanup_stale_cache_files(&path).await {
            log::warn!("failed to clean stale update cache files: {error}");
        }

        let initial_cached = existing_checkpoint_bytes(&path).await;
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

            let Some(verify_result) =
                run_cancellable(&token, verify_file(pending.clone(), path.clone())).await
            else {
                return Err(CANCELLED_ERROR.to_string());
            };
            if token.is_cancelled() {
                return Err(CANCELLED_ERROR.to_string());
            }

            match verify_result {
                Ok(len) => {
                    manager.lock_state().finish_download(
                        &label,
                        checked_generation,
                        VerifiedUpdate {
                            update: pending,
                            path,
                            len,
                        },
                    )?;
                    let _ = on_event.send(UpdateDownloadEvent::Finished {
                        downloaded: outcome.downloaded,
                        total: outcome.total,
                    });
                    return Ok(());
                }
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
    tauri::async_runtime::spawn_blocking(move || {
        let bytes = std::fs::read(&install_path)
            .map_err(|error| format!("failed to read verified update file: {error}"))?;
        update
            .verify(&bytes)
            .map_err(|error| format!("update signature verification failed: {error}"))?;
        update
            .install(bytes)
            .map_err(|error| format!("update install failed: {error}"))
    })
    .await
    .map_err(|error| format!("update install task failed: {error}"))??;

    let _ = tokio::fs::remove_file(&path).await;
    manager
        .lock_state()
        .complete_install(&label, install_generation);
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
