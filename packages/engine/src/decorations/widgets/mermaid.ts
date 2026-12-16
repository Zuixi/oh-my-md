import type { EditorView } from "@codemirror/view"
import { BlockWidget } from "../blockWidget"
import { blockWidgetRange } from "../blockSelectionOverlay"
import { withinRenderBudget } from "../renderBudget"
import { estimateMermaidHeightPx } from "../widgetHeights"
import {
  clearMermaidSvgCache,
  hasMermaidPersistentCache,
  isMermaidAbortError,
  peekMermaidDimensions,
  peekMermaidSvg,
  renderMermaidSvg,
  resolveDocumentMermaidTheme,
  subscribeDocumentMermaidTheme,
  subscribeMermaidFontKey,
  warmupMermaid,
  type MermaidRenderPriority,
  type MermaidTheme,
  type RenderedMermaid,
} from "../../mermaid/renderer"
import {
  DEFAULT_MERMAID_LABELS,
  createMermaidEditButton,
  createMermaidToolbar,
  extractMermaidErrorLocation,
  labelsForView,
  mermaidLabels,
  renderMermaidEmptyBox,
  renderMermaidErrorCard,
  renderMermaidLoadingBox,
  resolveMermaidLabels,
  syncMermaidToolbarVisibility,
  type MermaidErrorLocation,
  type MermaidLabelsInput,
  type MermaidWidgetLabels,
} from "./mermaidDom"

export {
  DEFAULT_MERMAID_LABELS,
  extractMermaidErrorLocation,
  mermaidLabels,
  resolveMermaidLabels,
  type MermaidErrorLocation,
  type MermaidLabelsInput,
  type MermaidWidgetLabels,
}

// Two-frame settle window (~32 ms at 60 Hz): filters rapid wheel scrolls and
// held arrow-key sweeps before starting a non-preemptible Mermaid render,
// while keeping cold viewport reveals crisp.
const RENDER_DEBOUNCE_MS = 32
const NATIVE_CONTROL_SELECTOR = "details, summary, .omd-mermaid-state-action, .omd-mermaid-toolbar"

function syncMermaidChromeClasses(wrap: HTMLElement | null | undefined): void {
  if (!wrap) return
  const toolbar = wrap.querySelector<HTMLElement>(".omd-mermaid-toolbar")
  wrap.classList.toggle("omd-mermaid-toolbar-open", Boolean(toolbar && !toolbar.hidden))
  wrap.classList.toggle(
    "omd-mermaid-has-state-action",
    wrap.querySelector(".omd-mermaid-state-action") !== null,
  )
}

interface ScrollerVisibilityTracker {
  readonly observer: IntersectionObserver
  readonly visible: WeakMap<Element, boolean>
  count: number
}

const scrollerTrackers = new WeakMap<HTMLElement, ScrollerVisibilityTracker>()

function trackWidgetVisibility(
  scroller: HTMLElement | undefined,
  wrap: HTMLElement,
): () => void {
  if (!scroller || typeof IntersectionObserver !== "function") return () => {}
  let tracker = scrollerTrackers.get(scroller)
  if (!tracker) {
    const visible = new WeakMap<Element, boolean>()
    const observer = new IntersectionObserver(
      entries => {
        for (const entry of entries) {
          visible.set(entry.target, entry.isIntersecting)
        }
      },
      { root: scroller },
    )
    tracker = { observer, visible, count: 0 }
    scrollerTrackers.set(scroller, tracker)
  }
  const activeTracker = tracker
  activeTracker.count += 1
  activeTracker.observer.observe(wrap)
  let released = false
  return () => {
    if (released) return
    released = true
    activeTracker.observer.unobserve(wrap)
    activeTracker.visible.delete(wrap)
    activeTracker.count -= 1
    if (activeTracker.count <= 0) {
      activeTracker.observer.disconnect()
      if (scrollerTrackers.get(scroller) === activeTracker) {
        scrollerTrackers.delete(scroller)
      }
    }
  }
}

