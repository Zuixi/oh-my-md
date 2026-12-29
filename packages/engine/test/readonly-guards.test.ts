import { describe, expect, it } from "vitest"
import { EditorState, type TransactionSpec } from "@codemirror/state"
import { EditorView, type Command } from "@codemirror/view"
import { forceParsing } from "@codemirror/language"
import { makeState } from "./helpers"
import {
  continueList,
  editorExtensions,
  getPendingOrderedListNormalization,
  indentList,
  outdentList,
  toggleBold,
} from "../src/index"
import { autoPairSpec, deletePairSpec, type AutoPairOptions } from "../src/format/autoPair"

function readonlyState(doc: string, head: number) {
  return makeState(doc, [EditorState.readOnly.of(true)])
    .update({ selection: { anchor: head } })
    .state
}

function run(command: Command, state: EditorState): { handled: boolean; doc: string } {
  let doc = state.doc.toString()
  const target = {
    state,
    dispatch: (spec: TransactionSpec) => {
      doc = state.update(spec).state.doc.toString()
    },
  }
  return { handled: command(target as unknown as EditorView), doc }
}

describe("engine keymaps refuse to mutate readonly docs", () => {
  it("continueList (Enter) returns false and leaves the doc unchanged", () => {
    const result = run(continueList, readonlyState("- hello", 7))
    expect(result.handled).toBe(false)
    expect(result.doc).toBe("- hello")
  })

  it("indentList / outdentList (Tab / Shift-Tab) return false and leave the doc unchanged", () => {
    const indented = readonlyState("- parent\n- child", 16)
    expect(run(indentList, indented)).toEqual({ handled: false, doc: "- parent\n- child" })
    const outdented = readonlyState("- parent\n  - child", 18)
    expect(run(outdentList, outdented)).toEqual({ handled: false, doc: "- parent\n  - child" })
  })

  it("markdownKeymap formatting (toggleBold) returns false and leaves the doc unchanged", () => {
    const result = run(toggleBold, readonlyState("hello world", 6))
    expect(result.handled).toBe(false)
    expect(result.doc).toBe("hello world")
  })

  it("keeps list continue and inline toggle working in editable docs", () => {
    const list = makeState("- hello").update({ selection: { anchor: 7 } }).state
    expect(run(continueList, list)).toEqual({ handled: true, doc: "- hello\n- " })
    const word = makeState("hello world").update({ selection: { anchor: 6 } }).state
    expect(run(toggleBold, word)).toEqual({ handled: true, doc: "hello **world**" })
  })

  it("keeps Tab / Shift-Tab working on editable list lines", () => {
    const indentable = makeState("- parent\n- child").update({ selection: { anchor: 16 } }).state
    expect(run(indentList, indentable)).toEqual({ handled: true, doc: "- parent\n  - child" })
    const outdentable = makeState("- parent\n  - child").update({ selection: { anchor: 18 } }).state
    expect(run(outdentList, outdentable)).toEqual({ handled: true, doc: "- parent\n- child" })
  })
})

describe("orderedRenumber skips readonly docs", () => {
  const STALE = "1. a\n3. b\n7. c"

  function mount(doc: string, readonly: boolean) {
    const parent = document.createElement("div")
    document.body.appendChild(parent)
    const errors: unknown[] = []
    const view = new EditorView({
      state: EditorState.create({
        doc,
        selection: { anchor: 0 },
        extensions: [
          ...(readonly ? [EditorState.readOnly.of(true)] : []),
          editorExtensions(),
          EditorView.exceptionSink.of(e => { errors.push(e) }),
        ],
      }),
      parent,
    })
    return { view, errors, cleanup: () => { view.destroy(); parent.remove() } }
  }

  const tick = () => new Promise(r => setTimeout(r, 100))

  it("dispatches no normalization transaction and posts no notice when readonly", async () => {
    const { view, errors, cleanup } = mount(STALE, true)
    forceParsing(view, STALE.length, 10000)
    await tick()
    expect(errors.map(String)).toEqual([])
    expect(view.state.doc.toString()).toBe(STALE)
    expect(getPendingOrderedListNormalization(view.state)).toBeNull()
    cleanup()
  })

  it("still renumbers the same stale doc when editable", async () => {
    const { view, errors, cleanup } = mount(STALE, false)
    forceParsing(view, STALE.length, 10000)
    await tick()
    expect(errors.map(String)).toEqual([])
    expect(view.state.doc.toString()).toBe("1. a\n2. b\n3. c")
    expect(getPendingOrderedListNormalization(view.state)?.markerCount).toBe(2)
    cleanup()
  })
})

