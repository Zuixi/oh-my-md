import { defaultKeymap } from "@codemirror/commands"
import { ensureSyntaxTree, forceParsing, syntaxTree } from "@codemirror/language"
import { EditorState } from "@codemirror/state"
import { EditorView, keymap } from "@codemirror/view"
import { describe, expect, it } from "vitest"
import { editorExtensions, setLivePreview } from "../src"
import { drainPendingLiveBuild, livePreviewField } from "../src/decorations/build"
import { getTableEditSession } from "../src/tables/directEdit"
import { tableNextRowSpec } from "../src/format/tableKeymap"
import { isTableSourceRevealed, revealTableSource, tableSourceRevealed } from "../src/tables/sourceReveal"

const TYPED = "head1|head2-|\n|---|-"
const PREFIX = "intro\n\n"

function mountLive(doc = "", options?: Parameters<typeof editorExtensions>[0]) {
  const parent = document.createElement("div")
  document.body.appendChild(parent)
  const errors: unknown[] = []
  const view = new EditorView({
    state: EditorState.create({
      doc,
      selection: { anchor: doc.length },
      extensions: [
        keymap.of(defaultKeymap),
        editorExtensions(options),
        EditorView.exceptionSink.of(err => errors.push(err)),
      ],
    }),
    parent,
  })
  forceParsing(view, view.state.doc.length, 10_000)
  drainPendingLiveBuild(view)
  return {
    view,
    errors,
    cleanup: () => {
      view.destroy()
      parent.remove()
    },
  }
}

function typeChars(view: EditorView, text: string) {
  for (const ch of text) {
    const head = view.state.selection.main.head
    view.dispatch({
      changes: { from: head, insert: ch },
      selection: { anchor: head + ch.length },
      userEvent: "input.type",
    })
  }
  forceParsing(view, view.state.doc.length, 10_000)
  drainPendingLiveBuild(view)
}

async function nextFrames(count = 4) {
  for (let i = 0; i < count; i++) {
    await new Promise(resolve => requestAnimationFrame(() => resolve(undefined)))
  }
}

function pressEnter(view: EditorView) {
  const event = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })
  view.contentDOM.dispatchEvent(event)
  forceParsing(view, view.state.doc.length, 10_000)
  drainPendingLiveBuild(view)
  return event
}

