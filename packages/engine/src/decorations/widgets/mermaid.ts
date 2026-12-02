import { Facet } from "@codemirror/state"
import type { EditorView } from "@codemirror/view"
import { BlockWidget } from "../blockWidget"
import { blockWidgetRange } from "../blockSelectionOverlay"
import { icon } from "../icons"
import { mediaInspectHandler } from "../mediaInspect"
import { MERMAID_ESTIMATE_PX } from "../widgetHeights"
import { measureBlockWidget } from "../widgetMeasure"
import {
  clearMermaidSvgCache,
  getCachedMermaidSvg,
  nextMermaidId,
  normalizeMermaidError,
  renderMermaidSvg,
  subscribeDocumentMermaidTheme,
  type MermaidTheme,
} from "../../mermaid/renderer"
import { normalizeMermaidSvgMarkup } from "../../mermaid/svgSize"
import { instantiateCachedMermaidSvg } from "./mermaidSvgCache"

// Short settle window so rapid cursor sweeps across blocks skip redundant
// Mermaid parses, while document open and scroll render responsively.
const RENDER_DEBOUNCE_MS = 80
const COPY_FEEDBACK_MS = 1500
const ERROR_LOCATION_RE = /\bline\s+(\d+)(?:[^\d\n]{0,16}?\bcol(?:umn)?\s+(\d+))?/i
const NATIVE_CONTROL_SELECTOR = "details, summary, .omd-mermaid-state-action, .omd-mermaid-toolbar"

export interface MermaidWidgetLabels {
  readonly empty: string
  readonly loading: string
  readonly errorTitle: string
  readonly errorDetails: string
  readonly editSource: string
  readonly expand: string
  readonly copySource: string
  readonly copiedSource: string
  readonly viewSource: string
  readonly errorLine: (line: number, column?: number) => string
}

export type MermaidLabelsInput =
  | Partial<MermaidWidgetLabels>
  | (() => Partial<MermaidWidgetLabels>)

export const DEFAULT_MERMAID_LABELS: MermaidWidgetLabels = {
  empty: "Empty Mermaid diagram",
  loading: "Rendering diagram…",
  errorTitle: "Mermaid syntax error",
  errorDetails: "Error details",
  editSource: "Edit source",
  expand: "Zoom diagram",
  copySource: "Copy source",
  copiedSource: "Source copied",
  viewSource: "View source",
  errorLine: (line, column) => (column !== undefined ? `Line ${line}, column ${column}` : `Line ${line}`),
}

export const mermaidLabels = Facet.define<MermaidWidgetLabels, MermaidWidgetLabels>({
  combine: values => values[values.length - 1] ?? DEFAULT_MERMAID_LABELS,
})

export function resolveMermaidLabels(
  overrides?: MermaidLabelsInput,
): MermaidWidgetLabels {
  if (!overrides) return DEFAULT_MERMAID_LABELS
  if (typeof overrides === "function") {
    return {
      get empty() { return overrides().empty ?? DEFAULT_MERMAID_LABELS.empty },
      get loading() { return overrides().loading ?? DEFAULT_MERMAID_LABELS.loading },
      get errorTitle() { return overrides().errorTitle ?? DEFAULT_MERMAID_LABELS.errorTitle },
      get errorDetails() { return overrides().errorDetails ?? DEFAULT_MERMAID_LABELS.errorDetails },
      get editSource() { return overrides().editSource ?? DEFAULT_MERMAID_LABELS.editSource },
      get expand() { return overrides().expand ?? DEFAULT_MERMAID_LABELS.expand },
      get copySource() { return overrides().copySource ?? DEFAULT_MERMAID_LABELS.copySource },
      get copiedSource() { return overrides().copiedSource ?? DEFAULT_MERMAID_LABELS.copiedSource },
      get viewSource() { return overrides().viewSource ?? DEFAULT_MERMAID_LABELS.viewSource },
      errorLine: (line, column) => (overrides().errorLine ?? DEFAULT_MERMAID_LABELS.errorLine)(line, column),
    }
  }
  return { ...DEFAULT_MERMAID_LABELS, ...overrides }
}

export interface MermaidErrorLocation {
  readonly line: number
  readonly column?: number
}

