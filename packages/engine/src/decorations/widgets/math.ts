import { EditorView, keymap, WidgetType } from "@codemirror/view"
import {
  Annotation,
  EditorState,
  Prec,
  type EditorSelection,
  type Extension,
  type Text,
} from "@codemirror/state"
import { HighlightStyle, StreamLanguage, syntaxHighlighting, syntaxTree } from "@codemirror/language"
import { tags } from "@lezer/highlight"
import { stex } from "@codemirror/legacy-modes/mode/stex"
import { defaultKeymap, history, historyField, historyKeymap, isolateHistory, undo } from "@codemirror/commands"
import type { SyntaxNode } from "@lezer/common"
import { BlockWidget, applyBlockEmbed } from "../blockWidget"
import { MATH_BLOCK_ESTIMATE_PX } from "../widgetHeights"
import { blockWidgetRange, registerBlockWidget, unregisterBlockWidget } from "../blockSelectionOverlay"
import { withinRenderBudget } from "../renderBudget"
import { mathEditorTexOf, mathTexOf, rebuildMathSrc } from "../../semantic/math"
import { createMathHtmlCache } from "../../export/mathHtmlCache"

export { mathEditorTexOf, mathTexOf, rebuildMathSrc }

// stex 流式语法把控制序列（\frac 等）标为 "tag"（StreamLanguage 映射成 tags.tagName），
// 注释/括号/字符串各有标准 tag。颜色复用桌面侧已有的 --omd-syn-* 双主题 token
// （与代码编辑态同一视觉语言，token 契约由 blockWidgetLayout.test.ts 守护）。
const LATEX_HIGHLIGHT = HighlightStyle.define([
  { tag: [tags.tagName, tags.keyword], color: "var(--omd-syn-keyword)" },
  { tag: tags.comment, color: "var(--omd-syn-comment)", fontStyle: "italic" },
  { tag: tags.bracket, color: "var(--omd-syn-punctuation)" },
  { tag: tags.string, color: "var(--omd-syn-string)" },
  { tag: tags.atom, color: "var(--omd-syn-number)" },
])

// LaTeX 源码几乎不需要制表符；不绑定 Tab 会走浏览器默认焦点导航，
// blur 导致弹窗被误关（textarea 时代就有这个坑）。
const POPUP_TAB_SPACES = "  "

function latexPopupExtensions(close: () => void, refocusOuter: () => void): Extension[] {
  return [
    StreamLanguage.define(stex),
    syntaxHighlighting(LATEX_HIGHLIGHT, { fallback: true }),
    EditorView.lineWrapping,
    // 弹窗内自带 defaultKeymap + undo/redo：事件被屏蔽后外层键映射收不到
    // 快捷键，内层独立承载光标移动、删除与 Cmd+Z。
    history(),
    keymap.of([...defaultKeymap, ...historyKeymap]),
    Prec.highest(keymap.of([
      {
        key: "Escape",
        run: () => { close(); refocusOuter(); return true },
      },
      {
        key: "Mod-Enter",
        run: () => { close(); refocusOuter(); return true },
      },
      {
        key: "Shift-Enter",
        run: () => { close(); refocusOuter(); return true },
      },
      {
        key: "Tab",
        run: v => { v.dispatch(v.state.replaceSelection(POPUP_TAB_SPACES)); return true },
      },
    ])),
  ]
}

/**
 * Maps a click coordinate inside the rendered math preview to a TeX offset.
 * Falls back to `tex.length` when layout geometry is unavailable (`rect.width <= 0`)
 * so users can immediately append or backspace.
 */
function clickRatioOffset(
  tex: string,
  container: Element | null,
  event?: MouseEvent,
): number {
  if (!event || !container) return tex.length
  const inner = container.querySelector(".katex-html, .katex")
  const innerRect = inner?.getBoundingClientRect()
  const rect = innerRect && innerRect.width > 0 ? innerRect : container.getBoundingClientRect()
  if (rect.width <= 0) return tex.length
  const rx = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width))
  const lines = tex.split("\n")
  if (lines.length <= 1 || rect.height <= 0) {
    return Math.round(rx * tex.length)
  }
  const ry = Math.min(0.999, Math.max(0, (event.clientY - rect.top) / rect.height))
  const lineIdx = Math.min(lines.length - 1, Math.floor(ry * lines.length))
  let offset = 0
  for (let i = 0; i < lineIdx; i++) offset += lines[i].length + 1
  return offset + Math.round(rx * lines[lineIdx].length)
}

