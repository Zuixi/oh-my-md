import type { DocumentIndexSnapshot, MarkdownSyntaxOptions } from "@omd/engine/document-index"

export type DocumentIndexWorkerRequest =
  | {
      readonly type: "open"
      readonly tabId: number
      readonly documentId: number
      readonly version: number
      readonly text: string
      readonly priority: boolean
      readonly includeStats: boolean
    }
  | {
      readonly type: "openStart"
      readonly tabId: number
      readonly documentId: number
      readonly version: number
      readonly priority: boolean
      readonly includeStats: boolean
    }
  | {
      readonly type: "openChunk"
      readonly tabId: number
      readonly documentId: number
      readonly chunk: string
    }
  | {
      readonly type: "openEnd"
      readonly tabId: number
      readonly documentId: number
      readonly version: number
      readonly priority: boolean
    }
  | {
      readonly type: "change"
      readonly tabId: number
      readonly documentId: number
      readonly version: number
      readonly changesJson: unknown
      readonly priority: boolean
      readonly includeStats?: boolean
    }
  | {
      readonly type: "setIncludeStats"
      readonly tabId: number
      readonly documentId: number
      readonly version: number
      readonly includeStats: boolean
      readonly priority: boolean
    }
  | {
      readonly type: "prioritize"
      readonly tabId: number
      readonly documentId?: number
      readonly version?: number
    }
  | {
      readonly type: "setMarkdownSyntax"
      readonly markdownSyntax: MarkdownSyntaxOptions
    }
  | {
      readonly type: "close"
      readonly tabId: number
    }

export type DocumentIndexWorkerResponse =
  | {
      readonly type: "snapshot"
      readonly tabId: number
      readonly documentId: number
      readonly version: number
      readonly snapshot: DocumentIndexSnapshot
    }
  | {
      readonly type: "resyncNeeded"
      readonly tabId: number
      readonly documentId: number
      readonly version: number
    }
  | {
      readonly type: "error"
      readonly tabId: number
      readonly documentId: number
      readonly version: number
      readonly message: string
    }
