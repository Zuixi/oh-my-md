import { describe, expect, it } from "vitest"
import { EditorState, Transaction } from "@codemirror/state"
import { EditorView } from "@codemirror/view"
import { forceParsing } from "@codemirror/language"
import { editorExtensions } from "../src/index"

const LIST = "1. a\n2. b\n3. c"
const AGENT_INSERT = { from: 4, insert: "\n1. x" }
const AGENT_TEXT = "1. a\n1. x\n2. b\n3. c"

function mount(doc: string) {
  const parent = document.createElement("div")
  document.body.appendChild(parent)
  const errors: unknown[] = []
  const view = new EditorView({
    state: EditorState.create({
      doc,
      selection: { anchor: 0 },
      extensions: [editorExtensions(), EditorView.exceptionSink.of(error => { errors.push(error) })],
    }),
    parent,
  })
  return { view, errors, cleanup: () => { view.destroy(); parent.remove() } }
}

const tick = () => new Promise(resolve => setTimeout(resolve, 100))

async function settle(view: EditorView): Promise<void> {
  forceParsing(view, view.state.doc.length, 10000)
  await tick()
}

describe("orderedRenumber and remote changes", () => {
  it("keeps remote list text exactly as written", async () => {
    const { view, errors, cleanup } = mount(LIST)
    await settle(view)
    view.dispatch({ changes: AGENT_INSERT, annotations: Transaction.remote.of(true) })
    await settle(view)
    expect(errors.map(String)).toEqual([])
    expect(view.state.doc.toString()).toBe(AGENT_TEXT)
    cleanup()
  })

  it("still renumbers after a user edit", async () => {
    const { view, errors, cleanup } = mount(LIST)
    await settle(view)
    view.dispatch({ changes: AGENT_INSERT, userEvent: "input.type" })
    await settle(view)
    expect(errors.map(String)).toEqual([])
    expect(view.state.doc.toString()).toBe("1. a\n2. x\n3. b\n4. c")
    cleanup()
  })

  it("keeps remote list text unrenumbered across deferred background parsing", async () => {
    const prose = `${"Lorem ipsum dolor sit amet, consectetur adipiscing elit.\n\n".repeat(120)}`
    const { view, errors, cleanup } = mount(`${prose}1. base\n2. item`)
    await settle(view)
    view.dispatch({ changes: { from: 0, insert: "u" }, userEvent: "input.type" })
    await settle(view)
    const remoteTail = `\n\n${prose}1. agent-a\n5. agent-b`
    view.dispatch({
      changes: { from: view.state.doc.length, insert: remoteTail },
      annotations: Transaction.remote.of(true),
    })
    await tick()
    await settle(view)
    expect(errors.map(String)).toEqual([])
    expect(view.state.doc.toString().endsWith("1. agent-a\n5. agent-b")).toBe(true)
    cleanup()
  })

  it("maps pending user scan ranges across an intervening remote insertion", async () => {
    const { view, errors, cleanup } = mount("intro\n\n1. a\n2. b")
    await settle(view)
    Object.defineProperty(view, "composing", { configurable: true, writable: true, value: true })
    const marker = view.state.doc.toString().lastIndexOf("2.")
    view.dispatch({ changes: { from: marker, to: marker + 1, insert: "9" }, userEvent: "input.type" })
    view.dispatch({
      changes: { from: 0, insert: `${"remote prefix\n".repeat(300)}\n` },
      annotations: Transaction.remote.of(true),
    })
    Object.defineProperty(view, "composing", { configurable: true, writable: true, value: false })
    view.dispatch({ selection: { anchor: 0 } })
    await settle(view)
    expect(errors.map(String)).toEqual([])
    expect(view.state.doc.toString().endsWith("1. a\n2. b")).toBe(true)
    cleanup()
  })
})
