import { forceParsing, syntaxTree } from "@codemirror/language"
import { EditorState } from "@codemirror/state"
import { EditorView } from "@codemirror/view"
import { history } from "@codemirror/commands"
import type { SyntaxNode } from "@lezer/common"
import { describe, expect, it, vi } from "vitest"
import { makeState } from "./helpers"
import { drainPendingLiveBuild } from "../src/decorations/build"
import { TableWidget, activeTableInputControllerCountForTest } from "../src/decorations/widgets/table"
import * as overlay from "../src/decorations/blockSelectionOverlay"
import { applyBlockEmbed } from "../src/decorations/blockWidget"
import { editorExtensions } from "../src/index"
import { tableCellInputSpec } from "../src/tables/directEdit"
import { tableDataFromNode, type TableData } from "../src/tables/model"

function tableData(source: string): TableData {
  const state = makeState(source)
  let table: SyntaxNode | null = null
  const cursor = syntaxTree(state).cursor()
  do {
    if (cursor.name === "Table") {
      table = cursor.node
      break
    }
  } while (cursor.next())
  if (!table) throw new Error("expected a Table node")
  const data = tableDataFromNode(table, state)
  if (!data) throw new Error("expected table data")
  return data
}

type Change = { from: number; to: number; insert: string }

function fakeView(initial: string) {
  let doc = initial
  const dispatches: unknown[] = []
  const view = {
    state: { readOnly: false, sliceDoc: (from: number, to: number) => doc.slice(from, to) },
    requestMeasure: () => {},
    focus: () => {},
    posAtCoords: () => 0,
    posAtDOM: () => 0,
    dispatch: (spec: { changes?: Change | Change[]; selection?: unknown; effects?: unknown }) => {
      dispatches.push(spec)
      const list = Array.isArray(spec.changes) ? spec.changes : spec.changes ? [spec.changes] : []
      for (const change of [...list].sort((a, b) => b.from - a.from)) {
        doc = doc.slice(0, change.from) + change.insert + doc.slice(change.to)
      }
    },
  }
  return { view, dispatches, doc: () => doc }
}

async function mount(widget: TableWidget, view: unknown): Promise<HTMLElement> {
  const dom = widget.toDOM(view as never)
  await Promise.resolve()
  return dom
}

function cellOf(dom: HTMLElement, row: number, col: number): HTMLElement {
  if (row === 0) return dom.querySelectorAll("thead th")[col] as HTMLElement
  return dom.querySelectorAll("tbody tr")[row - 1].children[col] as HTMLElement
}