describe("widget mutation paths refuse readonly docs", () => {
  function mountDecorated(doc: string, readonly: boolean) {
    const state = makeState(doc, [
      ...(readonly ? [EditorState.readOnly.of(true)] : []),
      editorExtensions(),
    ])
    const parent = document.createElement("div")
    document.body.appendChild(parent)
    const view = new EditorView({ state, parent })
    return { view, cleanup: () => { view.destroy(); parent.remove() } }
  }

  const settle = () => new Promise(r => setTimeout(r, 20))

  it("checkbox widget renders disabled and its click never toggles the marker", () => {
    const doc = "intro\n\n- [x] done"
    const { view, cleanup } = mountDecorated(doc, true)
    const box = view.contentDOM.querySelector("input.omd-checkbox") as HTMLInputElement | null
    expect(box).toBeTruthy()
    expect(box!.disabled).toBe(true)
    box!.dispatchEvent(new MouseEvent("click", { cancelable: true, bubbles: true }))
    expect(view.state.doc.toString()).toBe(doc)
    cleanup()
  })

  it("checkbox widget still toggles the marker when editable", () => {
    const { view, cleanup } = mountDecorated("intro\n\n- [x] done", false)
    const box = view.contentDOM.querySelector("input.omd-checkbox") as HTMLInputElement
    expect(box.disabled).toBe(false)
    box.dispatchEvent(new MouseEvent("click", { cancelable: true, bubbles: true }))
    expect(view.state.doc.toString()).toBe("intro\n\n- [ ] done")
    cleanup()
  })

  it("table widget does not open context menu in readonly views and refuses mutations", async () => {
    const doc = "intro\n\n| a | b |\n|---|---|\n| 1 | 2 |"
    const { view, cleanup } = mountDecorated(doc, true)
    await settle()
    const wrap = view.contentDOM.querySelector(".omd-table")
    expect(wrap).toBeTruthy()
    expect(wrap!.querySelector(".omd-table-toolbar")).toBeNull()
    expect(wrap!.querySelector(".omd-block-edit")).toBeNull()
    const td = wrap!.querySelector("td")!
    const ev = new MouseEvent("contextmenu", { bubbles: true, cancelable: true })
    td.dispatchEvent(ev)
    expect(ev.defaultPrevented).toBe(false)
    expect(view.dom.querySelector(".omd-table-menu")).toBeNull()
    expect(view.state.doc.toString()).toBe(doc)
    cleanup()
  })

})

describe("auto pair refuses to mutate readonly docs", () => {
  const ALL: AutoPairOptions = { brackets: true, quotes: true, markdownSyntax: true }

  it("a readonly state rejects pairing at a position an editable one accepts", () => {
    const readonly = EditorState.create({
      doc: "()",
      selection: { anchor: 1 },
      extensions: [EditorState.readOnly.of(true)],
    })
    expect(deletePairSpec(readonly, ALL)).toBeNull()
    expect(autoPairSpec(readonly, 1, 1, "(", ALL)).toBeNull()
    const editable = EditorState.create({ doc: "()", selection: { anchor: 1 } })
    expect(deletePairSpec(editable, ALL)).not.toBeNull()
    expect(autoPairSpec(editable, 1, 1, "(", ALL)).not.toBeNull()
  })

  it("Backspace between a pair leaves a readonly view untouched", () => {
    const parent = document.createElement("div")
    document.body.appendChild(parent)
    const view = new EditorView({
      state: EditorState.create({
        doc: "()",
        selection: { anchor: 1 },
        extensions: [EditorState.readOnly.of(true), editorExtensions()],
      }),
      parent,
    })
    view.contentDOM.dispatchEvent(new KeyboardEvent("keydown", {
      key: "Backspace", bubbles: true, cancelable: true,
    }))
    expect(view.state.doc.toString()).toBe("()")
    view.destroy()
    parent.remove()
  })
})
