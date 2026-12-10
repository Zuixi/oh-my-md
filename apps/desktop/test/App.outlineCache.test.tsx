import { act, fireEvent, screen } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { EditorView } from "@codemirror/view"
import { STORAGE_KEY_OUTLINE_OPEN } from "../src/constants"
import { INDEX_CHANGE_COALESCE_MS } from "../src/documentIndexClient"
import type { CreateEditorOptions } from "../src/Editor"
import { createAppHarness, resetMountedApps } from "./appHarness"

vi.mock("@omd/engine", async importOriginal => {
  const actual = await importOriginal<typeof import("@omd/engine")>()
  return {
    ...actual,
    exportHtml: () => "<!doctype html><html>exported</html>",
    exportRichHtml: async () => "<!doctype html><html>exported</html>",
    getPendingOrderedListNormalization: vi.fn(() => null),
  }
})

const { editor } = vi.hoisted(() => ({
  editor: { create: vi.fn(), reset: vi.fn() },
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
beforeEach(() => { localStorage.removeItem(STORAGE_KEY_OUTLINE_OPEN) })

function outlinePanelText(): string {
  return document.querySelector("#outline-panel")?.textContent ?? ""
}

describe("per-tab document-index outline projection", () => {
  it("switches cleanly between indexed tabs without leaking headings across tabs", async () => {
    const harness = createAppHarness(editor)
    harness.renderApp()
    await harness.openFileTab("/a.md", "# Alpha\n\n## Alpha Child")
    await harness.openInNewTab("/b.md", "# Beta\n\n## Beta Child")
    fireEvent.click(screen.getByRole("button", { name: "Show outline" }))

    await screen.findByRole("button", { name: "Beta Child" })
    expect(outlinePanelText()).toContain("Beta")
    expect(outlinePanelText()).not.toContain("Alpha")

    harness.activateTab(1)
    expect(outlinePanelText()).toContain("Alpha")
    expect(outlinePanelText()).toContain("Alpha Child")
    expect(outlinePanelText()).not.toContain("Beta")

    harness.activateTab(2)
    expect(outlinePanelText()).toContain("Beta")
    expect(outlinePanelText()).toContain("Beta Child")
    expect(outlinePanelText()).not.toContain("Alpha")
  })

  it("updates the outline after edits and isolates background tab edits", async () => {
    const harness = createAppHarness(editor)
    harness.renderApp()
    await harness.openFileTab("/a.md", "# Alpha")
    await harness.openInNewTab("/b.md", "# Beta")
    fireEvent.click(screen.getByRole("button", { name: "Show outline" }))
    await screen.findByRole("button", { name: "Beta" })

    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      harness.editorForTab(1).emit({
        doc: "# Alpha Edited\n\n## Added Section",
        docChanged: true,
        pendingNormalization: null,
      })
      await act(async () => { await vi.advanceTimersByTimeAsync(INDEX_CHANGE_COALESCE_MS + 30) })
      expect(outlinePanelText()).toContain("Beta")
      expect(outlinePanelText()).not.toContain("Alpha Edited")

      harness.activateTab(1)
      expect(outlinePanelText()).toContain("Alpha Edited")
      expect(outlinePanelText()).toContain("Added Section")
    } finally {
      vi.useRealTimers()
    }
  })

  it("refreshes immediately when resetTabDocument swaps the active tab back to version 0", async () => {
    const harness = createAppHarness(editor)
    harness.renderApp()
    fireEvent.click(screen.getByRole("button", { name: "Show outline" }))
    await harness.openFileTab("/a.md", "# Alpha")
    await screen.findByRole("button", { name: "Alpha" })

    await harness.openFileTab("/fresh.md", "# Fresh\n\n## Second")
    await screen.findByRole("button", { name: "Second" })
    expect(outlinePanelText()).toContain("Fresh")
    expect(outlinePanelText()).not.toContain("Alpha")
  })

  it("renders every heading in a >14KB document without 3000-char truncation", async () => {
    const filler = "Prose paragraph designed to exceed CodeMirror's initial 3000-character parse slice. ".repeat(45)
    const longDoc = [
      filler,
      "## Useful",
      filler,
      "## Clear",
      filler,
      "## Yours",
      filler,
      "## Making it",
      filler,
      "## Getting it on the page",
    ].join("\n\n")

    const harness = createAppHarness(editor)
    harness.renderApp()
    await harness.openFileTab("/long.md", longDoc)
    fireEvent.click(screen.getByRole("button", { name: "Show outline" }))

    await screen.findByRole("button", { name: "Getting it on the page" })
    for (const heading of ["Useful", "Clear", "Yours", "Making it", "Getting it on the page"]) {
      expect(screen.getByRole("button", { name: heading })).toBeTruthy()
    }
  })
})