/**
 * Zero-reflow priority check evaluated when the Mermaid scheduler picks the
 * next job. Never calls `getBoundingClientRect()` (which would force layout
 * right after DOM mutations); instead combines DOM-hidden tab detection,
 * async IntersectionObserver state, and CodeMirror's cached `visibleRanges`.
 */
function resolveWidgetPriority(
  widget: MermaidWidget,
  view: EditorView | undefined,
  wrap: HTMLElement | undefined,
): MermaidRenderPriority {
  if (!wrap || !wrap.isConnected) return "background"
  const scroller = view?.scrollDOM
  if (!scroller || !scroller.isConnected) return "visible"
  // Hidden background tabs carry `hidden={true}` (`display: none`).
  if (scroller.closest("[hidden]") !== null) return "background"
  const observed = scrollerTrackers.get(scroller)?.visible.get(wrap)
  if (observed !== undefined) return observed ? "visible" : "background"
  const visibleRanges = view?.visibleRanges
  if (Array.isArray(visibleRanges) && visibleRanges.length > 0) {
    const pos = blockWidgetRange(widget, view, wrap)?.from ?? widget.pos
    return visibleRanges.some(range => pos >= range.from && pos <= range.to)
      ? "visible"
      : "background"
  }
  return "visible"
}

export function clearMermaidSvgCacheForTest(): void {
  clearMermaidSvgCache()
}

function isScrollbarGutterPointer(event: MouseEvent): boolean {
  if (!(event.target instanceof HTMLElement)) return false
  const el = event.target
  if (!el.classList.contains("omd-block-body")) return false
  const rect = el.getBoundingClientRect()
  const onHorizontalBar =
    el.scrollWidth > el.clientWidth
    && event.clientY >= rect.top + el.clientTop + el.clientHeight
  const onVerticalBar =
    el.scrollHeight > el.clientHeight
    && event.clientX >= rect.left + el.clientLeft + el.clientWidth
  return onHorizontalBar || onVerticalBar
}

interface SettleBatch {
  readonly callbacks: Set<() => void>
  timer: ReturnType<typeof setTimeout> | null
}

let currentSettleBatch: SettleBatch | null = null

/**
 * Coalesce widgets mounted in the same JS turn onto a single settle timer so
 * they enter the Mermaid scheduler together in one macrotask, letting priority
 * ranking pick visible/active-tab diagrams ahead of off-screen or hidden tabs.
 */
function waitForDebounce(ms: number, signal: AbortSignal): Promise<boolean> {
  if (signal.aborted) return Promise.resolve(false)
  return new Promise(resolve => {
    let batch = currentSettleBatch
    if (!batch) {
      const created: SettleBatch = { callbacks: new Set(), timer: null }
      currentSettleBatch = created
      queueMicrotask(() => {
        if (currentSettleBatch === created) currentSettleBatch = null
      })
      created.timer = setTimeout(() => {
        created.timer = null
        if (currentSettleBatch === created) currentSettleBatch = null
        const pending = [...created.callbacks]
        created.callbacks.clear()
        for (const fn of pending) fn()
      }, ms)
      batch = created
    }
    const activeBatch = batch
    const onFire = () => {
      signal.removeEventListener("abort", onAbort)
      resolve(!signal.aborted)
    }
    const onAbort = () => {
      activeBatch.callbacks.delete(onFire)
      if (activeBatch.callbacks.size === 0 && activeBatch.timer !== null) {
        clearTimeout(activeBatch.timer)
        activeBatch.timer = null
        if (currentSettleBatch === activeBatch) currentSettleBatch = null
      }
      resolve(false)
    }
    activeBatch.callbacks.add(onFire)
    signal.addEventListener("abort", onAbort, { once: true })
  })
}

export class MermaidWidget extends BlockWidget {
  private unsubTheme: (() => void) | null = null
  private unsubFont: (() => void) | null = null
  private untrackVisibility: (() => void) | null = null
  private copyTimer: ReturnType<typeof setTimeout> | null = null
  private renderAbort: AbortController | null = null
  private currentView: EditorView | undefined

  protected get cssClass() { return "omd-mermaid" }

  // Reuse cached intrinsic viewBox height when warm (non-promoting lookup so
  // off-screen height queries never perturb SVG LRU order); fall back when cold.
  override get estimatedHeight() {
    return estimateMermaidHeightPx(peekMermaidDimensions(this.src)?.height)
  }

