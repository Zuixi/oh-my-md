import { BlockWidget, applyBlockEmbed, type BlockEmbed, type BlockSourceRange } from "../blockWidget"
import { resolveCodeLanguage, supportedLanguages } from "../../shiki/languages"
import { peekCodeHtml, renderCodeHtml } from "../../shiki/service"
import {
  isAbortError,
  resolveViewportPriority,
  trackScrollerVisibility,
  type RenderPriority,
} from "../../shared/renderScheduler"
import { createCodeLangPicker } from "./codeLangPicker"
import { replaceFenceInfo } from "../../fenceInfo"
import { EditorView, WidgetType } from "@codemirror/view"
import { syntaxTree } from "@codemirror/language"
import { countSourceLines, estimateCodeBlockHeightPx, CODE_CHROME_ESTIMATE_PX } from "../widgetHeights"
import {
  deferBlockRender, dropPendingBlockRender, type PendingRender, withinRenderBudget,
} from "../renderBudget"
import { blockWidgetRange, registerBlockWidget } from "../blockSelectionOverlay"
import { icon } from "../icons"
import { blockPrefixOf } from "../../format/blockPrefix"
import {
  CODE_POINTER_DRIFT_PX,
  renderedCodeOffsetAtPoint,
  startCodeSelectionDrag,
  type CodeSelectionDragHandle,
} from "./codeSelection"
import { renderedCodeSelectionRects } from "./codeSelectionRects"

const DEFAULT_TITLE_PLACEHOLDER = "Code block"
const COPY_RESET_MS = 1500
const EMPTY_EMBED: BlockEmbed = { quoteDepth: 0, listDepth: 0, quoteInList: false }

const wrapDragHandles = new WeakMap<HTMLElement, CodeSelectionDragHandle>()

function resolveCodePriority(
  widget: CodeWidget,
  view: EditorView | undefined,
  wrap: HTMLElement | undefined,
): RenderPriority {
  return resolveViewportPriority(view?.scrollDOM, wrap, () => {
    if (!view || !wrap) return undefined
    const visibleRanges = view.visibleRanges
    if (!Array.isArray(visibleRanges) || visibleRanges.length === 0) return undefined
    const pos = blockWidgetRange(widget, view, wrap)?.from ?? widget.pos
    return visibleRanges.some(range => pos >= range.from && pos <= range.to)
  })
}

export interface CodeChromeOptions {
  readonly title: string
  readonly lang: string
  /** Commits fence info (title/lang); passes `header` so callers can resolve the live range. */
  readonly onCommitInfo: (title: string, lang: string | null, header: HTMLElement) => void
  readonly onPickerDestroy?: (destroy: () => void) => void
}

/** Shared title input and language picker for `CodeWidget` and editing `CodeChromeWidget`. */
export function buildCodeChromeControls(view: EditorView, opts: CodeChromeOptions): HTMLElement {
  const header = document.createElement("div")
  header.className = "omd-code-header"
  header.addEventListener("mousedown", e => e.stopPropagation())

  const titleInput = document.createElement("input")
  titleInput.type = "text"
  titleInput.className = "omd-code-title"
  titleInput.placeholder = DEFAULT_TITLE_PLACEHOLDER
  titleInput.value = opts.title
  titleInput.spellcheck = false
  titleInput.addEventListener("change", () => opts.onCommitInfo(titleInput.value, null, header))
  header.appendChild(titleInput)

  const tools = document.createElement("div")
  tools.className = "omd-code-tools"

  const resolved = resolveCodeLanguage(opts.lang)
  const current = resolved ?? opts.lang.trim().toLowerCase()
  const langPicker = createCodeLangPicker({
    value: current || opts.lang.trim(),
    languages: supportedLanguages(),
    disabled: view.state?.readOnly,
    onSelect: lang => opts.onCommitInfo(titleInput.value, lang, header),
  })
  opts.onPickerDestroy?.(langPicker.destroy)
  tools.appendChild(langPicker.root)
  header.appendChild(tools)

  if (view.state?.readOnly) titleInput.disabled = true
  return header
}

/** Header chrome mounted on the opening fence line while editing code source. */
export class CodeChromeWidget extends WidgetType {
  private pickerDestroy: (() => void) | null = null
  private currentDom: HTMLElement | null = null

  constructor(
    readonly lang: string,
    readonly title: string,
    private readonly embed: BlockEmbed = EMPTY_EMBED,
  ) { super() }

  eq(other: CodeChromeWidget) {
    return this.lang === other.lang && this.title === other.title
      && this.embed.quoteDepth === other.embed.quoteDepth
      && this.embed.listDepth === other.embed.listDepth
      && this.embed.quoteInList === other.embed.quoteInList
  }

