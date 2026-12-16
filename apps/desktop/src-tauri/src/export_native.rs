use super::{
    ExportFormat, ExportSpec, ExportWarning, RenderOutput, EXPORT_MIN_HEIGHT_CSS,
    EXPORT_READY_TIMEOUT_SECS, EXPORT_TIMEOUT_SECS,
};
use block2::RcBlock;
use objc2::rc::Retained;
use objc2::runtime::{AnyObject, ProtocolObject};
use objc2::{define_class, msg_send, ClassType, DefinedClass, MainThreadOnly, Message};
use objc2_app_kit::{NSBackingStoreType, NSWindow, NSWindowStyleMask};
use objc2_core_foundation::{CFData, CGPoint, CGRect, CGSize};
use objc2_core_graphics::{
    CGBitmapContextCreate, CGColorSpace, CGContext, CGDataProvider, CGImageAlphaInfo, CGPDFBox,
    CGPDFDocument, CGPDFPage,
};
use objc2_foundation::{
    MainThreadMarker, NSData, NSError, NSNumber, NSObject, NSObjectProtocol, NSString,
};
use objc2_web_kit::{
    WKNavigation, WKNavigationDelegate, WKPDFConfiguration, WKWebView, WKWebViewConfiguration,
};
use std::cell::{Cell, RefCell};
use std::os::raw::c_void;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc};
use std::time::{Duration, Instant};
use tauri::AppHandle;

const OFFSCREEN_X: f64 = -20_000.0;
const OFFSCREEN_Y: f64 = -20_000.0;
/// How long to wait for `window.__omdExportReady` before exporting anyway.
/// One cross-platform deadline: macOS used to wait 5 s while Windows/Linux
/// waited 20 s, so the same heavy document degraded on one OS only.
const READY_TIMEOUT: Duration = Duration::from_secs(EXPORT_READY_TIMEOUT_SECS);
const READY_POLL_MS: u64 = 100;
/// Cancel is cooperative and checked on the main queue; 50 ms keeps the
/// offscreen window from lingering perceptibly after the user clicks Cancel.
const CANCEL_POLL_MS: u64 = 50;
/// Error reported by every timeout path so the caller sees one stable message.
const EXPORT_TIMEOUT_MESSAGE: &str = "export timed out";
/// One-shot deadline after which a parked offscreen export is closed and
/// rejected. It matches the previous channel timeout, so the cleanup does not
/// shorten the time a legitimate large export may take. Strictly shorter than
/// `EXPORT_CHANNEL_BACKSTOP` so this cleanup normally wins; otherwise a page
/// that never finishes navigating would leave its hidden window and delegate
/// parked for the life of the process.
const EXPORT_CLEANUP_MS: u64 = EXPORT_TIMEOUT_SECS * 1_000;
/// Extra time for the main-queue cleanup message to arrive before the blocking
/// channel wait gives up. The backstop only fires if the main queue never ran.
const EXPORT_BACKSTOP_GRACE_SECS: u64 = 2;
const EXPORT_CHANNEL_BACKSTOP: Duration =
    Duration::from_secs(EXPORT_TIMEOUT_SECS + EXPORT_BACKSTOP_GRACE_SECS);

#[path = "export_native_dispatch.rs"]
mod dispatch;

#[path = "export_pdf_macos.rs"]
mod pdf_macos;

use dispatch::dispatch_after;

struct PollState {
    delegate: Retained<ExportDelegate>,
    webview: Retained<WKWebView>,
    deadline: Instant,
}

unsafe extern "C" fn poll_trampoline(ctx: *mut c_void) {
    let state = unsafe { Box::from_raw(ctx as *mut PollState) };
    poll_ready(*state);
}

fn schedule_poll(state: PollState, delay_ms: u64) {
    let context = Box::into_raw(Box::new(state)) as *mut c_void;
    dispatch_after(delay_ms, context, poll_trampoline);
}

struct TimeoutState {
    delegate: Retained<ExportDelegate>,
}

unsafe extern "C" fn timeout_trampoline(context: *mut c_void) {
    let state = unsafe { Box::from_raw(context as *mut TimeoutState) };
    state.delegate.fail_if_pending(EXPORT_TIMEOUT_MESSAGE);
}

