import { defaultKeymap, historyKeymap } from "@codemirror/commands"
import { forceParsing } from "@codemirror/language"
import { EditorState, type Extension } from "@codemirror/state"
import { EditorView, keymap } from "@codemirror/view"
import { describe, expect, it } from "vitest"
import { editorExtensions } from "../src/index"

const hostKeys = keymap.of([...defaultKeymap, ...historyKeymap])

const TABLE = ["| A | B |", "| --- | --- |", "| a | b |", "", "after"].join("\n")
const LAST_ROW_HEAD = TABLE.indexOf("| a | b |") + 2

function viewWith(doc: string, head: number, extra: Extension[] = []) {
  const parent = document.createElement("div")
  document.body.appendChild(parent)
  const errors: unknown[] = []
  const view = new EditorView({
    state: EditorState.create({
      doc,
      selection: { anchor: head },
      extensions: [hostKeys, editorExtensions(), EditorView.exceptionSink.of(e => { errors.push(e) }), ...extra],
    }),
    parent,
  })
  forceParsing(view, view.state.doc.length, 10_000)
  return { view, errors, cleanup: () => { view.destroy(); parent.remove() } }
}

function press(view: EditorView, key: string, shift = false) {
  const event = new KeyboardEvent("keydown", {
    key, shiftKey: shift, bubbles: true, cancelable: true,
  })
  view.contentDOM.dispatchEvent(event)
  return event
}

describe("tableKeymap wins Tab/Enter through editorExtensions()", () => {
  it("moves the caret to the next cell on Tab and leaves the document alone", () => {
    const { view, errors, cleanup } = viewWith(TABLE, TABLE.indexOf("A"))
    const event = press(view, "Tab")
    expect(view.state.doc.toString()).toBe(TABLE)
    expect(view.state.selection.main.head).toBe(TABLE.indexOf("B"))
    expect(event.defaultPrevented).toBe(true)
    expect(errors).toEqual([])
    cleanup()
  })

  it("exits the table on Enter in the last row instead of appending a row or inserting a raw newline", () => {
    const { view, errors, cleanup } = viewWith(TABLE, LAST_ROW_HEAD)
    const event = press(view, "Enter")
    expect(view.state.doc.toString()).not.toContain("|  |  |")
    expect(view.state.doc.lineAt(view.state.selection.main.head).text).toBe("")
    expect(view.state.selection.main.head).toBeGreaterThan(LAST_ROW_HEAD)
    expect(event.defaultPrevented).toBe(true)
    expect(errors).toEqual([])
    cleanup()
  })

  it("still moves down to the same column from a header cell on Enter", () => {
    const { view, errors, cleanup } = viewWith(TABLE, TABLE.indexOf("A"))
    press(view, "Enter")
    expect(view.state.doc.toString()).toBe(TABLE)
    expect(view.state.selection.main.head).toBe(TABLE.indexOf("a |"))
    expect(errors).toEqual([])
    cleanup()
  })

  it("still indents a fenced-code content line on Tab (the table keymap does not steal it)", () => {
    const doc = "```js\nconst a = 1\n```"
    const { view, errors, cleanup } = viewWith(doc, doc.indexOf("a = 1"))
    press(view, "Tab")
    expect(view.state.doc.toString()).toBe("```js\n  const a = 1\n```")
    expect(errors).toEqual([])
    cleanup()
  })

  it("consumes Shift-Tab in cell (0, 0) without mutating the document", () => {
    const { view, errors, cleanup } = viewWith(TABLE, TABLE.indexOf("A"))
    const event = press(view, "Tab", true)
    expect(view.state.doc.toString()).toBe(TABLE)
    expect(view.state.selection.main.head).toBe(TABLE.indexOf("A"))
    expect(event.defaultPrevented).toBe(true)
    expect(errors).toEqual([])
    cleanup()
  })
})

describe("tableKeymap rejects read-only documents through the real keymap chain", () => {
  it("Enter inside a table row changes nothing and the handler falls through", () => {
    const { view, errors, cleanup } = viewWith(TABLE, LAST_ROW_HEAD, [EditorState.readOnly.of(true)])
    const event = press(view, "Enter")
    expect(view.state.doc.toString()).toBe(TABLE)
    expect(view.state.selection.main.head).toBe(LAST_ROW_HEAD)
    expect(event.defaultPrevented).toBe(false)
    expect(errors).toEqual([])
    cleanup()
  })

  it("Shift-Tab in cell (0, 0) returns false when readonly", () => {
    const { view, errors, cleanup } = viewWith(TABLE, TABLE.indexOf("A"), [EditorState.readOnly.of(true)])
    const event = press(view, "Tab", true)
    expect(view.state.doc.toString()).toBe(TABLE)
    expect(event.defaultPrevented).toBe(false)
    expect(errors).toEqual([])
    cleanup()
  })
})
