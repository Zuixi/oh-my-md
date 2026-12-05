import { fireEvent, waitFor } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"
import type { EditorView } from "@codemirror/view"
import type { CreateEditorOptions } from "../src/Editor"
import { createAppHarness, resetMountedApps } from "./appHarness"

vi.mock("@omd/engine", async importOriginal => {
  const actual = await importOriginal<typeof import("@omd/engine")>()
  return {
    ...actual,
    exportHtml: () => "<!doctype html><html>exported</html>",
    exportRichHtml: async () => "<!doctype html><html>exported</html>",
    collectOutline: () => [],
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

describe("new window shortcut wiring", () => {
  it("invokes createNewWindow on Mod+Shift+N", async () => {
    const harness = createAppHarness(editor)
    const createNewWindow = vi.fn(async () => undefined)
    harness.services.createNewWindow = createNewWindow

    harness.renderApp()
    fireEvent.keyDown(window, { key: "N", ctrlKey: true, shiftKey: true })

    await waitFor(() => { expect(createNewWindow).toHaveBeenCalledTimes(1) })
  })

  it("reports a failed new-window request instead of swallowing the rejection", async () => {
    const harness = createAppHarness(editor)
    harness.services.createNewWindow = vi.fn(async () => {
      throw new Error("window creation failed")
    })

    harness.renderApp()
    fireEvent.keyDown(window, { key: "N", ctrlKey: true, shiftKey: true })

    await waitFor(() => {
      expect(harness.services.reportError).toHaveBeenCalledWith(
        expect.stringContaining("window creation failed"),
      )
    })
  })
})
