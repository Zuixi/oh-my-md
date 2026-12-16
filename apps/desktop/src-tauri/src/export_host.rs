//! Shared offscreen-window host for the Windows and Linux exporters.
//!
//! The engine emits one self-contained HTML document; this module serves it
//! through a single-use custom protocol, waits for the page's ready flag, then
//! hands the platform module a measured CSS height. Platform code only probes
//! and captures; window lifecycle, token cleanup, timeouts and warnings stay
//! here so both backends behave identically.

use crate::export::{
    ExportFormat, ExportSpec, ExportWarning, Probe, RenderOutput, EXPORT_READY_TIMEOUT_MS,
    EXPORT_READY_TIMEOUT_SECS,
};
use std::collections::HashMap;
use std::future::Future;
use std::pin::Pin;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::http::{header, Response, StatusCode};
use tauri::{Manager, Runtime, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

const PROBE_INITIAL_DELAY_MS: u64 = 25;
const PROBE_STEADY_DELAY_MS: u64 = 50;
const PROBE_UNREGISTERED_TIMEOUT_MS: u64 = 250;
const PROBE_STEADY_TIMEOUT: Duration = Duration::from_secs(5);

/// HTML documents are addressed by an unguessable token. The entry is removed
/// when the export window closes; a reload after that gets a 404.
#[derive(Clone, Default)]
pub struct ExportProtocolState {
    documents: Arc<Mutex<HashMap<String, Arc<Vec<u8>>>>>,
}

impl ExportProtocolState {
    fn insert(&self, token: &str, html: Vec<u8>) {
        self.documents
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .insert(token.to_owned(), Arc::new(html));
    }

    fn remove(&self, token: &str) {
        self.documents
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .remove(token);
    }

    #[cfg(test)]
    fn contains(&self, token: &str) -> bool {
        self.documents
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .contains_key(token)
    }
}

/// RAII guard that removes the protocol document token when dropped, releasing
/// up to 32 MiB of HTML even if an async export future is cancelled externally.
struct ProtocolTokenGuard {
    state: ExportProtocolState,
    token: String,
}

impl ProtocolTokenGuard {
    fn new(state: ExportProtocolState, token: String) -> Self {
        Self { state, token }
    }
}

impl Drop for ProtocolTokenGuard {
    fn drop(&mut self) {
        self.state.remove(&self.token);
    }
}

/// RAII guard owning both the offscreen export window and its protocol token.
/// Guarantees window teardown and token removal on normal return, error,
/// cooperative cancel, or external future drop.
struct ExportWindowGuard {
    app: tauri::AppHandle,
    label: String,
    dropped: Arc<AtomicBool>,
    window: Option<WebviewWindow>,
    _token_guard: ProtocolTokenGuard,
}

impl ExportWindowGuard {
    fn new(app: tauri::AppHandle, label: String, token: String, dropped: Arc<AtomicBool>) -> Self {
        let state = app.state::<ExportProtocolState>().inner().clone();
        Self {
            app,
            label,
            dropped,
            window: None,
            _token_guard: ProtocolTokenGuard::new(state, token),
        }
    }

    fn attach_window(&mut self, window: WebviewWindow) {
        self.window = Some(window);
    }

    fn window(&self) -> &WebviewWindow {
        self.window
            .as_ref()
            .expect("export window attached before use")
    }
}

impl Drop for ExportWindowGuard {
    fn drop(&mut self) {
        self.dropped.store(true, Ordering::Release);
        if let Some(window) = self.window.take() {
            let _ = window.close();
        } else if let Some(window) = self.app.get_webview_window(&self.label) {
            let _ = window.close();
        }
        // `_token_guard` drops next and removes the HTML payload from `ExportProtocolState`.
    }
}

/// SHA-256 (base64) of the engine's `EXPORT_READY_SCRIPT` body — the only
/// script an export document may run. Mirrored from
/// `packages/engine/src/export/readyScript.ts` and drift-guarded by
/// `apps/desktop/test/crossLayerConstants.test.ts`.
pub(crate) const EXPORT_READY_SCRIPT_SHA256: &str =
    "sha256-MyiKteHaXRL96raOhQ75BjWJi96uGSOxEFhruB2aJPg=";

/// SHA-256 of the `export-smoke` harness's inline ready flag
/// (`window.__omdExportReady=true;window.__omdExportHeight=600;`). Only
/// compiled into the smoke feature so a release build never whitelists it.
#[cfg(feature = "export-smoke")]
const EXPORT_SMOKE_SCRIPT_SHA256: &str = "sha256-SZiSjxhIW5HCEBT2TcbANxb2LQ3rKx+alJgWIuMd8bU=";

/// Hash-pinned CSP for every export document. Raw Markdown may contain a
/// `<script>` tag; with `'unsafe-inline'` it would run inside a page that has
/// the app's protocol handlers in scope. Only the readiness handshake is
/// allowed, by hash.
fn export_csp() -> String {
    // The smoke feature adds the harness's own inline flag; a release build
    // whitelists only the product's readiness script.
    #[cfg(feature = "export-smoke")]
    let script_sources = format!("'{EXPORT_READY_SCRIPT_SHA256}' '{EXPORT_SMOKE_SCRIPT_SHA256}'");
    #[cfg(not(feature = "export-smoke"))]
    let script_sources = format!("'{EXPORT_READY_SCRIPT_SHA256}'");
    format!(
        "default-src 'none'; img-src data: https: http:; style-src 'unsafe-inline'; \
script-src {script_sources}; font-src data:; base-uri 'none'; form-action 'none'"
    )
}

pub fn serve<R: Runtime>(
    ctx: tauri::UriSchemeContext<'_, R>,
    request: tauri::http::Request<Vec<u8>>,
) -> Response<Vec<u8>> {
    let token = request.uri().path().trim_start_matches('/');
    let entry = {
        let state = ctx.app_handle().state::<ExportProtocolState>();
        let documents = state
            .documents
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        documents.get(token).cloned()
    };
    let body = entry.map(|bytes| (*bytes).clone());
    match body {
        Some(body) => Response::builder()
            .status(StatusCode::OK)
            .header(header::CONTENT_TYPE, "text/html; charset=utf-8")
            .header(
                header::HeaderName::from_static("content-security-policy"),
                export_csp(),
            )
            .header(header::CACHE_CONTROL, "no-store")
            .body(body)
            .expect("valid export response"),
        None => Response::builder()
            .status(StatusCode::NOT_FOUND)
            .header(header::CACHE_CONTROL, "no-store")
            .body(Vec::new())
            .expect("valid export response"),
    }
}

pub(crate) type ProbeFuture<'a> =
    Pin<Box<dyn Future<Output = Result<Option<Probe>, String>> + Send + 'a>>;
pub(crate) type CaptureFuture = Pin<Box<dyn Future<Output = Result<Vec<u8>, String>> + Send>>;
pub(crate) type ProbeFn = fn(&WebviewWindow, Duration) -> ProbeFuture<'_>;
pub(crate) type CaptureFn =
    Box<dyn Fn(WebviewWindow, ExportSpec, Probe) -> CaptureFuture + Send + Sync>;

type ReplySlot<T> = Arc<Mutex<Option<tokio::sync::oneshot::Sender<Result<T, String>>>>>;

/// One-shot callback bridge from WebView platform threads to async Tokio tasks.
pub(crate) struct Reply<T>(ReplySlot<T>);

impl<T> Clone for Reply<T> {
    fn clone(&self) -> Self {
        Self(Arc::clone(&self.0))
    }
}

impl<T> Reply<T> {
    pub(crate) fn new() -> (Self, tokio::sync::oneshot::Receiver<Result<T, String>>) {
        let (tx, rx) = tokio::sync::oneshot::channel();
        (Self(Arc::new(Mutex::new(Some(tx)))), rx)
    }

    pub(crate) fn send(&self, value: Result<T, String>) {
        if let Some(tx) = self
            .0
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .take()
        {
            let _ = tx.send(value);
        }
    }
}

/// One export document's protocol token: 128 CSPRNG bits, hex encoded. It is
/// the only thing standing between a serving page and an attacker guessing the
/// URL, so a clock plus counter (predictable from outside) is not enough.
fn token() -> String {
    let mut bytes = [0u8; 16];
    if getrandom::getrandom(&mut bytes).is_err() {
        // getrandom only fails on a platform with no entropy source at all;
        // fall back to a best-effort hash rather than failing the export.
        return fallback_token();
    }
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

/// An export window label uses the token as its suffix. The CSPRNG path is the
/// only one in practice; this keeps a broken entropy source from aborting the
/// user's export.
fn fallback_token() -> String {
    static COUNTER: AtomicU64 = AtomicU64::new(0);
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_nanos() as u64)
        .unwrap_or(0);
    let counter = COUNTER.fetch_add(1, Ordering::Relaxed);
    let mut hasher = blake3::Hasher::new();
    hasher.update(&nanos.to_le_bytes());
    hasher.update(&std::process::id().to_le_bytes());
    hasher.update(&counter.to_le_bytes());
    hasher.finalize().to_hex().chars().take(32).collect()
}

fn build_window(
    app: &tauri::AppHandle,
    label: &str,
    token: &str,
    spec: &ExportSpec,
) -> Result<WebviewWindow, String> {
    let url = tauri::Url::parse(&format!("omd-export://localhost/{token}"))
        .map_err(|error| error.to_string())?;
    // Build from the async worker, not the event-loop thread. Tauri documents
    // that WebView2 window creation must not run inside a synchronous command or
    // event handler (it can deadlock/fail before the HWND is registered); the
    // builder dispatches CreateWindow to the loop and returns a detached handle.
    let (visible, x, y) = if cfg!(windows) {
        (false, 0.0, 0.0)
    } else {
        (true, -20_000.0, -20_000.0)
    };
    let url = WebviewUrl::CustomProtocol(url);
    #[allow(unused_mut)]
    let mut builder = WebviewWindowBuilder::new(app, label.to_owned(), url)
        .inner_size(spec.width_css, 600.0)
        .position(x, y)
        .visible(visible)
        .decorations(false)
        .skip_taskbar(true)
        .focused(false)
        .resizable(false);
    #[cfg(windows)]
    {
        builder = builder.additional_browser_args(super::WINDOWS_ADDITIONAL_BROWSER_ARGS);
    }
    let built = builder.build().map_err(|error| error.to_string())?;
    // `build` may hand back a detached handle before the runtime stores the
    // registered window. Re-resolve from the manager so later `with_webview`
    // and URL messages target the registered instance. If registration failed,
    // close the window we just created: an orphaned offscreen host is excluded
    // from every editor-window cleanup path and would live until process exit.
    match app.get_webview_window(label) {
        Some(window) => Ok(window),
        None => {
            let _ = built.close();
            Err(format!("export window {label} was not registered"))
        }
    }
}

/// Parse the JSON emitted by `PROBE_SCRIPT`. WebView2 wraps the expression
/// result in a JSON string; WebKitGTK returns the string directly, so accept
/// both shapes.
pub(crate) fn parse_probe(raw: &str) -> Result<Option<Probe>, String> {
    let value: serde_json::Value =
        serde_json::from_str(raw).map_err(|error| format!("invalid probe JSON: {error}"))?;
    let value = match value {
        serde_json::Value::String(inner) => serde_json::from_str(&inner)
            .map_err(|error| format!("invalid probe payload: {error}"))?,
        other => other,
    };
    let ready = value
        .get("ready")
        .and_then(serde_json::Value::as_bool)
        .unwrap_or(false);
    if !ready {
        return Ok(None);
    }
    let height_css = value
        .get("height")
        .and_then(serde_json::Value::as_f64)
        .ok_or("probe returned no height")?;
    let incomplete = value
        .get("incomplete")
        .and_then(serde_json::Value::as_bool)
        .unwrap_or(false);
    Ok(Some(Probe {
        height_css,
        incomplete,
    }))
}

fn partial_warning(probe: &Probe) -> Option<ExportWarning> {
    probe.incomplete.then(|| ExportWarning {
        code: "partial-render".into(),
        detail: Some(format!(
            "the export page did not finish loading fonts or images within {EXPORT_READY_TIMEOUT_SECS} s"
        )),
    })
}

fn probe_delay(attempt: u32) -> Duration {
    if attempt == 0 {
        Duration::from_millis(PROBE_INITIAL_DELAY_MS)
    } else {
        Duration::from_millis(PROBE_STEADY_DELAY_MS)
    }
}

fn probe_timeout(registered: bool, _attempt: u32, steady: Duration) -> Duration {
    if registered {
        steady
    } else {
        steady.min(Duration::from_millis(PROBE_UNREGISTERED_TIMEOUT_MS))
    }
}

pub(crate) async fn render_with_window(
    app: tauri::AppHandle,
    html: String,
    spec: ExportSpec,
    format: ExportFormat,
    probe_page: ProbeFn,
    capture: CaptureFn,
    cancel: Arc<AtomicBool>,
) -> Result<RenderOutput, String> {
    if cancel.load(Ordering::SeqCst) {
        return Err(super::export_cancel::EXPORT_CANCELLED.into());
    }

    let token = token();
    let label = format!("{}{token}", crate::windows::EXPORT_WINDOW_PREFIX);
    {
        let state = app.state::<ExportProtocolState>();
        state.insert(&token, html.into_bytes());
    }
    let guard_dropped = Arc::new(AtomicBool::new(false));
    let mut guard = ExportWindowGuard::new(
        app.clone(),
        label.clone(),
        token.clone(),
        Arc::clone(&guard_dropped),
    );

    let app_for_build = app.clone();
    let label_for_build = label.clone();
    let token_for_build = token.clone();
    let dropped_for_build = Arc::clone(&guard_dropped);
    let window = tauri::async_runtime::spawn_blocking(move || {
        let built = build_window(&app_for_build, &label_for_build, &token_for_build, &spec)?;
        if dropped_for_build.load(Ordering::Acquire) {
            let _ = built.close();
            return Err(super::export_cancel::EXPORT_CANCELLED.to_string());
        }
        Ok(built)
    })
    .await
    .map_err(|error| format!("export window task failed: {error}"))??;
    guard.attach_window(window);

    if cancel.load(Ordering::SeqCst) {
        return Err(super::export_cancel::EXPORT_CANCELLED.into());
    }

    // Windows WebView2 creation completes asynchronously after `build_window`
    // returns. Probe with a short initial backoff and bounded registration
    // timeout so ready windows proceed immediately without risking a 2-5 s
    // callback stall if the first dispatch races registration.
    let deadline = tokio::time::Instant::now() + Duration::from_millis(EXPORT_READY_TIMEOUT_MS);
    let mut last_error = None;
    let mut attempt: u32 = 0;
    let mut registered = false;
    let measured = loop {
        let delay = probe_delay(attempt);
        tokio::select! {
            () = tokio::time::sleep(delay) => {}
            () = wait_for_cancel(cancel.clone()) => {
                return Err(super::export_cancel::EXPORT_CANCELLED.into());
            }
        }
        if cancel.load(Ordering::SeqCst) {
            return Err(super::export_cancel::EXPORT_CANCELLED.into());
        }
        let timeout = probe_timeout(registered, attempt, PROBE_STEADY_TIMEOUT);
        attempt = attempt.saturating_add(1);
        let probe_res = tokio::select! {
            res = probe_page(guard.window(), timeout) => res,
            () = wait_for_cancel(cancel.clone()) => {
                return Err(super::export_cancel::EXPORT_CANCELLED.into());
            }
        };
        match probe_res {
            Ok(Some(probe)) => break probe,
            Ok(None) => registered = true,
            Err(error) => last_error = Some(error),
        }
        if tokio::time::Instant::now() >= deadline {
            return Err(last_error.unwrap_or_else(|| "export-ready-timeout".into()));
        }
    };

    #[cfg(feature = "export-smoke")]
    eprintln!(
        "[export-smoke] ready windows={:?} url={:?} visible={:?} size={:?}",
        app.webview_windows().keys().collect::<Vec<_>>(),
        guard.window().url(),
        guard.window().is_visible(),
        guard.window().inner_size()
    );

    // Paginated printing consumes the document directly and has no bitmap height limit.
    let (measured, clamp_warning) = if format == ExportFormat::Png {
        let (height_css, warning) = spec.clamp_height_css_for(measured.height_css, format);
        (
            Probe {
                height_css,
                ..measured
            },
            warning,
        )
    } else {
        (measured, None)
    };

    // The Windows CDP capture steps the device scale down when a tall PNG would
    // exceed the GPU texture limit. Report it: a silently downsampled export
    // would contradict the scale the user picked in Settings.
    #[cfg(windows)]
    let scale_warning = if format == ExportFormat::Png {
        spec.effective_gpu_capture_scale(measured.height_css).1
    } else {
        None
    };
    #[cfg(not(windows))]
    let scale_warning: Option<ExportWarning> = None;

    let capture_task = capture(guard.window().clone(), spec, measured.clone());
    tokio::pin!(capture_task);
    let bytes = tokio::select! {
        result = &mut capture_task => result?,
        () = wait_for_cancel(cancel.clone()) => {
            // Dropping `guard` closes the window and aborts the platform
            // capture; the detached callback observes a closed/dead webview.
            return Err(super::export_cancel::EXPORT_CANCELLED.into());
        }
    };
    if cancel.load(Ordering::SeqCst) {
        return Err(super::export_cancel::EXPORT_CANCELLED.into());
    }

    drop(guard);
    let warning = clamp_warning
        .or(scale_warning)
        .or_else(|| partial_warning(&measured));
    Ok(RenderOutput { bytes, warning })
}

async fn wait_for_cancel(cancel: Arc<AtomicBool>) {
    while !cancel.load(Ordering::SeqCst) {
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tokens_are_32_hex_chars_and_never_repeat() {
        let first = token();
        let second = token();
        assert_eq!(first.len(), 32, "128-bit token: {first}");
        assert!(first.bytes().all(|byte| byte.is_ascii_hexdigit()));
        assert_ne!(first, second);
    }

    fn directive<'a>(csp: &'a str, name: &str) -> &'a str {
        csp.split(';')
            .map(str::trim)
            .find(|directive| {
                directive
                    .split_whitespace()
                    .next()
                    .is_some_and(|token| token == name)
            })
            .unwrap_or("")
    }

    #[test]
    fn export_csp_allows_only_the_ready_script_hash() {
        let csp = export_csp();
        let script = directive(&csp, "script-src");
        assert!(
            script.contains(&format!("'{EXPORT_READY_SCRIPT_SHA256}'")),
            "missing ready-script hash in {script}"
        );
        // The whole point: raw Markdown must never be able to run script.
        assert!(!script.contains("'unsafe-inline'"), "{script}");
        assert!(!script.contains("'none'"), "{script}");
        assert_eq!(directive(&csp, "default-src"), "default-src 'none'");
        assert_eq!(directive(&csp, "base-uri"), "base-uri 'none'");
        assert_eq!(directive(&csp, "form-action"), "form-action 'none'");
    }

    #[test]
    fn probe_backoff_starts_short_and_caps_at_50ms() {
        assert_eq!(probe_delay(0), Duration::from_millis(25));
        assert_eq!(probe_delay(1), Duration::from_millis(50));
        assert_eq!(probe_delay(4), Duration::from_millis(50));
    }

    #[test]
    fn probe_timeout_prevents_multi_second_stall_before_registration() {
        let steady = Duration::from_secs(2);
        assert!(probe_timeout(false, 0, steady) <= Duration::from_millis(250));
        assert_eq!(probe_timeout(true, 0, steady), steady);
        assert_eq!(probe_timeout(true, 3, steady), steady);
    }

    #[tokio::test]
    async fn protocol_token_guard_cleans_up_when_async_future_is_dropped() {
        let state = ExportProtocolState::default();
        let tok = token();
        state.insert(&tok, b"<html>export</html>".to_vec());
        assert!(state.contains(&tok));

        let (started_tx, started_rx) = tokio::sync::oneshot::channel();
        let state_for_task = state.clone();
        let tok_for_task = tok.clone();
        let handle = tokio::spawn(async move {
            let _guard = ProtocolTokenGuard::new(state_for_task, tok_for_task);
            let _ = started_tx.send(());
            std::future::pending::<()>().await;
        });

        started_rx.await.unwrap();
        assert!(state.contains(&tok));
        handle.abort();
        let _ = handle.await;

        assert!(
            !state.contains(&tok),
            "dropping an in-flight async export future must release its protocol token"
        );
    }
}
