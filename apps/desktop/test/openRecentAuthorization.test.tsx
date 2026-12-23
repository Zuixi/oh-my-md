import { act, waitFor } from "@testing-library/react"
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

function captureMenu(harness: ReturnType<typeof createAppHarness>) {
  let send: ((id: string) => void) | undefined
  harness.services.listenMenu = handler => {
    send = handler
    return () => { send = undefined }
  }
  return {
    ready: () => send !== undefined,
    send: (id: string) => {
      if (!send) throw new Error("menu listener was not registered")
      act(() => send?.(id))
    },
  }
}

describe("Open Recent authorization", () => {
  it("re-authorizes a recent path through Rust before reading the document", async () => {
    const harness = createAppHarness(editor)
    harness.seedFile("/notes/doc.md", "# doc")
    const authorizeRecentFile = vi.fn(async () => undefined)
    harness.services.authorizeRecentFile = authorizeRecentFile
    const menu = captureMenu(harness)
    harness.renderApp()
    await waitFor(() => expect(menu.ready()).toBe(true))

    menu.send("recent:/notes/doc.md")

    await waitFor(() => expectPathShown("/notes/doc.md"))
    expect(authorizeRecentFile).toHaveBeenCalledWith("/notes/doc.md")
    const authorized = authorizeRecentFile.mock.invocationCallOrder[0]
    const read = vi.mocked(harness.services.readDocument).mock.invocationCallOrder[0]
    expect(authorized).toBeLessThan(read)
  })

  it("does not read a recent document when Rust rejects the authorization", async () => {
    const harness = createAppHarness(editor)
    harness.seedFile("/notes/secret.md", "# secret")
    harness.services.authorizeRecentFile = vi.fn(async () => {
      throw new Error("path is not a recent file")
    })
    const menu = captureMenu(harness)
    harness.renderApp()
    await waitFor(() => expect(menu.ready()).toBe(true))

    menu.send("recent:/notes/secret.md")

    await waitFor(() => {
      expect(harness.services.reportError).toHaveBeenCalledWith(
        expect.stringContaining("path is not a recent file"),
      )
    })
    expect(harness.services.readDocument).not.toHaveBeenCalledWith("/notes/secret.md")
  })
})
