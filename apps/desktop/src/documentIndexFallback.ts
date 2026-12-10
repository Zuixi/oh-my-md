import type { Text } from "@codemirror/state"
import {
  DEFAULT_PARSE_SLICE_MS,
  createDocumentIndexEngine,
  createTextAssembler,
} from "@omd/engine"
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

export function createInProcessIndexWorker(): DocumentIndexWorkerLike {
  const engine = createDocumentIndexEngine()
  const metaByTab = new Map<number, { documentId: number; version: number; dirty: boolean }>()
  const stagedByTab = new Map<number, {
    documentId: number
    version: number
    includeStats: boolean
    assembler: ReturnType<typeof createTextAssembler>
  }>()
  let timer: ReturnType<typeof setTimeout> | null = null
  let activeTabId: number | null = null
  let terminated = false

  const emit = (response: DocumentIndexWorkerResponse): void => {
    if (terminated) return
    adapter.onmessage?.({ data: response } as MessageEvent<DocumentIndexWorkerResponse>)
  }

  const pickDirty = (): number | null => {
    if (activeTabId !== null && metaByTab.get(activeTabId)?.dirty) return activeTabId
    for (const [tabId, meta] of metaByTab) {
      if (meta.dirty) return tabId
    }
    return null
  }

  const schedule = (): void => {
    if (terminated || timer !== null) return
    timer = setTimeout(() => {
      timer = null
      if (terminated) return
      const tabId = pickDirty()
      if (tabId === null) return
      const meta = metaByTab.get(tabId)
      if (!meta) return
      const result = engine.step(String(tabId), DEFAULT_PARSE_SLICE_MS)
      if (result.kind === "ready") {
        meta.dirty = false
        emit({
          type: "snapshot",
          tabId,
          documentId: meta.documentId,
          version: meta.version,
          snapshot: result.snapshot,
        })
      } else if (result.kind === "missing") {
        meta.dirty = false
        emit({
          type: "resyncNeeded",
          tabId,
          documentId: meta.documentId,
          version: meta.version,
        })
      }
      if (pickDirty() !== null) schedule()
    }, 0)
  }

  const openText = (
    tabId: number,
    documentId: number,
    version: number,
    doc: Text,
    priority: boolean,
    includeStats: boolean,
  ): void => {
    stagedByTab.delete(tabId)
    if (priority) activeTabId = tabId
    engine.open(String(tabId), doc, { includeStats })
    metaByTab.set(tabId, { documentId, version, dirty: true })
    schedule()
  }

  const adapter: DocumentIndexWorkerLike = {
    onmessage: null,
    onerror: null,
    postMessage(request) {
      if (terminated) return
      switch (request.type) {
        case "open": {
          const assembler = createTextAssembler()
          assembler.push(request.text)
          openText(
            request.tabId,
            request.documentId,
            request.version,
            assembler.finish(),
            request.priority,
            request.includeStats,
          )
          return
        }
        case "openStart":
          if (request.priority) activeTabId = request.tabId
          stagedByTab.set(request.tabId, {
            documentId: request.documentId,
            version: request.version,
            includeStats: request.includeStats,
            assembler: createTextAssembler(),
          })
          return
        case "openChunk": {
          const staged = stagedByTab.get(request.tabId)
          if (staged && staged.documentId === request.documentId) staged.assembler.push(request.chunk)
          return
        }
        case "openEnd": {
          const staged = stagedByTab.get(request.tabId)
          if (!staged || staged.documentId !== request.documentId) return
          openText(
            request.tabId,
            request.documentId,
            request.version,
            staged.assembler.finish(),
            request.priority,
            staged.includeStats,
          )
          return
        }
        case "change": {
          if (request.priority) activeTabId = request.tabId
          const meta = metaByTab.get(request.tabId)
          if (
            !meta
            || meta.documentId !== request.documentId
            || !engine.applyChanges(
              String(request.tabId),
              request.changesJson,
              { includeStats: request.includeStats },
            )
          ) {
            emit({
              type: "resyncNeeded",
              tabId: request.tabId,
              documentId: request.documentId,
              version: request.version,
            })
            return
          }
          meta.version = request.version
          meta.dirty = true
          schedule()
          return
        }
        case "setIncludeStats": {
          if (request.priority) activeTabId = request.tabId
          const meta = metaByTab.get(request.tabId)
          if (!meta || meta.documentId !== request.documentId || !engine.has(String(request.tabId))) {
            emit({
              type: "resyncNeeded",
              tabId: request.tabId,
              documentId: request.documentId,
              version: request.version,
            })
            return
          }
          if (engine.setIncludeStats(String(request.tabId), request.includeStats)) {
            meta.dirty = true
            schedule()
          }
          return
        }
        case "prioritize": {
          activeTabId = request.tabId
          const meta = metaByTab.get(request.tabId)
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
            emit({
              type: "resyncNeeded",
              tabId: request.tabId,
              documentId: request.documentId,
              version: request.version,
            })
            return
          }
          if (meta?.dirty) schedule()
          return
        }
        case "close":
          stagedByTab.delete(request.tabId)
          metaByTab.delete(request.tabId)
          engine.remove(String(request.tabId))
          if (activeTabId === request.tabId) activeTabId = null
          return
      }
    },
    terminate() {
      terminated = true
      if (timer !== null) clearTimeout(timer)
      timer = null
      stagedByTab.clear()
      metaByTab.clear()
      engine.clear()
      adapter.onmessage = null
      adapter.onerror = null
    },
  }
  return adapter
}
