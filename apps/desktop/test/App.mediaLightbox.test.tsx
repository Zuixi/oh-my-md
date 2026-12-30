import { act, screen, waitFor } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"
import type { EditorView } from "@codemirror/view"
import type { CreateEditorOptions } from "../src/Editor"
import { createAppHarness, resetMountedApps } from "./appHarness"

vi.mock("@omd/engine", async importOriginal => {
  const actual = await importOriginal<typeof import("@omd/engine")>()
  return {
    ...actual,
    peekMermaidSvg: () => ({
      id: "omd-lb-cached",
      svg: '<svg id="omd-lb-cached" width="640" height="320" viewBox="0 0 640 320"><g/></svg>',
      dimensions: { width: 640, height: 320 },
    }),
    renderMermaidSvg: vi.fn(async () => ({
      id: "omd-lb-1",
      svg: '<svg id="omd-lb-1" width="640" height="320" viewBox="0 0 640 320"><g/></svg>',
      dimensions: { width: 640, height: 320 },
    })),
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

describe("App Mermaid MediaLightbox integration", () => {
  it("opens MediaLightbox on the first Mermaid zoom click after opening a standalone file under StrictMode", async () => {
    const origShowModal = HTMLDialogElement.prototype.showModal
    const origClose = HTMLDialogElement.prototype.close
    HTMLDialogElement.prototype.showModal = function showModalSpec() {
      this.setAttribute("open", "")
    }
    HTMLDialogElement.prototype.close = function closeSpec() {
      if (!this.hasAttribute("open")) return
      this.removeAttribute("open")
      const el = this
      window.setTimeout(() => {
        el.dispatchEvent(new Event("close"))
      }, 0)
    }

    try {
      const harness = createAppHarness(editor)
      harness.services.allowWorkspaceDir = vi.fn(async () => ({ kind: "notPromotable" as const }))
      harness.renderApp({ strict: true })

      const doc = [
        "# Diagram",
        "",
        "```mermaid",
        "sequenceDiagram",
        "  A->>B: hello",
        "```",
      ].join("\n")
      await harness.openIntoActive("/standalone/seq.md", doc)

      expect(screen.getAllByText("seq.md").length).toBeGreaterThan(0)

      const activeEditor = harness.editorForTab(1)
      act(() => {
        activeEditor.getOptions().onInspectMedia?.({
          kind: "mermaid",
          source: "sequenceDiagram\n  A->>B: hello",
        })
      })

      await waitFor(() => {
        const dialog = document.querySelector<HTMLDialogElement>("dialog.media-lightbox.media-lightbox--mermaid")
        expect(dialog).toBeTruthy()
        expect(dialog?.open).toBe(true)
      })

      await new Promise(resolve => window.setTimeout(resolve, 25))
      const settledDialog = document.querySelector<HTMLDialogElement>("dialog.media-lightbox.media-lightbox--mermaid")
      expect(settledDialog).toBeTruthy()
      expect(settledDialog?.open).toBe(true)
    } finally {
      HTMLDialogElement.prototype.showModal = origShowModal
      HTMLDialogElement.prototype.close = origClose
    }
  })

  it("opens MediaLightbox on the very first zoom click in production mode without StrictMode after async standalone open", async () => {
    const harness = createAppHarness(editor)
    harness.services.allowWorkspaceDir = vi.fn(async () => ({ kind: "notPromotable" as const }))
    harness.seedFile("/standalone/prod-seq.md", "# Prod\n")

    let resolveRead!: () => void
    const origRead = harness.services.readDocument
    harness.services.readDocument = vi.fn(async (path: string) => {
      await new Promise<void>(resolve => { resolveRead = resolve })
      return origRead(path)
    })
    vi.mocked(harness.services.pickOpenPath).mockResolvedValueOnce("/standalone/prod-seq.md")

    harness.renderApp({ strict: false })

    window.dispatchEvent(new KeyboardEvent("keydown", { key: "o", metaKey: true, bubbles: true }))
    await waitFor(() => expect(harness.services.readDocument).toHaveBeenCalledTimes(1))

    resolveRead()
    await new Promise(resolve => window.setTimeout(resolve, 10))
    expect(screen.getAllByText("prod-seq.md").length).toBeGreaterThan(0)

    const activeEditor = harness.editorForTab(1)
    act(() => {
      activeEditor.getOptions().onInspectMedia?.({
        kind: "mermaid",
        source: "sequenceDiagram\n  A->>B: prod",
      })
    })

    await waitFor(() => {
      const dialog = document.querySelector<HTMLDialogElement>("dialog.media-lightbox.media-lightbox--mermaid")
      expect(dialog).toBeTruthy()
    })
  })
})
