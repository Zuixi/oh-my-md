//! Typed outcome for a webview-requested workspace directory grant.
//!
//! `allow_workspace_dir` answers with either the folder the window may use or a
//! normal `NotPromotable` refusal. The renderer treats the refusal as "stay
//! standalone" and shows no error toast; Rust remains the only authority that
//! decides which folders may become a workspace.

use std::path::{Path, PathBuf};

use serde::Serialize;

use super::{display_path_string, push_unique, scopes, workspace_directory};

/// Result of `allow_workspace_dir`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum WorkspaceDirOutcome {
    #[serde(rename_all = "camelCase")]
    Granted {
        folder: String,
    },
    NotPromotable,
}

impl WorkspaceDirOutcome {
    pub(crate) fn granted(directory: &Path) -> Self {
        Self::Granted {
            folder: display_path_string(directory),
        }
    }
}

/// Validates a webview-requested workspace grant. Only two requests are
/// legitimate: a folder a trusted Rust origin already granted (native picker,
/// restored session) or a descendant of one, or — for the first standalone file
/// of an empty window — that file's own parent folder, which is how the sidebar
/// reveals a lone document. The filesystem root and `$HOME` are never promoted
/// implicitly, so a compromised webview cannot turn the user profile into a
/// workspace; those with no grant answer `NotPromotable` (a normal outcome, not
/// an error).
pub fn authorize_requested_workspace_dir(
    window_label: &str,
    path: &Path,
) -> Result<WorkspaceDirOutcome, String> {
    let directory = workspace_directory(path)?;
    let lexical = PathBuf::from(display_path_string(path));
    let mut store = scopes();
    let auth = store.auth_mut(window_label)?;
    if auth.roots.contains(&directory) {
        push_unique(&mut auth.lexical_roots, lexical);
        return Ok(WorkspaceDirOutcome::granted(&directory));
    }
    // A descendant of an already-authorized root is already inside the
    // workspace: keep the existing (deepest) root as the folder and never add
    // a second root.
    if let Some(existing) = auth
        .roots
        .iter()
        .filter(|root| super::strip_prefix_components(&directory, root).is_some())
        .max_by_key(|root| root.as_os_str().len())
        .cloned()
    {
        return Ok(WorkspaceDirOutcome::granted(&existing));
    }
    let home = dirs::home_dir().and_then(|home| std::fs::canonicalize(home).ok());
    let standalone_parent = auth.roots.is_empty()
        && directory.parent().is_some()
        && home.as_deref() != Some(directory.as_path())
        && auth
            .files
            .iter()
            .any(|file| file.parent() == Some(directory.as_path()));
    if !standalone_parent {
        return Ok(WorkspaceDirOutcome::NotPromotable);
    }
    auth.roots.push(directory.clone());
    push_unique(&mut auth.lexical_roots, lexical);
    Ok(WorkspaceDirOutcome::granted(&directory))
}
