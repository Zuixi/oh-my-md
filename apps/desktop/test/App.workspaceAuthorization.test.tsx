import { act, fireEvent, screen, waitFor } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"
import type { EditorView } from "@codemirror/view"
import type { CreateEditorOptions } from "../src/Editor"
import type { TreeEntry } from "../src/FileTree"
import type { SavedSessionState } from "../src/sessionRestore"
import { t } from "../src/i18n"
import { createAppHarness, resetMountedApps, type AppHarness } from "./appHarness"

vi.mock("@omd/engine", async importOriginal => {
  const actual = await importOriginal<typeof import("@omd/engine")>()
  return {
    ...actual,
    exportHtml: () => "<!doctype html><html>exported</html>",
    exportRichHtml: async () => "<!doctype html><html>exported</html>",
    collectOutline: () => [],
    getPendingOrderedListNormalization: vi.fn(() => null),
    acceptOrderedListNormalization: vi.fn(() => ({
      kind: "accepted" as const,
      transaction: {},
    })),
    rejectOrderedListNormalization: vi.fn(() => ({
      kind: "reverted" as const,
      transaction: {},
      restoredMarkers: 1,
      skippedMarkers: 0,
    })),
  }
})

const { editor } = vi.hoisted(() => ({
  editor: {
    create: vi.fn(),
    reset: vi.fn(),
  },
}))

vi.mock("../src/Editor", async importOriginal => {
  const actual = await importOriginal<typeof import("../src/Editor")>()
  return {
    ...actual,
    createEditor: (parent: HTMLElement, options: CreateEditorOptions) =>
      editor.create(parent, options),
    resetEditorDocument: (view: EditorView, options: CreateEditorOptions) =>
      editor.reset(view, options),
  }
})

afterEach(() => {
  resetMountedApps()
})

async function flushedFolder(harness: AppHarness): Promise<string | null | undefined> {
  const saved: SavedSessionState[] = []
  harness.services.saveSessionState = vi.fn(async state => { saved.push(state) })
  await act(async () => { await harness.triggerSessionFlush() })
  return saved[saved.length - 1]?.folder
}

describe("workspace folder reveal authorization", () => {
  it("keeps a standalone file outside a workspace when Rust says notPromotable", async () => {
    const harness = createAppHarness(editor)
    harness.services.getSessionState = vi.fn(async () => null)
    harness.services.allowWorkspaceDir = vi.fn(async () => ({ kind: "notPromotable" as const }))
    const listDir = vi.fn(async () => [] as TreeEntry[])
    harness.services.listDir = listDir
    harness.renderApp()

    await harness.openFileTab("/home/user/note.md", "# note")
    await waitFor(() => {
      expect(harness.services.allowWorkspaceDir).toHaveBeenCalledWith("/home/user")
    })
    await act(async () => { await Promise.resolve() })

    expect(harness.services.reportError).not.toHaveBeenCalled()
    expect(listDir).not.toHaveBeenCalled()
    expect(await flushedFolder(harness)).toBeNull()
  })

  it("commits the folder Rust granted, not merely the document's parent", async () => {
    const harness = createAppHarness(editor)
    harness.services.getSessionState = vi.fn(async () => null)
    harness.services.allowWorkspaceDir = vi.fn(async () => ({
      kind: "granted" as const,
      folder: "/notes",
    }))
    harness.renderApp()

    await harness.openFileTab("/notes/sub/doc.md", "# doc")
    await waitFor(() => {
      expect(harness.services.allowWorkspaceDir).toHaveBeenCalledWith("/notes/sub")
    })
    await act(async () => { await Promise.resolve() })

    expect(await flushedFolder(harness)).toBe("/notes")
  })
})

describe("explicit folder selection", () => {
  it("reports an authorization rejection without opening the folder", async () => {
    const harness = createAppHarness(editor)
    harness.services.getSessionState = vi.fn(async () => null)
    harness.services.pickFolder = vi.fn(async () => "/notes")
    harness.services.allowWorkspaceDir = vi.fn(async () => {
      throw new Error("directory not authorized")
    })
    harness.renderApp()

    fireEvent.click(screen.getByRole("button", { name: "Open Folder" }))
    await waitFor(() => {
      expect(harness.services.reportError).toHaveBeenCalledWith(
        `${t("error.folderListingFailed")}: directory not authorized`,
      )
    })
    expect(await flushedFolder(harness)).toBeNull()
  })

  it("reports a notPromotable outcome without opening the folder", async () => {
    const harness = createAppHarness(editor)
    harness.services.getSessionState = vi.fn(async () => null)
    harness.services.pickFolder = vi.fn(async () => "/notes")
    harness.services.allowWorkspaceDir = vi.fn(async () => ({ kind: "notPromotable" as const }))
    harness.renderApp()

    fireEvent.click(screen.getByRole("button", { name: "Open Folder" }))
    await waitFor(() => {
      expect(harness.services.reportError).toHaveBeenCalledWith(t("error.folderListingFailed"))
    })
    expect(await flushedFolder(harness)).toBeNull()
  })
})

describe("reload with stale Rust roots then open file", () => {
  it("does not poison the workspace while stale roots refuse, then reveals after reset", async () => {
    // Models Rust's per-window workspace roots as the renderer sees them.
    let rustRoots = ["/stale-root"]
    const allowWorkspaceDir = vi.fn(async (path: string) => {
      if (rustRoots.includes(path)) return { kind: "granted" as const, folder: path }
      if (rustRoots.length > 0) return { kind: "notPromotable" as const }
      rustRoots.push(path)
      return { kind: "granted" as const, folder: path }
    })
    const beforeReload = createAppHarness(editor)
    beforeReload.services.getSessionState = vi.fn(async () => null)
    beforeReload.services.allowWorkspaceDir = allowWorkspaceDir
    const listDirBefore = vi.fn(async () => [] as TreeEntry[])
    beforeReload.services.listDir = listDirBefore
    beforeReload.renderApp()

    await beforeReload.openFileTab("/notes/doc.md", "# doc")
    await waitFor(() => {
      expect(allowWorkspaceDir).toHaveBeenCalledWith("/notes")
    })
    // Stale Rust roots refuse the reveal: stay standalone with no error toast
    // and no folder committed to the session shard.
    expect(beforeReload.services.reportError).not.toHaveBeenCalled()
    expect(listDirBefore).not.toHaveBeenCalled()
    expect(await flushedFolder(beforeReload)).toBeNull()
    resetMountedApps()

    // The page-load hook cleared Rust's stale roots; the reloaded renderer
    // opens the file and the standalone file's parent is now promotable.
    rustRoots = []
    const afterReload = createAppHarness(editor)
    afterReload.services.getSessionState = vi.fn(async () => null)
    afterReload.services.allowWorkspaceDir = allowWorkspaceDir
    const listDirAfter = vi.fn(async () => [] as TreeEntry[])
    afterReload.services.listDir = listDirAfter
    afterReload.renderApp()

    await afterReload.openFileTab("/notes/doc.md", "# doc")
    await waitFor(() => {
      expect(listDirAfter).toHaveBeenCalledWith("/notes")
    })
    expect(afterReload.services.reportError).not.toHaveBeenCalled()
    expect(await flushedFolder(afterReload)).toBe("/notes")
  })
})
