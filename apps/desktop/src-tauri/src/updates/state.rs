//! Per-window generation-tagged updater state and process-wide concurrency locks.
//!
//! Each editor window owns its own checked (`pending`) and verified (`downloaded`)
//! update slots so checking, discarding, or closing one window cannot interfere
//! with another window's active update flow. Download and install execution
//! remain single-flight across the process to protect shared cache files and
//! binary replacement.

use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use tauri_plugin_updater::Update;

use super::cache::CancelToken;
use super::UpdateProcessStatus;

pub(super) const STALE_HANDLE_ERROR: &str = "stale update handle; please check for updates again";
const BUSY_ERROR: &str = "an update download or install is already in progress";

/// Lightweight handle to one signature-verified package on disk.
///
/// Keeps only metadata and path in RAM; `update_install` re-reads and
/// re-verifies `path` immediately before installing to close the TOCTOU gap.
#[derive(Clone)]
pub(super) struct VerifiedUpdate {
    pub(super) update: Update,
    pub(super) path: PathBuf,
    pub(super) len: u64,
}

impl VerifiedUpdate {
    pub(super) fn matches_identity(&self, update: &Update) -> bool {
        self.update.version == update.version
            && self.update.target == update.target
            && self.update.signature == update.signature
    }
}

/// Generation-tagged slots for one window's active checked and verified updates.
///
/// Each completed `update_check` in a window increments its `generation` so a
/// superseded handle cannot download, install, or wipe a newer check's state.
pub(super) struct UpdateSlots<P = Update, D = VerifiedUpdate> {
    pub(super) generation: u64,
    pub(super) checking: bool,
    pub(super) last_checked_at_ms: Option<u64>,
    pub(super) pending: Option<P>,
    pub(super) downloaded: Option<D>,
}

impl<P, D> Default for UpdateSlots<P, D> {
    fn default() -> Self {
        Self {
            generation: 0,
            checking: false,
            last_checked_at_ms: None,
            pending: None,
            downloaded: None,
        }
    }
}

impl<P, D> UpdateSlots<P, D> {
    pub(super) fn advance_generation(&mut self) -> u64 {
        self.generation = self.generation.wrapping_add(1);
        self.generation
    }

    pub(super) fn matches_generation(&self, expected: Option<u64>) -> bool {
        expected.is_none_or(|generation| generation == self.generation)
    }

    pub(super) fn discard(&mut self, generation: Option<u64>) {
        if !self.matches_generation(generation) {
            return;
        }
        self.pending = None;
        self.downloaded = None;
    }
}

pub(super) struct UpdateState<P = Update, D = VerifiedUpdate> {
    pub(super) slots_by_window: BTreeMap<String, UpdateSlots<P, D>>,
    pub(super) check_gates: BTreeMap<String, Arc<tokio::sync::Mutex<()>>>,
    pub(super) active_download: Option<(String, CancelToken)>,
    pub(super) installing: bool,
}

impl<P, D> Default for UpdateState<P, D> {
    fn default() -> Self {
        Self {
            slots_by_window: BTreeMap::new(),
            check_gates: BTreeMap::new(),
            active_download: None,
            installing: false,
        }
    }
}

impl<P: Clone, D: Clone> UpdateState<P, D> {
    pub(super) fn check_gate(&mut self, label: &str) -> Arc<tokio::sync::Mutex<()>> {
        self.check_gates
            .entry(label.to_owned())
            .or_default()
            .clone()
    }

    pub(super) fn begin_check(&mut self, label: &str) {
        self.slots_by_window
            .entry(label.to_owned())
            .or_default()
            .checking = true;
    }

    pub(super) fn end_check(&mut self, label: &str) {
        if let Some(slots) = self.slots_by_window.get_mut(label) {
            slots.checking = false;
        }
    }

    pub(super) fn status(&self, label: &str) -> UpdateProcessStatus {
        self.slots_by_window
            .get(label)
            .map(|slots| UpdateProcessStatus {
                checking: slots.checking,
                last_checked_at_ms: slots.last_checked_at_ms,
            })
            .unwrap_or(UpdateProcessStatus {
                checking: false,
                last_checked_at_ms: None,
            })
    }

    pub(super) fn record_no_update(&mut self, label: &str, checked_at: u64) {
        let slots = self.slots_by_window.entry(label.to_owned()).or_default();
        slots.last_checked_at_ms = Some(checked_at);
        slots.advance_generation();
        slots.pending = None;
        slots.downloaded = None;
    }

    pub(super) fn record_update(
        &mut self,
        label: &str,
        checked_at: u64,
        update: P,
        same_identity: impl FnOnce(&D, &P) -> bool,
    ) -> u64 {
        let slots = self.slots_by_window.entry(label.to_owned()).or_default();
        slots.last_checked_at_ms = Some(checked_at);
        let generation = slots.advance_generation();
        if !slots
            .downloaded
            .as_ref()
            .is_some_and(|existing| same_identity(existing, &update))
        {
            slots.downloaded = None;
        }
        slots.pending = Some(update);
        generation
    }

