import { afterEach, describe, expect, it, vi } from "vitest"
import { history, undo } from "@codemirror/commands"
import { EditorState } from "@codemirror/state"
import { EditorView } from "@codemirror/view"
import type { ExistingDiskSnapshot } from "../src/desktopServices"
import {
  applyDivergence,
  beginSave,
  clearDivergence,
  initialSaveState,
  type DiskDivergence,
  type DocumentSaveState,
} from "../src/documentSaveState"
import { createExternalSync, type ExternalSyncHost } from "../src/externalSync"
import {
  createFileSession,
  markSaved,
  sessionBaseFingerprint,
  sessionDirty,
  sessionSavedContents,
  sessionSyncedContents,
  type EditorSession,
} from "../src/session"
import { versionFor } from "./fakeDisk"

const PATH = "/notes/a.md"
const views: EditorView[] = []

afterEach(() => {
  for (const view of views.splice(0)) view.destroy()
})

function disk(contents: string): ExistingDiskSnapshot {
  return { requestedPath: PATH, contents, version: versionFor(PATH, contents) }
}

function fixture(opened: string, options: { withView?: boolean; snapshotGate?: Promise<void> } = {}) {
  let tab: EditorSession = createFileSession(1, PATH, opened, versionFor(PATH, opened))
  let state: DocumentSaveState = initialSaveState()
  let stored = opened
  const view = options.withView === false
    ? undefined
    : new EditorView({ state: EditorState.create({ doc: opened, extensions: [history()] }) })
  if (view) views.push(view)
  const host = {
    getTab: () => tab,
    getView: () => view,
    getContents: () => stored,
    getSaveState: () => state,
    commitSession: vi.fn((next: EditorSession) => { tab = next }),
    setDivergence: vi.fn((_id: number, divergence: DiskDivergence) => {
      state = divergence.kind === "none" ? clearDivergence(state) : applyDivergence(state, divergence)
    }),
    onApplied: vi.fn((rebased: EditorSession, nextContents: string) => {
      tab = rebased
      stored = nextContents
    }),
    resetTabDocument: vi.fn((next: EditorSession, contents: string) => {
      tab = next
      stored = contents
      return true
    }),
    snapshotDocument: vi.fn(() => options.snapshotGate ?? Promise.resolve()),
    showTransientStatus: vi.fn(),
    recordMerge: vi.fn(),
  } satisfies ExternalSyncHost
  const sync = createExternalSync(host)
  return {
    host,
    sync,
    view,
    tab: () => tab,
    stored: () => stored,
    state: () => state,
    setState: (next: DocumentSaveState) => { state = next },
    type: (at: number, text: string) => {
      view!.dispatch({ changes: { from: at, insert: text }, userEvent: "input.type" })
      stored = view!.state.doc.toString()
    },
    save: () => {
      const text = view!.state.doc.toString()
      tab = markSaved(tab, PATH, text, versionFor(PATH, text))
    },
    text: () => view!.state.doc.toString(),
    setStored: (next: string) => { stored = next },
  }
}

function undone(view: EditorView): string {
  undo(view)
  return view.state.doc.toString()
}

