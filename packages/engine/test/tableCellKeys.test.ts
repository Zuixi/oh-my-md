import { describe, expect, it } from "vitest"
import { history } from "@codemirror/commands"
import { forceParsing } from "@codemirror/language"
import { EditorState } from "@codemirror/state"
import { EditorView } from "@codemirror/view"
import { cellKeyIntent, type CellKeyContext, type CellKeyEvent } from "../src/decorations/widgets/tableCellKeys"
import { editorExtensions } from "../src/index"
import { getTableEditSession } from "../src/tables/directEdit"

const CELLS = [
  ["Name", "Value"],
  ["input", "bold"],
  ["alpha", null],
]

function ctx(over: Partial<CellKeyContext> & Pick<CellKeyContext, "row" | "column">): CellKeyContext {
  const value = CELLS[over.row][over.column] ?? ""
  return {
    rows: CELLS.length,
    columns: 2,
    cell: (row, column) => CELLS[row]?.[column] ?? null,
    value,
    start: 0,
    end: 0,
    ...over,
  }
}

const key = (name: string, over: Partial<CellKeyEvent> = {}): CellKeyEvent =>
  ({ key: name, shiftKey: false, ctrlKey: false, metaKey: false, altKey: false, ...over })

describe("cellKeyIntent", () => {
  it("moves Enter to the cell below, keeping the caret column", () => {
    expect(cellKeyIntent(key("Enter"), ctx({ row: 1, column: 0, start: 2, end: 2 })))
      .toEqual({ kind: "move", row: 2, column: 0, caret: 2 })
  })

  it("exits below on Enter in the last row and on Ctrl+Enter anywhere", () => {
    expect(cellKeyIntent(key("Enter"), ctx({ row: 2, column: 0 }))).toEqual({ kind: "exit-below" })
    expect(cellKeyIntent(key("Enter", { ctrlKey: true }), ctx({ row: 0, column: 0 }))).toEqual({ kind: "exit-below" })
  })

  it("inserts an in-cell line break on Shift+Enter in any row", () => {
    expect(cellKeyIntent(key("Enter", { shiftKey: true }), ctx({ row: 2, column: 0 })))
      .toEqual({ kind: "insert-break" })
    expect(cellKeyIntent(key("Enter", { shiftKey: true }), ctx({ row: 0, column: 0 })))
      .toEqual({ kind: "insert-break" })
  })

  it("moves ArrowDown/ArrowUp row-wise and clamps the caret to the target cell", () => {
    expect(cellKeyIntent(key("ArrowUp"), ctx({ row: 1, column: 0, start: 5, end: 5 })))
      .toEqual({ kind: "move", row: 0, column: 0, caret: 4 })
    expect(cellKeyIntent(key("ArrowDown"), ctx({ row: 0, column: 0, start: 1, end: 1 })))
      .toEqual({ kind: "move", row: 1, column: 0, caret: 1 })
  })

  it("leaves the table with ArrowUp on the header and ArrowDown on the last row", () => {
    expect(cellKeyIntent(key("ArrowUp"), ctx({ row: 0, column: 0 }))).toEqual({ kind: "exit-above" })
    expect(cellKeyIntent(key("ArrowDown"), ctx({ row: 2, column: 0 }))).toEqual({ kind: "exit-below" })
  })

  it("skips a missing ragged cell instead of moving into it", () => {
    expect(cellKeyIntent(key("ArrowDown"), ctx({ row: 1, column: 1 }))).toBeNull()
  })

  it("crosses cells with ArrowRight at the end and ArrowLeft at the start", () => {
    expect(cellKeyIntent(key("ArrowRight"), ctx({ row: 1, column: 0, start: 5, end: 5 })))
      .toEqual({ kind: "move", row: 1, column: 1 })
    expect(cellKeyIntent(key("ArrowLeft"), ctx({ row: 1, column: 1 })))
      .toEqual({ kind: "move", row: 1, column: 0, caret: 5 })
  })

  it("lets the native input move inside a cell and with a selection", () => {
    expect(cellKeyIntent(key("ArrowRight"), ctx({ row: 1, column: 0, start: 2, end: 2 }))).toBeNull()
    expect(cellKeyIntent(key("ArrowLeft"), ctx({ row: 1, column: 0, start: 2, end: 2 }))).toBeNull()
    expect(cellKeyIntent(key("ArrowRight"), ctx({ row: 1, column: 0, start: 0, end: 5 }))).toBeNull()
  })

  it("does not cross past the first and last cell horizontally", () => {
    expect(cellKeyIntent(key("ArrowLeft"), ctx({ row: 0, column: 0 }))).toBeNull()
    // (2, 1) is a missing ragged cell, so (2, 0) is the last real cell.
    expect(cellKeyIntent(key("ArrowRight"), ctx({ row: 2, column: 0, start: 5, end: 5 }))).toBeNull()
  })

  it("ignores Alt chords", () => {
    expect(cellKeyIntent(key("ArrowDown", { altKey: true }), ctx({ row: 0, column: 0 }))).toBeNull()
  })

  it("steps between <br> lines inside a multi-line cell before crossing rows", () => {
    const multi = {
      ...ctx({ row: 1, column: 0 }),
      value: "first<br>second",
      cell: (row: number, column: number) =>
        row === 1 && column === 0 ? "first<br>second" : row === 0 && column === 0 ? "top1<br>top2" : CELLS[row]?.[column] ?? null,
    }
    // Down from line 1 col 3 ("fir|st") lands on line 2 col 3 ("sec|ond").
    expect(cellKeyIntent(key("ArrowDown"), { ...multi, start: 3, end: 3 }))
      .toEqual({ kind: "move-caret", caret: "first<br>".length + 3 })
    // Down from line 2 crosses to row 2.
    expect(cellKeyIntent(key("ArrowDown"), { ...multi, start: 12, end: 12 }))
      .toEqual({ kind: "move", row: 2, column: 0, caret: 3 })
    // Up from line 2 col 4 lands on line 1 col 4.
    expect(cellKeyIntent(key("ArrowUp"), { ...multi, start: 13, end: 13 }))
      .toEqual({ kind: "move-caret", caret: 4 })
    // Up from line 1 col 2 crosses to the LAST line of row 0 ("top1<br>to|p2").
    expect(cellKeyIntent(key("ArrowUp"), { ...multi, start: 2, end: 2 }))
      .toEqual({ kind: "move", row: 0, column: 0, caret: "top1<br>".length + 2 })
  })
})

