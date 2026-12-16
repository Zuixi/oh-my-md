//! Linux PNG backend: WebKitGTK full-document snapshot at an explicit pixel
//! scale.
//!
//! WebKitGTK snapshots in device pixels. To keep the CSS layout at
//! `spec.width_css` while producing `width_css * scale` pixels, the export
//! window is widened and `zoom_level` is raised by `scale / gdk_scale`; the
//! layout viewport therefore stays at the requested CSS width. The surface
//! dimensions are checked before encoding so a 1x fallback can never be
//! mistaken for a high-DPI export.
//!
//! The snapshot is taken only after the page itself reports that two animation
//! frames have elapsed since the zoom change, so a slow or throttled relayout
//! can never be exported as a stale, wrongly-sized surface: it fails instead.

use super::export_host::{self, Reply};
use crate::export::{ExportFormat, ExportSpec, Probe, RenderOutput, PROBE_SCRIPT};
use javascriptcore::ValueExt;
use std::cell::Cell;
use std::rc::Rc;
use std::sync::mpsc;
use std::time::{Duration, Instant};
use tauri::{LogicalSize, WebviewWindow};
use webkit2gtk::glib::ControlFlow;
use webkit2gtk::{SnapshotOptions, SnapshotRegion, WebViewExt};

#[path = "export_pdf_linux.rs"]
mod pdf_linux;

const PROBE_TIMEOUT: Duration = Duration::from_secs(5);
const CAPTURE_TIMEOUT: Duration = Duration::from_secs(20);
const CALLBACK_TIMED_OUT: &str = "webview callback timed out";
/// Clears a flag and sets it again from the second of two nested animation frame
/// callbacks. The second frame is the first point at which WebKitGTK has
/// committed a layout for the zoom level applied just before this script runs,
/// which makes the flag an observable relayout signal instead of a fixed sleep.
const RELAYOUT_SCRIPT: &str = "window.__omdRelaidOut = false;\
requestAnimationFrame(() => requestAnimationFrame(() => { window.__omdRelaidOut = true; }));";
/// Reads the relayout flag back; evaluates to a JS boolean.
const RELAYOUT_READY_SCRIPT: &str = "window.__omdRelaidOut === true";
/// One animation frame is ~16 ms at 60 Hz; poll slightly slower so a tick never
/// queues a second evaluation while the previous one is still in flight.
const RELAYOUT_POLL_INTERVAL: Duration = Duration::from_millis(25);
/// Hard bound on the relayout handshake. If the flag never arrives (page
/// throttled, rAF suppressed, webview torn down) the capture fails instead of
/// snapshotting a layout that does not match the requested scale.
const RELAYOUT_TIMEOUT: Duration = Duration::from_secs(2);
/// A fractional `zoom_level` can round the snapshot by one device pixel, so one
/// pixel of height slack is allowed. Anything more means the surface was
/// captured at the wrong size and the document would be cut off.
const SNAPSHOT_HEIGHT_TOLERANCE_PX: u32 = 1;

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
                tauri::async_runtime::spawn_blocking(move || pdf_linux::print_pdf(&window, &page))
                    .await
                    .map_err(|error| format!("PDF print task failed: {error}"))?
            })
        }),
        ExportFormat::Png => Box::new(capture),
    };
    export_host::render_with_window(app, html, spec, format, probe, capture, cancel).await
}

async fn with_view_async<T: Send + 'static>(
    window: &WebviewWindow,
    timeout: Duration,
    f: impl FnOnce(webkit2gtk::WebView, Reply<T>) + Send + 'static,
) -> Result<T, String> {
    let (reply, rx) = Reply::new();
    window
        .with_webview(move |platform| {
            let view = platform.inner();
            f(view, reply);
        })
        .map_err(|error| error.to_string())?;
    match tokio::time::timeout(timeout, rx).await {
        Ok(Ok(result)) => result,
        Ok(Err(_)) => Err("webview callback was dropped before running".to_string()),
        Err(_) => Err(CALLBACK_TIMED_OUT.to_string()),
    }
}

