import {
  MERMAID_CACHE_SCHEMA_VERSION,
  MERMAID_DIMENSION_CACHE_MAX_ENTRIES,
  MERMAID_MAX_CACHED_SVG_BYTES,
  MERMAID_MAX_DIMENSION_PX,
  MERMAID_MAX_ID_BYTES,
  MERMAID_RUNTIME_VERSION,
  computeMermaidDiskKey,
  createCachedMermaidEntry,
  createMermaidDimensionCache,
  createMermaidSvgCache,
  instantiateCachedMermaidSvg,
  isSafeCachedMermaidSvg,
  isValidMermaidDiskKey,
  isValidMermaidEntryId,
  isValidSvgDimensions,
  utf8ByteLength,
  type CachedMermaidSvg,
  type MermaidPersistentCache,
  type MermaidPersistentEntry,
} from "./cache"
import {
  MERMAID_PALETTE_VERSION,
  buildMermaidThemeCss,
  buildMermaidThemeVariables,
} from "./palette"
import {
  awaitWithAbort,
  createAbortError,
  createMermaidScheduler,
  isMermaidAbortError,
  type JobExecutionMetrics,
  type MermaidRenderPriority,
  type ScheduledRenderJob,
} from "./scheduler"
import { renderMermaidWithCompat } from "./keywordCompat"
import { normalizeMermaidSvg, type SvgDimensions } from "./svgSize"
import {
  resolveDocumentMermaidTheme,
  subscribeDocumentMermaidTheme,
  type MermaidTheme,
} from "./theme"

export {
  MERMAID_DIMENSION_CACHE_MAX_ENTRIES,
  MERMAID_MAX_CACHED_SVG_BYTES,
  MERMAID_MAX_DIMENSION_PX,
  MERMAID_MAX_ID_BYTES,
  MERMAID_RUNTIME_VERSION,
  isMermaidAbortError,
  isValidMermaidDiskKey,
  resolveDocumentMermaidTheme,
  subscribeDocumentMermaidTheme,
  utf8ByteLength,
  type MermaidPersistentCache,
  type MermaidPersistentEntry,
  type MermaidRenderPriority,
  type MermaidTheme,
}

export interface RenderMermaidOptions {
  /** Explicit root SVG id. When omitted, a monotonic unique id is generated from `idPrefix`. */
  readonly id?: string
  /** Prefix used when generating a monotonic unique root SVG id (default `"omd-mmd"`). */
  readonly idPrefix?: string
  /** Color theme for Mermaid's palette. Defaults to the document's `data-theme`. */
  readonly theme?: MermaidTheme
  /** Whether to read/write the shared normalized SVG cache (default `true`). */
  readonly useCache?: boolean
  /** Static queue priority when waiting behind other uncached renders (default `"visible"`). */
  readonly priority?: MermaidRenderPriority
  /** Dynamic queue priority evaluated at dequeue time (overrides `priority` when provided). */
  readonly getPriority?: () => MermaidRenderPriority
  /** Cancellation signal; queued jobs whose waiters all abort are skipped before Mermaid runs. */
  readonly signal?: AbortSignal
}

export interface RenderedMermaid {
  readonly id: string
  /** Intrinsic-dimension normalized SVG markup with root `id` matching `id`. */
  readonly svg: string
  /** Intrinsic dimensions extracted from `viewBox` or numeric root `<svg>` attributes. */
  readonly dimensions: SvgDimensions | null
  /**
   * Optional Mermaid post-mount hook. Under `securityLevel: "strict"` Mermaid
   * disables interactive click handlers; cached and coalesced results omit
   * `bindFunctions` intentionally.
   */
  readonly bindFunctions?: (element: Element) => void
}

export interface WarmupMermaidOptions {
  /** Start loading immediately rather than waiting for browser idle time. */
  readonly immediate?: boolean
}

interface IdleGlobal {
  requestIdleCallback?: (callback: () => void, options: { timeout: number }) => number
  cancelIdleCallback?: (handle: number) => void
}

interface MermaidJobPayload {
  readonly src: string
  readonly theme: MermaidTheme
  readonly useCache: boolean
  readonly diskKey: string | null
}