  override get estimatedHeight() { return CODE_CHROME_ESTIMATE_PX }

  toDOM(view: EditorView) {
    this.pickerDestroy?.()
    this.pickerDestroy = null
    const header = buildCodeChromeControls(view, {
      title: this.title,
      lang: this.lang,
      onCommitInfo: (title, lang, header) => commitChromeInfo(view, header, title, lang, this.lang),
      onPickerDestroy: destroy => { this.pickerDestroy = destroy },
    })
    applyBlockEmbed(header, this.embed)
    this.currentDom = header
    return header
  }

  override ignoreEvent(event: Event) {
    if (event.type === "mousedown" || event.type === "dblclick") return true
    if (event.target instanceof Element && event.target.closest(".omd-code-lang-picker")) return true
    return false
  }

  override destroy(dom?: HTMLElement) {
    if (!dom || dom === this.currentDom) {
      this.pickerDestroy?.()
      this.pickerDestroy = null
      this.currentDom = null
    }
  }
}

/** Resolves the live `FencedCode` range from `header` and dispatches `replaceFenceInfo`. */
function commitChromeInfo(view: EditorView, header: HTMLElement, title: string, lang: string | null, currentLang: string) {
  if (view.state.readOnly) return
  let pos: number
  try { pos = view.posAtDOM(header) } catch { return }
  let node = syntaxTree(view.state).resolveInner(pos, 1)
  while (node && node.name !== "FencedCode") node = node.parent!
  if (!node) return
  const label = title.trim() === DEFAULT_TITLE_PLACEHOLDER ? "" : title.trim()
  const spec = replaceFenceInfo(view.state, node.from, lang ?? currentLang, label)
  if (spec) view.dispatch(spec)
}

export interface CodeWidgetOptions {
  src: string
  pos: number
  lang: string
  title: string
  embed?: BlockEmbed
}

// Shiki line spans (`pre>code>span.line*`) map 1:1 onto source content lines.
function clickedLineElement(target: EventTarget | null): Element | null {
  return target instanceof Element ? target.closest("span.line") : null
}

function clickedLineIndex(target: EventTarget | null): number {
  const line = clickedLineElement(target)
  if (!line?.parentElement) return 0
  let index = 0
  for (let sibling = line.previousElementSibling; sibling; sibling = sibling.previousElementSibling) index++
  return index
}

export class CodeWidget extends BlockWidget {
  private view: EditorView | undefined
  private wrap: HTMLDivElement | undefined
  private codePending: PendingRender | null = null
  private renderAbort: AbortController | null = null
  private untrackVisibility: (() => void) | null = null
  private langPickerDestroy: (() => void) | null = null
  private copyReset: ReturnType<typeof setTimeout> | null = null

  private readonly srcLines: number

  constructor(private readonly opts: CodeWidgetOptions) {
    super(opts.src, opts.pos, opts.embed ?? EMPTY_EMBED)
    this.srcLines = countSourceLines(opts.src)
  }

  get lang() { return this.opts.lang }
  get title() { return this.opts.title }

  // Precomputed line count keeps O(1) height estimation aligned with `widgetHeights.ts`.
  override get estimatedHeight() { return estimateCodeBlockHeightPx(this.srcLines) }

  eq(other: BlockWidget) {
    if (!(other instanceof CodeWidget)) return false
    return super.eq(other) && this.lang === other.lang && this.title === other.title
  }

  protected get cssClass() { return "omd-code" }
  protected enterSourceOnClick(): boolean { return false }

  override toDOM(view: EditorView) {
    this.cancelActiveRender()
    this.clearCopyReset()
    this.releaseVisibilityObserver()
    this.langPickerDestroy?.()
    this.langPickerDestroy = null
    this.view = view
    const wrap = document.createElement("div")
    this.wrap = wrap
    wrap.className = `omd-block ${this.cssClass}`
    applyBlockEmbed(wrap, this.embed)
    wrap.appendChild(this.buildHeader(view))
    const body = document.createElement("div")
    body.className = "omd-block-body omd-code-body omd-code-lines"
    wrap.appendChild(body)
    this.bindPointerHandlers(view, wrap, body)
    this.activateDom(wrap)
    if (this.codePending) {
      dropPendingBlockRender(this.codePending)
      this.codePending = null
    }
    if (this.renderPlaceholder(body) === true) {
      registerBlockWidget(this, wrap, view)
      return wrap
    }
    if (resolveCodeLanguage(this.lang)) {
      this.untrackVisibility = trackScrollerVisibility(view.scrollDOM, wrap)
    }
    const start = () => Promise.resolve()
      .then(() => {
        if (!this.isActive(body)) return false
        return this.renderInto(body)
      })
      .then(rendered => {
        if (rendered !== false && this.isActive(body)) view.requestMeasure?.()
      })
      .catch(err => {
        if (!this.isActive(body)) return
        body.classList.add("omd-block-error")
        body.replaceChildren(
          icon("triangle-alert"),
          document.createTextNode(` ${err instanceof Error ? err.message : err}\n\n${this.src}`),
        )
        view.requestMeasure?.()
      })

    if (withinRenderBudget(view, this.pos)) void start()
    else {
      this.codePending = { widget: this, view, pos: this.pos, start }
      deferBlockRender(this.codePending)
    }
    registerBlockWidget(this, wrap, view)
    return wrap
  }

