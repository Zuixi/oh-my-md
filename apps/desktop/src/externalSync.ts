import { isolateHistory } from "@codemirror/commands"
import { Transaction, type TransactionSpec } from "@codemirror/state"
import type { EditorView } from "@codemirror/view"
import { acceptOrderedListNormalization, getPendingOrderedListNormalization } from "@omd/engine"
import { errorMessage, type ExistingDiskSnapshot } from "./desktopServices"
import { mergeDocuments, toEditorText, type TextChange } from "./documentMerge"
import type { DiskDivergence, DocumentSaveState } from "./documentSaveState"
import { t } from "./i18n"
import { getGlobalLogger } from "./logger"
import { pathField } from "./logPath"
import {
  openSession,
  rebaseSession,
  sessionDirty,
  sessionPath,
  sessionSavedContents,
  sessionSyncedContents,
  sessionUnanchoredBase,
  withUnanchoredBase,
  type EditorSession,
} from "./session"
import { samePath } from "./workspace"

export type ReconcileIntent = "merge" | "takeDisk"
export type ReconcileOutcome = "applied" | "conflict" | "deferred" | "stale"

export type MergeReviewKind = "merged" | "restored" | "reloaded"

export interface MergeReview {
  readonly before: string
  readonly after: string
  readonly kind: MergeReviewKind
}

export interface ExternalSyncHost {
  readonly getTab: (tabId: number) => EditorSession | undefined
  readonly getView: (tabId: number) => EditorView | undefined
  readonly getContents: (tabId: number) => string
  readonly getSaveState: (tabId: number) => DocumentSaveState
  readonly commitSession: (session: EditorSession) => void
  readonly setDivergence: (tabId: number, divergence: DiskDivergence) => void
  readonly onApplied: (
    session: EditorSession,
    contents: string,
    wasDirty: boolean,
    intent: ReconcileIntent,
    byteLength?: number,
  ) => void
  readonly resetTabDocument: (session: EditorSession, contents: string) => boolean
  readonly snapshotDocument?: (path: string) => Promise<void>
  readonly showTransientStatus: (message: string) => void
  readonly recordMerge?: (tabId: number, review: MergeReview) => void
}

export interface ExternalSync {
  readonly reconcile: (tabId: number, disk: ExistingDiskSnapshot, intent: ReconcileIntent) => ReconcileOutcome
  readonly markRestartConflict: (
    tabId: number,
    disk: ExistingDiskSnapshot,
    localSnapshot: string,
    baseFingerprint: string,
  ) => void
  readonly waitPendingSnapshot: (tabId: number) => Promise<void>
}

