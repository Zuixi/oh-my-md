import type { AutoPairOptions, MarkdownSyntaxOptions } from "@omd/engine"
import {
  lazyFileSession, openSession, recoveryKey, sessionAssetToken, sessionPath, sessionVersion,
  type EditorSession,
} from "./session"
import type { RecoveryDraft } from "./recoveryAdoption"
import {
  activeSession, addTab, focusTab, openFolder, replaceTabSession,
  type Workspace,
} from "./workspace"
import type { SavedSessionState } from "./sessionRestore"
import type { EditorRegistry } from "./editorRegistry"
import { DEFAULT_SETTINGS, sameAutoPair, sameMarkdownSyntax, type UserSettings } from "./settings"
import type { DesktopServices, ExistingDiskSnapshot } from "./desktopServices"
import type { EditorSettingsUpdate } from "./Editor"
import type { TreeEntry } from "./fileTreeState"
import { getGlobalLogger } from "./logger"
import { keyField, pathField } from "./logPath"
import { clearRecoveryRecord } from "./recoveryCleanup"
import type { DocumentScaleRegistry } from "./documentScaleRegistry"
import type { AppTheme } from "./theme"
import { t } from "./i18n"
import { restoreHotExitTabs } from "./appSessionHotExit"

export interface AppSessionInitHost {
  readonly services: DesktopServices
  readonly documentScaleRegistry: DocumentScaleRegistry
  readonly registry?: EditorRegistry
  isMounted(): boolean
  applySpellcheck(on: boolean): void
  applyAutoPair(next: AutoPairOptions): void
  applyMarkdownSyntax?(next: MarkdownSyntaxOptions): void
  applyTabSize?(tabSize: number): void
  applyEditorSettings?(update: EditorSettingsUpdate): void
  getSettingsState(): UserSettings
  commitSettings(next: UserSettings): void
  commitTheme(theme: AppTheme): void
  getWorkspace(): Workspace
  commitWorkspace(next: Workspace): void
  commitRestoredFolder?(folder: string, entries: readonly TreeEntry[]): void
  getContents(tabId: number): string
  setContents(tabId: number, contents: string): void
  resetTabDocument(session: EditorSession, contents: string): boolean
  ensureDraftTarget(path: string): Promise<void>
  adoptRecovery(draft: RecoveryDraft): number | null
  markRestartConflict?(
    tabId: number,
    disk: ExistingDiskSnapshot,
    localSnapshot: string,
    baseFingerprint: string,
  ): void
  syncDoc(value: string, tabId: number): void
  ensureTabAssetToken?(tabId: number, path: string): void
  markSessionRestored?(): void
  onSettingsLoadFailed?(): void
}

export async function loadInitialSettings(host: AppSessionInitHost): Promise<UserSettings> {
  const { services } = host
  if (!services.getSettings) return DEFAULT_SETTINGS
  try {
    const saved = await services.getSettings()
    if (saved) {
      if (host.isMounted()) {
        const current = host.getSettingsState()
        const syntaxChanged = !sameMarkdownSyntax(saved.markdownSyntax, current.markdownSyntax)
        const diff: EditorSettingsUpdate = {
          ...(saved.spellcheck !== current.spellcheck ? { spellcheck: saved.spellcheck } : {}),
          ...(!sameAutoPair(saved.autoPair, current.autoPair) ? { autoPair: saved.autoPair } : {}),
          ...(syntaxChanged ? { markdownSyntax: saved.markdownSyntax } : {}),
          ...(saved.tabSize !== current.tabSize ? { tabSize: saved.tabSize } : {}),
          ...(saved.imageAlign !== current.imageAlign ? { imageAlign: saved.imageAlign } : {}),
        }
        if (
          diff.spellcheck !== undefined
          || diff.autoPair !== undefined
          || diff.markdownSyntax !== undefined
          || diff.tabSize !== undefined
          || diff.imageAlign !== undefined
        ) {
          if (host.applyEditorSettings) {
            host.applyEditorSettings(diff)
          } else {
            if (diff.spellcheck !== undefined) host.applySpellcheck(diff.spellcheck)
            if (diff.autoPair !== undefined) host.applyAutoPair(diff.autoPair)
            if (diff.markdownSyntax !== undefined) host.applyMarkdownSyntax?.(diff.markdownSyntax)
            if (diff.tabSize !== undefined) host.applyTabSize?.(diff.tabSize)
          }
        }
        host.commitSettings(saved)
        host.commitTheme(saved.theme)
      }
      return saved
    }
  } catch {
    host.onSettingsLoadFailed?.()
  }
  return DEFAULT_SETTINGS
}

