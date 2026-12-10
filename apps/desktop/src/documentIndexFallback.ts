import {
  createDocumentIndexWorkerHandler,
  type DocumentIndexWorkerHandlerOptions,
} from "./documentIndexHandler"
import type {
  DocumentIndexWorkerRequest,
  DocumentIndexWorkerResponse,
} from "./documentIndexProtocol"

export interface DocumentIndexWorkerLike {
  onmessage: ((event: MessageEvent<DocumentIndexWorkerResponse>) => void) | null
  onerror: ((event: Event) => void) | null
  postMessage(message: DocumentIndexWorkerRequest): void
  terminate(): void
}

export function createInProcessIndexWorker(
  options?: DocumentIndexWorkerHandlerOptions,
): DocumentIndexWorkerLike {
  let terminated = false
  let inPostMessage = false
  const pendingEmits = new Set<ReturnType<typeof setTimeout>>()

  const deliver = (response: DocumentIndexWorkerResponse): void => {
    if (terminated) return
    adapter.onmessage?.({ data: response } as MessageEvent<DocumentIndexWorkerResponse>)
  }

  const handler = createDocumentIndexWorkerHandler(response => {
    if (terminated) return
    // Defer responses triggered inside postMessage so fallback matches real Worker async isolation.
    if (inPostMessage) {
      const timer = setTimeout(() => {
        pendingEmits.delete(timer)
        deliver(response)
      }, 0)
      pendingEmits.add(timer)
      return
    }
    deliver(response)
  }, options)

  const adapter: DocumentIndexWorkerLike = {
    onmessage: null,
    onerror: null,
    postMessage(request) {
      if (terminated) return
      inPostMessage = true
      try {
        handler.handleMessage(request)
      } finally {
        inPostMessage = false
      }
    },
    terminate() {
      terminated = true
      for (const timer of pendingEmits) clearTimeout(timer)
      pendingEmits.clear()
      handler.dispose()
      adapter.onmessage = null
      adapter.onerror = null
    },
  }
  return adapter
}