const DOC = "intro\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n\ntail"

function mount(): EditorView {
  const parent = document.createElement("div")
  document.body.appendChild(parent)
  const view = new EditorView({
    state: EditorState.create({
      doc: DOC,
      selection: { anchor: 0 },
      extensions: [history(), editorExtensions()],
    }),
    parent,
  })
  forceParsing(view, view.state.doc.length, 10_000)
  return view
}

async function openCell(view: EditorView, row: number, column: number): Promise<HTMLInputElement> {
  for (let i = 0; i < 100 && view.dom.querySelector(".omd-table td") === null; i++) {
    await new Promise(resolve => setTimeout(resolve, 5))
  }
  const rows = [...view.dom.querySelectorAll<HTMLElement>(".omd-table tr")]
  const cell = rows[row].children[column]
  cell.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 }))
  const input = view.dom.querySelector<HTMLInputElement>(".omd-table-cell-input")
  if (!input) throw new Error("expected an open cell")
  return input
}

const press = (target: EventTarget, name: string, init: KeyboardEventInit = {}) =>
  target.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true, ...init }))

describe("in-cell keys on a live view", () => {
  it("Enter on the last row exits to the paragraph after the table without adding a row", async () => {
    const view = mount()
    const input = await openCell(view, 1, 1)
    press(input, "Enter")
    expect(view.state.doc.toString()).toBe(DOC)
    expect(getTableEditSession(view.state)).toBeNull()
    expect(view.dom.querySelector(".omd-table-cell-input")).toBeNull()
    expect(view.state.selection.main.head).toBe(DOC.indexOf("tail") - 1)
    view.destroy()
  })

  it("ArrowUp on the header exits above the table", async () => {
    const view = mount()
    const input = await openCell(view, 0, 0)
    press(input, "ArrowUp")
    expect(getTableEditSession(view.state)).toBeNull()
    expect(view.state.selection.main.head).toBe(DOC.indexOf("| A") - 1)
    view.destroy()
  })

  it("Escape closes the cell and hands focus back to the editor", async () => {
    const view = mount()
    const input = await openCell(view, 1, 0)
    press(input, "Escape")
    expect(view.dom.querySelector(".omd-table-cell-input")).toBeNull()
    expect(view.hasFocus).toBe(true)
    view.destroy()
  })

  it("does not close the cell on Escape while an IME composition is active", async () => {
    const view = mount()
    const input = await openCell(view, 1, 0)
    input.dispatchEvent(new Event("compositionstart", { bubbles: true }))
    press(input, "Escape")
    expect(view.dom.querySelector(".omd-table-cell-input")).toBe(input)
    expect(getTableEditSession(view.state)).not.toBeNull()

    input.dispatchEvent(new Event("compositionend", { bubbles: true }))
    // Also respect the native `isComposing` flag even outside tracked composition events.
    press(input, "Escape", { isComposing: true })
    expect(view.dom.querySelector(".omd-table-cell-input")).toBe(input)
    view.destroy()
  })

  it("Shift+Enter inserts <br> at the caret and renders a line break in the active cell", async () => {
    const view = mount()
    const input = await openCell(view, 1, 0)
    input.value = "ab"
    input.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: "ab" }))
    input.setSelectionRange(1, 1)
    press(input, "Enter", { shiftKey: true })
    expect(input.value).toBe("a<br>b")
    expect(input.selectionStart).toBe(5)
    expect(view.state.doc.toString()).toContain("| a<br>b | 2 |")
    expect(view.dom.querySelector(".omd-table-cell-view br")).toBeTruthy()
    view.destroy()
  })

  for (const [label, init] of [
    ["Ctrl+Shift+Z", { ctrlKey: true, shiftKey: true, key: "z" }],
    ["Ctrl+Y", { ctrlKey: true, key: "y" }],
  ] as const) {
    it(`redoes an undone cell edit with ${label}`, async () => {
      const view = mount()
      const input = await openCell(view, 1, 0)
      input.value = "9"
      input.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: "9" }))
      const edited = view.state.doc.toString()
      press(input, "z", { ctrlKey: true })
      expect(view.state.doc.toString()).toBe(DOC)
      press(view.dom.querySelector(".omd-table-cell-input")!, init.key, init)
      expect(view.state.doc.toString()).toBe(edited)
      view.destroy()
    })
  }
})
