mod app_lifecycle;
mod asset_protocol;
mod auth_scope;
mod build_info;
mod diagnostics;
mod dialogs;
mod document_links;
mod documents;
pub mod export;
mod fonts;
mod locale;
#[cfg(test)]
mod log_capture;
mod logging;
mod menu;
mod mermaid_cache;
mod mermaid_svg_safety;
mod opener;
mod page_load;
mod paste_assets;
mod recents;
mod scoped_io;
mod session_flush;
mod temp_sweep;
mod updates;
mod watcher;
mod window_bounds;
mod windows;
mod workspace;

use std::path::{Path, PathBuf};
use std::sync::Mutex;

use tauri::{Emitter, Manager};

#[cfg(test)]
use scoped_io::save_backup_path;
pub(crate) use scoped_io::{atomic_write, replace_existing};

pub(crate) const MAX_RECENT_FILES: usize = 10;

async fn blocked<T, F>(name: &str, task: F) -> Result<T, String>
where
    F: FnOnce() -> Result<T, String> + Send + 'static,
    T: Send + 'static,
{
    tauri::async_runtime::spawn_blocking(task)
        .await
        .map_err(|error| format!("{name} task failed: {error}"))?
}

#[tauri::command]
async fn watch_paths(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    paths: Vec<String>,
) -> Result<(), String> {
    if paths.len() > watcher::MAX_WATCHED_PATHS {
        return Err("too many watch paths".into());
    }
    let label = window.label().to_string();
    blocked("watch", move || {
        let canonical: Vec<PathBuf> = paths
            .iter()
            .filter_map(|path| auth_scope::authorized_watch_path(&label, Path::new(path)))
            .collect();
        watcher::set_watched_paths(&app, &label, &canonical)
    })
    .await
}

#[tauri::command]
async fn set_recent_files(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    paths: Vec<String>,
) -> Result<(), String> {
    recents::set_recent_files(app, window, paths).await
}

#[tauri::command]
fn set_view_menu_state(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    state: menu::ViewMenuState,
) {
    menu::set_window_view_state(&app, window.label(), state);
}

fn window_theme_from_arg(value: &str) -> Result<tauri::Theme, String> {
    match value {
        "light" => Ok(tauri::Theme::Light),
        "dark" => Ok(tauri::Theme::Dark),
        other => Err(format!("unknown theme: {other}")),
    }
}

#[tauri::command]
fn set_window_theme(window: tauri::WebviewWindow, theme: Option<String>) -> Result<(), String> {
    let theme = match theme {
        Some(value) => Some(window_theme_from_arg(&value)?),
        None => None,
    };
    window.set_theme(theme).map_err(|e| e.to_string())
}

pub(crate) fn startup_window_theme(raw_settings: &str) -> Option<tauri::Theme> {
    let value: serde_json::Value = serde_json::from_str(raw_settings).ok()?;
    window_theme_from_arg(value.get("theme")?.as_str()?).ok()
}

#[tauri::command]
fn session_flush_ack(app: tauri::AppHandle, window: tauri::WebviewWindow) {
    app.state::<session_flush::FlushGate>().ack(window.label());
}

#[tauri::command]
fn app_version() -> &'static str {
    env!("CARGO_PKG_VERSION")
}

#[tauri::command]
async fn create_editor_window(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    initial_paths: Option<Vec<String>>,
) -> Result<String, String> {
    let paths = initial_paths.unwrap_or_default();
    let caller = window.label().to_string();
    blocked("create editor window", move || {
        windows::create_editor_window_for_caller(&app, &caller, &paths)
    })
    .await
}

#[tauri::command]
async fn list_dir(
    window: tauri::WebviewWindow,
    path: String,
) -> Result<Vec<workspace::DirEntry>, String> {
    workspace::list_dir(path, Some(window.label().to_string())).await
}

#[tauri::command]
async fn search_markdown(
    window: tauri::WebviewWindow,
    root: String,
    query: String,
    case_sensitive: bool,
) -> Result<workspace::SearchResponse, String> {
    let label = Some(window.label().to_string());
    workspace::search_markdown(root, query, case_sensitive, label).await
}

#[tauri::command]
async fn list_markdown_files(
    window: tauri::WebviewWindow,
    root: String,
) -> Result<workspace::QuickOpenResponse, String> {
    workspace::list_markdown_files(root, Some(window.label().to_string())).await
}

#[tauri::command]
async fn snapshot_document(window: tauri::WebviewWindow, path: String) -> Result<(), String> {
    let label = Some(window.label().to_string());
    let task = move || workspace::snapshot_document(path, label);
    blocked("snapshot", task).await
}

