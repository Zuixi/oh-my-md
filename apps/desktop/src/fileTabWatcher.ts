import type { DiskSnapshot, ExistingDiskSnapshot, ExpectedDocumentVersion } from "./desktopServices"
import { watcherIntent } from "./documentSaveCoordinator"
import {
  applyDivergence,
  clearDivergence,
  isFreshObservation,
  tabSaveState,
  updateTabSaveState,
  type SaveStateByTab,
} from "./documentSaveState"
import { sessionContentLoaded, sessionPath, sessionUnanchoredBase, type EditorSession } from "./session"
import type { Workspace } from "./workspace"

const TAB_PROBE_CONCURRENCY = 8

export interface FileTabWatcherHost {
  readonly getWorkspace: () => Workspace
  readonly getContents: (tabId: number) => string
  readonly getSaveStates: () => SaveStateByTab
  readonly setSaveStates: (next: SaveStateByTab) => void
  readonly readDocumentVersion: (path: string) => Promise<ExpectedDocumentVersion>
  readonly readDocument: (path: string) => Promise<DiskSnapshot>
  readonly reconcile: (tabId: number, disk: ExistingDiskSnapshot) => void
  readonly logReadFailed: (error: unknown, tab: EditorSession, stage: "version" | "contents") => void
  readonly logReadRecovered?: (tab: EditorSession) => void
}

type PendingProbeOutcome =
  | {
      readonly kind: "deletedExternally" | "pathChanged" | "healed"
      readonly tabId: number
      readonly key: string
      readonly generation: number
    }
  | {
      readonly kind: "diskChanged"
      readonly tabId: number
      readonly key: string
      readonly generation: number
      readonly disk: Extract<DiskSnapshot, { kind: "existing" }>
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

  const probeTab = async (tab: EditorSession): Promise<PendingProbeOutcome | null> => {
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
    const currentSaveState = tabSaveState(host.getSaveStates(), tab.id)
    if (intent.kind === "ignore") {
      recovered()
      if (currentSaveState.divergence.kind !== "none" && sessionUnanchoredBase(tab) === null) {
        return { kind: "healed", tabId: tab.id, key, generation }
      }
      return null
    }
    if (intent.kind === "deleted" || intent.kind === "pathChanged") {
      recovered()
      return {
        kind: intent.kind === "deleted" ? "deletedExternally" : "pathChanged",
        tabId: tab.id,
        key,
        generation,
      }
    }
    if (
      probe.kind === "existing"
      && currentSaveState.divergence.kind === "contentConflict"
      && currentSaveState.divergence.disk.version.fingerprint === probe.version.fingerprint
      && currentSaveState.divergence.disk.version.resolvedPath === probe.version.resolvedPath
    ) {
      recovered()
      if (sessionUnanchoredBase(tab) !== null) return null
      return {
        kind: "diskChanged",
        tabId: tab.id,
        key,
        generation,
        disk: { kind: "existing", ...currentSaveState.divergence.disk },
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
    return {
      kind: "diskChanged",
      tabId: tab.id,
      key,
      generation,
      disk,
    }
  }

  return async () => {
    const tabs = host.getWorkspace().tabs
    for (const [id, identity] of unreadable) {
      if (!tabs.some(tab => tab.id === id && identity === documentKey(tab))) unreadable.delete(id)
    }
    const outcomes = await mapConcurrent(tabs, TAB_PROBE_CONCURRENCY, probeTab)
    let nextStates = host.getSaveStates()
    let changed = false
    const diskChanges: Extract<PendingProbeOutcome, { kind: "diskChanged" }>[] = []
    for (const outcome of outcomes) {
      if (!outcome) continue
      const currentTab = host.getWorkspace().tabs.find(
        item => item.id === outcome.tabId && documentKey(item) === outcome.key,
      )
      if (!currentTab) continue
      if (!isFreshObservation(tabSaveState(nextStates, outcome.tabId), outcome.generation)) continue
      if (outcome.kind === "diskChanged") {
        diskChanges.push(outcome)
        continue
      }
      if (outcome.kind === "healed") {
        nextStates = updateTabSaveState(
          nextStates,
          outcome.tabId,
          clearDivergence(tabSaveState(nextStates, outcome.tabId)),
        )
        changed = true
        continue
      }
      nextStates = updateTabSaveState(
        nextStates,
        outcome.tabId,
        applyDivergence(tabSaveState(nextStates, outcome.tabId), {
          kind: outcome.kind,
          localSnapshot: host.getContents(outcome.tabId),
        }),
      )
      changed = true
    }
    if (changed) host.setSaveStates(nextStates)
    for (const outcome of diskChanges) {
      if (isTabCurrent(outcome.tabId, outcome.key, outcome.generation)) host.reconcile(outcome.tabId, outcome.disk)
    }
  }
}

function documentKey(tab: EditorSession): string {
  return `${tab.documentId}:${sessionPath(tab) ?? ""}`
}
