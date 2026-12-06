import { describe, expect, it } from "vitest"
import { history, undo } from "@codemirror/commands"
import { Transaction } from "@codemirror/state"
import { EditorView } from "@codemirror/view"
import { makeState } from "./helpers"
import {
  beginTableEdit,
  experimentalTableDirectEdit,
  getTableEditSession,
  tableCellInputSpec,
  type TableEditTarget,
} from "../src/tables/directEdit"
import { tableAt } from "../src/tables/navigate"

function mount(doc: string) {
  const parent = document.createElement("div")
  document.body.appendChild(parent)
  const view = new EditorView({
    state: makeState(doc, [history(), experimentalTableDirectEdit]),
    parent,
  })
  return { view, cleanup: () => { view.destroy(); parent.remove() } }
}

function targetOf(view: EditorView, row: number, column: number, pos = 0): TableEditTarget {
  const table = tableAt(view.state, pos)
  if (!table) throw new Error("expected a table")
  return { tableFrom: table.from, tableTo: table.to, row, column, source: table.source }
}

function editCell(view: EditorView, value: string, time = 1_000): [number, number, string][] {
  const spec = tableCellInputSpec(view.state, value, "typing")
  if (!spec) throw new Error("expected a table edit spec")
  const tr = view.state.update(spec, { annotations: Transaction.time.of(time) })
  view.dispatch(tr)
  const changes: [number, number, string][] = []
  tr.changes.iterChanges((fromA, toA, _fromB, _toB, inserted) => {
    changes.push([fromA, toA, inserted.toString()])
  })
  return changes
}

describe("table direct edit source fidelity", () => {
  it("preserves hand-aligned column padding and untouched rows on the first edit", () => {
    const padded = [
      "| Name   | Value   | Notes  |",
      "| :----- | ------: | :----: |",
      "| Alpha  | 100     | ok     |",
      "| Beta   | 200     | fine   |",
    ].join("\n")
    const { view, cleanup } = mount(padded)
    view.dispatch({ effects: beginTableEdit(targetOf(view, 1, 1)) })

    const valueFrom = padded.indexOf("100")
    const changes = editCell(view, "1000")

    expect(changes).toEqual([[valueFrom, valueFrom + 3, "1000"]])
    expect(view.state.doc.toString()).toBe([
      "| Name   | Value   | Notes  |",
      "| :----- | ------: | :----: |",
      "| Alpha  | 1000     | ok     |",
      "| Beta   | 200     | fine   |",
    ].join("\n"))
    expect(undo(view)).toBe(true)
    expect(view.state.doc.toString()).toBe(padded)
    cleanup()
  })

  it("preserves compact spacing, escaped pipes, and delimiter hyphens on the first edit", () => {
    const compact = "|A|B|\n|:--------|--------:|\n|C\\|D|2|"
    const { view, cleanup } = mount(compact)
    view.dispatch({ effects: beginTableEdit(targetOf(view, 1, 1)) })

    const changes = editCell(view, "P|Q")

    expect(changes).toEqual([[compact.lastIndexOf("2"), compact.lastIndexOf("2") + 1, "P\\|Q"]])
    expect(view.state.doc.toString()).toBe("|A|B|\n|:--------|--------:|\n|C\\|D|P\\|Q|")
    cleanup()
  })

  it("allows clearing and re-typing in a hand-aligned padded cell without touching other rows", () => {
    const padded = "| Name   | Value   |\n| ------ | ------- |\n| Alpha  | 100     |"
    const { view, cleanup } = mount(padded)
    view.dispatch({ effects: beginTableEdit(targetOf(view, 1, 1)) })

    editCell(view, "", 1_000)
    expect(view.state.doc.toString()).toBe("| Name   | Value   |\n| ------ | ------- |\n| Alpha  |      |")
    expect(getTableEditSession(view.state)).not.toBeNull()

    editCell(view, "42", 1_100)
    expect(view.state.doc.toString()).toBe("| Name   | Value   |\n| ------ | ------- |\n| Alpha  | 42     |")
    cleanup()
  })

  it("keeps a pipeless table valid when clearing an outer cell without rewriting other rows", () => {
    const pipeless = "A |  B\n:-----|---:\nC | D"
    const { view, cleanup } = mount(pipeless)

    // Clearing header col 0 adds only the leading pipe on the header row.
    view.dispatch({ effects: beginTableEdit(targetOf(view, 0, 0)) })
    editCell(view, "", 1_000)
    expect(view.state.doc.toString()).toBe("|  |  B\n:-----|---:\nC | D")
    expect(getTableEditSession(view.state)).not.toBeNull()
    expect(tableAt(view.state, 0)?.data.header.cells).toHaveLength(2)

    // Clearing body last col adds only the trailing pipe on that body row.
    view.dispatch({ effects: beginTableEdit(targetOf(view, 1, 1)) })
    editCell(view, "", 2_000)
    expect(view.state.doc.toString()).toBe("|  |  B\n:-----|---:\nC |  |")
    expect(getTableEditSession(view.state)).not.toBeNull()
    expect(tableAt(view.state, 0)?.data.rows[0]?.cells).toHaveLength(2)
    cleanup()
  })

  it("adds a trailing pipe when clearing the last present cell of a ragged pipeless row", () => {
    const raggedPipeless = "A | B | C\n--- | --- | ---\n1 | 2"
    const { view, cleanup } = mount(raggedPipeless)
    try {
      view.dispatch({ effects: beginTableEdit(targetOf(view, 1, 1)) })
      editCell(view, "", 1_000)
      expect(view.state.doc.toString()).toBe("A | B | C\n--- | --- | ---\n1 |  |")
      expect(getTableEditSession(view.state)).not.toBeNull()
      expect(tableAt(view.state, 0)?.data.rows[0]?.cells[1]).not.toBeNull()
    } finally {
      cleanup()
    }
  })

  it("edits an existing cell in a ragged table without rewriting missing slots", () => {
    const ragged = "| A   | B   |\n| --- | --- |\n| 1   |"
    const { view, cleanup } = mount(ragged)
    view.dispatch({ effects: beginTableEdit(targetOf(view, 1, 0)) })

    editCell(view, "9")
    expect(view.state.doc.toString()).toBe("| A   | B   |\n| --- | --- |\n| 9   |")
    cleanup()
  })

  it("keeps ordered-list continuation prefixes untouched on the first direct edit", () => {
    const nested = "1. | A   | B   |\n   | :---- | ----: |\n   | 1   | 2   |\n2. after"
    const { view, cleanup } = mount(nested)
    const tableStart = nested.indexOf("| A")
    view.dispatch({ effects: beginTableEdit(targetOf(view, 1, 0, tableStart)) })

    editCell(view, "X")
    expect(view.state.doc.toString()).toBe("1. | A   | B   |\n   | :---- | ----: |\n   | X   | 2   |\n2. after")
    cleanup()
  })
})
