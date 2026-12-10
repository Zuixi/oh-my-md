import { EMPTY_DOCUMENT_INDEX_SNAPSHOT } from "@omd/engine"
import {
  createInProcessIndexWorker,
  type DocumentIndexWorkerLike,
} from "./documentIndexFallback"
import type { DocumentIndexWorkerResponse } from "./documentIndexProtocol"
import {
  createDefaultIndexWorker,
  createTabTrack,
  mapPositionThroughEdits,
  postOpenDocument,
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

export function createDocumentIndexClient(options?: {
  readonly createWorker?: DocumentIndexWorkerFactory
  readonly coalesceMs?: number
  readonly onError?: (event: DocumentIndexErrorEvent) => void
}): DocumentIndexClient {
  const createWorker = options?.createWorker ?? createDefaultIndexWorker
  const coalesceMs = options?.coalesceMs ?? INDEX_CHANGE_COALESCE_MS
  const onError = options?.onError ?? (event => {
    getGlobalLogger().warn(
      "document-index",
      `index failed tab=${event.tabId} document=${event.documentId} version=${event.version}: ${event.message}`,
    )
  })

  const listeners = new Set<() => void>()
  const tabListeners = new Map<number, Set<() => void>>()
  const referenceListeners = new Set<(event: ReferencesReadyEvent) => void>()
  const snapshots = new Map<number, IndexedTabSnapshot>()
  const tracks = new Map<number, TabTrack>()
  let worker: DocumentIndexWorkerLike | null = null
  let activeTabId: number | null = null
  let workerRestarts = 0
  let fallbackMode = false
  let disposed = false

  function notifyTab(tabId: number): void {
    for (const listener of [...listeners]) listener()
    const scoped = tabListeners.get(tabId)
    if (!scoped) return
    for (const listener of [...scoped]) listener()
  }

  function notifyReferences(event: ReferencesReadyEvent): void {
    for (const listener of [...referenceListeners]) listener(event)
  }

  function clearCoalesceTimer(track: TabTrack): void {
    if (track.coalesceTimer !== null) {
      clearTimeout(track.coalesceTimer)
      track.coalesceTimer = null
    }
  }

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
    notifyTab(tabId)
    if (!sameReferences(track.lastPublishedRefs, EMPTY_DOCUMENT_INDEX_SNAPSHOT.references)) {
      track.lastPublishedRefs = EMPTY_DOCUMENT_INDEX_SNAPSHOT.references
      notifyReferences({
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
    clearCoalesceTimer(track)
    track.pendingChanges = null
    track.pendingReplace = null
    track.deferred = false
    return dispatchDocument(tabId, track, doc, tabId === activeTabId)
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
      onError({
        tabId: response.tabId,
        documentId: response.documentId,
        version: response.version,
        message: response.message,
      })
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
      if (track.error !== response.message) {
        track.error = response.message
        notifyTab(response.tabId)
      }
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
    track.unindexedEdits = track.unindexedEdits.filter(edit => edit.version > response.version)
    snapshots.set(response.tabId, {
      tabId: response.tabId,
      documentId: response.documentId,
      version: response.version,
      snapshot: stabilized,
    })
    notifyTab(response.tabId)
    if (response.version === track.version && !sameReferences(track.lastPublishedRefs, stabilized.references)) {
      track.lastPublishedRefs = stabilized.references
      notifyReferences({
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
    const created = fallbackMode ? createInProcessIndexWorker() : createWorker()
    created.onmessage = event => { handleResponse(event.data) }
    created.onerror = () => {
      if (worker !== created) return
      terminateWorker()
      workerRestarts += 1
      if (workerRestarts > MAX_WORKER_RESTARTS) fallbackMode = true
      if (activeTabId !== null && !tracks.get(activeTabId)?.deferred) resyncTab(activeTabId)
    }
    worker = created
    return worker
  }

  function flushTrack(tabId: number): void {
    const track = tracks.get(tabId)
    if (!track || track.deferred) return
    clearCoalesceTimer(track)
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
    clearCoalesceTimer(track)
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
    clearCoalesceTimer(track)
    track.deferred = true
    track.pendingChanges = null
    track.pendingReplace = null
    track.unindexedEdits = []
    snapshots.delete(tabId)
    worker?.postMessage({ type: "close", tabId })
    notifyTab(tabId)
  }

  function openDocument(input: IndexedDocumentInput): void {
    if (disposed) return
    if (input.active) activeTabId = input.tabId
    const existingTrack = tracks.get(input.tabId)
    if (existingTrack) clearCoalesceTimer(existingTrack)

    const existingSnapshot = snapshots.get(input.tabId)
    if (existingSnapshot && existingSnapshot.documentId !== input.documentId) {
      snapshots.delete(input.tabId)
      notifyTab(input.tabId)
    }

    const includeStats = input.includeStats !== false
    const deferred = input.doc.length > INDEX_EAGER_MAX_CHARS
    const track = createTabTrack(input, includeStats, deferred)
    tracks.set(input.tabId, track)

    if (deferred) {
      worker?.postMessage({ type: "close", tabId: input.tabId })
      return
    }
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
    if (track.pendingReplace !== null) {
      const doc = track.readDoc?.()
      if (doc !== null && doc !== undefined) track.pendingReplace = doc
      scheduleFlush(input.tabId, track)
      return
    }
    if (track.pendingChanges === null) {
      track.pendingChanges = input.changes
    } else if (track.pendingChanges.newLength === input.changes.length) {
      track.pendingChanges = track.pendingChanges.compose(input.changes)
    } else {
      track.pendingChanges = null
      const doc = track.readDoc?.()
      if (doc !== null && doc !== undefined) track.pendingReplace = doc
    }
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
    notifyTab(tabId)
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
    if (track) clearCoalesceTimer(track)
    tracks.delete(tabId)
    const removed = snapshots.delete(tabId)
    if (activeTabId === tabId) activeTabId = null
    worker?.postMessage({ type: "close", tabId })
    if (removed) notifyTab(tabId)
  }

  return {
    openDocument,
    applyChanges,
    replaceDocument,
    setIncludeStats,
    ensureIndexed,
    retryTab,
    setActiveTab,
    closeTab,
    hasDocument: (tabId, documentId) => tracks.get(tabId)?.documentId === documentId,
    isDeferred: tabId => tracks.get(tabId)?.deferred === true,
    getError: tabId => tracks.get(tabId)?.error ?? null,
    mapSnapshotPosition,
    getSnapshot: tabId => snapshots.get(tabId) ?? null,
    subscribe: listener => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    subscribeTab: (tabId, listener) => {
      let set = tabListeners.get(tabId)
      if (!set) {
        set = new Set()
        tabListeners.set(tabId, set)
      }
      set.add(listener)
      return () => {
        set?.delete(listener)
        if (set?.size === 0) tabListeners.delete(tabId)
      }
    },
    onReferencesReady: listener => {
      referenceListeners.add(listener)
      return () => { referenceListeners.delete(listener) }
    },
    dispose: () => {
      disposed = true
      for (const track of tracks.values()) clearCoalesceTimer(track)
      terminateWorker()
    },
    reset: () => {
      if (!disposed) return
      disposed = false
      if (activeTabId !== null && !tracks.get(activeTabId)?.deferred) resyncTab(activeTabId)
    },
  }
}
