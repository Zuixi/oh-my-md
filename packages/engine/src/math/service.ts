import { BoundedLru } from "../cache/boundedLru"
import { createMathHtmlCache } from "./htmlCache"

type KatexModule = typeof import("katex")["default"]

/** Minimal structural host for scheduling batched CodeMirror layout reads. */
export interface MathMeasureHost {
  requestMeasure(request?: { readonly read: () => void }): void
}

export const MATH_BLOCK_ESTIMATE_PX = 58
export const MATH_BLOCK_ROW_PX = 28
export const MATH_HEIGHT_CACHE_MAX_ENTRIES = 512

const TRAILING_LATEX_BREAK_RE = /(?:\\\\(?:\s*\[[^\]]*\])?)\s*$/
const INLINE_LATEX_BREAK_RE = /\\\\(?:\s*\[[^\]]*\])?/g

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

interface PendingInlineMath {
  readonly view: MathMeasureHost | null | undefined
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

/**
 * Schedules block height capture inside the host view's batched layout read phase
 * (never forcing a synchronous reflow right after a DOM write). Skips work when the
 * height is already cached or when no measure host is available.
 */
export function scheduleMathHeightCapture(
  wrap: HTMLElement | undefined,
  tex: string,
  view: MathMeasureHost | undefined,
  isActive?: () => boolean,
): void {
  if (!wrap || mathHeightCache.peek(tex) !== undefined) return
  if (!view || typeof view.requestMeasure !== "function") return
  view.requestMeasure({
    read: () => {
      if (isActive && !isActive()) return
      if (mathHeightCache.peek(tex) !== undefined) return
      recordMathWrapHeight(wrap, tex)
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
 * Checks `isActive()` before rendering and before writing `innerHTML` so stale tiles
 * never trigger wasted KaTeX work or mutate recycled DOM.
 * Returns `true` when valid markup was committed to active DOM, and `false` when skipped
 * because inactive or when an uncached error fallback was written (`allowErrorFallback`).
 */
export async function renderMathForDom(
  el: HTMLElement,
  tex: string,
  displayMode: boolean,
  isActive: () => boolean,
  options?: { readonly allowErrorFallback?: boolean },
): Promise<boolean> {
  if (!isActive()) return false
  const katex = await loadKatexForDom()
  if (!isActive()) return false
  let html: string
  let valid = true
  try {
    html = renderCachedMathWithKatex(katex, tex, displayMode)
  } catch (err) {
    if (!options?.allowErrorFallback) throw err
    html = katex.renderToString(tex, { displayMode, throwOnError: false })
    valid = false
  }
  if (!isActive()) return false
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
  const viewsToMeasure = new Set<MathMeasureHost>()
  for (const entry of batch) {
    let needsMeasure = false
    try {
      needsMeasure = entry.onReady(katex)
    } catch (err) {
      console.debug(
        `[omd] inline math flush failed: ${err instanceof Error ? err.message : err}`,
      )
    }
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
  view: MathMeasureHost | null | undefined,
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

export function clearMathCachesForTest(): void {
  mathHtmlCache.clear()
  mathHeightCache.clear()
}