    pub(super) fn begin_download(
        &mut self,
        label: &str,
        expected_generation: Option<u64>,
        same_identity: impl FnOnce(&D, &P) -> bool,
    ) -> Result<(P, u64, CancelToken, Option<D>), String> {
        if self.active_download.is_some() || self.installing {
            return Err(BUSY_ERROR.to_string());
        }
        let Some(slots) = self.slots_by_window.get(label) else {
            return Err(if expected_generation.is_some() {
                STALE_HANDLE_ERROR.to_string()
            } else {
                "no pending update to download".to_string()
            });
        };
        if !slots.matches_generation(expected_generation) {
            return Err(STALE_HANDLE_ERROR.to_string());
        }
        let pending = slots
            .pending
            .clone()
            .ok_or_else(|| "no pending update to download".to_string())?;
        let already_verified = slots
            .downloaded
            .as_ref()
            .filter(|existing| same_identity(existing, &pending))
            .cloned();
        let generation = slots.generation;
        let token = CancelToken::new();
        self.active_download = Some((label.to_owned(), token.clone()));
        Ok((pending, generation, token, already_verified))
    }

    pub(super) fn finish_download(
        &mut self,
        label: &str,
        expected_generation: u64,
        verified: D,
    ) -> Result<(), String> {
        let Some(slots) = self.slots_by_window.get_mut(label) else {
            return Err(STALE_HANDLE_ERROR.to_string());
        };
        if slots.generation != expected_generation {
            return Err(STALE_HANDLE_ERROR.to_string());
        }
        slots.downloaded = Some(verified);
        Ok(())
    }

    pub(super) fn clear_stale_verified(&mut self, label: &str, expected_generation: u64) {
        if let Some(slots) = self.slots_by_window.get_mut(label) {
            if slots.generation == expected_generation {
                slots.downloaded = None;
            }
        }
    }

    pub(super) fn cancel_download(&mut self, label: &str) {
        if let Some((owner, token)) = self.active_download.as_ref() {
            if owner == label {
                token.cancel();
            }
        }
    }

    pub(super) fn begin_install(
        &mut self,
        label: &str,
        expected_generation: Option<u64>,
    ) -> Result<(D, u64), String> {
        if self.active_download.is_some() || self.installing {
            return Err(BUSY_ERROR.to_string());
        }
        let Some(slots) = self.slots_by_window.get(label) else {
            return Err(if expected_generation.is_some() {
                STALE_HANDLE_ERROR.to_string()
            } else {
                "no verified update is ready to install".to_string()
            });
        };
        if !slots.matches_generation(expected_generation) {
            return Err(STALE_HANDLE_ERROR.to_string());
        }
        let verified = slots
            .downloaded
            .clone()
            .ok_or_else(|| "no verified update is ready to install".to_string())?;
        let generation = slots.generation;
        self.installing = true;
        Ok((verified, generation))
    }

    pub(super) fn complete_install(&mut self, label: &str, expected_generation: u64) {
        if let Some(slots) = self.slots_by_window.get_mut(label) {
            if slots.generation == expected_generation {
                slots.downloaded = None;
                slots.pending = None;
            }
        }
    }

    pub(super) fn discard(&mut self, label: &str, generation: Option<u64>) {
        if let Some(slots) = self.slots_by_window.get_mut(label) {
            slots.discard(generation);
        }
    }

    pub(super) fn can_clean_all_cache(&self) -> bool {
        self.active_download.is_none()
            && !self.installing
            && self
                .slots_by_window
                .values()
                .all(|slots| slots.pending.is_none() && slots.downloaded.is_none())
    }

    pub(super) fn forget_window(&mut self, label: &str) {
        self.cancel_download(label);
        self.slots_by_window.remove(label);
        self.check_gates.remove(label);
    }
}

/// Process-wide updater state managed by Tauri.
#[derive(Default)]
pub(crate) struct UpdateManager {
    state: Mutex<UpdateState>,
}

impl UpdateManager {
    pub(super) fn lock_state(&self) -> std::sync::MutexGuard<'_, UpdateState> {
        self.state.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub(super) fn check_gate(&self, label: &str) -> Arc<tokio::sync::Mutex<()>> {
        self.lock_state().check_gate(label)
    }

    pub(crate) fn status(&self, label: &str) -> UpdateProcessStatus {
        self.lock_state().status(label)
    }

    pub(crate) fn cancel_download(&self, label: &str) {
        self.lock_state().cancel_download(label);
    }

    pub(crate) fn discard(&self, label: &str, generation: Option<u64>) {
        self.lock_state().discard(label, generation);
    }

    /// Releases per-window update slots and cancels any download owned by `label`.
    pub(crate) fn forget_window(&self, label: &str) {
        self.lock_state().forget_window(label);
    }
}

pub(super) struct CheckingGuard<'a> {
    manager: &'a UpdateManager,
    label: String,
}

impl<'a> CheckingGuard<'a> {
    pub(super) fn new(manager: &'a UpdateManager, label: String) -> Self {
        Self { manager, label }
    }
}

impl Drop for CheckingGuard<'_> {
    fn drop(&mut self) {
        self.manager.lock_state().end_check(&self.label);
    }
}

pub(super) struct ActiveDownloadGuard<'a>(pub(super) &'a UpdateManager);
impl Drop for ActiveDownloadGuard<'_> {
    fn drop(&mut self) {
        self.0.lock_state().active_download = None;
    }
}

pub(super) struct InstallingGuard<'a>(pub(super) &'a UpdateManager);
impl Drop for InstallingGuard<'_> {
    fn drop(&mut self) {
        self.0.lock_state().installing = false;
    }
}

#[cfg(test)]
#[path = "state_tests.rs"]
mod tests;
