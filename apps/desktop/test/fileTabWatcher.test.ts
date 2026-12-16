import { describe, expect, it, vi } from "vitest"
import type { DiskSnapshot, ExpectedDocumentVersion } from "../src/desktopServices"
import { beginSave, initialSaveState, type SaveStateByTab } from "../src/documentSaveState"
import { createFileTabWatcher } from "../src/fileTabWatcher"
import { createFileSession, markSaved, type EditorSession } from "../src/session"
import { createWorkspace, type Workspace } from "../src/workspace"
import { versionFor } from "./fakeDisk"

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function makeWatcherFixture(paths: readonly string[]) {
  const tabs: EditorSession[] = paths.map((path, index) =>
    createFileSession(index + 1, path, "baseline", versionFor(path, "baseline")),
  )
  let workspace: Workspace = { ...createWorkspace(), tabs }
  const contentsByTab = new Map<number, string>(tabs.map(tab => [tab.id, "baseline"]))
  let states: SaveStateByTab = Object.fromEntries(tabs.map(tab => [tab.id, initialSaveState()]))
  const setSaveStates = vi.fn((next: SaveStateByTab) => {
    states = next
  })
  const logReadFailed = vi.fn()
  const logReadRecovered = vi.fn()
  const readDocumentVersion = vi.fn<(path: string) => Promise<ExpectedDocumentVersion>>(
    async path => ({ kind: "existing", version: versionFor(path, "baseline") }),
  )
  const readDocument = vi.fn<(path: string) => Promise<DiskSnapshot>>(
    async path => ({
      kind: "existing",
      requestedPath: path,
      contents: "external",
      version: versionFor(path, "external"),
    }),
  )

  const poll = createFileTabWatcher({
    getWorkspace: () => workspace,
    getContents: tabId => contentsByTab.get(tabId) ?? "baseline",
    getSaveStates: () => states,
    setSaveStates,
    readDocumentVersion,
    readDocument,
    logReadFailed,
    logReadRecovered,
  })

  return {
    poll,
    tabs,
    getWorkspace: () => workspace,
    setWorkspace: (next: Workspace) => { workspace = next },
    setContents: (tabId: number, value: string) => { contentsByTab.set(tabId, value) },
    getStates: () => states,
    setStates: (next: SaveStateByTab) => { states = next },
    setSaveStates,
    readDocumentVersion,
    readDocument,
    logReadFailed,
    logReadRecovered,
  }
}

