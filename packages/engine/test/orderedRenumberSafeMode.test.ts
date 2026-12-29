import { afterEach, describe, expect, it } from "vitest"
import { EditorView } from "@codemirror/view"
import { ChangeSet, EditorState, Transaction } from "@codemirror/state"
import { forceParsing } from "@codemirror/language"
import { history, undo } from "@codemirror/commands"
import { makeState } from "./helpers"
import { tableAt } from "../src/tables/navigate"
import {
  beginTableEdit,
  getTableEditSession,
  tableCellInputSpec,
} from "../src/tables/directEdit"
import {
  editorExtensions,
  editorPerformancePolicy,
  getPendingOrderedListNormalization,
  SAFE_PERFORMANCE_POLICY,
  STANDARD_PERFORMANCE_POLICY,
  setEditorPerformancePolicy,
  setSafeModeRendering,
} from "../src/index"
import {
  RENUMBER_SCAN_MARGIN_CHARS,
  dedupeMarkChanges,
  orderedRenumberChanges,
} from "../src/lists/ordered"


const LIST_A = "1. a\n3. b\n7. c"
const MID = "filler text\n\nmore filler text"
const LIST_B = "9. x\n2. y"
const B_START = LIST_A.length + 2 + MID.length + 2

describe("orderedRenumberChanges range limiting", () => {
  const doc = `${LIST_A}\n\n${MID}\n\n${LIST_B}`

  it("defaults to the whole tree when no range is given", () => {
    expect(orderedRenumberChanges(makeState(doc))).toEqual([
      { from: 5, to: 7, insert: "2." },
      { from: 10, to: 12, insert: "3." },
      { from: B_START + 5, to: B_START + 7, insert: "10." },
    ])
  })

  it("visits only lists intersecting the range", () => {
    expect(orderedRenumberChanges(makeState(doc), { from: 0, to: LIST_A.length - 1 })).toEqual([
      { from: 5, to: 7, insert: "2." },
      { from: 10, to: 12, insert: "3." },
    ])
    expect(orderedRenumberChanges(makeState(doc), { from: B_START, to: doc.length - 1 })).toEqual([
      { from: B_START + 5, to: B_START + 7, insert: "10." },
    ])
  })

  it("renumbers a straddling list completely, not partially", () => {
    expect(orderedRenumberChanges(makeState(doc), { from: 6, to: 8 })).toEqual([
      { from: 5, to: 7, insert: "2." },
      { from: 10, to: 12, insert: "3." },
    ])
  })

  it("returns nothing for a range without lists", () => {
    expect(orderedRenumberChanges(makeState(doc), {
      from: LIST_A.length + 2,
      to: B_START - 1,
    })).toEqual([])
  })
})

const STALE = "1. a\n3. b\n7. c"

function fillerDoc(lines: number) {
  return Array.from({ length: lines }, () => "x".repeat(199) + "0").join("\n")
}

function farListDoc() {
  const filler = fillerDoc(760)
  return { doc: `${filler}\n\n${STALE}`, listStart: filler.length + 2 }
}

function mount(doc: string) {
  const parent = document.createElement("div")
  document.body.appendChild(parent)
  const errors: unknown[] = []
  const view = new EditorView({
    state: EditorState.create({
      doc,
      selection: { anchor: 0 },
      extensions: [editorExtensions(), EditorView.exceptionSink.of(e => { errors.push(e) })],
    }),
    parent,
  })
  Object.defineProperty(view, "visibleRanges", {
    configurable: true,
    value: Object.freeze([{ from: 0, to: 30 }]),
  })
  return { view, errors, cleanup: () => { view.destroy(); parent.remove() } }
}

const tick = () => new Promise(r => setTimeout(r, 100))

const ORDERED_TABLE = "1. first\n\n   | A | B |\n   | --- | --- |\n   | 1 | 2 |\n\n2. second"
const ORDERED_TABLE_STALE = ORDERED_TABLE.replace("2. second", "7. second")
const TABLE_PROBE = ORDERED_TABLE.indexOf("| A | B |")

