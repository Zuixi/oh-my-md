import { defaultKeymap } from "@codemirror/commands"
import { ensureSyntaxTree, forceParsing, syntaxTree } from "@codemirror/language"
import { EditorState } from "@codemirror/state"
import { EditorView, keymap } from "@codemirror/view"
import { describe, expect, it } from "vitest"
import { editorExtensions } from "../src"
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
        editorExtensions({ experimentalTableDirectEdit: true, ...options }),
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

async function waitForTable(view: EditorView, timeout = 1000): Promise<HTMLElement | null> {
  const started = Date.now()
  while (Date.now() - started < timeout) {
    const table = view.dom.querySelector<HTMLElement>(".omd-table")
    if (table) return table
    await new Promise(resolve => setTimeout(resolve, 5))
  }
  return null
}

describe("authoring a GFM table in live preview", () => {
  it("keeps typed table lines as source until the caret leaves, then renders the completed table", async () => {
    const { view, errors, cleanup } = mountLive()
    try {
      typeChars(view, TYPED)
      expect(view.state.doc.toString()).toBe(TYPED)
      expect(syntaxTree(view.state).resolveInner(TYPED.length, -1).name).not.toBe("Document")
      expect(view.dom.querySelector(".omd-table")).toBeNull()
      expect(
        view.state.field(livePreviewField).specs.some(spec => spec.tag === "widget:block:table"),
      ).toBe(false)

      await nextFrames()
      expect(view.dom.querySelector(".omd-table-cell-input")).toBeNull()
      expect(getTableEditSession(view.state)).toBeNull()

      pressEnter(view)
      expect(view.state.doc.toString()).toBe(`${TYPED}\n`)
      expect(view.dom.querySelector(".omd-table")).toBeNull()

      typeChars(view, "a|b")
      expect(view.state.doc.toString()).toBe(`${TYPED}\na|b`)
      expect(view.dom.querySelector(".omd-table")).toBeNull()
      expect(view.dom.querySelector(".omd-table-cell-input")).toBeNull()
      expect(
        view.state.field(livePreviewField).specs.some(spec => spec.tag === "widget:block:table"),
      ).toBe(false)
      expect(errors).toEqual([])
    } finally {
      cleanup()
    }
  })

  it("renders the completed table with the exact typed header once the caret leaves", async () => {
    const { view, errors, cleanup } = mountLive(PREFIX)
    try {
      typeChars(view, TYPED)
      pressEnter(view)
      typeChars(view, "a|b")
      expect(view.state.doc.toString()).toBe(`${PREFIX}${TYPED}\na|b`)
      expect(view.dom.querySelector(".omd-table")).toBeNull()

      view.dispatch({ selection: { anchor: 0 } })
      drainPendingLiveBuild(view)

      const table = await waitForTable(view)
      expect(table).toBeTruthy()
      const header = [...table!.querySelectorAll(".omd-table thead th")].map(th => th.textContent)
      expect(header).toEqual(["head1", "head2-"])
      const rows = [...table!.querySelectorAll(".omd-table tbody tr")]
      expect(rows).toHaveLength(1)
      const cells = [...rows[0].querySelectorAll("td")].map(td => td.textContent)
      expect(cells).toEqual(["a", "b"])
      expect(view.state.doc.toString()).toBe(`${PREFIX}${TYPED}\na|b`)
      expect(errors).toEqual([])
    } finally {
      cleanup()
    }
  })

  it("drops the source lines when the caret leaves from the blank line below the table", async () => {
    const { view, errors, cleanup } = mountLive(PREFIX)
    try {
      typeChars(view, TYPED)
      pressEnter(view)
      // Caret sits on the blank line below the header-only table (still source).
      expect(view.dom.querySelector(".omd-table-src-head")).not.toBeNull()
      expect(view.dom.querySelector(".omd-table")).toBeNull()

      // Selection-only jump away touches neither endpoint inside the table node.
      view.dispatch({ selection: { anchor: 0 } })
      drainPendingLiveBuild(view)

      expect(view.state.field(tableSourceRevealed)).toBeNull()
      expect(await waitForTable(view)).not.toBeNull()
      expect(view.dom.querySelector(".omd-table-src-head")).toBeNull()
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

  it("keeps Enter cell-below/exit behavior on an explicitly revealed table", () => {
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

  it("keeps an authored table in source when the parser catches up asynchronously", () => {
    // A document too large for CodeMirror's synchronous parse budget leaves the edited
    // region outside the tree; the Table node only appears in a later parse-completion
    // transaction that has no document change of its own.
    const prefix = "intro\n\n" + "a\n".repeat(4000)
    let state = EditorState.create({
      doc: prefix,
      selection: { anchor: prefix.length },
      extensions: [editorExtensions({ experimentalTableDirectEdit: true })],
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
})
