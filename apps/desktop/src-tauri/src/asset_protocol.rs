//! Document-bound tokenized `omdasset` protocol (Security Model §6).
//!
//! Replaces Tauri's process-global `assetProtocol` scope with per-window,
//! revocable 128-bit CSPRNG directory tokens (`omdasset://localhost/<token>?src=<encoded>`
//! on macOS/Linux, `http://omdasset.localhost/<token>?src=<encoded>` on Windows,
//! with compatibility fallback for legacy `/<token>/<rel>` paths).
//!
//! Concurrency & security invariants:
//! - Fast in-memory request validation (`OPTIONS`, method check, `Sec-Fetch-Dest`,
//!   app-origin CORS allowlist, single-pass per-segment percent-decoding, token
//!   lookup, `caller_label == token_window_label` WebView binding, live
//!   `auth_scope`, pure-memory lexical workspace-root containment, and lexical
//!   web-image extension allowlist) runs synchronously in `serve` with zero
//!   filesystem syscalls — blocking Windows outbound SMB/UNC NTLM leaks before
//!   `canonicalize` can ever run.
//! - Blocking disk reads are gated by a 16-permit `tokio::sync::Semaphore` so
//!   pages with hundreds of `<img>` tags cannot exhaust memory or Tokio's
//!   blocking pool, and open resolved targets via `open_regular_file_nofollow`.

use std::borrow::Cow;
use std::collections::{HashMap, HashSet, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, RwLock};

use http::{header, Method, Request, Response, StatusCode};
use tauri::Manager;
use tokio::sync::Semaphore;

mod resolve;
pub(crate) use resolve::execute_asset_read;
use resolve::resolve_markdown_asset_src;

pub(crate) const MAX_ASSET_DIRS_PER_WINDOW: usize = 256;
pub(crate) const MAX_ASSET_IMAGE_BYTES: u64 = 10 * 1024 * 1024;
pub(crate) const MAX_CONCURRENT_ASSET_READS: usize = 16;
pub(crate) const OMDASSET_TOKEN_STATUS_HEADER: &str = "x-omd-token-status";
pub(crate) const OMDASSET_TOKEN_EXPIRED: &str = "expired";

const MAX_DESTROYED_WINDOW_TOMBSTONES: usize = 1024;
const TOKEN_HEX_LEN: usize = 32;
const ALLOWED_METHODS: &str = "GET, HEAD, OPTIONS";
const SVG_SANDBOX_CSP: &str =
    "default-src 'none'; img-src data:; style-src 'unsafe-inline'; sandbox";
const ALLOWED_IMAGE_EXTENSIONS: &[&str] = &[
    "png", "jpg", "jpeg", "gif", "webp", "avif", "bmp", "ico", "svg",
];

struct DirToken {
    token: String,
    last_access: Arc<AtomicU64>,
}

struct TokenGrant {
    window_label: String,
    doc_dir: PathBuf,
    last_access: Arc<AtomicU64>,
}

#[derive(Default)]
struct RegistryInner {
    clock: AtomicU64,
    by_window: HashMap<String, HashMap<PathBuf, DirToken>>,
    by_token: HashMap<String, TokenGrant>,
    destroyed: HashSet<String>,
    destroyed_order: VecDeque<String>,
}

impl RegistryInner {
    fn next_stamp(&self) -> u64 {
        self.clock.fetch_add(1, Ordering::Relaxed).wrapping_add(1)
    }

    fn touch(&self, window_label: &str, canonical_doc_dir: &Path) -> Option<String> {
        let existing = self
            .by_window
            .get(window_label)
            .and_then(|dirs| dirs.get(canonical_doc_dir))?;
        existing
            .last_access
            .store(self.next_stamp(), Ordering::Relaxed);
        Some(existing.token.clone())
    }

    fn record_destroyed(&mut self, window_label: &str) {
        if self.destroyed.insert(window_label.to_owned()) {
            if self.destroyed_order.len() >= MAX_DESTROYED_WINDOW_TOMBSTONES {
                if let Some(oldest) = self.destroyed_order.pop_front() {
                    self.destroyed.remove(&oldest);
                }
            }
            self.destroyed_order.push_back(window_label.to_owned());
        }
    }
}

/// Per-window bounded registry mapping 128-bit hex tokens to canonical document
/// directories, paired with a bounded concurrency semaphore for disk reads.
#[derive(Clone)]
pub struct AssetTokenRegistry {
    inner: Arc<RwLock<RegistryInner>>,
    read_semaphore: Arc<Semaphore>,
}

