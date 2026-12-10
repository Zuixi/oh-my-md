import {
  createDocumentIndexWorkerHandler,
  type DocumentIndexWorkerHandler,
  type DocumentIndexWorkerHandlerOptions,
} from "./documentIndexHandler"
import type {
  DocumentIndexWorkerRequest,
  DocumentIndexWorkerResponse,
} from "./documentIndexProtocol"

export {
  createDocumentIndexWorkerHandler,
  type DocumentIndexWorkerHandler,
  type DocumentIndexWorkerHandlerOptions,
  type DocumentIndexWorkerRequest,
  type DocumentIndexWorkerResponse,
}

interface DocumentIndexWorkerScope {
  onmessage: ((event: MessageEvent<DocumentIndexWorkerRequest>) => void) | null
  postMessage: (response: DocumentIndexWorkerResponse) => void
}

const workerScope = globalThis as unknown as Partial<DocumentIndexWorkerScope>
const isDedicatedWorker = typeof workerScope.postMessage === "function"
  && typeof window === "undefined"
  && typeof globalThis.document === "undefined"

if (isDedicatedWorker) {
  const handler = createDocumentIndexWorkerHandler(response => {
    workerScope.postMessage!(response)
  })
  workerScope.onmessage = event => {
    handler.handleMessage(event.data)
  }
}
