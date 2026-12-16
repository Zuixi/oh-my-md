import type { HighlighterCore } from "shiki/core"
import { createCodeHtmlCache } from "../decorations/widgets/codeHtmlCache"
import {
  createAbortError,
  createRenderScheduler,
  type JobExecutionMetrics,
  type RenderPriority,
  type ScheduledRenderJob,
} from "../shared/renderScheduler"
import { getLanguageLoader, resolveCodeLanguage } from "./languages"

export interface RenderCodeOptions {
  readonly priority?: RenderPriority
  readonly getPriority?: () => RenderPriority
  readonly signal?: AbortSignal
}

interface CodeJobPayload {
  readonly lang: string
  readonly src: string
}

interface IdleGlobal {
  requestIdleCallback?: (callback: () => void, options: { timeout: number }) => number
  cancelIdleCallback?: (handle: number) => void
}

const SHIKI_LIGHT_THEME = "github-light"
const SHIKI_DARK_THEME = "github-dark"
const CODE_ABORT_MESSAGE = "Code render aborted"
const WARMUP_IDLE_TIMEOUT_MS = 300

const codeHtmlCache = createCodeHtmlCache()
const languageLoads = new Map<string, Promise<void>>()

let highlighterPromise: Promise<HighlighterCore> | null = null
let cancelWarmupIdle: (() => void) | null = null
let cacheEpoch = 0
let targetCounter = 0

function nowMs(): number {
  return typeof performance !== "undefined" && typeof performance.now === "function"
    ? performance.now()
    : Date.now()
}

function codeCacheKey(canonicalLang: string, src: string): string {
  return `${canonicalLang}\0${src}`
}

async function createCodeHighlighter(): Promise<HighlighterCore> {
  const [core, engine, light, dark] = await Promise.all([
    import("shiki/core"),
    import("shiki/engine/javascript"),
    import("shiki/themes/github-light.mjs"),
    import("shiki/themes/github-dark.mjs"),
  ])

  return core.createHighlighterCore({
    themes: [light.default, dark.default],
    langs: [],
    engine: engine.createJavaScriptRegexEngine(),
  })
}

/**
 * Return the shared lazy Shiki highlighter singleton (`github-light` + `github-dark`,
 * JS regex engine). Resets the cached promise on rejection so transient load
 * failures never poison the session.
 */
export function getCodeHighlighter(): Promise<HighlighterCore> {
  if (cancelWarmupIdle) {
    cancelWarmupIdle()
    cancelWarmupIdle = null
  }
  if (!highlighterPromise) {
    highlighterPromise = createCodeHighlighter().catch(error => {
      highlighterPromise = null
      throw error
    })
  }
  return highlighterPromise
}

export function isShikiWarm(): boolean {
  return highlighterPromise !== null
}

/**
 * Idle-warm the shared `HighlighterCore` without blocking the current turn.
 */
export function warmupShiki(): void {
  if (highlighterPromise || cancelWarmupIdle) return
  const start = () => {
    cancelWarmupIdle = null
    void getCodeHighlighter().catch(() => {})
  }
  const idle = globalThis as IdleGlobal
  if (typeof idle.requestIdleCallback === "function" && typeof idle.cancelIdleCallback === "function") {
    const handle = idle.requestIdleCallback(start, { timeout: WARMUP_IDLE_TIMEOUT_MS })
    cancelWarmupIdle = () => idle.cancelIdleCallback?.(handle)
    return
  }
  const handle = setTimeout(start, 0)
  cancelWarmupIdle = () => clearTimeout(handle)
}

function ensureLanguageLoaded(hl: HighlighterCore, lang: string): Promise<void> {
  const canonicalLang = resolveCodeLanguage(lang)
  if (!canonicalLang) {
    return Promise.reject(new Error(`Unsupported code language: ${lang}`))
  }
  if (hl.getLoadedLanguages().includes(canonicalLang)) {
    return Promise.resolve()
  }
  const existing = languageLoads.get(canonicalLang)
  if (existing) return existing

  const loader = getLanguageLoader(canonicalLang)
  if (!loader) {
    return Promise.reject(new Error(`Unsupported code language: ${canonicalLang}`))
  }

  const loadPromise = (async () => {
    const grammar = await loader()
    if (!hl.getLoadedLanguages().includes(canonicalLang)) {
      await hl.loadLanguage(grammar.default as never)
    }
  })().finally(() => {
    if (languageLoads.get(canonicalLang) === loadPromise) {
      languageLoads.delete(canonicalLang)
    }
  })

  languageLoads.set(canonicalLang, loadPromise)
  return loadPromise
}