const POPUP_STOP_EVENTS = [
  "mousedown",
  "mouseup",
  "click",
  "dblclick",
  "contextmenu",
  "keydown",
  "keyup",
  "keypress",
  "input",
  "beforeinput",
  "paste",
  "copy",
  "cut",
  "drop",
  "compositionstart",
  "compositionupdate",
  "compositionend",
] as const

function isolatePopupEvents(popup: HTMLElement): void {
  const stop = (e: Event) => { e.stopPropagation() }
  for (const type of POPUP_STOP_EVENTS) {
    popup.addEventListener(type, stop)
  }
}
const mathPopupOuterSync = Annotation.define<boolean>()
const mathPopupExternalSync = Annotation.define<boolean>()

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

// KaTeX stays a lazy chunk, but the resolved module and its HTML are session state: once
// either is warm, toDOM projects markup directly (no placeholder flash, no reflow).
const mathHtmlCache = createMathHtmlCache()
let katexInstance: typeof import("katex")["default"] | null = null
let katexLoadPromise: Promise<typeof import("katex")["default"]> | null = null

function loadKatex(): Promise<typeof import("katex")["default"]> {
  return katexInstance ? Promise.resolve(katexInstance) : katexLoadPromise ??= import("katex").then(
    m => { katexInstance = m.default; return m.default },
    err => { katexLoadPromise = null; throw err },   // transient chunk failure may retry
  )
}

function cachedMathHtml(tex: string, displayMode: boolean, throwOnError: boolean): string | null {
  const key = `${displayMode ? "B" : "I"}:${throwOnError ? "1" : "0"}:${tex}`
  return mathHtmlCache.get(key) ?? null
}

/** Synchronous projection when KaTeX is warm; null = cold, the caller keeps its placeholder. */
function renderMathHtmlSync(tex: string, displayMode: boolean, throwOnError: boolean): string | null {
  const key = `${displayMode ? "B" : "I"}:${throwOnError ? "1" : "0"}:${tex}`
  const cached = mathHtmlCache.get(key)
  if (cached !== undefined) return cached
  if (!katexInstance) return null
  // Only successful renders are cached; a throw degrades to source at the caller.
  const html = katexInstance.renderToString(tex, { displayMode, throwOnError })
  mathHtmlCache.set(key, html)
  return html
}

// Shared async path (cold start, live edits): writes through the same cache the sync path reads.
async function renderMath(el: HTMLElement, tex: string, displayMode: boolean, isActive: () => boolean, throwOnError = true) {
  await loadKatex()
  const html = renderMathHtmlSync(tex, displayMode, throwOnError)
  if (!isActive()) return
  if (html === null) throw new Error("katex module did not resolve")
  el.innerHTML = html
}

export class MathBlockWidget extends BlockWidget {
  protected get cssClass() { return "omd-math" }

  // 滚动性能：display 数学通常 ~2 行，缺省一行行高估算偏小（见 widgetHeights.ts）。
  override get estimatedHeight() { return MATH_BLOCK_ESTIMATE_PX }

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

  updateDOM(dom: HTMLElement, view: EditorView, from: MathBlockWidget): boolean {
    const body = dom.querySelector<HTMLElement>(".omd-block-body")
    if (!body) return false
    this.activateDom(dom)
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
  }

  private schedulePreview(dom: HTMLElement, body: HTMLElement, view: EditorView, tex = mathTexOf(this.src)) {
    const host = dom as HTMLElement & { __omdMathRaf?: number }
    if (host.__omdMathRaf) cancelAnimationFrame(host.__omdMathRaf)
    host.__omdMathRaf = requestAnimationFrame(() => {
      host.__omdMathRaf = 0
      if (!this.isActive(body) || !body.isConnected) return
      renderMath(body, tex, true, () => this.isActive(body) && body.isConnected, false)
        .then(() => { if (this.isActive(body) && body.isConnected) view.requestMeasure() })
        .catch(() => { /* Keep previous preview while editing invalid TeX */ })
    })
  }