describe("externalSync.reconcile", () => {
  it("merges a disjoint external edit into a dirty tab and keeps the caret", () => {
    const fx = fixture("a\nb\nc\n")
    fx.type(5, "typing")
    fx.view!.dispatch({ selection: { anchor: 11 } })
    expect(fx.sync.reconcile(1, disk("agent\na\nb\nc\n"), "merge")).toBe("applied")
    expect(fx.text()).toBe("agent\na\nb\nctyping\n")
    expect(fx.view!.state.selection.main.head).toBe(17)
    expect(sessionSavedContents(fx.tab())).toBe("agent\na\nb\nc\n")
    expect(sessionDirty(fx.tab(), fx.text())).toBe(true)
    expect(fx.state().divergence.kind).toBe("none")
    expect(fx.host.showTransientStatus).toHaveBeenCalledTimes(1)
  })

  it("leaves Ctrl+Z to the user's own typing after a merge", () => {
    const fx = fixture("a\nb\n")
    fx.type(4, "c\n")
    fx.sync.reconcile(1, disk("agent\na\nb\n"), "merge")
    expect(undone(fx.view!)).toBe("agent\na\nb\n")
  })

  it("updates a clean tab to the disk text with wasDirty false", () => {
    const fx = fixture("a\nb\n")
    expect(fx.sync.reconcile(1, disk("a\nb\nagent\n"), "merge")).toBe("applied")
    expect(fx.text()).toBe("a\nb\nagent\n")
    expect(sessionDirty(fx.tab(), fx.text())).toBe(false)
    expect(fx.host.onApplied).toHaveBeenCalledWith(expect.anything(), "a\nb\nagent\n", false, "merge", undefined)
  })

  it("merges CRLF external updates into a clean CRLF tab without marking it dirty", () => {
    const fx = fixture("a\r\nb\r\n")
    expect(fx.sync.reconcile(1, disk("a\r\nb\r\nagent\r\n"), "merge")).toBe("applied")
    expect(fx.text()).toBe("a\nb\nagent\n")
    expect(sessionDirty(fx.tab(), fx.text())).toBe(false)
    expect(fx.state().divergence.kind).toBe("none")
  })

  it("reloads a conflicted CRLF file cleanly via takeDisk without dirtying it", () => {
    const fx = fixture("a\r\nb\r\n")
    fx.type(2, "mine ")
    expect(fx.sync.reconcile(1, disk("a\r\ntheirs b\r\n"), "merge")).toBe("conflict")
    expect(fx.sync.reconcile(1, disk("a\r\ntheirs b\r\n"), "takeDisk")).toBe("applied")
    expect(fx.text()).toBe("a\ntheirs b\n")
    expect(sessionDirty(fx.tab(), fx.stored())).toBe(false)
    expect(undone(fx.view!)).toBe("a\nmine b\n")
  })

  it("keeps the user's saved text against a stale whole-file write", () => {
    const fx = fixture("a\nb\nc\nd\ne\n")
    fx.type(2, "user ")
    fx.save()
    expect(sessionSyncedContents(fx.tab())).toBe("a\nb\nc\nd\ne\n")
    expect(fx.sync.reconcile(1, disk("a\nb\nc\nd\nagent\n"), "merge")).toBe("applied")
    expect(fx.text()).toBe("a\nuser b\nc\nd\nagent\n")
    expect(sessionDirty(fx.tab(), fx.text())).toBe(true)
  })

  it("reports a conflict without touching the editor or the baseline", () => {
    const fx = fixture("a\nb\n")
    fx.type(2, "mine ")
    const before = fx.tab()
    expect(fx.sync.reconcile(1, disk("a\ntheirs b\n"), "merge")).toBe("conflict")
    expect(fx.text()).toBe("a\nmine b\n")
    expect(fx.tab()).toBe(before)
    expect(fx.state().divergence.kind).toBe("contentConflict")
    expect(fx.host.showTransientStatus).not.toHaveBeenCalled()
    expect(fx.host.recordMerge).not.toHaveBeenCalled()
  })

  it("clears a conflict once a later disk version merges", () => {
    const fx = fixture("a\nb\nc\nd\n")
    fx.type(2, "mine ")
    fx.sync.reconcile(1, disk("a\ntheirs b\nc\nd\n"), "merge")
    expect(fx.state().divergence.kind).toBe("contentConflict")
    expect(fx.sync.reconcile(1, disk("a\nb\nc\nd\nagent\n"), "merge")).toBe("applied")
    expect(fx.state().divergence.kind).toBe("none")
    expect(fx.text()).toBe("a\nmine b\nc\nd\nagent\n")
  })

  it("keeps an unanchored restart conflict across a subsequent v3 write and heals when disk reverts to v1", () => {
    const v1 = disk("a\nb\nc\n")
    const v2 = disk("a\nagent2\nc\n")
    const v3 = disk("a\nagent2\nc\nmore\n")
    const fx = fixture(v2.contents)
    fx.view!.dispatch({ changes: { from: 0, to: fx.text().length, insert: "a\nuser\nc\n" } })
    fx.sync.markRestartConflict(1, v2, "a\nuser\nc\n", v1.version.fingerprint)
    expect(fx.state().divergence.kind).toBe("contentConflict")
    expect(sessionBaseFingerprint(fx.tab())).toBe(v1.version.fingerprint)

    expect(fx.sync.reconcile(1, v3, "merge")).toBe("conflict")
    expect(fx.text()).toBe("a\nuser\nc\n")
    expect(sessionBaseFingerprint(fx.tab())).toBe(v1.version.fingerprint)

    expect(fx.sync.reconcile(1, v1, "merge")).toBe("applied")
    expect(fx.state().divergence.kind).toBe("none")
    expect(fx.text()).toBe("a\nuser\nc\n")
    expect(sessionBaseFingerprint(fx.tab())).toBe(v1.version.fingerprint)
    expect(sessionDirty(fx.tab(), fx.text())).toBe(true)
    expect(fx.host.recordMerge).not.toHaveBeenCalled()
  })

  it("waits for an in-flight external snapshot before resolving waitPendingSnapshot", async () => {
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    const fx = fixture("a\n", { snapshotGate: gate })
    fx.sync.reconcile(1, disk("a\nagent\n"), "merge")
    let settled = false
    const waiting = fx.sync.waitPendingSnapshot(1).then(() => { settled = true })
    await Promise.resolve()
    expect(settled).toBe(false)
    release()
    await waiting
    expect(settled).toBe(true)
  })

  it("takes the disk text as one undo step", () => {
    const fx = fixture("a\nb\n")
    fx.type(2, "mine ")
    fx.sync.reconcile(1, disk("a\ntheirs b\n"), "merge")
    expect(fx.sync.reconcile(1, disk("a\ntheirs b\n"), "takeDisk")).toBe("applied")
    expect(fx.text()).toBe("a\ntheirs b\n")
    expect(fx.state().divergence.kind).toBe("none")
    expect(undone(fx.view!)).toBe("a\nmine b\n")
  })

  it("snapshots each disk version once", () => {
    const fx = fixture("a\nb\n")
    fx.type(2, "mine ")
    fx.sync.reconcile(1, disk("a\ntheirs b\n"), "merge")
    fx.sync.reconcile(1, disk("a\ntheirs b\n"), "merge")
    fx.sync.reconcile(1, disk("a\nother b\n"), "merge")
    expect(fx.host.snapshotDocument).toHaveBeenCalledTimes(2)
    expect(fx.host.snapshotDocument).toHaveBeenCalledWith(PATH)
  })

  it("defers while an IME composition is active", () => {
    const fx = fixture("a\n")
    Object.defineProperty(fx.view!, "composing", { get: () => true })
    expect(fx.sync.reconcile(1, disk("a\nagent\n"), "merge")).toBe("deferred")
    expect(fx.text()).toBe("a\n")
    expect(fx.host.onApplied).not.toHaveBeenCalled()
  })

  it("ignores stale calls during a save or for another path", () => {
    const fx = fixture("a\n")
    fx.setState(beginSave(fx.state(), 1, "a\n"))
    expect(fx.sync.reconcile(1, disk("a\nagent\n"), "merge")).toBe("stale")
    fx.setState(initialSaveState())
    expect(fx.sync.reconcile(1, { ...disk("x\n"), requestedPath: "/notes/b.md" }, "merge")).toBe("stale")
    expect(fx.text()).toBe("a\n")
    expect(fx.host.snapshotDocument).not.toHaveBeenCalled()
  })

  it("reloads an evicted clean tab without a view", () => {
    const fx = fixture("a\n", { withView: false })
    expect(fx.sync.reconcile(1, disk("a\nagent\n"), "merge")).toBe("applied")
    expect(fx.host.resetTabDocument).toHaveBeenCalledTimes(1)
    expect(sessionSavedContents(fx.tab())).toBe("a\nagent\n")
    expect(fx.host.recordMerge).not.toHaveBeenCalled()
  })

  it("never resets a dirty tab without a view on merge, but allows takeDisk", () => {
    const fx = fixture("a\n", { withView: false })
    fx.setStored("a\nmine\n")
    expect(fx.sync.reconcile(1, disk("a\nagent\n"), "merge")).toBe("conflict")
    expect(fx.host.resetTabDocument).not.toHaveBeenCalled()
    expect(fx.sync.reconcile(1, disk("a\nagent\n"), "takeDisk")).toBe("applied")
    expect(fx.host.resetTabDocument).toHaveBeenCalledTimes(1)
  })
})

