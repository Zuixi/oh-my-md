// @vitest-environment happy-dom
import { describe, expect, it } from "vitest"
import { EditorState } from "@codemirror/state"
import { EditorView } from "@codemirror/view"
import { editorExtensions } from "../src/index"
import {
  clearMermaidSvgCacheForTest,
  extractMermaidErrorLocation,
  MermaidWidget,
} from "../src/decorations/widgets/mermaid"
import { drainPendingLiveBuild } from "../src/decorations/build"

describe("MermaidWidget real-library invalid syntax fallback", () => {
  it("extracts line and optional column locations safely", () => {
    expect(extractMermaidErrorLocation("Parse error on line 4:\n...")).toEqual({ line: 4 })
    expect(extractMermaidErrorLocation("Lexical error on line 2, column 9")).toEqual({ line: 2, column: 9 })
    expect(extractMermaidErrorLocation("Syntax error in text")).toBeNull()
    expect(extractMermaidErrorLocation("line 0 invalid")).toBeNull()
  })

  it("renders a localized error card with preserved source when real mermaid rejects invalid syntax", async () => {
    clearMermaidSvgCacheForTest()
    const parent = document.createElement("div")
    document.body.appendChild(parent)
    const doc = [
      "Intro paragraph.",
      "",
      "```mermaid",
      "flowchart LR",
      "  A -->",
      "  ??? invalid ???",
      "```",
      "",
      "Tail paragraph.",
    ].join("\n")

    const view = new EditorView({
      parent,
      state: EditorState.create({
        doc,
        selection: { anchor: doc.length },
        extensions: editorExtensions({
          mermaidLabels: {
            errorTitle: "Custom syntax error",
            errorDetails: "Raw details",
            editSource: "Fix diagram",
          },
        }),
      }),
    })
    try {
      drainPendingLiveBuild(view)
      // Wait for real Mermaid dynamic import + debounce + parse rejection.
      const deadline = Date.now() + 8000
      let body: HTMLElement | null = null
      while (Date.now() < deadline) {
        body = parent.querySelector<HTMLElement>(".omd-mermaid .omd-block-body")
        if (body?.dataset.omdRender === "error") break
        await new Promise(resolve => setTimeout(resolve, 40))
      }

      expect(body?.dataset.omdRender).toBe("error")
      expect(body?.dataset.omdErrorKind).toBe("syntax")
      expect(body?.querySelector(".omd-mermaid-error-title")?.textContent).toBe("Custom syntax error")
      expect(body?.querySelector(".omd-mermaid-error-details summary")?.textContent).toBe("Raw details")
      expect(body?.querySelector(".omd-mermaid-error-source")?.textContent).toContain("??? invalid ???")
      expect(body?.textContent).not.toContain("[object Object]")
      // Source document is strictly preserved.
      expect(view.state.doc.toString()).toBe(doc)

      // Clicking the keyboard-reachable edit action unfolds the block into editable source.
      const editBtn = body?.querySelector<HTMLButtonElement>(".omd-mermaid-state-action")
      expect(editBtn?.textContent).toBe("Fix diagram")
      editBtn?.click()
      expect(parent.querySelector(".omd-mermaid")).toBeNull()
      expect(view.state.doc.toString()).toBe(doc)
    } finally {
      view.destroy()
      parent.remove()
    }
  }, 10000)

  it("ignores pointer and keyboard events inside details/summary and edit action so CM6 never intercepts them", () => {
    const widget = new MermaidWidget("bad", 0)
    const details = document.createElement("details")
    const summary = document.createElement("summary")
    const action = document.createElement("button")
    action.className = "omd-mermaid-state-action"
    const plain = document.createElement("div")
    details.appendChild(summary)

    const mousedown = new MouseEvent("mousedown", { bubbles: true, button: 0 })
    Object.defineProperty(mousedown, "target", { value: summary })
    expect((widget as unknown as { nativePointerInteraction(e: MouseEvent): boolean }).nativePointerInteraction(mousedown))
      .toBe(true)

    const summaryEnter = new KeyboardEvent("keydown", { key: "Enter", bubbles: true })
    Object.defineProperty(summaryEnter, "target", { value: summary })
    expect(widget.ignoreEvent(summaryEnter)).toBe(true)

    const actionEnter = new KeyboardEvent("keydown", { key: "Enter", bubbles: true })
    Object.defineProperty(actionEnter, "target", { value: action })
    expect(widget.ignoreEvent(actionEnter)).toBe(true)

    const plainEnter = new KeyboardEvent("keydown", { key: "Enter", bubbles: true })
    Object.defineProperty(plainEnter, "target", { value: plain })
    expect(widget.ignoreEvent(plainEnter)).toBe(false)
  })
})
