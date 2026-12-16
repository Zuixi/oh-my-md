//! Windows export backend: WebView2 CDP screenshot and native PDF printing.
//!
//! CDP re-rasterizes the page at `clip.scale` instead of upscaling a 1x bitmap,
//! which is what keeps text and vector math crisp on 4K/Retina displays. The
//! shared host owns window creation, readiness polling, clamping and cleanup.

use super::export_host::{self, Reply};
use crate::export::{ExportFormat, ExportSpec, Probe, RenderOutput, PROBE_SCRIPT};
use base64::Engine;
use std::sync::mpsc::{self, RecvTimeoutError};
use std::time::Duration;
use tauri::WebviewWindow;
use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2;
use webview2_com::{CallDevToolsProtocolMethodCompletedHandler, ExecuteScriptCompletedHandler};
use windows::core::HSTRING;

#[path = "export_pdf_windows.rs"]
mod pdf_windows;

const PROBE_TIMEOUT: Duration = Duration::from_secs(2);
const CAPTURE_TIMEOUT: Duration = Duration::from_secs(15);
/// `with_core` / `with_core_async` error when WebView2 does not answer within the timeout.
const CALLBACK_TIMED_OUT: &str = "webview callback timed out";

pub(crate) async fn render(
    app: tauri::AppHandle,
    html: String,
    spec: ExportSpec,
    format: ExportFormat,
    cancel: std::sync::Arc<std::sync::atomic::AtomicBool>,
    page: crate::export::export_page::PageSetup,
) -> Result<RenderOutput, String> {
    let capture: export_host::CaptureFn = match format {
        ExportFormat::Pdf => Box::new(move |window, _, _| {
            let page = page.clone();
            Box::pin(async move {
                tauri::async_runtime::spawn_blocking(move || pdf_windows::print_pdf(&window, &page))
                    .await
                    .map_err(|error| format!("PDF print task failed: {error}"))?
            })
        }),
        ExportFormat::Png => Box::new(capture_png),
    };
    export_host::render_with_window(app, html, spec, format, probe, capture, cancel).await
}

async fn with_core_async<T: Send + 'static>(
    window: &WebviewWindow,
    timeout: Duration,
    f: impl FnOnce(&ICoreWebView2, Reply<T>) -> Result<(), String> + Send + 'static,
) -> Result<T, String> {
    let (reply, rx) = Reply::new();
    let error_reply = reply.clone();
    window
        .with_webview(move |platform| {
            let result = (|| {
                let controller = platform.controller();
                let core =
                    unsafe { controller.CoreWebView2() }.map_err(|error| error.to_string())?;
                f(&core, reply)
            })();
            if let Err(error) = result {
                error_reply.send(Err(error));
            }
        })
        .map_err(|error| error.to_string())?;
    match tokio::time::timeout(timeout, rx).await {
        Ok(Ok(result)) => result,
        Ok(Err(_)) => {
            #[cfg(feature = "export-smoke")]
            eprintln!("[export-smoke] with_core_async dropped");
            Err("webview callback was dropped before running".to_string())
        }
        Err(_) => {
            #[cfg(feature = "export-smoke")]
            eprintln!("[export-smoke] with_core_async timeout");
            Err(CALLBACK_TIMED_OUT.to_string())
        }
    }
}

/// Synchronous wrapper kept for `export_pdf_windows::print_pdf`, which runs inside `spawn_blocking`.
fn with_core<T: Send + 'static>(
    window: &WebviewWindow,
    timeout: Duration,
    f: impl FnOnce(&ICoreWebView2, mpsc::Sender<Result<T, String>>) -> Result<(), String>
        + Send
        + 'static,
) -> Result<T, String> {
    let (tx, rx) = mpsc::channel();
    let error_tx = tx.clone();
    // Call from the blocking pool: `with_webview` posts the closure to the event
    // loop. Blocking inside that closure would deadlock WebView2 completions.
    window
        .with_webview(move |platform| {
            let result = (|| {
                let controller = platform.controller();
                let core =
                    unsafe { controller.CoreWebView2() }.map_err(|error| error.to_string())?;
                f(&core, tx)
            })();
            if let Err(error) = result {
                let _ = error_tx.send(Err(error));
            }
        })
        .map_err(|error| error.to_string())?;
    match rx.recv_timeout(timeout) {
        Ok(result) => result,
        Err(RecvTimeoutError::Timeout) => {
            #[cfg(feature = "export-smoke")]
            eprintln!("[export-smoke] with_core timeout");
            Err(CALLBACK_TIMED_OUT.to_string())
        }
        Err(RecvTimeoutError::Disconnected) => {
            #[cfg(feature = "export-smoke")]
            eprintln!("[export-smoke] with_core dropped");
            Err("webview callback was dropped before running".to_string())
        }
    }
}

