import type { EditorView } from "@codemirror/view"
import type { DesktopServices } from "./desktopServices"
import {
  createTabSaveEnqueuer,
  type TabSaveQueues,
} from "./documentSaveCoordinator"
import {
  createFileTabWatcher,
  createGuardedDocumentSaver,
  createSaveCopy,
  type DocumentSaveHost,
} from "./documentSaveRunner"
import {
  applyDivergence,
  clearDivergence,
  tabSaveState,
  updateTabSaveState,
  type SaveStateByTab,
} from "./documentSaveState"
import { createExternalSync, type ExternalSync, type ExternalSyncHost } from "./externalSync"
import { getGlobalLogger } from "./logger"
import { pathField } from "./logPath"
import { errorMessage, toDocumentCommandError } from "./desktopServices"
import type { NormalizationByTab } from "./normalizationState"
import { sessionPath, type EditorSession } from "./session"
import { replaceTabSession, type Workspace } from "./workspace"

export interface DocumentSaveAppBridge {
  readonly saveFile: ReturnType<typeof createGuardedDocumentSaver>
  readonly saveCopy: ReturnType<typeof createSaveCopy>
  readonly pollFileTabs: () => Promise<void>
  readonly reconcile: ExternalSync["reconcile"]
  readonly markRestartConflict: ExternalSync["markRestartConflict"]
}