#[tauri::command]
async fn list_snapshots(
    window: tauri::WebviewWindow,
    path: String,
) -> Result<Vec<workspace::SnapshotEntry>, String> {
    let label = Some(window.label().to_string());
    let task = move || workspace::list_snapshots(path, label);
    blocked("snapshot listing", task).await
}

#[tauri::command]
async fn read_snapshot(
    window: tauri::WebviewWindow,
    path: String,
    file_name: String,
) -> Result<String, String> {
    let label = Some(window.label().to_string());
    let task = move || workspace::read_snapshot(path, file_name, label);
    blocked("snapshot read", task).await
}

#[tauri::command]
async fn clear_snapshots(window: tauri::WebviewWindow, path: String) -> Result<(), String> {
    let label = Some(window.label().to_string());
    let task = move || workspace::clear_snapshots(path, label);
    blocked("snapshot clear", task).await
}

#[tauri::command]
async fn create_markdown(
    window: tauri::WebviewWindow,
    dir: String,
    name: String,
) -> Result<String, String> {
    let label = Some(window.label().to_string());
    let task = move || workspace::create_markdown(dir, name, label);
    blocked("create markdown", task).await
}

#[tauri::command]
async fn create_dir(
    window: tauri::WebviewWindow,
    dir: String,
    name: String,
) -> Result<String, String> {
    let label = Some(window.label().to_string());
    let task = move || workspace::create_dir(dir, name, label);
    blocked("create directory", task).await
}

#[tauri::command]
async fn rename_path(
    window: tauri::WebviewWindow,
    from: String,
    to_name: String,
) -> Result<String, String> {
    let label = Some(window.label().to_string());
    let task = move || workspace::rename_path(from, to_name, label);
    blocked("rename path", task).await
}

#[tauri::command]
async fn delete_path(window: tauri::WebviewWindow, path: String) -> Result<(), String> {
    let label = Some(window.label().to_string());
    blocked("delete path", move || workspace::delete_path(path, label)).await
}

#[tauri::command]
async fn write_recovery(
    window: tauri::WebviewWindow,
    key: String,
    path: Option<String>,
    contents: String,
    base_fingerprint: Option<String>,
) -> Result<(), String> {
    let label = window.label().to_string();
    blocked("recovery write", move || {
        if let Some(target) = path.as_deref() {
            auth_scope::assert_file_or_workspace_authorized(Some(&label), Path::new(target))?;
        }
        workspace::write_recovery(key, path, contents, base_fingerprint)
    })
    .await
}

#[tauri::command]
async fn list_recoveries(
    window: tauri::WebviewWindow,
) -> Result<Vec<workspace::RecoveryRecord>, String> {
    let label = window.label().to_string();
    blocked("recovery listing", move || {
        let records = workspace::list_recoveries()?;
        auth_scope::authorize_recovered_paths(
            &label,
            records.iter().filter_map(|record| record.path.as_deref()),
        );
        Ok(records)
    })
    .await
}

#[tauri::command]
async fn read_recovery(
    window: tauri::WebviewWindow,
    key: String,
) -> Result<workspace::RecoveryContents, String> {
    let label = window.label().to_string();
    blocked("recovery read", move || {
        let contents = workspace::read_recovery(key)?;
        auth_scope::authorize_recovered_paths(&label, contents.path.as_deref());
        Ok(contents)
    })
    .await
}

#[tauri::command]
async fn clear_recovery(key: String) -> Result<(), String> {
    blocked("recovery clear", move || workspace::clear_recovery(key)).await
}

#[tauri::command]
async fn get_settings(window: tauri::WebviewWindow) -> Result<String, String> {
    let label = window.label().to_string();
    blocked("settings read", move || {
        let raw = workspace::get_settings()?;
        auth_scope::authorize_from_settings_json(&label, &raw);
        Ok(raw)
    })
    .await
}

#[tauri::command]
async fn save_settings(window: tauri::WebviewWindow, contents: String) -> Result<(), String> {
    let label = window.label().to_string();
    blocked("settings save", move || {
        let existing = workspace::get_settings().unwrap_or_default();
        auth_scope::validate_settings_json_for_save(&label, &contents, &existing)?;
        workspace::save_settings(contents)
    })
    .await
}

#[tauri::command]
async fn get_session_state(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
) -> Result<String, String> {
    let label = window.label().to_string();
    blocked("session state read", move || {
        let lock = app.state::<workspace::SessionFileLock>();
        let _guard = lock.lock();
        get_session_state_impl(&label)
    })
    .await
}

fn get_session_state_impl(label: &str) -> Result<String, String> {
    let payload = workspace::session_payload_for(label)?.unwrap_or_else(|| "{}".to_string());
    auth_scope::authorize_from_session_json(label, &payload);
    Ok(payload)
}

