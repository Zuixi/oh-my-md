import { describe, expect, it, vi } from "vitest"
import {
  canOpenDiff,
  diskSnapshotFromDivergence,
  makeConflictActions,
  type ConflictActionDeps,
} from "../src/conflictActions"
import { initialSaveState } from "../src/documentSaveState"
import { versionFor } from "./fakeDisk"
import { useSpyLogger } from "./setup"

function makeDeps(overrides: Partial<ConflictActionDeps> = {}): ConflictActionDeps {
  const disk = {
    requestedPath: "/notes/a.md",
    contents: "theirs",
    version: versionFor("/notes/a.md", "theirs"),
  }
  return {
    services: {
      pickOpenPath: vi.fn(),
      pickSavePath: vi.fn(),
      readDocument: vi.fn(async () => ({ kind: "existing" as const, ...disk })),
      readDocumentVersion: vi.fn(),
      saveDocument: vi.fn(),
      readFile: vi.fn(),
      writeFile: vi.fn(),
      allowDocumentAssets: vi.fn(),
      confirmDiscard: vi.fn(() => true),
      reportError: vi.fn(),
    },
    getSession: () => ({
      id: 1,
      documentId: 1,
      persistence: {
        kind: "file" as const,
        requestedPath: "/notes/a.md",
        savedContents: "saved",
        version: versionFor("/notes/a.md", "saved"),
      },
    }),
    getContents: () => "mine",
    isDirty: () => true,
    getSaveState: () => ({
      ...initialSaveState(),
      divergence: { kind: "contentConflict", localSnapshot: "mine", disk },
    }),
    saveFile: vi.fn(async () => undefined),
    saveCopy: vi.fn(async () => undefined),
    resetFromSnapshot: vi.fn(),
    reconcile: vi.fn(() => "applied" as const),
    setDivergence: vi.fn(),
    clearDivergence: vi.fn(),
    clearSaveFailed: vi.fn(),
    openDiff: vi.fn(),
    closeTab: vi.fn(),
    clearRecoveryForTab: vi.fn(),
    ...overrides,
  }
}

describe("diskSnapshotFromDivergence", () => {
  it("returns disk snapshots for comparable divergences", () => {
    const disk = {
      requestedPath: "/notes/a.md",
      contents: "theirs",
      version: versionFor("/notes/a.md", "theirs"),
    }
    expect(diskSnapshotFromDivergence({ kind: "contentConflict", localSnapshot: "mine", disk }))
      .toEqual(disk)
    expect(diskSnapshotFromDivergence({ kind: "pathChanged", localSnapshot: "mine" })).toBeNull()
    expect(canOpenDiff({ kind: "pathChanged", localSnapshot: "mine" })).toBe(false)
  })
})

describe("makeConflictActions", () => {
  it("compare opens the diff panel without touching disk or state", () => {
    const deps = makeDeps()
    const actions = makeConflictActions(deps)
    actions.compare(1)
    expect(deps.openDiff).toHaveBeenCalledWith(1)
    expect(deps.saveFile).not.toHaveBeenCalled()
  })

  it("reloadDisk takes the disk text through reconcile without a confirm dialog", async () => {
    const deps = makeDeps()
    await makeConflictActions(deps).reloadDisk(1)
    expect(deps.services.confirmDiscard).not.toHaveBeenCalled()
    expect(deps.reconcile).toHaveBeenCalledWith(1, expect.objectContaining({ contents: "theirs" }), "takeDisk")
    expect(deps.resetFromSnapshot).not.toHaveBeenCalled()
  })

  it("records confirmed reload with the prior divergence kind, without logging document text", async () => {
    const logger = useSpyLogger()
    const deps = makeDeps()
    await makeConflictActions(deps).reloadDisk(1)
    expect(logger.info).toHaveBeenCalledWith("conflict", expect.stringContaining("action=reloadDisk phase=applied"))
    expect(logger.info).toHaveBeenCalledWith("conflict", expect.stringContaining("kind=contentConflict"))
    expect(JSON.stringify(vi.mocked(logger.info).mock.calls)).not.toContain("theirs")
    expect(JSON.stringify(vi.mocked(logger.info).mock.calls)).not.toContain("mine")
  })

  it("does not claim a reload succeeded when reconcile did not apply it", async () => {
    const logger = useSpyLogger()
    const deps = makeDeps({ reconcile: vi.fn(() => "deferred" as const) })
    await makeConflictActions(deps).reloadDisk(1)
    expect(logger.info).not.toHaveBeenCalled()
  })

  it("ignores a disk response for a document replaced while the action was pending", async () => {
    const logger = useSpyLogger()
    let documentId = 1
    const base = makeDeps()
    const deps = makeDeps({
      getSession: () => ({ ...base.getSession(1)!, documentId }),
      services: { ...base.services, readDocument: vi.fn(async () => {
        documentId = 2
        return { kind: "existing" as const, requestedPath: "/notes/a.md", contents: "older document", version: versionFor("/notes/a.md", "older document") }
      }) },
    })
    await makeConflictActions(deps).reloadDisk(1)
    expect(deps.reconcile).not.toHaveBeenCalled()
    expect(logger.info).not.toHaveBeenCalled()
  })

  it("overwriteDisk uses the conflict disk version", async () => {
    const disk = {
      requestedPath: "/notes/a.md",
      contents: "theirs",
      version: versionFor("/notes/a.md", "theirs"),
    }
    const saveFile = vi.fn(async () => undefined)
    const deps = makeDeps({ saveFile })
    await makeConflictActions(deps).overwriteDisk(1)
    expect(saveFile).toHaveBeenCalledWith(1, "explicit", {
      kind: "overwrite",
      expected: { kind: "existing", version: disk.version },
    })
  })

  it("closeDiscard clears recovery after confirmation", () => {
    const deps = makeDeps()
    makeConflictActions(deps).closeDiscard(1)
    expect(deps.clearRecoveryForTab).toHaveBeenCalledWith(1)
    expect(deps.closeTab).toHaveBeenCalledWith(1)
  })

  it("retry clears save failed before saving again", async () => {
    const deps = makeDeps()
    await makeConflictActions(deps).retry(1)
    expect(deps.clearSaveFailed).toHaveBeenCalledWith(1)
    expect(deps.saveFile).toHaveBeenCalledWith(1, "explicit")
  })

  it("saveCopy delegates to the injected saveCopy callback", async () => {
    const saveCopy = vi.fn(async () => undefined)
    const deps = makeDeps({ saveCopy })
    await makeConflictActions(deps).saveCopy(1)
    expect(saveCopy).toHaveBeenCalledWith(1)
  })
})
