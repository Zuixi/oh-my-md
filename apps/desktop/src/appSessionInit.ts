/**
 * One-shot startup sequence actions (App split plan P4).
 *
 * Three async flows that run once per mount, in the order the App mount
 * effect orchestrates them: settings load → per-window session shard
 * restore → main-gated draft-recovery prompt. The orchestration (pendingOpen
 * precedence, initLocale, main-window gating) stays in App.tsx — these are
 * just the bodies, injected with the host accessors they actually use.
 *
 * Host contract (documentOpen.ts precedent): modules must not capture stale
 * render closures, so every piece of App state is reached through a
 * getter/ref indirection (`*Ref.current` wiring lives in App).
 */
import type { AutoPairOptions, MarkdownSyntaxOptions } from "@omd/engine"
import {
  lazyFileSession, openSession, recoveryKey, sessionAssetToken, sessionPath,
  type EditorSession,
} from "./session"
import type { RecoveryDraft } from "./recoveryAdoption"
import {
  activeSession, addTab, focusTab, openFolder, replaceTabSession,
  type Workspace,
} from "./workspace"
import type { SavedSessionState } from "./sessionRestore"
import { DEFAULT_SETTINGS, sameAutoPair, sameMarkdownSyntax, type UserSettings } from "./settings"
import type { DesktopServices } from "./desktopServices"
import type { EditorSettingsUpdate } from "./Editor"
import type { TreeEntry } from "./fileTreeState"
import { getGlobalLogger } from "./logger"
import { keyField, pathField } from "./logPath"
import { clearRecoveryRecord } from "./recoveryCleanup"
import type { DocumentScaleRegistry } from "./documentScaleRegistry"
import type { AppTheme } from "./theme"
import { t } from "./i18n"
import { restoreHotExitTabs } from "./appSessionHotExit"

