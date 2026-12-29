import { describe, expect, it, vi } from "vitest"
import type { EditorView } from "@codemirror/view"
import {
  createGuardedDocumentSaver,
  type DocumentSaveHost,
} from "../src/documentSaveRunner"
import { initialSaveState, type SaveStateByTab } from "../src/documentSaveState"
import {
  createFileSession,
  recoveryKey,
  sessionSavedContents,
  sessionDirty,
  type EditorSession,
} from "../src/session"
import {
  createWorkspace,
  replaceTabSession,
  type Workspace,
} from "../src/workspace"
import type { NormalizationByTab } from "../src/normalizationState"
import type { SaveDocumentResult } from "../src/desktopServices"
import { versionFor } from "./fakeDisk"

const TAB_ID = 1
const PATH = "/notes/a.md"
const BASELINE = "disk baseline"

interface FakeEditor {
  readonly view: EditorView
  readonly edit: (next: string) => void
  readonly flattenCalls: () => number
}

function fakeEditor(initial: string, onEdit?: (next: string) => void): FakeEditor {
  const state: { doc: { toString(): string } } = {
    doc: { toString: () => initial },
  }
  let flattenCalls = 0
  const track = (value: string) => ({
    toString: () => {
      flattenCalls += 1
      return value
    },
  })
  state.doc = track(initial)
  const view = {
    state,
    dispatch: vi.fn(),
    focus: vi.fn(),
  } as unknown as EditorView
  return {
    view,
    edit: next => { state.doc = track(next); onEdit?.(next) },
    flattenCalls: () => flattenCalls,
  }
}

interface RunnerFixture {
  readonly saveFile: ReturnType<typeof createGuardedDocumentSaver>
  readonly editor: FakeEditor
  readonly syncDoc: ReturnType<typeof vi.fn>
  readonly workspace: () => Workspace
  readonly pauseSave: () => { readonly finish: () => Promise<void> }
  readonly tab: () => EditorSession
  readonly clearRecovery: ReturnType<typeof vi.fn>
  readonly cancelPendingRecovery: ReturnType<typeof vi.fn>
  readonly clearMergeReview: ReturnType<typeof vi.fn>
  readonly saveCount: () => number
  readonly saveState: () => SaveStateByTab[number]
}

function makeRunner(
  currentDoc: string,
  options: {
    saveAsPath?: string
    saveResults?: SaveDocumentResult[]
    saveError?: unknown
    reconcile?: DocumentSaveHost["reconcile"]
    waitExternalSnapshot?: DocumentSaveHost["waitExternalSnapshot"]
  } = {},
): RunnerFixture {
  const doc = { current: currentDoc }
  const editor = fakeEditor(currentDoc, next => { doc.current = next })
  const baselineVersion = versionFor(PATH, BASELINE)
  const tab = createFileSession(TAB_ID, PATH, BASELINE, baselineVersion)
  let workspace: Workspace = replaceTabSession(createWorkspace(), tab)
  const views = new Map<number, EditorView>([[TAB_ID, editor.view]])
  let saveStates: SaveStateByTab = { [TAB_ID]: initialSaveState() }
  let normalization: NormalizationByTab = {}
  const syncDoc = vi.fn()
  const clearRecovery = vi.fn()
  const clearMergeReview = vi.fn()
  const cancelPendingRecovery = vi.fn(async () => undefined)
  let gate: Promise<void> | null = null
  const queuedResults = [...(options.saveResults ?? [])]
  let saveCount = 0

  const host: DocumentSaveHost = {
    isOpening: () => false,
    getTab: () => workspace.tabs.find(item => item.id === TAB_ID),
    getView: () => editor.view,
    getContents: () => doc.current,
    getNormalization: () => normalization,
    setNormalization: next => { normalization = next },
    getWorkspace: () => workspace,
    setWorkspace: next => { workspace = next },
    getViews: () => views,
    getSaveStates: () => saveStates,
    setSaveStates: next => { saveStates = next },
    pickSavePath: async () => options.saveAsPath ?? null,
    saveDocument: async (_path, contents, _expected) => {
      if (gate) await gate
      saveCount += 1
      if (options.saveError !== undefined) throw options.saveError
      const queued = queuedResults.shift()
      if (queued) return queued
      const result: SaveDocumentResult = {
        status: "saved",
        version: versionFor(PATH, contents),
        durability: "durable",
      }
      return result
    },
    readDocument: async () => ({ kind: "missing", requestedPath: PATH }),
    readDocumentVersion: async () => ({
      kind: "existing" as const,
      version: baselineVersion,
    }),
    reconcile: options.reconcile ?? (() => "stale"),
    waitExternalSnapshot: options.waitExternalSnapshot,
    revealFolder: () => undefined,
    rememberRecent: () => undefined,
    syncDoc,
    clearRecovery,
    clearMergeReview,
    cancelPendingRecovery,
    operationSeq: { current: 0 },
    enqueue: (_tabId, work) => work(),
    onDurabilityWarning: () => undefined,
    incrementFocusToken: () => undefined,
    logReadFailed: () => undefined,
    reportStatus: () => undefined,
  }
  return {
    saveFile: createGuardedDocumentSaver(host),
    editor,
    syncDoc,
    workspace: () => workspace,
    pauseSave: () => {
      let release!: () => void
      gate = new Promise<void>(resolve => { release = resolve })
      let finished = false
      return {
        finish: async () => {
          release()
          if (!finished) {
            finished = true
            await vi.waitFor(() => {
              expect(syncDoc).toHaveBeenCalled()
            })
          }
        },
      }
    },
    tab: () => workspace.tabs.find(item => item.id === TAB_ID)!,
    clearRecovery,
    cancelPendingRecovery,
    clearMergeReview,
    saveCount: () => saveCount,
    saveState: () => saveStates[TAB_ID],
  }
}

