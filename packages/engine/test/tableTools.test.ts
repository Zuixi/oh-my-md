import { describe, expect, it } from "vitest"
import { EditorState } from "@codemirror/state"
import { EditorView } from "@codemirror/view"
import { forceParsing, syntaxTree } from "@codemirror/language"
import { markdownLanguageSupport } from "../src/parse/markdown"
import { tableDataFromNode } from "../src/tables/model"
import { applyTableToolAt, clearTableCell, tableDeleteRange, tableToolChanges } from "../src/tables/tools"
import { makeState } from "./helpers"

const DOC = ["| A | B |", "| --- | --- |", "| a | b |"].join("\n")

function model(doc = DOC) {
  const state = makeState(doc)
  const node = syntaxTree(state).topNode.firstChild!
  return { source: doc, table: tableDataFromNode(node, state)! }
}

describe("tableToolChanges", () => {
  it("inserts a row below the given row", () => {
    const { source, table } = model()
    const changes = tableToolChanges("insert-row", source, table, 1, 0)!
    expect(changes).toHaveLength(1)
    expect(changes[0].insert).toContain("|  |")
  })

  it("inserts a row right after the header", () => {
    const { source, table } = model()
    const changes = tableToolChanges("insert-row", source, table, 0, 0)!
    expect(changes).toHaveLength(1)
    expect(changes[0].from).toBe(source.indexOf("| a | b |"))
  })

  it("refuses to delete the last remaining data row", () => {
    const { source, table } = model()
    expect(tableToolChanges("delete-row", source, table, 1, 0)).toBeNull()
  })

  it("refuses to delete the header row", () => {
    const { source, table } = model()
    expect(tableToolChanges("delete-row", source, table, 0, 0)).toBeNull()
  })

  it("deletes a data row when another one remains", () => {
    const doc = ["| A | B |", "| --- | --- |", "| a | b |", "| c | d |"].join("\n")
    const { source, table } = model(doc)
    const changes = tableToolChanges("delete-row", source, table, 1, 0)!
    expect(changes).toHaveLength(1)
    expect(source.slice(changes[0].from, changes[0].to)).toContain("| a | b |")
    expect(changes[0].insert).toBe("")
  })

  it("inserts a column to the right of the given one", () => {
    const { source, table } = model()
    const changes = tableToolChanges("insert-col", source, table, 1, 0)!
    expect(changes).toHaveLength(3)
  })

  it("deletes the second column", () => {
    const { source, table } = model()
    const changes = tableToolChanges("delete-col", source, table, 1, 1)!
    const next = applyFirst(source, changes)
    expect(next.split("\n")[0]).toBe("| A |")
    expect(next.split("\n")[2]).toBe("| a |")
  })

  it("aligns a column", () => {
    const { source, table } = model()
    const changes = tableToolChanges("align-center", source, table, 1, 1)!
    expect(changes[0].insert).toBe(":---:")
  })

  it("aligns left and right", () => {
    const { source, table } = model()
    expect(tableToolChanges("align-left", source, table, 1, 0)![0].insert).toBe(":---")
    expect(tableToolChanges("align-right", source, table, 1, 0)![0].insert).toBe("---:")
  })

  it("returns null when the captured model no longer matches the source", () => {
    const { source, table } = model()
    const stale = source.replace("| A |", "| A2 |")
    expect(tableToolChanges("insert-row", stale, table, 1, 0)).toBeNull()
    expect(tableToolChanges("delete-row", stale, table, 1, 0)).toBeNull()
    expect(tableToolChanges("align-center", stale, table, 1, 0)).toBeNull()
  })

  it("returns null for an out-of-range column", () => {
    const { source, table } = model()
    expect(tableToolChanges("align-center", source, table, 1, 5)).toBeNull()
    expect(tableToolChanges("insert-col", source, table, 1, 5)).toBeNull()
    expect(tableToolChanges("insert-col-left", source, table, 1, 5)).toBeNull()
  })

  it("inserts a row above a data row and refuses to insert above the header", () => {
    const doc = ["| A | B |", "| --- | --- |", "| a | b |", "| c | d |"].join("\n")
    const { source, table } = model(doc)
    expect(tableToolChanges("insert-row-above", source, table, 0, 0)).toBeNull()
    const aboveFirst = applyFirst(source, tableToolChanges("insert-row-above", source, table, 1, 0)!)
    expect(aboveFirst).toBe(["| A | B |", "| --- | --- |", "|  |  |", "| a | b |", "| c | d |"].join("\n"))
    const aboveSecond = applyFirst(source, tableToolChanges("insert-row-above", source, table, 2, 0)!)
    expect(aboveSecond).toBe(["| A | B |", "| --- | --- |", "| a | b |", "|  |  |", "| c | d |"].join("\n"))
  })

  it("inserts a column to the left of column 0 (piped and pipeless) and of inner columns", () => {
    const { source, table } = model()
    const leftOfZero = applyFirst(source, tableToolChanges("insert-col-left", source, table, 1, 0)!)
    expect(leftOfZero).toBe(["|  | A | B |", "| --- | --- | --- |", "|  | a | b |"].join("\n"))
    expect(model(leftOfZero).table.header.cells).toHaveLength(3)

    const leftOfSecond = applyFirst(source, tableToolChanges("insert-col-left", source, table, 1, 1)!)
    expect(leftOfSecond).toBe(["| A |  | B |", "| --- | --- | --- |", "| a |  | b |"].join("\n"))

    const pipeless = ["A | B", "--- | ---", "a | b"].join("\n")
    const pModel = model(pipeless)
    const pipelessLeft = applyFirst(pModel.source, tableToolChanges("insert-col-left", pModel.source, pModel.table, 1, 0)!)
    expect(model(pipelessLeft).table.header.cells).toHaveLength(3)
    expect(model(pipelessLeft).table.rows[0].cells.map(c => c?.text)).toEqual(["", "a", "b"])
  })

  it("deletes the whole table and collapses one adjacent blank-line separator", () => {
    const { source, table } = model()
    expect(tableToolChanges("delete-table", source, table, 0, 0)).toEqual([{ from: 0, to: source.length, insert: "" }])
    const del = (doc: string) => {
      const from = doc.indexOf("| A")
      const range = tableDeleteRange((a, b) => doc.slice(a, b), from, from + DOC.length, doc.length)
      return doc.slice(0, range.from) + doc.slice(range.to)
    }
    expect(del(DOC)).toBe("")
    expect(del(`${DOC}\n\nafter`)).toBe("after")
    expect(del(`before\n\n${DOC}\n\nafter`)).toBe("before\n\nafter")
    expect(del(`before\n${DOC}\n\nafter`)).toBe("before\n\nafter")
    expect(del(`before\n\n${DOC}`)).toBe("before")
    expect(del(`before\n${DOC}`)).toBe("before")
  })

  it("clears a cell while preserving padding and pipeless GFM framing", () => {
    const { source, table } = model()
    const cleared = applyFirst(source, tableToolChanges("clear-cell", source, table, 1, 0)!)
    expect(cleared).toBe(["| A | B |", "| --- | --- |", "|  | b |"].join("\n"))
    const emptyAgain = model(cleared)
    expect(clearTableCell(emptyAgain.source, emptyAgain.table, 1, 0)).toBeNull()

    const pipeless = ["A | B", "--- | ---", "a | b"].join("\n")
    const pModel = model(pipeless)
    const clearedPipeless = applyFirst(pModel.source, tableToolChanges("clear-cell", pModel.source, pModel.table, 1, 0)!)
    expect(model(clearedPipeless).table.rows[0].cells.map(c => c?.text)).toEqual(["", "b"])
  })
})

