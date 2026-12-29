import { describe, expect, it } from "vitest"
import { EditorState, type TransactionSpec } from "@codemirror/state"
import {
  exitTableSpec, tableCellBreakSpec, tableNextCellSpec, tableNextRowSpec, tablePrevCellSpec,
} from "../src/format/tableKeymap"
import { markdownLanguageSupport } from "../src/parse/markdown"
import { makeState } from "./helpers"

const DOC = ["| A | B |", "| --- | --- |", "| a | b |", "", "after"].join("\n")

function stateAt(needle: string) {
  const base = makeState(DOC)
  return base.update({ selection: { anchor: DOC.indexOf(needle) } }).state
}

function applyAt(pos: number, spec: (state: EditorState) => TransactionSpec | null) {
  const state = makeState(DOC).update({ selection: { anchor: pos } }).state
  const change = spec(state)
  return change ? state.update(change).state : null
}

describe("tableNextCellSpec", () => {
  it("moves the caret to the next cell without touching the document", () => {
    const state = stateAt("A")
    const spec = tableNextCellSpec(state)!
    expect(spec.changes).toBeUndefined()
    const next = state.update(spec).state
    expect(next.doc.toString()).toBe(DOC)
    expect(next.selection.main.head).toBe(DOC.indexOf("B"))
  })

  it("appends a row when Tab is pressed in the last cell", () => {
    const state = stateAt("b")
    const next = state.update(tableNextCellSpec(state)!).state
    expect(next.doc.lines).toBe(DOC.split("\n").length + 1)
    const caretLine = next.doc.lineAt(next.selection.main.head)
    expect(caretLine.number).toBe(4)
    expect(caretLine.text.startsWith("|")).toBe(true)
  })

  it("returns null outside a table", () => {
    expect(tableNextCellSpec(stateAt("after"))).toBeNull()
  })
})

describe("tablePrevCellSpec", () => {
  it("moves backward", () => {
    const state = stateAt("B")
    const applied = state.update(tablePrevCellSpec(state)!).state
    expect(applied.selection.main.head).toBe(DOC.indexOf("A"))
  })

  it("returns null in the first cell (falls through)", () => {
    expect(tablePrevCellSpec(stateAt("A"))).toBeNull()
  })
})

describe("tableNextRowSpec", () => {
  it("moves to the same column in the next row", () => {
    const state = stateAt("A")
    const next = state.update(tableNextRowSpec(state)!).state
    expect(next.selection.main.head).toBe(DOC.indexOf("a"))
  })

  it("exits the table onto a dedicated blank paragraph line below when pressed in the last row", () => {
    for (const needle of ["a", "b"]) {
      const state = stateAt(needle)
      const next = state.update(tableNextRowSpec(state)!).state
      expect(next.doc.toString()).toBe(["| A | B |", "| --- | --- |", "| a | b |", "", "", "after"].join("\n"))
      expect(next.doc.lineAt(next.selection.main.head).number).toBe(5)
      expect(next.doc.lineAt(next.selection.main.head).text).toBe("")
    }
  })

  it("still moves down from a non-final data row", () => {
    const doc = ["| A | B |", "| --- | --- |", "| a | b |", "| c | d |", "", "after"].join("\n")
    const state = makeState(doc).update({ selection: { anchor: doc.indexOf("a |") } }).state
    const next = state.update(tableNextRowSpec(state)!).state
    expect(next.doc.toString()).toBe(doc)
    expect(next.selection.main.head).toBe(doc.indexOf("c |"))
  })

  it("opens a blank paragraph after the table when the table ends the document", () => {
    const tail = "| A | B |\n| --- | --- |\n| a | b |"
    const state = makeState(tail).update({ selection: { anchor: tail.indexOf("a |") } }).state
    const next = state.update(tableNextRowSpec(state)!).state
    expect(next.doc.toString()).toBe(`${tail}\n\n`)
    expect(next.doc.lineAt(next.selection.main.head).text).toBe("")
  })
})

describe("exitTableSpec", () => {
  it("inserts a blank paragraph after the table and moves the caret there", () => {
    const state = stateAt("a")
    const next = state.update(exitTableSpec(state)!).state
    expect(next.doc.toString()).toContain("| a | b |\n\n")
    expect(next.doc.lineAt(next.selection.main.head).text).toBe("")
  })

  it("returns null outside a table", () => {
    expect(exitTableSpec(stateAt("after"))).toBeNull()
  })
})

