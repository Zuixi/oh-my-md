import { useMemo, useRef, useState } from "react"
import { createEditorStatusStore } from "./editorStatusStore"
import { useAppChrome } from "./useAppChrome"
import { createDocumentScaleRegistry } from "./documentScaleRegistry"
import { createDocumentIndexClient } from "./documentIndexClient"
import {
  createDocumentStore, useDirtyTabIds, useNormalizationByTab, useSaveStateByTab, useWorkspace,
} from "./documentStore"
import { createEditorRegistry } from "./editorRegistry"
import { createOutlineController } from "./outlineController"
import { sessionPath, type EditorSession } from "./session"
import { activeSession } from "./workspace"
import { createRecoveryWriter } from "./recoveryWriter"
import { restartToApplyLogging } from "./appLoggingActions"
import { useDocumentCoordinators } from "./useDocumentCoordinators"
import { topBanner } from "./documentSaveCoordinator"
import { saveStatusLabel, tabHasConflict } from "./documentSaveRunner"
import { tabSaveState } from "./documentSaveState"
import type { UpdateFailureKind } from "./updateCoordinator"
import { createTauriUpdateAdapter, type UpdateAdapter } from "./updateAdapter"
import { runMenuCommand } from "./commands"
import { isMacOS } from "./platform"
import { AppMenu } from "./AppMenu"
import { defaultServices, errorMessage, type DesktopServices } from "./desktopServices"
import { logUpdateStartupFailure } from "./logging"
import { useWorkspaceWatcher } from "./useWorkspaceWatcher"
import { useGlobalShortcuts } from "./useGlobalShortcuts"
import { useDocumentAppearance, useShellEffects } from "./useShellEffects"
import { useAppLifecycleEffects } from "./useAppLifecycleEffects"
import { useAppWorkspaceRuntime } from "./useAppWorkspaceRuntime"
import { AppSidebar } from "./AppSidebar"
import { AppOutlinePanel } from "./AppOutlinePanel"
import { AppCanvas } from "./AppCanvas"
import { AppOverlays } from "./AppOverlays"
import { useMediaLightbox } from "./useMediaLightbox"
import { AppStatusBar } from "./AppStatusBar"
import { TopBar } from "./TopBar"
import { visibleRows } from "./fileTreeState"
import { clampSidebarWidth, writeSidebarWidth } from "./sidebarResize"
import { t as localeT, useT } from "./i18n"
import { SAFE_MODE_BYTES, SAFE_MODE_LINES, SIDEBAR_DEFAULT_WIDTH } from "./constants"
import "./styles.css"

export type { DesktopServices, RecoveryRecord } from "./desktopServices"

interface AppProps {
  services?: DesktopServices
  autosaveMs?: number
  watchMs?: number
  docMaterializeMs?: number
  updateAdapter?: UpdateAdapter
  logUpdateFailure?: (failure: UpdateFailureKind) => void
}

const DOC_MATERIALIZE_MS = 250