describe("createFileTabWatcher", () => {
  it("probes open tabs concurrently and batches divergence into one setSaveStates pass", async () => {
    const fx = makeWatcherFixture(["/notes/1.md", "/notes/2.md", "/notes/3.md"])
    const gates = new Map<string, ReturnType<typeof deferred<ExpectedDocumentVersion>>>()
    fx.readDocumentVersion.mockImplementation(path => {
      const gate = deferred<ExpectedDocumentVersion>()
      gates.set(path, gate)
      return gate.promise
    })

    const polling = fx.poll()
    // All 3 version probes must start before any single probe resolves.
    await Promise.resolve()
    expect(fx.readDocumentVersion).toHaveBeenCalledTimes(3)
    expect(gates.size).toBe(3)

    gates.get("/notes/1.md")!.resolve({ kind: "existing", version: versionFor("/notes/1.md", "external") })
    gates.get("/notes/2.md")!.resolve({ kind: "existing", version: versionFor("/notes/2.md", "baseline") })
    gates.get("/notes/3.md")!.resolve({ kind: "existing", version: versionFor("/notes/3.md", "external") })
    await polling

    expect(fx.setSaveStates).toHaveBeenCalledTimes(1)
    expect(fx.getStates()[1]?.divergence.kind).toBe("externalChanged")
    expect(fx.getStates()[2]?.divergence.kind).toBe("none")
    expect(fx.getStates()[3]?.divergence.kind).toBe("externalChanged")
  })

  it("rejects stale observations when ioGeneration changes mid-probe", async () => {
    const fx = makeWatcherFixture(["/notes/1.md", "/notes/2.md"])
    const gates = new Map<string, ReturnType<typeof deferred<ExpectedDocumentVersion>>>()
    fx.readDocumentVersion.mockImplementation(path => {
      const gate = deferred<ExpectedDocumentVersion>()
      gates.set(path, gate)
      return gate.promise
    })

    const polling = fx.poll()
    await Promise.resolve()

    // Tab 1 starts a save while probes are in flight, advancing ioGeneration.
    fx.setStates({
      ...fx.getStates(),
      1: beginSave(fx.getStates()[1]!, 1, "baseline"),
    })

    gates.get("/notes/1.md")!.resolve({ kind: "existing", version: versionFor("/notes/1.md", "external") })
    gates.get("/notes/2.md")!.resolve({ kind: "existing", version: versionFor("/notes/2.md", "external") })
    await polling

    expect(fx.readDocument).not.toHaveBeenCalledWith("/notes/1.md")
    expect(fx.getStates()[1]?.divergence.kind).toBe("none")
    expect(fx.getStates()[2]?.divergence.kind).toBe("externalChanged")
  })

  it("rejects stale results when documentKey changes during content read", async () => {
    const fx = makeWatcherFixture(["/notes/1.md", "/notes/2.md"])
    fx.readDocumentVersion.mockImplementation(async path => ({
      kind: "existing",
      version: versionFor(path, "external"),
    }))
    const contentGates = new Map<string, ReturnType<typeof deferred<DiskSnapshot>>>()
    fx.readDocument.mockImplementation(path => {
      const gate = deferred<DiskSnapshot>()
      contentGates.set(path, gate)
      return gate.promise
    })

    const polling = fx.poll()
    await vi.waitFor(() => expect(contentGates.size).toBe(2))

    // Replace tab 1 with a new documentId (e.g., reload) while readDocument is in flight.
    const replaced = {
      ...markSaved(fx.tabs[0]!, "/notes/1.md", "reloaded", versionFor("/notes/1.md", "reloaded")),
      documentId: fx.tabs[0]!.documentId + 1,
    }
    fx.setWorkspace({
      ...fx.getWorkspace(),
      tabs: [replaced, fx.tabs[1]!],
    })

    contentGates.get("/notes/1.md")!.resolve({
      kind: "existing",
      requestedPath: "/notes/1.md",
      contents: "external",
      version: versionFor("/notes/1.md", "external"),
    })
    contentGates.get("/notes/2.md")!.resolve({
      kind: "existing",
      requestedPath: "/notes/2.md",
      contents: "external",
      version: versionFor("/notes/2.md", "external"),
    })
    await polling

    expect(fx.getStates()[1]?.divergence.kind).toBe("none")
    expect(fx.getStates()[2]?.divergence.kind).toBe("externalChanged")
    expect(fx.logReadRecovered).not.toHaveBeenCalledWith(fx.tabs[0])
  })

  it("isolates errors on one tab so remaining tabs still update", async () => {
    const fx = makeWatcherFixture(["/notes/1.md", "/notes/2.md", "/notes/3.md"])
    fx.readDocumentVersion.mockImplementation(async path => {
      if (path === "/notes/1.md") throw { code: "readFailed", message: "boom" }
      return { kind: "existing", version: versionFor(path, "external") }
    })

    await fx.poll()

    expect(fx.logReadFailed).toHaveBeenCalledTimes(1)
    expect(fx.getStates()[1]?.divergence.kind).toBe("none")
    expect(fx.getStates()[2]?.divergence.kind).toBe("externalChanged")
    expect(fx.getStates()[3]?.divergence.kind).toBe("externalChanged")
    expect(fx.setSaveStates).toHaveBeenCalledTimes(1)
  })

  it("classifies edits made while a slow sibling tab probes as contentConflict with the latest localSnapshot", async () => {
    const fx = makeWatcherFixture(["/notes/fast.md", "/notes/slow.md"])
    fx.readDocumentVersion.mockImplementation(async path => ({
      kind: "existing",
      version: versionFor(path, "external"),
    }))
    const slowGate = deferred<DiskSnapshot>()
    fx.readDocument.mockImplementation(path => {
      if (path === "/notes/slow.md") return slowGate.promise
      return Promise.resolve({
        kind: "existing",
        requestedPath: path,
        contents: "external fast",
        version: versionFor(path, "external fast"),
      })
    })

    const polling = fx.poll()
    await vi.waitFor(() => expect(fx.readDocument).toHaveBeenCalledWith("/notes/slow.md"))
    // fast.md already finished readDocument while clean, and now the user edits it
    // before slow.md resolves.
    fx.setContents(1, "user edit in flight")

    slowGate.resolve({
      kind: "existing",
      requestedPath: "/notes/slow.md",
      contents: "external slow",
      version: versionFor("/notes/slow.md", "external slow"),
    })
    await polling

    const fastDivergence = fx.getStates()[1]?.divergence
    expect(fastDivergence?.kind).toBe("contentConflict")
    if (fastDivergence?.kind === "contentConflict") {
      expect(fastDivergence.localSnapshot).toBe("user edit in flight")
    }
  })
})
