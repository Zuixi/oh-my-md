import { defaultKeymap, historyKeymap } from "@codemirror/commands"
import { forceParsing } from "@codemirror/language"
import { EditorSelection, EditorState, type Extension } from "@codemirror/state"
import { EditorView, keymap } from "@codemirror/view"
import { describe, expect, it, vi } from "vitest"
// 先经 helpers→build 进入模块图（既有 ESM 环，见 tableUpdateDOM.test.ts 注释）。
import { makeState } from "./helpers"
import { editorExtensions, type EngineOptions } from "../src/index"
import { clampToContentStart, lineContentStart } from "../src/format/blockPrefix"

const hostKeys = keymap.of([...defaultKeymap, ...historyKeymap])

function viewWith(
  doc: string,
  head: number,
  extra: Extension[] = [],
  options: EngineOptions = {},
) {
  const parent = document.createElement("div")
  document.body.appendChild(parent)
  const view = new EditorView({
    state: EditorState.create({
      doc,
      selection: { anchor: head },
      extensions: [hostKeys, editorExtensions(options), ...extra],
    }),
    parent,
  })
  forceParsing(view, view.state.doc.length, 10_000)
  return view
}

function press(view: EditorView, key: string, shift = false) {
  view.contentDOM.dispatchEvent(new KeyboardEvent("keydown", {
    key, shiftKey: shift, bubbles: true, cancelable: true,
  }))
}

const head = (view: EditorView) => view.state.selection.main.head
const anchor = (view: EditorView) => view.state.selection.main.anchor

describe("content start of a line block prefix", () => {
  const start = (doc: string, pos: number) => {
    const state = makeState(doc).update({ selection: { anchor: pos } }).state
    return lineContentStart(state, state.doc.lineAt(pos))
  }

  it("skips indent + every marker + exactly one following space", () => {
    expect(start("> abc", 3)).toBe(2)
    expect(start(">abc", 3)).toBe(1)
    expect(start("  > abc", 5)).toBe(4)
    expect(start("> > ab", 5)).toBe(4)
    expect(start("> - [ ] x", 5)).toBe(8)
    expect(start("> 1. item", 5)).toBe(5)
  })

  it("treats a marker-less line as content from its start", () => {
    // 代码块里的行首缩进是内容，不是前缀（否则 Tab 会改到缩进之外）。
    expect(start("  code", 4)).toBe(0)
    expect(start("plain", 3)).toBe(0)
  })

  it("clamps only positions inside the prefix", () => {
    const state = makeState("> abc")
    expect(clampToContentStart(state, 0)).toBe(2)
    expect(clampToContentStart(state, 1)).toBe(2)
    expect(clampToContentStart(state, 2)).toBe(2)
    expect(clampToContentStart(state, 4)).toBe(4)
  })
})

describe("caret clamp keymap", () => {
  it("moves Home to the content start instead of inside the quote marker", () => {
    const view = viewWith("> abc", 5)
    press(view, "Home")
    expect(head(view)).toBe(2)
    expect(view.state.doc.toString()).toBe("> abc")
    view.destroy()
  })

  it("keeps the anchor when extending with Shift-Home", () => {
    const view = viewWith("> abc", 5)
    press(view, "Home", true)
    expect(anchor(view)).toBe(5)
    expect(head(view)).toBe(2)
    expect(view.state.sliceDoc(2, 5)).toBe("abc")
    view.destroy()
  })

  it("leaves lines without a prefix to the host Home binding", () => {
    const view = viewWith("plain text", 6)
    press(view, "Home")
    expect(head(view)).toBe(0)
    view.destroy()
  })

  it("is idempotent at the content start", () => {
    const view = viewWith("> abc", 2)
    press(view, "Home")
    expect(head(view)).toBe(2)
    view.destroy()
  })

  it("does nothing in Source mode for Home, vertical motion, and margin mousedown", () => {
    const view = viewWith("top\n> abc", 9, [], { defaultLivePreview: false })
    press(view, "Home")
    expect(head(view)).toBe(4)

    view.dispatch({ selection: { anchor: 0 } })
    vi.spyOn(view, "moveVertically").mockReturnValue(EditorSelection.cursor(4, 0, undefined, 12))
    press(view, "ArrowDown")
    expect(head(view)).toBe(4)

    view.dispatch({ selection: { anchor: 8 } })
    const posSpy = vi.spyOn(view, "posAtCoords").mockReturnValue(4)
    const down = new MouseEvent("mousedown", { button: 0, clientX: 2, clientY: 20, bubbles: true, cancelable: true })
    view.contentDOM.dispatchEvent(down)
    expect(posSpy).not.toHaveBeenCalled()
    expect(head(view)).not.toBe(6)
    view.destroy()
  })

  it("clamps vertical ArrowDown in a single transaction while preserving goalColumn", () => {
    const dispatches: number[] = []
    const view = viewWith("top\n> abcdef", 0, [
      EditorView.updateListener.of(update => {
        if (update.selectionSet) dispatches.push(update.state.selection.main.head)
      }),
    ])
    vi.spyOn(view, "moveVertically").mockReturnValue(EditorSelection.cursor(4, 1, undefined, 42))
    press(view, "ArrowDown")
    expect(dispatches).toEqual([6])
    expect(view.state.selection.main.head).toBe(6)
    expect(view.state.selection.main.goalColumn).toBe(42)
    view.destroy()
  })

  it("allows drag-selection starting in the left margin in Live mode", () => {
    const view = viewWith("> abcdef", 8)
    const posMock = vi.spyOn(view, "posAtCoords").mockImplementation(coords => (coords.x < 10 ? 0 : 5))
    const down = new MouseEvent("mousedown", { button: 0, clientX: 2, clientY: 10, bubbles: true, cancelable: true })
    view.contentDOM.dispatchEvent(down)
    expect(down.defaultPrevented).toBe(true)
    expect(anchor(view)).toBe(2)
    expect(head(view)).toBe(2)

    window.dispatchEvent(new MouseEvent("mousemove", { clientX: 40, clientY: 10, bubbles: true }))
    expect(anchor(view)).toBe(2)
    expect(head(view)).toBe(5)

    window.dispatchEvent(new MouseEvent("mouseup", { clientX: 40, clientY: 10, bubbles: true }))
    posMock.mockReturnValue(8)
    window.dispatchEvent(new MouseEvent("mousemove", { clientX: 80, clientY: 10, bubbles: true }))
    expect(head(view)).toBe(5)
    view.destroy()
  })
})
