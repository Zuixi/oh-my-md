import { describe, expect, it } from "vitest"
import { EditorState, Transaction, type TransactionSpec } from "@codemirror/state"
import { history, isolateHistory, undo } from "@codemirror/commands"
import { mergeDocuments } from "../src/documentMerge"

function typed(state: EditorState, at: number, text: string): EditorState {
  return state.update({
    changes: { from: at, insert: text },
    userEvent: "input.type",
    annotations: isolateHistory.of("full"),
  }).state
}

function external(state: EditorState, disk: string, synced: string, spec: TransactionSpec): EditorState {
  const local = state.doc.toString()
  const result = mergeDocuments({ synced, saved: synced, local, disk })
  if (result.kind !== "merged") throw new Error("expected a merge")
  return state.update({ changes: result.changes, ...spec }).state
}

function undone(state: EditorState): EditorState {
  let next = state
  undo({ state, dispatch: tr => { next = tr.state } })
  return next
}

describe("external change undo semantics", () => {
  it("a merge outside history leaves Ctrl+Z to undo only the user's own typing", () => {
    const opened = EditorState.create({ doc: "a\nc\n", extensions: [history()] })
    const local = typed(opened, 2, "b\n")
    const merged = external(local, "a\nc\nagent\n", "a\nc\n", {
      annotations: Transaction.addToHistory.of(false),
    })
    expect(merged.doc.toString()).toBe("a\nb\nc\nagent\n")
    expect(undone(merged).doc.toString()).toBe("a\nc\nagent\n")
  })

  it("keeps the caret on the user's line when an edit lands above it", () => {
    const opened = EditorState.create({ doc: "a\nc\n", extensions: [history()] })
    const local = typed(opened, 3, "typing").update({ selection: { anchor: 9 } }).state
    const merged = external(local, "agent\na\nc\n", "a\nc\n", {
      annotations: Transaction.addToHistory.of(false),
    })
    expect(merged.doc.toString()).toBe("agent\na\nctyping\n")
    expect(merged.selection.main.head).toBe(15)
  })

  it("a reload from disk is one undo step away from the local text", () => {
    const opened = EditorState.create({ doc: "a\nc\n", extensions: [history()] })
    const local = typed(opened, 2, "b\n")
    const localText = local.doc.toString()
    const reloaded = external(local, "a\nX\nc\n", localText, {
      annotations: isolateHistory.of("full"),
    })
    expect(reloaded.doc.toString()).toBe("a\nX\nc\n")
    expect(undone(reloaded).doc.toString()).toBe(localText)
  })
})