const WARMUP_IDLE_TIMEOUT_MS = 300
const SCRATCH_HOST_ATTR = "data-omd-mermaid-scratch"
// Off-screen contained host so Mermaid's temporary DOM mutations and `getBBox()`
// layout measurements never invalidate layout on `document.body` or flash on screen.
// Applies editor font CSS variables so `getBBox()` measures with the exact editor
// typography, and keeps `visibility: hidden` (never `display: none`).
const SCRATCH_HOST_STYLE =
  "position:fixed;left:-100000px;top:0;width:100vw;visibility:hidden;pointer-events:none;contain:layout style;overflow:hidden;font-family:var(--omd-font-family,inherit);font-size:var(--omd-font-size,inherit);line-height:var(--omd-line-height,inherit);"

const svgCache = createMermaidSvgCache()
const dimensionCache = createMermaidDimensionCache()
const persistentLookups = new Map<string, Promise<CachedMermaidSvg | null>>()
const fontKeyListeners = new Set<(fontKey: string) => void>()

let persistentCache: MermaidPersistentCache | null = null
let activeFontKey = ""
let mermaidModulePromise: Promise<typeof import("mermaid").default> | null = null
let cancelWarmupIdle: (() => void) | null = null
let lastConfiguredTheme: MermaidTheme | null = null
let scratchHost: HTMLDivElement | null = null
let cacheEpoch = 0
let idCounter = 0

function nowMs(): number {
  return typeof performance !== "undefined" && typeof performance.now === "function"
    ? performance.now()
    : Date.now()
}

function loadMermaid(): Promise<typeof import("mermaid").default> {
  if (cancelWarmupIdle) {
    cancelWarmupIdle()
    cancelWarmupIdle = null
  }
  if (!mermaidModulePromise) {
    mermaidModulePromise = import("mermaid")
      .then(m => m.default)
      .catch(error => {
        mermaidModulePromise = null
        throw error
      })
  }
  return mermaidModulePromise
}

export function isMermaidWarm(): boolean {
  return mermaidModulePromise !== null
}

export function hasMermaidPersistentCache(): boolean {
  return persistentCache !== null
}

export function setMermaidPersistentCache(adapter: MermaidPersistentCache | null): void {
  persistentCache = adapter
}

/**
 * Update the typography fingerprint included in Mermaid cache keys and notify
 * mounted Mermaid widgets so live diagrams re-measure with the new font metrics.
 */
export function setMermaidFontKey(fontKey: string): void {
  if (fontKey === activeFontKey) return
  activeFontKey = fontKey
  for (const listener of [...fontKeyListeners]) {
    listener(fontKey)
  }
}

export function subscribeMermaidFontKey(listener: (fontKey: string) => void): () => void {
  fontKeyListeners.add(listener)
  return () => { fontKeyListeners.delete(listener) }
}

export async function hydrateMermaidDimensions(): Promise<number> {
  const adapter = persistentCache
  if (!adapter?.loadDimensions) return 0
  const epoch = cacheEpoch
  try {
    const raw = await adapter.loadDimensions()
    if (epoch !== cacheEpoch || !raw || typeof raw !== "object") return 0
    let loaded = 0
    for (const [key, dim] of Object.entries(raw)) {
      if (!isValidMermaidDiskKey(key) || !isValidSvgDimensions(dim)) continue
      dimensionCache.set(key, { width: dim.width, height: dim.height })
      loaded += 1
    }
    return loaded
  } catch {
    return 0
  }
}

