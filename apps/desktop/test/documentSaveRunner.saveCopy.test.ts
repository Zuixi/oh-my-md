import { describe, expect, it, vi } from "vitest"
import { SAVE_COPY_SAME_PATH_MESSAGE } from "../src/conflictActions"
import { createSaveCopy } from "../src/documentSaveRunner"
import { createFileSession } from "../src/session"

describe("save copy path identity", () => {
  it("refuses the resolved path in a different Windows form", async () => {
    const reportStatus = vi.fn()
    const saveDocument = vi.fn(async () => {
      throw new Error("the same-path check must run before saving")
    })
    const saveCopy = createSaveCopy({
      // Rust reports the canonical (extended-length) spelling; the picker
      // returns the native one. Both name the same file.
      getTab: () => createFileSession(1, "C:\\notes\\a.md", "mine", {
        resolvedPath: "\\\\?\\C:\\notes\\a.md",
        fingerprint: "v1:aa",
      }),
      getContents: () => "mine",
      pickSavePath: async () => "C:\\notes\\a.md",
      readDocumentVersion: async () => {
        throw new Error("the same-path check must run before probing")
      },
      saveDocument,
      enqueue: async (_tabId, work) => work(),
      reportStatus,
    })

    await saveCopy(1)

    expect(reportStatus).toHaveBeenCalledWith(SAVE_COPY_SAME_PATH_MESSAGE)
    expect(saveDocument).not.toHaveBeenCalled()
  })

  it("revokes picker pre-authorization even when probe or save fails or conflicts", async () => {
    const reportStatus = vi.fn()
    const revokeDocumentAssets = vi.fn(async () => undefined)
    const tab = createFileSession(1, "C:\\notes\\a.md", "mine", {
      resolvedPath: "C:\\notes\\a.md",
      fingerprint: "v1:aa",
    })
    const workspace = { tabs: [tab], activeId: 1, nextId: 2, folder: "C:\\notes" }

    // Case 1: readDocumentVersion throws
    const saveCopyProbeFail = createSaveCopy({
      getTab: () => tab,
      getContents: () => "mine",
      pickSavePath: async () => "C:\\outside\\copy1.md",
      readDocumentVersion: async () => {
        throw { code: "permissionDenied", message: "denied" }
      },
      saveDocument: vi.fn(),
      enqueue: async (_tabId, work) => work(),
      reportStatus,
      getWorkspace: () => workspace,
      revokeDocumentAssets,
    })
    await saveCopyProbeFail(1)
    expect(revokeDocumentAssets).toHaveBeenCalledWith("C:\\outside\\copy1.md", ["C:\\notes\\a.md"])

    // Case 2: saveDocument returns conflict
    revokeDocumentAssets.mockClear()
    const saveCopyConflict = createSaveCopy({
      getTab: () => tab,
      getContents: () => "mine",
      pickSavePath: async () => "C:\\outside\\copy2.md",
      readDocumentVersion: async () => ({ kind: "missing" as const }),
      saveDocument: async () => ({
        status: "deletedConflict" as const,
        requestedPath: "C:\\outside\\copy2.md",
      }),
      enqueue: async (_tabId, work) => work(),
      reportStatus,
      getWorkspace: () => workspace,
      revokeDocumentAssets,
    })
    await saveCopyConflict(1)
    expect(revokeDocumentAssets).toHaveBeenCalledWith("C:\\outside\\copy2.md", ["C:\\notes\\a.md"])
  })
})