impl Default for AssetTokenRegistry {
    fn default() -> Self {
        Self {
            inner: Arc::new(RwLock::new(RegistryInner::default())),
            read_semaphore: Arc::new(Semaphore::new(MAX_CONCURRENT_ASSET_READS)),
        }
    }
}

impl AssetTokenRegistry {
    pub(crate) fn read_semaphore(&self) -> Arc<Semaphore> {
        Arc::clone(&self.read_semaphore)
    }

    /// Returns the existing token for `(window_label, canonical_doc_dir)` (bumping
    /// its LRU access stamp) or mints a fresh 128-bit CSPRNG token, refusing
    /// destroyed window labels so late async tasks never resurrect grants.
    pub(crate) fn grant_or_reuse(
        &self,
        window_label: &str,
        canonical_doc_dir: PathBuf,
    ) -> Result<String, String> {
        {
            let inner = self.inner.read().unwrap_or_else(|e| e.into_inner());
            if inner.destroyed.contains(window_label) {
                return Err("window has been destroyed".into());
            }
            if let Some(token) = inner.touch(window_label, &canonical_doc_dir) {
                return Ok(token);
            }
        }

        let mut candidate = mint_token()?;
        let mut inner = self.inner.write().unwrap_or_else(|e| e.into_inner());
        if inner.destroyed.contains(window_label) {
            return Err("window has been destroyed".into());
        }
        if let Some(token) = inner.touch(window_label, &canonical_doc_dir) {
            return Ok(token);
        }
        while inner.by_token.contains_key(&candidate) {
            candidate = mint_token()?;
        }

        let stamp = Arc::new(AtomicU64::new(inner.next_stamp()));

        let evicted_token = {
            let window_dirs = inner.by_window.entry(window_label.to_owned()).or_default();
            if window_dirs.len() >= MAX_ASSET_DIRS_PER_WINDOW {
                let lru_dir = window_dirs
                    .iter()
                    .min_by_key(|(_, entry)| entry.last_access.load(Ordering::Relaxed))
                    .map(|(dir, _)| dir.clone());
                lru_dir
                    .and_then(|dir| window_dirs.remove(&dir))
                    .map(|evicted| evicted.token)
            } else {
                None
            }
        };
        if let Some(old_token) = evicted_token {
            inner.by_token.remove(&old_token);
        }

        inner
            .by_window
            .entry(window_label.to_owned())
            .or_default()
            .insert(
                canonical_doc_dir.clone(),
                DirToken {
                    token: candidate.clone(),
                    last_access: Arc::clone(&stamp),
                },
            );
        inner.by_token.insert(
            candidate.clone(),
            TokenGrant {
                window_label: window_label.to_owned(),
                doc_dir: canonical_doc_dir,
                last_access: stamp,
            },
        );
        Ok(candidate)
    }

    pub(crate) fn resolve(&self, token: &str) -> Option<(String, PathBuf)> {
        let inner = self.inner.read().unwrap_or_else(|e| e.into_inner());
        let grant = inner.by_token.get(token)?;
        grant
            .last_access
            .store(inner.next_stamp(), Ordering::Relaxed);
        Some((grant.window_label.clone(), grant.doc_dir.clone()))
    }

    pub(crate) fn revoke_directory(&self, window_label: &str, canonical_doc_dir: &Path) {
        let mut inner = self.inner.write().unwrap_or_else(|e| e.into_inner());
        let removed_token = inner
            .by_window
            .get_mut(window_label)
            .and_then(|dirs| dirs.remove(canonical_doc_dir))
            .map(|entry| entry.token);
        if let Some(token) = removed_token {
            inner.by_token.remove(&token);
        }
    }

    pub(crate) fn drop_window(&self, window_label: &str) {
        let mut inner = self.inner.write().unwrap_or_else(|e| e.into_inner());
        if let Some(dirs) = inner.by_window.remove(window_label) {
            for (_, entry) in dirs {
                inner.by_token.remove(&entry.token);
            }
        }
        inner.record_destroyed(window_label);
    }

    /// Clears a live window's tokens when its webview reloads, without
    /// tombstoning the label. Destroyed windows keep their tombstone.
    pub(crate) fn reset_window(&self, window_label: &str) {
        let mut inner = self.inner.write().unwrap_or_else(|e| e.into_inner());
        if inner.destroyed.contains(window_label) {
            return;
        }
        if let Some(dirs) = inner.by_window.remove(window_label) {
            for (_, entry) in dirs {
                inner.by_token.remove(&entry.token);
            }
        }
    }

    pub(crate) fn revive_window(&self, window_label: &str) {
        let mut inner = self.inner.write().unwrap_or_else(|e| e.into_inner());
        if inner.destroyed.remove(window_label) {
            inner.destroyed_order.retain(|item| item != window_label);
        }
    }