#[tauri::command]
async fn save_session_state(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    contents: String,
) -> Result<(), String> {
    let label = window.label().to_string();
    let bounds = window_bounds::capture_window_bounds(&window);
    let maximized = window.is_maximized().unwrap_or(false);
    let save_app = app.clone();
    let save_label = label.clone();
    let save_contents = contents.clone();
    blocked("session state", move || {
        let lock = save_app.state::<workspace::SessionFileLock>();
        let _guard = lock.lock();
        let existing = workspace::session_payload_for(&save_label)?;
        auth_scope::validate_session_json_for_save(
            &save_label,
            &save_contents,
            existing.as_deref(),
        )?;
        workspace::save_session_shard(&save_label, &save_contents, bounds, maximized)
    })
    .await?;
    windows::update_meta_from_payload(&app, &label, &contents);
    Ok(())
}

#[tauri::command]
async fn allow_workspace_dir(
    window: tauri::WebviewWindow,
    path: String,
) -> Result<auth_scope::WorkspaceDirOutcome, String> {
    let label = window.label().to_string();
    blocked("allow workspace dir", move || {
        auth_scope::authorize_requested_workspace_dir(&label, Path::new(&path))
    })
    .await
}

#[tauri::command]
async fn allow_document_assets(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    document_path: String,
) -> Result<String, String> {
    asset_protocol::allow_document_assets(app, window, document_path).await
}