export function createDocumentSaveAppBridge(deps: {
  readonly services: DesktopServices
  readonly tabSaveQueues: TabSaveQueues
  readonly operationSeq: { current: number }
  readonly pollReadFailures?: Map<number, string>
  readonly isOpening: () => boolean
  readonly getTab: (tabId: number) => EditorSession | undefined
  readonly getView: (tabId: number) => EditorView | undefined
  readonly getContents: (tabId: number) => string
  readonly getNormalization: () => NormalizationByTab
  readonly setNormalization: (next: NormalizationByTab) => void
  readonly getWorkspace: () => Workspace
  readonly setWorkspace: (next: Workspace) => void
  readonly getViews: () => ReadonlyMap<number, EditorView>
  readonly getSaveStates: () => SaveStateByTab
  readonly setSaveStates: (next: SaveStateByTab) => void
  readonly revealFolder: (path: string) => void
  readonly rememberRecent: (path: string) => void
  readonly onSaved?: (path: string) => void
  readonly onSavedAs?: (path: string) => void
  readonly syncDoc: (doc: string, tabId: number) => void
  readonly resetTabDocument: (session: EditorSession, contents: string) => boolean
  readonly onExternalSyncApplied: ExternalSyncHost["onApplied"]
  readonly recordMerge: NonNullable<ExternalSyncHost["recordMerge"]>
  readonly clearMergeReview: NonNullable<DocumentSaveHost["clearMergeReview"]>
  readonly clearRecovery: (key: string) => void
  readonly cancelPendingRecovery?: (tabId: number) => Promise<void>
  readonly onDurabilityWarning: () => void
  readonly incrementFocusToken: () => void
  readonly reportStatus: (message: string) => void
  readonly onSaveFailed?: (
    tabId: number,
    code: import("./desktopServices").DocumentErrorCode,
    message: string,
  ) => void
}): DocumentSaveAppBridge {
  const enqueue = createTabSaveEnqueuer(deps.tabSaveQueues)
  const updateState = (tabId: number, update: (state: ReturnType<typeof tabSaveState>) => ReturnType<typeof tabSaveState>) => {
    const states = deps.getSaveStates()
    deps.setSaveStates(updateTabSaveState(states, tabId, update(tabSaveState(states, tabId))))
  }
  const externalSync = createExternalSync({
    getTab: deps.getTab,
    getView: deps.getView,
    getContents: tabId => deps.getContents(tabId),
    getSaveState: tabId => tabSaveState(deps.getSaveStates(), tabId),
    commitSession: session => deps.setWorkspace(replaceTabSession(deps.getWorkspace(), session)),
    setDivergence: (tabId, divergence) => updateState(
      tabId,
      state => (divergence.kind === "none" ? clearDivergence(state) : applyDivergence(state, divergence)),
    ),
    onApplied: deps.onExternalSyncApplied,
    resetTabDocument: deps.resetTabDocument,
    snapshotDocument: deps.services.snapshotDocument
      ? path => deps.services.snapshotDocument!(path)
      : undefined,
    showTransientStatus: deps.reportStatus,
    recordMerge: deps.recordMerge,
  })
  const reconcileMerge = (tabId: number, disk: Parameters<ExternalSync["reconcile"]>[1]) =>
    externalSync.reconcile(tabId, disk, "merge")
  const saveHost: DocumentSaveHost = {
    isOpening: deps.isOpening,
    getTab: deps.getTab,
    getView: deps.getView,
    getContents: deps.getContents,
    getNormalization: deps.getNormalization,
    setNormalization: deps.setNormalization,
    getWorkspace: deps.getWorkspace,
    setWorkspace: deps.setWorkspace,
    getViews: deps.getViews,
    getSaveStates: deps.getSaveStates,
    setSaveStates: deps.setSaveStates,
    pickSavePath: () => deps.services.pickSavePath(),
    saveDocument: (path, contents, expected, options) =>
      options !== undefined
        ? deps.services.saveDocument(path, contents, expected, options)
        : deps.services.saveDocument(path, contents, expected),
    readDocument: path => deps.services.readDocument(path),
    readDocumentVersion: path => deps.services.readDocumentVersion(path),
    reconcile: reconcileMerge,
    waitExternalSnapshot: externalSync.waitPendingSnapshot,
    revokeDocumentAssets: deps.services.revokeDocumentAssets
      ? (documentPath, activePaths) => deps.services.revokeDocumentAssets!(documentPath, activePaths)
      : undefined,
    revealFolder: deps.revealFolder,
    rememberRecent: deps.rememberRecent,
    onSaved: deps.onSaved,
    onSavedAs: deps.onSavedAs,
    syncDoc: deps.syncDoc,
    clearRecovery: deps.clearRecovery,
    clearMergeReview: deps.clearMergeReview,
    cancelPendingRecovery: deps.cancelPendingRecovery,
    operationSeq: deps.operationSeq,
    enqueue,
    onDurabilityWarning: deps.onDurabilityWarning,
    incrementFocusToken: deps.incrementFocusToken,
    logReadFailed: error => {
      getGlobalLogger().warn("save", `pre-save read failed code=${toDocumentCommandError(error).code}`)
    },
    reportStatus: deps.reportStatus,
    onSaveFailed: deps.onSaveFailed,
  }
  const saveFile = createGuardedDocumentSaver(saveHost)
  const saveCopy = createSaveCopy(saveHost)
  const pollFileTabs = createFileTabWatcher({
    getWorkspace: deps.getWorkspace,
    getContents: deps.getContents,
    getSaveStates: deps.getSaveStates,
    setSaveStates: deps.setSaveStates,
    readDocumentVersion: path => deps.services.readDocumentVersion(path),
    readDocument: path => deps.services.readDocument(path),
    reconcile: reconcileMerge,
    logReadFailed: (error, tab, stage) => {
      getGlobalLogger().warn("watcher", `read unavailable stage=${stage} tab=${tab.id} document=${tab.documentId} code=${toDocumentCommandError(error).code} ${pathField(sessionPath(tab) ?? "")}`)
    },
    logReadRecovered: tab => {
      getGlobalLogger().info("watcher", `read recovered tab=${tab.id} document=${tab.documentId} ${pathField(sessionPath(tab) ?? "")}`)
    },
  }, deps.pollReadFailures)
  return {
    saveFile,
    saveCopy,
    pollFileTabs,
    reconcile: externalSync.reconcile,
    markRestartConflict: externalSync.markRestartConflict,
  }
}

export function snapshotAfterSave(services: DesktopServices, path: string): void {
  const snapshot = services.snapshotDocument
  if (!snapshot) return
  void snapshot(path).catch(error => {
    getGlobalLogger().warn("snapshots", `${errorMessage("pre-save snapshot failed", error)} ${pathField(path)}`)
  })
}