    /// Removes cached `(window_label, doc_dir)` tokens whose directory is no
    /// longer covered by a live workspace root or standalone file grant.
    pub(crate) fn prune_unscoped_for_window(&self, window_label: &str) {
        let mut inner = self.inner.write().unwrap_or_else(|e| e.into_inner());
        let Some(dirs) = inner.by_window.get_mut(window_label) else {
            return;
        };
        let mut removed_tokens = Vec::new();
        dirs.retain(|doc_dir, entry| {
            let keep = crate::auth_scope::live_asset_dir_scope(window_label, doc_dir).is_some();
            if !keep {
                removed_tokens.push(entry.token.clone());
            }
            keep
        });
        if dirs.is_empty() {
            inner.by_window.remove(window_label);
        }
        for token in removed_tokens {
            inner.by_token.remove(&token);
        }
    }
}

fn mint_token() -> Result<String, String> {
    let mut bytes = [0u8; 16];
    getrandom::getrandom(&mut bytes)
        .map_err(|error| format!("failed to generate asset token: {error}"))?;
    let mut hex = String::with_capacity(TOKEN_HEX_LEN);
    for byte in bytes {
        use std::fmt::Write;
        let _ = write!(&mut hex, "{byte:02x}");
    }
    Ok(hex)
}

fn is_valid_token(token: &str) -> bool {
    token.len() == TOKEN_HEX_LEN
        && token
            .bytes()
            .all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

/// Revokes all asset tokens belonging to `window_label` and tombstones the label.
pub(crate) fn drop_window_tokens<R: tauri::Runtime>(app: &tauri::AppHandle<R>, window_label: &str) {
    app.state::<AssetTokenRegistry>().drop_window(window_label);
}

/// Drops a live window's asset tokens on webview reload without tombstoning it.
pub(crate) fn reset_window_tokens<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    window_label: &str,
) {
    app.state::<AssetTokenRegistry>().reset_window(window_label);
}

/// Mints or reuses the directory token for an already-authorized opened/saved
/// document so `read_document`, `read_document_streaming`, and `save_document`
/// return the token atomically without a follow-up IPC round-trip.
pub(crate) fn grant_for_resolved_document(
    registry: &AssetTokenRegistry,
    window_label: &str,
    resolved_document: &Path,
) -> Option<String> {
    let directory =
        crate::auth_scope::authorized_document_directory(Some(window_label), resolved_document)
            .ok()?;
    match registry.grant_or_reuse(window_label, directory) {
        Ok(token) => Some(token),
        Err(error) => {
            log::warn!("asset token grant failed: {error}");
            None
        }
    }
}

pub(crate) async fn allow_document_assets(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    document_path: String,
) -> Result<String, String> {
    let label = window.label().to_owned();
    let registry = app.state::<AssetTokenRegistry>().inner().clone();
    crate::blocked("allow document assets", move || {
        allow_document_assets_for_window(&registry, &label, Path::new(&document_path))
    })
    .await
}

pub(crate) fn allow_document_assets_for_window(
    registry: &AssetTokenRegistry,
    window_label: &str,
    document: &Path,
) -> Result<String, String> {
    let directory = crate::auth_scope::authorized_document_directory(Some(window_label), document)?;
    if crate::documents::is_markdown_path(document) || document.exists() {
        if let Err(error) =
            crate::auth_scope::authorize_standalone_document_file(window_label, document)
        {
            log::warn!("document authorization failed: {error}");
        }
    }
    registry.grant_or_reuse(window_label, directory)
}

#[tauri::command]
pub(crate) async fn revoke_document_assets(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    document_path: String,
    active_paths: Vec<String>,
) -> Result<(), String> {
    let label = window.label().to_owned();
    let registry = app.state::<AssetTokenRegistry>().inner().clone();
    crate::blocked("revoke document assets", move || {
        revoke_document_assets_for_window(
            &registry,
            &label,
            Path::new(&document_path),
            &active_paths,
        );
        Ok(())
    })
    .await
}

pub(crate) fn revoke_document_assets_for_window(
    registry: &AssetTokenRegistry,
    window_label: &str,
    document_path: &Path,
    active_paths: &[String],
) {
    if let Some(doc_dir) = crate::auth_scope::revoke_document_file_if_inactive(
        window_label,
        document_path,
        active_paths,
    ) {
        if crate::auth_scope::live_asset_dir_scope(window_label, &doc_dir).is_none() {
            registry.revoke_directory(window_label, &doc_dir);
        }
    }
}

