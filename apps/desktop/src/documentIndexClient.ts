import {
  DEFAULT_MARKDOWN_SYNTAX,
  EMPTY_DOCUMENT_INDEX_SNAPSHOT,
  sameMarkdownSyntax,
  type MarkdownSyntaxOptions,
} from "@omd/engine"
import {
  createInProcessIndexWorker,
  type DocumentIndexWorkerLike,
} from "./documentIndexFallback"
import type { DocumentIndexWorkerResponse } from "./documentIndexProtocol"
import {
  clearTrackTimer,
  createDefaultIndexWorker,
  createIndexSubscriptionHub,
  createTabTrack,
  mapPositionThroughEdits,
  postOpenDocument,
  queueTrackChanges,
  recordResyncAttempt,
  sameReferences,
  stabilizeSnapshot,
  type ApplyIndexedChangesInput,
  type DocumentIndexClient,
  type DocumentIndexErrorEvent,
  type DocumentIndexWorkerFactory,
  type IndexedDocumentInput,
  type IndexedTabSnapshot,
  type ReferencesReadyEvent,
  type TabTrack,
} from "./documentIndexTransport"
import { getGlobalLogger } from "./logger"

export { INDEX_SYNC_CHUNK_CHARS } from "./documentIndexTransport"
export type {
  ApplyIndexedChangesInput,
  DocumentIndexClient,
  DocumentIndexErrorEvent,
  DocumentIndexWorkerFactory,
  DocumentIndexWorkerLike,
  IndexedDocumentInput,
  IndexedTabSnapshot,
  ReferencesReadyEvent,
}

export const INDEX_CHANGE_COALESCE_MS = 80
export const INDEX_EAGER_MAX_CHARS = 2 * 1024 * 1024
export const MAX_WORKER_RESTARTS = 2
const MAX_RESYNC_PER_VERSION = 1

function toMarkdownSyntax(options?: Partial<MarkdownSyntaxOptions>): MarkdownSyntaxOptions {
  if (!options) return DEFAULT_MARKDOWN_SYNTAX
  return { subscript: options.subscript === true, superscript: options.superscript === true }
}

