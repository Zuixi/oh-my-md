import type { ChangeSet, Text } from "@codemirror/state"
import {
  sameDocumentStats,
  sameOutlineHeadings,
  type DocumentIndexSnapshot,
  type MarkdownSyntaxOptions,
  type ReferenceDefinition,
} from "@omd/engine"
import {
  createInProcessIndexWorker,
  type DocumentIndexWorkerLike,
} from "./documentIndexFallback"

export const INDEX_SYNC_CHUNK_CHARS = 512 * 1024

export type DocumentIndexWorkerFactory = () => DocumentIndexWorkerLike

export interface IndexedTabSnapshot {
  readonly tabId: number
  readonly documentId: number
  readonly version: number
  readonly snapshot: DocumentIndexSnapshot
}

export interface ReferencesReadyEvent {
  readonly tabId: number
  readonly documentId: number
  readonly version: number
  readonly docLength: number
  readonly references: readonly ReferenceDefinition[]
}

export interface IndexedDocumentInput {
  readonly tabId: number
  readonly documentId: number
  readonly version: number
  readonly doc: Text | string
  readonly active?: boolean
  readonly includeStats?: boolean
  readonly readDoc?: () => Text | string | null
}

export interface ApplyIndexedChangesInput {
  readonly tabId: number
  readonly documentId: number
  readonly version: number
  readonly changes: ChangeSet
  readonly active?: boolean
  readonly includeStats?: boolean
  readonly readDoc?: () => Text | string | null
}

export interface DocumentIndexErrorEvent {
  readonly tabId: number
  readonly documentId: number
  readonly version: number
  readonly message: string
}

export interface DocumentIndexClient {
  readonly openDocument: (input: IndexedDocumentInput) => void
  readonly applyChanges: (input: ApplyIndexedChangesInput) => void
  readonly replaceDocument: (input: IndexedDocumentInput) => void
  readonly setIncludeStats: (tabId: number, includeStats: boolean) => void
  readonly setMarkdownSyntax: (options: MarkdownSyntaxOptions) => void
  readonly ensureIndexed: (tabId: number) => void
  readonly retryTab: (tabId: number) => void
  readonly setActiveTab: (tabId: number) => void
  readonly closeTab: (tabId: number) => void
  readonly hasDocument: (tabId: number, documentId: number) => boolean
  readonly isDeferred: (tabId: number) => boolean
  readonly getError: (tabId: number) => string | null
  readonly mapSnapshotPosition: (tabId: number, pos: number) => number | null
  readonly getSnapshot: (tabId: number) => IndexedTabSnapshot | null
  readonly subscribe: (listener: () => void) => () => void
  readonly subscribeTab: (tabId: number, listener: () => void) => () => void
  readonly onReferencesReady: (listener: (event: ReferencesReadyEvent) => void) => () => void
  readonly dispose: () => void
  readonly reset: () => void
}

export interface TabTrack {
  documentId: number
  version: number
  includeStats: boolean
  deferred: boolean
  error: string | null
  readDoc?: () => Text | string | null
  pendingChanges: ChangeSet | null
  pendingReplace: Text | string | null
  unindexedEdits: UnindexedEdit[]
  coalesceTimer: ReturnType<typeof setTimeout> | null
  lastPublishedRefs: readonly ReferenceDefinition[] | null
  resyncedVersion: number
  resyncAttempts: number
  fallbackRetriedVersion: number
  reportedErrorVersion: number
}

export function createTabTrack(
  input: IndexedDocumentInput,
  includeStats: boolean,
  deferred: boolean,
): TabTrack {
  return {
    documentId: input.documentId,
    version: input.version,
    includeStats,
    deferred,
    error: null,
    readDoc: input.readDoc,
    pendingChanges: null,
    pendingReplace: null,
    unindexedEdits: [],
    coalesceTimer: null,
    lastPublishedRefs: null,
    resyncedVersion: -1,
    resyncAttempts: 0,
    fallbackRetriedVersion: -1,
    reportedErrorVersion: -1,
  }
}

export function clearTrackTimer(track: TabTrack): void {
  if (track.coalesceTimer !== null) {
    clearTimeout(track.coalesceTimer)
    track.coalesceTimer = null
  }
}

export function queueTrackChanges(track: TabTrack, changes: ChangeSet): void {
  if (track.pendingReplace !== null) {
    const doc = track.readDoc?.()
    if (doc !== null && doc !== undefined) track.pendingReplace = doc
    return
  }
  if (track.pendingChanges === null) {
    track.pendingChanges = changes
    return
  }
  if (track.pendingChanges.newLength === changes.length) {
    track.pendingChanges = track.pendingChanges.compose(changes)
    return
  }
  track.pendingChanges = null
  const doc = track.readDoc?.()
  if (doc !== null && doc !== undefined) track.pendingReplace = doc
}

