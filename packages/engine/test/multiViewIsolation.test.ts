import { EditorState } from "@codemirror/state"
import { EditorView } from "@codemirror/view"
import { forceParsing } from "@codemirror/language"
import { describe, expect, it, vi } from "vitest"
import { editorExtensions } from "../src"
import {
  mountedBlockWidgets,
  registerBlockWidget,
  unregisterBlockWidget,
} from "../src/decorations/blockSelectionOverlay"
import { BlockWidget } from "../src/decorations/blockWidget"
import { setTableSelectionDragActive } from "../src/decorations/widgets/tableCellEdit"
import { CodeWidget } from "../src/decorations/widgets/code"
import { TableWidget } from "../src/decorations/widgets/table"
import { drainPendingLiveBuild } from "../src/decorations/build"
import { getTableEditSession } from "../src/tables/directEdit"
import { tableAt } from "../src/tables/navigate"
import { makeState } from "./helpers"

const SHARED_DOC = [
  "Intro paragraph.",
  "",
  "```js",
  "const x = 1",
  "```",
  "",
  "| A | B |",
  "| --- | --- |",
  "| 1 | 2 |",
  "",
  "Tail paragraph.",
].join("\n")

async function mountLiveView(doc: string): Promise<{ view: EditorView; parent: HTMLElement }> {
  const parent = document.createElement("div")
  document.body.appendChild(parent)
  const state = makeState(
    doc,
    [editorExtensions({ experimentalTableDirectEdit: true })],
    { anchor: doc.length },
  )
  const view = new EditorView({ state, parent })
  drainPendingLiveBuild(view)
  await Promise.resolve()
  await Promise.resolve()
  return { view, parent }
}

class StubBlockWidget extends BlockWidget {
  protected get cssClass() { return "omd-stub" }
  protected renderInto(el: HTMLElement) {
    el.textContent = this.src
  }
}

describe("multi-view isolation", () => {
  it("isolates covered overlays and mountedBlockWidgets across side-by-side views with identical Markdown", async () => {
    const a = await mountLiveView(SHARED_DOC)
    const b = await mountLiveView(SHARED_DOC)
    try {
      const mountedA = mountedBlockWidgets(a.view)
      const mountedB = mountedBlockWidgets(b.view)
      expect(mountedA.length).toBeGreaterThanOrEqual(2)
      expect(mountedB.length).toBeGreaterThanOrEqual(2)
      expect(mountedA.every(entry => a.view.dom.contains(entry.dom))).toBe(true)
      expect(mountedB.every(entry => b.view.dom.contains(entry.dom))).toBe(true)
      for (const entryA of mountedA) {
        expect(mountedB.some(entryB => entryB.dom === entryA.dom)).toBe(false)
      }

      // Select all in view A: only view A's widgets become `.omd-block-covered`.
      a.view.dispatch({ selection: { anchor: 0, head: SHARED_DOC.length } })
      expect(a.view.dom.querySelectorAll(".omd-block.omd-block-covered").length).toBeGreaterThanOrEqual(2)
      expect(b.view.dom.querySelectorAll(".omd-block.omd-block-covered")).toHaveLength(0)

      // Trigger a decoration rebuild covering View B's blocks (CM pass-0 reuses View B's
      // existing DOM because `eq()` is true, so `liveWraps.get(newWidget)` misses and
      // falls through to `eq()` matching): View B must cover its OWN widgets, never View A's!
      a.view.dispatch({ selection: { anchor: SHARED_DOC.length } })
      b.view.dispatch({
        changes: { from: SHARED_DOC.indexOf("```js"), insert: "\n" },
      })
      forceParsing(b.view, b.view.state.doc.length, 5000)
      drainPendingLiveBuild(b.view)
      b.view.dispatch({
        selection: { anchor: 0, head: b.view.state.doc.length },
      })
      expect(a.view.dom.querySelectorAll(".omd-block.omd-block-covered")).toHaveLength(0)
      expect(b.view.dom.querySelectorAll(".omd-block.omd-block-covered").length).toBeGreaterThanOrEqual(2)
      const mountedBAfterEdit = mountedBlockWidgets(b.view)
      expect(mountedBAfterEdit.length).toBeGreaterThanOrEqual(2)
      expect(mountedBAfterEdit.every(entry => b.view.dom.contains(entry.dom))).toBe(true)
    } finally {
      a.view.destroy()
      b.view.destroy()
      a.parent.remove()
      b.parent.remove()
    }
  })

  it("scopes tableSelectionDragActive per EditorView so dragging in view A does not block view B", async () => {
    const rafQueue: FrameRequestCallback[] = []
    const rafSpy = vi.spyOn(globalThis, "requestAnimationFrame").mockImplementation(cb => {
      rafQueue.push(cb)
      return rafQueue.length
    })
    const cancelSpy = vi.spyOn(globalThis, "cancelAnimationFrame").mockImplementation(() => {})

    const a = await mountLiveView(SHARED_DOC)
    const b = await mountLiveView(SHARED_DOC)
    try {
      const tableCellOffset = SHARED_DOC.indexOf("| 1 |") + 2
      setTableSelectionDragActive(a.view, true)

      // Moving collapsed caret into view A's table while view A is dragging must NOT open a cell session.
      a.view.dispatch({ selection: { anchor: tableCellOffset } })
      // Moving collapsed caret into view B's table MUST still schedule and open a cell session.
      b.view.dispatch({ selection: { anchor: tableCellOffset } })

      while (rafQueue.length > 0) rafQueue.shift()!(0)

      expect(getTableEditSession(a.view.state)).toBeNull()
      expect(getTableEditSession(b.view.state)).not.toBeNull()
    } finally {
      setTableSelectionDragActive(a.view, false)
      a.view.destroy()
      b.view.destroy()
      a.parent.remove()
      b.parent.remove()
      rafSpy.mockRestore()
      cancelSpy.mockRestore()
    }
  })

  it("keeps stub-view widget toDOM/destroy working without view.dom", () => {
    const stubView = {} as EditorView
    const stubWidget = new StubBlockWidget("hello", 0)
    const dom = stubWidget.toDOM(stubView)
    expect(dom.classList.contains("omd-stub")).toBe(true)
    expect(() => stubWidget.destroy(dom)).not.toThrow()

    const code = new CodeWidget({ src: "const a = 1", pos: 0, lang: "js", title: "" })
    const codeDom = code.toDOM({ state: EditorState.create({ doc: "" }) } as unknown as EditorView)
    expect(codeDom.classList.contains("omd-code")).toBe(true)
    expect(() => code.destroy(codeDom)).not.toThrow()

    const tableDoc = "| A |\n| --- |\n| 1 |"
    const tableData = tableAt(makeState(tableDoc), 0)!.data
    const table = new TableWidget(tableDoc, 0, tableData)
    const tableDom = table.toDOM(stubView)
    expect(tableDom.classList.contains("omd-table")).toBe(true)
    expect(() => table.destroy(tableDom)).not.toThrow()

    // Direct 2-arg register/unregister continues to work cleanly.
    const orphan = document.createElement("div")
    registerBlockWidget(stubWidget, orphan)
    expect(() => unregisterBlockWidget(stubWidget)).not.toThrow()
  })
})