function applyFirst(
  source: string,
  changes: readonly { from: number; to: number; insert: string }[],
): string {
  let out = source
  for (const change of [...changes].sort((a, b) => b.from - a.from)) {
    out = out.slice(0, change.from) + change.insert + out.slice(change.to)
  }
  return out
}

describe("applyTableToolAt validates source and refuses read-only views", () => {
  function mount(doc: string, head: number, readOnly = false) {
    const parent = document.createElement("div")
    document.body.appendChild(parent)
    const view = new EditorView({
      state: EditorState.create({
        doc,
        selection: { anchor: head },
        extensions: [
          markdownLanguageSupport(),
          ...(readOnly ? [EditorState.readOnly.of(true)] : []),
        ],
      }),
      parent,
    })
    forceParsing(view, view.state.doc.length, 10_000)
    return { view, cleanup: () => { view.destroy(); parent.remove() } }
  }

  it("inserts a row below the target row", () => {
    const { view, cleanup } = mount(DOC, DOC.indexOf("b") + 1)
    const { table } = model()
    expect(applyTableToolAt(view, 0, DOC, table, 1, 1, "insert-row")).toBe(true)
    const lines = view.state.doc.toString().split("\n")
    expect(lines).toHaveLength(4)
    expect(lines[3]).toBe("|  |  |")
    cleanup()
  })

  it("aligns the target column in the delimiter row only", () => {
    const { view, cleanup } = mount(DOC, DOC.indexOf("b") + 1)
    const { table } = model()
    expect(applyTableToolAt(view, 0, DOC, table, 1, 1, "align-right")).toBe(true)
    expect(view.state.doc.toString().split("\n")[1]).toBe("| --- | ---: |")
    cleanup()
  })

  it("accepts the (from, source) pair the live document actually has", () => {
    const doc = `${DOC}\n\nafter`
    const { view, cleanup } = mount(doc, doc.indexOf("b") + 1)
    const { table } = model()
    expect(applyTableToolAt(view, 0, DOC, table, 1, 0, "insert-row")).toBe(true)
    expect(view.state.doc.toString().split("\n")).toHaveLength(6)
    cleanup()
  })

  it("returns false when from no longer matches the captured source", () => {
    const doc = `x${DOC}\n\nafter`
    const { view, cleanup } = mount(doc, doc.indexOf("b") + 1)
    const { table } = model()
    expect(applyTableToolAt(view, 0, DOC, table, 1, 0, "insert-row")).toBe(false)
    expect(applyTableToolAt(view, 0, DOC, table, 1, 0, "align-center")).toBe(false)
    expect(applyTableToolAt(view, 0, DOC, table, 1, 0, "delete-col")).toBe(false)
    expect(view.state.doc.toString()).toBe(doc)
    cleanup()
  })

  it("returns false on a read-only view", () => {
    const { view, cleanup } = mount(DOC, DOC.indexOf("b") + 1, true)
    const { table } = model()
    expect(applyTableToolAt(view, 0, DOC, table, 1, 1, "insert-row")).toBe(false)
    expect(applyTableToolAt(view, 0, DOC, table, 1, 1, "align-center")).toBe(false)
    expect(view.state.doc.toString()).toBe(DOC)
    cleanup()
  })
})
