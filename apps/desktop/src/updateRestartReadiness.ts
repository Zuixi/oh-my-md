import { tabSaveState, type SaveStateByTab } from "./documentSaveState"
import type { NormalizationByTab } from "./normalizationState"
import { activeSession, type Workspace } from "./workspace"
import { sessionDirty, sessionLabel, type EditorSession } from "./session"

export type UpdateBlockReason =
  | "dirtyDocument"
  | "saveConflict"
  | "saveFailed"
  | "pendingNormalization"
  | "openOperation"
  | "activeSave"

export interface UpdateBlockedTab {
  readonly tabId: number
  readonly displayName: string
  readonly reason: UpdateBlockReason
}

export interface UpdateReadinessInput {
  readonly workspace: Workspace
  readonly contentsByTab: ReadonlyMap<number, string>
  readonly saveStates: SaveStateByTab
  readonly normalization: NormalizationByTab
  readonly opening: boolean
  readonly isDirty?: (tabId: number) => boolean
}

export interface UpdateRestartReadiness {
  readonly ready: boolean
  readonly reasons: readonly UpdateBlockedTab[]
}

function tabBlocker(
  tab: EditorSession,
  contents: string | undefined,
  saveStates: SaveStateByTab,
  normalization: NormalizationByTab,
  isDirty?: (tabId: number) => boolean,
): UpdateBlockReason | null {
  const save = tabSaveState(saveStates, tab.id)
  if (save.divergence.kind !== "none") return "saveConflict"
  if (save.lifecycle.kind === "saveFailed") return "saveFailed"
  if (save.lifecycle.kind === "saving") return "activeSave"
  if (normalization[tab.id]) return "pendingNormalization"
  if (isDirty ? isDirty(tab.id) : (contents !== undefined && sessionDirty(tab, contents))) {
    return "dirtyDocument"
  }
  return null
}

export function updateRestartReadiness(input: UpdateReadinessInput): UpdateRestartReadiness {
  const { workspace, contentsByTab, saveStates, normalization, opening, isDirty } = input
  const reasons: UpdateBlockedTab[] = []
  for (const tab of workspace.tabs) {
    const reason = tabBlocker(tab, contentsByTab.get(tab.id), saveStates, normalization, isDirty)
    if (reason) {
      reasons.push({ tabId: tab.id, displayName: sessionLabel(tab), reason })
    }
  }
  if (opening) {
    const tab = activeSession(workspace)
    const alreadyListed = reasons.some(
      row => row.tabId === tab.id && row.reason === "openOperation",
    )
    if (!alreadyListed) {
      reasons.push({ tabId: tab.id, displayName: sessionLabel(tab), reason: "openOperation" })
    }
  }
  return { ready: reasons.length === 0, reasons }
}

export function saveableBlockedTabIds(
  workspace: Workspace,
  reasons: readonly UpdateBlockedTab[],
): readonly number[] | null {
  if (reasons.length === 0) return null
  const tabsById = new Map<number, EditorSession>()
  for (const tab of workspace.tabs) tabsById.set(tab.id, tab)
  const ids: number[] = []
  const seen = new Set<number>()
  for (const item of reasons) {
    if (item.reason !== "dirtyDocument") return null
    const tab = tabsById.get(item.tabId)
    if (!tab || tab.persistence.kind !== "file") return null
    if (!seen.has(item.tabId)) {
      seen.add(item.tabId)
      ids.push(item.tabId)
    }
  }
  return ids.length > 0 ? ids : null
}

export function canAutoSaveBlockedTab(input: {
  readonly tab: EditorSession | undefined
  readonly dirty: boolean
  readonly saveStates: SaveStateByTab
  readonly normalization: NormalizationByTab
  readonly readOnly: boolean
}): boolean {
  const { tab, dirty, saveStates, normalization, readOnly } = input
  if (!tab || tab.persistence.kind !== "file" || !dirty || readOnly) return false
  if (normalization[tab.id]) return false
  const save = tabSaveState(saveStates, tab.id)
  if (save.divergence.kind !== "none" || save.lifecycle.kind !== "idle") return false
  return true
}

export function sameBlockedReasons(
  a: readonly UpdateBlockedTab[],
  b: readonly UpdateBlockedTab[],
): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i += 1) {
    if (
      a[i]!.tabId !== b[i]!.tabId
      || a[i]!.displayName !== b[i]!.displayName
      || a[i]!.reason !== b[i]!.reason
    ) {
      return false
    }
  }
  return true
}