export async function restoreSavedSession(
  host: AppSessionInitHost,
  prefetchedState?: Promise<SavedSessionState | null> | SavedSessionState | null,
): Promise<ReadonlySet<string>> {
  const claimedRecoveryKeys = new Set<string>()
  const { services, documentScaleRegistry } = host
  if (prefetchedState === undefined && !services.getSessionState) return claimedRecoveryKeys
  try {
    const state = prefetchedState !== undefined
      ? await prefetchedState
      : await services.getSessionState?.()
    if (!state) return claimedRecoveryKeys
    if (host.getSettingsState().restoreReadingPosition) {
      host.registry?.readingPositions.hydrate(state.readingPositions)
    }
    const hotExitTabs = state.hotExitTabs ?? []
    if (!state.folder && state.openPaths.length === 0 && hotExitTabs.length === 0) {
      return claimedRecoveryKeys
    }

    if (state.folder) {
      let rootEntries: TreeEntry[] = []
      let folder = state.folder
      try {
        if (services.allowWorkspaceDir) {
          const outcome = await services.allowWorkspaceDir(folder)
          if (outcome.kind !== "granted") {
            throw new Error("workspace directory was not authorized by user selection")
          }
          folder = outcome.folder
        }
        rootEntries = (await services.listDir?.(folder)) ?? []
      } catch {
        services.reportError(t("error.workspaceFolderMissing"))
        return claimedRecoveryKeys
      }
      host.commitRestoredFolder?.(folder, rootEntries)
      host.commitWorkspace(openFolder(host.getWorkspace(), folder))
    }

    if (hotExitTabs.length > 0) {
      await restoreHotExitTabs(host, state, hotExitTabs, claimedRecoveryKeys)
      return claimedRecoveryKeys
    }

    if (state.openPaths.length > 0) {
      const primary = state.activePath && state.openPaths.includes(state.activePath)
        ? state.activePath
        : state.openPaths[0]
      const ordered = [primary, ...state.openPaths.filter(path => path !== primary)]
      let activeTabId = host.getWorkspace().activeId
      let firstTabOpened = false
      let firstOpenedIndex = -1

      let primaryNeedsAssetToken: { readonly tabId: number; readonly path: string } | null = null

      for (let index = 0; index < ordered.length; index++) {
        const path = ordered[index]
        try {
          const snapshot = await services.readDocument(path)
          if (snapshot.kind === "missing") continue
          const updated = openSession(host.getWorkspace().tabs[0], snapshot)
          host.setContents(updated.id, snapshot.contents)
          documentScaleRegistry.setBytes(updated.id, snapshot.stats?.byteLength)
          documentScaleRegistry.setLines(updated.id, snapshot.docText?.lines ?? snapshot.stats?.lineCount)
          if (!host.resetTabDocument(updated, snapshot.contents)) {
            host.commitWorkspace(replaceTabSession(host.getWorkspace(), updated))
          }
          if (sessionAssetToken(updated) === null) {
            primaryNeedsAssetToken = { tabId: updated.id, path }
          }
          firstTabOpened = true
          firstOpenedIndex = index
          activeTabId = updated.id
          break
        } catch (error) {
          getGlobalLogger().warn(
            "session",
            `skipped unreadable session tab ${pathField(path)}: ${error instanceof Error ? error.message : "unknown"}`,
          )
        }
      }

      if (firstTabOpened) {
        let batched = host.getWorkspace()
        for (const path of ordered.slice(firstOpenedIndex + 1)) {
          batched = addTab(batched, lazyFileSession(batched.nextId, path))
        }
        const focused = focusTab(batched, activeTabId)
        host.commitWorkspace(focused)
        const active = activeSession(focused)
        host.syncDoc(host.getContents(active.id), active.id)
        if (primaryNeedsAssetToken) {
          host.ensureTabAssetToken?.(primaryNeedsAssetToken.tabId, primaryNeedsAssetToken.path)
        }
      }
    }
  } catch (error) {
    getGlobalLogger().warn(
      "session",
      `session restore failed: ${error instanceof Error ? error.message : "unknown"}`,
    )
  }
  return claimedRecoveryKeys
}

