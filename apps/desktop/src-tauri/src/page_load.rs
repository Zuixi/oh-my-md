//! Per-window reload detection for editor webviews.
//!
//! `WindowEvent::Destroyed` never fires when a webview reloads (the
//! ErrorBoundary reload, renderer crash recovery), so per-window Rust state
//! minted before the reload survives while the reloaded renderer re-authenticates
//! through `get_session_state`. Tauri invokes this hook for every navigation.
//! The first `Started` for a label is the window's initial mount and must keep
//! grants minted by setup (CLI/OS open, session restore); every later `Started`
//! is a reload and drops that window's transient state without tombstoning it.

use std::collections::HashSet;
use std::sync::{LazyLock, Mutex};

use tauri::webview::{PageLoadEvent, PageLoadPayload};
use tauri::{AppHandle, Manager, Webview};

static LOADED_ONCE: LazyLock<Mutex<HashSet<String>>> = LazyLock::new(|| Mutex::new(HashSet::new()));

/// Returns `true` when `label` is a live editor window whose initial page load
/// already happened, so this load is a reload that must reset transient state.
pub(crate) fn should_reset_on_started(label: &str) -> bool {
    if !crate::windows::is_editor_window_label(label) {
        return false;
    }
    let mut loaded = LOADED_ONCE.lock().unwrap_or_else(|e| e.into_inner());
    !loaded.insert(label.to_string())
}

/// Drops the first-load marker when the window is destroyed so a later window
/// reusing the label starts clean.
pub(crate) fn forget_window(label: &str) {
    LOADED_ONCE
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .remove(label);
}

/// Builder-level page-load hook (`Builder::on_page_load`).
pub(crate) fn on_page_load(webview: &Webview, payload: &PageLoadPayload<'_>) {
    if !matches!(payload.event(), PageLoadEvent::Started) {
        return;
    }
    let label = webview.label();
    if !should_reset_on_started(label) {
        return;
    }
    reset_reloaded_window(webview.app_handle(), label);
}

fn reset_reloaded_window(app: &AppHandle, label: &str) {
    crate::auth_scope::reset_window_grants(label);
    crate::asset_protocol::reset_window_tokens(app, label);
    let paste_state = app.state::<crate::paste_assets::PasteAssetState>();
    crate::paste_assets::discard_window_batches(&paste_state, label);
    crate::workspace::drop_window_searches(label);
    crate::watcher::clear_window_watches(app, label);
    crate::menu::drop_window_state(app, label);
    app.state::<crate::updates::UpdateManager>()
        .forget_window(label);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn initial_page_load_is_not_a_reset_but_a_reload_is() {
        let label = "editor-page-load-tracker";
        assert!(!should_reset_on_started(label));
        assert!(should_reset_on_started(label));
        forget_window(label);
        // A fresh window reusing the label gets the initial-load exemption again.
        assert!(!should_reset_on_started(label));
        forget_window(label);
    }

    #[test]
    fn export_host_labels_never_count_as_editor_reloads() {
        let label = "omd-export-page-load";
        assert!(!should_reset_on_started(label));
        assert!(!should_reset_on_started(label));
    }
}