function mountDirectEdit(doc: string, freezeRenumber: boolean) {
  const parent = document.createElement("div")
  document.body.appendChild(parent)
  const errors: unknown[] = []
  const view = new EditorView({
    state: EditorState.create({
      doc,
      selection: { anchor: 0 },
      extensions: [
        editorExtensions(),
        history(),
        EditorView.exceptionSink.of(e => { errors.push(e) }),
      ],
    }),
    parent,
  })
  Object.defineProperty(view, "composing", { configurable: true, writable: true, value: freezeRenumber })
  return { view, errors, cleanup: () => { view.destroy(); parent.remove() } }
}

function release(view: EditorView) {
  Object.defineProperty(view, "composing", { configurable: true, writable: true, value: false })
}

function editOrderedTableCell(view: EditorView, value: string) {
  const table = tableAt(view.state, TABLE_PROBE)
  if (!table) throw new Error("expected a table inside the ordered list item")
  view.dispatch({
    effects: beginTableEdit({
      tableFrom: table.from,
      tableTo: table.to,
      row: 1,
      column: 1,
      source: table.source,
    }),
  })
  const spec = tableCellInputSpec(view.state, value, "typing")
  if (!spec) throw new Error("expected a table cell input spec")
  view.dispatch(view.state.update(spec, { annotations: Transaction.time.of(1_000) }))
}