pub(crate) struct PreparedAssetRequest {
    window_label: String,
    doc_dir: PathBuf,
    dir_scope: crate::auth_scope::AssetDirScope,
    candidate_path: PathBuf,
    is_head: bool,
    cors_origin: Option<String>,
}

/// Asynchronous Tauri custom URI scheme handler for `omdasset`.
pub(crate) fn serve<R: tauri::Runtime>(
    ctx: tauri::UriSchemeContext<'_, R>,
    request: Request<Vec<u8>>,
    responder: tauri::UriSchemeResponder,
) {
    let caller_label = ctx.webview_label().to_string();
    let registry = ctx
        .app_handle()
        .state::<AssetTokenRegistry>()
        .inner()
        .clone();

    let prepared = match prepare_asset_request(&registry, &caller_label, &request) {
        Ok(prepared) => prepared,
        Err(early_response) => {
            responder.respond(early_response);
            return;
        }
    };

    let semaphore = registry.read_semaphore();
    tauri::async_runtime::spawn(async move {
        let Ok(_permit) = semaphore.acquire_owned().await else {
            responder.respond(empty_response(
                StatusCode::SERVICE_UNAVAILABLE,
                prepared.cors_origin.as_deref(),
            ));
            return;
        };
        let cors_fallback = prepared.cors_origin.clone();
        let response = match tauri::async_runtime::spawn_blocking(move || {
            execute_asset_read(prepared)
        })
        .await
        {
            Ok(resp) => resp,
            Err(_) => empty_response(StatusCode::INTERNAL_SERVER_ERROR, cors_fallback.as_deref()),
        };
        responder.respond(response);
    });
}

fn is_allowed_cors_origin(origin: &str) -> bool {
    if matches!(
        origin,
        "tauri://localhost" | "http://tauri.localhost" | "https://tauri.localhost"
    ) {
        return true;
    }
    #[cfg(debug_assertions)]
    if matches!(origin, "http://127.0.0.1:9420" | "http://localhost:9420") {
        return true;
    }
    false
}

fn base_response(status: StatusCode, cors_origin: Option<&str>) -> http::response::Builder {
    let mut builder = Response::builder()
        .status(status)
        .header(header::CACHE_CONTROL, "no-store")
        .header(header::X_CONTENT_TYPE_OPTIONS, "nosniff")
        .header(header::ACCESS_CONTROL_ALLOW_METHODS, ALLOWED_METHODS)
        .header(header::VARY, "Origin");
    if let Some(origin) = cors_origin {
        builder = builder.header(header::ACCESS_CONTROL_ALLOW_ORIGIN, origin);
    }
    builder
}

fn empty_response(status: StatusCode, cors_origin: Option<&str>) -> Response<Vec<u8>> {
    base_response(status, cors_origin)
        .body(Vec::new())
        .expect("valid empty omdasset response")
}

fn expired_token_response(cors_origin: Option<&str>) -> Response<Vec<u8>> {
    base_response(StatusCode::NOT_FOUND, cors_origin)
        .header(OMDASSET_TOKEN_STATUS_HEADER, OMDASSET_TOKEN_EXPIRED)
        .header(
            header::ACCESS_CONTROL_EXPOSE_HEADERS,
            OMDASSET_TOKEN_STATUS_HEADER,
        )
        .body(Vec::new())
        .expect("valid expired-token omdasset response")
}

#[cfg(test)]
pub(crate) fn handle_request_for_caller(
    registry: &AssetTokenRegistry,
    caller_label: &str,
    request: &Request<Vec<u8>>,
) -> Response<Vec<u8>> {
    match prepare_asset_request(registry, caller_label, request) {
        Ok(prepared) => execute_asset_read(prepared),
        Err(early) => early,
    }
}