  protected enterSourceOnClick() { return false }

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
      // 内层编辑器是 contenteditable，中文输入走 composition 事件族，
      // 不屏蔽会漏进外层 CM 的输入状态机
      || event.type === "compositionstart" || event.type === "compositionupdate"
      || event.type === "compositionend"
  }

  protected onWrapClick(view: EditorView, wrap: HTMLElement, event?: MouseEvent) {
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
      if (
        isolateOuter
        && session.sessionEntryOnTop
        && view.dom.isConnected
        && view.state.field(historyField, false) !== undefined
      ) {
        view.dispatch({ annotations: [isolateHistory.of("before"), mathPopupOuterSync.of(true)] })
      }
    }
    inner = new EditorView({
      parent: host,
      state: EditorState.create({
        doc: initialTex,
        extensions: [
          latexPopupExtensions(() => close(true), () => view.focus()),
          EditorView.updateListener.of(u => {
            if (!u.docChanged || u.transactions.every(tr => tr.annotation(mathPopupExternalSync))) return
            this.applyDraft(view, wrap, u.state.doc.toString(), session)
          }),
        ],
      }),
    })
    popup.__omdMathPopupView = inner
    popup.__omdMathSession = session
    popup.addEventListener("pointerdown", () => { pointerInPopup = true }, true)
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
      const obs = new ResizeObserver(() => view.requestMeasure())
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
    if (view.state.readOnly) return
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
    let pos: number
    try { pos = view.posAtDOM(wrap) } catch { return null }
    let node: SyntaxNode | null = syntaxTree(view.state).resolve(pos, 1)
    while (node && node.name !== "MathBlock") node = node.parent
    if (!node) return null
    // 语法树可能滞后于文档（弹窗 dispatch→回写→外层重入重建的时序）：旧节点范围
    // 切新文档会得到畸形片段（如 "$$\n  x+y"，strip+trim 后错成 "x+y" 回滚输入）。
    // 形状校验失败一律按“解析不到”处理，交给调用方的“不猜”护栏。
    const src = view.state.sliceDoc(node.from, node.to)
    if (!src.startsWith("$$") || !src.endsWith("$$")) return null
    return { from: node.from, to: node.to }
  }

  protected override renderPlaceholder(el: HTMLElement, view: EditorView): boolean {
    const tex = mathTexOf(this.src)
    // True LRU cache hits complete synchronously even outside the render budget.
    const cached = cachedMathHtml(tex, true, true)
    if (cached !== null) {
      el.innerHTML = cached
      el.dataset.omdRender = "katex"
      return true
    }
    // Uncached KaTeX renders must respect the block render budget so offscreen
    // blocks in safe mode stay deferred instead of running renderToString eagerly.
    if (katexInstance && withinRenderBudget(view, this.pos)) {
      try {
        const html = renderMathHtmlSync(tex, true, true)
        if (html !== null) {
          el.innerHTML = html
          el.dataset.omdRender = "katex"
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
    return renderMath(el, mathTexOf(this.src), true, () => this.isActive(el))
      .then(() => { el.dataset.omdRender = "katex" })
      .catch(err => {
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
      const html = renderMathHtmlSync(this.tex, false, true)
      if (html !== null) { el.innerHTML = html; return el }
    } catch {
      el.textContent = `$${this.tex}$`   // warm KaTeX + invalid TeX: degrade in-frame
      return el
    }
    renderMath(el, this.tex, false, () => this.currentDom === el)
      .then(() => {
        if (this.currentDom === el && el.isConnected && typeof view?.requestMeasure === "function") {
          view.requestMeasure()
        }
      })
      .catch(() => {
        if (this.currentDom !== el) return
        el.textContent = `$${this.tex}$`
        if (el.isConnected && typeof view?.requestMeasure === "function") view.requestMeasure()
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