/// Synchronous wrapper kept for `export_pdf_linux::print_pdf`, which runs inside `spawn_blocking`.
fn with_view<T: Send + 'static>(
    window: &WebviewWindow,
    timeout: Duration,
    f: impl FnOnce(webkit2gtk::WebView, mpsc::Sender<Result<T, String>>) + Send + 'static,
) -> Result<T, String> {
    let (tx, rx) = mpsc::channel();
    window
        .with_webview(move |platform| {
            let view = platform.inner();
            f(view, tx);
        })
        .map_err(|error| error.to_string())?;
    rx.recv_timeout(timeout)
        .map_err(|_| CALLBACK_TIMED_OUT.to_string())?
}

fn probe(window: &WebviewWindow, max_timeout: Duration) -> export_host::ProbeFuture<'_> {
    let timeout = PROBE_TIMEOUT.min(max_timeout);
    Box::pin(async move {
        let raw = with_view_async(window, timeout, |view, reply| {
            view.evaluate_javascript(
                PROBE_SCRIPT,
                None,
                None,
                None::<&webkit2gtk::gio::Cancellable>,
                move |result| {
                    reply.send(
                        result
                            .map(|value| value.to_str().to_string())
                            .map_err(|error| error.to_string()),
                    );
                },
            );
        })
        .await?;
        export_host::parse_probe(&raw)
    })
}

fn capture(window: WebviewWindow, spec: ExportSpec, probe: Probe) -> export_host::CaptureFuture {
    Box::pin(async move {
        let gdk_scale = window.scale_factor().map_err(|error| error.to_string())?;
        let gdk_scale = if gdk_scale.is_finite() && gdk_scale > 0.0 {
            gdk_scale
        } else {
            1.0
        };
        let eff_scale = effective_capture_scale(&spec, &probe);
        let zoom = eff_scale / gdk_scale;
        let logical_width = spec.width_css * zoom;
        let logical_height = probe.height_css * zoom;
        window
            .set_size(LogicalSize::new(logical_width, logical_height))
            .map_err(|error| error.to_string())?;

        let expected_width = expected_device_width(&spec, &probe);
        let expected_height = expected_device_height(&spec, &probe);
        let pixels = with_view_async(&window, CAPTURE_TIMEOUT, move |view, reply| {
            view.set_zoom_level(zoom);
            await_relayout(&view, reply, expected_width, expected_height);
        })
        .await?;
        tauri::async_runtime::spawn_blocking(move || encode_snapshot_png(pixels))
            .await
            .map_err(|error| format!("PNG encoding task failed: {error}"))?
    })
}

/// Keep the Cairo/WebKitGTK snapshot surface inside `EXPORT_MAX_DEVICE_DIMENSION`
/// (16,383 device px) by smoothly adapting the device scale on ultra-tall notes.
fn effective_capture_scale(spec: &ExportSpec, probe: &Probe) -> f64 {
    let height = probe.height_css.max(1.0);
    let max_dim = f64::from(crate::export::EXPORT_MAX_DEVICE_DIMENSION);
    (max_dim / height).min(spec.scale).max(0.25)
}

fn expected_device_width(spec: &ExportSpec, probe: &Probe) -> u32 {
    (spec.width_css * effective_capture_scale(spec, probe))
        .round()
        .max(1.0) as u32
}

fn expected_device_height(spec: &ExportSpec, probe: &Probe) -> u32 {
    (probe.height_css * effective_capture_scale(spec, probe))
        .round()
        .max(1.0) as u32
}

struct SnapshotPixels {
    data: Vec<u8>,
    format: cairo::Format,
    width: i32,
    height: i32,
    stride: i32,
}