  private bindPointerHandlers(view: EditorView, wrap: HTMLElement, body: HTMLElement): void {
    // Clicking the code body enters source editing (Typora model): the caret lands on
    // the clicked content line and the block unmounts into styled native source lines.
    // A drag instead owns a source-backed selection (codeSelection.ts).
    let down: { x: number; y: number } | null = null
    wrap.addEventListener("mousedown", e => {
      const chrome = e.target instanceof Element
        && e.target.closest(".omd-code-header, .omd-block-edit")
      down = e.button === 0 && !chrome ? { x: e.clientX, y: e.clientY } : null
      if (!down) return
      const range = blockWidgetRange(this, view, wrap)
      if (range) {
        const drag = startCodeSelectionDrag({
          view, body, src: this.opts.src, range, event: e, hostWrap: wrap,
        })
        if (drag) wrapDragHandles.set(wrap, drag)
        else wrapDragHandles.delete(wrap)
      }
    }, true)
    wrap.addEventListener("click", e => {
      const start = down
      down = null
      if (!start) return
      if (wrapDragHandles.get(wrap)?.dragging) return
      if (Math.abs(e.clientX - start.x) + Math.abs(e.clientY - start.y) > CODE_POINTER_DRIFT_PX) return
      if (e.target instanceof Element && e.target.closest(".omd-code-header")) return
      if (view.state.readOnly) return
      e.preventDefault()
      e.stopPropagation()
      const range = blockWidgetRange(this, view, wrap)
      if (!range) return
      const clickedTop = clickedLineElement(e.target)?.getBoundingClientRect().top
      const fenceLine = view.state.doc.lineAt(range.from)
      const target = Math.min(fenceLine.number + 1 + clickedLineIndex(e.target), view.state.doc.lines)
      const targetLine = view.state.doc.line(target)
      // Quoted code lines start with `> `: land at content start so QuoteMark stays folded.
      const prefix = blockPrefixOf(view.state, targetLine)
      const anchor = prefix ? targetLine.from + prefix.text.length : targetLine.from
      view.dispatch({ selection: { anchor } })
      view.focus()
      if (clickedTop !== undefined) {
        view.requestMeasure({
          read: currentView => {
            const node = currentView.domAtPos(anchor).node
            const element = node instanceof Element ? node : node.parentElement
            return element?.closest(".cm-line")?.getBoundingClientRect().top ?? null
          },
          write: top => {
            if (top !== null) view.scrollDOM.scrollTop += top - clickedTop
          },
        })
      }
    })
  }

  private buildHeader(view: EditorView): HTMLElement {
    const header = buildCodeChromeControls(view, {
      title: this.title,
      lang: this.lang,
      onCommitInfo: (title, lang) => this.commitInfo(title, lang),
      onPickerDestroy: destroy => { this.langPickerDestroy = destroy },
    })
    applyBlockEmbed(header, this.embed)

    const copyBtn = document.createElement("button")
    copyBtn.type = "button"
    copyBtn.className = "omd-code-copy"
    copyBtn.title = "Copy"
    copyBtn.setAttribute("aria-label", "Copy")
    copyBtn.appendChild(icon("copy"))
    copyBtn.addEventListener("click", e => {
      e.preventDefault()
      e.stopPropagation()
      this.copy(copyBtn)
    })
    header.querySelector(".omd-code-tools")?.appendChild(copyBtn)
    return header
  }

  override sourceOffsetAtPoint(
    view: EditorView, dom: HTMLElement, blockRange: BlockSourceRange, clientX: number, clientY: number,
  ): number | null {
    const body = dom.querySelector<HTMLElement>(".omd-code-body")
    return body ? renderedCodeOffsetAtPoint(view, body, this.opts.src, blockRange, clientX, clientY) : null
  }

  override selectionRects(
    view: EditorView, dom: HTMLElement, blockRange: BlockSourceRange, selRange: BlockSourceRange,
  ): DOMRect[] {
    return renderedCodeSelectionRects(view.state, this.opts.src, dom, blockRange, selRange)
  }