struct ExportIvars {
    window: RefCell<Option<Retained<NSWindow>>>,
    webview: RefCell<Option<Retained<WKWebView>>>,
    printing: Cell<bool>,
    format: ExportFormat,
    spec: ExportSpec,
    page: super::export_page::PageSetup,
    tx: RefCell<Option<mpsc::Sender<Result<RenderOutput, String>>>>,
    cancel: Arc<AtomicBool>,
}

define_class!(
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[ivars = ExportIvars]
    struct ExportDelegate;

    unsafe impl NSObjectProtocol for ExportDelegate {}

    unsafe impl WKNavigationDelegate for ExportDelegate {
        #[unsafe(method(webView:didFinishNavigation:))]
        fn did_finish_navigation(&self, webview: &WKWebView, _navigation: Option<&WKNavigation>) {
            let deadline = Instant::now() + READY_TIMEOUT;
            poll_ready(PollState {
                delegate: self.retain(),
                webview: webview.retain(),
                deadline,
            });
        }

        #[unsafe(method(webView:didFailNavigation:withError:))]
        fn did_fail_navigation(
            &self,
            _webview: &WKWebView,
            _navigation: Option<&WKNavigation>,
            error: &NSError,
        ) {
            self.complete(Err(error.localizedDescription().to_string()));
        }

        #[unsafe(method(webView:didFailProvisionalNavigation:withError:))]
        fn did_fail_provisional(
            &self,
            _webview: &WKWebView,
            _navigation: Option<&WKNavigation>,
            error: &NSError,
        ) {
            self.complete(Err(error.localizedDescription().to_string()));
        }
    }
);

thread_local! {
    static LIVE_EXPORTS: RefCell<Vec<Retained<ExportDelegate>>> = const { RefCell::new(Vec::new()) };
}

pub(crate) async fn render(
    app: AppHandle,
    html: String,
    spec: ExportSpec,
    format: ExportFormat,
    cancel: Arc<AtomicBool>,
    page: super::export_page::PageSetup,
) -> Result<RenderOutput, String> {
    let backstop = if format == ExportFormat::Pdf {
        Duration::from_secs(pdf_macos::PRINT_TIMEOUT_SECS + EXPORT_BACKSTOP_GRACE_SECS)
    } else {
        EXPORT_CHANNEL_BACKSTOP
    };
    let (tx, rx) = mpsc::channel();
    app.run_on_main_thread(move || begin(html, spec, format, page, tx, cancel))
        .map_err(|error| error.to_string())?;
    tauri::async_runtime::spawn_blocking(move || {
        rx.recv_timeout(backstop)
            .map_err(|_| EXPORT_TIMEOUT_MESSAGE.to_string())
    })
    .await
    .map_err(|error| error.to_string())??
}

fn begin(
    html: String,
    spec: ExportSpec,
    format: ExportFormat,
    page: super::export_page::PageSetup,
    tx: mpsc::Sender<Result<RenderOutput, String>>,
    cancel: Arc<AtomicBool>,
) {
    let fail = tx.clone();
    if let Err(error) = start(html, spec, format, page, tx, cancel) {
        let _ = fail.send(Err(error));
    }
}

fn start(
    html: String,
    spec: ExportSpec,
    format: ExportFormat,
    page: super::export_page::PageSetup,
    tx: mpsc::Sender<Result<RenderOutput, String>>,
    cancel: Arc<AtomicBool>,
) -> Result<(), String> {
    if cancel.load(Ordering::SeqCst) {
        return Err(super::export_cancel::EXPORT_CANCELLED.into());
    }
    let mtm = MainThreadMarker::new().ok_or("export must run on the main thread")?;
    let style = if format == ExportFormat::Pdf {
        NSWindowStyleMask::Titled
    } else {
        NSWindowStyleMask::Borderless
    };
    let window = make_window(mtm, spec, style);
    let webview = make_webview(mtm, spec);
    window.setContentView(Some(webview.as_super()));
    window.orderBack(None);
    let delegate =
        ExportDelegate::create(mtm, window, webview.clone(), format, spec, page, tx, cancel);
    park(delegate.clone(), format);
    unsafe { webview.setNavigationDelegate(Some(ProtocolObject::from_ref(&*delegate))) };
    unsafe { webview.loadHTMLString_baseURL(&NSString::from_str(&html), None) };
    Ok(())
}

