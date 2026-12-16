import type { Compartment, Extension } from "@codemirror/state"
import { EditorView, keymap } from "@codemirror/view"
import { Prec } from "@codemirror/state"
import { HighlightStyle, syntaxHighlighting } from "@codemirror/language"
import { tags } from "@lezer/highlight"
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands"
import { BoundedLru } from "../cache/boundedLru"
import { createMathHtmlCache } from "../export/mathHtmlCache"

type KatexModule = typeof import("katex")["default"]

export const MATH_BLOCK_ESTIMATE_PX = 58
export const MATH_BLOCK_ROW_PX = 28
export const MATH_HEIGHT_CACHE_MAX_ENTRIES = 512

const POPUP_TAB_SPACES = "  "
const TRAILING_LATEX_BREAK_RE = /(?:\\\\(?:\s*\[[^\]]*\])?)\s*$/
const INLINE_LATEX_BREAK_RE = /\\\\(?:\s*\[[^\]]*\])?/g

const LATEX_HIGHLIGHT = HighlightStyle.define([
  { tag: [tags.tagName, tags.keyword], color: "var(--omd-syn-keyword)" },
  { tag: tags.comment, color: "var(--omd-syn-comment)", fontStyle: "italic" },
  { tag: tags.bracket, color: "var(--omd-syn-punctuation)" },
  { tag: tags.string, color: "var(--omd-syn-string)" },
  { tag: tags.atom, color: "var(--omd-syn-number)" },
])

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

const mathHtmlCache = createMathHtmlCache()
const mathHeightCache = new BoundedLru<string, number>({
  maxEntries: MATH_HEIGHT_CACHE_MAX_ENTRIES,
  maxSize: MATH_HEIGHT_CACHE_MAX_ENTRIES,
  sizeOf: () => 1,
})

let katexInstance: KatexModule | null = null
let katexLoadPromise: Promise<KatexModule> | null = null
let katexCssLoaded = false
let katexCssPromise: Promise<void> | null = null
let stexExtension: Extension | null = null
let stexLoadPromise: Promise<Extension> | null = null

interface PendingInlineMath {
  readonly view: EditorView | null | undefined
  readonly onReady: (katex: KatexModule | null) => boolean
}

let pendingInlineQueue: PendingInlineMath[] = []
let inlineFlushScheduled = false

function mathCacheKey(tex: string, displayMode: boolean): string {
  return `${displayMode ? "B" : "I"}:${tex}`
}

function countVisualMathRows(tex: string): number {
  const lines = tex.split("\n")
  let rows = 0
  for (const line of lines) {
    rows += 1
    const body = line.replace(TRAILING_LATEX_BREAK_RE, "")
    const breaks = body.match(INLINE_LATEX_BREAK_RE)
    if (breaks) rows += breaks.length
  }
  return Math.max(1, rows)
}

/** Records a measured rendered block height keyed by trimmed TeX source. */
export function recordMathBlockHeight(tex: string, heightPx: number): void {
  if (!Number.isFinite(heightPx) || heightPx <= 0) return
  mathHeightCache.set(tex, heightPx)
}

/** Captures an already-laid-out block wrap's height into the height cache. */
export function recordMathWrapHeight(wrap: HTMLElement | undefined, tex: string): number {
  if (!wrap?.isConnected) return 0
  const height = wrap.getBoundingClientRect().height || wrap.offsetHeight
  if (height > 0) recordMathBlockHeight(tex, height)
  return height
}

/** Captures block height immediately or on the host EditorView's next layout read phase. */
export function scheduleMathHeightCapture(
  wrap: HTMLElement | undefined,
  tex: string,
  view: EditorView | undefined,
): void {
  if (recordMathWrapHeight(wrap, tex) > 0) return
  if (!wrap || !(view instanceof EditorView) || mathHeightCache.peek(tex) !== undefined) return
  view.requestMeasure({
    read: () => {
      recordMathWrapHeight(wrap, tex)
      return undefined
    },
  })
}