describe("createGuardedDocumentSaver save baseline", () => {
  it("reuses the saved snapshot string when no edit lands during the save", async () => {
    const fx = makeRunner("mine")
    const flattenBefore = fx.editor.flattenCalls()

    await fx.saveFile(TAB_ID, "explicit")

    expect(fx.editor.flattenCalls()).toBe(flattenBefore + 1)
    expect(fx.syncDoc).toHaveBeenCalledOnce()
    const [syncedDoc, syncedTab] = fx.syncDoc.mock.calls[0]
    expect(syncedTab).toBe(TAB_ID)
    expect(syncedDoc).toBe("mine")
    expect(syncedDoc).toBe(sessionSavedContents(fx.tab()))
    expect(sessionDirty(fx.tab(), syncedDoc)).toBe(false)
  })

  it("re-flattens the edited doc when an edit lands during the save", async () => {
    const fx = makeRunner("mine")
    const paused = fx.pauseSave()
    const saving = fx.saveFile(TAB_ID, "explicit")
    const flattenAtPause = fx.editor.flattenCalls()

    fx.editor.edit("mine + late edit")
    await paused.finish()
    await saving

    expect(fx.editor.flattenCalls()).toBe(flattenAtPause + 1)
    expect(fx.syncDoc).toHaveBeenCalledOnce()
    const [syncedDoc] = fx.syncDoc.mock.calls[0]
    expect(syncedDoc).toBe("mine + late edit")
    expect(sessionSavedContents(fx.tab())).toBe("mine")
    expect(sessionDirty(fx.tab(), syncedDoc)).toBe(true)
  })

  it("drops the old recovery record after save-as moves the tab's identity", async () => {
    const target = "/notes/b.md"
    const fx = makeRunner("mine", { saveAsPath: target })

    await fx.saveFile(TAB_ID, "explicit", { kind: "saveAs" })

    const savedKey = recoveryKey(createFileSession(
      TAB_ID, target, "mine", versionFor(PATH, "mine"),
    ))
    expect(fx.clearRecovery).toHaveBeenCalledWith(savedKey)
    expect(fx.clearRecovery).toHaveBeenCalledWith(
      recoveryKey(createFileSession(TAB_ID, PATH, BASELINE, versionFor(PATH, BASELINE))),
    )
    expect(fx.clearRecovery).toHaveBeenCalledTimes(2)
    expect(fx.cancelPendingRecovery).toHaveBeenCalledWith(TAB_ID)
    expect(fx.cancelPendingRecovery.mock.invocationCallOrder[0])
      .toBeLessThan(fx.clearRecovery.mock.invocationCallOrder[1])
  })

  it("clears only the current record when the path does not change", async () => {
    const fx = makeRunner("mine")

    await fx.saveFile(TAB_ID, "explicit")

    expect(fx.clearRecovery).toHaveBeenCalledTimes(1)
    expect(fx.clearRecovery).toHaveBeenCalledWith(
      recoveryKey(createFileSession(TAB_ID, PATH, BASELINE, versionFor(PATH, BASELINE))),
    )
    expect(fx.cancelPendingRecovery).not.toHaveBeenCalled()
  })
})

