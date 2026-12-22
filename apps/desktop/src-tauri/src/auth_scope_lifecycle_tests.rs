//! Workspace-root replacement grant-lifecycle tests.
//!
//! Split out of `auth_scope_tests.rs` so both test modules stay under the
//! module-size limit while keeping workspace-switch grant behavior together.

use super::tests::{canonical, tmp, write};
use super::*;

#[test]
fn replace_workspace_root_drops_prior_roots_while_preserving_standalone_and_css_grants() {
    let ws_old = tmp("replace-ws-old");
    let ws_new = tmp("replace-ws-new");
    let solo_dir = tmp("replace-ws-solo");
    let old_doc = ws_old.join("old.md");
    let new_doc = ws_new.join("new.md");
    let solo_doc = solo_dir.join("solo.md");
    let css = solo_dir.join("theme.css");
    for file in [&old_doc, &new_doc, &solo_doc, &css] {
        write(file);
    }

    authorize_workspace_root("switch-win", &ws_old).unwrap();
    authorize_standalone_document_file("switch-win", &old_doc).unwrap();
    authorize_standalone_document_file("switch-win", &solo_doc).unwrap();
    authorize_custom_css("switch-win", &css).unwrap();

    assert!(assert_dir_authorized(Some("switch-win"), &ws_old).is_ok());
    assert!(assert_file_or_workspace_authorized(Some("switch-win"), &old_doc).is_ok());

    let canonical_new = replace_workspace_root("switch-win", &ws_new).unwrap();
    assert_eq!(canonical_new, canonical(&ws_new));

    // Old workspace root and its documents are immediately de-authorized.
    assert!(assert_dir_authorized(Some("switch-win"), &ws_old).is_err());
    assert!(assert_file_or_workspace_authorized(Some("switch-win"), &old_doc).is_err());
    assert!(live_asset_dir_scope("switch-win", &canonical(&ws_old)).is_none());

    // New workspace root, standalone file, and custom CSS remain authorized.
    assert!(assert_dir_authorized(Some("switch-win"), &ws_new).is_ok());
    assert!(assert_file_or_workspace_authorized(Some("switch-win"), &new_doc).is_ok());
    assert!(assert_file_or_workspace_authorized(Some("switch-win"), &solo_doc).is_ok());
    assert!(assert_custom_css_authorized(Some("switch-win"), &css).is_ok());
    assert_eq!(
        matching_workspace_root("switch-win", &canonical(&ws_new)),
        Some(canonical_new)
    );

    assert!(assert_window_alive("switch-win").is_ok());
    assert!(assert_window_alive("omd-export-aux").is_err());
    revoke_window("switch-win");
    assert!(assert_window_alive("switch-win").is_err());
    assert!(replace_workspace_root("switch-win", &ws_new).is_err());

    std::fs::remove_dir_all(ws_old).ok();
    std::fs::remove_dir_all(ws_new).ok();
    std::fs::remove_dir_all(solo_dir).ok();
}

#[test]
fn switching_workspace_root_preserves_still_open_documents_from_the_previous_root() {
    let root_a = tmp("switch-open-a");
    let root_b = tmp("switch-open-b");
    let open_doc = root_a.join("open.md");
    let sibling = root_a.join("sibling.md");
    for file in [&open_doc, &sibling] {
        write(file);
    }

    authorize_workspace_root("switch-open", &root_a).unwrap();
    let open_path = display_path_string(&resolve_canonical_with_missing_tail(&open_doc).unwrap());
    crate::documents::authorize_opened_document("switch-open", &open_path, &open_path);
    assert!(assert_file_or_workspace_authorized(Some("switch-open"), &open_doc).is_ok());

    replace_workspace_root("switch-open", &root_b).unwrap();

    // The still-open tab keeps a file-level read/write grant while an unopened
    // sibling loses access together with the outgoing workspace root.
    assert!(assert_file_or_workspace_authorized(Some("switch-open"), &open_doc).is_ok());
    assert!(assert_file_writable(Some("switch-open"), &open_doc).is_ok());
    assert!(assert_file_or_workspace_authorized(Some("switch-open"), &sibling).is_err());
    assert!(assert_dir_authorized(Some("switch-open"), &root_a).is_err());

    // Closing the tab through `revoke_document_assets` revokes the preserved grant.
    revoke_document_file_if_inactive("switch-open", &open_doc, &[]);
    assert!(assert_file_or_workspace_authorized(Some("switch-open"), &open_doc).is_err());

    revoke_window("switch-open");
    std::fs::remove_dir_all(root_a).ok();
    std::fs::remove_dir_all(root_b).ok();
}
