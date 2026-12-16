import { createShikiWorkerHandler } from "./workerCore"
import type { ShikiWorkerRequest, ShikiWorkerResponse } from "./workerProtocol"

interface ShikiWorkerScope {
  onmessage: ((event: MessageEvent<ShikiWorkerRequest>) => void) | null
  postMessage: (response: ShikiWorkerResponse) => void
}

const workerScope = globalThis as unknown as Partial<ShikiWorkerScope>
const isDedicatedWorker = typeof workerScope.postMessage === "function"
  && typeof window === "undefined"
  && typeof globalThis.document === "undefined"

if (isDedicatedWorker) {
  const handler = createShikiWorkerHandler(response => {
    workerScope.postMessage!(response)
  })
  workerScope.onmessage = event => {
    handler.handleMessage(event.data)
  }
}