describe("createGuardedDocumentSaver content conflicts", () => {
  const theirs = "theirs"
  const disk = { requestedPath: PATH, contents: theirs, version: versionFor(PATH, theirs) }
  const conflict: SaveDocumentResult = { status: "contentConflict", disk }

  it("hands a save-time conflict to reconcile once the save is finished", async () => {
    let lifecycleAtReconcile = ""
    const holder: { fx?: RunnerFixture } = {}
    const reconcile = vi.fn<DocumentSaveHost["reconcile"]>(() => {
      lifecycleAtReconcile = holder.fx!.saveState()!.lifecycle.kind
      return "conflict"
    })
    holder.fx = makeRunner("mine", { saveResults: [conflict], reconcile })

    await holder.fx.saveFile(TAB_ID, "autosave")

    expect(reconcile).toHaveBeenCalledWith(TAB_ID, disk)
    expect(lifecycleAtReconcile).toBe("idle")
    expect(holder.fx.saveCount()).toBe(1)
  })

  it("saves again inside the same saveFile promise after an explicit save merged, awaiting snapshot first", async () => {
    const order: string[] = []
    let releaseSnapshot!: () => void
    const snapshotGate = new Promise<void>(resolve => { releaseSnapshot = resolve })
    let snapshotStarted = false
    const fx = makeRunner("mine", {
      saveResults: [conflict],
      reconcile: () => {
        snapshotStarted = true
        order.push("reconciled")
        return "applied"
      },
      waitExternalSnapshot: async () => {
        if (!snapshotStarted) return
        await snapshotGate
        order.push("snapshotted")
      },
    })

    let done = false
    const saving = fx.saveFile(TAB_ID, "explicit").then(() => {
      done = true
      order.push("resolved")
    })
    await vi.waitFor(() => expect(order).toEqual(["reconciled"]))
    expect(done).toBe(false)
    expect(fx.saveCount()).toBe(1)

    releaseSnapshot()
    await saving

    expect(fx.saveCount()).toBe(2)
    expect(order).toEqual(["reconciled", "snapshotted", "resolved"])
  })

  it("bounds explicit-save conflict retries to one retry", async () => {
    const fx = makeRunner("mine", {
      saveResults: [conflict, conflict, conflict],
      reconcile: () => "applied",
    })

    await fx.saveFile(TAB_ID, "explicit")

    expect(fx.saveCount()).toBe(2)
    expect(fx.saveState()?.divergence.kind).toBe("contentConflict")
  })

  it("surfaces contentConflict when reconcile defers or Save As hits a race", async () => {
    const deferredFx = makeRunner("mine", {
      saveResults: [conflict],
      reconcile: () => "deferred",
    })
    await deferredFx.saveFile(TAB_ID, "explicit")
    expect(deferredFx.saveState()?.divergence.kind).toBe("contentConflict")

    const saveAsConflict: SaveDocumentResult = {
      status: "contentConflict",
      disk: { requestedPath: "/notes/b.md", contents: theirs, version: versionFor("/notes/b.md", theirs) },
    }
    const reconcile = vi.fn<DocumentSaveHost["reconcile"]>(() => "stale")
    const saveAsFx = makeRunner("mine", {
      saveAsPath: "/notes/b.md",
      saveResults: [saveAsConflict],
      reconcile,
    })
    await saveAsFx.saveFile(TAB_ID, "explicit", { kind: "saveAs" })
    expect(reconcile).not.toHaveBeenCalled()
    expect(saveAsFx.saveState()?.divergence.kind).toBe("contentConflict")
  })

  it("does not save again after an autosave merged the disk change", async () => {
    const fx = makeRunner("mine", { saveResults: [conflict], reconcile: () => "applied" })

    await fx.saveFile(TAB_ID, "autosave")
    await Promise.resolve()

    expect(fx.saveCount()).toBe(1)
  })
})

describe("createGuardedDocumentSaver merge review", () => {
  it("clears the tab's merge review once after a saved result", async () => {
    const fx = makeRunner("mine")

    await fx.saveFile(TAB_ID, "explicit")

    expect(fx.clearMergeReview).toHaveBeenCalledTimes(1)
    expect(fx.clearMergeReview).toHaveBeenCalledWith(TAB_ID)
  })

  it("clears the review once when the retry after a merged conflict saves", async () => {
    const theirs = "theirs"
    const conflict: SaveDocumentResult = {
      status: "contentConflict",
      disk: { requestedPath: PATH, contents: theirs, version: versionFor(PATH, theirs) },
    }
    const fx = makeRunner("mine", { saveResults: [conflict], reconcile: () => "applied" })

    await fx.saveFile(TAB_ID, "explicit")

    expect(fx.saveCount()).toBe(2)
    expect(fx.clearMergeReview).toHaveBeenCalledTimes(1)
  })

  it("keeps the merge review when the save fails", async () => {
    const fx = makeRunner("mine", { saveError: new Error("disk full") })

    await fx.saveFile(TAB_ID, "explicit")

    expect(fx.clearMergeReview).not.toHaveBeenCalled()
  })
})