#[tauri::command]
fn take_pending_open_files(window: tauri::WebviewWindow) -> Vec<String> {
    windows::take_pending(window.label())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    logging::install_panic_hook();
    let builder = export::builder_with_export_protocol();
    builder
        .register_asynchronous_uri_scheme_protocol("omdasset", asset_protocol::serve)
        .manage(asset_protocol::AssetTokenRegistry::default())
        .plugin(tauri_plugin_single_instance::init(|app, argv, cwd| {
            let mut routed_any = false;
            for arg in argv.iter().skip(1) {
                if !arg.starts_with('-') {
                    if let Some(canonical) = windows::resolve_open_arg(arg, Some(&cwd)) {
                        windows::route_open_file(app, &canonical);
                        routed_any = true;
                    }
                }
            }
            if !routed_any {
                windows::ensure_window(app);
            }
        }))
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(documents::DocumentCoordinator::default())
        .manage(documents::DocumentVersionCache::default())
        .manage(session_flush::FlushGate::default())
        .manage(updates::UpdateManager::default())
        .manage(workspace::SessionFileLock::default())
        .manage(Mutex::<windows::WindowRegistry>::default())
        .manage(logging::ExitingState::default())
        .manage(logging::FrontendBudget::new(
            logging::LOG_FRONTEND_BUDGET_PER_SEC,
        ))
        .setup(|app| {
            let settings = workspace::get_settings().unwrap_or_default();
            logging::setup_logging(app.handle(), &settings);
            for arg in std::env::args().skip(1) {
                if !arg.starts_with('-') {
                    if let Some(canonical) = windows::resolve_open_arg(&arg, None) {
                        let _ = auth_scope::authorize_document_file("main", Path::new(&canonical));
                        windows::queue_open_file("main", &canonical);
                        let _ = app.emit_to("main", windows::OPEN_FILE_EVENT, &canonical);
                    }
                }
            }
            app.state::<asset_protocol::AssetTokenRegistry>()
                .revive_window("main");
            app.state::<Mutex<windows::WindowRegistry>>()
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .register("main");
            let startup_theme = startup_window_theme(&settings);
            if let Some(window) = app.get_webview_window("main") {
                if let Err(e) = window.set_theme(startup_theme) {
                    log::warn!("startup window theme failed: {e}");
                }
            }
            windows::restore_session_windows(app.handle(), startup_theme);
            menu::install(app)?;
            watcher::install(app.handle());
            if let Err(e) = workspace::migrate_legacy_config() {
                log::warn!("legacy config migration failed: {e}");
            }
            let sweep_app = app.handle().clone();
            tauri::async_runtime::spawn_blocking(move || {
                temp_sweep::sweep_app_dirs(&workspace::config_dir(), &workspace::recovery_dir());
                mermaid_cache::sweep_stale_staging(&sweep_app);
            });
            Ok(())
        })
        .on_window_event(|window, event| {
            if !windows::is_editor_window_label(window.label()) {
                return;
            }
            let app = window.app_handle();
            match event {
                tauri::WindowEvent::Focused(true) => {
                    let registry = app.state::<std::sync::Mutex<windows::WindowRegistry>>();
                    registry
                        .lock()
                        .unwrap_or_else(|e| e.into_inner())
                        .note_focused(window.label());
                    menu::sync_focused_window(app, window.label());
                }
                tauri::WindowEvent::Destroyed => {
                    let registry = app.state::<std::sync::Mutex<windows::WindowRegistry>>();
                    registry
                        .lock()
                        .unwrap_or_else(|e| e.into_inner())
                        .unregister(window.label());
                    auth_scope::revoke_window(window.label());
                    page_load::forget_window(window.label());
                    asset_protocol::drop_window_tokens(app, window.label());
                    let paste_state = app.state::<paste_assets::PasteAssetState>();
                    paste_assets::discard_window_batches(&paste_state, window.label());
                    windows::drop_pending(window.label());
                    workspace::drop_window_searches(window.label());
                    watcher::drop_window_watches(app, window.label());
                    menu::drop_window_state(app, window.label());
                    app.state::<updates::UpdateManager>()
                        .forget_window(window.label());
                }
                tauri::WindowEvent::DragDrop(tauri::DragDropEvent::Drop { paths, .. }) => {
                    for path in paths {
                        if path.is_dir() {
                            let _ = auth_scope::authorize_workspace_root(window.label(), path);
                        } else if documents::is_markdown_path(path) {
                            let _ = auth_scope::authorize_document_file(window.label(), path);
                        }
                    }
                }
                tauri::WindowEvent::CloseRequested { api, .. } => {
                    api.prevent_close();
                    app_lifecycle::drive_window_close(app, window.label());
                }
                _ => {}
            }
        })
        .on_page_load(page_load::on_page_load)
        .invoke_handler(tauri::generate_handler![
            documents::read_document,
            documents::read_document_version,
            documents::stat_document,
            documents::read_document_streaming,
            documents::save_document,
            scoped_io::read_custom_css,
            scoped_io::write_exported_html,
            watch_paths,
            paste_assets::write_paste_assets,
            paste_assets::commit_paste_assets,
            paste_assets::discard_paste_assets,
            opener::open_external_url,
            opener::reveal_in_finder,
            document_links::resolve_document_link,
            allow_document_assets,
            asset_protocol::revoke_document_assets,
            list_dir,
            search_markdown,
            list_markdown_files,
            snapshot_document,
            list_snapshots,
            read_snapshot,
            clear_snapshots,
            create_markdown,
            create_dir,
            rename_path,
            delete_path,
            write_recovery,
            list_recoveries,
            read_recovery,
            clear_recovery,
            get_settings,
            save_settings,
            get_session_state,
            save_session_state,
            allow_workspace_dir,
            set_recent_files,
            set_view_menu_state,
            set_window_theme,
            updates::update_capability,
            updates::prepare_update_restart,
            updates::update_status,
            updates::update_check,
            updates::update_download,
            updates::update_cancel_download,
            updates::update_install,
            updates::update_discard,
            app_lifecycle::quit_app,
            session_flush_ack,
            app_version,
            build_info::app_build_date,
            create_editor_window,
            take_pending_open_files,
            diagnostics::export_diagnostics,
            logging::log_state,
            logging::open_log_dir,
            logging::frontend::log_frontend,
            app_lifecycle::restart_app,
            menu::set_menu_locale,
            export::export_preview,
            export::cancel_export,
            fonts::list_system_fonts,
            dialogs::pick_open_markdown,
            dialogs::pick_save_markdown,
            dialogs::pick_workspace_folder,
            dialogs::pick_custom_css,
            dialogs::pick_export_path,
            recents::get_recent_files,
            recents::save_recent_files,
            recents::authorize_recent_file,
            mermaid_cache::mermaid_cache_get,
            mermaid_cache::mermaid_cache_put,
            mermaid_cache::mermaid_cache_dimensions,
            mermaid_cache::mermaid_cache_clear
        ])
        .manage(paste_assets::PasteAssetState::default())
        .build(export::app_context::context())
        .expect("error while building oh-my-md")
        .run(|app, event| {
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Opened { ref urls } = event {
                for url in urls {
                    let Ok(path) = url.to_file_path() else {
                        continue;
                    };
                    if !documents::is_markdown_path(&path) {
                        continue;
                    }
                    windows::route_open_file(app, &auth_scope::display_path_string(&path));
                }
            }
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Reopen { .. } = event {
                windows::ensure_window(app);
            }
            if let tauri::RunEvent::Exit = event {
                logging::note_clean_exit();
            }
            if let tauri::RunEvent::ExitRequested {
                code: None, api, ..
            } = event
            {
                logging::note_exit_intent(app, "user");
                let gate = app.state::<session_flush::FlushGate>();
                if gate.consume_restart_flushed() {
                    return;
                }
                if !app_lifecycle::has_editor_windows(app) {
                    return;
                }
                api.prevent_exit();
                app_lifecycle::drive_app_exit(app);
            }
        });
}

#[cfg(test)]
#[path = "lib_tests.rs"]
mod tests;
