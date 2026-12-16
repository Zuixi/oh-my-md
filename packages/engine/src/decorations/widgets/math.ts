import { EditorView, WidgetType } from "@codemirror/view"
import { Annotation, type EditorSelection, type Text } from "@codemirror/state"
import { syntaxTree } from "@codemirror/language"
import { historyField, isolateHistory, undo } from "@codemirror/commands"
import type { SyntaxNode } from "@lezer/common"
import { BlockWidget, applyBlockEmbed } from "../blockWidget"
import { blockWidgetRange, registerBlockWidget, unregisterBlockWidget } from "../blockSelectionOverlay"
import { withinRenderBudget } from "../renderBudget"
import { mathEditorTexOf, mathTexOf, rebuildMathSrc } from "../../semantic/math"
import { clickRatioOffset, createMathPopupEditor, isolatePopupEvents } from "../../math/popupEditor"
import {
  enqueueColdInlineMath,
  estimateMathBlockHeightPx,
  getCachedMathHtmlForDom,
  isKatexDomReady,
  renderCachedMathWithKatex,
  renderMathForDom,
  renderMathForDomSync,
  scheduleMathHeightCapture,
} from "../../math/service"

export { mathEditorTexOf, mathTexOf, rebuildMathSrc }

const mathPopupOuterSync = Annotation.define<boolean>()
const mathPopupExternalSync = Annotation.define<boolean>()

// Live owner lookup for reused wrap DOM across pass-1 `updateDOM` rotations so
// long-lived DOM listeners (wrap click, edit button, popup editor updates) always
// target the active `MathBlockWidget` instance rather than the initial instance.
const mathDomOwner = new WeakMap<HTMLElement, MathBlockWidget>()

interface MathPopupSession {
  baselineSrc: string
  sessionEntryOnTop: boolean
  lastSyncedOuterDoc: Text
  lastSyncedOuterSelection: EditorSelection
  syncingFromInner: boolean
  close: () => void
}

// Widget instances rotate while CodeMirror reuses the DOM: the popup DOM, not widget fields,
// anchors what outlives an instance (the inner editor, session state, and its ResizeObserver).
type MathPopupHost = HTMLElement & {
  __omdMathPopupView?: EditorView
  __omdMathResizeObs?: ResizeObserver
  __omdMathSession?: MathPopupSession
}

const popupHostOf = (root: Element | null): MathPopupHost | null => (
  root?.classList.contains("omd-math-popup")
    ? (root as MathPopupHost)
    : root?.querySelector<MathPopupHost>(".omd-math-popup") ?? null
)
const popupEditorOf = (root: Element | null) => popupHostOf(root)?.__omdMathPopupView

// Never hold the observer on a widget field: it would keep the retired EditorView alive.
function disconnectPopupResizeObserver(root: Element | null) {
  const popup = popupHostOf(root)
  popup?.__omdMathResizeObs?.disconnect()
  if (popup) popup.__omdMathResizeObs = undefined
}

export class MathBlockWidget extends BlockWidget {
  private currentView: EditorView | undefined

  protected get cssClass() { return "omd-math" }

  override get estimatedHeight() {
    return estimateMathBlockHeightPx(mathTexOf(this.src))
  }

  eq(other: MathBlockWidget) {
    // CM reuse contract: pass-0 uses eq and reuses DOM WITHOUT calling updateDOM.
    // updateDOM only runs when eq FAILS. So eq must compare src — returning true
    // for changed content would reuse the stale DOM and skip the preview refresh.
    return other instanceof MathBlockWidget
      && this.src === other.src
      && this.embed.quoteDepth === other.embed.quoteDepth
      && this.embed.listDepth === other.embed.listDepth
      && this.embed.quoteInList === other.embed.quoteInList
  }

  override toDOM(view: EditorView) {
    this.currentView = view
    const wrap = super.toDOM(view)
    mathDomOwner.set(wrap, this)
    return wrap
  }