describe("authoring a GFM table in live preview", () => {
  it("keeps mid-delimiter typing in source, then immediately renders the HTML table on Enter and opens cell (1, 0)", async () => {
    const { view, errors, cleanup } = mountLive()
    try {
      typeChars(view, TYPED)
      expect(view.state.doc.toString()).toBe(TYPED)
      expect(syntaxTree(view.state).resolveInner(TYPED.length, -1).name).not.toBe("Document")
      expect(view.dom.querySelector(".omd-table")).toBeNull()

      await nextFrames()
      expect(view.dom.querySelector(".omd-table-cell-input")).toBeNull()
      expect(getTableEditSession(view.state)).toBeNull()

      pressEnter(view)
      expect(view.state.doc.toString()).toBe(`${TYPED}\n|  |  |`)
      expect(isTableSourceRevealed(view.state)).toBe(false)
      expect(view.dom.querySelector(".omd-table table")).not.toBeNull()
      expect(view.dom.querySelector(".omd-table-src")).toBeNull()

      await nextFrames()
      expect(getTableEditSession(view.state)?.target).toMatchObject({ row: 1, column: 0 })
      expect(view.dom.querySelector(".omd-table-cell-input")).not.toBeNull()
      expect(errors).toEqual([])
    } finally {
      cleanup()
    }
  })

  it("renders the table immediately as soon as the caret moves onto the blank line below", () => {
    const { view, errors, cleanup } = mountLive(PREFIX)
    try {
      typeChars(view, "|fdafds|fdasfs|\n|---|---|\n")
      forceParsing(view, view.state.doc.length, 10_000)
      drainPendingLiveBuild(view)
      expect(view.state.field(tableSourceRevealed)).toBeNull()
      expect(view.dom.querySelector(".omd-table table")).not.toBeNull()
      expect(view.dom.querySelector(".omd-table-src")).toBeNull()
      const header = [...view.dom.querySelectorAll(".omd-table thead th")].map(th => th.textContent)
      expect(header).toEqual(["fdafds", "fdasfs"])
      expect(errors).toEqual([])
    } finally {
      cleanup()
    }
  })

  it("clears any stale source reveal when toggling from Source mode back to Live Preview", () => {
    const { view, errors, cleanup } = mountLive()
    try {
      view.dispatch(setLivePreview(false))
      typeChars(view, "|fdafds|fdasfs|\n|---|---|\n|fs1|fdfdd3|")
      view.dispatch(setLivePreview(true))
      drainPendingLiveBuild(view)
      expect(isTableSourceRevealed(view.state)).toBe(false)
      expect(view.dom.querySelector(".omd-table table")).not.toBeNull()
      expect(view.dom.querySelector(".omd-table-src")).toBeNull()
      expect(errors).toEqual([])
    } finally {
      cleanup()
    }
  })

  it("mounts the widget immediately when a complete table is pasted or dropped", () => {
    for (const userEvent of ["input.paste", "input.drop"] as const) {
      const { view, errors, cleanup } = mountLive()
      try {
        view.dispatch({
          changes: { from: 0, insert: TYPED },
          selection: { anchor: TYPED.length },
          userEvent,
        })
        forceParsing(view, view.state.doc.length, 10_000)
        drainPendingLiveBuild(view)
        expect(isTableSourceRevealed(view.state)).toBe(false)
        expect(view.dom.querySelector(".omd-table")).not.toBeNull()
        expect(errors).toEqual([])
      } finally {
        cleanup()
      }
    }
  })

  it("keeps Enter row navigation/append on an explicitly revealed table", () => {
    const tableDoc = "| A | B |\n| --- | --- |\n| a | b |"
    const { view, errors, cleanup } = mountLive(tableDoc)
    try {
      const inside = tableDoc.indexOf("| A") + 2
      view.dispatch({
        selection: { anchor: inside },
        effects: revealTableSource.of(null),
      })
      drainPendingLiveBuild(view)
      expect(view.state.field(tableSourceRevealed)?.reason).toBe("explicit")
      expect(tableNextRowSpec(view.state)).not.toBeNull()
      expect(errors).toEqual([])
    } finally {
      cleanup()
    }
  })

  it("renders a pre-existing header-only table as a widget when opened", () => {
    const { view, errors, cleanup } = mountLive(TYPED)
    try {
      const specs = view.state.field(livePreviewField).specs
      expect(specs.some(spec => spec.tag === "widget:block:table")).toBe(true)
      expect(specs.some(spec => spec.tag === "line:omd-table-src")).toBe(false)
      expect(view.dom.querySelector(".omd-table")).toBeTruthy()
      expect(errors).toEqual([])
    } finally {
      cleanup()
    }
  })

  it("keeps mid-delimiter typing in source when the parser catches up asynchronously", () => {
    const prefix = "intro\n\n" + "a\n".repeat(4000)
    let state = EditorState.create({
      doc: prefix,
      selection: { anchor: prefix.length },
      extensions: [editorExtensions()],
    })
    for (const ch of TYPED) {
      const head = state.selection.main.head
      state = state.update({
        changes: { from: head, insert: ch },
        selection: { anchor: head + 1 },
        userEvent: "input.type",
      }).state
    }
    expect(isTableSourceRevealed(state)).toBe(false)
    expect(ensureSyntaxTree(state, state.doc.length, 10_000)).toBeTruthy()
    const completed = state.update({}).state
    expect(isTableSourceRevealed(completed)).toBe(true)
    const range = completed.field(tableSourceRevealed)
    expect(range).not.toBeNull()
    expect(completed.doc.sliceString(range!.from, range!.to)).toBe(TYPED)
  })

  it("never flips an existing rendered table into source when deleting adjacent blank lines", () => {
    const doc = "intro\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n"
    const { view, errors, cleanup } = mountLive(doc)
    try {
      expect(view.dom.querySelector(".omd-table table")).not.toBeNull()
      const endPos = view.state.doc.length
      view.dispatch({
        changes: { from: endPos - 1, to: endPos, insert: "" },
        selection: { anchor: endPos - 1 },
        userEvent: "delete.backward",
      })
      forceParsing(view, view.state.doc.length, 10_000)
      drainPendingLiveBuild(view)
      expect(isTableSourceRevealed(view.state)).toBe(false)
      expect(view.dom.querySelector(".omd-table table")).not.toBeNull()
      expect(view.dom.querySelector(".omd-table-src")).toBeNull()
      expect(errors).toEqual([])
    } finally {
      cleanup()
    }
  })

  it("keeps authored source view when completing a new delimiter row by deleting a typo", () => {
    const draft = "| A | B |\n| --- | ---x |"
    const { view, errors, cleanup } = mountLive()
    try {
      typeChars(view, draft)
      expect(isTableSourceRevealed(view.state)).toBe(false)
      const typoAt = draft.indexOf("x")
      view.dispatch({
        changes: { from: typoAt, to: typoAt + 1, insert: "" },
        selection: { anchor: typoAt },
        userEvent: "delete.backward",
      })
      forceParsing(view, view.state.doc.length, 10_000)
      drainPendingLiveBuild(view)
      expect(view.state.field(tableSourceRevealed)?.reason).toBe("authored")
      expect(view.dom.querySelector(".omd-table")).toBeNull()
      expect(view.dom.querySelectorAll(".omd-table-src").length).toBeGreaterThan(0)
      expect(errors).toEqual([])
    } finally {
      cleanup()
    }
  })

  it("clears source reveal instead of transferring it to an adjacent table when deleting the revealed table", () => {
    const first = "| A | B |\n| --- | --- |\n| 1 | 2 |"
    const second = "| C | D |\n| --- | --- |\n| 3 | 4 |"
    const doc = `${first}\n\n${second}`
    const { view, errors, cleanup } = mountLive(doc)
    try {
      view.dispatch({
        selection: { anchor: 2 },
        effects: revealTableSource.of(null),
      })
      drainPendingLiveBuild(view)
      expect(isTableSourceRevealed(view.state)).toBe(true)

      view.dispatch({
        changes: { from: 0, to: first.length + 2, insert: "" },
        selection: { anchor: 0 },
        userEvent: "delete.selection",
      })
      forceParsing(view, view.state.doc.length, 10_000)
      drainPendingLiveBuild(view)
      expect(isTableSourceRevealed(view.state)).toBe(false)
      expect(view.dom.querySelector(".omd-table table")).not.toBeNull()
      expect(errors).toEqual([])
    } finally {
      cleanup()
    }
  })
})