/**
 * Estimates display-math block height in pixels.
 * Reads cached measured heights via `.peek()` so offscreen queries never perturb LRU order,
 * and falls back to visual row count (`\\` / `\n`) scaled from `MATH_BLOCK_ESTIMATE_PX`.
 */
export function estimateMathBlockHeightPx(tex: string): number {
  const cached = mathHeightCache.peek(tex)
  if (cached !== undefined) return cached
  const rows = countVisualMathRows(tex)
  return MATH_BLOCK_ESTIMATE_PX + (rows - 1) * MATH_BLOCK_ROW_PX
}

function loadKatexModule(): Promise<KatexModule> {
  if (katexInstance) return Promise.resolve(katexInstance)
  katexLoadPromise ??= import("katex").then(
    mod => {
      katexInstance = mod.default
      return mod.default
    },
    err => {
      katexLoadPromise = null
      throw err
    },
  )
  return katexLoadPromise
}

/** Single-flight lazy loader for KaTeX's stylesheet; resets on failure for retry. */
export function ensureKatexCss(): Promise<void> {
  if (typeof document === "undefined" || katexCssLoaded) return Promise.resolve()
  katexCssPromise ??= import("katex/dist/katex.min.css").then(
    () => {
      katexCssLoaded = true
    },
    err => {
      katexCssPromise = null
      throw err
    },
  )
  return katexCssPromise
}

/** Loads both KaTeX and its stylesheet before any DOM widget writes `.katex` markup. */
export async function loadKatexForDom(): Promise<KatexModule> {
  const [mod] = await Promise.all([loadKatexModule(), ensureKatexCss()])
  return mod
}

export function isKatexDomReady(): boolean {
  return katexInstance !== null && (typeof document === "undefined" || katexCssLoaded)
}

/** Returns cached HTML for DOM mounting only once KaTeX CSS is ready (prevents FOUC). */
export function getCachedMathHtmlForDom(tex: string, displayMode: boolean): string | null {
  if (!isKatexDomReady()) return null
  return mathHtmlCache.get(mathCacheKey(tex, displayMode)) ?? null
}

/**
 * Renders valid TeX with `throwOnError: true`, reading and populating the canonical cache key.
 * Throws on invalid TeX so callers decide whether to show an error card or uncached fallback.
 */
export function renderCachedMathWithKatex(
  katex: KatexModule,
  tex: string,
  displayMode: boolean,
): string {
  const key = mathCacheKey(tex, displayMode)
  const cached = mathHtmlCache.get(key)
  if (cached !== undefined) return cached
  const html = katex.renderToString(tex, { displayMode, throwOnError: true })
  mathHtmlCache.set(key, html)
  return html
}

/** Synchronous DOM projection when both KaTeX and its CSS are warm; `null` while cold. */
export function renderMathForDomSync(tex: string, displayMode: boolean): string | null {
  if (!isKatexDomReady() || !katexInstance) return null
  return renderCachedMathWithKatex(katexInstance, tex, displayMode)
}

/**
 * Async DOM math renderer waiting for both KaTeX and KaTeX CSS before mutating `el`.
 * When `allowErrorFallback` is true (popup live preview), tries `throwOnError: true` first to
 * warm the canonical cache key and falls back to uncached `throwOnError: false` on syntax error.
 * Returns `true` for a valid render and `false` for an uncached error fallback.
 */
export async function renderMathForDom(
  el: HTMLElement,
  tex: string,
  displayMode: boolean,
  isActive: () => boolean,
  options?: { readonly allowErrorFallback?: boolean },
): Promise<boolean> {
  const katex = await loadKatexForDom()
  let html: string
  let valid = true
  try {
    html = renderCachedMathWithKatex(katex, tex, displayMode)
  } catch (err) {
    if (!options?.allowErrorFallback) throw err
    html = katex.renderToString(tex, { displayMode, throwOnError: false })
    valid = false
  }
  if (!isActive()) return valid
  el.innerHTML = html
  return valid
}