fn make_window(
    mtm: MainThreadMarker,
    spec: ExportSpec,
    style: NSWindowStyleMask,
) -> Retained<NSWindow> {
    let rect = CGRect::new(
        CGPoint::new(OFFSCREEN_X, OFFSCREEN_Y),
        CGSize::new(spec.width_css, EXPORT_MIN_HEIGHT_CSS),
    );
    let window = unsafe {
        NSWindow::initWithContentRect_styleMask_backing_defer(
            NSWindow::alloc(mtm),
            rect,
            style,
            NSBackingStoreType::Buffered,
            false,
        )
    };
    unsafe { window.setReleasedWhenClosed(false) };
    window
}

fn make_webview(mtm: MainThreadMarker, spec: ExportSpec) -> Retained<WKWebView> {
    let frame = CGRect::new(
        CGPoint::ZERO,
        CGSize::new(spec.width_css, EXPORT_MIN_HEIGHT_CSS),
    );
    let configuration = unsafe { WKWebViewConfiguration::new(mtm) };
    unsafe { WKWebView::initWithFrame_configuration(WKWebView::alloc(mtm), frame, &configuration) }
}

impl ExportDelegate {
    #[allow(clippy::too_many_arguments)]
    fn create(
        mtm: MainThreadMarker,
        window: Retained<NSWindow>,
        webview: Retained<WKWebView>,
        format: ExportFormat,
        spec: ExportSpec,
        page: super::export_page::PageSetup,
        tx: mpsc::Sender<Result<RenderOutput, String>>,
        cancel: Arc<AtomicBool>,
    ) -> Retained<Self> {
        let this = mtm.alloc::<Self>().set_ivars(ExportIvars {
            window: RefCell::new(Some(window)),
            webview: RefCell::new(Some(webview)),
            printing: Cell::new(false),
            format,
            spec,
            page,
            tx: RefCell::new(Some(tx)),
            cancel,
        });
        unsafe { msg_send![super(this), init] }
    }

    pub(super) fn window_clone(&self) -> Option<Retained<NSWindow>> {
        self.ivars().window.borrow().clone()
    }

    pub(super) fn page_setup(&self) -> &super::export_page::PageSetup {
        &self.ivars().page
    }

    pub(super) fn set_printing(&self, printing: bool) {
        self.ivars().printing.set(printing);
    }

    fn fail_if_pending(&self, message: &str) {
        if self.is_pending() {
            self.complete(Err(message.to_string()));
        }
    }

    pub(super) fn is_pending(&self) -> bool {
        self.ivars().tx.borrow().is_some()
    }

    pub(super) fn cancel_requested(&self) -> bool {
        self.ivars().cancel.load(Ordering::SeqCst)
    }

    fn teardown(&self) {
        if let Some(webview) = self.ivars().webview.borrow_mut().take() {
            unsafe { webview.setNavigationDelegate(None) };
        }
        if let Some(window) = self.ivars().window.borrow_mut().take() {
            window.close();
        }
        unpark(self);
    }

    pub(super) fn take_tx(&self) -> Option<mpsc::Sender<Result<RenderOutput, String>>> {
        take_pending(&self.ivars().tx)
    }

    pub(super) fn cancel_clone(&self) -> Arc<AtomicBool> {
        Arc::clone(&self.ivars().cancel)
    }

    pub(super) fn finish_print_teardown(&self) {
        self.ivars().printing.set(false);
        self.teardown();
    }

    pub(super) fn finish_print(&self, result: Result<RenderOutput, String>) {
        self.ivars().printing.set(false);
        let tx = take_pending(&self.ivars().tx);
        self.teardown();
        if let Some(tx) = tx {
            let _ = tx.send(result);
        }
    }

