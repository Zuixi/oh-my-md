import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react"
import { documentStats } from "@omd/engine"
import type { DocumentIndexClient } from "./documentIndexClient"
import { useStatsEpoch, useWorkspace, type DocumentStore } from "./documentStore"

export const STATS_DEBOUNCE_MS = 250

const NOOP_UNSUBSCRIBE = (): void => {}

export interface DocumentStatsSnapshot {
  readonly words: number
  readonly chars: number
}

export interface DocumentStatsController {
  readonly stats: DocumentStatsSnapshot | null
  readonly canRequestStats: boolean
  readonly requestStats: () => void
}

export function useDocumentStats(input: {
  readonly store: DocumentStore
  readonly isSafeMode: () => boolean
  readonly documentIndex?: DocumentIndexClient
}): DocumentStatsController {
  const { store, documentIndex } = input
  const workspace = useWorkspace(store)
  const statsEpoch = useStatsEpoch(store)
  const active = store.getActiveSession()
  const [requested, setRequested] = useState<{
    readonly tabId: number
    readonly documentId: number
    readonly epoch: number
    readonly snapshot: DocumentStatsSnapshot | null
  } | null>(null)
  const statsRequested = requested !== null
    && requested.tabId === active.id
    && requested.documentId === active.documentId
    && requested.epoch === statsEpoch

  useEffect(() => { setRequested(null) }, [active.id, active.documentId, statsEpoch])

  const safeMode = input.isSafeMode()
  const useIndexedPath = documentIndex !== undefined
  const enabled = !safeMode || statsRequested

  const subscribeIndex = useCallback(
    (listener: () => void) => (
      useIndexedPath && !safeMode
        ? documentIndex.subscribeTab(workspace.activeId, listener)
        : NOOP_UNSUBSCRIBE
    ),
    [documentIndex, useIndexedPath, safeMode, workspace.activeId],
  )
  const getIndexedSnapshot = useCallback((): DocumentStatsSnapshot | null => {
    if (!useIndexedPath || safeMode) return null
    const active = store.getActiveSession()
    const indexed = documentIndex.getSnapshot(active.id)
    if (indexed && indexed.documentId === active.documentId) return indexed.snapshot.stats
    return null
  }, [documentIndex, store, useIndexedPath, safeMode])
  const indexedStats = useSyncExternalStore(subscribeIndex, getIndexedSnapshot, getIndexedSnapshot)

  const subscribeDoc = useCallback(
    (listener: () => void) => (!useIndexedPath && enabled ? store.subscribeState(listener) : NOOP_UNSUBSCRIBE),
    [store, useIndexedPath, enabled],
  )
  const getDocSnapshot = useCallback(
    () => (!useIndexedPath && enabled ? store.getTabDoc(store.getWorkspace().activeId) : ""),
    [store, useIndexedPath, enabled],
  )
  const doc = useSyncExternalStore(subscribeDoc, getDocSnapshot, getDocSnapshot)
  const [deferredDoc, setDeferredDoc] = useState(doc)

  useEffect(() => {
    if (useIndexedPath || !enabled) return
    const timer = window.setTimeout(() => setDeferredDoc(doc), STATS_DEBOUNCE_MS)
    return () => window.clearTimeout(timer)
  }, [doc, useIndexedPath, enabled])

  const legacyStats = useMemo(
    () => (useIndexedPath || !enabled ? null : documentStats(deferredDoc)),
    [deferredDoc, useIndexedPath, enabled],
  )

  const requestStats = useCallback(() => {
    const current = store.getActiveSession()
    if (useIndexedPath) {
      if (!safeMode) documentIndex.ensureIndexed(current.id)
      const snapshot = documentStats(store.getTabDoc(current.id))
      setRequested({
        tabId: current.id,
        documentId: current.documentId,
        epoch: store.getStatsEpoch(),
        snapshot,
      })
      return
    }
    setDeferredDoc(store.getTabDoc(current.id))
    setRequested({
      tabId: current.id,
      documentId: current.documentId,
      epoch: store.getStatsEpoch(),
      snapshot: null,
    })
  }, [store, documentIndex, useIndexedPath, safeMode])

  if (useIndexedPath) {
    const resolvedStats = safeMode
      ? (statsRequested ? requested.snapshot : null)
      : (indexedStats ?? (statsRequested ? requested.snapshot : null))
    const canRequestStats = resolvedStats === null && (
      safeMode || documentIndex.isDeferred(workspace.activeId)
    )
    return { stats: resolvedStats, canRequestStats, requestStats }
  }
  return {
    stats: legacyStats,
    canRequestStats: legacyStats === null && safeMode,
    requestStats,
  }
}