  updateDOM(dom: HTMLElement, view: EditorView, from: MathBlockWidget): boolean {
    const body = dom.querySelector<HTMLElement>(".omd-block-body")
    if (!body) return false
    this.activateDom(dom)
    this.currentView = view
    mathDomOwner.set(dom, this)
    if (from && from !== this) unregisterBlockWidget(from)
    registerBlockWidget(this, dom, view)
    // Sync embed classes/depth onto the reused DOM before updating source content.
    applyBlockEmbed(dom, this.embed)
    const range = this.liveRange(view, dom) ?? blockWidgetRange(this, view, dom)
    const tex = range
      ? mathEditorTexOf(view.state.sliceDoc(range.from, range.to))
      : mathEditorTexOf(this.src)
    const popup = popupHostOf(dom)
    const inner = popup?.__omdMathPopupView
    const session = popup?.__omdMathSession
    // Skip inner sync when this update originated from `applyDraft` (prevents
    // clobbering inner selection/history) or while an IME composition is active.
    const syncable = range !== null || (view as { state?: unknown }).state === undefined
    if (inner && syncable && !session?.syncingFromInner && !inner.composing && inner.state.doc.toString() !== tex) {
      const anchor = Math.min(inner.state.selection.main.anchor, tex.length)
      inner.dispatch({
        changes: { from: 0, to: inner.state.doc.length, insert: tex },
        selection: { anchor },
        annotations: mathPopupExternalSync.of(true),
      })
      if (session && range) {
        session.baselineSrc = view.state.sliceDoc(range.from, range.to)
        session.sessionEntryOnTop = false
        session.lastSyncedOuterDoc = view.state.doc
        session.lastSyncedOuterSelection = view.state.selection
      }
    }
    this.schedulePreview(dom, body, view, tex)
    return true
  }

  override destroy(dom?: HTMLElement) {
    // A discarded wrap (e.g. the caret entering the block) never runs close(), so the
    // popup's listeners, observer, inner editor, and queued preview frame must be released here.
    const host = (dom ?? this.currentDom) as (HTMLElement & { __omdMathRaf?: number }) | undefined
    if (host && mathDomOwner.get(host) === this) {
      mathDomOwner.delete(host)
    }
    if (host?.__omdMathRaf) {
      cancelAnimationFrame(host.__omdMathRaf)
      host.__omdMathRaf = 0
    }
    const target = host ?? null
    const popup = popupHostOf(target)
    if (popup?.__omdMathSession) {
      popup.__omdMathSession.close()
    } else {
      disconnectPopupResizeObserver(target)
      popupEditorOf(target)?.destroy()
    }
    super.destroy(dom)
    if (!this.isActive()) this.currentView = undefined
  }

  private schedulePreview(dom: HTMLElement, body: HTMLElement, view: EditorView, tex = mathTexOf(this.src)) {
    const host = dom as HTMLElement & { __omdMathRaf?: number }
    if (host.__omdMathRaf) cancelAnimationFrame(host.__omdMathRaf)
    host.__omdMathRaf = requestAnimationFrame(() => {
      host.__omdMathRaf = 0
      if (!this.isActive(body) || !body.isConnected) return
      const trimmed = tex.trim()
      renderMathForDom(body, trimmed, true, () => this.isActive(body) && body.isConnected, {
        allowErrorFallback: true,
      })
        .then(valid => {
          if (!this.isActive(body) || !body.isConnected) return
          if (valid) {
            scheduleMathHeightCapture(dom, trimmed, view, () => this.isActive(body))
          }
          view.requestMeasure()
        })
        .catch(() => { /* Keep previous preview while editing invalid TeX */ })
    })
  }

  protected enterSourceOnClick() { return false }

  protected override clickPos(view: EditorView, _event: MouseEvent, wrap: HTMLElement): number {
    const owner = mathDomOwner.get(wrap) ?? this
    const activeView = owner.currentView ?? view
    const range = owner.liveRange(activeView, wrap) ?? blockWidgetRange(owner, activeView, wrap)
    if (range) return range.from
    if (activeView && typeof activeView.posAtDOM === "function"
      && (!activeView.dom || activeView.dom.contains(wrap))) {
      try { return activeView.posAtDOM(wrap) } catch { /* detached */ }
    }
    return owner.pos
  }

  protected nativePointerInteraction(event: MouseEvent) {
    return event.target instanceof Element
      && event.target.closest(".omd-math-popup") !== null
  }