export function createExternalSync(host: ExternalSyncHost): ExternalSync {
  const snapshotted = new Map<number, string>()
  const pendingSnapshots = new Map<number, Promise<void>>()

  const recordDiskVersion = (tabId: number, path: string, fingerprint: string): void => {
    for (const id of snapshotted.keys()) {
      if (!host.getTab(id)) {
        snapshotted.delete(id)
        pendingSnapshots.delete(id)
      }
    }
    if (snapshotted.get(tabId) === fingerprint || !host.snapshotDocument) return
    snapshotted.set(tabId, fingerprint)
    const task = host.snapshotDocument(path).catch(error => {
      getGlobalLogger().warn("snapshots", `${errorMessage("external version snapshot failed", error)} ${pathField(path)}`)
    }).finally(() => {
      if (pendingSnapshots.get(tabId) === task) pendingSnapshots.delete(tabId)
    })
    pendingSnapshots.set(tabId, task)
  }

  const MAX_MERGE_REVIEW_CHARS = 200_000

  const applyChanges = (
    tab: EditorSession,
    view: EditorView,
    disk: ExistingDiskSnapshot,
    changes: readonly TextChange[],
    intent: ReconcileIntent,
    wasDirty: boolean,
    restored: boolean,
  ): void => {
    const before = changes.length > 0 ? view.state.doc.toString() : null
    const accept = intent === "takeDisk" ? resolvedNormalizationSpec(view) : null
    if (changes.length > 0 || accept) {
      const changeSpec: TransactionSpec = {
        changes: [...changes],
        annotations: [
          Transaction.remote.of(true),
          intent === "merge" ? Transaction.addToHistory.of(false) : isolateHistory.of("full"),
        ],
      }
      view.dispatch(...(accept ? [changeSpec, accept] : [changeSpec]))
    }
    const rebased = rebaseSession(tab, disk)
    const nextContents = view.state.doc.toString()
    host.onApplied(rebased, nextContents, wasDirty, intent, disk.stats?.byteLength)
    host.setDivergence(tab.id, { kind: "none" })
    if (changes.length > 0) {
      host.showTransientStatus(t(intent === "merge" ? "externalSync.merged" : "diff.refreshed"))
      if (before !== null && before !== nextContents
        && Math.max(before.length, nextContents.length) <= MAX_MERGE_REVIEW_CHARS) {
        host.recordMerge?.(tab.id, {
          before,
          after: nextContents,
          kind: restored ? "restored" : intent === "takeDisk" ? "reloaded" : "merged",
        })
      }
    }
  }

  const reconcileWithoutView = (
    tab: EditorSession,
    disk: ExistingDiskSnapshot,
    intent: ReconcileIntent,
  ): ReconcileOutcome => {
    const contents = host.getContents(tab.id)
    const wasDirty = sessionDirty(tab, contents)
    const unanchored = sessionUnanchoredBase(tab)
    if (intent === "merge" && (wasDirty || (unanchored !== null && disk.version.fingerprint !== unanchored))) {
      host.setDivergence(tab.id, { kind: "contentConflict", localSnapshot: contents, disk })
      return "conflict"
    }
    const nextSession = openSession(tab, disk)
    if (!host.resetTabDocument(nextSession, disk.contents)) return "deferred"
    host.onApplied(rebaseSession(nextSession, disk), toEditorText(disk.contents), wasDirty, intent, disk.stats?.byteLength)
    host.setDivergence(tab.id, { kind: "none" })
    return "applied"
  }

  return {
    reconcile: (tabId, disk, intent) => {
      const tab = host.getTab(tabId)
      const path = tab ? sessionPath(tab) : null
      if (!tab || tab.persistence.kind !== "file" || !path || !samePath(path, disk.requestedPath)) return "stale"
      if (host.getSaveState(tabId).lifecycle.kind === "saving") return "stale"
      recordDiskVersion(tabId, path, disk.version.fingerprint)
      const view = host.getView(tabId)
      if (!view) return reconcileWithoutView(tab, disk, intent)
      if (view.composing) return "deferred"
      const local = view.state.doc.toString()
      const wasDirty = sessionDirty(tab, local)
      const unanchored = sessionUnanchoredBase(tab)
      if (intent === "merge" && unanchored !== null) {
        if (disk.version.fingerprint !== unanchored) {
          host.setDivergence(tabId, { kind: "contentConflict", localSnapshot: local, disk })
          return "conflict"
        }
        applyChanges(tab, view, disk, [], "merge", wasDirty, false)
        return "applied"
      }
      const diskText = toEditorText(disk.contents)
      const result = intent === "merge"
        ? mergeDocuments({
            synced: toEditorText(sessionSyncedContents(tab)),
            saved: toEditorText(sessionSavedContents(tab)),
            local,
            disk: diskText,
          })
        : mergeDocuments({ synced: local, saved: local, local, disk: diskText })
      if (result.kind === "conflict") {
        host.setDivergence(tabId, { kind: "contentConflict", localSnapshot: local, disk })
        return "conflict"
      }
      applyChanges(tab, view, disk, result.changes, intent, wasDirty, result.restored)
      return "applied"
    },
    markRestartConflict: (tabId, disk, localSnapshot, baseFingerprint) => {
      const tab = host.getTab(tabId)
      if (!tab || tab.persistence.kind !== "file") return
      if (disk.version.fingerprint === baseFingerprint) return
      const normalizedLocal = toEditorText(localSnapshot)
      if (normalizedLocal === toEditorText(disk.contents)) return
      recordDiskVersion(tabId, tab.persistence.requestedPath, disk.version.fingerprint)
      host.commitSession(withUnanchoredBase(tab, baseFingerprint))
      host.setDivergence(tabId, { kind: "contentConflict", localSnapshot: normalizedLocal, disk })
    },
    waitPendingSnapshot: tabId => pendingSnapshots.get(tabId) ?? Promise.resolve(),
  }
}

function resolvedNormalizationSpec(view: EditorView): TransactionSpec | null {
  const pending = getPendingOrderedListNormalization(view.state)
  if (!pending) return null
  const result = acceptOrderedListNormalization(view.state, pending.id)
  return result.kind === "accepted" ? result.transaction : null
}
