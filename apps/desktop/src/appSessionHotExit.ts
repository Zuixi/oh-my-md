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
import { flagStaleDraftBase, type AppSessionInitHost } from "./appSessionInit"

interface HotExitDraft {
  readonly contents: string
  readonly baseFingerprint: string | null
}

interface RestoredHotExitTab {
  readonly tab: EditorSession
  readonly contents: string
  readonly draftKey: string | null
  readonly draftBase: string | null
}

type PreparedHotExitEntry =
  | { readonly kind: "lazy"; readonly path: string }
  | {
      readonly kind: "opened"
      readonly snapshot: Extract<DiskSnapshot, { kind: "existing" }>
      readonly contents: string
      readonly draftKey: string | null
      readonly draftBase: string | null
    }
  | { readonly kind: "untitled"; readonly contents: string; readonly draftKey: string }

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

  const activePreparedIndex = await resolveActivePreparedIndex(
    host.services, entries, drafts, prepared, activeIndex,
  )
  if (activePreparedIndex === null) return

  const workspace = host.getWorkspace()
  const firstEagerIndex = prepared.findIndex(item => item !== null && item.kind !== "lazy")
  const firstTabId = workspace.tabs[0]?.id ?? 1
  let nextTabId = Math.max(workspace.nextId, firstTabId + 1)
  const restored: RestoredHotExitTab[] = []
  let activeTabId: number | undefined

  const restorePositions = host.getSettingsState().restoreReadingPosition
  for (let index = 0; index < prepared.length; index++) {
    const item = prepared[index]
    if (!item) continue
    const tabId = index === firstEagerIndex ? firstTabId : nextTabId++
    const tab = buildHotExitTab(host, item, tabId)
    if (restorePositions && entries[index]?.position) {
      host.registry?.stageTabReadingPosition(tab.tab.id, entries[index].position ?? null)
    }
    restored.push(tab)
    if (index === activePreparedIndex) activeTabId = tab.tab.id
  }
  if (restored.length === 0) return

  host.commitWorkspace(replaceTabs(workspace, restored.map(item => item.tab), activeTabId))
  for (const item of restored) {
    if (!sessionContentLoaded(item.tab)) continue
    host.setContents(item.tab.id, item.contents)
    host.resetTabDocument(item.tab, item.contents)
    flagStaleDraftBase(host, item.tab, item.contents, item.draftBase)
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
  drafts: ReadonlyMap<string, HotExitDraft>,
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
    return { tab: lazyFileSession(tabId, item.path), contents: "", draftKey: null, draftBase: null }
  }
  if (item.kind === "untitled") {
    return { tab: createSession(tabId), contents: item.contents, draftKey: item.draftKey, draftBase: null }
  }
  const tab = openSession(createSession(tabId), item.snapshot)
  host.documentScaleRegistry.setBytes(tab.id, item.snapshot.stats?.byteLength)
  host.documentScaleRegistry.setLines(tab.id, item.snapshot.docText?.lines ?? item.snapshot.stats?.lineCount)
  return { tab, contents: item.contents, draftKey: item.draftKey, draftBase: item.draftBase }
}

async function readHotExitDrafts(
  services: DesktopServices,
  entries: readonly HotExitTabEntry[],
): Promise<ReadonlyMap<string, HotExitDraft>> {
  const drafts = new Map<string, HotExitDraft>()
  const readRecovery = services.readRecovery
  if (!readRecovery) return drafts
  const keys = [...new Set(entries.map(entry => entry.recoveryKey).filter((key): key is string => key !== null))]
  await Promise.all(keys.map(async key => {
    try {
      const record = await readRecovery(key)
      if (record.contents !== "") {
        drafts.set(key, { contents: record.contents, baseFingerprint: record.baseFingerprint ?? null })
      }
    } catch {
    }
  }))
  return drafts
}

async function prepareHotExitEntry(
  services: DesktopServices,
  entry: HotExitTabEntry,
  draft: HotExitDraft | null,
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
          draftBase: draft?.baseFingerprint ?? null,
        }
      }
    } catch {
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
    await services.writeRecovery?.(key, sessionPath(item.tab), item.contents, item.draftBase ?? null)
    claimedRecoveryKeys.add(key)
    await clearRecoveryRecord(services, sourceKey)
  } catch {
    getGlobalLogger().warn("recovery", `could not re-arm hot exit draft ${keyField(key)}`)
  }
}