    pub(super) fn complete(&self, result: Result<RenderOutput, String>) {
        let Some(tx) = take_pending(&self.ivars().tx) else {
            return;
        };
        if !self.ivars().printing.get() {
            self.teardown();
        }
        let _ = tx.send(result);
    }
}

fn take_pending<T>(slot: &RefCell<Option<T>>) -> Option<T> {
    slot.borrow_mut().take()
}

fn park(delegate: Retained<ExportDelegate>, format: ExportFormat) {
    LIVE_EXPORTS.with(|live| live.borrow_mut().push(delegate.clone()));
    let cancel_delegate = delegate.clone();
    let cleanup_ms = if format == ExportFormat::Pdf {
        pdf_macos::PRINT_TIMEOUT_SECS * 1_000
    } else {
        EXPORT_CLEANUP_MS
    };
    let context = Box::into_raw(Box::new(TimeoutState { delegate })) as *mut c_void;
    dispatch_after(cleanup_ms, context, timeout_trampoline);
    schedule_cancel_poll(cancel_delegate);
}

struct CancelPollState {
    delegate: Retained<ExportDelegate>,
}

unsafe extern "C" fn cancel_trampoline(context: *mut c_void) {
    let state = unsafe { Box::from_raw(context as *mut CancelPollState) };
    if state.delegate.cancel_requested() {
        state
            .delegate
            .fail_if_pending(super::export_cancel::EXPORT_CANCELLED);
        return;
    }
    if state.delegate.is_pending() {
        schedule_cancel_poll(state.delegate);
    }
}

fn schedule_cancel_poll(delegate: Retained<ExportDelegate>) {
    let context = Box::into_raw(Box::new(CancelPollState { delegate })) as *mut c_void;
    dispatch_after(CANCEL_POLL_MS, context, cancel_trampoline);
}

fn unpark(delegate: &ExportDelegate) {
    LIVE_EXPORTS.with(|live| {
        live.borrow_mut()
            .retain(|item| !std::ptr::eq(&**item, delegate));
    });
}

fn poll_ready(state: PollState) {
    if !state.delegate.is_pending() {
        return;
    }
    let script = NSString::from_str("window.__omdExportReady === true");
    let eval_view = state.webview.clone();
    let block = RcBlock::new(move |value: *mut AnyObject, _error: *mut NSError| {
        if !state.delegate.is_pending() {
            return;
        }
        let ready = js_bool(value);
        if ready {
            after_ready(state.delegate.clone(), state.webview.clone(), None);
        } else if state.deadline <= Instant::now() {
            after_ready(
                state.delegate.clone(),
                state.webview.clone(),
                Some(ExportWarning {
                    code: "partial-render".into(),
                    detail: Some(format!(
                        "the export page did not finish loading fonts or images within {EXPORT_READY_TIMEOUT_SECS} s"
                    )),
                }),
            );
        } else {
            schedule_poll(
                PollState {
                    delegate: state.delegate.clone(),
                    webview: state.webview.clone(),
                    deadline: state.deadline,
                },
                READY_POLL_MS,
            );
        }
    });
    unsafe { eval_view.evaluateJavaScript_completionHandler(&script, Some(&block)) };
}

fn after_ready(
    delegate: Retained<ExportDelegate>,
    webview: Retained<WKWebView>,
    partial: Option<ExportWarning>,
) {
    if delegate.ivars().format == ExportFormat::Pdf {
        pdf_macos::print_pdf(delegate, webview, partial);
        return;
    }
    let spec = delegate.ivars().spec;
    let script = NSString::from_str(&super::measure_export_script(
        EXPORT_MIN_HEIGHT_CSS,
        1_000_000.0,
    ));
    let eval_view = webview.clone();
    let block = RcBlock::new(move |value: *mut AnyObject, error: *mut NSError| {
        if let Some(message) = ns_error(error) {
            delegate.complete(Err(message));
            return;
        }
        let measured = js_number(value).unwrap_or(EXPORT_MIN_HEIGHT_CSS);
        let (height, clamp_warning) = spec.clamp_height_css_for(measured, ExportFormat::Png);
        let warning = clamp_warning.or_else(|| partial.clone());
        resize_and_capture_png(delegate.clone(), webview.clone(), height, warning);
    });
    unsafe { eval_view.evaluateJavaScript_completionHandler(&script, Some(&block)) };
}