export function warmupMermaid(options: WarmupMermaidOptions = {}): void {
  if (mermaidModulePromise) return
  if (options.immediate) {
    void loadMermaid().catch(() => {})
    return
  }
  if (cancelWarmupIdle) return
  const start = () => {
    cancelWarmupIdle = null
    void loadMermaid().catch(() => {})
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

export function nextMermaidId(prefix = "omd-mmd"): string {
  return `${prefix}-${++idCounter}`
}

function keyMaterialOf(src: string, theme: MermaidTheme): string {
  return `${MERMAID_CACHE_SCHEMA_VERSION}\0${MERMAID_RUNTIME_VERSION}\0${MERMAID_PALETTE_VERSION}\0${theme}\0${activeFontKey}\0${src}`
}

export function mermaidDiskKeyFor(
  src: string,
  theme: MermaidTheme = resolveDocumentMermaidTheme(),
): string {
  return computeMermaidDiskKey(keyMaterialOf(src, theme))
}

function instantiateFromCache(cached: CachedMermaidSvg, targetId: string): RenderedMermaid {
  return {
    id: targetId,
    svg: instantiateCachedMermaidSvg(cached, targetId),
    dimensions: cached.dimensions ?? null,
  }
}

export function peekMermaidSvg(
  src: string,
  options: Pick<RenderMermaidOptions, "id" | "idPrefix" | "theme"> = {},
): RenderedMermaid | null {
  const theme = options.theme ?? resolveDocumentMermaidTheme()
  const cached = svgCache.get(keyMaterialOf(src, theme))
  if (!cached) return null
  const targetId = options.id ?? nextMermaidId(options.idPrefix)
  return instantiateFromCache(cached, targetId)
}

export function peekMermaidDimensions(
  src: string,
  theme: MermaidTheme = resolveDocumentMermaidTheme(),
): SvgDimensions | null {
  const material = keyMaterialOf(src, theme)
  const fromMemory = svgCache.peek(material)?.dimensions
  if (fromMemory) return fromMemory
  // Avoid synchronous SHA-256 on the height-estimation hot path when no
  // hydrated or evicted dimension metadata exists.
  if (dimensionCache.entryCount === 0) return null
  return dimensionCache.peek(computeMermaidDiskKey(material)) ?? null
}

export function clearMermaidSvgCache(): void {
  cacheEpoch += 1
  svgCache.clear()
  dimensionCache.clear()
  persistentLookups.clear()
  lastConfiguredTheme = null
}

export function normalizeMermaidError(error: unknown): Error {
  if (error instanceof Error) return error
  if (error && typeof error === "object") {
    const candidate = error as { message?: unknown; str?: unknown }
    if (typeof candidate.message === "string" && candidate.message) {
      return new Error(candidate.message)
    }
    if (typeof candidate.str === "string" && candidate.str) {
      return new Error(candidate.str)
    }
  }
  return new Error(String(error))
}

function acquireScratchHost(): HTMLDivElement | undefined {
  if (typeof document === "undefined" || !document.body) return undefined
  if (!scratchHost || !scratchHost.isConnected) {
    scratchHost = document.createElement("div")
    scratchHost.setAttribute(SCRATCH_HOST_ATTR, "true")
    scratchHost.setAttribute("aria-hidden", "true")
    scratchHost.style.cssText = SCRATCH_HOST_STYLE
    document.body.appendChild(scratchHost)
  }
  scratchHost.replaceChildren()
  return scratchHost
}

function cleanupMermaidScratchContainer(id: string): void {
  if (scratchHost) scratchHost.replaceChildren()
  if (typeof document === "undefined") return
  const stray = document.getElementById(`d${id}`)
  if (stray && stray.parentElement === document.body) {
    stray.remove()
  }
}

function lookupPersistentCache(
  material: string,
  diskKey: string,
  adapter: MermaidPersistentCache,
): Promise<CachedMermaidSvg | null> {
  const existing = persistentLookups.get(material)
  if (existing) return existing
  const epoch = cacheEpoch
  const lookup = adapter.get(diskKey)
    .then(raw => {
      if (epoch !== cacheEpoch) return null
      if (!raw || !isValidMermaidEntryId(raw.id) || !isSafeCachedMermaidSvg(raw.svg)) {
        return null
      }
      const normalized = normalizeMermaidSvg(raw.svg)
      const rootId = normalized.rootId && isValidMermaidEntryId(normalized.rootId)
        ? normalized.rootId
        : raw.id
      // Always prefer dimensions derived from the validated SVG markup over
      // untrusted persisted metadata so tampered dimensions cannot break layout.
      const dimensions = normalized.dimensions
        ?? (isValidSvgDimensions(raw.dimensions)
          ? { width: raw.dimensions.width, height: raw.dimensions.height }
          : null)
      const entry = createCachedMermaidEntry(rootId, normalized.svg, dimensions)
      svgCache.set(material, entry)
      if (dimensions) dimensionCache.set(diskKey, dimensions)
      return entry
    })
    .catch(() => null)
    .finally(() => {
      if (persistentLookups.get(material) === lookup) {
        persistentLookups.delete(material)
      }
    })
  persistentLookups.set(material, lookup)
  return lookup
}

function rejectJobWaiters(
  job: ScheduledRenderJob<MermaidJobPayload, RenderedMermaid>,
  error: unknown,
): void {
  const normalizedError = normalizeMermaidError(error)
  for (const waiter of scheduler.takeWaiters(job)) {
    waiter.reject(normalizedError)
  }
}

async function executeMermaidJob(
  job: ScheduledRenderJob<MermaidJobPayload, RenderedMermaid>,
): Promise<JobExecutionMetrics> {
  job.running = true
  const { src, theme, useCache, diskKey } = job.payload

  if (useCache) {
    const cached = svgCache.get(job.key)
    if (cached) {
      for (const waiter of scheduler.takeWaiters(job)) {
        waiter.resolve(instantiateFromCache(cached, waiter.targetId))
      }
      return { didRender: false, renderMs: 0 }
    }
  }

  let mermaid: typeof import("mermaid").default
  try {
    mermaid = await loadMermaid()
  } catch (error) {
    rejectJobWaiters(job, error)
    return { didRender: false, renderMs: 0 }
  }

  if (job.waiters.size === 0) {
    scheduler.takeWaiters(job)
    return { didRender: false, renderMs: 0 }
  }

  const epoch = cacheEpoch
  const renderStarted = nowMs()
  const firstWaiter = job.waiters.values().next().value
  const renderId = firstWaiter?.targetId ?? nextMermaidId()

  try {
    if (lastConfiguredTheme !== theme) {
      mermaid.initialize({
        startOnLoad: false,
        securityLevel: "strict",
        suppressErrorRendering: true,
        theme: "base",
        themeVariables: buildMermaidThemeVariables(theme),
        themeCSS: buildMermaidThemeCss(theme),
      })
      lastConfiguredTheme = theme
    }

    const render = (id: string, text: string, host?: Element) => mermaid.render(id, text, host)
    const rendered = await renderMermaidWithCompat(render, renderId, src, acquireScratchHost, cleanupMermaidScratchContainer)
    const normalized = normalizeMermaidSvg(rendered.svg)
    const entry = createCachedMermaidEntry(
      normalized.rootId ?? renderId,
      normalized.svg,
      normalized.dimensions,
    )
    if (useCache && epoch === cacheEpoch) {
      svgCache.set(job.key, entry)
      const resolvedKey = diskKey ?? (normalized.dimensions || persistentCache ? computeMermaidDiskKey(job.key) : null)
      if (resolvedKey && normalized.dimensions) {
        dimensionCache.set(resolvedKey, normalized.dimensions)
      }
      if (
        resolvedKey
        && persistentCache
        && isValidMermaidEntryId(entry.id)
        && isSafeCachedMermaidSvg(entry.svg)
      ) {
        void persistentCache.set(resolvedKey, {
          id: entry.id,
          svg: entry.svg,
          dimensions: entry.dimensions ?? null,
        }).catch(() => {})
      }
    }
    for (const waiter of scheduler.takeWaiters(job)) {
      waiter.resolve({
        id: waiter.targetId,
        svg: instantiateCachedMermaidSvg(entry, waiter.targetId),
        dimensions: entry.dimensions ?? null,
        bindFunctions: waiter.targetId === renderId ? rendered.bindFunctions : undefined,
      })
    }
    return { didRender: true, renderMs: Math.max(0, nowMs() - renderStarted) }
  } catch (error) {
    rejectJobWaiters(job, error)
    return { didRender: true, renderMs: Math.max(0, nowMs() - renderStarted) }
  } finally {
    cleanupMermaidScratchContainer(renderId)
  }
}

const scheduler = createMermaidScheduler<MermaidJobPayload, RenderedMermaid>(executeMermaidJob)

export async function renderMermaidSvg(
  src: string,
  options: RenderMermaidOptions = {},
): Promise<RenderedMermaid> {
  if (options.signal?.aborted) {
    throw createAbortError()
  }

  const theme = options.theme ?? resolveDocumentMermaidTheme()
  const useCache = options.useCache !== false
  const targetId = options.id ?? nextMermaidId(options.idPrefix)
  const material = keyMaterialOf(src, theme)

  if (useCache) {
    const cached = svgCache.get(material)
    if (cached) return instantiateFromCache(cached, targetId)
  }

  let diskKey: string | null = null
  if (useCache && persistentCache) {
    diskKey = computeMermaidDiskKey(material)
    const persisted = await awaitWithAbort(
      lookupPersistentCache(material, diskKey, persistentCache),
      options.signal,
    )
    if (options.signal?.aborted) {
      throw createAbortError()
    }
    if (persisted) {
      return instantiateFromCache(persisted, targetId)
    }
    warmupMermaid({ immediate: true })
  }

  return scheduler.schedule({
    key: material,
    coalesce: useCache,
    payload: { src, theme, useCache, diskKey },
    targetId,
    priority: options.priority ?? "visible",
    getPriority: options.getPriority,
    signal: options.signal,
  })
}
