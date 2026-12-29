import { screen } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"
import type { EditorView } from "@codemirror/view"
import type { CreateEditorOptions } from "../src/Editor"
import { createAppHarness, expectPathShown, resetMountedApps } from "./appHarness"

vi.mock("@omd/engine", async importOriginal => {
  const actual = await importOriginal<typeof import("@omd/engine")>()
  return {
    ...actual,
    exportHtml: () => "<!doctype html><html>exported</html>",
    exportRichHtml: async () => "<!doctype html><html>exported</html>",
    collectOutline: () => [],
    getPendingOrderedListNormalization: vi.fn(() => null),
    acceptOrderedListNormalization: vi.fn(() => ({ kind: "accepted" as const, transaction: {} })),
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

afterEach(() => resetMountedApps())

describe("App external changes", () => {
  it("merges a clean external update in place without a banner", async () => {
    const harness = createAppHarness(editor)
    harness.renderApp()
    await harness.openFileTab("/notes/doc.md", "saved\n")
    vi.mocked(harness.services.clearRecovery).mockClear()
    const resetsAfterOpen = editor.reset.mock.calls.length
    harness.disk("/notes/doc.md").set("saved\nexternal\n")

    await harness.runWatcher()

    expect(screen.queryByRole("status", { name: "Save conflict" })).toBeNull()
    expect(harness.editorForTab(1).view.state.doc.toString()).toBe("saved\nexternal\n")
    expect(editor.reset.mock.calls.length).toBe(resetsAfterOpen)
    expectPathShown("/notes/doc.md")
    expect(harness.services.writeRecovery).not.toHaveBeenCalled()
    expect(harness.services.clearRecovery).not.toHaveBeenCalled()
    expect(screen.getByText("Merged external changes.")).toBeTruthy()
    expect(screen.getByRole("button", { name: "Merged external changes View" })).toBeTruthy()
  })

  it("clears the merge review entry once the tab is saved", async () => {
    const harness = createAppHarness(editor)
    harness.renderApp()
    await harness.openFileTab("/notes/doc.md", "saved\n")
    harness.disk("/notes/doc.md").set("saved\nexternal\n")

    await harness.runWatcher()
    expect(screen.getByRole("button", { name: "Merged external changes View" })).toBeTruthy()

    await harness.saveActive()

    expect(screen.queryByRole("button", { name: "Merged external changes View" })).toBeNull()
  })

  it("shows the restored wording for a stale whole-file write", async () => {
    const harness = createAppHarness(editor)
    harness.renderApp()
    await harness.openFileTab("/notes/doc.md", "a\nb\nc\nd\ne\n")
    harness.editorForTab(1).emit({
      doc: "a\nuser b\nc\nd\ne\n",
      docChanged: true,
      pendingNormalization: null,
    })
    await harness.saveActive()
    harness.disk("/notes/doc.md").set("a\nb\nc\nd\nagent\n")

    await harness.runWatcher()

    expect(harness.editorForTab(1).view.state.doc.toString()).toBe("a\nuser b\nc\nd\nagent\n")
    expect(screen.getByRole("button", {
      name: "Kept your saved text the external write left out View",
    })).toBeTruthy()
  })

  it("merges an external edit into unsaved local typing", async () => {
    const harness = createAppHarness(editor)
    harness.renderApp()
    await harness.openFileTab("/notes/doc.md", "a\nb\n")
    harness.editorForTab(1).emit({ doc: "a\nb\nmine\n", docChanged: true, pendingNormalization: null })
    harness.disk("/notes/doc.md").set("agent\na\nb\n")

    await harness.runWatcher()

    expect(screen.queryByRole("status", { name: "Save conflict" })).toBeNull()
    expect(harness.editorForTab(1).view.state.doc.toString()).toBe("agent\na\nb\nmine\n")
    expectPathShown("/notes/doc.md", { dirty: true })
  })

  it("keeps a real overlap as a conflict banner", async () => {
    const harness = createAppHarness(editor)
    harness.renderApp()
    await harness.openFileTab("/notes/doc.md", "a\nb\n")
    harness.editorForTab(1).emit({ doc: "a\nmine b\n", docChanged: true, pendingNormalization: null })
    harness.disk("/notes/doc.md").set("a\ntheirs b\n")

    await harness.runWatcher()

    expect(screen.getByRole("status", { name: "Save conflict" }).textContent)
      .toContain("changed on disk while you were editing")
    expect(harness.editorForTab(1).view.state.doc.toString()).toBe("a\nmine b\n")
  })

  it("records each observed disk version in Version History", async () => {
    const harness = createAppHarness(editor)
    harness.services.snapshotDocument = vi.fn(async () => undefined)
    harness.renderApp()
    await harness.openFileTab("/notes/doc.md", "a\n")
    harness.disk("/notes/doc.md").set("a\nagent\n")

    await harness.runWatcher()
    await harness.runWatcher()

    expect(harness.services.snapshotDocument).toHaveBeenCalledTimes(1)
    expect(harness.services.snapshotDocument).toHaveBeenCalledWith("/notes/doc.md")
  })
})
