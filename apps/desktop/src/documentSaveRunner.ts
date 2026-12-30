import type { EditorView } from "@codemirror/view"
import type {
  DiskSnapshot,
  DocumentErrorCode,
  DocumentCommandError,
  ExistingDiskSnapshot,
  ExpectedDocumentVersion,
  SaveDocumentOptions,
  SaveDocumentResult,
} from "./desktopServices"
import type { ReconcileOutcome } from "./externalSync"
import { toDocumentCommandError } from "./desktopServices"
import {
  applyDivergence,
  beginSave,
  clearDivergence,
  completeSave,
  failSave,
  initialSaveState,
  tabSaveState,
  updateTabSaveState,
  type DocumentSaveState,
  type SaveStateByTab,
} from "./documentSaveState"
import {
  allocateOperationId,
  canAutosave,
  divergenceFromSaveResult,
  expectedVersionFor,
  isCurrentSaveTarget,
  type SaveOperationCapture,
} from "./documentSaveCoordinator"
import {
  completeAccept,
  prepareTabSave,
  resyncTabNormalization,
  type SaveTrigger,
} from "./normalizationCoordinator"
import type { NormalizationByTab } from "./normalizationState"
import { markSaved, recoveryKey, sessionAssetToken, sessionContentLoaded, sessionDirty, sessionPath, sessionVersion, type EditorSession } from "./session"
import { replaceTabSession, revokeDocumentAssetsIfClosed, samePath, type Workspace } from "./workspace"
import { setEditorDocumentContext } from "./Editor"
import { t } from "./i18n"

export type SaveMode =
  | { readonly kind: "current" }
  | { readonly kind: "saveAs" }
  | { readonly kind: "overwrite"; readonly expected: ExpectedDocumentVersion }
  | { readonly kind: "recreate" }

export const DURABILITY_WARNING =
  "save.durabilityWarning"
export const SAVE_COPY_SAME_PATH_KEY = "conflict.saveCopy.samePath"

export type SaveStatusLabel = "idle" | "saving" | "save failed" | "conflict"

export function saveStatusLabel(state: DocumentSaveState): SaveStatusLabel {
  if (state.lifecycle.kind === "saving") return "saving"
  if (state.lifecycle.kind === "saveFailed") return "save failed"
  if (state.divergence.kind !== "none") return "conflict"
  return "idle"
}

export interface DocumentSaveHost {
  readonly isOpening: () => boolean
  readonly onSaved?: (path: string) => void
  readonly onSavedAs?: (path: string) => void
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
  readonly pickSavePath: () => Promise<string | null>
  readonly saveDocument: (
    path: string,
    contents: string,
    expected: ExpectedDocumentVersion,
    options?: SaveDocumentOptions,
  ) => Promise<SaveDocumentResult>
  readonly readDocument: (path: string) => Promise<DiskSnapshot>
  readonly readDocumentVersion: (path: string) => Promise<ExpectedDocumentVersion>
  readonly reconcile: (tabId: number, disk: ExistingDiskSnapshot) => ReconcileOutcome
  readonly waitExternalSnapshot?: (tabId: number) => Promise<void>
  readonly revokeDocumentAssets?: (documentPath: string, activePaths: readonly string[]) => Promise<void>
  readonly revealFolder: (path: string) => void
  readonly rememberRecent: (path: string) => void
  readonly syncDoc: (doc: string, tabId: number) => void
  readonly clearRecovery: (key: string) => void
  readonly clearMergeReview?: (tabId: number) => void
  readonly cancelPendingRecovery?: (tabId: number) => Promise<void>
  readonly operationSeq: { current: number }
  readonly enqueue: (tabId: number, work: () => Promise<void>) => Promise<void>
  readonly onDurabilityWarning: () => void
  readonly incrementFocusToken: () => void
  readonly logReadFailed: (error: unknown) => void
  readonly reportStatus: (message: string) => void
  readonly onSaveFailed?: (
    tabId: number,
    code: DocumentErrorCode,
    message: string,
  ) => void
}

function expectedForMode(
  tab: EditorSession,
  mode: SaveMode,
): ExpectedDocumentVersion {
  switch (mode.kind) {
    case "overwrite":
      return mode.expected
    case "recreate":
      return { kind: "missing" }
    case "saveAs":
    case "current":
      return expectedVersionFor(tab)
  }
}

function resolveTargetPath(
  tab: EditorSession,
  mode: SaveMode,
  pickedPath: string | null,
): string | null {
  if (mode.kind === "saveAs" || tab.persistence.kind === "untitled") {
    return pickedPath
  }
  return sessionPath(tab)
}