  protected override enterSourceOnClick(): boolean { return false }

  protected override nativePointerInteraction(event: MouseEvent): boolean {
    if (isScrollbarGutterPointer(event)) return true
    if (!(event.target instanceof Element)) return false
    return Boolean(event.target.closest(NATIVE_CONTROL_SELECTOR))
  }

  override ignoreEvent(event: Event): boolean {
    if (super.ignoreEvent(event)) return true
    if (event.target instanceof Element && event.target.closest(NATIVE_CONTROL_SELECTOR)) {
      return true
    }
    return false
  }

  override toDOM(view: EditorView) {
    // Abort any in-flight debounce or queued render from an earlier tile mount,
    // including when the revived tile hits the SVG cache synchronously.
    this.cancelActiveRender()
    this.replaceCopyTimer(null)
    this.currentView = view
    const wrap = super.toDOM(view)
    const body = wrap.querySelector<HTMLElement>(".omd-block-body")
    if (this.src.trim()) {
      const toolbar = createMermaidToolbar({
        view,
        wrap,
        src: this.src,
        isActive: () => this.isActive(),
        onEditSource: event => this.moveCaretIntoSource(view, event, wrap),
        setCopyTimer: (timer, expected) => this.replaceCopyTimer(timer, expected),
      })
      wrap.appendChild(toolbar)
      if (body) syncMermaidToolbarVisibility(body)
    }
    this.untrackVisibility?.()
    this.untrackVisibility = null
    this.unsubTheme?.()
    this.unsubFont?.()
    if (!this.src.trim()) {
      syncMermaidChromeClasses(wrap)
      this.unsubTheme = null
      this.unsubFont = null
      return wrap
    }
    syncMermaidChromeClasses(wrap)
    this.untrackVisibility = trackWidgetVisibility(view.scrollDOM, wrap)
    if (body?.dataset.omdRender === "loading" && !hasMermaidPersistentCache()) {
      warmupMermaid({ immediate: withinRenderBudget(view, this.pos) })
    }
    const triggerRerender = (theme: MermaidTheme) => {
      if (!this.isActive() || this.currentDom !== wrap || !wrap.isConnected) return
      const currentBody = wrap.querySelector<HTMLElement>(".omd-block-body")
      if (!currentBody) return
      void this.rerenderForTheme(view, wrap, currentBody, theme)
    }
    this.unsubTheme = subscribeDocumentMermaidTheme(triggerRerender)
    this.unsubFont = subscribeMermaidFontKey(() => {
      triggerRerender(resolveDocumentMermaidTheme())
    })
    return wrap
  }

  override destroy(dom?: HTMLElement) {
    super.destroy(dom)
    if (!this.isActive()) {
      this.cancelActiveRender()
      this.currentView = undefined
      this.untrackVisibility?.()
      this.untrackVisibility = null
      this.unsubTheme?.()
      this.unsubTheme = null
      this.unsubFont?.()
      this.unsubFont = null
      this.replaceCopyTimer(null)
    }
  }

  protected override onWrapClick(view: EditorView, wrap: HTMLElement, event: MouseEvent): void {
    const body = wrap.querySelector<HTMLElement>(".omd-block-body")
    // Rendered diagrams stay inline on body click; zoom and source editing are
    // triggered explicitly from the top-right figure toolbar.
    if (body?.dataset.omdRender === "svg") {
      view.focus()
      return
    }
    this.moveCaretIntoSource(view, event, wrap)
  }

  private replaceCopyTimer(
    next: ReturnType<typeof setTimeout> | null,
    expected?: ReturnType<typeof setTimeout>,
  ): void {
    if (expected !== undefined && this.copyTimer !== expected) return
    if (this.copyTimer !== null) clearTimeout(this.copyTimer)
    this.copyTimer = next
  }

  private cancelActiveRender(): void {
    if (this.renderAbort) {
      this.renderAbort.abort()
      this.renderAbort = null
    }
  }

  private nextRenderSignal(): AbortSignal {
    this.cancelActiveRender()
    const controller = new AbortController()
    this.renderAbort = controller
    return controller.signal
  }

