export type ShikiWorkerRequest =
  | { readonly type: "warmup" }
  | {
    readonly type: "highlight"
    readonly id: number
    readonly lang: string
    readonly src: string
  }

export type ShikiWorkerResponse =
  | { readonly type: "ready" }
  | { readonly type: "result"; readonly id: number; readonly html: string }
  | { readonly type: "error"; readonly id: number; readonly message: string }

export interface ShikiWorkerLike {
  onmessage: ((event: MessageEvent<ShikiWorkerResponse>) => void) | null
  onerror: ((event: Event | ErrorEvent) => void) | null
  onmessageerror?: ((event: MessageEvent) => void) | null
  postMessage: (message: ShikiWorkerRequest) => void
  terminate: () => void
}

export type ShikiWorkerFactory = () => ShikiWorkerLike