describe("tableCellBreakSpec", () => {
  it("inserts <br> at the caret inside a source-mode cell and advances the caret past it", () => {
    const state = stateAt("a |")
    const next = state.update(tableCellBreakSpec(state)!).state
    expect(next.doc.toString()).toContain("| <br>a | b |")
    expect(next.selection.main.head).toBe(DOC.indexOf("a |") + "<br>".length)
  })

  it("replaces an intra-cell selection with <br>", () => {
    const pos = DOC.indexOf("a |")
    const state = makeState(DOC).update({ selection: { anchor: pos, head: pos + 1 } }).state
    const next = state.update(tableCellBreakSpec(state)!).state
    expect(next.doc.toString()).toContain("| <br> | b |")
  })

  it("consumes Shift-Enter on a delimiter row without inserting a raw newline", () => {
    const pos = DOC.indexOf("---") + 1
    const state = makeState(DOC).update({ selection: { anchor: pos } }).state
    const spec = tableCellBreakSpec(state)!
    expect(spec.changes).toBeUndefined()
  })

  it("returns null outside a table", () => {
    expect(tableCellBreakSpec(stateAt("after"))).toBeNull()
  })
})

describe("caret on the table end boundary", () => {
  const BOUNDARY = DOC.indexOf("| a | b |") + "| a | b |".length

  it("Tab does what it does one character earlier (appends a row)", () => {
    const fromBoundary = applyAt(BOUNDARY, tableNextCellSpec)
    const oneBefore = applyAt(BOUNDARY - 1, tableNextCellSpec)
    expect(oneBefore).not.toBeNull()
    expect(fromBoundary).not.toBeNull()
    expect(fromBoundary!.doc.toString()).toBe(oneBefore!.doc.toString())
    expect(fromBoundary!.selection.main.head).toBe(oneBefore!.selection.main.head)
    expect(fromBoundary!.doc.lines).toBe(DOC.split("\n").length + 1)
  })

  it("Enter does what it does one character earlier (exits the table)", () => {
    const fromBoundary = applyAt(BOUNDARY, tableNextRowSpec)
    const oneBefore = applyAt(BOUNDARY - 1, tableNextRowSpec)
    expect(oneBefore).not.toBeNull()
    expect(fromBoundary).not.toBeNull()
    expect(fromBoundary!.doc.toString()).toBe(oneBefore!.doc.toString())
    expect(fromBoundary!.selection.main.head).toBe(oneBefore!.selection.main.head)
    expect(fromBoundary!.doc.lineAt(fromBoundary!.selection.main.head).text).toBe("")
  })
})

describe("exitTableSpec keeps an existing blank paragraph line idempotent", () => {
  it("only moves the caret when an empty paragraph line already exists below the table separator", () => {
    const isolated = ["| A | B |", "| --- | --- |", "| a | b |", "", "", "after"].join("\n")
    const state = makeState(isolated).update({ selection: { anchor: isolated.indexOf("a |") } }).state
    const spec = exitTableSpec(state)!
    expect(spec.changes).toBeUndefined()
    const next = state.update(spec).state
    expect(next.doc.toString()).toBe(isolated)
    expect(next.doc.lineAt(next.selection.main.head).number).toBe(5)
    expect(next.doc.lineAt(next.selection.main.head).text).toBe("")
  })

  it("still opens a blank line when the table ends the document", () => {
    const tail = "| A | B |\n| --- | --- |\n| a | b |"
    const state = makeState(tail).update({ selection: { anchor: tail.indexOf("a |") } }).state
    const next = state.update(exitTableSpec(state)!).state
    expect(next.doc.toString()).toBe(`${tail}\n\n`)
    expect(next.doc.lineAt(next.selection.main.head).text).toBe("")
  })
})

describe("unresolved syntax tree inside a table row", () => {
  function tailState(lastLine: string) {
    const filler = Array.from({ length: 400 }, (_, i) => `paragraph ${i} with some words`).join("\n\n")
    const doc = `${filler}\n\n${lastLine}`
    return { doc, state: EditorState.create({ doc, extensions: [markdownLanguageSupport()] }) }
  }

  it("swallows Tab on a table row instead of falling through to indentation", () => {
    const { doc, state } = tailState("| A | B |\n| --- | --- |\n| a | b |")
    const pos = doc.indexOf("| a | b |") + 2
    const withCaret = state.update({ selection: { anchor: pos } }).state
    const spec = tableNextCellSpec(withCaret)!
    expect(spec).toBeTruthy()
    expect(spec.changes).toBeUndefined()
    expect(withCaret.update(spec).state.doc.toString()).toBe(doc)
  })

  it("swallows Shift-Tab on the same row", () => {
    const { doc, state } = tailState("| A | B |\n| --- | --- |\n| a | b |")
    const pos = doc.indexOf("| a | b |") + 2
    const withCaret = state.update({ selection: { anchor: pos } }).state
    expect(tablePrevCellSpec(withCaret)?.changes).toBeUndefined()
  })

  it("does not swallow Tab on an ordinary paragraph in the same unparsed region", () => {
    const { doc, state } = tailState("an ordinary trailing paragraph")
    const pos = doc.indexOf("an ordinary") + 2
    const withCaret = state.update({ selection: { anchor: pos } }).state
    expect(tableNextCellSpec(withCaret)).toBeNull()
  })
})
