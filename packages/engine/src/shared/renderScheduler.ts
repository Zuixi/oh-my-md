export type RenderPriority = "interactive" | "visible" | "background"

export interface ScheduledWaiter<TResult> {
  readonly targetId: string
  readonly priority: RenderPriority
  readonly getPriority?: () => RenderPriority
  readonly resolve: (value: TResult) => void
  readonly reject: (reason: unknown) => void
  cleanupAbort: (() => void) | null
}

export interface ScheduledRenderJob<TKeyData, TResult> {
  readonly key: string
  readonly coalesce: boolean
  readonly payload: TKeyData
  readonly waiters: Set<ScheduledWaiter<TResult>>
  running: boolean
}

export interface JobExecutionMetrics {
  readonly didRender: boolean
  readonly renderMs: number
}

export interface RenderSchedulerOptions {
  readonly abortMessage?: string
}

interface YieldGlobal {
  scheduler?: { yield?: () => Promise<void> }
}

const FRAME_YIELD_BUDGET_MS = 16
const INTERACTIVE_YIELD_CEILING_MS = 50
const DEFAULT_ABORT_MESSAGE = "Render aborted"

export function createAbortError(message = DEFAULT_ABORT_MESSAGE): Error {
  if (typeof DOMException === "function") {
    return new DOMException(message, "AbortError")
  }
  const error = new Error(message)
  error.name = "AbortError"
  return error
}

export function isAbortError(error: unknown): boolean {
  return Boolean(
    error
    && typeof error === "object"
    && (error as { name?: unknown }).name === "AbortError",
  )
}

export function awaitWithAbort<T>(
  promise: Promise<T>,
  signal?: AbortSignal,
  abortMessage = DEFAULT_ABORT_MESSAGE,
): Promise<T> {
  if (!signal) return promise
  if (signal.aborted) return Promise.reject(createAbortError(abortMessage))
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(createAbortError(abortMessage))
    signal.addEventListener("abort", onAbort, { once: true })
    promise.then(
      value => {
        signal.removeEventListener("abort", onAbort)
        resolve(value)
      },
      error => {
        signal.removeEventListener("abort", onAbort)
        reject(error)
      },
    )
  })
}

function priorityRank(priority: RenderPriority): number {
  switch (priority) {
    case "interactive": return 0
    case "visible": return 1
    case "background": return 2
  }
}

function effectiveJobRank<TKeyData, TResult>(job: ScheduledRenderJob<TKeyData, TResult>): number {
  let best = 2
  for (const waiter of job.waiters) {
    const current = waiter.getPriority ? waiter.getPriority() : waiter.priority
    const rank = priorityRank(current)
    if (rank < best) {
      best = rank
      if (best === 0) break
    }
  }
  return best
}

function yieldToBrowser(): Promise<void> {
  const sched = (globalThis as YieldGlobal).scheduler
  if (typeof sched?.yield === "function") return sched.yield()
  if (typeof MessageChannel === "function") {
    return new Promise<void>(resolve => {
      const channel = new MessageChannel()
      channel.port1.onmessage = () => {
        channel.port1.onmessage = null
        channel.port1.close()
        channel.port2.close()
        resolve()
      }
      channel.port2.postMessage(null)
    })
  }
  return new Promise<void>(resolve => setTimeout(resolve, 0))
}

export interface RenderScheduler<TKeyData, TResult> {
  schedule(params: {
    readonly key: string
    readonly coalesce: boolean
    readonly payload: TKeyData
    readonly targetId: string
    readonly priority: RenderPriority
    readonly getPriority?: () => RenderPriority
    readonly signal?: AbortSignal
  }): Promise<TResult>
  takeWaiters(job: ScheduledRenderJob<TKeyData, TResult>): ScheduledWaiter<TResult>[]
}