  private mountRenderedSvg(body: HTMLElement, rendered: RenderedMermaid): void {
    body.classList.remove("omd-block-error")
    body.innerHTML = rendered.svg
    rendered.bindFunctions?.(body)
    body.dataset.omdRender = "svg"
    delete body.dataset.omdErrorKind
    syncMermaidToolbarVisibility(body)
    syncMermaidChromeClasses(body.parentElement)
  }

  protected override renderPlaceholder(
    el: HTMLElement,
    view?: EditorView,
    wrap?: HTMLElement,
  ): boolean | void {
    const labels = labelsForView(view)
    if (!this.src.trim()) {
      const editButton = createMermaidEditButton(
        labels,
        view,
        wrap,
        event => { if (view && wrap) this.moveCaretIntoSource(view, event, wrap) },
      )
      renderMermaidEmptyBox(el, labels, editButton)
      return true
    }

    const cached = peekMermaidSvg(this.src)
    if (cached) {
      this.mountRenderedSvg(el, cached)
      return true
    }

    renderMermaidLoadingBox(el, labels)
  }

  protected override renderErrorFallback(
    el: HTMLElement,
    error: unknown,
    view?: EditorView,
    wrap?: HTMLElement,
  ): boolean {
    const labels = labelsForView(view)
    const editButton = createMermaidEditButton(
      labels,
      view,
      wrap,
      event => { if (view && wrap) this.moveCaretIntoSource(view, event, wrap) },
    )
    renderMermaidErrorCard({
      el,
      src: this.src,
      error,
      labels,
      editButton,
      onDetailsToggle: () => {
        view?.requestMeasure()
      },
    })
    syncMermaidChromeClasses(wrap ?? el.parentElement)
    return true
  }

  protected async renderInto(el: HTMLElement): Promise<boolean> {
    if (!this.src.trim()) return false
    const signal = this.nextRenderSignal()
    if (!(await waitForDebounce(RENDER_DEBOUNCE_MS, signal))) return false
    if (!this.isActive(el) || signal.aborted) return false
    let rendered: RenderedMermaid
    try {
      rendered = await renderMermaidSvg(this.src, {
        signal,
        getPriority: () => resolveWidgetPriority(this, this.currentView, this.currentDom),
      })
    } catch (error) {
      if (!this.isActive(el) || signal.aborted || isMermaidAbortError(error)) return false
      throw error
    }
    if (!this.isActive(el) || signal.aborted) return false
    this.mountRenderedSvg(el, rendered)
    return true
  }

  private async rerenderForTheme(
    view: EditorView,
    wrap: HTMLElement,
    body: HTMLElement,
    theme: MermaidTheme,
  ): Promise<void> {
    if (!this.src.trim() || body.dataset.omdRender === "error") return
    // Respect Safe Mode's per-view render budget: a deferred off-budget block
    // still sitting on its placeholder must wait for `renderBudgetFlush`.
    if (body.dataset.omdRender === "loading" && !withinRenderBudget(view, this.pos)) return
    this.cancelActiveRender()
    const cached = peekMermaidSvg(this.src, { theme })
    if (cached) {
      this.mountRenderedSvg(body, cached)
      view.requestMeasure()
      return
    }
    const signal = this.nextRenderSignal()
    try {
      const rendered = await renderMermaidSvg(this.src, {
        theme,
        signal,
        getPriority: () => resolveWidgetPriority(this, view, wrap),
      })
      if (!this.isActive(body) || this.currentDom !== wrap || signal.aborted) return
      this.mountRenderedSvg(body, rendered)
      view.requestMeasure()
    } catch (error) {
      if (!this.isActive(body) || this.currentDom !== wrap || signal.aborted || isMermaidAbortError(error)) {
        return
      }
      // Keep an already-rendered diagram visible if a background theme re-render fails;
      // if the block was still loading, surface the syntax error so it never hangs on the skeleton.
      if (body.dataset.omdRender !== "svg") {
        this.renderErrorFallback(body, error, view, wrap)
        view.requestMeasure()
      }
    }
  }
}
