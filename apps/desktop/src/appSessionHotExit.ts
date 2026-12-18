import {
  createSession, lazyFileSession, openSession, recoveryKey, sessionAssetToken, sessionContentLoaded, sessionPath,
  type EditorSession,
} from "./session"
import { activeSession, replaceTabs } from "./workspace"
import type { HotExitTabEntry, SavedSessionState } from "./sessionRestore"
import type { DesktopServices, DiskSnapshot } from "./desktopServices"
import { getGlobalLogger } from "./logger"
import { keyField } from "./logPath"
import { clearRecoveryRecord } from "./recoveryCleanup"
import type { AppSessionInitHost } from "./appSessionInit"

interface RestoredHotExitTab {
  readonly tab: EditorSession
  readonly contents: string
  /** Recovery record this tab's contents came from, when the tab was dirty. */
  readonly draftKey: string | null
}

type PreparedHotExitEntry =
  | { readonly kind: "lazy"; readonly path: string }
  | {
      readonly kind: "opened"
      readonly snapshot: Extract<DiskSnapshot, { kind: "existing" }>
      readonly contents: string
      readonly draftKey: string | null
    }
  | { readonly kind: "untitled"; readonly contents: string; readonly draftKey: string }

/**
 * Rebuilds the window exactly as it was closed: every file tab in its original
 * order, every dirty untitled tab, the active tab, and the unsaved buffers
 * themselves. Nothing here prompts — a Hot Exit is a normal quit, so its
 * drafts are claimed rather than offered as crash orphans.
 */
export async function restoreHotExitTabs(
  host: AppSessionInitHost,
  state: SavedSessionState,
  entries: readonly HotExitTabEntry[],
  claimedRecoveryKeys: Set<string>,
): Promise<void> {
  const drafts = await readHotExitDrafts(host.services, entries)
  const activeIndex = state.activeTabIndex ?? 0
  const prepared = await Promise.all(entries.map((entry, index) => {
    const draft = entry.recoveryKey !== null ? drafts.get(entry.recoveryKey) ?? null : null
    return prepareHotExitEntry(host.services, entry, draft, index === activeIndex)
  }))

  // Ensure the active restored tab is always eagerly loaded. When the saved
  // active entry disappeared on disk, promote the first surviving lazy entry
  // before building tabs so the active editor is never left blank.
  const activePreparedIndex = await resolveActivePreparedIndex(
    host.services, entries, drafts, prepared, activeIndex,
  )
  if (activePreparedIndex === null) return

  const workspace = host.getWorkspace()
  // Reuse the pristine scratch tab's id ONLY for the first eager (non-lazy)
  // entry so its pre-mounted EditorView never attaches to an unloaded lazy tab
  // while preserving left-to-right view creation order.
  const firstEagerIndex = prepared.findIndex(item => item !== null && item.kind !== "lazy")
  const firstTabId = workspace.tabs[0]?.id ?? 1
  let nextTabId = Math.max(workspace.nextId, firstTabId + 1)
  const restored: RestoredHotExitTab[] = []
  let activeTabId: number | undefined

  for (let index = 0; index < prepared.length; index++) {
    const item = prepared[index]
    if (!item) continue
    const tabId = index === firstEagerIndex ? firstTabId : nextTabId++
    const tab = buildHotExitTab(host, item, tabId)
    restored.push(tab)
    if (index === activePreparedIndex) activeTabId = tab.tab.id
  }
  if (restored.length === 0) return

  host.commitWorkspace(replaceTabs(workspace, restored.map(item => item.tab), activeTabId))
  for (const item of restored) {
    // Lazy entries have no loaded content and must never own a mounted view or
    // materialized doc entry until `loadLazyTab` activates them.
    if (!sessionContentLoaded(item.tab)) continue
    host.setContents(item.tab.id, item.contents)
    // A reused tab id keeps the view created before the restore: it still holds
    // the pre-restore document identity and must be rebuilt from the restored
    // buffer. Other tabs get their view from ensureViews once the workspace
    // commits; resetTabDocument is a no-op for those.
    host.resetTabDocument(item.tab, item.contents)
    if (item.tab.persistence.kind === "file" && sessionAssetToken(item.tab) === null) {
      host.ensureTabAssetToken?.(item.tab.id, item.tab.persistence.requestedPath)
    }
  }
  const active = activeSession(host.getWorkspace())
  host.syncDoc(host.getContents(active.id), active.id)

  await Promise.all(
    restored
      .filter(item => item.draftKey !== null)
      .map(item => claimHotExitDraft(host, item, claimedRecoveryKeys)),
  )
}