  override ignoreEvent(event: Event) {
    if (event.type === "mousedown" || event.type === "dblclick") return true
    return event.target instanceof Element && Boolean(event.target.closest(".omd-code-lang-picker"))
  }

  override destroy(dom?: HTMLElement) {
    // A gesture that already committed a selection legitimately outlives the widget (the
    // unmount is the reveal) and maps against its captured frame; only a press that never
    // moved would otherwise keep window listeners bound to this destroyed widget.
    const targetDom = dom ?? this.currentDom
    const drag = targetDom ? wrapDragHandles.get(targetDom) : undefined
    if (drag && !drag.dragging) drag.cancel()
    if (targetDom) wrapDragHandles.delete(targetDom)
    super.destroy(dom)
    // Tile-scoped cleanup: never abort active work or tear down observers while a
    // recycled tile keeps this instance active.
    if (!this.isActive()) {
      this.cancelActiveRender()
      this.releaseVisibilityObserver()
      this.clearCopyReset()
      this.langPickerDestroy?.()
      this.langPickerDestroy = null
      if (this.codePending) {
        dropPendingBlockRender(this.codePending)
        this.codePending = null
      }
      this.view = undefined
      this.wrap = undefined
    }
  }

  protected override renderPlaceholder(el: HTMLElement): boolean {
    const cachedHtml = peekCodeHtml(this.lang, this.src)
    if (cachedHtml !== undefined) {
      el.innerHTML = cachedHtml
      el.dataset.omdHighlight = "shiki"
      return true
    }
    if (!el.firstElementChild) {
      const pre = document.createElement("pre")
      pre.textContent = this.src
      el.appendChild(pre)
    }
    // Observable degradation marker so placeholder stalls never fail silently.
    el.dataset.omdHighlight = "placeholder"
    return false
  }

  protected async renderInto(el: HTMLElement): Promise<boolean> {
    const lang = resolveCodeLanguage(this.lang)
    if (!lang) {
      el.dataset.omdHighlight = "unknown-lang"
      if (this.isActive(el)) this.releaseVisibilityObserver()
      return false
    }
    const cached = peekCodeHtml(lang, this.src)
    if (cached !== undefined) {
      if (!this.isActive(el)) return false
      el.innerHTML = cached
      el.dataset.omdHighlight = "shiki"
      this.releaseVisibilityObserver()
      return true
    }
    const signal = this.nextRenderSignal()
    try {
      const html = await renderCodeHtml(lang, this.src, {
        signal,
        getPriority: () => resolveCodePriority(this, this.view, this.wrap),
      })
      if (!this.isActive(el) || signal.aborted) return false
      el.innerHTML = html
      el.dataset.omdHighlight = "shiki"
      this.releaseVisibilityObserver()
      return true
    } catch (err) {
      if (!this.isActive(el) || signal.aborted || isAbortError(err)) return false
      // Preserve the plain-text <pre> fallback while keeping failure observable.
      el.dataset.omdHighlight = "error"
      this.releaseVisibilityObserver()
      console.debug(`[omd] code highlight failed: ${err instanceof Error ? err.message : err}`)
      return false
    }
  }

  private releaseVisibilityObserver(): void {
    this.untrackVisibility?.()
    this.untrackVisibility = null
  }

  private clearCopyReset(): void {
    if (this.copyReset !== null) {
      clearTimeout(this.copyReset)
      this.copyReset = null
    }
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

  private commitInfo(title: string, lang: string | null) {
    const view = this.view
    const wrap = this.wrap
    if (!view || !wrap || view.state.readOnly) return
    const range = blockWidgetRange(this, view, wrap)
    if (!range) return
    const nextLang = lang ?? this.lang
    const label = title.trim() === DEFAULT_TITLE_PLACEHOLDER ? "" : title.trim()
    const spec = replaceFenceInfo(view.state, range.from, nextLang, label)
    if (spec) view.dispatch(spec)
  }

  private copy(btn: HTMLButtonElement) {
    const apply = (ok: boolean) => {
      btn.classList.toggle("omd-code-copied", ok)
      btn.title = ok ? "Copied" : "Copy"
      btn.setAttribute("aria-label", ok ? "Copied" : "Copy")
      btn.replaceChildren(icon(ok ? "check" : "copy"))
    }
    const mark = (ok: boolean) => {
      if (!this.isActive(btn) || !btn.isConnected) return
      apply(ok)
      this.clearCopyReset()
      this.copyReset = setTimeout(() => {
        this.copyReset = null
        if (!this.isActive(btn) || !btn.isConnected) return
        apply(false)
      }, COPY_RESET_MS)
    }
    const write = navigator.clipboard?.writeText(this.src)
    if (!write) {
      mark(false)
      return
    }
    void write.then(() => mark(true), () => mark(false))
  }
}