/** Shared cached KaTeX renderer for rich HTML/PDF export (uses embedded export stylesheet). */
export async function renderMathExportHtml(tex: string, displayMode: boolean): Promise<string> {
  const key = mathCacheKey(tex, displayMode)
  const cached = mathHtmlCache.get(key)
  if (cached !== undefined) return cached
  const katex = await loadKatexModule()
  const html = katex.renderToString(tex, { displayMode, throwOnError: true })
  mathHtmlCache.set(key, html)
  return html
}

function flushColdInlineMath(katex: KatexModule | null): void {
  inlineFlushScheduled = false
  const batch = pendingInlineQueue
  pendingInlineQueue = []
  const viewsToMeasure = new Set<EditorView>()
  for (const entry of batch) {
    const needsMeasure = entry.onReady(katex)
    if (needsMeasure && entry.view && typeof entry.view.requestMeasure === "function") {
      viewsToMeasure.add(entry.view)
    }
  }
  for (const view of viewsToMeasure) {
    view.requestMeasure()
  }
}

/**
 * Queues a cold inline math widget update until `loadKatexForDom()` settles,
 * coalescing `view.requestMeasure()` to once per view per flush.
 */
export function enqueueColdInlineMath(
  view: EditorView | null | undefined,
  onReady: (katex: KatexModule | null) => boolean,
): void {
  pendingInlineQueue.push({ view, onReady })
  if (inlineFlushScheduled) return
  inlineFlushScheduled = true
  loadKatexForDom().then(
    katex => { flushColdInlineMath(katex) },
    () => { flushColdInlineMath(null) },
  )
}

/** Single-flight lazy loader for the popup LaTeX StreamLanguage extension. */
export function loadStexLanguage(): Promise<Extension> {
  if (stexExtension) return Promise.resolve(stexExtension)
  stexLoadPromise ??= Promise.all([
    import("@codemirror/language"),
    import("@codemirror/legacy-modes/mode/stex"),
  ]).then(
    ([{ StreamLanguage }, { stex }]) => {
      stexExtension = StreamLanguage.define(stex)
      return stexExtension
    },
    err => {
      stexLoadPromise = null
      throw err
    },
  )
  return stexLoadPromise
}

/**
 * Loads `stex` lazily and reconfigures `compartment` on `inner` once resolved,
 * skipping if closed and deferring across active IME composition so dispatching
 * never aborts in-flight composition.
 */
export function attachStexWhenReady(
  inner: EditorView,
  compartment: Compartment,
  popup: HTMLElement,
  isClosed: () => boolean,
  isComposing: () => boolean,
): void {
  loadStexLanguage()
    .then(ext => {
      if (isClosed()) return
      if (isComposing() || inner.composing) {
        popup.addEventListener("compositionend", () => {
          queueMicrotask(() => {
            if (!isClosed() && !isComposing() && !inner.composing) {
              inner.dispatch({ effects: compartment.reconfigure(ext) })
            }
          })
        }, { once: true })
        return
      }
      inner.dispatch({ effects: compartment.reconfigure(ext) })
    })
    .catch(() => { /* Keep plain-text popup editing if language chunk fails */ })
}

/** Base extensions mounted synchronously in the math popup before `stex` resolves. */
export function createLatexPopupExtensions(close: () => void, refocusOuter: () => void): Extension[] {
  return [
    syntaxHighlighting(LATEX_HIGHLIGHT, { fallback: true }),
    EditorView.lineWrapping,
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

export function isolatePopupEvents(popup: HTMLElement): void {
  const stop = (e: Event) => { e.stopPropagation() }
  for (const type of POPUP_STOP_EVENTS) {
    popup.addEventListener(type, stop)
  }
}

/**
 * Maps a click coordinate inside the rendered math preview to a TeX offset.
 * Falls back to `tex.length` when layout geometry is unavailable (`rect.width <= 0`)
 * so users can immediately append or backspace.
 */
export function clickRatioOffset(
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

export function clearMathCachesForTest(): void {
  mathHtmlCache.clear()
  mathHeightCache.clear()
}