/**
 * Serial priority queue for async block renders with:
 * - Microtask-batched drain start so synchronous multi-widget mounts and theme
 *   flips enqueue every caller before the first highest-priority job is picked.
 * - Identical-key flight coalescing (when `coalesce` is true) that survives
 *   partial waiter cancellation.
 * - Immediate pre-execution eviction when all waiters for a queued job abort.
 * - Frame-budget yielding based solely on actual render work (never bundle load
 *   or cache-hit time), closing MessageChannel ports cleanly on every yield.
 */
export function createRenderScheduler<TKeyData, TResult>(
  execute: (job: ScheduledRenderJob<TKeyData, TResult>) => Promise<JobExecutionMetrics>,
  options: RenderSchedulerOptions = {},
): RenderScheduler<TKeyData, TResult> {
  const abortMessage = options.abortMessage ?? DEFAULT_ABORT_MESSAGE
  const pendingJobs: ScheduledRenderJob<TKeyData, TResult>[] = []
  const inFlightByKey = new Map<string, ScheduledRenderJob<TKeyData, TResult>>()
  let drainScheduled = false
  let drainRunning = false

  function removePendingJob(job: ScheduledRenderJob<TKeyData, TResult>): void {
    const idx = pendingJobs.indexOf(job)
    if (idx >= 0) pendingJobs.splice(idx, 1)
    if (job.coalesce && inFlightByKey.get(job.key) === job) {
      inFlightByKey.delete(job.key)
    }
  }

  function popNextJob(): ScheduledRenderJob<TKeyData, TResult> | null {
    while (pendingJobs.length > 0 && pendingJobs[0].waiters.size === 0) {
      const empty = pendingJobs.shift()!
      if (empty.coalesce && inFlightByKey.get(empty.key) === empty) {
        inFlightByKey.delete(empty.key)
      }
    }
    if (pendingJobs.length === 0) return null

    let bestIndex = 0
    let bestRank = effectiveJobRank(pendingJobs[0])
    if (bestRank > 0) {
      for (let i = 1; i < pendingJobs.length; i++) {
        const candidate = pendingJobs[i]
        if (candidate.waiters.size === 0) continue
        const rank = effectiveJobRank(candidate)
        if (rank < bestRank) {
          bestRank = rank
          bestIndex = i
          if (bestRank === 0) break
        }
      }
    }

    const [next] = pendingJobs.splice(bestIndex, 1)
    return next ?? null
  }

  function takeWaiters(job: ScheduledRenderJob<TKeyData, TResult>): ScheduledWaiter<TResult>[] {
    if (job.coalesce && inFlightByKey.get(job.key) === job) {
      inFlightByKey.delete(job.key)
    }
    const waiters = [...job.waiters]
    job.waiters.clear()
    for (const waiter of waiters) {
      waiter.cleanupAbort?.()
      waiter.cleanupAbort = null
    }
    return waiters
  }

  function armDrain(): void {
    if (drainRunning || drainScheduled) return
    drainScheduled = true
    queueMicrotask(() => {
      drainScheduled = false
      void drainQueue()
    })
  }

  async function drainQueue(): Promise<void> {
    if (drainRunning) return
    drainRunning = true
    let sliceWorkMs = 0
    try {
      for (;;) {
        const next = popNextJob()
        if (!next) break
        if (next.waiters.size === 0) {
          takeWaiters(next)
          continue
        }
        next.running = true
        let metrics: JobExecutionMetrics
        try {
          metrics = await execute(next)
        } catch (error) {
          for (const waiter of takeWaiters(next)) {
            waiter.reject(error)
          }
          metrics = { didRender: true, renderMs: 0 }
        }
        if (metrics.didRender) {
          sliceWorkMs += metrics.renderMs
        }
        if (metrics.didRender && pendingJobs.length > 0) {
          const hasInteractive = pendingJobs.some(
            job => job.waiters.size > 0 && effectiveJobRank(job) === 0,
          )
          const budgetMs = hasInteractive ? INTERACTIVE_YIELD_CEILING_MS : FRAME_YIELD_BUDGET_MS
          if (sliceWorkMs >= budgetMs) {
            await yieldToBrowser()
            sliceWorkMs = 0
          }
        }
      }
    } finally {
      drainRunning = false
      if (pendingJobs.length > 0) armDrain()
    }
  }

  function schedule(params: {
    readonly key: string
    readonly coalesce: boolean
    readonly payload: TKeyData
    readonly targetId: string
    readonly priority: RenderPriority
    readonly getPriority?: () => RenderPriority
    readonly signal?: AbortSignal
  }): Promise<TResult> {
    if (params.signal?.aborted) {
      return Promise.reject(createAbortError(abortMessage))
    }
    return new Promise<TResult>((resolve, reject) => {
      let job = params.coalesce ? inFlightByKey.get(params.key) : undefined
      if (!job) {
        job = {
          key: params.key,
          coalesce: params.coalesce,
          payload: params.payload,
          waiters: new Set(),
          running: false,
        }
        pendingJobs.push(job)
        if (params.coalesce) {
          inFlightByKey.set(params.key, job)
        }
      }

      const activeJob = job
      const waiter: ScheduledWaiter<TResult> = {
        targetId: params.targetId,
        priority: params.priority,
        getPriority: params.getPriority,
        resolve,
        reject,
        cleanupAbort: null,
      }

      if (params.signal) {
        const onAbort = () => {
          waiter.cleanupAbort = null
          activeJob.waiters.delete(waiter)
          if (!activeJob.running && activeJob.waiters.size === 0) {
            removePendingJob(activeJob)
          }
          reject(createAbortError(abortMessage))
        }
        params.signal.addEventListener("abort", onAbort, { once: true })
        waiter.cleanupAbort = () => params.signal?.removeEventListener("abort", onAbort)
      }

      activeJob.waiters.add(waiter)
      armDrain()
    })
  }

  return { schedule, takeWaiters }
}