/// Starts the two-animation-frame relayout handshake and, once it has
/// completed, snapshots the page. Runs on the GTK main thread: every WebKit
/// call below and `timeout_add_local` require that context.
fn await_relayout(
    view: &webkit2gtk::WebView,
    reply: Reply<SnapshotPixels>,
    expected_width: u32,
    expected_height: u32,
) {
    let poll_view = view.clone();
    // The flag is only polled after the clearing script has run, so a previous
    // value on the same page can never be mistaken for this load's relayout.
    view.evaluate_javascript(
        RELAYOUT_SCRIPT,
        None,
        None,
        None::<&webkit2gtk::gio::Cancellable>,
        move |result| match result {
            Ok(_) => poll_relayout(poll_view, reply, expected_width, expected_height),
            Err(error) => {
                reply.send(Err(format!("failed to start WebKitGTK relayout: {error}")));
            }
        },
    );
}

/// Polls the relayout flag on the GTK main context until it is set, the page
/// reports an error, or `RELAYOUT_TIMEOUT` elapses. Never snapshots a layout
/// that has not confirmed itself.
fn poll_relayout(
    view: webkit2gtk::WebView,
    reply: Reply<SnapshotPixels>,
    expected_width: u32,
    expected_height: u32,
) {
    let started = Instant::now();
    // `ControlFlow::Break` removes the source, so a settled or failed poll stops
    // itself without tracking the `SourceId`.
    let settled = Rc::new(Cell::new(false));
    let in_flight = Rc::new(Cell::new(false));

    webkit2gtk::glib::timeout_add_local(RELAYOUT_POLL_INTERVAL, move || {
        if settled.get() {
            return ControlFlow::Break;
        }
        if started.elapsed() >= RELAYOUT_TIMEOUT {
            settled.set(true);
            reply.send(Err("WebKitGTK relayout timed out".to_string()));
            return ControlFlow::Break;
        }
        if in_flight.get() {
            return ControlFlow::Continue;
        }
        in_flight.set(true);
        let callback_view = view.clone();
        let reply = reply.clone();
        let in_flight = Rc::clone(&in_flight);
        let settled = Rc::clone(&settled);
        view.evaluate_javascript(
            RELAYOUT_READY_SCRIPT,
            None,
            None,
            None::<&webkit2gtk::gio::Cancellable>,
            move |result| {
                in_flight.set(false);
                if settled.get() {
                    return;
                }
                match result {
                    Ok(value) if value.to_boolean() => {
                        settled.set(true);
                        snapshot(&callback_view, reply, expected_width, expected_height);
                    }
                    Ok(_) => {}
                    Err(error) => {
                        settled.set(true);
                        reply.send(Err(format!("failed to poll WebKitGTK relayout: {error}")));
                    }
                }
            },
        );
        ControlFlow::Continue
    });
}

fn snapshot(
    view: &webkit2gtk::WebView,
    reply: Reply<SnapshotPixels>,
    expected_width: u32,
    expected_height: u32,
) {
    view.snapshot(
        SnapshotRegion::FullDocument,
        SnapshotOptions::NONE,
        None::<&webkit2gtk::gio::Cancellable>,
        move |result| {
            reply.send(extract_snapshot_pixels(
                result,
                expected_width,
                expected_height,
            ));
        },
    );
}