pub(crate) fn prepare_asset_request(
    registry: &AssetTokenRegistry,
    caller_label: &str,
    request: &Request<Vec<u8>>,
) -> Result<PreparedAssetRequest, Response<Vec<u8>>> {
    let cors_origin = request
        .headers()
        .get(header::ORIGIN)
        .and_then(|v| v.to_str().ok())
        .filter(|origin| is_allowed_cors_origin(origin))
        .map(str::to_owned);

    if let Some(dest) = request
        .headers()
        .get("sec-fetch-dest")
        .and_then(|v| v.to_str().ok())
    {
        if matches!(
            dest.trim().to_ascii_lowercase().as_str(),
            "document" | "iframe" | "frame" | "object" | "embed"
        ) {
            return Err(empty_response(
                StatusCode::FORBIDDEN,
                cors_origin.as_deref(),
            ));
        }
    }

    if request.method() == Method::OPTIONS {
        return Err(empty_response(
            StatusCode::NO_CONTENT,
            cors_origin.as_deref(),
        ));
    }
    let is_head = match *request.method() {
        Method::GET => false,
        Method::HEAD => true,
        _ => {
            return Err(empty_response(
                StatusCode::METHOD_NOT_ALLOWED,
                cors_origin.as_deref(),
            ))
        }
    };

    if !crate::windows::is_editor_window_label(caller_label) {
        return Err(empty_response(
            StatusCode::FORBIDDEN,
            cors_origin.as_deref(),
        ));
    }

    let (raw_token, raw_markdown_src) = match extract_token_and_raw_src(request.uri()) {
        Ok(extracted) => extracted,
        Err(status) => return Err(empty_response(status, cors_origin.as_deref())),
    };

    let Some((window_label, doc_dir)) = registry.resolve(raw_token) else {
        return Err(expired_token_response(cors_origin.as_deref()));
    };
    if caller_label != window_label {
        return Err(empty_response(
            StatusCode::FORBIDDEN,
            cors_origin.as_deref(),
        ));
    }
    let Some(dir_scope) = crate::auth_scope::live_asset_dir_scope(&window_label, &doc_dir) else {
        return Err(empty_response(
            StatusCode::NOT_FOUND,
            cors_origin.as_deref(),
        ));
    };

    let candidate_path =
        match resolve_markdown_asset_src(&window_label, &doc_dir, dir_scope, &raw_markdown_src) {
            Ok(path) => path,
            Err(status) => return Err(empty_response(status, cors_origin.as_deref())),
        };
    if !crate::scoped_io::has_extension(&candidate_path, ALLOWED_IMAGE_EXTENSIONS) {
        return Err(empty_response(
            StatusCode::FORBIDDEN,
            cors_origin.as_deref(),
        ));
    }

    Ok(PreparedAssetRequest {
        window_label,
        doc_dir,
        dir_scope,
        candidate_path,
        is_head,
        cors_origin,
    })
}

fn extract_query_src(query: &str) -> Option<Result<Cow<'_, str>, StatusCode>> {
    for pair in query.split('&') {
        if pair.is_empty() {
            continue;
        }
        let (key, val) = pair.split_once('=').unwrap_or((pair, ""));
        if key == "src" {
            return Some(
                percent_encoding::percent_decode_str(val)
                    .decode_utf8()
                    .map_err(|_| StatusCode::BAD_REQUEST),
            );
        }
    }
    None
}

fn extract_token_and_raw_src<'a>(
    uri: &'a http::Uri,
) -> Result<(&'a str, Cow<'a, str>), StatusCode> {
    if let Some(query_src) = uri.query().and_then(extract_query_src) {
        let raw_token = uri.path().trim_matches('/');
        if !is_valid_token(raw_token) {
            return Err(StatusCode::NOT_FOUND);
        }
        let raw_src = query_src?;
        if raw_src.trim().is_empty() {
            return Err(StatusCode::BAD_REQUEST);
        }
        return Ok((raw_token, raw_src));
    }

    let raw_uri_path = uri.path().trim_start_matches('/');
    if let Some((raw_token, raw_rest)) = raw_uri_path.split_once('/') {
        if !is_valid_token(raw_token) {
            return Err(StatusCode::NOT_FOUND);
        }
        if raw_rest.trim().is_empty() {
            return Err(StatusCode::BAD_REQUEST);
        }
        return Ok((raw_token, Cow::Borrowed(raw_rest)));
    }

    if raw_uri_path.len() >= TOKEN_HEX_LEN + 3
        && is_valid_token(&raw_uri_path[..TOKEN_HEX_LEN])
        && raw_uri_path[TOKEN_HEX_LEN..TOKEN_HEX_LEN + 3].eq_ignore_ascii_case("%2f")
    {
        let raw_token = &raw_uri_path[..TOKEN_HEX_LEN];
        let decoded = percent_encoding::percent_decode_str(&raw_uri_path[TOKEN_HEX_LEN + 3..])
            .decode_utf8()
            .map_err(|_| StatusCode::BAD_REQUEST)?;
        if decoded.trim().is_empty() {
            return Err(StatusCode::BAD_REQUEST);
        }
        return Ok((raw_token, decoded));
    }

    if is_valid_token(raw_uri_path) {
        Err(StatusCode::BAD_REQUEST)
    } else {
        Err(StatusCode::NOT_FOUND)
    }
}

#[cfg(test)]
#[path = "asset_protocol_lifecycle_tests.rs"]
mod lifecycle_tests;
#[cfg(test)]
#[path = "asset_protocol_tests.rs"]
mod tests;