function userFacingSaveError(error: DocumentCommandError): string {
  return error.message || t("error.save.failed")
}

function shouldReportPathError(code: DocumentCommandError["code"]): boolean {
  return code !== "readFailed"
}

export function createGuardedDocumentSaver(host: DocumentSaveHost) {
  return async function saveFile(
    tabId: number,
    trigger: SaveTrigger,
    saveAsOrMode: SaveMode | boolean = false,
  ): Promise<void> {
    const saveAs = saveAsOrMode === true
    const mode: SaveMode = typeof saveAsOrMode === "object"
      ? saveAsOrMode
      : { kind: "current" }
    if (host.isOpening()) return
    const requestedTab = host.getTab(tabId)
    if (requestedTab && !sessionContentLoaded(requestedTab)) return
    const effectiveMode = saveAs ? { kind: "saveAs" as const } : mode
    const saveState = tabSaveState(host.getSaveStates(), tabId)
    if (
      trigger === "explicit"
      && effectiveMode.kind === "current"
      && saveState.divergence.kind !== "none"
    ) {
      host.incrementFocusToken()
      return
    }
    const prepared = prepareTabSave(
      tabId,
      trigger,
      host.getTab(tabId),
      host.getView(tabId),
      host.getContents(tabId),
      host.getNormalization(),
    )
    if (!prepared) return
    if (trigger === "autosave") {
      const tab = host.getTab(tabId)
      if (!tab) return
      const input = {
        tabId,
        dirty: sessionDirty(tab, host.getContents(tabId)),
        hasPath: sessionPath(tab) !== null,
        normalization: host.getNormalization(),
        saveState,
      }
      if (!canAutosave(input)) return
    }
    if (prepared.nextNormalization !== host.getNormalization()) {
      host.setNormalization(prepared.nextNormalization)
    }
    const { view, documentId, snapshot, docAtStart, capture } = prepared
    const operationId = allocateOperationId(host.operationSeq)
    const saveCapture: SaveOperationCapture = {
      tabId,
      documentId,
      view,
      operationId,
      normalizationId: capture?.normalizationId ?? null,
    }
    const resync = () => {
      if (!capture) return
      host.setNormalization(resyncTabNormalization(
        host.getNormalization(), capture.tabId, capture.view,
      ))
    }
    const stillTarget = () => isCurrentSaveTarget(
      saveCapture, host.getWorkspace(), host.getViews(),
    )
    const commitSaved = async (
      targetPath: string,
      pickedPath: string | null,
      savedSnapshot: string,
      savedDocAtStart: EditorView["state"]["doc"],
      savedView: EditorView,
      savedOpId: number,
      savedCapture: typeof capture,
      currentState: DocumentSaveState,
      result: Extract<SaveDocumentResult, { status: "saved" }>,
    ): Promise<void> => {
      const currentTab = host.getTab(tabId)
      if (!currentTab) return
      host.clearMergeReview?.(tabId)
      const previousPath = sessionPath(currentTab)
      const previousRecoveryKey = recoveryKey(currentTab)
      const saved = markSaved(currentTab, targetPath, savedSnapshot, result.version, result.assetToken)
      const savedRecoveryKey = recoveryKey(saved)
      const updatedWorkspace = replaceTabSession(host.getWorkspace(), saved)
      host.setWorkspace(updatedWorkspace)
      try {
        setEditorDocumentContext(savedView, targetPath, sessionAssetToken(saved))
      } catch {
        void 0
      }
      if (previousPath !== null && !samePath(previousPath, targetPath)) {
        revokeDocumentAssetsIfClosed(host.revokeDocumentAssets, previousPath, updatedWorkspace)
      }
      host.revealFolder(targetPath)
      host.rememberRecent(targetPath)
      host.onSaved?.(targetPath)
      if (pickedPath) host.onSavedAs?.(targetPath)
      host.syncDoc(
        savedView.state.doc === savedDocAtStart ? savedSnapshot : savedView.state.doc.toString(),
        tabId,
      )
      host.clearRecovery(savedRecoveryKey)
      if (previousRecoveryKey !== savedRecoveryKey) {
        await host.cancelPendingRecovery?.(tabId)
        host.clearRecovery(previousRecoveryKey)
      }
      host.setSaveStates(updateTabSaveState(
        host.getSaveStates(),
        tabId,
        clearDivergence(completeSave(currentState, savedOpId)),
      ))
      if (result.durability === "directorySyncFailed") {
        host.onDurabilityWarning()
      }
      if (savedCapture) {
        const done = completeAccept(
          savedCapture, host.getWorkspace(), host.getViews(), host.getNormalization(),
        )
        host.setNormalization(done.nextState)
        if (done.transaction) savedView.dispatch(done.transaction)
      }
    }
    const retryExplicitMergedSave = async (targetPath: string): Promise<void> => {
      const retryTab = host.getTab(tabId)
      if (!retryTab || !sessionDirty(retryTab, host.getContents(tabId))) return
      const retryPrepared = prepareTabSave(
        tabId,
        "explicit",
        retryTab,
        host.getView(tabId),
        host.getContents(tabId),
        host.getNormalization(),
      )
      if (!retryPrepared) return
      if (retryPrepared.nextNormalization !== host.getNormalization()) {
        host.setNormalization(retryPrepared.nextNormalization)
      }
      const retryOpId = allocateOperationId(host.operationSeq)
      const retrySaveCapture: SaveOperationCapture = {
        tabId,
        documentId: retryPrepared.documentId,
        view: retryPrepared.view,
        operationId: retryOpId,
        normalizationId: retryPrepared.capture?.normalizationId ?? null,
      }
      const retryResync = () => {
        if (!retryPrepared.capture) return
        host.setNormalization(resyncTabNormalization(
          host.getNormalization(), retryPrepared.capture.tabId, retryPrepared.capture.view,
        ))
      }
      const retryStillTarget = () => isCurrentSaveTarget(
        retrySaveCapture, host.getWorkspace(), host.getViews(),
      )
      host.setSaveStates(updateTabSaveState(
        host.getSaveStates(),
        tabId,
        beginSave(tabSaveState(host.getSaveStates(), tabId), retryOpId, retryPrepared.snapshot),
      ))
      try {
        await host.waitExternalSnapshot?.(tabId)
        const latestTab = host.getTab(tabId)
        if (!latestTab || !retryStillTarget()) {
          retryResync()
          return
        }
        const retryResult = await host.saveDocument(
          targetPath,
          retryPrepared.snapshot,
          expectedVersionFor(latestTab),
        )
        if (!retryStillTarget()) {
          retryResync()
          return
        }
        const retryState = tabSaveState(host.getSaveStates(), tabId)
        if (retryState.lifecycle.kind !== "saving" || retryState.lifecycle.operationId !== retryOpId) {
          return
        }
        if (retryResult.status === "saved") {
          await commitSaved(
            targetPath,
            null,
            retryPrepared.snapshot,
            retryPrepared.docAtStart,
            retryPrepared.view,
            retryOpId,
            retryPrepared.capture,
            retryState,
            retryResult,
          )
          return
        }
        const retryDivergence = divergenceFromSaveResult(retryResult, retryPrepared.snapshot)
        if (!retryDivergence) return
        host.setSaveStates(updateTabSaveState(
          host.getSaveStates(),
          tabId,
          applyDivergence(completeSave(retryState, retryOpId), retryDivergence),
        ))
        retryResync()
      } catch (error) {
        retryResync()
        throw error
      }
    }
    await host.enqueue(tabId, async () => {
      host.setSaveStates(updateTabSaveState(
        host.getSaveStates(),
        tabId,
        beginSave(tabSaveState(host.getSaveStates(), tabId), operationId, snapshot),
      ))
      try {
        if (!stillTarget()) {
          resync()
          return
        }
        const queuedTab = host.getTab(tabId)
        if (!queuedTab) {
          resync()
          return
        }
        const pickedPath = effectiveMode.kind === "saveAs" || queuedTab.persistence.kind === "untitled"
          ? await host.pickSavePath()
          : null
        const targetPath = resolveTargetPath(queuedTab, effectiveMode, pickedPath)
        if (!targetPath || !stillTarget()) {
          resync()
          host.setSaveStates(updateTabSaveState(
            host.getSaveStates(),
            tabId,
            completeSave(tabSaveState(host.getSaveStates(), tabId), operationId),
          ))
          return
        }
        let expected = expectedForMode(queuedTab, effectiveMode)
        if (effectiveMode.kind === "saveAs" || queuedTab.persistence.kind === "untitled") {
          const probe = await host.readDocumentVersion(targetPath)
          expected = probe.kind === "existing"
            ? { kind: "existing", version: probe.version }
            : { kind: "missing" }
        }
        await host.waitExternalSnapshot?.(tabId)
        if (!stillTarget()) {
          resync()
          return
        }
        const result = await host.saveDocument(targetPath, snapshot, expected)
        if (!stillTarget()) {
          resync()
          return
        }
        const currentState = tabSaveState(host.getSaveStates(), tabId)
        if (currentState.lifecycle.kind !== "saving"
          || currentState.lifecycle.operationId !== operationId) {
          return
        }
        if (result.status === "saved") {
          await commitSaved(
            targetPath,
            pickedPath,
            snapshot,
            docAtStart,
            view,
            operationId,
            capture,
            currentState,
            result,
          )
          return
        }
        const divergence = divergenceFromSaveResult(result, snapshot)
        if (!divergence) return
        const currentPath = sessionPath(queuedTab)
        if (
          divergence.kind === "contentConflict"
          && effectiveMode.kind === "current"
          && queuedTab.persistence.kind === "file"
          && currentPath !== null
          && samePath(currentPath, targetPath)
        ) {
          host.setSaveStates(updateTabSaveState(
            host.getSaveStates(),
            tabId,
            completeSave(currentState, operationId),
          ))
          resync()
          const outcome = host.reconcile(tabId, divergence.disk)
          if (outcome === "conflict") return
          if (outcome === "applied") {
            if (trigger === "explicit") await retryExplicitMergedSave(targetPath)
            return
          }
        }
        host.setSaveStates(updateTabSaveState(
          host.getSaveStates(),
          tabId,
          applyDivergence(completeSave(currentState, operationId), divergence),
        ))
        resync()
      } catch (error) {
        resync()
        const cmd = toDocumentCommandError(error)
        if (cmd.code === "readFailed") {
          host.logReadFailed(error)
          host.setSaveStates(updateTabSaveState(
            host.getSaveStates(),
            tabId,
            completeSave(tabSaveState(host.getSaveStates(), tabId), operationId),
          ))
          return
        }
        if (!shouldReportPathError(cmd.code)) {
          host.setSaveStates(updateTabSaveState(
            host.getSaveStates(),
            tabId,
            completeSave(tabSaveState(host.getSaveStates(), tabId), operationId),
          ))
          return
        }
        host.setSaveStates(updateTabSaveState(
          host.getSaveStates(),
          tabId,
          failSave(
            tabSaveState(host.getSaveStates(), tabId),
            operationId,
            userFacingSaveError(cmd),
          ),
        ))
        host.onSaveFailed?.(tabId, cmd.code, userFacingSaveError(cmd))
      }
    })
  }
}