  override ignoreEvent(event: Event) {
    return super.ignoreEvent(event)
      || event.type === "keydown" || event.type === "keyup"
      || event.type === "keypress" || event.type === "input"
      || event.type === "click"
      || event.type === "focusin" || event.type === "focusout"
      || event.type === "focus" || event.type === "blur"
      // Inner editor is contenteditable: Chinese IME emits composition events
      // that would leak into the outer CodeMirror input state machine if not ignored.
      || event.type === "compositionstart" || event.type === "compositionupdate"
      || event.type === "compositionend"
  }

  protected onWrapClick(view: EditorView, wrap: HTMLElement, event?: MouseEvent) {
    const owner = mathDomOwner.get(wrap) ?? this
    owner.openPopup(owner.currentView ?? view, wrap, event)
  }

  private openPopup(view: EditorView, wrap: HTMLElement, event?: MouseEvent) {
    if (view.state.readOnly) { view.focus(); return }
    const body = wrap.querySelector<HTMLElement>(".omd-block-body")
    const existing = popupEditorOf(wrap)
    if (existing) {
      const tex = existing.state.doc.toString()
      const anchor = clickRatioOffset(tex, body, event)
      existing.dispatch({ selection: { anchor } })
      existing.focus()
      return
    }
    const resolveOwner = () => mathDomOwner.get(wrap) ?? this
    const resolveView = () => resolveOwner().currentView ?? view
    const range = this.liveRange(view, wrap) ?? blockWidgetRange(this, view, wrap)
    const baselineSrc = range ? view.state.sliceDoc(range.from, range.to) : this.src
    const initialTex = mathEditorTexOf(baselineSrc)
    const initialAnchor = clickRatioOffset(initialTex, body, event)
    const popup: MathPopupHost = document.createElement("div")
    popup.className = "omd-math-popup"
    isolatePopupEvents(popup)
    const host = document.createElement("div")
    host.className = "omd-math-editor"
    popup.appendChild(host)
    wrap.appendChild(popup)
    let inner: EditorView
    let closed = false
    let pointerInPopup = false
    let popupComposing = false
    const win = popup.ownerDocument.defaultView ?? window
    const clearPointerInPopup = () => { pointerInPopup = false }
    const session: MathPopupSession = {
      baselineSrc,
      sessionEntryOnTop: false,
      lastSyncedOuterDoc: view.state.doc,
      lastSyncedOuterSelection: view.state.selection,
      syncingFromInner: false,
      close: () => close(false),
    }
    // Guard with `closed` instead of `isConnected`: `inner.destroy()` fires
    // `focusout` synchronously before `popup.remove()`, which would re-enter.
    const close = (isolateOuter = true) => {
      if (closed) return
      closed = true
      win.removeEventListener("pointerup", clearPointerInPopup, true)
      win.removeEventListener("pointercancel", clearPointerInPopup, true)
      disconnectPopupResizeObserver(popup)
      inner.destroy()
      popup.remove()
      const activeView = resolveView()
      if (
        isolateOuter
        && session.sessionEntryOnTop
        && activeView.dom?.isConnected
        && activeView.state.field(historyField, false) !== undefined
      ) {
        activeView.dispatch({ annotations: [isolateHistory.of("before"), mathPopupOuterSync.of(true)] })
      }
    }
    inner = createMathPopupEditor({
      parent: host,
      popup,
      initialTex,
      onClose: () => close(true),
      onRefocusOuter: () => resolveView().focus(),
      onUpdate: u => {
        if (!u.docChanged || u.transactions.every(tr => tr.annotation(mathPopupExternalSync))) return
        const activeOwner = resolveOwner()
        activeOwner.applyDraft(activeOwner.currentView ?? view, wrap, u.state.doc.toString(), session)
      },
      isClosed: () => closed,
      isComposing: () => popupComposing,
    })
    popup.__omdMathPopupView = inner
    popup.__omdMathSession = session
    popup.addEventListener("pointerdown", () => { pointerInPopup = true }, true)
    popup.addEventListener("compositionstart", () => { popupComposing = true }, true)
    popup.addEventListener("compositionend", () => { popupComposing = false }, true)
    win.addEventListener("pointerup", clearPointerInPopup, true)
    win.addEventListener("pointercancel", clearPointerInPopup, true)
    popup.addEventListener("focusout", e => {
      if (e.relatedTarget instanceof Node && popup.contains(e.relatedTarget)) return
      if (pointerInPopup) {
        queueMicrotask(() => {
          if (!closed) inner.focus()
        })
        return
      }
      close(true)
    })
    // Guarded: minimal DOM hosts (headless tests) may not implement ResizeObserver.
    if (typeof ResizeObserver !== "undefined") {
      const obs = new ResizeObserver(() => resolveView().requestMeasure())
      popup.__omdMathResizeObs = obs
      obs.observe(popup)
    }
    inner.focus()
    if (initialAnchor > 0) {
      inner.dispatch({ selection: { anchor: initialAnchor } })
    }
    view.requestMeasure()
  }

