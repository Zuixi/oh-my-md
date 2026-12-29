import type { Text } from "@codemirror/state"
import {
  DEFAULT_PARSE_SLICE_MS,
  createDocumentIndexEngine,
  createTextAssembler,
  type DocumentIndexEngine,
  type MarkdownSyntaxOptions,
} from "@omd/engine/document-index"
import type {
  DocumentIndexWorkerRequest,
  DocumentIndexWorkerResponse,
} from "./documentIndexProtocol"

interface TabMeta {
  documentId: number
  version: number
  dirty: boolean
  updatedAt: number
}

interface PendingOpenStream {
  readonly documentId: number
  readonly version: number
  readonly priority: boolean
  readonly includeStats: boolean
  readonly assembler: ReturnType<typeof createTextAssembler>
}

export interface DocumentIndexWorkerHandler {
  readonly handleMessage: (request: DocumentIndexWorkerRequest) => void
  readonly dispose: () => void
}

export interface DocumentIndexWorkerHandlerOptions {
  readonly sliceBudgetMs?: number
  readonly scheduleSlice?: (run: () => void) => () => void
  readonly maxDocs?: number
  readonly maxTotalChars?: number
  readonly markdownSyntax?: Partial<MarkdownSyntaxOptions>
  readonly engine?: DocumentIndexEngine
}

function assembleText(raw: string): Text {
  const assembler = createTextAssembler()
  assembler.push(raw)
  return assembler.finish()
}

