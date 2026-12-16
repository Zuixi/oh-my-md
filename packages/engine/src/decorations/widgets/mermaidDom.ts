import { Facet } from "@codemirror/state"
import type { EditorView } from "@codemirror/view"
import { icon } from "../icons"
import { mediaInspectHandler } from "../mediaInspect"
import { normalizeMermaidError } from "../../mermaid/renderer"

const COPY_FEEDBACK_MS = 1500
const ERROR_LOCATION_RE = /\bline\s+(\d+)(?:[^\d\n]{0,16}?\bcol(?:umn)?\s+(\d+))?/i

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

export function labelsForView(view?: EditorView): MermaidWidgetLabels {
  return view?.state?.facet?.(mermaidLabels) ?? DEFAULT_MERMAID_LABELS
}

export function syncMermaidToolbarVisibility(body: HTMLElement): void {
  const toolbar = body.parentElement?.querySelector<HTMLElement>(".omd-mermaid-toolbar")
  if (toolbar) toolbar.hidden = body.dataset.omdRender !== "svg"
}

export function createMermaidEditButton(
  labels: MermaidWidgetLabels,
  view: EditorView | undefined,
  wrap: HTMLElement | undefined,
  onEditSource: (event: MouseEvent) => void,
): HTMLButtonElement | null {
  if (!view || !wrap || view.state?.readOnly) return null
  const button = document.createElement("button")
  button.type = "button"
  button.className = "omd-mermaid-state-action"
  button.textContent = labels.editSource
  button.addEventListener("click", event => {
    event.preventDefault()
    event.stopPropagation()
    onEditSource(event)
  })
  return button
}

export function createMermaidToolbar(params: {
  readonly view: EditorView
  readonly wrap: HTMLElement
  readonly src: string
  readonly isActive: () => boolean
  readonly onEditSource: (event: MouseEvent) => void
  readonly setCopyTimer: (timer: ReturnType<typeof setTimeout> | null, expected?: ReturnType<typeof setTimeout>) => void
}): HTMLElement {
  const { view, wrap, src, isActive, onEditSource, setCopyTimer } = params
  const labels = labelsForView(view)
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
        onEditSource(event)
      }
      handler({
        kind: "mermaid",
        source: src,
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
    void write.call(navigator.clipboard, src).then(() => {
      if (!isActive() || !copyBtn.isConnected) return
      const currentLabels = labelsForView(view)
      copyBtn.classList.add("is-copied")
      copyBtn.setAttribute("aria-label", currentLabels.copiedSource)
      copyBtn.title = currentLabels.copiedSource
      copyBtn.replaceChildren(icon("check"))
      const timer = setTimeout(() => {
        setCopyTimer(null, timer)
        if (!copyBtn.isConnected) return
        const freshLabels = labelsForView(view)
        copyBtn.classList.remove("is-copied")
        copyBtn.setAttribute("aria-label", freshLabels.copySource)
        copyBtn.title = freshLabels.copySource
        copyBtn.replaceChildren(icon("copy"))
      }, COPY_FEEDBACK_MS)
      setCopyTimer(timer)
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
    onEditSource(event)
  })
  toolbar.appendChild(sourceBtn)

  return toolbar
}

export function renderMermaidEmptyBox(
  el: HTMLElement,
  labels: MermaidWidgetLabels,
  editButton: HTMLButtonElement | null,
): void {
  const box = document.createElement("div")
  box.className = "omd-mermaid-state omd-mermaid-empty"
  box.setAttribute("role", "status")

  const message = document.createElement("span")
  message.className = "omd-mermaid-state-label"
  message.textContent = labels.empty
  box.appendChild(message)

  if (editButton) box.appendChild(editButton)

  el.replaceChildren(box)
  el.dataset.omdRender = "empty"
  el.dataset.omdErrorKind = "empty"
}

export function renderMermaidLoadingBox(
  el: HTMLElement,
  labels: MermaidWidgetLabels,
): void {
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

export function renderMermaidErrorCard(params: {
  readonly el: HTMLElement
  readonly src: string
  readonly error: unknown
  readonly labels: MermaidWidgetLabels
  readonly editButton: HTMLButtonElement | null
  readonly onDetailsToggle: () => void
}): void {
  const { el, src, error, labels, editButton, onDetailsToggle } = params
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

  if (editButton) header.appendChild(editButton)
  card.appendChild(header)

  if (normalized.message.trim()) {
    const details = document.createElement("details")
    details.className = "omd-mermaid-error-details"
    details.addEventListener("toggle", onDetailsToggle)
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
  source.textContent = src
  card.appendChild(source)

  el.replaceChildren(card)
  syncMermaidToolbarVisibility(el)
}