export function createSaveCopy(host: Pick<
  DocumentSaveHost,
  | "getTab"
  | "getContents"
  | "pickSavePath"
  | "readDocumentVersion"
  | "saveDocument"
  | "enqueue"
  | "reportStatus"
> & {
  readonly getWorkspace?: () => Workspace
  readonly revokeDocumentAssets?: DocumentSaveHost["revokeDocumentAssets"]
}) {
  return async function saveCopy(tabId: number): Promise<void> {
    const tab = host.getTab(tabId)
    if (!tab) return
    const pickedPath = await host.pickSavePath()
    if (!pickedPath) return

    const resolvedPath = sessionVersion(tab)?.resolvedPath ?? null
    if (resolvedPath !== null && samePath(resolvedPath, pickedPath)) {
      host.reportStatus(t(SAVE_COPY_SAME_PATH_KEY))
      return
    }

    const contents = host.getContents(tabId)
    await host.enqueue(tabId, async () => {
      try {
        let expected: ExpectedDocumentVersion
        try {
          const probe = await host.readDocumentVersion(pickedPath)
          expected = probe.kind === "existing"
            ? { kind: "existing", version: probe.version }
            : { kind: "missing" }
        } catch (error) {
          const cmd = toDocumentCommandError(error)
          host.reportStatus(userFacingSaveError(cmd))
          return
        }
        try {
          const result = await host.saveDocument(pickedPath, contents, expected, { retainGrant: false })
          if (result.status === "saved") {
            host.reportStatus(t("saveCopy.saved", { path: pickedPath }))
            return
          }
          host.reportStatus(t("saveCopy.failed"))
        } catch (error) {
          const cmd = toDocumentCommandError(error)
          host.reportStatus(userFacingSaveError(cmd))
        }
      } finally {
        if (host.getWorkspace) {
          revokeDocumentAssetsIfClosed(host.revokeDocumentAssets, pickedPath, host.getWorkspace())
        }
      }
    })
  }
}

export { createFileTabWatcher, type FileTabWatcherHost } from "./fileTabWatcher"

export function initialSaveStatesForTabs(tabs: readonly EditorSession[]): SaveStateByTab {
  const next: Record<number, DocumentSaveState> = {}
  for (const tab of tabs) {
    next[tab.id] = initialSaveState()
  }
  return next
}

export function tabHasConflict(state: DocumentSaveState | undefined): boolean {
  return state !== undefined && state.divergence.kind !== "none"
}
