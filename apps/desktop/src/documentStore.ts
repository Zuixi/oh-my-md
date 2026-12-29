import { useCallback, useSyncExternalStore } from "react"
import type { NormalizationByTab } from "./normalizationState"
import type { MergeReview } from "./externalSync"
import { sessionDirty, sessionSavedContents } from "./session"
import type { EditorSession } from "./session"
import { activeSession, createWorkspace, type Workspace } from "./workspace"
import type { SaveStateByTab } from "./documentSaveState"

export interface DocumentStore {
  readonly subscribe: (listener: () => void) => () => void
  readonly subscribeState: (listener: () => void) => () => void
  readonly getWorkspace: () => Workspace
  readonly setWorkspace: (next: Workspace) => void
  readonly setWorkspaceAndTabDoc?: (next: Workspace, tabId: number, text: string) => void
  readonly getActiveSession: () => EditorSession
  readonly getTabDoc: (tabId: number) => string
  readonly setTabDoc: (tabId: number, text: string) => void
  readonly deleteTabDoc: (tabId: number) => void
  readonly docs: () => ReadonlyMap<number, string>
  readonly getDocVersion: (tabId: number) => number
  readonly bumpDocVersion: (tabId: number) => void
  readonly setDocVersion: (tabId: number, version: number) => void
  readonly deleteDocVersion: (tabId: number) => void
  readonly getDirtyTabIds: () => readonly number[]
  readonly isTabDirty: (tabId: number) => boolean
  readonly getSaveStateByTab: () => SaveStateByTab
  readonly setSaveStateByTab: (next: SaveStateByTab) => void
  readonly getNormalizationByTab: () => NormalizationByTab
  readonly setNormalizationByTab: (next: NormalizationByTab) => void
  readonly getMergeReview: (tabId: number) => MergeReview | null
  readonly setMergeReview: (tabId: number, review: MergeReview) => void
  readonly clearMergeReview: (tabId: number) => void
  readonly getStatsEpoch: () => number
  readonly bumpStatsEpoch: () => void
}

const NO_TABS: readonly number[] = Object.freeze([])

function computeDirtyTabIds(
  workspace: Workspace,
  docs: ReadonlyMap<number, string>,
): readonly number[] {
  const ids: number[] = []
  for (const tab of workspace.tabs) {
    if (sessionDirty(tab, docs.get(tab.id) ?? "")) ids.push(tab.id)
  }
  if (ids.length === 0) return NO_TABS
  return ids.sort((a, b) => a - b)
}

function sameIds(a: readonly number[], b: readonly number[]): boolean {
  if (a.length !== b.length) return false
  for (let index = 0; index < a.length; index++) {
    if (a[index] !== b[index]) return false
  }
  return true
}

function seedDocs(workspace: Workspace, docs: Map<number, string>): void {
  for (const tab of workspace.tabs) {
    if (docs.has(tab.id) || tab.persistence.kind === "lazyFile") continue
    docs.set(tab.id, sessionSavedContents(tab))
  }
}