  private applyDraft(view: EditorView, wrap: HTMLElement, tex: string, session: MathPopupSession) {
    if (!view?.state || view.state.readOnly) return
    const range = this.liveRange(view, wrap) ?? blockWidgetRange(this, view, wrap)
    if (!range) return
    const src = view.state.sliceDoc(range.from, range.to)
    const next = rebuildMathSrc(src, tex)
    if (next === src) return

    const hasHistory = view.state.field(historyField, false) !== undefined
    const canReuseSessionEntry = hasHistory
      && session.sessionEntryOnTop
      && view.state.doc === session.lastSyncedOuterDoc
      && view.state.selection.eq(session.lastSyncedOuterSelection)

    session.syncingFromInner = true
    try {
      if (canReuseSessionEntry && next === session.baselineSrc && undo(view)) {
        // Inner undo returned to the popup-open baseline: pop our temporary
        // session entry instead of pushing an inverse edit onto outer history.
        session.sessionEntryOnTop = false
        session.lastSyncedOuterDoc = view.state.doc
        session.lastSyncedOuterSelection = view.state.selection
        return
      }
      const annotations = canReuseSessionEntry
        ? [mathPopupOuterSync.of(true)]
        : [isolateHistory.of("before"), mathPopupOuterSync.of(true)]
      view.dispatch({
        changes: { from: range.from, to: range.to, insert: next },
        // First edit of a session uses `input.type` + `isolateHistory("before")` so
        // it starts its own outer history entry (never merging with prior outer prose);
        // subsequent edits in the same session use `input.type.compose` to coalesce
        // into that single session entry regardless of pause duration.
        userEvent: canReuseSessionEntry ? "input.type.compose" : "input.type",
        annotations,
      })
      session.sessionEntryOnTop = hasHistory
      session.lastSyncedOuterDoc = view.state.doc
      session.lastSyncedOuterSelection = view.state.selection
    } finally {
      session.syncingFromInner = false
    }
  }

  private liveRange(view: EditorView, wrap: HTMLElement): { from: number; to: number } | null {
    if (!view?.state || typeof view.posAtDOM !== "function") return null
    if (view.dom && !view.dom.contains(wrap)) return null
    let pos: number
    try { pos = view.posAtDOM(wrap) } catch { return null }
    let node: SyntaxNode | null = syntaxTree(view.state).resolve(pos, 1)
    while (node && node.name !== "MathBlock") node = node.parent
    if (!node) return null
    // The syntax tree can lag behind the doc during popup write-back; fail closed on shape mismatch.
    const src = view.state.sliceDoc(node.from, node.to)
    if (!src.startsWith("$$") || !src.endsWith("$$")) return null
    return { from: node.from, to: node.to }
  }