interface ScrollerVisibilityTracker {
  readonly observer: IntersectionObserver
  readonly visible: WeakMap<Element, boolean>
  count: number
}

const scrollerTrackers = new WeakMap<HTMLElement, ScrollerVisibilityTracker>()

/**
 * Observe `element` inside `scroller` using one shared `IntersectionObserver`
 * per scroll container so priority checks remain O(1) and zero-reflow.
 */
export function trackScrollerVisibility(
  scroller: HTMLElement | undefined,
  element: HTMLElement,
): () => void {
  if (!scroller || typeof IntersectionObserver !== "function") return () => {}
  let tracker = scrollerTrackers.get(scroller)
  if (!tracker) {
    const visible = new WeakMap<Element, boolean>()
    const observer = new IntersectionObserver(
      entries => {
        for (const entry of entries) {
          visible.set(entry.target, entry.isIntersecting)
        }
      },
      { root: scroller },
    )
    tracker = { observer, visible, count: 0 }
    scrollerTrackers.set(scroller, tracker)
  }
  const activeTracker = tracker
  activeTracker.count += 1
  activeTracker.observer.observe(element)
  let released = false
  return () => {
    if (released) return
    released = true
    activeTracker.observer.unobserve(element)
    activeTracker.visible.delete(element)
    activeTracker.count -= 1
    if (activeTracker.count <= 0) {
      activeTracker.observer.disconnect()
      if (scrollerTrackers.get(scroller) === activeTracker) {
        scrollerTrackers.delete(scroller)
      }
    }
  }
}

/**
 * Zero-reflow priority check combining hidden-tab detection, observed
 * intersection state, and a caller-supplied range-visibility fallback.
 */
export function resolveViewportPriority(
  scroller: HTMLElement | undefined,
  element: HTMLElement | undefined,
  isInVisibleRanges?: () => boolean | undefined,
): RenderPriority {
  if (!element || !element.isConnected) return "background"
  if (!scroller || !scroller.isConnected) return "visible"
  if (scroller.closest("[hidden]") !== null) return "background"
  const observed = scrollerTrackers.get(scroller)?.visible.get(element)
  if (observed !== undefined) return observed ? "visible" : "background"
  const rangeVisible = isInVisibleRanges?.()
  if (rangeVisible !== undefined) return rangeVisible ? "visible" : "background"
  return "visible"
}