export function extractMermaidErrorLocation(message: string): MermaidErrorLocation | null {
  const match = ERROR_LOCATION_RE.exec(message)
  if (!match) return null
  const line = Number.parseInt(match[1], 10)
  if (!Number.isFinite(line) || line < 1) return null
  if (match[2] === undefined) return { line }
  const column = Number.parseInt(match[2], 10)
  return Number.isFinite(column) && column >= 1 ? { line, column } : { line }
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

export class MermaidWidget extends BlockWidget {
  private unsubTheme: (() => void) | null = null
  private copyTimer: ReturnType<typeof setTimeout> | null = null
  private renderVersion = 0

  protected get cssClass() { return "omd-mermaid" }

  // SVG heights vary widely across diagram types; use a median estimate until
  // async rendering completes and triggers a real height measure.
  override get estimatedHeight() { return MERMAID_ESTIMATE_PX }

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
    // Invalidate any in-flight render from an earlier tile mount even when
    // the new tile hits the SVG cache synchronously and skips `renderInto`.
    this.renderVersion += 1
    const wrap = super.toDOM(view)
    const body = wrap.querySelector<HTMLElement>(".omd-block-body")
    if (this.src.trim()) {
      const toolbar = this.createDiagramToolbar(view, wrap)
      wrap.appendChild(toolbar)
      if (body) this.syncToolbarVisibility(body)
    }
    this.unsubTheme?.()
    if (!this.src.trim()) {
      this.unsubTheme = null
      return wrap
    }
    this.unsubTheme = subscribeDocumentMermaidTheme(theme => {
      if (!this.isActive() || this.currentDom !== wrap || !wrap.isConnected) return
      const currentBody = wrap.querySelector<HTMLElement>(".omd-block-body")
      if (!currentBody) return
      void this.rerenderForTheme(view, wrap, currentBody, theme)
    })
    return wrap
  }

  override destroy(dom?: HTMLElement) {
    super.destroy(dom)
    if (!this.isActive()) {
      this.unsubTheme?.()
      this.unsubTheme = null
      if (this.copyTimer !== null) {
        clearTimeout(this.copyTimer)
        this.copyTimer = null
      }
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

  private labelsOf(view?: EditorView): MermaidWidgetLabels {
    return view?.state?.facet?.(mermaidLabels) ?? DEFAULT_MERMAID_LABELS
  }

  private syncToolbarVisibility(body: HTMLElement): void {
    const toolbar = body.parentElement?.querySelector<HTMLElement>(".omd-mermaid-toolbar")
    if (toolbar) toolbar.hidden = body.dataset.omdRender !== "svg"
  }

  private createDiagramToolbar(view: EditorView, wrap: HTMLElement): HTMLElement {
    const labels = this.labelsOf(view)
    const toolbar = document.createElement("div")
    toolbar.className = "omd-mermaid-toolbar"
    toolbar.setAttribute("role", "toolbar")

    const handler = view.state?.facet?.(mediaInspectHandler) ?? null
    if (handler) {
      const expandBtn = document.createElement("button")
      expandBtn.type = "button"
      expandBtn.className = "omd-mermaid-tool-btn omd-mermaid-expand"
      expandBtn.setAttribute("aria-label", labels.expand)
      expandBtn.title = labels.expand
      expandBtn.appendChild(icon("maximize-2"))
      expandBtn.addEventListener("click", event => {
        event.preventDefault()
        event.stopPropagation()
        if (!wrap.isConnected || !view.dom?.isConnected) return
        const body = wrap.querySelector<HTMLElement>(".omd-block-body")
        if (body?.dataset.omdRender !== "svg" || !body.querySelector("svg")) return
        const editSource = view.state.readOnly ? undefined : () => {
          if (!wrap.isConnected || !view.dom?.isConnected) return
          this.moveCaretIntoSource(view, event, wrap)
        }
        handler({
          kind: "mermaid",
          source: this.src,
          editSource,
        })
      })
      toolbar.appendChild(expandBtn)
    }

    const copyBtn = document.createElement("button")
    copyBtn.type = "button"
    copyBtn.className = "omd-mermaid-tool-btn omd-mermaid-copy"
    copyBtn.setAttribute("aria-label", labels.copySource)
    copyBtn.title = labels.copySource
    copyBtn.appendChild(icon("copy"))
    copyBtn.addEventListener("click", event => {
      event.preventDefault()
      event.stopPropagation()
      const write = navigator.clipboard?.writeText
      if (!write) return
      void write.call(navigator.clipboard, this.src).then(() => {
        if (!this.isActive() || !copyBtn.isConnected) return
        const currentLabels = this.labelsOf(view)
        copyBtn.classList.add("is-copied")
        copyBtn.setAttribute("aria-label", currentLabels.copiedSource)
        copyBtn.title = currentLabels.copiedSource
        copyBtn.replaceChildren(icon("check"))
        if (this.copyTimer !== null) clearTimeout(this.copyTimer)
        this.copyTimer = setTimeout(() => {
          this.copyTimer = null
          if (!copyBtn.isConnected) return
          const freshLabels = this.labelsOf(view)
          copyBtn.classList.remove("is-copied")
          copyBtn.setAttribute("aria-label", freshLabels.copySource)
          copyBtn.title = freshLabels.copySource
          copyBtn.replaceChildren(icon("copy"))
        }, COPY_FEEDBACK_MS)
      }, () => {})
    })
    toolbar.appendChild(copyBtn)

    const sourceBtn = document.createElement("button")
    sourceBtn.type = "button"
    sourceBtn.className = "omd-mermaid-tool-btn omd-mermaid-source"
    sourceBtn.setAttribute("aria-label", labels.viewSource)
    sourceBtn.title = labels.viewSource
    sourceBtn.appendChild(icon("code"))
    sourceBtn.addEventListener("click", event => {
      event.preventDefault()
      event.stopPropagation()
      this.moveCaretIntoSource(view, event, wrap)
    })
    toolbar.appendChild(sourceBtn)

    return toolbar
  }

  private createEditActionButton(
    labels: MermaidWidgetLabels,
    view?: EditorView,
    wrap?: HTMLElement,
  ): HTMLButtonElement | null {
    if (!view || !wrap || view.state?.readOnly) return null
    const button = document.createElement("button")
    button.type = "button"
    button.className = "omd-mermaid-state-action"
    button.textContent = labels.editSource
    button.addEventListener("click", event => {
      event.preventDefault()
      event.stopPropagation()
      this.moveCaretIntoSource(view, event, wrap)
    })
    return button
  }

  protected override renderPlaceholder(
    el: HTMLElement,
    view?: EditorView,
    wrap?: HTMLElement,
  ): boolean | void {
    const labels = this.labelsOf(view)
    if (!this.src.trim()) {
      const box = document.createElement("div")
      box.className = "omd-mermaid-state omd-mermaid-empty"
      box.setAttribute("role", "status")

      const message = document.createElement("span")
      message.className = "omd-mermaid-state-label"
      message.textContent = labels.empty
      box.appendChild(message)

      const editButton = this.createEditActionButton(labels, view, wrap)
      if (editButton) box.appendChild(editButton)

      el.replaceChildren(box)
      el.dataset.omdRender = "empty"
      el.dataset.omdErrorKind = "empty"
      return true
    }

    const cached = getCachedMermaidSvg(this.src)
    if (cached) {
      el.innerHTML = normalizeMermaidSvgMarkup(instantiateCachedMermaidSvg(cached, nextMermaidId()))
      el.dataset.omdRender = "svg"
      delete el.dataset.omdErrorKind
      return true
    }

    const skeleton = document.createElement("div")
    skeleton.className = "omd-mermaid-loading"
    skeleton.setAttribute("role", "status")
    skeleton.setAttribute("aria-busy", "true")

    const bar = document.createElement("span")
    bar.className = "omd-mermaid-loading-bar"
    bar.setAttribute("aria-hidden", "true")
    skeleton.appendChild(bar)

    const label = document.createElement("span")
    label.className = "omd-mermaid-loading-label"
    label.textContent = labels.loading
    skeleton.appendChild(label)

    el.replaceChildren(skeleton)
    el.dataset.omdRender = "loading"
    delete el.dataset.omdErrorKind
  }

  protected override renderErrorFallback(
    el: HTMLElement,
    error: unknown,
    view?: EditorView,
    wrap?: HTMLElement,
  ): boolean {
    const labels = this.labelsOf(view)
    const normalized = normalizeMermaidError(error)
    const location = extractMermaidErrorLocation(normalized.message)

    el.classList.add("omd-block-error")
    el.dataset.omdRender = "error"
    el.dataset.omdErrorKind = "syntax"

    const card = document.createElement("div")
    card.className = "omd-mermaid-state omd-mermaid-error"
    card.setAttribute("role", "status")

    const header = document.createElement("div")
    header.className = "omd-mermaid-error-header"

    const summaryGroup = document.createElement("div")
    summaryGroup.className = "omd-mermaid-error-summary"
    summaryGroup.appendChild(icon("triangle-alert"))

    const title = document.createElement("span")
    title.className = "omd-mermaid-error-title"
    title.textContent = labels.errorTitle
    summaryGroup.appendChild(title)

    if (location) {
      const badge = document.createElement("span")
      badge.className = "omd-mermaid-error-location"
      badge.textContent = labels.errorLine(location.line, location.column)
      summaryGroup.appendChild(badge)
    }
    header.appendChild(summaryGroup)

    const editButton = this.createEditActionButton(labels, view, wrap)
    if (editButton) header.appendChild(editButton)
    card.appendChild(header)

    if (normalized.message.trim()) {
      const details = document.createElement("details")
      details.className = "omd-mermaid-error-details"
      details.addEventListener("toggle", () => {
        if (view && wrap) this.notifyMeasured(view, wrap)
        else view?.requestMeasure()
      })
      const summary = document.createElement("summary")
      summary.textContent = labels.errorDetails
      const detailText = document.createElement("pre")
      detailText.className = "omd-mermaid-error-detail-text"
      detailText.textContent = normalized.message
      details.append(summary, detailText)
      card.appendChild(details)
    }

    const source = document.createElement("pre")
    source.className = "omd-mermaid-error-source"
    source.textContent = this.src
    card.appendChild(source)

    el.replaceChildren(card)
    this.syncToolbarVisibility(el)
    return true
  }

  private notifyMeasured(view: EditorView, wrap: HTMLElement): void {
    view.requestMeasure()
    if (typeof view.dispatch === "function") {
      const pos = blockWidgetRange(this, view, wrap)?.from ?? this.pos
      view.dispatch({ effects: measureBlockWidget.of({ pos }) })
    }
  }

  protected async renderInto(el: HTMLElement) {
    if (!this.src.trim()) return
    const version = ++this.renderVersion
    await new Promise(r => setTimeout(r, RENDER_DEBOUNCE_MS))
    if (!this.isActive(el) || this.renderVersion !== version) return
    const id = nextMermaidId()
    let rendered: Awaited<ReturnType<typeof renderMermaidSvg>>
    try {
      rendered = await renderMermaidSvg(this.src, { id, useCache: true })
    } catch (error) {
      if (!this.isActive(el) || this.renderVersion !== version) return
      throw error
    }
    if (!this.isActive(el) || this.renderVersion !== version) return
    el.classList.remove("omd-block-error")
    const svgMarkup = rendered.id === id
      ? rendered.svg
      : instantiateCachedMermaidSvg({ id: rendered.id, svg: rendered.svg }, id)
    el.innerHTML = normalizeMermaidSvgMarkup(svgMarkup)
    rendered.bindFunctions?.(el)
    el.dataset.omdRender = "svg"
    delete el.dataset.omdErrorKind
    this.syncToolbarVisibility(el)
  }

  private async rerenderForTheme(
    view: EditorView,
    wrap: HTMLElement,
    body: HTMLElement,
    theme: MermaidTheme,
  ): Promise<void> {
    if (!this.src.trim() || body.dataset.omdRender === "error") return
    const version = ++this.renderVersion
    const cached = getCachedMermaidSvg(this.src, theme)
    if (cached) {
      body.classList.remove("omd-block-error")
      body.innerHTML = normalizeMermaidSvgMarkup(instantiateCachedMermaidSvg(cached, nextMermaidId()))
      body.dataset.omdRender = "svg"
      delete body.dataset.omdErrorKind
      this.syncToolbarVisibility(body)
      this.notifyMeasured(view, wrap)
      return
    }
    try {
      const id = nextMermaidId()
      const rendered = await renderMermaidSvg(this.src, { id, theme, useCache: true })
      if (!this.isActive(body) || this.currentDom !== wrap || this.renderVersion !== version) return
      body.classList.remove("omd-block-error")
      const svgMarkup = rendered.id === id
        ? rendered.svg
        : instantiateCachedMermaidSvg({ id: rendered.id, svg: rendered.svg }, id)
      body.innerHTML = normalizeMermaidSvgMarkup(svgMarkup)
      rendered.bindFunctions?.(body)
      body.dataset.omdRender = "svg"
      delete body.dataset.omdErrorKind
      this.syncToolbarVisibility(body)
      this.notifyMeasured(view, wrap)
    } catch (error) {
      if (!this.isActive(body) || this.currentDom !== wrap || this.renderVersion !== version) return
      // Keep an already-rendered diagram visible if a background theme re-render fails;
      // if the block was still loading, surface the syntax error so it never hangs on the skeleton.
      if (body.dataset.omdRender !== "svg") {
        this.renderErrorFallback(body, error, view, wrap)
        this.notifyMeasured(view, wrap)
      }
    }
  }
}