/**
 * Acquire the shared `HighlighterCore` with `lang` loaded via the single-flight
 * grammar loader. Unknown or prototype-property names are ignored safely.
 */
export async function getHighlighterForLanguage(lang: string): Promise<HighlighterCore> {
  const hl = await getCodeHighlighter()
  const canonical = resolveCodeLanguage(lang)
  if (canonical) {
    await ensureLanguageLoaded(hl, canonical)
  }
  return hl
}

async function executeCodeJob(
  job: ScheduledRenderJob<CodeJobPayload, string>,
): Promise<JobExecutionMetrics> {
  job.running = true
  const cached = codeHtmlCache.get(job.key)
  if (cached !== undefined) {
    for (const waiter of scheduler.takeWaiters(job)) {
      waiter.resolve(cached)
    }
    return { didRender: false, renderMs: 0 }
  }

  let hl: HighlighterCore
  try {
    hl = await getCodeHighlighter()
    await ensureLanguageLoaded(hl, job.payload.lang)
  } catch (error) {
    for (const waiter of scheduler.takeWaiters(job)) {
      waiter.reject(error)
    }
    return { didRender: false, renderMs: 0 }
  }

  if (job.waiters.size === 0) {
    scheduler.takeWaiters(job)
    return { didRender: false, renderMs: 0 }
  }

  const epoch = cacheEpoch
  const renderStarted = nowMs()
  try {
    const html = hl.codeToHtml(job.payload.src, {
      lang: job.payload.lang,
      themes: { light: SHIKI_LIGHT_THEME, dark: SHIKI_DARK_THEME },
      defaultColor: "light",
    })
    if (epoch === cacheEpoch) {
      codeHtmlCache.set(job.key, html)
    }
    for (const waiter of scheduler.takeWaiters(job)) {
      waiter.resolve(html)
    }
    return { didRender: true, renderMs: Math.max(0, nowMs() - renderStarted) }
  } catch (error) {
    for (const waiter of scheduler.takeWaiters(job)) {
      waiter.reject(error)
    }
    return { didRender: true, renderMs: Math.max(0, nowMs() - renderStarted) }
  }
}

const scheduler = createRenderScheduler<CodeJobPayload, string>(executeCodeJob, {
  abortMessage: CODE_ABORT_MESSAGE,
})

/**
 * Synchronous 0 ms cache lookup for a code block's highlighted HTML.
 */
export function peekCodeHtml(lang: string, src: string): string | undefined {
  const canonical = resolveCodeLanguage(lang)
  if (!canonical) return undefined
  return codeHtmlCache.get(codeCacheKey(canonical, src))
}

/**
 * Render Shiki HTML for `(lang, src)` through the shared priority scheduler with
 * single-flight grammar loading, in-flight coalescing, pre-execution abort, and
 * 16 ms frame-budget yielding.
 */
export async function renderCodeHtml(
  lang: string,
  src: string,
  opts: RenderCodeOptions = {},
): Promise<string> {
  if (opts.signal?.aborted) {
    throw createAbortError(CODE_ABORT_MESSAGE)
  }
  const canonical = resolveCodeLanguage(lang)
  if (!canonical) {
    throw new Error(`Unsupported code language: ${lang}`)
  }
  const key = codeCacheKey(canonical, src)
  const cached = codeHtmlCache.get(key)
  if (cached !== undefined) return cached

  return scheduler.schedule({
    key,
    coalesce: true,
    payload: { lang: canonical, src },
    targetId: `omd-code-${++targetCounter}`,
    priority: opts.priority ?? "visible",
    getPriority: opts.getPriority,
    signal: opts.signal,
  })
}

/**
 * Highlight code for export using the shared bounded HTML cache, single
 * `HighlighterCore`, and single-flight grammar loader at visible priority so
 * large rich exports yield cleanly between frames.
 */
export function highlightCodeForExport(src: string, canonicalLang: string): Promise<string> {
  return renderCodeHtml(canonicalLang, src, { priority: "visible" })
}

/**
 * Clear the shared bounded code HTML cache (intended for tests).
 */
export function clearCodeHtmlCache(): void {
  cacheEpoch += 1
  codeHtmlCache.clear()
}
