import type { Text } from "@codemirror/state"
import type {
  RegexWorkerRequest,
  RegexWorkerResponse,
  WorkerRegexMatch,
  WorkerReplaceEdit,
} from "./searchRegex.worker"

export const DEFAULT_REGEX_WORKER_TIMEOUT_MS = 2_000
const WORKER_SYNC_CHUNK_CHARS = 512 * 1024

export interface WorkerLike {
  onmessage: ((event: MessageEvent<RegexWorkerResponse>) => void) | null
  onerror: ((event: Event) => void) | null
  postMessage(message: RegexWorkerRequest): void
  terminate(): void
}

export type WorkerFactory = () => WorkerLike

export interface SearchWorkerFindInput {
  readonly doc: Text
  readonly revision: number
  readonly source: string
  readonly caseSensitive: boolean
  readonly direction: "next" | "prev"
  readonly anchor: number
}

export interface SearchWorkerReplaceAllInput {
  readonly doc: Text
  readonly revision: number
  readonly source: string
  readonly caseSensitive: boolean
  readonly replacement: string
  readonly maxMatches: number
}

export type SearchWorkerResult =
  | { readonly kind: "match"; readonly match: WorkerRegexMatch | null; readonly revision: number; readonly doc: Text }
  | { readonly kind: "timeout"; readonly revision: number }
  | { readonly kind: "error"; readonly message: string; readonly revision: number }
  | { readonly kind: "cancelled"; readonly revision: number }

export type SearchWorkerReplaceAllResult =
  | {
      readonly kind: "replaceAll"
      readonly edits: readonly WorkerReplaceEdit[]
      readonly capped: boolean
      readonly revision: number
      readonly doc: Text
    }
  | { readonly kind: "timeout"; readonly revision: number }
  | { readonly kind: "error"; readonly message: string; readonly revision: number }
  | { readonly kind: "cancelled"; readonly revision: number }

export interface SearchWorkerClient {
  find(input: SearchWorkerFindInput): Promise<SearchWorkerResult>
  replaceAll(input: SearchWorkerReplaceAllInput): Promise<SearchWorkerReplaceAllResult>
  /** Cancels any in-flight regex job (terminating a busy worker) while keeping an idle warm worker alive. */
  cancel(): void
  /** Releases any cached document text from the worker and cancels pending work. */
  releaseDoc(): void
  dispose(): void
}

type PendingJob =
  | {
      readonly kind: "find"
      readonly id: number
      readonly revision: number
      readonly doc: Text
      readonly timer: ReturnType<typeof setTimeout>
      readonly resolve: (result: SearchWorkerResult) => void
    }
  | {
      readonly kind: "replaceAll"
      readonly id: number
      readonly revision: number
      readonly doc: Text
      readonly timer: ReturnType<typeof setTimeout>
      readonly resolve: (result: SearchWorkerReplaceAllResult) => void
    }

function defaultWorkerFactory(): WorkerLike {
  // Standard Vite module Worker URL (never blob:/?worker&inline under CSP).
  return new Worker(new URL("./searchRegex.worker.ts", import.meta.url), {
    type: "module",
  }) as unknown as WorkerLike
}