fn extract_snapshot_pixels(
    result: Result<cairo::Surface, webkit2gtk::glib::Error>,
    expected_width: u32,
    expected_height: u32,
) -> Result<SnapshotPixels, String> {
    let surface = result.map_err(|error| error.to_string())?;
    let mapped = surface
        .map_to_image(None)
        .map_err(|error| format!("failed to map snapshot surface: {error}"))?;
    let width = mapped.width();
    let height = mapped.height();
    let stride = mapped.stride();
    let format = mapped.format();
    if width <= 0 || height <= 0 || stride <= 0 {
        return Err("WebKitGTK returned an empty snapshot".into());
    }
    let width_u32 = width as u32;
    let height_u32 = height as u32;
    if width_u32 != expected_width {
        return Err(format!(
            "WebKitGTK snapshot is {} px wide, expected {} px; this display/scale combination cannot produce a crisp export",
            width_u32, expected_width
        ));
    }
    check_snapshot_height(height_u32, expected_height)?;
    let expected_len = (height as usize)
        .checked_mul(stride as usize)
        .ok_or_else(|| "snapshot buffer dimensions overflowed".to_string())?;
    let mut copied: Result<Vec<u8>, String> = Ok(Vec::new());
    mapped
        .with_data(|slice| {
            let target = slice.get(..expected_len).unwrap_or(slice);
            copied = crate::scoped_io::try_copy_slice(target, "snapshot pixel buffer");
        })
        .map_err(|error| format!("failed to read snapshot pixels: {error}"))?;
    let data = copied?;
    if data.len() < expected_len {
        return Err("WebKitGTK returned a truncated pixel buffer".into());
    }
    Ok(SnapshotPixels {
        data,
        format,
        width,
        height,
        stride,
    })
}

fn encode_snapshot_png(pixels: SnapshotPixels) -> Result<Vec<u8>, String> {
    let surface = cairo::ImageSurface::create_for_data(
        pixels.data,
        pixels.format,
        pixels.width,
        pixels.height,
        pixels.stride,
    )
    .map_err(|error| format!("failed to create image surface: {error}"))?;
    let mut bytes = Vec::new();
    surface
        .write_to_png(&mut bytes)
        .map_err(|error| format!("failed to encode PNG: {error}"))?;
    if !bytes.starts_with(b"\x89PNG\r\n\x1a\n") || bytes.len() < 24 {
        return Err("snapshot did not produce a valid PNG".into());
    }
    Ok(bytes)
}

/// Height check kept free of `cairo::Surface` so it is unit-testable. The
/// measured document height and the zoomed window can round against each other
/// by one device pixel; anything larger means content was cut off.
fn check_snapshot_height(captured_height: u32, expected_height: u32) -> Result<(), String> {
    if captured_height.abs_diff(expected_height) > SNAPSHOT_HEIGHT_TOLERANCE_PX {
        return Err(format!(
            "WebKitGTK snapshot is {} px tall, expected {} px; the document would be truncated",
            captured_height, expected_height
        ));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scale_math_keeps_css_width_and_device_pixels() {
        for (width, scale, gdk) in [
            (800.0_f64, 2.0, 1.0),
            (800.0, 2.0, 2.0),
            (800.0, 2.0, 1.25),
            (1200.0, 3.0, 1.5),
        ] {
            let zoom = scale / gdk;
            let logical_width = width * zoom;
            assert!((logical_width / zoom - width).abs() < f64::EPSILON);
            assert!((logical_width * gdk - width * scale).abs() < 1e-6);
        }
    }

    #[test]
    fn expected_device_height_scales_the_measured_page() {
        let spec = ExportSpec::new(800, 2).unwrap();
        let probe = Probe {
            height_css: 1234.5,
            incomplete: false,
        };
        assert_eq!(expected_device_height(&spec, &probe), 2469);
    }

    #[test]
    fn snapshot_height_allows_one_pixel_of_zoom_rounding() {
        assert!(check_snapshot_height(1200, 1200).is_ok());
        assert!(check_snapshot_height(1201, 1200).is_ok());
        assert!(check_snapshot_height(1199, 1200).is_ok());
    }

    #[test]
    fn snapshot_height_rejects_a_truncated_document() {
        let error =
            check_snapshot_height(1200, 2400).expect_err("a half-height snapshot must be rejected");
        assert!(error.contains("1200 px tall"), "{error}");
        assert!(error.contains("expected 2400 px"), "{error}");
        assert!(error.contains("truncated"), "{error}");
        assert!(check_snapshot_height(1203, 1200).is_err());
    }
}
