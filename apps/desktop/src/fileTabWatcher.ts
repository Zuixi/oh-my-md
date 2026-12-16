import type { DiskSnapshot, ExpectedDocumentVersion } from "./desktopServices"
import { divergenceFromSnapshot, watcherIntent } from "./documentSaveCoordinator"
import {
  applyDivergence,
  isFreshObservation,
  tabSaveState,
  updateTabSaveState,
  type DiskDivergence,
  type SaveStateByTab,
} from "./documentSaveState"
import { sessionContentLoaded, sessionDirty, sessionPath, type EditorSession } from "./session"
import type { Workspace } from "./workspace"

const TAB_PROBE_CONCURRENCY = 8

export interface FileTabWatcherHost {
  readonly getWorkspace: () => Workspace
  readonly getContents: (tabId: number) => string
  readonly getSaveStates: () => SaveStateByTab
  readonly setSaveStates: (next: SaveStateByTab) => void
  readonly readDocumentVersion: (path: string) => Promise<ExpectedDocumentVersion>
  readonly readDocument: (path: string) => Promise<DiskSnapshot>
  readonly logReadFailed: (error: unknown, tab: EditorSession, stage: "version" | "contents") => void
  readonly logReadRecovered?: (tab: EditorSession) => void
}

interface PendingDivergence {
  readonly tabId: number
  readonly key: string
  readonly generation: number
  readonly divergence: Exclude<DiskDivergence, { kind: "none" }>
}

async function mapConcurrent<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T) => Promise<R>,
): Promise<R[]> {
  if (items.length === 0) return []
  const results = new Array<R>(items.length)
  let cursor = 0
  const workers = Math.min(concurrency, items.length)
  await Promise.all(Array.from({ length: workers }, async () => {
    while (cursor < items.length) {
      const index = cursor
      cursor += 1
      results[index] = await worker(items[index]!)
    }
  }))
  return results
}

export function createFileTabWatcher(
  host: FileTabWatcherHost,
  unreadable = new Map<number, string>(),
): () => Promise<void> {
  const isTabCurrent = (tabId: number, key: string, generation: number): boolean =>
    host.getWorkspace().tabs.some(item => item.id === tabId && documentKey(item) === key)
    && isFreshObservation(tabSaveState(host.getSaveStates(), tabId), generation)

  const probeTab = async (tab: EditorSession): Promise<PendingDivergence | null> => {
    const path = sessionPath(tab)
    if (!path || !sessionContentLoaded(tab)) return null
    const key = documentKey(tab)
    const generation = tabSaveState(host.getSaveStates(), tab.id).ioGeneration
    const current = () => isTabCurrent(tab.id, key, generation)
    if (!current()) return null

    const failed = (error: unknown, stage: "version" | "contents") => {
      if (!current() || unreadable.has(tab.id)) return
      unreadable.set(tab.id, key)
      host.logReadFailed(error, tab, stage)
    }
    const recovered = () => {
      if (unreadable.delete(tab.id)) host.logReadRecovered?.(tab)
    }

    let probe: ExpectedDocumentVersion
    try {
      probe = await host.readDocumentVersion(path)
    } catch (error) {
      failed(error, "version")
      return null
    }
    if (!current()) return null
    const intent = watcherIntent(tab, probe)
    if (intent.kind === "ignore") {
      recovered()
      return null
    }
    const contents = host.getContents(tab.id)
    if (intent.kind === "deleted" || intent.kind === "pathChanged") {
      recovered()
      return {
        tabId: tab.id,
        key,
        generation,
        divergence: {
          kind: intent.kind === "deleted" ? "deletedExternally" : "pathChanged",
          localSnapshot: contents,
        },
      }
    }
    let disk: DiskSnapshot
    try {
      disk = await host.readDocument(path)
    } catch (error) {
      failed(error, "contents")
      return null
    }
    if (!current()) return null
    recovered()
    if (disk.kind !== "existing") return null
    const latestContents = host.getContents(tab.id)
    return {
      tabId: tab.id,
      key,
      generation,
      divergence: divergenceFromSnapshot(disk, sessionDirty(tab, latestContents), latestContents),
    }
  }

  // One outage per document, not consecutive-message deduplication. The host
  // may retain this map across bridge rebuilds; prune closed identities here.
  return async () => {
    const tabs = host.getWorkspace().tabs
    for (const [id, identity] of unreadable) {
      if (!tabs.some(tab => tab.id === id && identity === documentKey(tab))) unreadable.delete(id)
    }
    const updates = await mapConcurrent(tabs, TAB_PROBE_CONCURRENCY, probeTab)
    let nextStates = host.getSaveStates()
    let changed = false
    for (const update of updates) {
      if (!update) continue
      if (!isTabCurrent(update.tabId, update.key, update.generation)) continue
      nextStates = updateTabSaveState(
        nextStates,
        update.tabId,
        applyDivergence(tabSaveState(nextStates, update.tabId), update.divergence),
      )
      changed = true
    }
    if (changed) host.setSaveStates(nextStates)
  }
}

function documentKey(tab: EditorSession): string {
  return `${tab.documentId}:${sessionPath(tab) ?? ""}`
}