export interface IndexSubscriptionHub {
  readonly notifyTab: (tabId: number) => void
  readonly notifyReferences: (event: ReferencesReadyEvent) => void
  readonly subscribe: (listener: () => void) => () => void
  readonly subscribeTab: (tabId: number, listener: () => void) => () => void
  readonly onReferencesReady: (listener: (event: ReferencesReadyEvent) => void) => () => void
}

export function createIndexSubscriptionHub(): IndexSubscriptionHub {
  const listeners = new Set<() => void>()
  const tabListeners = new Map<number, Set<() => void>>()
  const referenceListeners = new Set<(event: ReferencesReadyEvent) => void>()

  return {
    notifyTab: tabId => {
      for (const listener of [...listeners]) listener()
      const scoped = tabListeners.get(tabId)
      if (!scoped) return
      for (const listener of [...scoped]) listener()
    },
    notifyReferences: event => {
      for (const listener of [...referenceListeners]) listener(event)
    },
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
  }
}

export function recordResyncAttempt(track: TabTrack, maxAttempts: number): boolean {
  if (track.resyncedVersion === track.version) {
    if (track.resyncAttempts >= maxAttempts) return false
    track.resyncAttempts += 1
    return true
  }
  track.resyncedVersion = track.version
  track.resyncAttempts = 1
  return true
}

export function createDefaultIndexWorker(): DocumentIndexWorkerLike {
  if (typeof Worker !== "function") return createInProcessIndexWorker()
  try {
    // Vite requires a static `new Worker(new URL(..., import.meta.url), { type: "module" })` call.
    return new Worker(new URL("./documentIndex.worker.ts", import.meta.url), {
      type: "module",
    }) as unknown as DocumentIndexWorkerLike
  } catch {
    return createInProcessIndexWorker()
  }
}

export function sameReferences(
  a: readonly ReferenceDefinition[] | null,
  b: readonly ReferenceDefinition[],
): boolean {
  if (a === null) return b.length === 0
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i += 1) {
    const left = a[i]
    const right = b[i]
    if (
      left.from !== right.from
      || left.to !== right.to
      || left.label !== right.label
      || left.href !== right.href
      || left.title !== right.title
    ) {
      return false
    }
  }
  return true
}

export function stabilizeSnapshot(
  previous: DocumentIndexSnapshot | undefined,
  incoming: DocumentIndexSnapshot,
): DocumentIndexSnapshot {
  if (!previous) return incoming
  return {
    ...incoming,
    headings: sameOutlineHeadings(previous.headings, incoming.headings)
      ? previous.headings
      : incoming.headings,
    stats: sameDocumentStats(previous.stats, incoming.stats)
      ? previous.stats
      : incoming.stats,
    references: sameReferences(previous.references, incoming.references)
      ? previous.references
      : incoming.references,
  }
}

export interface UnindexedEdit {
  readonly version: number
  readonly changes: ChangeSet
}

export function mapPositionThroughEdits(
  pos: number,
  snapshotVersion: number,
  snapshotDocLength: number,
  edits: readonly UnindexedEdit[],
  expectedFinalLength?: number,
): number | null {
  let mapped = pos
  let expectedLength = snapshotDocLength
  for (const edit of edits) {
    if (edit.version <= snapshotVersion) continue
    if (edit.changes.length !== expectedLength) return null
    mapped = edit.changes.mapPos(mapped, 1)
    expectedLength = edit.changes.newLength
  }
  if (expectedFinalLength !== undefined && expectedLength !== expectedFinalLength) return null
  return mapped
}

export function postOpenDocument(
  target: DocumentIndexWorkerLike,
  tabId: number,
  documentId: number,
  version: number,
  doc: Text | string,
  priority: boolean,
  includeStats: boolean,
): void {
  const length = doc.length
  if (length <= INDEX_SYNC_CHUNK_CHARS) {
    target.postMessage({
      type: "open",
      tabId,
      documentId,
      version,
      text: typeof doc === "string" ? doc : doc.toString(),
      priority,
      includeStats,
    })
    return
  }
  target.postMessage({ type: "openStart", tabId, documentId, version, priority, includeStats })
  for (let from = 0; from < length; from += INDEX_SYNC_CHUNK_CHARS) {
    const to = Math.min(length, from + INDEX_SYNC_CHUNK_CHARS)
    target.postMessage({
      type: "openChunk",
      tabId,
      documentId,
      chunk: typeof doc === "string" ? doc.slice(from, to) : doc.sliceString(from, to),
    })
  }
  target.postMessage({ type: "openEnd", tabId, documentId, version, priority })
}