  protected override renderPlaceholder(el: HTMLElement, view: EditorView, wrap?: HTMLElement): boolean {
    const tex = mathTexOf(this.src)
    // True LRU cache hits complete synchronously even outside the render budget.
    const cached = getCachedMathHtmlForDom(tex, true)
    if (cached !== null) {
      el.innerHTML = cached
      el.dataset.omdRender = "katex"
      scheduleMathHeightCapture(wrap, tex, view, () => this.isActive(el))
      return true
    }
    // Uncached KaTeX renders must respect the block render budget so offscreen
    // blocks in safe mode stay deferred instead of running renderToString eagerly.
    if (isKatexDomReady() && withinRenderBudget(view, this.pos)) {
      try {
        const html = renderMathForDomSync(tex, true)
        if (html !== null) {
          el.innerHTML = html
          el.dataset.omdRender = "katex"
          scheduleMathHeightCapture(wrap, tex, view, () => this.isActive(el))
          return true
        }
      } catch { /* invalid TeX: renderInto reports it through the error fallback */ }
    }
    const pre = document.createElement("pre")
    pre.className = "omd-block-placeholder"
    pre.textContent = this.src
    el.appendChild(pre)
    el.dataset.omdRender = "placeholder"
    return false
  }

  protected renderInto(el: HTMLElement) {
    // renderPlaceholder may already have committed KaTeX HTML synchronously.
    if (el.dataset.omdRender === "katex") return undefined
    const tex = mathTexOf(this.src)
    return renderMathForDom(el, tex, true, () => this.isActive(el))
      .then(rendered => {
        if (!rendered || !this.isActive(el)) return false
        el.dataset.omdRender = "katex"
        scheduleMathHeightCapture(this.currentDom, tex, this.currentView, () => this.isActive(el))
        return true
      })
      .catch(err => {
        if (!this.isActive(el)) return false
        el.dataset.omdRender = "error"
        console.debug(`[omd] math render failed: ${err instanceof Error ? err.message : err}`)
        throw err
      })
  }
}

export class InlineMathWidget extends WidgetType {
  private currentDom: HTMLElement | null = null
  private view: EditorView | null = null

  constructor(readonly tex: string) { super() }
  eq(other: InlineMathWidget) { return this.tex === other.tex }
  toDOM(view: EditorView) {
    const el = document.createElement("span")
    el.className = "omd-inline-math"
    this.currentDom = el
    this.view = view
    el.addEventListener("mousedown", e => {
      if (e.button !== 0 || e.shiftKey || e.metaKey || e.ctrlKey || e.altKey) return
      if (!view?.state || view.state.readOnly) return
      let pos: number
      try { pos = view.posAtDOM(el) } catch { return }
      let node: SyntaxNode | null = syntaxTree(view.state).resolveInner(pos, 1)
      while (node && node.name !== "InlineMath") node = node.parent
      if (!node || node.to - node.from < 2) return
      e.preventDefault()
      e.stopPropagation()
      const innerTex = view.state.sliceDoc(node.from + 1, node.to - 1)
      const offset = clickRatioOffset(innerTex, el, e)
      const anchor = Math.min(node.to - 1, Math.max(node.from + 1, node.from + 1 + offset))
      view.dispatch({ selection: { anchor }, scrollIntoView: true })
      view.focus()
    })
    try {
      const html = renderMathForDomSync(this.tex, false)
      if (html !== null) {
        el.innerHTML = html
        el.dataset.omdMathState = "rendered"
        return el
      }
    } catch {
      el.textContent = `$${this.tex}$`   // warm KaTeX + invalid TeX: degrade in-frame
      el.dataset.omdMathState = "error"
      return el
    }
    el.textContent = `$${this.tex}$`
    el.dataset.omdMathState = "pending"
    enqueueColdInlineMath(view, katex => {
      if (this.currentDom !== el) return false
      if (!katex) {
        el.textContent = `$${this.tex}$`
        el.dataset.omdMathState = "error"
        return el.isConnected
      }
      try {
        el.innerHTML = renderCachedMathWithKatex(katex, this.tex, false)
        el.dataset.omdMathState = "rendered"
      } catch {
        el.textContent = `$${this.tex}$`
        el.dataset.omdMathState = "error"
      }
      return el.isConnected
    })
    return el
  }

  override ignoreEvent(event: Event) {
    if (event.type !== "mousedown") return false
    const mouse = event as MouseEvent
    if (mouse.button !== 0 || mouse.shiftKey || mouse.metaKey || mouse.ctrlKey || mouse.altKey) {
      return false
    }
    if (this.view?.state?.readOnly) return false
    return true
  }

  destroy(dom?: HTMLElement) {
    if (!dom || dom === this.currentDom) {
      this.currentDom = null
      this.view = null
    }
  }
}