async function discardRecovery(services: DesktopServices, key: string): Promise<void> {
  await clearRecoveryRecord(services, key)
}

async function rearmDraft(
  services: DesktopServices, recordKey: string, tab: EditorSession, contents: string,
  draftPath: string | null, baseFingerprint: string | null | undefined,
): Promise<boolean> {
  const key = recoveryKey(tab)
  if (key === recordKey) return false
  const write = services.writeRecovery
  if (!write) return false
  try {
    await write(key, draftPath ?? sessionPath(tab), contents, baseFingerprint ?? null)
    return true
  } catch {
    getGlobalLogger().warn("recovery", `could not re-arm draft ${keyField(key)}`)
    return false
  }
}

export async function restoreDrafts(
  host: AppSessionInitHost,
  claimedRecoveryKeys: ReadonlySet<string> = new Set(),
): Promise<void> {
  const { services } = host
  const records = await services.listRecoveries?.() ?? []
  if (!services.readRecovery) return
  for (const record of records) {
    if (claimedRecoveryKeys.has(record.key)) continue
    if (!services.confirmRestore?.(record.label)) {
      await discardRecovery(services, record.key)
      continue
    }
    let contents: string
    let path: string | null
    let baseFingerprint: string | null | undefined
    try {
      ({ contents, path, baseFingerprint } = await services.readRecovery(record.key))
    } catch {
      continue
    }
    if (contents === "") {
      await discardRecovery(services, record.key)
      continue
    }
    if (path !== null) {
      try {
        await host.ensureDraftTarget(path)
      } catch {
        getGlobalLogger().warn("recovery", `could not load draft target ${pathField(path)}`)
      }
    }
    if (!host.isMounted()) return
    const tabId = host.adoptRecovery({ key: record.key, path, contents })
    if (tabId === null) continue
    const tab = host.getWorkspace().tabs.find(item => item.id === tabId)
    flagStaleDraftBase(host, tab, contents, baseFingerprint)
    if (tab && tab.persistence.kind === "file" && sessionAssetToken(tab) === null) {
      host.ensureTabAssetToken?.(tab.id, tab.persistence.requestedPath)
    }
    if (tab && await rearmDraft(services, record.key, tab, contents, path, baseFingerprint)) {
      await discardRecovery(services, record.key)
    }
  }
}

export function flagStaleDraftBase(
  host: Pick<AppSessionInitHost, "markRestartConflict">,
  tab: EditorSession | undefined,
  draft: string,
  baseFingerprint: string | null | undefined,
): void {
  if (!tab || !baseFingerprint || tab.persistence.kind !== "file") return
  const version = sessionVersion(tab)
  if (!version || version.fingerprint === baseFingerprint) return
  const disk: ExistingDiskSnapshot = {
    requestedPath: tab.persistence.requestedPath,
    contents: tab.persistence.savedContents,
    version,
  }
  host.markRestartConflict?.(tab.id, disk, draft, baseFingerprint)
}