fn probe(window: &WebviewWindow, max_timeout: Duration) -> export_host::ProbeFuture<'_> {
    let timeout = PROBE_TIMEOUT.min(max_timeout);
    Box::pin(async move {
        let raw: String = with_core_async(window, timeout, |core, reply| {
            let handler = ExecuteScriptCompletedHandler::create(Box::new(move |_hr, result| {
                reply.send(Ok(result));
                Ok(())
            }));
            let script = HSTRING::from(PROBE_SCRIPT);
            unsafe { core.ExecuteScript(&script, &handler) }.map_err(|error| error.to_string())
        })
        .await?;
        super::export_host::parse_probe(&raw)
    })
}

fn capture_png(
    window: WebviewWindow,
    spec: ExportSpec,
    probe: Probe,
) -> export_host::CaptureFuture {
    Box::pin(async move {
        let params = capture_params(&spec, &probe);
        let expected_width = expected_device_width(&spec, &probe);
        let expected_height = expected_device_height(&spec, &probe);
        let raw: String = with_core_async(&window, CAPTURE_TIMEOUT, move |core, reply| {
            let handler =
                CallDevToolsProtocolMethodCompletedHandler::create(Box::new(move |_hr, result| {
                    reply.send(Ok(result));
                    Ok(())
                }));
            let method = HSTRING::from("Page.captureScreenshot");
            let params = HSTRING::from(params);
            unsafe { core.CallDevToolsProtocolMethod(&method, &params, &handler) }
                .map_err(|error| error.to_string())
        })
        .await?;
        tauri::async_runtime::spawn_blocking(move || {
            decode_capture(&raw, expected_width, expected_height)
        })
        .await
        .map_err(|error| format!("PNG decode task failed: {error}"))?
    })
}

/// CSS height requested in the CDP clip. The request and the expected device
/// height both derive from this value so rounding cannot desynchronize them.
fn clip_height_css(probe: &Probe) -> f64 {
    probe.height_css.round()
}

/// Chromium's single GPU surface ceiling is `EXPORT_MAX_DEVICE_DIMENSION`
/// (16,383 device px). When a long note at 2x/3x exceeds that height, step
/// down the capture scale smoothly so the full document renders in one PNG
/// instead of being clipped by the GPU texture limit and rejected as truncated.
/// The policy itself lives on `ExportSpec` so every backend and the unit tests
/// share exactly one formula.
fn effective_capture_scale(spec: &ExportSpec, probe: &Probe) -> f64 {
    spec.effective_gpu_capture_scale(clip_height_css(probe)).0
}

fn expected_device_width(spec: &ExportSpec, probe: &Probe) -> u32 {
    (spec.width_css.round() * effective_capture_scale(spec, probe))
        .round()
        .max(1.0) as u32
}

fn expected_device_height(spec: &ExportSpec, probe: &Probe) -> u32 {
    (clip_height_css(probe) * effective_capture_scale(spec, probe))
        .round()
        .max(1.0) as u32
}

fn capture_params(spec: &ExportSpec, probe: &Probe) -> String {
    let scale = effective_capture_scale(spec, probe);
    serde_json::json!({
        "format": "png",
        "captureBeyondViewport": true,
        "fromSurface": true,
        "clip": {
            "x": 0,
            "y": 0,
            "width": spec.width_css.round(),
            "height": clip_height_css(probe),
            "scale": scale,
        }
    })
    .to_string()
}

#[derive(serde::Deserialize)]
struct CdpCapture {
    data: Option<String>,
    error: Option<serde_json::Value>,
}

fn decode_capture(raw: &str, expected_width: u32, expected_height: u32) -> Result<Vec<u8>, String> {
    let capture: CdpCapture =
        serde_json::from_str(raw).map_err(|error| format!("invalid CDP response: {error}"))?;
    if let Some(error) = capture.error {
        return Err(format!("Page.captureScreenshot failed: {error}"));
    }
    let data = capture
        .data
        .ok_or("Page.captureScreenshot returned no image data")?;
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(data)
        .map_err(|error| format!("invalid PNG base64: {error}"))?;
    require_png(&bytes, expected_width, expected_height)?;
    Ok(bytes)
}

