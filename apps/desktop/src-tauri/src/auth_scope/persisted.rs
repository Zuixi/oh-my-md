//! Session and settings JSON authorization & persistence validation.

use std::path::Path;

use super::{
    assert_custom_css_authorized, assert_file_or_workspace_authorized, authorize_custom_css,
    authorize_standalone_document_file, authorize_workspace_root, is_authorized_directory,
    simplify_path_str, SESSION_UNAUTHORIZED,
};

fn json_string(value: &serde_json::Value, key: &str) -> Option<String> {
    value
        .get(key)
        .and_then(|entry| entry.as_str())
        .filter(|entry| !entry.is_empty())
        .map(str::to_owned)
}

/// Every document path a `SavedSessionState` payload references.
fn session_paths(value: &serde_json::Value) -> Vec<String> {
    let open = value.get("openPaths").and_then(|entry| entry.as_array());
    let tabs = value.get("hotExitTabs").and_then(|entry| entry.as_array());
    open.into_iter()
        .flatten()
        .filter_map(|path| path.as_str())
        .map(str::to_owned)
        .chain(
            tabs.into_iter()
                .flatten()
                .filter_map(|tab| json_string(tab, "path")),
        )
        .filter(|path| !path.is_empty())
        .collect()
}

/// Grants a restored session's folder and standalone files to the window
/// replaying it, so crash-recovered tabs and standalone documents stay readable
/// and saveable without polluting `auth.files` with workspace-covered documents.
pub fn authorize_from_session_json(window_label: &str, payload_json: &str) {
    let Ok(value) = serde_json::from_str::<serde_json::Value>(payload_json) else {
        return;
    };
    if let Some(folder) = json_string(&value, "folder") {
        if Path::new(&folder).is_dir() {
            let _ = authorize_workspace_root(window_label, Path::new(&folder));
        }
    }
    for path in session_paths(&value) {
        let _ = authorize_standalone_document_file(window_label, Path::new(&path));
    }
}

/// Grants the stylesheet a persisted settings payload points at.
pub fn authorize_from_settings_json(window_label: &str, settings_json: &str) {
    let Ok(value) = serde_json::from_str::<serde_json::Value>(settings_json) else {
        return;
    };
    if let Some(path) = json_string(&value, "customCssPath") {
        let _ = authorize_custom_css(window_label, Path::new(&path));
    }
}

pub(crate) fn validate_session_value_for_save(
    window_label: &str,
    value: &serde_json::Value,
) -> Result<(), String> {
    validate_session_values_for_save(window_label, value, None)
}

fn validate_session_values_for_save(
    window_label: &str,
    candidate: &serde_json::Value,
    existing: Option<&serde_json::Value>,
) -> Result<(), String> {
    let persisted_folder = existing
        .and_then(|value| json_string(value, "folder"))
        .map(|folder| simplify_path_str(&folder));
    let persisted_paths: Vec<String> = existing
        .map(session_paths)
        .unwrap_or_default()
        .into_iter()
        .map(|path| simplify_path_str(&path))
        .collect();
    if let Some(folder) = json_string(candidate, "folder") {
        let simplified_folder = simplify_path_str(&folder);
        let unchanged = persisted_folder.as_deref() == Some(simplified_folder.as_str());
        if !unchanged && !is_authorized_directory(Some(window_label), Path::new(&folder)) {
            return Err(SESSION_UNAUTHORIZED.into());
        }
    }
    for path in session_paths(candidate) {
        let simplified = simplify_path_str(&path);
        if persisted_paths.contains(&simplified) {
            continue;
        }
        if assert_file_or_workspace_authorized(Some(window_label), Path::new(&path)).is_err() {
            return Err(SESSION_UNAUTHORIZED.into());
        }
    }
    Ok(())
}

/// Refuses a session shard that introduces a path this window never had.
pub fn validate_session_json_for_save(
    window_label: &str,
    candidate_json: &str,
    existing_disk_json: Option<&str>,
) -> Result<(), String> {
    let candidate: serde_json::Value = serde_json::from_str(candidate_json)
        .map_err(|_| "session state is not valid JSON".to_string())?;
    let Some(existing_raw) = existing_disk_json else {
        return validate_session_value_for_save(window_label, &candidate);
    };
    let existing: Option<serde_json::Value> = serde_json::from_str(existing_raw).ok();
    validate_session_values_for_save(window_label, &candidate, existing.as_ref())
}

/// Refuses a settings write that smuggles in an unvetted `customCssPath`; the
/// already-persisted value keeps passing across simplified vs verbatim forms.
pub fn validate_settings_json_for_save(
    window_label: &str,
    candidate_json: &str,
    existing_disk_json: &str,
) -> Result<(), String> {
    let candidate: serde_json::Value = serde_json::from_str(candidate_json)
        .map_err(|_| "settings are not valid JSON".to_string())?;
    let Some(path) = json_string(&candidate, "customCssPath") else {
        return Ok(());
    };
    let simplified_candidate = simplify_path_str(&path);
    let existing: Option<serde_json::Value> = serde_json::from_str(existing_disk_json).ok();
    if existing
        .as_ref()
        .and_then(|value| json_string(value, "customCssPath"))
        .is_some_and(|persisted| simplify_path_str(&persisted) == simplified_candidate)
    {
        return Ok(());
    }
    assert_custom_css_authorized(Some(window_label), Path::new(&path)).map(|_| ())
}