export function createDocumentStore(workspace: Workspace = createWorkspace()): DocumentStore {
  const stateListeners = new Set<() => void>()
  const versionListeners = new Set<() => void>()
  const docs = new Map<number, string>()
  seedDocs(workspace, docs)
  const docVersions = new Map<number, number>()
  const mergeReviews = new Map<number, { readonly documentId: number; readonly review: MergeReview }>()
  let currentWorkspace = workspace
  let dirtyTabIds = computeDirtyTabIds(currentWorkspace, docs)
  let dirtyTabSet = new Set<number>(dirtyTabIds)
  let saveStateByTab: SaveStateByTab = {}
  let normalizationByTab: NormalizationByTab = {}
  let statsEpoch = 0

  const notifyState = (): void => {
    for (const listener of [...stateListeners]) listener()
  }

  const notifyVersion = (): void => {
    for (const listener of [...versionListeners]) listener()
  }

  const pruneStaleMergeReviews = (): void => {
    for (const [tabId, entry] of mergeReviews) {
      const tab = currentWorkspace.tabs.find(item => item.id === tabId)
      if (!tab || tab.documentId !== entry.documentId) {
        mergeReviews.delete(tabId)
      }
    }
  }

  const refreshDirtyTabIds = (): void => {
    const next = computeDirtyTabIds(currentWorkspace, docs)
    if (sameIds(next, dirtyTabIds)) return
    dirtyTabIds = next
    dirtyTabSet = new Set(next)
  }

  const updateDirtyForTab = (tabId: number, text: string): void => {
    const tab = currentWorkspace.tabs.find(item => item.id === tabId)
    if (!tab) return
    const wasDirty = dirtyTabSet.has(tabId)
    const nowDirty = sessionDirty(tab, text)
    if (wasDirty === nowDirty) return
    if (nowDirty) dirtyTabSet.add(tabId)
    else dirtyTabSet.delete(tabId)
    if (dirtyTabSet.size === 0) {
      dirtyTabIds = NO_TABS
      return
    }
    dirtyTabIds = [...dirtyTabSet].sort((a, b) => a - b)
  }

  return {
    subscribe: listener => {
      stateListeners.add(listener)
      versionListeners.add(listener)
      return () => {
        stateListeners.delete(listener)
        versionListeners.delete(listener)
      }
    },
    subscribeState: listener => {
      stateListeners.add(listener)
      return () => { stateListeners.delete(listener) }
    },
    getWorkspace: () => currentWorkspace,
    setWorkspace: next => {
      if (next === currentWorkspace) return
      currentWorkspace = next
      pruneStaleMergeReviews()
      seedDocs(currentWorkspace, docs)
      refreshDirtyTabIds()
      notifyState()
    },
    setWorkspaceAndTabDoc: (next, tabId, text) => {
      if (next === currentWorkspace && docs.get(tabId) === text) return
      currentWorkspace = next
      docs.set(tabId, text)
      pruneStaleMergeReviews()
      seedDocs(currentWorkspace, docs)
      refreshDirtyTabIds()
      notifyState()
    },
    getActiveSession: () => activeSession(currentWorkspace),
    getTabDoc: tabId => docs.get(tabId) ?? "",
    setTabDoc: (tabId, text) => {
      if (docs.get(tabId) === text) return
      docs.set(tabId, text)
      updateDirtyForTab(tabId, text)
      notifyState()
    },
    deleteTabDoc: tabId => {
      const hadDoc = docs.delete(tabId)
      const hadReview = mergeReviews.delete(tabId)
      if (!hadDoc && !hadReview) return
      if (hadDoc) docVersions.delete(tabId)
      refreshDirtyTabIds()
      notifyState()
    },
    docs: () => docs,
    getDocVersion: tabId => docVersions.get(tabId) ?? 0,
    bumpDocVersion: tabId => {
      docVersions.set(tabId, (docVersions.get(tabId) ?? 0) + 1)
      notifyVersion()
    },
    setDocVersion: (tabId, version) => {
      if (docVersions.get(tabId) === version) return
      docVersions.set(tabId, version)
      notifyVersion()
    },
    deleteDocVersion: tabId => {
      if (docVersions.delete(tabId)) notifyVersion()
    },
    getDirtyTabIds: () => dirtyTabIds,
    isTabDirty: tabId => dirtyTabSet.has(tabId),
    getSaveStateByTab: () => saveStateByTab,
    setSaveStateByTab: next => {
      if (next === saveStateByTab) return
      saveStateByTab = next
      for (const tabId of mergeReviews.keys()) {
        const divergence = next[tabId]?.divergence
        if (divergence && divergence.kind !== "none") {
          mergeReviews.delete(tabId)
        }
      }
      notifyState()
    },
    getNormalizationByTab: () => normalizationByTab,
    setNormalizationByTab: next => {
      if (next === normalizationByTab) return
      normalizationByTab = next
      notifyState()
    },
    getMergeReview: tabId => {
      const entry = mergeReviews.get(tabId)
      if (!entry) return null
      const tab = currentWorkspace.tabs.find(item => item.id === tabId)
      return tab && tab.documentId === entry.documentId ? entry.review : null
    },
    setMergeReview: (tabId, review) => {
      const tab = currentWorkspace.tabs.find(item => item.id === tabId)
      const documentId = tab?.documentId ?? 0
      const current = mergeReviews.get(tabId)
      if (current && current.documentId === documentId && current.review === review) return
      mergeReviews.set(tabId, { documentId, review })
      notifyState()
    },
    clearMergeReview: tabId => {
      if (!mergeReviews.delete(tabId)) return
      notifyState()
    },
    getStatsEpoch: () => statsEpoch,
    bumpStatsEpoch: () => {
      statsEpoch += 1
      notifyState()
    },
  }
}

function useStoreValue<T>(store: DocumentStore, read: (store: DocumentStore) => T): T {
  const subscribe = useCallback((listener: () => void) => store.subscribeState(listener), [store])
  const getSnapshot = useCallback(() => read(store), [store, read])
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}

export function useWorkspace(store: DocumentStore): Workspace {
  return useStoreValue(store, readWorkspace)
}

export function useDirtyTabIds(store: DocumentStore): readonly number[] {
  return useStoreValue(store, readDirtyTabIds)
}

export function useSaveStateByTab(store: DocumentStore): SaveStateByTab {
  return useStoreValue(store, readSaveStateByTab)
}

export function useNormalizationByTab(store: DocumentStore): NormalizationByTab {
  return useStoreValue(store, readNormalizationByTab)
}

export function useStatsEpoch(store: DocumentStore): number {
  return useStoreValue(store, readStatsEpoch)
}

export function useMergeReview(store: DocumentStore): MergeReview | null {
  return useStoreValue(store, readMergeReview)
}

export function useActiveTabDoc(store: DocumentStore): string {
  return useStoreValue(store, readActiveTabDoc)
}

function readWorkspace(store: DocumentStore): Workspace {
  return store.getWorkspace()
}

function readDirtyTabIds(store: DocumentStore): readonly number[] {
  return store.getDirtyTabIds()
}

function readSaveStateByTab(store: DocumentStore): SaveStateByTab {
  return store.getSaveStateByTab()
}

function readNormalizationByTab(store: DocumentStore): NormalizationByTab {
  return store.getNormalizationByTab()
}

function readStatsEpoch(store: DocumentStore): number {
  return store.getStatsEpoch()
}

function readActiveTabDoc(store: DocumentStore): string {
  return store.getTabDoc(store.getWorkspace().activeId)
}

function readMergeReview(store: DocumentStore): MergeReview | null {
  return store.getMergeReview(store.getWorkspace().activeId)
}