export default function App(props: AppProps) {
  const {
    services = defaultServices,
    autosaveMs = 1500,
    watchMs = 30000,
    docMaterializeMs = DOC_MATERIALIZE_MS,
    updateAdapter = createTauriUpdateAdapter(),
    logUpdateFailure = logUpdateStartupFailure,
  } = props
  const t = useT()

  const [editorStatusStore] = useState(createEditorStatusStore)
  const [store] = useState(createDocumentStore)
  const [registry] = useState(createEditorRegistry)
  const [documentScaleRegistry] = useState(() => createDocumentScaleRegistry({
    safeModeLines: SAFE_MODE_LINES,
    safeModeBytes: SAFE_MODE_BYTES,
  }))
  const [documentIndex] = useState(() => createDocumentIndexClient({
    onError: event => services.reportError(errorMessage(localeT("outline.error"), event.message)),
  }))
  const [outlineController] = useState(() => createOutlineController({
    store, documentIndex,
  }))
  const [recoveryWriter] = useState(createRecoveryWriter)

  const workspace = useWorkspace(store)
  const dirtyIds = useDirtyTabIds(store)
  const saveStateByTab = useSaveStateByTab(store)
  const normalizationByTab = useNormalizationByTab(store)
  const session = activeSession(workspace)
  const sessionRef = useRef<EditorSession>(session)
  sessionRef.current = session
  const activeFilePath = sessionPath(session)
  const lightbox = useMediaLightbox(workspace.activeId, session.documentId)

  const chrome = useAppChrome({ services, registry, documentIndex })
  const {
    transientStatus, setTransientStatus, showTransientStatus,
    updateState, setUpdateState, updateStatus, setUpdateStatus,
    openingRef, mountedRef, settings, setSettings, settingsRef, settingsSaveRef,
    logState, handleSaveSettings,
    settingsOpen, setSettingsOpen, aboutOpen, setAboutOpen,
    theme, setTheme, themeSyncReady, setThemeSyncReady, customCss, setCustomCss,
    focusMode, setFocusMode, sidebarOpen, setSidebarOpen, sidebarWidth, setSidebarWidth,
    outlineOpen, setOutlineOpen, typewriter, setTypewriter, sourceMode, setSourceMode,
    openingProgress, setOpeningProgress, openingLabel, setOpeningLabel,
    paletteOpen, setPaletteOpen, quickOpenState, setQuickOpenState,
    largeDocNotices, setLargeDocNotice, conflictFocusToken, setConflictFocusToken,
    skippedMarkersMessage, showSkippedMarkersStatus, applySpellcheck, applyAutoPair,
    applyMarkdownSyntax, applyTabSize, applyEditorSettings,
  } = chrome
  const {
    treeModel, treeModelRef, treeErrorSignaturesRef, treePollInFlightRef,
    pendingListDirsRef, recentsRef, pendingJumpRef, pendingFocusRef,
    tabSaveQueuesRef, operationSeqRef, pollReadFailures,
    saveFileRef, saveCopyRef, requestCloseTabRef, activateTabRef, resetTabDocumentRef,
    updateCoordinatorRef, openCoordinatorRef, expandToPathRef,
    commitWorkspace, commitTree, commitNormalization, commitSaveState,
    tabById, reportUserError, rememberRecent, clearRecents, revealFolder, isActiveSafeMode,
    autosave, views, tabs, adoptRecovery,
  } = useAppWorkspaceRuntime({
    services,
    store,
    registry,
    documentScaleRegistry,
    documentIndex,
    editorStatusStore,
    outlineController,
    recoveryWriter,
    dirtyIds,
    autosaveMs,
    docMaterializeMs,
    sessionRef,
    settingsRef,
    mountedRef,
    setLargeDocNotice,
    setSourceMode,
    setTransientStatus,
    setOpeningLabel,
    setOpeningProgress,
    onInspectMedia: lightbox.open,
  })

  const coordinators = useDocumentCoordinators({
    services,
    store,
    registry,
    views,
    tabs,
    documentScaleRegistry,
    recoveryWriter,
    autosaveSchedule: autosave.schedule,
    autosaveCancel: autosave.cancel,
    settings,
    theme,
    customCss,
    t,
    isActiveSafeMode,
    folder: workspace.folder,
    updateCoordinatorRef,
    openCoordinatorRef,
    saveFileRef,
    saveCopyRef,
    requestCloseTabRef,
    resetTabDocumentRef,
    activateTabRef,
    expandToPathRef,
    sessionRef,
    openingRef,
    mountedRef,
    tabSaveQueues: tabSaveQueuesRef.current,
    operationSeq: operationSeqRef,
    pollReadFailures: pollReadFailures.current,
    treeModelRef,
    commitTree,
    treeErrorSignatures: treeErrorSignaturesRef.current,
    treePollInFlight: treePollInFlightRef,
    pendingListDirs: pendingListDirsRef.current,
    pendingFocusRef,
    tabById,
    commitWorkspace,
    commitNormalization,
    commitSaveState,
    revealFolder,
    rememberRecent,
    reportUserError,
    showTransientStatus,
    setConflictFocusToken,
    onSkippedMarkers: showSkippedMarkersStatus,
    setTheme,
    setCustomCss,
    setFocusMode,
    setSettingsOpen,
    setSidebarOpen,
    setOutlineOpen,
    setTypewriter,
    setAboutOpen,
    setOpeningLabel,
    setOpeningProgress,
    setQuickOpenState,
    clearRecents,
  })
  const {
    conflictSave, openCoordinator, treeActions, commands, commandsRef,
    acceptNormalization, keepOriginalNumbers, openRecent, chooseFolder, pollFileTabs,
    search, findReplace, history,
  } = coordinators

  const openRecentRef = useRef(openRecent)
  openRecentRef.current = openRecent
  expandToPathRef.current = treeActions.expandToPath
  const openExternalRef = useRef((path: string) => openCoordinator.openExternal(path))

  useWorkspaceWatcher({
    services,
    watchMs,
    folder: workspace.folder,
    tabs: workspace.tabs,
    searchOpen: search.open,
    treeActions,
    commitTree,
    pollFileTabs,
  })

  const modalChromeOpenRef = useRef(false)
  modalChromeOpenRef.current =
    paletteOpen || quickOpenState.open || search.open || settingsOpen || aboutOpen ||
    lightbox.target !== null
  const dialogOpenRef = useRef(false)
  dialogOpenRef.current =
    settingsOpen || aboutOpen || history.state.open || paletteOpen || quickOpenState.open ||
    lightbox.target !== null
  const openingLabelRef = useRef<string | null>(null)
  openingLabelRef.current = openingLabel
  const cancelOpeningRef = useRef(openCoordinator.cancelOpening)
  cancelOpeningRef.current = openCoordinator.cancelOpening

  useGlobalShortcuts({
    services,
    find: findReplace,
    commandsRef,
    openRecentRef,
    openExternalRef,
    openingLabelRef,
    cancelOpeningRef,
    isModalChromeOpen: () => modalChromeOpenRef.current,
    isDialogOpen: () => dialogOpenRef.current,
    togglePalette: () => setPaletteOpen(open => !open),
  })

  const updateActions = useAppLifecycleEffects({
    services,
    store,
    registry,
    views,
    tabs,
    documentScaleRegistry,
    recoveryWriter,
    mountedRef,
    openExternalRef,
    updateCoordinatorRef,
    updateAdapter,
    logUpdateFailure,
    setUpdateState,
    setUpdateStatus,
    commitWorkspace,
    getSettings: () => settingsRef.current,
    commitSettings: next => { settingsRef.current = next; setSettings(next) },
    commitTheme: setTheme,
    setThemeSyncReady: () => setThemeSyncReady(true),
    applySpellcheck, applyAutoPair, applyMarkdownSyntax, applyTabSize, applyEditorSettings,
    adoptRecovery,
    markRestartConflict: coordinators.markRestartConflict,
    saveTab: tabId => saveFileRef.current(tabId, "explicit"),
    isOpening: () => openingRef.current,
    resetDisposed: () => {
      documentIndex.reset()
      outlineController.reset()
    },
    dispose: () => {
      autosave.dispose()
      outlineController.dispose()
      documentIndex.dispose()
      openCoordinator.dispose()
    },
  })

  useDocumentAppearance({
    settings, theme, themeSyncReady, customCss, typewriter, focusMode, services,
  })

  useShellEffects({
    services, registry, views, statusStore: editorStatusStore,
    typewriter, focusMode, sourceMode, sidebarOpen, outlineOpen,
    activeTabId: workspace.activeId, recentsRef, setSidebarWidth, setSourceMode,
  })

  function commitSidebarWidth(px: number): void {
    setSidebarWidth(px)
    writeSidebarWidth(px)
  }

  function resetSidebarWidth(): void {
    commitSidebarWidth(clampSidebarWidth(SIDEBAR_DEFAULT_WIDTH, window.innerWidth))
  }

  const activeSaveState = tabSaveState(saveStateByTab, workspace.activeId)
  const activeNormalization = normalizationByTab[workspace.activeId]
  const bannerKind = topBanner(activeSaveState, activeNormalization !== undefined)
  const saveErrorCode = conflictSave.saveErrorCodeFor(activeSaveState, workspace.activeId)
  const conflictIds = workspace.tabs
    .filter(tab => tabHasConflict(saveStateByTab[tab.id]))
    .map(tab => tab.id)
  const treeRows = useMemo(
    () => workspace.folder ? visibleRows(workspace.folder, treeModel) : [],
    [workspace.folder, treeModel],
  )

  return (
    <div className={`app theme-${theme}${focusMode ? " is-focus" : ""}`}>
      {!isMacOS() ? (
        <AppMenu
          getRecents={() => recentsRef.current}
          onCommand={id => runMenuCommand(id, commandsRef.current, {
            openRecent: path => { void openRecentRef.current(path) },
          })}
          viewState={{
            source: sourceMode,
            sidebar: sidebarOpen,
            outline: outlineOpen,
            typewriter,
            focus: focusMode,
          }}
        />
      ) : null}
      <TopBar
        workspace={workspace.folder}
        filePath={activeFilePath}
        tabs={workspace.tabs}
        activeId={workspace.activeId}
        dirtyIds={dirtyIds}
        conflictIds={conflictIds}
        sidebarOpen={sidebarOpen}
        onToggleSidebar={() => setSidebarOpen(open => !open)}
        onFocusTab={tabs.activateTab}
        onCloseTab={tabs.requestCloseTab}
        onNewTab={tabs.newTab}
      />
      <div className="workspace-body">
        <AppSidebar
          services={services}
          open={sidebarOpen}
          width={sidebarWidth}
          folder={workspace.folder}
          rows={treeRows}
          tabs={workspace.tabs}
          dirtyIds={dirtyIds}
          activePath={activeFilePath}
          activeTabId={workspace.activeId}
          search={search}
          onResize={setSidebarWidth}
          onCommitWidth={commitSidebarWidth}
          onResetWidth={resetSidebarWidth}
          onOpenHit={hit => {
            pendingJumpRef.current = { line: hit.line, path: hit.path }
            void openCoordinator.openPath(hit.path, true)
          }}
          onOpenFile={path => void openCoordinator.openPath(path, true)}
          onOpenFolder={() => void chooseFolder()}
          onToggleDir={path => void treeActions.toggleDir(path)}
          onSearch={() => search.setOpen(true)}
          onCreateFile={services.createMarkdown ? treeActions.createTreeFile : undefined}
          onCreateFolder={services.createDir ? treeActions.createTreeFolder : undefined}
          onSuggestName={services.listDir ? treeActions.suggestName : undefined}
          onRename={services.renamePath ? treeActions.renameTreeEntry : undefined}
          onEditError={message => services.reportError(message)}
          onDelete={entry => void treeActions.deleteTreeEntry(entry)}
          onReveal={path => {
            void services.revealInFinder?.(path)?.catch(error => {
              services.reportError(errorMessage(t("error.revealFailed"), error))
            })
          }}
          onCollapse={() => setSidebarOpen(false)}
        />
        <AppOutlinePanel
          store={store}
          registry={registry}
          outline={outlineController}
          statusStore={editorStatusStore}
          outlineOpen={outlineOpen}
          onToggleOutline={() => setOutlineOpen(open => !open)}
        />
        <AppCanvas
          services={services}
          store={store}
          registry={registry}
          find={findReplace}
          isSafeMode={isActiveSafeMode}
          tabs={workspace.tabs}
          activeTabId={workspace.activeId}
          activeView={registry.getActiveView()}
          bannerKind={bannerKind}
          activeSaveState={activeSaveState}
          saveErrorCode={saveErrorCode}
          activeNormalization={activeNormalization}
          normalizationBusy={(activeNormalization?.action ?? "idle") !== "idle"}
          skippedMarkersMessage={skippedMarkersMessage}
          transientStatus={transientStatus}
          largeDocNotice={largeDocNotices[workspace.activeId] ?? null}
          updateState={updateState}
          updateBannerHidden={updateStatus.bannerHidden}
          updateActions={updateActions}
          conflict={{
            diffOpenTabId: conflictSave.diffOpenTabId,
            diffRefreshed: conflictSave.diffRefreshed,
            conflictFocusToken,
            onConflictAction: action => conflictSave.onConflictAction(action, workspace.activeId),
            onDiffClose: conflictSave.closeDiff,
            onDiskFingerprintChange: conflictSave.handleDiskFingerprintChange,
          }}
          onAcceptNormalization={acceptNormalization}
          onKeepOriginalNumbers={keepOriginalNumbers}
          onDismissLargeDoc={() => setLargeDocNotice(null, workspace.activeId)}
          onFocusBlockedTab={tabId => tabs.activateTab(tabId)}
          getLocalContents={() => store.getTabDoc(store.getWorkspace().activeId)}
        />
      </div>
      <AppStatusBar
        statusStore={editorStatusStore}
        store={store}
        documentScaleRegistry={documentScaleRegistry}
        documentIndex={documentIndex}
        getActiveLines={() => {
          try { return registry.getActiveView()?.state.doc.lines ?? 0 } catch { return 0 }
        }}
        normalizationReviewRequired={bannerKind === "normalization"}
        saveStatus={saveStatusLabel(activeSaveState)}
        workspace={workspace.folder}
        filePath={activeFilePath}
        onOpenSettings={() => setSettingsOpen(true)}
        onRevealPath={services.revealInFinder
          ? path => {
              void services.revealInFinder?.(path)?.catch(error => {
                services.reportError(errorMessage(t("error.revealFailed"), error))
              })
            }
          : undefined}
        updateState={updateState}
        updateBannerHidden={updateStatus.bannerHidden}
        onRevealUpdateBanner={updateActions.revealBanner}
        getActiveView={() => registry.getActiveView()}
      />
      <AppOverlays
        services={services}
        openCoordinator={openCoordinator}
        openingLabel={openingLabel}
        openingProgress={openingProgress}
        paletteOpen={paletteOpen}
        commands={commands}
        onClosePalette={() => setPaletteOpen(false)}
        quickOpen={quickOpenState}
        folder={workspace.folder}
        onChooseRecent={path => { void openRecentRef.current(path) }}
        history={history}
        settingsOpen={settingsOpen}
        settings={settings}
        logState={logState}
        onSaveSettings={handleSaveSettings}
        onCloseSettings={() => setSettingsOpen(false)}
        onRestartForLogging={() => {
          void restartToApplyLogging(services, () => settingsSaveRef.current)
        }}
        updateState={updateState}
        updateStatus={updateStatus}
        updateActions={updateActions}
        aboutOpen={aboutOpen}
        onCloseAbout={() => setAboutOpen(false)}
        lightboxTarget={lightbox.target}
        onCloseLightbox={lightbox.close}
      />
    </div>
  )
}
