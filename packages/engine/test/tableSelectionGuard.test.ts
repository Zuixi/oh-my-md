import { describe, expect, it } from "vitest"
import { history } from "@codemirror/commands"
import { forceParsing } from "@codemirror/language"
import { EditorState } from "@codemirror/state"
import { EditorView } from "@codemirror/view"
import { editorExtensions } from "../src/index"
import { planTableSelectionEdit } from "../src/tables/selectionGuard"

const DOC = "intro\n\n| Name | Value |\n| --- | --- |\n| input | **bold** |\n| alpha | end |\n\ntail"

function mount(): EditorView {
  const parent = document.createElement("div")
  document.body.appendChild(parent)
  const view = new EditorView({
    state: EditorState.create({ doc: DOC, selection: { anchor: 0 }, extensions: [history(), editorExtensions()] }),
    parent,
  })
  forceParsing(view, view.state.doc.length, 10_000)
  return view
}

const pipes = (doc: string) => doc.split("\n").slice(2, 6).map(line => (line.match(/\|/g) ?? []).length)

describe("planTableSelectionEdit", () => {
  it("edits only the cell text of a cross-cell range and puts typed text in the first cell", () => {
    const view = mount()
    const from = DOC.indexOf("input") + 2
    const to = DOC.indexOf("**bold**") + 4
    const plan = planTableSelectionEdit(view.state, from, to, "Q")!
    const next = view.state.update({ changes: plan.changes }).state.doc.toString()
    expect(next.split("\n")[4]).toBe("| inQ | ld** |")
    expect(pipes(next)).toEqual([3, 3, 3, 3])
    view.destroy()
  })

  it("clears without inserting when the replacement is empty", () => {
    const view = mount()
    const plan = planTableSelectionEdit(view.state, DOC.indexOf("Name"), DOC.indexOf("alpha") + 2, "")!
    const next = view.state.update({ changes: plan.changes }).state.doc.toString()
    expect(pipes(next)).toEqual([3, 3, 3, 3])
    expect(next.startsWith("intro\n\n|")).toBe(true)
    expect(next.endsWith("\n\ntail")).toBe(true)
    view.destroy()
  })

  it("escapes a typed pipe so it cannot add a column", () => {
    const view = mount()
    const plan = planTableSelectionEdit(view.state, DOC.indexOf("input"), DOC.indexOf("alpha") + 1, "|")!
    const next = view.state.update({ changes: plan.changes }).state.doc.toString()
    expect(pipes(next).every(count => count >= 3)).toBe(true)
    expect(next).toContain("\\|")
    view.destroy()
  })

  it("leaves a selection inside one cell to the cell session unless asked", () => {
    const view = mount()
    const from = DOC.indexOf("input")
    expect(planTableSelectionEdit(view.state, from, from + 3, "Q")).toBeNull()
    expect(planTableSelectionEdit(view.state, from, from + 3, "Q", true)).not.toBeNull()
    view.destroy()
  })

  it("ignores a range outside any table", () => {
    const view = mount()
    expect(planTableSelectionEdit(view.state, 0, 3, "Q")).toBeNull()
    view.destroy()
  })

  it("allows full-table covering selections (e.g. Ctrl+A + Delete) to delete the whole table", () => {
    const view = mount()
    const tableFrom = DOC.indexOf("| Name")
    const tableTo = DOC.indexOf("\n\ntail")
    expect(planTableSelectionEdit(view.state, 0, DOC.length, "")).toBeNull()
    expect(planTableSelectionEdit(view.state, tableFrom, tableTo, "")).toBeNull()
    view.destroy()
  })

  it("protects pipes on an outside-in selection that starts before the table and ends inside it", () => {
    const view = mount()
    const from = DOC.indexOf("ro")
    const to = DOC.indexOf("input") + 3
    const plan = planTableSelectionEdit(view.state, from, to, "")!
    expect(plan).not.toBeNull()
    const next = view.state.update({ changes: plan.changes }).state.doc.toString()
    expect(next.startsWith("int| ")).toBe(true)
    const tableLines = next.split("\n").filter(line => line.includes("|"))
    expect(tableLines.map(line => (line.match(/\|/g) ?? []).length)).toEqual([3, 3, 3, 3])
    expect(next).toContain("| ut | **bold** |")
    view.destroy()
  })

  it("converts newlines to <br> when pasting multiline text into a rendered table selection", () => {
    const view = mount()
    const from = DOC.indexOf("input")
    const plan = planTableSelectionEdit(view.state, from, from + 5, "a\nb|c", true)!
    const next = view.state.update({ changes: plan.changes }).state.doc.toString()
    expect(next).toContain("| a<br>b\\|c | **bold** |")
    view.destroy()
  })
})