function formatError(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function requestIdentity(
  request: DocumentIndexWorkerRequest,
  meta: TabMeta | undefined,
): { readonly documentId: number; readonly version: number } {
  const documentId = "documentId" in request && request.documentId !== undefined
    ? request.documentId
    : (meta?.documentId ?? 0)
  const version = "version" in request && request.version !== undefined
    ? request.version
    : (meta?.version ?? 0)
  return { documentId, version }
}

export function createDocumentIndexWorkerHandler(
  postMessage: (response: DocumentIndexWorkerResponse) => void,
  options?: DocumentIndexWorkerHandlerOptions,
): DocumentIndexWorkerHandler {
  const sliceBudgetMs = options?.sliceBudgetMs ?? DEFAULT_PARSE_SLICE_MS
  const scheduleSlice = options?.scheduleSlice ?? defaultScheduleSlice
  const engine = options?.engine ?? createDocumentIndexEngine({
    maxDocs: options?.maxDocs,
    maxTotalChars: options?.maxTotalChars,
    markdownSyntax: options?.markdownSyntax,
  })
  const tabs = new Map<number, TabMeta>()
  const pendingOpens = new Map<number, PendingOpenStream>()
  let activeTabId: number | null = null
  let cancelScheduled: (() => void) | null = null
  let updateClock = 0
  let disposed = false

  function scheduleWork(): void {
    if (disposed || cancelScheduled !== null) return
    cancelScheduled = scheduleSlice(runSlice)
  }

  function pickNextDirtyTab(): number | null {
    if (activeTabId !== null) {
      const activeMeta = tabs.get(activeTabId)
      if (activeMeta?.dirty) return activeTabId
    }
    let chosen: number | null = null
    let latestUpdate = -1
    for (const [tabId, meta] of tabs) {
      if (!meta.dirty) continue
      if (meta.updatedAt > latestUpdate) {
        latestUpdate = meta.updatedAt
        chosen = tabId
      }
    }
    return chosen
  }

  function runSlice(): void {
    cancelScheduled = null
    if (disposed) return
    const tabId = pickNextDirtyTab()
    if (tabId === null) return
    const meta = tabs.get(tabId)
    if (!meta) return

    try {
      const result = engine.step(String(tabId), sliceBudgetMs)
      if (result.kind === "ready") {
        meta.dirty = false
        postMessage({
          type: "snapshot",
          tabId,
          documentId: meta.documentId,
          version: meta.version,
          snapshot: result.snapshot,
        })
      } else if (result.kind === "missing") {
        meta.dirty = false
        postMessage({
          type: "resyncNeeded",
          tabId,
          documentId: meta.documentId,
          version: meta.version,
        })
      }
    } catch (error) {
      meta.dirty = false
      postMessage({
        type: "error",
        tabId,
        documentId: meta.documentId,
        version: meta.version,
        message: formatError(error),
      })
    }

    if (pickNextDirtyTab() !== null) scheduleWork()
  }

  function commitOpen(
    tabId: number,
    documentId: number,
    version: number,
    doc: Text,
    priority: boolean,
    includeStats: boolean,
  ): void {
    pendingOpens.delete(tabId)
    if (priority) activeTabId = tabId
    engine.open(String(tabId), doc, { includeStats })
    tabs.set(tabId, {
      documentId,
      version,
      dirty: true,
      updatedAt: ++updateClock,
    })
    scheduleWork()
  }

  function dispatchRequest(request: DocumentIndexWorkerRequest): void {
    switch (request.type) {
      case "open":
        commitOpen(
          request.tabId,
          request.documentId,
          request.version,
          assembleText(request.text),
          request.priority,
          request.includeStats,
        )
        return
      case "openStart":
        if (request.priority) activeTabId = request.tabId
        pendingOpens.set(request.tabId, {
          documentId: request.documentId,
          version: request.version,
          priority: request.priority,
          includeStats: request.includeStats,
          assembler: createTextAssembler(),
        })
        return
      case "openChunk": {
        const staged = pendingOpens.get(request.tabId)
        if (!staged || staged.documentId !== request.documentId) return
        staged.assembler.push(request.chunk)
        return
      }
      case "openEnd": {
        const staged = pendingOpens.get(request.tabId)
        if (!staged || staged.documentId !== request.documentId) return
        commitOpen(
          request.tabId,
          request.documentId,
          request.version,
          staged.assembler.finish(),
          request.priority || staged.priority,
          staged.includeStats,
        )
        return
      }
      case "change": {
        if (request.priority) activeTabId = request.tabId
        const meta = tabs.get(request.tabId)
        if (!meta || meta.documentId !== request.documentId) {
          postMessage({
            type: "resyncNeeded",
            tabId: request.tabId,
            documentId: request.documentId,
            version: request.version,
          })
          return
        }
        const applied = engine.applyChanges(
          String(request.tabId),
          request.changesJson,
          { includeStats: request.includeStats },
        )
        if (!applied) {
          meta.dirty = false
          postMessage({
            type: "resyncNeeded",
            tabId: request.tabId,
            documentId: request.documentId,
            version: request.version,
          })
          return
        }
        meta.version = request.version
        meta.dirty = true
        meta.updatedAt = ++updateClock
        scheduleWork()
        return
      }
      case "setIncludeStats": {
        if (request.priority) activeTabId = request.tabId
        const meta = tabs.get(request.tabId)
        if (!meta || meta.documentId !== request.documentId || !engine.has(String(request.tabId))) {
          postMessage({
            type: "resyncNeeded",
            tabId: request.tabId,
            documentId: request.documentId,
            version: request.version,
          })
          return
        }
        if (engine.setIncludeStats(String(request.tabId), request.includeStats)) {
          meta.dirty = true
          meta.updatedAt = ++updateClock
          scheduleWork()
        }
        return
      }
      case "prioritize": {
        activeTabId = request.tabId
        const meta = tabs.get(request.tabId)
        if (
          request.documentId !== undefined
          && request.version !== undefined
          && (
            !meta
            || meta.documentId !== request.documentId
            || meta.version !== request.version
            || !engine.has(String(request.tabId))
          )
        ) {
          postMessage({
            type: "resyncNeeded",
            tabId: request.tabId,
            documentId: request.documentId,
            version: request.version,
          })
          return
        }
        if (meta?.dirty) scheduleWork()
        return
      }
      case "setMarkdownSyntax": {
        if (!engine.setMarkdownSyntax(request.markdownSyntax)) return
        for (const meta of tabs.values()) {
          meta.dirty = true
          meta.updatedAt = ++updateClock
        }
        if (pickNextDirtyTab() !== null) scheduleWork()
        return
      }
      case "close":
        pendingOpens.delete(request.tabId)
        tabs.delete(request.tabId)
        engine.remove(String(request.tabId))
        if (activeTabId === request.tabId) activeTabId = null
        return
    }
  }

  function handleMessage(request: DocumentIndexWorkerRequest): void {
    if (disposed) return
    try {
      dispatchRequest(request)
    } catch (error) {
      const tabId = "tabId" in request ? request.tabId : (activeTabId ?? 0)
      const meta = tabs.get(tabId)
      if (meta) meta.dirty = false
      const { documentId, version } = requestIdentity(request, meta)
      postMessage({
        type: "error",
        tabId,
        documentId,
        version,
        message: formatError(error),
      })
    }
  }

  return {
    handleMessage,
    dispose: () => {
      disposed = true
      cancelScheduled?.()
      cancelScheduled = null
      pendingOpens.clear()
      tabs.clear()
      engine.clear()
    },
  }
}

function defaultScheduleSlice(run: () => void): () => void {
  const timer = setTimeout(run, 0)
  return () => clearTimeout(timer)
}