fn require_png(bytes: &[u8], expected_width: u32, expected_height: u32) -> Result<(), String> {
    if !bytes.starts_with(b"\x89PNG\r\n\x1a\n") || bytes.len() < 24 {
        return Err("capture did not produce a valid PNG".into());
    }
    let width = u32::from_be_bytes(bytes[16..20].try_into().expect("PNG width slice"));
    if width != expected_width {
        return Err(format!(
            "WebView2 screenshot is {} px wide, expected {} px; the display scale could not be overridden",
            width, expected_width
        ));
    }
    let height = u32::from_be_bytes(bytes[20..24].try_into().expect("PNG height slice"));
    // One pixel of rounding slack matches the Linux check. More than that is a
    // real truncation (or a stale/incorrect clip), not renderer noise.
    if height.abs_diff(expected_height) > 1 {
        return Err(format!(
            "WebView2 screenshot is {} px tall, expected {} px; the document would be truncated",
            height, expected_height
        ));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn capture_params_request_native_scale() {
        let spec = ExportSpec::new(800, 2).unwrap();
        let params = capture_params(
            &spec,
            &Probe {
                height_css: 1200.0,
                incomplete: false,
            },
        );
        let value: serde_json::Value = serde_json::from_str(&params).unwrap();
        assert_eq!(value["clip"]["scale"], 2.0);
        assert_eq!(value["clip"]["width"], 800.0);
        assert_eq!(value["clip"]["height"], 1200.0);
        assert_eq!(value["captureBeyondViewport"], true);
    }

    #[test]
    fn probe_accepts_double_encoded_json() {
        let raw = r#""{\"ready\":true,\"height\":1234.5,\"incomplete\":false}""#;
        let probe = super::export_host::parse_probe(raw).unwrap().unwrap();
        assert_eq!(probe.height_css, 1234.5);
    }

    #[test]
    fn probe_waits_until_ready() {
        assert!(
            super::export_host::parse_probe(r#"{"ready":false,"height":10}"#)
                .unwrap()
                .is_none()
        );
    }

    #[test]
    fn decode_rejects_non_png() {
        let raw = serde_json::json!({"data": "aGVsbG8="}).to_string();
        assert!(decode_capture(&raw, 1600, 2400).is_err());
    }

    /// PNG signature + IHDR type and dimensions; enough for the header checks.
    fn png_header(width: u32, height: u32) -> Vec<u8> {
        let mut bytes = Vec::from(&b"\x89PNG\r\n\x1a\n"[..]);
        bytes.extend_from_slice(&13u32.to_be_bytes());
        bytes.extend_from_slice(b"IHDR");
        bytes.extend_from_slice(&width.to_be_bytes());
        bytes.extend_from_slice(&height.to_be_bytes());
        bytes
    }

    #[test]
    fn expected_device_height_scales_the_requested_clip() {
        let spec = ExportSpec::new(800, 2).unwrap();
        let probe = Probe {
            height_css: 1200.0,
            incomplete: false,
        };
        assert_eq!(expected_device_height(&spec, &probe), 2400);
        let params = capture_params(&spec, &probe);
        let value: serde_json::Value = serde_json::from_str(&params).unwrap();
        assert_eq!(value["clip"]["height"], 1200.0);
    }

    #[test]
    fn require_png_accepts_the_requested_size() {
        assert!(require_png(&png_header(1600, 2400), 1600, 2400).is_ok());
    }

    #[test]
    fn require_png_accepts_one_pixel_of_height_rounding() {
        assert!(require_png(&png_header(1600, 2399), 1600, 2400).is_ok());
    }

    #[test]
    fn require_png_rejects_a_short_capture() {
        let error = require_png(&png_header(1600, 2398), 1600, 2400)
            .expect_err("a short capture must be rejected");
        assert!(error.contains("2398 px tall"), "{error}");
        assert!(error.contains("expected 2400 px"), "{error}");
        assert!(error.contains("truncated"), "{error}");
    }

    #[test]
    fn require_png_still_rejects_the_wrong_width() {
        let error = require_png(&png_header(800, 2400), 1600, 2400)
            .expect_err("a 1x capture must still be rejected");
        assert!(error.contains("800 px wide"), "{error}");
    }

    #[test]
    fn cdp_capture_deserializes_data_and_error_fields() {
        let png = png_header(1600, 2400);
        let b64 = base64::engine::general_purpose::STANDARD.encode(&png);
        let raw_ok = serde_json::json!({ "data": b64, "error": null }).to_string();
        let parsed: CdpCapture = serde_json::from_str(&raw_ok).unwrap();
        assert_eq!(parsed.data.as_deref(), Some(b64.as_str()));
        assert!(parsed.error.is_none());
        assert_eq!(decode_capture(&raw_ok, 1600, 2400).unwrap(), png);

        let raw_err =
            serde_json::json!({ "error": { "code": -32000, "message": "boom" } }).to_string();
        let err = decode_capture(&raw_err, 1600, 2400).unwrap_err();
        assert!(err.contains("Page.captureScreenshot failed:"), "{err}");

        let missing = decode_capture("{}", 1600, 2400).unwrap_err();
        assert!(missing.contains("returned no image data"), "{missing}");
    }
}
