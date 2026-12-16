import type { HighlighterCore } from "shiki/core"
import { createCodeHtmlCache } from "../decorations/widgets/codeHtmlCache"
import {
  createAbortError,
  createRenderScheduler,
  type JobExecutionMetrics,
  type RenderPriority,
  type ScheduledRenderJob,
} from "../shared/renderScheduler"
import { resolveCodeLanguage } from "./languages"
import {
  createShikiWorkerClient,
  ShikiWorkerTransportError,
  type ShikiWorkerClient,
  type ShikiWorkerClientOptions,
} from "./workerClient"
import {
  createShikiRuntime,
  SHIKI_DARK_THEME,
  SHIKI_LIGHT_THEME,
} from "./workerCore"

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

const CODE_ABORT_MESSAGE = "Code render aborted"
const WARMUP_IDLE_TIMEOUT_MS = 300

const codeHtmlCache = createCodeHtmlCache()
const inProcessRuntime = createShikiRuntime()

let workerClient: ShikiWorkerClient = createShikiWorkerClient()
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

function clearWarmupTimer(): void {
  if (!cancelWarmupIdle) return
  cancelWarmupIdle()
  cancelWarmupIdle = null
}

/**
 * Return the shared lazy in-process Shiki highlighter singleton (`github-light`
 * + `github-dark`, JS regex engine). Resets the cached promise on rejection so
 * transient load failures never poison the session.
 */
export function getCodeHighlighter(): Promise<HighlighterCore> {
  clearWarmupTimer()
  return inProcessRuntime.getHighlighter()
}

export function isShikiWarm(): boolean {
  return workerClient.isAlive() || inProcessRuntime.isWarm()
}

/**
 * Idle-warm Shiki without blocking the current turn. Prefers warming the
 * dedicated off-main-thread Worker when available; falls back to in-process
 * warmup in environments without Web Workers.
 */
export function warmupShiki(): void {
  if (isShikiWarm() || cancelWarmupIdle) return
  const start = () => {
    cancelWarmupIdle = null
    if (workerClient.isAvailable() && workerClient.warmup()) return
    void inProcessRuntime.getHighlighter().catch(() => {})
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

/**
 * Acquire the shared in-process `HighlighterCore` with `lang` loaded via the
 * single-flight grammar loader. Unknown or prototype-property names are ignored.
 */
export async function getHighlighterForLanguage(lang: string): Promise<HighlighterCore> {
  const hl = await getCodeHighlighter()
  const canonical = resolveCodeLanguage(lang)
  if (canonical) {
    await inProcessRuntime.ensureLanguage(hl, canonical)
  }
  return hl
}

async function highlightInProcess(
  job: ScheduledRenderJob<CodeJobPayload, string>,
): Promise<JobExecutionMetrics> {
  let hl: HighlighterCore
  try {
    hl = await getCodeHighlighter()
    await inProcessRuntime.ensureLanguage(hl, job.payload.lang)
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

  if (job.waiters.size === 0) {
    scheduler.takeWaiters(job)
    return { didRender: false, renderMs: 0 }
  }

  if (workerClient.isAvailable()) {
    const epoch = cacheEpoch
    try {
      const html = await workerClient.highlight(job.payload.lang, job.payload.src)
      if (epoch === cacheEpoch) {
        codeHtmlCache.set(job.key, html)
      }
      for (const waiter of scheduler.takeWaiters(job)) {
        waiter.resolve(html)
      }
      // Worker execution incurs zero main-thread highlighting CPU time.
      return { didRender: false, renderMs: 0 }
    } catch (error) {
      if (!(error instanceof ShikiWorkerTransportError)) {
        for (const waiter of scheduler.takeWaiters(job)) {
          waiter.reject(error)
        }
        return { didRender: false, renderMs: 0 }
      }
      // Transport failure/timeout/crash: degrade seamlessly to in-process highlighting.
      if (job.waiters.size === 0) {
        scheduler.takeWaiters(job)
        return { didRender: false, renderMs: 0 }
      }
    }
  }

  return highlightInProcess(job)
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
 * Render Shiki HTML for `(lang, src)` through the shared priority scheduler
 * backed by an idle-reclaiming off-main-thread Web Worker (with automatic
 * in-process fallback), single-flight grammar loading, in-flight coalescing,
 * and pre-execution abort.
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
 * Highlight code for export using the shared bounded HTML cache and worker/
 * highlighter service at visible priority.
 */
export function highlightCodeForExport(src: string, canonicalLang: string): Promise<string> {
  return renderCodeHtml(canonicalLang, src, { priority: "visible" })
}

/**
 * Terminate any live Shiki worker and cancel pending idle warmup timers.
 */
export function disposeShikiWorker(): void {
  clearWarmupTimer()
  workerClient.dispose()
}

/**
 * Replace the Shiki worker client (intended for deterministic unit tests).
 */
export function configureShikiWorkerForTests(options?: ShikiWorkerClientOptions): void {
  clearWarmupTimer()
  workerClient.dispose()
  workerClient = createShikiWorkerClient(options)
}

/**
 * Clear the shared bounded code HTML cache (intended for tests).
 */
export function clearCodeHtmlCache(): void {
  cacheEpoch += 1
  codeHtmlCache.clear()
}