async function resolveActivePreparedIndex(
  services: DesktopServices,
  entries: readonly HotExitTabEntry[],
  drafts: ReadonlyMap<string, { contents: string }>,
  prepared: (PreparedHotExitEntry | null)[],
  activeIndex: number,
): Promise<number | null> {
  if (activeIndex >= 0 && activeIndex < prepared.length && prepared[activeIndex] !== null) {
    return activeIndex
  }
  for (let index = 0; index < prepared.length; index++) {
    const item = prepared[index]
    if (!item) continue
    if (item.kind !== "lazy") return index
    const entry = entries[index]
    const draft = entry.recoveryKey !== null ? drafts.get(entry.recoveryKey) ?? null : null
    const promoted = await prepareHotExitEntry(services, entry, draft, true)
    prepared[index] = promoted
    if (promoted !== null) return index
  }
  return null
}

function buildHotExitTab(
  host: AppSessionInitHost,
  item: PreparedHotExitEntry,
  tabId: number,
): RestoredHotExitTab {
  if (item.kind === "lazy") {
    return { tab: lazyFileSession(tabId, item.path), contents: "", draftKey: null }
  }
  if (item.kind === "untitled") {
    return { tab: createSession(tabId), contents: item.contents, draftKey: item.draftKey }
  }
  const tab = openSession(createSession(tabId), item.snapshot)
  host.documentScaleRegistry.setBytes(tab.id, item.snapshot.stats?.byteLength)
  host.documentScaleRegistry.setLines(tab.id, item.snapshot.docText?.lines ?? item.snapshot.stats?.lineCount)
  return { tab, contents: item.contents, draftKey: item.draftKey }
}

async function readHotExitDrafts(
  services: DesktopServices,
  entries: readonly HotExitTabEntry[],
): Promise<ReadonlyMap<string, { contents: string }>> {
  const drafts = new Map<string, { contents: string }>()
  const readRecovery = services.readRecovery
  if (!readRecovery) return drafts
  const keys = [...new Set(entries.map(entry => entry.recoveryKey).filter((key): key is string => key !== null))]
  await Promise.all(keys.map(async key => {
    try {
      const record = await readRecovery(key)
      if (record.contents !== "") drafts.set(key, { contents: record.contents })
    } catch {
      // A transient read failure degrades that tab to its disk baseline; the
      // record stays on disk for the crash-recovery prompt.
    }
  }))
  return drafts
}

async function prepareHotExitEntry(
  services: DesktopServices,
  entry: HotExitTabEntry,
  draft: { readonly contents: string } | null,
  eager: boolean,
): Promise<PreparedHotExitEntry | null> {
  if (entry.kind === "file" && entry.path !== null) {
    if (draft === null && !eager) {
      return { kind: "lazy", path: entry.path }
    }
    try {
      const snapshot = await services.readDocument(entry.path)
      if (snapshot.kind !== "missing") {
        return {
          kind: "opened",
          snapshot,
          contents: draft?.contents ?? snapshot.contents,
          draftKey: draft ? entry.recoveryKey : null,
        }
      }
    } catch {
      /* fall through to the draft-only fallback */
    }
    if (draft === null || entry.recoveryKey === null) return null
    return { kind: "untitled", contents: draft.contents, draftKey: entry.recoveryKey }
  }
  if (draft === null || entry.recoveryKey === null) return null
  return { kind: "untitled", contents: draft.contents, draftKey: entry.recoveryKey }
}

async function claimHotExitDraft(
  host: AppSessionInitHost,
  item: RestoredHotExitTab,
  claimedRecoveryKeys: Set<string>,
): Promise<void> {
  const { services } = host
  const sourceKey = item.draftKey
  if (sourceKey === null) return
  claimedRecoveryKeys.add(sourceKey)
  const key = recoveryKey(item.tab)
  if (key === sourceKey) return
  try {
    await services.writeRecovery?.(key, sessionPath(item.tab), item.contents)
    claimedRecoveryKeys.add(key)
    await clearRecoveryRecord(services, sourceKey)
  } catch {
    getGlobalLogger().warn("recovery", `could not re-arm hot exit draft ${keyField(key)}`)
  }
}
