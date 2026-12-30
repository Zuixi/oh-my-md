import {
  useCallback, useMemo, useRef, useState, type Dispatch, type MutableRefObject, type RefObject,
  type SetStateAction,
} from "react"
import type { Text } from "@codemirror/state"
import { errorMessage, type DesktopServices, type DocumentErrorCode } from "./desktopServices"
import type { DocumentStore } from "./documentStore"
import type { EditorRegistry } from "./editorRegistry"
import type { DocumentViews } from "./documentViews"
import type { TabLifecycle } from "./appTabs"
import type { DocumentScaleRegistry } from "./documentScaleRegistry"
import type { RecoveryWriter } from "./recoveryWriter"
import type { AppTheme } from "./theme"
import { resolveTheme } from "./theme"
import type { UserSettings } from "./settings"
import { pageSetupFromSettings } from "./settings"
import { recoveryKey, sessionDirty, type EditorSession } from "./session"
import type { Workspace } from "./workspace"
import { activeSession, baseName, openFolder, replaceTabSession } from "./workspace"
import type { FileTreeModel } from "./fileTreeState"
import type { TabSaveQueues } from "./documentSaveCoordinator"
import type { SaveStateByTab } from "./documentSaveState"
import { clearTabNormalization, type NormalizationByTab } from "./normalizationState"
import { DURABILITY_WARNING } from "./documentSaveRunner"
import { createDocumentSaveAppBridge, snapshotAfterSave } from "./documentSaveAppBridge"
import { createDocumentOpen, type DocumentOpen } from "./documentOpen"
import { createFileTreeActions, type FileTreeActions } from "./fileTreeActions"
import { createNormalizationHandlers } from "./normalizationCoordinator"
import { useConflictSaveBinding } from "./conflictSaveBinding"
import { createPendingRecoveryCanceller, clearRecoveryAfterForget, clearRecoveryRecord } from "./recoveryCleanup"
import { buildAppCommands } from "./appCommands"
import type { AppCommand } from "./commands"
import type { UpdateCoordinator } from "./updateCoordinator"
import type { FindReplaceHandle } from "./useFindReplace"
import { useFindReplace } from "./useFindReplace"
import { useWorkspaceSearch, type WorkspaceSearchState } from "./useWorkspaceSearch"
import { useSnapshotHistory } from "./useSnapshotHistory"

const SEARCH_DEBOUNCE_MS = 200

function refProxy<T extends object>(ref: { readonly current: T }): T {
  return new Proxy({} as T, {
    get(_target, prop) {
      const value = Reflect.get(ref.current, prop)
      return typeof value === "function" ? value.bind(ref.current) : value
    },
  })
}

export interface DocumentCoordinatorsHost {
  readonly services: DesktopServices
  readonly store: DocumentStore
  readonly registry: EditorRegistry
  readonly views: DocumentViews
  readonly tabs: TabLifecycle
  readonly documentScaleRegistry: DocumentScaleRegistry
  readonly recoveryWriter: RecoveryWriter
  readonly autosaveSchedule?: (tabId: number) => void
  readonly autosaveCancel: (tabId: number) => void
  readonly settings: UserSettings
  readonly theme: AppTheme
  readonly customCss: string
  readonly t: (key: string, params?: Record<string, string | number>) => string
  readonly isActiveSafeMode: () => boolean
  readonly folder: string | null
  readonly updateCoordinatorRef: RefObject<UpdateCoordinator | null>
  readonly openCoordinatorRef: MutableRefObject<DocumentOpen | null>
  readonly saveFileRef: MutableRefObject<(
    tabId: number,
    trigger: import("./normalizationCoordinator").SaveTrigger,
    mode?: import("./documentSaveRunner").SaveMode | boolean,
  ) => Promise<void>>
  readonly saveCopyRef: MutableRefObject<(tabId: number) => Promise<void>>
  readonly requestCloseTabRef: MutableRefObject<(id: number) => void>
  readonly resetTabDocumentRef: MutableRefObject<(session: EditorSession, contents: string, docText?: Text) => boolean>
  readonly activateTabRef: MutableRefObject<(id: number) => void>
  readonly expandToPathRef: MutableRefObject<(path: string) => Promise<void>>
  readonly sessionRef: MutableRefObject<EditorSession>
  readonly openingRef: MutableRefObject<boolean>
  readonly mountedRef: MutableRefObject<boolean>
  readonly tabSaveQueues: TabSaveQueues
  readonly operationSeq: MutableRefObject<number>
  readonly pollReadFailures: Map<number, string>
  readonly treeModelRef: MutableRefObject<FileTreeModel>
  readonly commitTree: (next: FileTreeModel) => void
  readonly treeErrorSignatures: Map<string, string>
  readonly treePollInFlight: MutableRefObject<boolean>
  readonly pendingListDirs: Set<string>
  readonly pendingFocusRef: MutableRefObject<boolean>
  readonly tabById: (id: number) => EditorSession | undefined
  readonly commitWorkspace: (next: Workspace) => void
  readonly commitNormalization: (next: NormalizationByTab) => void
  readonly commitSaveState: (next: SaveStateByTab) => void
  readonly revealFolder: (path: string) => void
  readonly rememberRecent: (path: string) => void
  readonly reportUserError: (message: string) => void
  readonly showTransientStatus: (message: string) => void
  readonly setConflictFocusToken: (update: (token: number) => number) => void
  readonly onSkippedMarkers: () => void
  readonly setTheme: Dispatch<SetStateAction<AppTheme>>
  readonly setCustomCss: Dispatch<SetStateAction<string>>
  readonly setFocusMode: Dispatch<SetStateAction<boolean>>
  readonly setSettingsOpen: Dispatch<SetStateAction<boolean>>
  readonly setSidebarOpen: Dispatch<SetStateAction<boolean>>
  readonly setOutlineOpen: Dispatch<SetStateAction<boolean>>
  readonly setTypewriter: Dispatch<SetStateAction<boolean>>
  readonly setAboutOpen: Dispatch<SetStateAction<boolean>>
  readonly setOpeningLabel: (label: string | null) => void
  readonly setOpeningProgress: (progress: { bytesRead: number; byteLength: number } | null) => void
  readonly setQuickOpenState: Dispatch<SetStateAction<import("./documentOpen").QuickOpenState>>
  readonly clearRecents: () => void
}