describe("table widget in-place updateDOM", () => {
  it("patches only the changed cell and keeps the table DOM alive", async () => {
    const src = "| a | b |\n|---|---|\n| 1 | 2 |\n| 3 | 4 |"
    const { view } = fakeView(src)
    const before = new TableWidget(src, 0, tableData(src))
    const dom = await mount(before, view)
    const tableEl = dom.querySelector("table")
    const untouched = cellOf(dom, 2, 1)

    const nextSrc = "| a | b |\n|---|---|\n| x | 2 |\n| 3 | 4 |"
    const after = new TableWidget(nextSrc, 0, tableData(nextSrc))
    expect(after.updateDOM(dom, view as never, before)).toBe(true)

    expect(dom.querySelector("table")).toBe(tableEl)
    expect(cellOf(dom, 1, 0).textContent).toBe("x")
    expect(cellOf(dom, 1, 0)).not.toBe(untouched)
    expect(cellOf(dom, 2, 1)).toBe(untouched)
  })

  it("returns false for structural changes so CodeMirror rebuilds via toDOM", async () => {    const one = "| a |\n|---|\n| 1 |"
    const two = "| a |\n|---|\n| 1 |\n| 2 |"
    const { view } = fakeView(one)
    const before = new TableWidget(one, 0, tableData(one))
    const dom = await mount(before, view)
    const after = new TableWidget(two, 0, tableData(two))
    expect(after.updateDOM(dom, view as never, before)).toBe(false)
  })

  it("updates domOwner across repeated pass-1 reuse so context menu edits use the latest source", async () => {
    const parent = document.createElement("div")
    document.body.appendChild(parent)
    const doc = "| a | b |\n|---|---|\n| 1 | 2 |\n\ntail"
    const view = new EditorView({
      state: EditorState.create({
        doc,
        selection: { anchor: doc.length },
        extensions: [editorExtensions()],
      }),
      parent,
    })
    try {
      forceParsing(view, view.state.doc.length, 10_000)
      drainPendingLiveBuild(view)
      const dom = view.dom.querySelector<HTMLElement>(".omd-table")!
      expect(dom).toBeTruthy()

      const pos2 = view.state.doc.toString().indexOf("| 1 | 2 |") + 6
      view.dispatch({ changes: { from: pos2, to: pos2 + 1, insert: "9" } })
      const pos1 = view.state.doc.toString().indexOf("| 1 | 9 |") + 2
      view.dispatch({ changes: { from: pos1, to: pos1 + 1, insert: "8" } })
      expect(view.dom.querySelector(".omd-table")).toBe(dom)

      cellOf(dom, 1, 1).dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }))
      const btn = view.dom.querySelector<HTMLButtonElement>(".omd-table-menu [data-act='delete-col']")!
      expect(btn).toBeTruthy()
      expect(btn.disabled).toBe(false)
      btn.click()
      expect(view.state.doc.toString()).toBe("| a |\n|---|\n| 8 |\n\ntail")
    } finally {
      view.destroy()
      parent.remove()
    }
  })

  it("refreshes alignment styling in place", async () => {
    const src = "| a |\n|---|\n| 1 |"
    const { view } = fakeView(src)
    const before = new TableWidget(src, 0, tableData(src))
    const dom = await mount(before, view)
    expect(cellOf(dom, 0, 0).style.textAlign).toBe("")

    const nextSrc = "| a |\n|:--|\n| 1 |"
    const next = tableData(nextSrc)
    expect(next.aligns[0]).toBe("left")
    const after = new TableWidget(nextSrc, 0, next)
    expect(after.updateDOM(dom, view as never, before)).toBe(true)

    expect(cellOf(dom, 0, 0).style.textAlign).toBe("left")
    expect(cellOf(dom, 1, 0).style.textAlign).toBe("left")
  })

  it("re-synchronizes embed classes and depth on a reused DOM", async () => {
    const src = "| a |\n|---|\n| 1 |"
    const { view } = fakeView(src)
    const table = tableData(src)
    const before = new TableWidget(src, 0, table, { quoteDepth: 0, listDepth: 1, quoteInList: false })
    const dom = await mount(before, view)
    const tableEl = dom.querySelector("table")
    const body = dom.querySelector(".omd-block-body")
    expect(dom.style.getPropertyValue("--omd-list-depth")).toBe("1")

    const deeper = new TableWidget(src, 0, table, { quoteDepth: 0, listDepth: 5, quoteInList: false })
    expect(deeper.updateDOM(dom, view as never, before)).toBe(true)
    expect(dom.querySelector("table")).toBe(tableEl)
    expect(dom.querySelector(".omd-block-body")).toBe(body)
    expect(dom.classList.contains("omd-li")).toBe(true)
    expect(dom.style.getPropertyValue("--omd-list-depth")).toBe("5")

    const quoteInList = new TableWidget(src, 0, table, { quoteDepth: 1, listDepth: 2, quoteInList: true })
    expect(quoteInList.updateDOM(dom, view as never, deeper)).toBe(true)
    expect(dom.classList.contains("omd-li")).toBe(false)
    expect(dom.classList.contains("omd-quote-in-li")).toBe(true)
    expect(dom.classList.contains("omd-blockquote-1")).toBe(true)
    expect(dom.style.getPropertyValue("--omd-list-depth")).toBe("2")

    const plain = new TableWidget(src, 0, table, { quoteDepth: 0, listDepth: 0, quoteInList: false })
    expect(plain.updateDOM(dom, view as never, quoteInList)).toBe(true)
    expect(dom.className).toBe("omd-block omd-table")
    expect(dom.style.getPropertyValue("--omd-list-depth")).toBe("")
  })

  it("skips unchanged style.textAlign writes and querySelectorAll cell scans during updateDOM", async () => {
    const src = "| a | b |\n| :--- | ---: |\n| 1 | 2 |"
    const { view } = fakeView(src)
    const before = new TableWidget(src, 0, tableData(src))
    const dom = await mount(before, view)
    const header0 = cellOf(dom, 0, 0)
    const body1 = cellOf(dom, 1, 1)
    const removeSpy = vi.spyOn(header0.style, "removeProperty")
    const alignSpy = vi.spyOn(body1.style, "textAlign", "set")
    const qsaSpy = vi.spyOn(dom.querySelector(".omd-block-body")!, "querySelectorAll")

    try {
      const nextSrc = "| a | b |\n| :--- | ---: |\n| 1x | 2 |"
      const after = new TableWidget(nextSrc, 0, tableData(nextSrc))
      expect(after.updateDOM(dom, view as never, before)).toBe(true)

      expect(removeSpy).not.toHaveBeenCalled()
      expect(alignSpy).not.toHaveBeenCalled()
      expect(qsaSpy).not.toHaveBeenCalled()
    } finally {
      removeSpy.mockRestore()
      alignSpy.mockRestore()
      qsaSpy.mockRestore()
    }
  })

  it("unregisters prev before registering this on updateDOM and keeps mounted registration intact", async () => {
    const parent = document.createElement("div")
    document.body.appendChild(parent)
    const doc = "intro\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n\ntail"
    const view = new EditorView({
      state: EditorState.create({
        doc,
        selection: { anchor: 0 },
        extensions: [editorExtensions()],
      }),
      parent,
    })
    const order: string[] = []
    try {
      forceParsing(view, doc.length, 10_000)
      drainPendingLiveBuild(view)
      const dom = view.dom.querySelector<HTMLElement>(".omd-table")!
      expect(dom).toBeTruthy()
      const initialMounted = overlay.mountedBlockWidgets(view)
      expect(initialMounted).toHaveLength(1)
      const firstWidget = initialMounted[0].widget

      const origUnreg = overlay.unregisterBlockWidget
      const origReg = overlay.registerBlockWidget
      const s1 = vi.spyOn(overlay, "unregisterBlockWidget").mockImplementation(w => {
        order.push("unregister")
        return origUnreg(w)
      })
      const s2 = vi.spyOn(overlay, "registerBlockWidget").mockImplementation((w, d, v) => {
        order.push("register")
        return origReg(w, d, v)
      })
      try {
        const posOfOne = view.state.doc.toString().indexOf("| 1 |") + 2
        view.dispatch({ changes: { from: posOfOne, to: posOfOne + 1, insert: "9" } })
        expect(view.dom.querySelector(".omd-table")).toBe(dom)
        expect(order).toEqual(["unregister", "register"])
      } finally {
        s1.mockRestore()
        s2.mockRestore()
      }

      const afterMounted = overlay.mountedBlockWidgets(view)
      expect(afterMounted).toHaveLength(1)
      expect(afterMounted[0].dom).toBe(dom)
      expect(afterMounted[0].widget).not.toBe(firstWidget)
      expect(overlay.blockWidgetRange(afterMounted[0].widget, view, dom)).toEqual({
        from: 7,
        to: 7 + "| A | B |\n| --- | --- |\n| 9 | 2 |".length,
      })
    } finally {
      view.destroy()
      parent.remove()
    }
  })

  it("catches a throwing resolveSrc in synchronous renderPlaceholder and degrades to .omd-block-error", () => {
    const src = "| Img |\n| --- |\n| ![pic](./a.png) |"
    const { view } = fakeView(src)
    const widget = new TableWidget(src, 0, tableData(src), undefined, () => {
      throw new Error("resolver exploded")
    })
    const dom = widget.toDOM(view as never)
    const body = dom.querySelector<HTMLElement>(".omd-block-body")!
    expect(body.classList.contains("omd-block-error")).toBe(true)
    expect(body.textContent).toContain("resolver exploded")
    expect(body.textContent).toContain(src)
    widget.destroy(dom)
  })

})