export function createDocumentIndexClient(options?: {
  readonly createWorker?: DocumentIndexWorkerFactory
  readonly createFallbackWorker?: DocumentIndexWorkerFactory
  readonly coalesceMs?: number
  readonly markdownSyntax?: Partial<MarkdownSyntaxOptions>
  readonly onError?: (event: DocumentIndexErrorEvent) => void
}): DocumentIndexClient {
  const createWorker = options?.createWorker ?? createDefaultIndexWorker
  const createFallbackWorker = options?.createFallbackWorker ?? createInProcessIndexWorker
  const coalesceMs = options?.coalesceMs ?? INDEX_CHANGE_COALESCE_MS
  const onError = options?.onError

  const hub = createIndexSubscriptionHub()
  const snapshots = new Map<number, IndexedTabSnapshot>()
  const tracks = new Map<number, TabTrack>()
  let markdownSyntax = toMarkdownSyntax(options?.markdownSyntax)
  let worker: DocumentIndexWorkerLike | null = null
  let activeTabId: number | null = null
  let workerRestarts = 0
  let fallbackMode = false
  let disposed = false

  function terminateWorker(): void {
    if (!worker) return
    worker.onmessage = null
    worker.onerror = null
    try { worker.terminate() } catch { /* already terminated */ }
    worker = null
  }

  function commitEmptySnapshot(tabId: number, documentId: number, version: number, track: TabTrack): void {
    const existing = snapshots.get(tabId)
    if (
      existing?.documentId === documentId
      && existing.version === version
      && existing.snapshot === EMPTY_DOCUMENT_INDEX_SNAPSHOT
    ) {
      return
    }
    snapshots.set(tabId, { tabId, documentId, version, snapshot: EMPTY_DOCUMENT_INDEX_SNAPSHOT })
    hub.notifyTab(tabId)
    if (!sameReferences(track.lastPublishedRefs, EMPTY_DOCUMENT_INDEX_SNAPSHOT.references)) {
      track.lastPublishedRefs = EMPTY_DOCUMENT_INDEX_SNAPSHOT.references
      hub.notifyReferences({
        tabId,
        documentId,
        version,
        docLength: 0,
        references: EMPTY_DOCUMENT_INDEX_SNAPSHOT.references,
      })
    }
  }

  function dispatchDocument(
    tabId: number,
    track: TabTrack,
    doc: IndexedDocumentInput["doc"],
    priority: boolean,
  ): boolean {
    if (doc.length === 0) {
      worker?.postMessage({ type: "close", tabId })
      commitEmptySnapshot(tabId, track.documentId, track.version, track)
      return true
    }
    const target = ensureWorker()
    if (!target) return false
    postOpenDocument(target, tabId, track.documentId, track.version, doc, priority, track.includeStats)
    return true
  }

  function resyncTab(tabId: number, fromWorkerRequest = false): boolean {
    const track = tracks.get(tabId)
    if (!track?.readDoc) return false
    if (fromWorkerRequest && !recordResyncAttempt(track, MAX_RESYNC_PER_VERSION)) return false
    const doc = track.readDoc()
    if (doc === null) return false
    clearTrackTimer(track)
    track.pendingChanges = null
    track.pendingReplace = null
    track.deferred = false
    return dispatchDocument(tabId, track, doc, tabId === activeTabId)
  }

  function handleErrorResponse(
    track: TabTrack,
    response: Extract<DocumentIndexWorkerResponse, { readonly type: "error" }>,
  ): void {
    getGlobalLogger().warn(
      "document-index",
      `index failed tab=${response.tabId} document=${response.documentId} version=${response.version}: ${response.message}`,
    )
    if (!track.deferred) {
      if (resyncTab(response.tabId, true)) return
      if (!fallbackMode && track.fallbackRetriedVersion !== track.version) {
        track.fallbackRetriedVersion = track.version
        terminateWorker()
        workerRestarts += 1
        fallbackMode = true
        if (resyncTab(response.tabId, false)) return
      }
    }
    const isNewSettledError = track.error !== response.message
      || track.reportedErrorVersion !== response.version
    if (!isNewSettledError) return
    track.error = response.message
    track.reportedErrorVersion = response.version
    onError?.({
      tabId: response.tabId,
      documentId: response.documentId,
      version: response.version,
      message: response.message,
    })
    hub.notifyTab(response.tabId)
  }

  function handleResponse(response: DocumentIndexWorkerResponse): void {
    if (disposed) return
    const track = tracks.get(response.tabId)
    if (!track || track.documentId !== response.documentId) return
    if (response.type === "resyncNeeded") {
      if (!track.deferred) resyncTab(response.tabId, true)
      return
    }
    if (response.type === "error") {
      handleErrorResponse(track, response)
      return
    }

    const existing = snapshots.get(response.tabId)
    if (existing && existing.documentId === response.documentId && response.version < existing.version) {
      return
    }
    const stabilized = stabilizeSnapshot(
      existing?.documentId === response.documentId ? existing.snapshot : undefined,
      response.snapshot,
    )
    track.error = null
    track.reportedErrorVersion = -1
    track.unindexedEdits = track.unindexedEdits.filter(edit => edit.version > response.version)
    snapshots.set(response.tabId, {
      tabId: response.tabId,
      documentId: response.documentId,
      version: response.version,
      snapshot: stabilized,
    })
    hub.notifyTab(response.tabId)
    if (response.version === track.version && !sameReferences(track.lastPublishedRefs, stabilized.references)) {
      track.lastPublishedRefs = stabilized.references
      hub.notifyReferences({
        tabId: response.tabId,
        documentId: response.documentId,
        version: response.version,
        docLength: stabilized.docLength,
        references: stabilized.references,
      })
    }
  }

  function ensureWorker(): DocumentIndexWorkerLike | null {
    if (disposed) return null
    if (worker) return worker
    const created = fallbackMode ? createFallbackWorker() : createWorker()
    created.onmessage = event => { handleResponse(event.data) }
    created.onerror = () => {
      if (worker !== created) return
      terminateWorker()
      workerRestarts += 1
      if (workerRestarts > MAX_WORKER_RESTARTS) fallbackMode = true
      if (activeTabId !== null && !tracks.get(activeTabId)?.deferred) resyncTab(activeTabId)
    }
    worker = created
    if (!sameMarkdownSyntax(markdownSyntax, DEFAULT_MARKDOWN_SYNTAX)) {
      worker.postMessage({ type: "setMarkdownSyntax", markdownSyntax })
    }
    return worker
  }

  function flushTrack(tabId: number): void {
    const track = tracks.get(tabId)
    if (!track || track.deferred) return
    clearTrackTimer(track)
    const priority = tabId === activeTabId
    if (track.pendingReplace !== null) {
      const doc = track.pendingReplace
      track.pendingReplace = null
      track.pendingChanges = null
      dispatchDocument(tabId, track, doc, priority)
      return
    }
    if (track.pendingChanges !== null) {
      const changes = track.pendingChanges
      track.pendingChanges = null
      if (!worker) {
        resyncTab(tabId)
        return
      }
      worker.postMessage({
        type: "change",
        tabId,
        documentId: track.documentId,
        version: track.version,
        changesJson: changes.toJSON(),
        priority,
        includeStats: track.includeStats,
      })
    }
  }

  function scheduleFlush(tabId: number, track: TabTrack): void {
    clearTrackTimer(track)
    if (coalesceMs <= 0) {
      flushTrack(tabId)
      return
    }
    track.coalesceTimer = setTimeout(() => {
      track.coalesceTimer = null
      flushTrack(tabId)
    }, coalesceMs)
  }

  function deferTrack(tabId: number, track: TabTrack): void {
    clearTrackTimer(track)
    track.deferred = true
    track.pendingChanges = null
    track.pendingReplace = null
    track.unindexedEdits = []
    snapshots.delete(tabId)
    worker?.postMessage({ type: "close", tabId })
    hub.notifyTab(tabId)
  }

  function openDocument(input: IndexedDocumentInput): void {
    if (disposed) return
    if (input.active) activeTabId = input.tabId
    const existingTrack = tracks.get(input.tabId)
    if (existingTrack) clearTrackTimer(existingTrack)

    const existingSnapshot = snapshots.get(input.tabId)
    let clearedSnapshot = false
    if (existingSnapshot && existingSnapshot.documentId !== input.documentId) {
      snapshots.delete(input.tabId)
      clearedSnapshot = true
    }

    const includeStats = input.includeStats !== false
    const deferred = input.doc.length > INDEX_EAGER_MAX_CHARS
    const track = createTabTrack(input, includeStats, deferred)
    tracks.set(input.tabId, track)

    if (deferred) {
      worker?.postMessage({ type: "close", tabId: input.tabId })
      hub.notifyTab(input.tabId)
      return
    }
    if (clearedSnapshot) hub.notifyTab(input.tabId)
    dispatchDocument(input.tabId, track, input.doc, input.active ?? input.tabId === activeTabId)
  }

  function applyChanges(input: ApplyIndexedChangesInput): void {
    if (disposed) return
    if (input.active) activeTabId = input.tabId
    const track = tracks.get(input.tabId)
    if (!track || track.documentId !== input.documentId) {
      const doc = input.readDoc?.()
      if (doc !== null && doc !== undefined) openDocument({ ...input, doc })
      return
    }

    track.version = input.version
    track.error = null
    track.reportedErrorVersion = -1
    if (input.includeStats !== undefined) track.includeStats = input.includeStats
    if (input.readDoc) track.readDoc = input.readDoc
    if (track.deferred) {
      if (input.changes.newLength <= INDEX_EAGER_MAX_CHARS) resyncTab(input.tabId)
      return
    }
    if (input.changes.newLength > INDEX_EAGER_MAX_CHARS) {
      deferTrack(input.tabId, track)
      return
    }
    track.unindexedEdits.push({ version: input.version, changes: input.changes })
    queueTrackChanges(track, input.changes)
    scheduleFlush(input.tabId, track)
  }

  function replaceDocument(input: IndexedDocumentInput): void {
    if (disposed) return
    if (input.active) activeTabId = input.tabId
    const track = tracks.get(input.tabId)
    if (!track || track.documentId !== input.documentId) {
      openDocument(input)
      return
    }
    track.version = input.version
    track.error = null
    track.reportedErrorVersion = -1
    if (input.includeStats !== undefined) track.includeStats = input.includeStats
    if (input.readDoc) track.readDoc = input.readDoc
    track.unindexedEdits = []
    if (track.deferred) {
      if (input.doc.length <= INDEX_EAGER_MAX_CHARS) resyncTab(input.tabId)
      return
    }
    if (input.doc.length > INDEX_EAGER_MAX_CHARS) {
      deferTrack(input.tabId, track)
      return
    }
    track.pendingChanges = null
    track.pendingReplace = input.doc
    scheduleFlush(input.tabId, track)
  }

  function setIncludeStats(tabId: number, includeStats: boolean): void {
    if (disposed) return
    const track = tracks.get(tabId)
    if (!track || track.includeStats === includeStats) return
    track.includeStats = includeStats
    if (track.deferred || track.pendingChanges !== null || track.pendingReplace !== null) return
    if (!worker) {
      resyncTab(tabId)
      return
    }
    worker.postMessage({
      type: "setIncludeStats",
      tabId,
      documentId: track.documentId,
      version: track.version,
      includeStats,
      priority: tabId === activeTabId,
    })
  }

  function setMarkdownSyntax(nextOptions: MarkdownSyntaxOptions): void {
    const next = toMarkdownSyntax(nextOptions)
    if (sameMarkdownSyntax(markdownSyntax, next)) return
    markdownSyntax = next
    if (disposed) return
    worker?.postMessage({ type: "setMarkdownSyntax", markdownSyntax: next })
  }

  function ensureIndexed(tabId: number): void {
    if (disposed) return
    const track = tracks.get(tabId)
    if (!track?.deferred) return
    resyncTab(tabId)
  }

  function retryTab(tabId: number): void {
    if (disposed) return
    const track = tracks.get(tabId)
    if (!track) return
    track.error = null
    track.resyncedVersion = -1
    track.resyncAttempts = 0
    track.fallbackRetriedVersion = -1
    track.reportedErrorVersion = -1
    hub.notifyTab(tabId)
    resyncTab(tabId)
  }

  function mapSnapshotPosition(tabId: number, pos: number): number | null {
    const indexed = snapshots.get(tabId)
    const track = tracks.get(tabId)
    if (!indexed || !track || indexed.documentId !== track.documentId) return null
    if (indexed.version === track.version) return pos
    return mapPositionThroughEdits(
      pos,
      indexed.version,
      indexed.snapshot.docLength,
      track.unindexedEdits,
      track.readDoc?.()?.length,
    )
  }

  function setActiveTab(tabId: number): void {
    activeTabId = tabId
    if (disposed) return
    const track = tracks.get(tabId)
    if (!track || track.deferred) return
    if (track.pendingChanges !== null || track.pendingReplace !== null) {
      flushTrack(tabId)
      return
    }
    const existing = snapshots.get(tabId)
    if (!existing || existing.documentId !== track.documentId || existing.version < track.version) {
      resyncTab(tabId)
      return
    }
    worker?.postMessage({
      type: "prioritize",
      tabId,
      documentId: track.documentId,
      version: track.version,
    })
  }

  function closeTab(tabId: number): void {
    const track = tracks.get(tabId)
    if (track) clearTrackTimer(track)
    tracks.delete(tabId)
    const removed = snapshots.delete(tabId)
    if (activeTabId === tabId) activeTabId = null
    worker?.postMessage({ type: "close", tabId })
    if (removed) hub.notifyTab(tabId)
  }

  return {
    openDocument,
    applyChanges,
    replaceDocument,
    setIncludeStats,
    setMarkdownSyntax,
    ensureIndexed,
    retryTab,
    setActiveTab,
    closeTab,
    hasDocument: (tabId, documentId) => tracks.get(tabId)?.documentId === documentId,
    isDeferred: tabId => tracks.get(tabId)?.deferred === true,
    getError: tabId => tracks.get(tabId)?.error ?? null,
    mapSnapshotPosition,
    getSnapshot: tabId => snapshots.get(tabId) ?? null,
    subscribe: hub.subscribe,
    subscribeTab: hub.subscribeTab,
    onReferencesReady: hub.onReferencesReady,
    dispose: () => {
      disposed = true
      for (const track of tracks.values()) clearTrackTimer(track)
      terminateWorker()
    },
    reset: () => {
      if (!disposed) return
      disposed = false
      if (activeTabId !== null && !tracks.get(activeTabId)?.deferred) resyncTab(activeTabId)
    },
  }
}
