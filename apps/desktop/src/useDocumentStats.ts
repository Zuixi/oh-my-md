import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react"
import { documentStats } from "@omd/engine"
import { useStatsEpoch, useWorkspace, type DocumentStore } from "./documentStore"

/** `documentStats` scans the whole document; keep it off the per-keystroke path. */
export const STATS_DEBOUNCE_MS = 250

const NOOP_UNSUBSCRIBE = (): void => {}

export interface DocumentStatsSnapshot {
  readonly words: number
  readonly chars: number
}

export interface DocumentStatsController {
  /** null = suppressed (safe-mode tab) until `requestStats` is invoked. */
  readonly stats: DocumentStatsSnapshot | null
  readonly requestStats: () => void
}

/**
 * Word/character counts for the active tab.
 *
 * The subscription lives here, not in `App`: a materialized keystroke re-renders
 * only the component that shows the numbers. Line counts never come from here —
 * those read the CodeMirror rope directly (a full-text split is forbidden).
 */
export function useDocumentStats(input: {
  readonly store: DocumentStore
  /**
   * Over-scale (safe-mode) tabs only count on demand, so an idle status bar
   * cannot drag a 50MB document back into a full scan.
   */
  readonly isSafeMode: () => boolean
}): DocumentStatsController {
  const workspace = useWorkspace(input.store)
  const statsEpoch = useStatsEpoch(input.store)
  const [requested, setRequested] = useState<{ readonly tabId: number; readonly epoch: number } | null>(null)
  const statsRequested = requested !== null
    && requested.tabId === workspace.activeId
    && requested.epoch === statsEpoch

  // A tab switch, scale-tier flip, or whole-document reload retires an on-demand
  // count so the number asked for on one document cannot bleed into another.
  useEffect(() => { setRequested(null) }, [workspace.activeId, statsEpoch])

  const safeMode = input.isSafeMode()
  const enabled = !safeMode || statsRequested

  const subscribeDoc = useCallback(
    (listener: () => void) => (enabled ? input.store.subscribeState(listener) : NOOP_UNSUBSCRIBE),
    [input.store, enabled],
  )
  const getDocSnapshot = useCallback(
    () => (enabled ? input.store.getTabDoc(input.store.getWorkspace().activeId) : ""),
    [input.store, enabled],
  )
  const doc = useSyncExternalStore(subscribeDoc, getDocSnapshot, getDocSnapshot)
  const [deferredDoc, setDeferredDoc] = useState(doc)

  useEffect(() => {
    if (!enabled) return
    const timer = window.setTimeout(() => setDeferredDoc(doc), STATS_DEBOUNCE_MS)
    return () => window.clearTimeout(timer)
  }, [doc, enabled])

  const stats = useMemo(
    () => (!enabled ? null : documentStats(deferredDoc)),
    [deferredDoc, enabled],
  )

  const requestStats = useCallback(() => {
    const activeId = input.store.getWorkspace().activeId
    setDeferredDoc(input.store.getTabDoc(activeId))
    setRequested({ tabId: activeId, epoch: input.store.getStatsEpoch() })
  }, [input.store])

  return { stats, requestStats }
}