/** 启动序列的宿主访问器：仅列出三个流程实际用到的成员（宁少勿多）。 */
export interface AppSessionInitHost {
  readonly services: DesktopServices
  /** 档位登记（会话恢复主 tab 的字节数）。 */
  readonly documentScaleRegistry: DocumentScaleRegistry
  /** loadInitialSettings / restoreDraft 的卸载后写保护。 */
  isMounted(): boolean
  /** Hot-apply persisted settings to already mounted views. */
  applySpellcheck(on: boolean): void
  applyAutoPair(next: AutoPairOptions): void
  applyMarkdownSyntax?(next: MarkdownSyntaxOptions): void
  applyTabSize?(tabSize: number): void
  /** Coalesced editor reconfiguration for startup settings catch-up. */
  applyEditorSettings?(update: EditorSettingsUpdate): void
  /** settingsRef 读写 + setSettings/setTheme 提交。 */
  getSettingsState(): UserSettings
  commitSettings(next: UserSettings): void
  commitTheme(theme: AppTheme): void
  /** workspaceRef 读取与提交（restoreSavedSession 重建工作区）。 */
  getWorkspace(): Workspace
  commitWorkspace(next: Workspace): void
  /** Pre-populates the file tree with the validated root listing so the watcher skips a duplicate scan. */
  commitRestoredFolder?(folder: string, entries: readonly TreeEntry[]): void
  /** docsRef 读写（惰性 tab 占位、恢复后的 syncDoc）。 */
  getContents(tabId: number): string
  setContents(tabId: number, contents: string): void
  /** 主 tab 装载（经 resetTabDocumentRef 转发，防过期闭包）。 */
  resetTabDocument(session: EditorSession, contents: string): boolean
  /** Loads the tab holding `path` if the session restored it lazily, so its
   *  disk baseline/version exists before the draft is mounted. A failed load
   *  leaves it lazy and adoption falls back to a new tab. */
  ensureDraftTarget(path: string): Promise<void>
  /** Mounts one recovered draft (its matching tab, the pristine untitled tab,
   *  or a new tab) and returns the id of the tab that now holds it, or `null`
   *  when it could not be mounted (the record is kept). */
  adoptRecovery(draft: RecoveryDraft): number | null
  syncDoc(value: string, tabId: number): void
  ensureTabAssetToken?(tabId: number, path: string): void
  /** Optional hook notified when session restore succeeds. */
  markSessionRestored?(): void
  /** Called when reading persisted settings failed and defaults were substituted. */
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
        }
        if (
          diff.spellcheck !== undefined
          || diff.autoPair !== undefined
          || diff.markdownSyntax !== undefined
          || diff.tabSize !== undefined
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
    const hotExitTabs = state.hotExitTabs ?? []
    if (!state.folder && state.openPaths.length === 0 && hotExitTabs.length === 0) {
      return claimedRecoveryKeys
    }

    if (state.folder) {
      // 恢复的路径可能已被移动/删除（或换机恢复）：先用真实列举验证再采纳。
      // 失效会话整体丢弃并提示一次——绝不带着死路径进入工作区，让后续每次
      // 交互都重复报同一个错。
      let rootEntries: TreeEntry[] = []
      let folder = state.folder
      try {
        // Authorization MUST precede the listing: `list_dir` only serves
        // directories this window was granted, so a fire-and-forget grant
        // would make every restored workspace look missing.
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
      // Spec 05b：只整读 active（或第一个）路径，其余 tab 惰性占位、
      // 首次激活时再读（loadLazyTab）——避免启动时 N×大文件整读 + IPC 风暴。
      // 主路径经 resetTabDocument 装载：view 拿到内容并应用档位策略
      // （直接写 docsRef 的旧路径会把已挂载的空 view 留在屏幕上）。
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
    // Restoring a partial session is acceptable; losing the whole shard
    // silently is not. The caller still opens an empty workspace.
    getGlobalLogger().warn(
      "session",
      `session restore failed: ${error instanceof Error ? error.message : "unknown"}`,
    )
  }
  return claimedRecoveryKeys
}

/**
 * Deletes one record without letting a cleanup failure abort the loop. The
 * draft is already resolved (declined, empty, or mounted), so a failed delete
 * only means it is offered once more next launch; skipping the remaining
 * records would strand the user's other drafts.
 */
async function discardRecovery(services: DesktopServices, key: string): Promise<void> {
  await clearRecoveryRecord(services, key)
}

/**
 * Keeps an adopted draft durable under the tab's own key. The mounted content
 * is memory-only, so the source record may only be deleted once an equivalent
 * record exists under the key `recoveryWriter` will use from now on; when the
 * keys already match the existing record is that copy and must be kept.
 * `draftPath` is the envelope's recorded path: when the path's own tab could
 * not be loaded and adoption fell back to an untitled tab, the path is still
 * the draft's identity and the re-armed record must carry it, or the next
 * launch could no longer return the draft to its file tab.
 * Returns `true` when the old record may be deleted.
 */
async function rearmDraft(
  services: DesktopServices, recordKey: string, tab: EditorSession, contents: string,
  draftPath: string | null,
): Promise<boolean> {
  const key = recoveryKey(tab)
  if (key === recordKey) return false
  const write = services.writeRecovery
  if (!write) return false
  try {
    await write(key, draftPath ?? sessionPath(tab), contents)
    return true
  } catch {
    getGlobalLogger().warn("recovery", `could not re-arm draft ${keyField(key)}`)
    // The source record stays the durable copy.
    return false
  }
}

/**
 * Offers **every** recovery record, not just the first one. A record is
 * deleted only after the user declines it or after its draft has been
 * mounted and re-armed under the tab's key; a transient read failure keeps it
 * for the next launch.
 */
export async function restoreDrafts(
  host: AppSessionInitHost,
  claimedRecoveryKeys: ReadonlySet<string> = new Set(),
): Promise<void> {
  const { services } = host
  const records = await services.listRecoveries?.() ?? []
  if (!services.readRecovery) return
  for (const record of records) {
    // A Hot Exit already restored this buffer as a live tab; offering it again
    // would duplicate the user's work behind a crash prompt.
    if (claimedRecoveryKeys.has(record.key)) continue
    if (!services.confirmRestore?.(record.label)) {
      await discardRecovery(services, record.key)
      continue
    }
    let contents: string
    let path: string | null
    try {
      ({ contents, path } = await services.readRecovery(record.key))
    } catch {
      continue
    }
    if (contents === "") {
      await discardRecovery(services, record.key)
      continue
    }
    // A lazy tab must know its disk baseline before the draft replaces its
    // content: otherwise its persistence stays "not read" and the next
    // activation would refetch the file over the draft, after this record is gone.
    if (path !== null) {
      // A failed lazy load must not abort the remaining records: adoption then
      // simply falls back to a new tab (the draft is never lost).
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
    if (tab && tab.persistence.kind === "file" && sessionAssetToken(tab) === null) {
      host.ensureTabAssetToken?.(tab.id, tab.persistence.requestedPath)
    }
    if (tab && await rearmDraft(services, record.key, tab, contents, path)) {
      await discardRecovery(services, record.key)
    }
  }
}
