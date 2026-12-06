import { EditorState } from "@codemirror/state"
import { EditorView } from "@codemirror/view"
import { describe, expect, it, vi } from "vitest"
import { editorExtensions, SAFE_PERFORMANCE_POLICY, setEditorPerformancePolicy } from "../src/index"
import { BlockWidget } from "../src/decorations/blockWidget"
import { livePreviewField } from "../src/decorations/build"
import { mountedBlockWidgets } from "../src/decorations/blockSelectionOverlay"
import { CodeChromeWidget, CodeWidget } from "../src/decorations/widgets/code"
import { MathBlockWidget } from "../src/decorations/widgets/math"
import { TableWidget } from "../src/decorations/widgets/table"
import { tableAt } from "../src/tables/navigate"

class TestAsyncBlockWidget extends BlockWidget {
  renders = 0
  protected get cssClass() { return "omd-test-block" }
  protected renderPlaceholder(el: HTMLElement) { el.textContent = "placeholder" }
  protected async renderInto(el: HTMLElement) {
    this.renders++
    el.textContent = "rendered"
  }
}

describe("BlockWidget and CodeChromeWidget tile lifecycle", () => {
  it("preserves tile #2 registration and deferred render on out-of-order destroy(#1)", async () => {
    const doc = `${"line\n".repeat(400)}---\n\ntail`
    const parent = document.createElement("div")
    document.body.appendChild(parent)
    const view = new EditorView({
      state: EditorState.create({
        doc,
        selection: { anchor: 0 },
        extensions: [editorExtensions()],
      }),
      parent,
    })
    setEditorPerformancePolicy(view, {
      ...SAFE_PERFORMANCE_POLICY,
      blockRenderBudgetLines: 5,
    })
    try {
      const hrPos = doc.indexOf("---")
      const widget = new TestAsyncBlockWidget("---", hrPos)
      const dom1 = widget.toDOM(view)
      const dom2 = widget.toDOM(view)
      parent.appendChild(dom2)

      // Out-of-order destroy of retired tile #1 must not drop tile #2's pending render or registration.
      widget.destroy(dom1)
      expect(widget.isActive(dom2)).toBe(true)
      await Promise.resolve()
      expect(widget.renders).toBe(0)

      // Move caret next to hrPos so renderBudgetFlush triggers tile #2's deferred render.
      view.dispatch({ selection: { anchor: hrPos } })
      await Promise.resolve()
      await Promise.resolve()
      expect(widget.renders).toBe(1)

      // Also verify tile #2 remained registered in liveWraps via a matching mounted spec.
      const hrSpec = view.state.field(livePreviewField).specs.find(s => s.tag === "widget:block:hr")
      if (hrSpec) {
        const hrWidget = (hrSpec.deco.spec as { widget?: BlockWidget }).widget!
        const wDom1 = hrWidget.toDOM(view)
        const wDom2 = hrWidget.toDOM(view)
        parent.appendChild(wDom2)
        hrWidget.destroy(wDom1)
        const mounted = mountedBlockWidgets(view)
        expect(mounted.some(m => m.widget === hrWidget && m.dom === wDom2)).toBe(true)
        hrWidget.destroy(wDom2)
        wDom2.remove()
      }
      widget.destroy(dom2)
      dom2.remove()
    } finally {
      view.destroy()
      parent.remove()
    }
  })

  it("cleans up CodeChromeWidget language picker document listeners on destroy", () => {
    const addSpy = vi.spyOn(document, "addEventListener")
    const removeSpy = vi.spyOn(document, "removeEventListener")
    const parent = document.createElement("div")
    document.body.appendChild(parent)
    const view = new EditorView({
      state: EditorState.create({ doc: "```js\nx\n```" }),
      parent,
    })
    try {
      const widget = new CodeChromeWidget("js", "")
      const dom = widget.toDOM(view)
      parent.appendChild(dom)
      const trigger = dom.querySelector(".omd-code-lang-trigger") as HTMLElement
      expect(trigger).toBeTruthy()
      trigger.dispatchEvent(new MouseEvent("click", { bubbles: true }))

      const mousedownAdds = addSpy.mock.calls.filter(call => call[0] === "mousedown")
      expect(mousedownAdds.length).toBeGreaterThan(0)

      widget.destroy(dom)
      const mousedownRemoves = removeSpy.mock.calls.filter(call => call[0] === "mousedown")
      expect(mousedownRemoves.length).toBeGreaterThanOrEqual(mousedownAdds.length)
      dom.remove()
    } finally {
      view.destroy()
      parent.remove()
      addSpy.mockRestore()
      removeSpy.mockRestore()
    }
  })

  it("skips renderInto when a tile is destroyed or superseded before its microtask runs", async () => {
    const parent = document.createElement("div")
    document.body.appendChild(parent)
    const view = new EditorView({
      state: EditorState.create({ doc: "---\n\ntail", extensions: [editorExtensions()] }),
      parent,
    })
    try {
      const widget = new TestAsyncBlockWidget("---", 0)
      const dom1 = widget.toDOM(view)
      widget.destroy(dom1)
      await Promise.resolve()
      await Promise.resolve()
      expect(widget.renders).toBe(0)

      // Superseded tile #1 must not invoke renderInto once tile #2 is active.
      const widget2 = new TestAsyncBlockWidget("---", 0)
      const firstDom = widget2.toDOM(view)
      const secondDom = widget2.toDOM(view)
      expect(widget2.isActive(firstDom)).toBe(false)
      expect(widget2.isActive(secondDom)).toBe(true)
      await Promise.resolve()
      await Promise.resolve()
      expect(widget2.renders).toBe(1)
      widget2.destroy(secondDom)
    } finally {
      view.destroy()
      parent.remove()
    }
  })

  it("activates rotated DOM in TableWidget.updateDOM so destroy(dom) unregisters the new instance", async () => {
    const doc1 = "| A | B |\n| --- | --- |\n| 1 | 2 |\n\ntail"
    const doc2 = "| A | B |\n| --- | --- |\n| 1 | 9 |\n\ntail"
    const parent = document.createElement("div")
    document.body.appendChild(parent)
    const view = new EditorView({
      state: EditorState.create({
        doc: doc1,
        selection: { anchor: doc1.length },
        extensions: [editorExtensions()],
      }),
      parent,
    })
    try {
      const table1 = tableAt(view.state, 0)!
      const state2 = EditorState.create({ doc: doc2, extensions: [editorExtensions()] })
      const table2 = tableAt(state2, 0)!
      const w1 = new TableWidget(table1.source, 0, table1.data)
      const dom = w1.toDOM(view)
      parent.appendChild(dom)
      await Promise.resolve()
      await Promise.resolve()

      const w2 = new TableWidget(table2.source, 0, table2.data)
      expect(w2.updateDOM(dom, view, w1)).toBe(true)
      expect(w2.isActive(dom)).toBe(true)

      w2.destroy(dom)
      expect(w2.isActive(dom)).toBe(false)
      dom.remove()
    } finally {
      view.destroy()
      parent.remove()
    }
  })

  it("closes MathBlockWidget popup and inner editor when destroy() is called with no dom argument", () => {
    const doc = "$$\nx+y\n$$\n\ntail"
    const parent = document.createElement("div")
    document.body.appendChild(parent)
    const view = new EditorView({
      state: EditorState.create({
        doc,
        selection: { anchor: doc.length },
        extensions: [editorExtensions()],
      }),
      parent,
    })
    try {
      const widget = new MathBlockWidget("$$\nx+y\n$$", 0)
      const dom = widget.toDOM(view)
      parent.appendChild(dom)
      dom.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 }))
      const popup = dom.querySelector(".omd-math-popup") as HTMLElement | null
      expect(popup).toBeTruthy()
      const innerContent = popup!.querySelector(".cm-content") as HTMLElement | null
      expect(innerContent).toBeTruthy()
      const inner = EditorView.findFromDOM(innerContent!)
      expect(inner).toBeTruthy()
      const destroySpy = vi.spyOn(inner!, "destroy")

      // Calling destroy() without a dom argument must still close the popup session.
      widget.destroy()
      expect(destroySpy).toHaveBeenCalledTimes(1)
      expect(dom.querySelector(".omd-math-popup")).toBeNull()
      dom.remove()
    } finally {
      view.destroy()
      parent.remove()
    }
  })

  it("drops a superseded deferred render when CodeWidget.toDOM runs a second time", async () => {
    const doc = `${"line\n".repeat(400)}\`\`\`unknownlang\nconst x = 1\n\`\`\`\n\ntail`
    const parent = document.createElement("div")
    document.body.appendChild(parent)
    const view = new EditorView({
      state: EditorState.create({
        doc,
        selection: { anchor: 0 },
        extensions: [editorExtensions()],
      }),
      parent,
    })
    setEditorPerformancePolicy(view, {
      ...SAFE_PERFORMANCE_POLICY,
      blockRenderBudgetLines: 5,
    })
    try {
      const codePos = doc.indexOf("```unknownlang")
      const widget = new CodeWidget({ lang: "unknownlang", title: "", src: "const x = 1", pos: codePos })
      const renderSpy = vi.spyOn(
        widget as unknown as { renderInto: (el: HTMLElement) => Promise<void> },
        "renderInto",
      )
      const dom1 = widget.toDOM(view)
      const dom2 = widget.toDOM(view)
      parent.appendChild(dom2)

      // Move caret into range to flush deferred renders: only tile #2 should run renderInto.
      view.dispatch({ selection: { anchor: codePos } })
      await Promise.resolve()
      await Promise.resolve()
      expect(renderSpy).toHaveBeenCalledTimes(1)
      expect(renderSpy.mock.calls[0]?.[0]).toBe(dom2.querySelector(".omd-block-body"))

      widget.destroy(dom1)
      widget.destroy(dom2)
      dom2.remove()
    } finally {
      view.destroy()
      parent.remove()
    }
  })
})