const LIVE_DOC = "intro\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n\ntail"

async function renderedCell(view: EditorView, selector: string): Promise<HTMLElement> {
  for (let attempt = 0; attempt < 100; attempt++) {
    const el = view.dom.querySelector<HTMLElement>(selector)
    if (el) return el
    await new Promise(resolve => setTimeout(resolve, 5))
  }
  throw new Error(`expected a rendered cell for ${selector}`)
}

async function renderedInput(view: EditorView): Promise<HTMLInputElement> {
  const input = await renderedCell(view, ".omd-table-cell-input")
  return input as HTMLInputElement
}

function mountLive() {
  const parent = document.createElement("div")
  document.body.appendChild(parent)
  const view = new EditorView({
    state: EditorState.create({
      doc: LIVE_DOC,
      selection: { anchor: 0 },
      extensions: [history(), editorExtensions()],
    }),
    parent,
  })
  forceParsing(view, view.state.doc.length, 10_000)
  drainPendingLiveBuild(view)
  return { view, cleanup: () => { view.destroy(); parent.remove() } }
}

describe("table widget pass-1 reuse with an active cell input", () => {
  it("patches the table in place without touching the input node, value, or selection", async () => {
    const { view, cleanup } = mountLive()
    const cell = await renderedCell(view, ".omd-table tbody td")
    cell.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 }))
    const input = await renderedInput(view)
    const tableEl = view.dom.querySelector(".omd-table table")
    input.value = "9x"
    input.setSelectionRange(1, 1)

    const spec = tableCellInputSpec(view.state, "9x", "typing")
    if (!spec) throw new Error("expected a table edit spec")
    view.dispatch(spec)

    expect(view.state.doc.toString()).toBe("intro\n\n| A | B |\n| --- | --- |\n| 9x | 2 |\n\ntail")
    expect(view.dom.querySelector(".omd-table table")).toBe(tableEl)
    expect(view.dom.querySelector(".omd-table-cell-input")).toBe(input)
    expect(input.value).toBe("9x")
    expect(input.selectionStart).toBe(1)
    expect(input.selectionEnd).toBe(1)
    expect(activeTableInputControllerCountForTest()).toBe(1)

    cleanup()
    expect(activeTableInputControllerCountForTest()).toBe(0)
  })
})