export interface DocumentCoordinators {
  readonly conflictSave: ReturnType<typeof useConflictSaveBinding>
  readonly saveFile: (
    tabId: number,
    trigger: import("./normalizationCoordinator").SaveTrigger,
    mode?: import("./documentSaveRunner").SaveMode | boolean,
  ) => Promise<void>
  readonly saveCopy: (tabId: number) => Promise<void>
  readonly pollFileTabs: () => Promise<void>
  readonly markRestartConflict: import("./externalSync").ExternalSync["markRestartConflict"]
  readonly openCoordinator: DocumentOpen
  readonly treeActions: FileTreeActions
  readonly commands: AppCommand[]
  readonly acceptNormalization: () => void
  readonly keepOriginalNumbers: () => void
  readonly openRecent: (path: string) => Promise<void>
  readonly search: WorkspaceSearchState
  readonly findReplace: FindReplaceHandle
  readonly history: ReturnType<typeof useSnapshotHistory>
  readonly openFile: () => Promise<void>
  readonly chooseFolder: () => Promise<void>
  readonly commandsRef: RefObject<AppCommand[]>
}

export function useDocumentCoordinators(
  host: DocumentCoordinatorsHost,
): DocumentCoordinators {
  const {
    services, store, registry, views, tabs, recoveryWriter, documentScaleRegistry,
    tabSaveQueues,
  } = host
  const hostRef = useRef(host)
  hostRef.current = host

  const search = useWorkspaceSearch({
    folder: host.folder,
    search: services.searchMarkdown,
    reportError: error => hostRef.current.services.reportError(
      errorMessage(hostRef.current.t("error.searchFailed"), error),
    ),
    debounceMs: SEARCH_DEBOUNCE_MS,
  })
  const searchRef = useRef(search)
  searchRef.current = search

  const findReplace = useFindReplace({
    getView: () => hostRef.current.registry.getActiveView(),
    getDoc: () => hostRef.current.store.getTabDoc(hostRef.current.store.getWorkspace().activeId),
    isActiveSafeMode: () => hostRef.current.isActiveSafeMode(),
    onNotice: message => hostRef.current.showTransientStatus(message),
  })
  const findReplaceRef = useRef(findReplace)
  findReplaceRef.current = findReplace

  const history = useSnapshotHistory({
    services,
    store,
    t: host.t,
    newTab: tabs.newTabWithContents,
    restoreTabContents: (tabId, contents) => {
      const tab = hostRef.current.tabById(tabId)
      if (!tab) return false
      return hostRef.current.resetTabDocumentRef.current(tab, contents)
    },
    activateTab: tabs.activateTab,
    showTransientStatus: host.showTransientStatus,
    isMounted: () => hostRef.current.mountedRef.current,
  })
  const historyRef = useRef(history)
  historyRef.current = history

  const flushedContents = useCallback((tabId: number): string => {
    const current = hostRef.current
    if (current.views.materializer.hasPending(tabId)) current.views.materializer.flush()
    return current.store.getTabDoc(tabId)
  }, [])

  const [saveErrorCodeByTab, setSaveErrorCodeByTab] = useState<
    Record<number, DocumentErrorCode | undefined>
  >({})

  const saveBridge = useMemo(() => createDocumentSaveAppBridge({
    services,
    pollReadFailures: hostRef.current.pollReadFailures,
    tabSaveQueues,
    operationSeq: hostRef.current.operationSeq,
    isOpening: () => hostRef.current.openingRef.current,
    getTab: tabId => hostRef.current.tabById(tabId),
    getView: tabId => registry.getView(tabId),
    getContents: flushedContents,
    getNormalization: () => store.getNormalizationByTab(),
    setNormalization: next => hostRef.current.commitNormalization(next),
    getWorkspace: () => store.getWorkspace(),
    setWorkspace: next => hostRef.current.commitWorkspace(next),
    getViews: () => registry.views(),
    getSaveStates: () => store.getSaveStateByTab(),
    setSaveStates: next => hostRef.current.commitSaveState(next),
    revealFolder: path => hostRef.current.revealFolder(path),
    rememberRecent: path => hostRef.current.rememberRecent(path),
    onSaved: path => { snapshotAfterSave(hostRef.current.services, path) },
    onSavedAs: path => {
      const current = hostRef.current
      current.services.notifySuccess?.(current.t("notify.saveAsCompleted", { name: baseName(path) }))
    },
    syncDoc: views.syncDoc,
    resetTabDocument: (session, contents) => hostRef.current.resetTabDocumentRef.current(session, contents),
    onExternalSyncApplied: (rebased, nextContents, wasDirty, intent, byteLength) => {
      views.materializer.discard(rebased.id)
      if (intent === "takeDisk") {
        hostRef.current.commitNormalization(clearTabNormalization(store.getNormalizationByTab(), rebased.id))
      }
      if (byteLength !== undefined) documentScaleRegistry.setBytes(rebased.id, byteLength)
      documentScaleRegistry.resetLiveBytes(rebased.id)
      const nextWorkspace = replaceTabSession(store.getWorkspace(), rebased)
      if (store.setWorkspaceAndTabDoc) {
        hostRef.current.sessionRef.current = activeSession(nextWorkspace)
        store.setWorkspaceAndTabDoc(nextWorkspace, rebased.id, nextContents)
      } else {
        store.setTabDoc(rebased.id, nextContents)
        hostRef.current.commitWorkspace(nextWorkspace)
      }
      views.syncDoc(nextContents, rebased.id)
      views.refreshTabImages(rebased.id)
      if (sessionDirty(rebased, nextContents)) {
        views.saveRecovery(rebased, nextContents)
        hostRef.current.autosaveSchedule?.(rebased.id)
      } else if (wasDirty) {
        hostRef.current.autosaveCancel(rebased.id)
        clearRecoveryAfterForget(recoveryWriter.forget(rebased.id), hostRef.current.services, recoveryKey(rebased))
      }
    },
    recordMerge: (tabId, review) => store.setMergeReview(tabId, review),
    clearMergeReview: tabId => store.clearMergeReview(tabId),
    clearRecovery: key => { void clearRecoveryRecord(hostRef.current.services, key) },
    cancelPendingRecovery: createPendingRecoveryCanceller({
      forget: tabId => recoveryWriter.forget(tabId),
      save: views.saveRecovery,
      load: tabId => [hostRef.current.tabById(tabId), store.getTabDoc(tabId)],
    }),
    onDurabilityWarning: () => {
      const current = hostRef.current
      current.showTransientStatus(current.t(DURABILITY_WARNING))
    },
    incrementFocusToken: () => hostRef.current.setConflictFocusToken(token => token + 1),
    reportStatus: message => hostRef.current.showTransientStatus(message),
    onSaveFailed: (tabId, code) => {
      setSaveErrorCodeByTab(previous => ({ ...previous, [tabId]: code }))
    },
  }), [
    services,
    store,
    registry,
    views,
    recoveryWriter,
    documentScaleRegistry,
    tabSaveQueues,
    flushedContents,
    host.pollReadFailures,
    host.operationSeq,
  ])
  const { saveFile, saveCopy, pollFileTabs, reconcile, markRestartConflict } = saveBridge

  const conflictSave = useConflictSaveBinding({
    services,
    getTab: tabId => hostRef.current.tabById(tabId),
    getContents: flushedContents,
    getSaveStates: () => hostRef.current.store.getSaveStateByTab(),
    commitSaveState: next => hostRef.current.commitSaveState(next),
    saveFile: (...args) => hostRef.current.saveFileRef.current(...args),
    saveCopy,
    resetTabDocument: (session, contents) => hostRef.current.resetTabDocumentRef.current(session, contents),
    reconcile,
    requestCloseTab: id => hostRef.current.requestCloseTabRef.current(id),
    saveErrorCodeByTab,
  })

  const saveFileTracked = useMemo(() => {
    return async (
      tabId: number,
      trigger: import("./normalizationCoordinator").SaveTrigger,
      mode?: import("./documentSaveRunner").SaveMode | boolean,
    ): Promise<void> => {
      try {
        await saveFile(tabId, trigger, mode)
      } finally {
        if (!store.isTabDirty(tabId)) {
          hostRef.current.autosaveCancel(tabId)
          recoveryWriter.clearDedup(tabId)
        }
      }
    }
  }, [saveFile, store, recoveryWriter])
  host.saveFileRef.current = saveFileTracked
  host.saveCopyRef.current = saveCopy

  if (!host.openCoordinatorRef.current) {
    host.openCoordinatorRef.current = createDocumentOpen({
      services,
      documentScaleRegistry,
      tabSaveQueues,
      getWorkspace: () => store.getWorkspace(),
      commitWorkspace: next => hostRef.current.commitWorkspace(next),
      getActiveSession: () => store.getActiveSession(),
      getDoc: () => store.getTabDoc(store.getWorkspace().activeId),
      getContents: tabId => store.getTabDoc(tabId),
      setContents: (tabId, contents) => store.setTabDoc(tabId, contents),
      getSaveStates: () => store.getSaveStateByTab(),
      commitSaveState: next => hostRef.current.commitSaveState(next),
      activateTab: id => { hostRef.current.activateTabRef.current(id) },
      resetTabDocument: (session, contents, docText) =>
        hostRef.current.resetTabDocumentRef.current(session, contents, docText),
      flushMaterializer: () => { views.materializer.flush() },
      syncDoc: views.syncDoc,
      revealFolder: path => hostRef.current.revealFolder(path),
      rememberRecent: path => hostRef.current.rememberRecent(path),
      expandToPath: path => hostRef.current.expandToPathRef.current(path),
      reportStatus: message => hostRef.current.showTransientStatus(message),
      reportUserError: message => hostRef.current.reportUserError(message),
      setOpening: open => {
        hostRef.current.openingRef.current = open
        if (!open) hostRef.current.updateCoordinatorRef.current?.refreshBlockedReadiness()
      },
      setOpeningLabel: label => hostRef.current.setOpeningLabel(label),
      setOpeningProgress: progress => hostRef.current.setOpeningProgress(progress),
      setQuickOpenState: state => hostRef.current.setQuickOpenState(state),
      isMounted: () => hostRef.current.mountedRef.current,
    })
  }
  const openCoordinator = host.openCoordinatorRef.current

  const treeActions = useMemo(() => createFileTreeActions({
    services,
    getTreeModel: () => hostRef.current.treeModelRef.current,
    commitTree: next => hostRef.current.commitTree(next),
    getWorkspace: () => store.getWorkspace(),
    commitWorkspace: next => hostRef.current.commitWorkspace(next),
    getContents: tabId => store.getTabDoc(tabId),
    flushMaterializer: () => views.materializer.flush(),
    isOpenInFlight: path => openCoordinator.isOpenInFlight(path),
    invalidateOpen: path => { openCoordinator.invalidateOpen(path) },
    closeTab: tabs.closeTabInternal,
    recoveryWriter,
    notifySuccess: message => { hostRef.current.services.notifySuccess?.(message) },
    reportError: message => { hostRef.current.services.reportError(message) },
    reportUserError: message => hostRef.current.reportUserError(message),
    t: (key, params) => hostRef.current.t(key, params),
    confirmDiscard: () => hostRef.current.services.confirmDiscard(),
    confirmClose: () => hostRef.current.services.confirmClose?.(),
    confirmDelete: path => hostRef.current.services.confirmDelete?.(path),
    isMounted: () => hostRef.current.mountedRef.current,
    setPendingFocus: () => { hostRef.current.pendingFocusRef.current = true },
    openPath: (path, inNewTab) => openCoordinator.openPath(path, inNewTab),
    refreshTabImages: views.refreshTabImages,
    treeErrorSignatures: hostRef.current.treeErrorSignatures,
    treePollInFlight: hostRef.current.treePollInFlight,
    pendingListDirs: hostRef.current.pendingListDirs,
  }), [
    services,
    store,
    views,
    tabs,
    recoveryWriter,
    openCoordinator,
    host.treeErrorSignatures,
    host.treePollInFlight,
    host.pendingListDirs,
  ])

  const { accept: acceptNormalization, reject: keepOriginalNumbers } = useMemo(
    () => createNormalizationHandlers({
      getActiveTabId: () => store.getWorkspace().activeId,
      getTab: tabId => hostRef.current.tabById(tabId),
      getView: tabId => registry.getView(tabId),
      getNormalization: () => store.getNormalizationByTab(),
      setNormalization: next => hostRef.current.commitNormalization(next),
      getWorkspace: () => store.getWorkspace(),
      getViews: () => registry.views(),
      saveExplicit: tabId => { void saveFileTracked(tabId, "explicit") },
      onSkippedMarkers: () => hostRef.current.onSkippedMarkers(),
    }),
    [store, registry, saveFileTracked],
  )

  const openRecent = useCallback(
    (path: string) =>
      openCoordinator.runOpen(async () => {
        await hostRef.current.services.authorizeRecentFile?.(path)
        return path
      }),
    [openCoordinator],
  )
  const openFile = useCallback(
    () => openCoordinator.runOpen(() => hostRef.current.services.pickOpenPath()),
    [openCoordinator],
  )
  const chooseFolder = useCallback(async (): Promise<void> => {
    const current = hostRef.current
    try {
      const folder = await current.services.pickFolder?.()
      if (!folder) return
      const outcome = await current.services.allowWorkspaceDir?.(folder)
      if (outcome?.kind !== "granted") {
        current.services.reportError(current.t("error.folderListingFailed"))
        return
      }
      current.commitWorkspace(openFolder(store.getWorkspace(), outcome.folder))
    } catch (error) {
      current.services.reportError(
        errorMessage(current.t("error.folderListingFailed"), error),
      )
    }
  }, [store])

  const stableSearch = useMemo(() => refProxy(searchRef), [])
  const stableFindReplace = useMemo(() => refProxy(findReplaceRef), [])

  const commands = useMemo(() => buildAppCommands({
    services,
    t: host.t,
    getView: () => registry.getActiveView(),
    getSession: () => hostRef.current.sessionRef.current,
    getWorkspace: () => store.getWorkspace(),
    tabById: id => hostRef.current.tabById(id),
    openFile,
    saveFile: saveFileTracked,
    newTab: tabs.newTab,
    chooseFolder,
    openCoordinator,
    findReplace: stableFindReplace,
    search: stableSearch,
    requestCloseTab: tabs.requestCloseTab,
    clearRecents: () => hostRef.current.clearRecents(),
    openVersionHistory: () => historyRef.current.open(),
    setTheme: update => hostRef.current.setTheme(update),
    setCustomCss: update => hostRef.current.setCustomCss(update),
    setFocusMode: update => hostRef.current.setFocusMode(update),
    setSettingsOpen: update => hostRef.current.setSettingsOpen(update),
    setSidebarOpen: update => hostRef.current.setSidebarOpen(update),
    setOutlineOpen: update => hostRef.current.setOutlineOpen(update),
    setTypewriter: update => hostRef.current.setTypewriter(update),
    setAboutOpen: update => hostRef.current.setAboutOpen(update),
    customCss: host.customCss,
    exportOptions: () => {
      const current = hostRef.current
      return {
        width: current.settings.exportWidth,
        scale: current.settings.exportScale,
        theme: resolveTheme(current.theme),
        page: pageSetupFromSettings(current.settings),
      }
    },
    showTransientStatus: message => hostRef.current.showTransientStatus(message),
    updateCoordinatorRef: host.updateCoordinatorRef,
    pasteOptions: views.pasteOptions,
    imageInsertOptions: views.imageInsertOptions,
    documentScaleRegistry,
  }), [
    services,
    store,
    registry,
    views,
    tabs,
    documentScaleRegistry,
    openCoordinator,
    saveFileTracked,
    openFile,
    chooseFolder,
    stableFindReplace,
    stableSearch,
    host.t,
    host.customCss,
    host.updateCoordinatorRef,
  ])
  const commandsRef = useRef(commands)
  commandsRef.current = commands

  return {
    conflictSave, saveFile: saveFileTracked, saveCopy, pollFileTabs, markRestartConflict,
    openCoordinator, treeActions, commands, acceptNormalization, keepOriginalNumbers,
    openRecent, openFile, chooseFolder, commandsRef, search, findReplace, history,
  }
}
