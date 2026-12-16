import type {
  ShikiWorkerFactory,
  ShikiWorkerLike,
  ShikiWorkerResponse,
} from "./workerProtocol"

export const SHIKI_WORKER_IDLE_MS = 30_000
export const SHIKI_WORKER_REQUEST_TIMEOUT_MS = 15_000
export const MAX_SHIKI_WORKER_FAILURES = 2

/**
 * Thrown when the Shiki Worker cannot execute a request due to transport,
 * timeout, crash, or environment unavailability (signaling callers to fall back
 * cleanly to in-process execution).
 */
export class ShikiWorkerTransportError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "ShikiWorkerTransportError"
  }
}

interface PendingHighlight {
  readonly resolve: (html: string) => void
  readonly reject: (error: Error) => void
  readonly timer: ReturnType<typeof setTimeout>
}

export interface ShikiWorkerClientOptions {
  readonly createWorker?: ShikiWorkerFactory | null
  readonly idleMs?: number
  readonly requestTimeoutMs?: number
  readonly maxFailures?: number
}

export interface ShikiWorkerClient {
  readonly isAvailable: () => boolean
  readonly isAlive: () => boolean
  readonly warmup: () => boolean
  readonly highlight: (lang: string, src: string) => Promise<string>
  readonly dispose: () => void
}

function defaultShikiWorkerFactory(): ShikiWorkerLike {
  // Standard Vite ES-module Worker URL (no blob:/inline under CSP).
  return new Worker(new URL("./shiki.worker.ts", import.meta.url), {
    type: "module",
  }) as unknown as ShikiWorkerLike
}

/**
 * Manages a lazy, fault-isolated Shiki Web Worker with automatic idle
 * reclamation. Once all pending highlights finish and `idleMs` elapses, the
 * Worker (and its loaded grammar tables) is terminated cleanly and respawned
 * transparently on the next cold cache miss.
 */
export function createShikiWorkerClient(
  options: ShikiWorkerClientOptions = {},
): ShikiWorkerClient {
  const idleMs = options.idleMs ?? SHIKI_WORKER_IDLE_MS
  const requestTimeoutMs = options.requestTimeoutMs ?? SHIKI_WORKER_REQUEST_TIMEOUT_MS
  const maxFailures = options.maxFailures ?? MAX_SHIKI_WORKER_FAILURES
  const factory = options.createWorker === undefined
    ? (typeof Worker === "function" ? defaultShikiWorkerFactory : null)
    : options.createWorker

  const pending = new Map<number, PendingHighlight>()
  let worker: ShikiWorkerLike | null = null
  let idleTimer: ReturnType<typeof setTimeout> | null = null
  let nextRequestId = 0
  let failures = 0
  let disabled = factory === null

  function clearIdleTimer(): void {
    if (idleTimer !== null) {
      clearTimeout(idleTimer)
      idleTimer = null
    }
  }

  function scheduleIdleReclaim(): void {
    clearIdleTimer()
    if (!worker || pending.size > 0 || idleMs <= 0) return
    idleTimer = setTimeout(() => {
      idleTimer = null
      if (pending.size === 0) {
        terminateWorker()
      }
    }, idleMs)
  }

  function terminateWorker(): void {
    clearIdleTimer()
    if (!worker) return
    const current = worker
    worker = null
    current.onmessage = null
    current.onerror = null
    if ("onmessageerror" in current) {
      current.onmessageerror = null
    }
    try {
      current.terminate()
    } catch {
      // Already terminated.
    }
  }

  function failAllPending(error: Error, countFailure: boolean): void {
    if (countFailure) {
      failures += 1
      if (failures >= maxFailures) {
        disabled = true
      }
    }
    terminateWorker()
    const entries = [...pending.values()]
    pending.clear()
    for (const entry of entries) {
      clearTimeout(entry.timer)
      entry.reject(error)
    }
  }

  function handleResponse(event: MessageEvent<ShikiWorkerResponse>): void {
    const response = event.data
    if (!response || response.type === "ready") {
      if (pending.size === 0) scheduleIdleReclaim()
      return
    }
    const entry = pending.get(response.id)
    if (!entry) return
    pending.delete(response.id)
    clearTimeout(entry.timer)
    if (response.type === "result") {
      entry.resolve(response.html)
    } else {
      entry.reject(new Error(response.message))
    }
    if (pending.size === 0) {
      scheduleIdleReclaim()
    }
  }

  function ensureWorker(): ShikiWorkerLike | null {
    if (disabled || !factory) return null
    if (worker) {
      clearIdleTimer()
      return worker
    }
    try {
      const instance = factory()
      instance.onmessage = handleResponse
      instance.onerror = () => {
        failAllPending(new ShikiWorkerTransportError("Shiki worker crashed"), true)
      }
      if ("onmessageerror" in instance) {
        instance.onmessageerror = () => {
          failAllPending(new ShikiWorkerTransportError("Shiki worker message error"), true)
        }
      }
      worker = instance
      return instance
    } catch {
      disabled = true
      return null
    }
  }

  return {
    isAvailable: () => !disabled && factory !== null,
    isAlive: () => worker !== null,
    warmup() {
      const instance = ensureWorker()
      if (!instance) return false
      try {
        instance.postMessage({ type: "warmup" })
        scheduleIdleReclaim()
        return true
      } catch {
        failAllPending(new Error("Shiki worker warmup failed"), true)
        return false
      }
    },
    highlight(lang, src) {
      const instance = ensureWorker()
      if (!instance) {
        return Promise.reject(new ShikiWorkerTransportError("Shiki worker unavailable"))
      }
      const id = ++nextRequestId
      return new Promise<string>((resolve, reject) => {
        const timer = setTimeout(() => {
          if (!pending.delete(id)) return
          const timeoutError = new ShikiWorkerTransportError("Shiki worker request timed out")
          failAllPending(timeoutError, true)
          reject(timeoutError)
        }, requestTimeoutMs)

        pending.set(id, { resolve, reject, timer })
        try {
          instance.postMessage({ type: "highlight", id, lang, src })
        } catch (error) {
          pending.delete(id)
          clearTimeout(timer)
          const message = error instanceof Error ? error.message : String(error)
          const transportError = new ShikiWorkerTransportError(message)
          failAllPending(transportError, true)
          reject(transportError)
        }
      })
    },
    dispose() {
      failAllPending(new ShikiWorkerTransportError("Shiki worker disposed"), false)
    },
  }
}