fn resize_and_capture_png(
    delegate: Retained<ExportDelegate>,
    webview: Retained<WKWebView>,
    height: f64,
    warning: Option<ExportWarning>,
) {
    let spec = delegate.ivars().spec;
    let size = CGSize::new(spec.width_css, height);
    if let Some(window) = delegate.ivars().window.borrow().as_ref() {
        window.setFrame_display(
            CGRect::new(CGPoint::new(OFFSCREEN_X, OFFSCREEN_Y), size),
            true,
        );
    }
    webview.setFrame(CGRect::new(CGPoint::ZERO, size));
    capture_png(delegate, webview, warning);
}

fn capture_png(
    delegate: Retained<ExportDelegate>,
    webview: Retained<WKWebView>,
    warning: Option<ExportWarning>,
) {
    let spec = delegate.ivars().spec;
    let size = webview.bounds().size;
    let config = unsafe { WKPDFConfiguration::new(main_thread()) };
    unsafe { config.setRect(webview.bounds()) };
    let block = RcBlock::new(move |data: *mut NSData, error: *mut NSError| {
        let pdf = match pdf_bytes(data, error) {
            Ok(pdf) => pdf,
            Err(err) => {
                delegate.complete(Err(err));
                return;
            }
        };
        let Some(tx) = delegate.take_tx() else {
            return;
        };
        let cancel = delegate.cancel_clone();
        delegate.teardown();
        let warning = warning.clone();
        tauri::async_runtime::spawn_blocking(move || {
            if cancel.load(Ordering::SeqCst) {
                let _ = tx.send(Err(super::export_cancel::EXPORT_CANCELLED.into()));
                return;
            }
            let result = rasterize_pdf_to_png_scaled(&pdf, size.width, size.height, spec.scale)
                .map(|bytes| RenderOutput { bytes, warning });
            let _ = tx.send(result);
        });
    });
    unsafe { webview.createPDFWithConfiguration_completionHandler(Some(&config), &block) };
}