describe("orderedRenumber safe-mode windowed scans", () => {
  afterEach(() => {
    setSafeModeRendering(false)
  })

  it("exports the scan margin constant", () => {
    expect(RENUMBER_SCAN_MARGIN_CHARS).toBe(100_000)
  })

  it("skips a stale list outside visible ± margin on entry and tree growth", async () => {
    setSafeModeRendering(true)
    const { doc } = farListDoc()
    const { view, errors, cleanup } = mount(doc)
    forceParsing(view, doc.length, 10000)
    await tick()
    expect(errors.map(String)).toEqual([])
    expect(view.state.doc.toString()).toBe(doc)
    expect(getPendingOrderedListNormalization(view.state)).toBeNull()
    cleanup()
  })

  it("renumbers a stale list inside visible ± margin and posts one notice", async () => {
    setSafeModeRendering(true)
    const filler = fillerDoc(250)
    const doc = `${filler}\n\n${STALE}`
    const { view, errors, cleanup } = mount(doc)
    forceParsing(view, doc.length, 10000)
    await tick()
    expect(errors.map(String)).toEqual([])
    expect(view.state.doc.toString()).toBe(`${filler}\n\n1. a\n2. b\n3. c`)
    expect(getPendingOrderedListNormalization(view.state)?.markerCount).toBe(2)
    cleanup()
  })

  it("renumbers a far stale list after a doc change within the margin of it", async () => {
    setSafeModeRendering(true)
    const { doc, listStart } = farListDoc()
    const { view, errors, cleanup } = mount(doc)
    forceParsing(view, doc.length, 10000)
    await tick()
    expect(view.state.doc.toString()).toBe(doc)
    view.dispatch({ changes: { from: listStart - 50_000, insert: "!" } })
    forceParsing(view, view.state.doc.length, 10000)
    await tick()
    expect(errors.map(String)).toEqual([])
    expect(view.state.doc.toString().endsWith("1. a\n2. b\n3. c")).toBe(true)
    expect(getPendingOrderedListNormalization(view.state)).toBeNull()
    cleanup()
  })

  it("does not renumber a far stale list after a doc change far from it", async () => {
    setSafeModeRendering(true)
    const { doc } = farListDoc()
    const { view, errors, cleanup } = mount(doc)
    forceParsing(view, doc.length, 10000)
    await tick()
    view.dispatch({ changes: { from: 1000, insert: "!" } })
    forceParsing(view, view.state.doc.length, 10000)
    await tick()
    expect(errors.map(String)).toEqual([])
    expect(view.state.doc.toString()).toBe(`${doc.slice(0, 1000)}!${doc.slice(1000)}`)
    expect(getPendingOrderedListNormalization(view.state)).toBeNull()
    cleanup()
  })

  it("scans the whole tree on entry and tree growth once safe mode is off", async () => {
    const { doc } = farListDoc()
    const { view, errors, cleanup } = mount(doc)
    forceParsing(view, doc.length, 10000)
    await tick()
    expect(errors.map(String)).toEqual([])
    expect(view.state.doc.toString().endsWith("1. a\n2. b\n3. c")).toBe(true)
    expect(getPendingOrderedListNormalization(view.state)?.markerCount).toBe(2)
    cleanup()
  })

  it("keeps an ordered-list table marker unchanged through the first direct edit", async () => {
    const { view, errors, cleanup } = mountDirectEdit(ORDERED_TABLE, false)
    forceParsing(view, ORDERED_TABLE.length, 10000)
    await tick()
    const original = view.state.doc.toString()
    expect(original).toBe(ORDERED_TABLE)
    editOrderedTableCell(view, "9")
    await tick()
    expect(errors.map(String)).toEqual([])
    expect(view.state.doc.toString()).toContain("2. second")
    expect(view.state.doc.toString()).toContain("   | 1 | 9 |")
    expect(undo(view)).toBe(true)
    expect(view.state.doc.toString()).toBe(original)
    cleanup()
  })

  it("keeps an ordered-list table marker unchanged in safe mode too", async () => {
    setSafeModeRendering(true)
    const { view, errors, cleanup } = mountDirectEdit(ORDERED_TABLE, false)
    forceParsing(view, ORDERED_TABLE.length, 10000)
    await tick()
    const original = view.state.doc.toString()
    expect(original).toBe(ORDERED_TABLE)
    editOrderedTableCell(view, "9")
    await tick()
    expect(errors.map(String)).toEqual([])
    expect(view.state.doc.toString()).toContain("2. second")
    expect(view.state.doc.toString()).toContain("   | 1 | 9 |")
    expect(undo(view)).toBe(true)
    expect(view.state.doc.toString()).toBe(original)
    cleanup()
  })

  it("leaves a stale ordered-list marker alone after a suppressed table edit", async () => {
    const { view, errors, cleanup } = mountDirectEdit(ORDERED_TABLE_STALE, true)
    forceParsing(view, ORDERED_TABLE_STALE.length, 10000)
    await tick()
    expect(view.state.doc.toString()).toBe(ORDERED_TABLE_STALE)
    release(view)
    editOrderedTableCell(view, "9")
    await tick()
    expect(errors.map(String)).toEqual([])
    expect(view.state.doc.toString()).toContain("7. second")
    expect(view.state.doc.toString()).toContain("   | 1 | 9 |")
    cleanup()
  })

  it("keeps a stale ordered-list marker unchanged when the table edit is undone", async () => {
    const { view, errors, cleanup } = mountDirectEdit(ORDERED_TABLE_STALE, true)
    forceParsing(view, ORDERED_TABLE_STALE.length, 10000)
    await tick()
    expect(view.state.doc.toString()).toBe(ORDERED_TABLE_STALE)
    release(view)
    editOrderedTableCell(view, "9")
    await tick()
    expect(view.state.doc.toString()).toContain("   | 1 | 9 |")
    expect(getTableEditSession(view.state)).not.toBeNull()
    expect(undo(view)).toBe(true)
    await tick()
    expect(errors.map(String)).toEqual([])
    expect(view.state.doc.toString()).toBe(ORDERED_TABLE_STALE)
    cleanup()
  })

  it("keeps a stale ordered-list marker unchanged when the table edit is undone in safe mode", async () => {
    setSafeModeRendering(true)
    const { view, errors, cleanup } = mountDirectEdit(ORDERED_TABLE_STALE, true)
    forceParsing(view, ORDERED_TABLE_STALE.length, 10000)
    await tick()
    expect(view.state.doc.toString()).toBe(ORDERED_TABLE_STALE)
    release(view)
    editOrderedTableCell(view, "9")
    await tick()
    expect(view.state.doc.toString()).toContain("   | 1 | 9 |")
    expect(getTableEditSession(view.state)).not.toBeNull()
    expect(undo(view)).toBe(true)
    await tick()
    expect(errors.map(String)).toEqual([])
    expect(view.state.doc.toString()).toBe(ORDERED_TABLE_STALE)
    cleanup()
  })

  it("renumbers the same stale marker after an ordinary document edit", async () => {
    const { view, errors, cleanup } = mountDirectEdit(ORDERED_TABLE_STALE, true)
    forceParsing(view, ORDERED_TABLE_STALE.length, 10000)
    await tick()
    expect(view.state.doc.toString()).toBe(ORDERED_TABLE_STALE)
    release(view)
    view.dispatch({ changes: { from: 8, insert: "x" }, annotations: Transaction.userEvent.of("input.type") })
    await tick()
    expect(errors.map(String)).toEqual([])
    expect(view.state.doc.toString()).toContain("2. second")
    cleanup()
  })

  it("deduplicates a list straddling two disjoint scan ranges", () => {
    const doc = "1. a\n3. b\n7. c"
    const state = makeState(doc)
    const left = orderedRenumberChanges(state, { from: 0, to: 2 })
    const right = orderedRenumberChanges(state, { from: 8, to: 13 })
    expect(left).toEqual([
      { from: 5, to: 7, insert: "2." },
      { from: 10, to: 12, insert: "3." },
    ])
    expect(right).toEqual(left)
    expect(dedupeMarkChanges([...left, ...right])).toEqual(left)
    const applied = state.update({ changes: ChangeSet.of(left, doc.length) }).state.doc.toString()
    expect(applied).toBe("1. a\n2. b\n3. c")
  })
})