describe("externalSync merge review", () => {
  it("records the applied merge with its before and after text", () => {
    const fx = fixture("a\nb\nc\n")
    fx.type(5, "typing")
    expect(fx.sync.reconcile(1, disk("agent\na\nb\nc\n"), "merge")).toBe("applied")
    expect(fx.host.recordMerge).toHaveBeenCalledTimes(1)
    expect(fx.host.recordMerge).toHaveBeenCalledWith(1, {
      before: "a\nb\nctyping\n",
      after: "agent\na\nb\nctyping\n",
      kind: "merged",
    })
  })

  it("records a stale whole-file write as restored", () => {
    const fx = fixture("a\nb\nc\nd\ne\n")
    fx.type(2, "user ")
    fx.save()
    expect(fx.sync.reconcile(1, disk("a\nb\nc\nd\nagent\n"), "merge")).toBe("applied")
    expect(fx.host.recordMerge).toHaveBeenCalledWith(1, {
      before: "a\nuser b\nc\nd\ne\n",
      after: "a\nuser b\nc\nd\nagent\n",
      kind: "restored",
    })
  })

  it("records a takeDisk reload as reloaded", () => {
    const fx = fixture("a\nb\n")
    fx.type(2, "mine ")
    expect(fx.sync.reconcile(1, disk("a\ntheirs b\n"), "takeDisk")).toBe("applied")
    expect(fx.host.recordMerge).toHaveBeenCalledWith(1, {
      before: "a\nmine b\n",
      after: "a\ntheirs b\n",
      kind: "reloaded",
    })
  })

  it("records nothing when the merge changes no text", () => {
    const fx = fixture("a\nb\n")
    fx.type(2, "mine ")
    expect(fx.sync.reconcile(1, disk("a\nmine b\n"), "merge")).toBe("applied")
    expect(fx.host.recordMerge).not.toHaveBeenCalled()
  })

  it("records nothing above the review size ceiling", () => {
    const huge = `${"x".repeat(200_001)}\n`
    const fx = fixture(huge)
    expect(fx.sync.reconcile(1, disk(`${huge}agent\n`), "merge")).toBe("applied")
    expect(fx.text()).toBe(`${huge}agent\n`)
    expect(fx.host.showTransientStatus).toHaveBeenCalledTimes(1)
    expect(fx.host.recordMerge).not.toHaveBeenCalled()
  })
})