fn rasterize_pdf_to_png_scaled(
    pdf: &[u8],
    width_css: f64,
    height_css: f64,
    scale: f64,
) -> Result<Vec<u8>, String> {
    if !pdf.starts_with(b"%PDF") {
        return Err("PDF export did not produce a PDF".into());
    }
    let width = (width_css * scale).round().max(1.0) as usize;
    let height = (height_css * scale).round().max(1.0) as usize;
    let width_u32 = u32::try_from(width).map_err(|_| "export width exceeds u32".to_string())?;
    let height_u32 = u32::try_from(height).map_err(|_| "export height exceeds u32".to_string())?;
    let bytes_per_row = width
        .checked_mul(4)
        .ok_or_else(|| "export bitmap stride overflowed".to_string())?;
    let byte_len = bytes_per_row
        .checked_mul(height)
        .ok_or_else(|| "export bitmap size overflowed".to_string())?;

    let cf_data = CFData::from_bytes(pdf);
    let provider =
        CGDataProvider::with_cf_data(Some(&cf_data)).ok_or("failed to create PDF data provider")?;
    let doc =
        CGPDFDocument::with_provider(Some(&provider)).ok_or("failed to rasterize exported PDF")?;
    let page = CGPDFDocument::page(Some(&doc), 1).ok_or("exported PDF has no pages")?;
    let color_space = CGColorSpace::new_device_rgb().ok_or("failed to create RGB color space")?;

    let mut rgba = crate::scoped_io::try_alloc_zeroed(byte_len, "export bitmap")?;
    {
        let context = unsafe {
            CGBitmapContextCreate(
                rgba.as_mut_ptr().cast(),
                width,
                height,
                8,
                bytes_per_row,
                Some(&color_space),
                CGImageAlphaInfo::PremultipliedLast.0,
            )
        }
        .ok_or("failed to create export graphics context")?;
        let rect = CGRect::new(CGPoint::ZERO, CGSize::new(width as f64, height as f64));
        let media_box = CGPDFPage::box_rect(Some(&page), CGPDFBox::MediaBox);
        let transform = pdf_raster_transform(media_box, width as f64, height as f64)?;
        CGContext::set_rgb_fill_color(Some(&context), 1.0, 1.0, 1.0, 1.0);
        CGContext::fill_rect(Some(&context), rect);
        // `CGPDFPage::drawing_transform` caps scale at 1.0 (never scales up),
        // which leaves 2x/3x retina exports centered inside a white margin.
        // In CoreGraphics CTM order, `scale_ctm` followed by `translate_ctm`
        // maps `(x, y)` -> `((x - origin.x) * sx, (y - origin.y) * sy)`.
        CGContext::scale_ctm(Some(&context), transform.scale_x, transform.scale_y);
        CGContext::translate_ctm(Some(&context), transform.translate_x, transform.translate_y);
        CGContext::draw_pdf_page(Some(&context), Some(&page));
    }

    let mut bytes = Vec::new();
    {
        let mut encoder = png::Encoder::new(&mut bytes, width_u32, height_u32);
        encoder.set_color(png::ColorType::Rgba);
        encoder.set_depth(png::BitDepth::Eight);
        let mut writer = encoder
            .write_header()
            .map_err(|error| format!("failed to write PNG header: {error}"))?;
        writer
            .write_image_data(&rgba)
            .map_err(|error| format!("failed to encode PNG: {error}"))?;
    }
    if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        Ok(bytes)
    } else {
        Err("image export did not produce PNG".into())
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
struct PdfRasterTransform {
    scale_x: f64,
    scale_y: f64,
    translate_x: f64,
    translate_y: f64,
}

fn pdf_raster_transform(
    media_box: CGRect,
    target_width: f64,
    target_height: f64,
) -> Result<PdfRasterTransform, String> {
    if !media_box.size.width.is_finite()
        || !media_box.size.height.is_finite()
        || media_box.size.width <= 0.0
        || media_box.size.height <= 0.0
        || !media_box.origin.x.is_finite()
        || !media_box.origin.y.is_finite()
    {
        return Err(format!(
            "exported PDF page has invalid media box: origin=({}, {}) size=({}, {})",
            media_box.origin.x, media_box.origin.y, media_box.size.width, media_box.size.height
        ));
    }
    Ok(PdfRasterTransform {
        scale_x: target_width / media_box.size.width,
        scale_y: target_height / media_box.size.height,
        translate_x: -media_box.origin.x,
        translate_y: -media_box.origin.y,
    })
}

fn pdf_bytes(data: *mut NSData, error: *mut NSError) -> Result<Vec<u8>, String> {
    if let Some(message) = ns_error(error) {
        return Err(message);
    }
    let bytes = ns_data_bytes(data).ok_or("PDF export produced no data")?;
    if bytes.starts_with(b"%PDF") {
        Ok(bytes)
    } else {
        Err("PDF export did not produce a PDF".into())
    }
}

fn main_thread() -> MainThreadMarker {
    MainThreadMarker::new().expect("export capture runs on the main thread")
}

fn ns_data_bytes(data: *mut NSData) -> Option<Vec<u8>> {
    if data.is_null() {
        return None;
    }
    Some(unsafe { &*data }.to_vec())
}

fn ns_error(error: *mut NSError) -> Option<String> {
    if error.is_null() {
        return None;
    }
    Some(unsafe { &*error }.localizedDescription().to_string())
}

fn js_number(value: *mut AnyObject) -> Option<f64> {
    if value.is_null() {
        return None;
    }
    unsafe { &*value }
        .downcast_ref::<NSNumber>()
        .map(NSNumber::doubleValue)
}

fn js_bool(value: *mut AnyObject) -> bool {
    if value.is_null() {
        return false;
    }
    unsafe { &*value }
        .downcast_ref::<NSNumber>()
        .map(|n| n.as_bool())
        .unwrap_or(false)
}

#[cfg(test)]
#[path = "export_native_tests.rs"]
mod tests;