describe("per-editor ordered renumber scan policy", () => {
  afterEach(() => {
    setSafeModeRendering(false)
  })

  it("scans the whole tree for a view whose local policy disables windowing", async () => {
    setSafeModeRendering(true)
    const { doc } = farListDoc()
    const windowed = mount(doc)
    const fullTree = mount(doc)
    setEditorPerformancePolicy(fullTree.view, STANDARD_PERFORMANCE_POLICY)
    expect(editorPerformancePolicy(fullTree.view.state)).toEqual(STANDARD_PERFORMANCE_POLICY)
    expect(editorPerformancePolicy(windowed.view.state)).toBeNull()
    forceParsing(windowed.view, doc.length, 10000)
    forceParsing(fullTree.view, doc.length, 10000)
    await tick()
    expect(windowed.errors.map(String)).toEqual([])
    expect(fullTree.errors.map(String)).toEqual([])
    expect(windowed.view.state.doc.toString()).toBe(doc)
    expect(windowed.view.state.doc.toString()).not.toContain("2. b")
    expect(fullTree.view.state.doc.toString().endsWith("1. a\n2. b\n3. c")).toBe(true)
    expect(getPendingOrderedListNormalization(fullTree.view.state)?.markerCount).toBe(2)
    windowed.cleanup()
    fullTree.cleanup()
  })

  it("windows scans for a view whose local policy enables windowing", async () => {
    const { doc } = farListDoc()
    const local = mount(doc)
    setEditorPerformancePolicy(local.view, SAFE_PERFORMANCE_POLICY)
    expect(editorPerformancePolicy(local.view.state)).toEqual(SAFE_PERFORMANCE_POLICY)
    const legacy = mount(doc)
    forceParsing(local.view, doc.length, 10000)
    forceParsing(legacy.view, doc.length, 10000)
    await tick()
    expect(local.errors.map(String)).toEqual([])
    expect(legacy.errors.map(String)).toEqual([])
    expect(local.view.state.doc.toString()).toBe(doc)
    expect(legacy.view.state.doc.toString().endsWith("1. a\n2. b\n3. c")).toBe(true)
    expect(getPendingOrderedListNormalization(local.view.state)).toBeNull()
    expect(getPendingOrderedListNormalization(legacy.view.state)?.markerCount).toBe(2)
    local.cleanup()
    legacy.cleanup()
  })
})