export function createSearchWorkerClient(options?: {
  readonly createWorker?: WorkerFactory
  readonly timeoutMs?: number
}): SearchWorkerClient {
  const createWorker = options?.createWorker ?? defaultWorkerFactory
  const timeoutMs = options?.timeoutMs ?? DEFAULT_REGEX_WORKER_TIMEOUT_MS

  let worker: WorkerLike | null = null
  let syncedDoc: Text | null = null
  let syncedDocKey = 0
  let nextRequestId = 1
  let pending: PendingJob | null = null

  const terminateWorker = (): void => {
    if (worker) {
      worker.onmessage = null
      worker.onerror = null
      try { worker.terminate() } catch { /* already terminated */ }
      worker = null
    }
    syncedDoc = null
  }

  const clearPending = (
    terminal:
      | { readonly kind: "timeout"; readonly revision: number }
      | { readonly kind: "error"; readonly message: string; readonly revision: number }
      | { readonly kind: "cancelled"; readonly revision: number },
  ): void => {
    if (!pending) return
    const current = pending
    pending = null
    clearTimeout(current.timer)
    current.resolve(terminal)
  }

  const ensureWorker = (): WorkerLike => {
    if (worker) return worker
    const next = createWorker()
    next.onmessage = event => {
      const response = event.data
      if (!pending || response.id !== pending.id) return
      const current = pending
      pending = null
      clearTimeout(current.timer)
      if (response.type === "error") {
        current.resolve({ kind: "error", message: response.error, revision: current.revision })
        return
      }
      if (current.kind === "find" && response.type === "result") {
        current.resolve({
          kind: "match",
          match: response.match,
          revision: current.revision,
          doc: current.doc,
        })
        return
      }
      if (current.kind === "replaceAll" && response.type === "replaceAllResult") {
        current.resolve({
          kind: "replaceAll",
          edits: response.edits,
          capped: response.capped,
          revision: current.revision,
          doc: current.doc,
        })
        return
      }
      current.resolve({ kind: "error", message: "Unexpected regex worker response", revision: current.revision })
    }
    next.onerror = () => {
      const revision = pending?.revision ?? 0
      terminateWorker()
      clearPending({ kind: "error", message: "Regex worker failed", revision })
    }
    worker = next
    return next
  }

  const syncDocChunks = (target: WorkerLike, doc: Text): number => {
    if (syncedDoc === doc) return syncedDocKey
    const docKey = ++syncedDocKey
    target.postMessage({ type: "syncStart", docKey })
    // Stream rope slices without calling doc.toString() on the main thread.
    // Note: doc identity changes on each edit, so a new edit resyncs chunks once.
    for (let offset = 0; offset < doc.length; offset += WORKER_SYNC_CHUNK_CHARS) {
      const end = Math.min(doc.length, offset + WORKER_SYNC_CHUNK_CHARS)
      target.postMessage({ type: "syncChunk", docKey, chunk: doc.sliceString(offset, end) })
    }
    target.postMessage({ type: "syncEnd", docKey })
    syncedDoc = doc
    return docKey
  }

  const supersedePending = (): void => {
    if (!pending) return
    // Superseding an in-flight regex terminates the worker so catastrophic
    // backtracking from an earlier query can never block the new one.
    const staleRevision = pending.revision
    terminateWorker()
    clearPending({ kind: "cancelled", revision: staleRevision })
  }

  return {
    find(input) {
      supersedePending()
      return new Promise<SearchWorkerResult>(resolve => {
        let activeWorker: WorkerLike
        try {
          activeWorker = ensureWorker()
        } catch (error) {
          resolve({
            kind: "error",
            message: error instanceof Error ? error.message : String(error),
            revision: input.revision,
          })
          return
        }
        const docKey = syncDocChunks(activeWorker, input.doc)
        const id = nextRequestId++
        const timer = setTimeout(() => {
          if (!pending || pending.id !== id) return
          terminateWorker()
          clearPending({ kind: "timeout", revision: input.revision })
        }, timeoutMs)
        pending = { kind: "find", id, revision: input.revision, doc: input.doc, timer, resolve }
        activeWorker.postMessage({
          type: "find",
          id,
          revision: input.revision,
          docKey,
          source: input.source,
          flags: input.caseSensitive ? "g" : "gi",
          direction: input.direction,
          anchor: input.anchor,
        })
      })
    },
    replaceAll(input) {
      supersedePending()
      return new Promise<SearchWorkerReplaceAllResult>(resolve => {
        let activeWorker: WorkerLike
        try {
          activeWorker = ensureWorker()
        } catch (error) {
          resolve({
            kind: "error",
            message: error instanceof Error ? error.message : String(error),
            revision: input.revision,
          })
          return
        }
        const docKey = syncDocChunks(activeWorker, input.doc)
        const id = nextRequestId++
        const timer = setTimeout(() => {
          if (!pending || pending.id !== id) return
          terminateWorker()
          clearPending({ kind: "timeout", revision: input.revision })
        }, timeoutMs)
        pending = { kind: "replaceAll", id, revision: input.revision, doc: input.doc, timer, resolve }
        activeWorker.postMessage({
          type: "replaceAll",
          id,
          revision: input.revision,
          docKey,
          source: input.source,
          flags: input.caseSensitive ? "g" : "gi",
          replacement: input.replacement,
          maxMatches: input.maxMatches,
        })
      })
    },
    cancel() {
      supersedePending()
    },
    releaseDoc() {
      supersedePending()
      syncedDoc = null
      if (worker) {
        worker.postMessage({ type: "clear" })
      }
    },
    dispose() {
      const revision = pending?.revision ?? 0
      terminateWorker()
      clearPending({ kind: "cancelled", revision })
    },
  }
}
