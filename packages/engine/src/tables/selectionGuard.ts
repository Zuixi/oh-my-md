import { syntaxTree } from "@codemirror/language"
import { EditorState, Transaction, type ChangeSpec, type Extension } from "@codemirror/state"
import { EditorView } from "@codemirror/view"
import { isLivePreview } from "../modes/livePreview"
import { escapeTableCellValue } from "./edit"
import { tableDataFromNode, type TableData } from "./model"
import { isTableShownAsSource } from "./sourceReveal"

/**
 * Edits over a selection that partially intersects a *rendered* table.
 *
 * The rendered table paints a source-backed selection (`tableSelection.ts`), so a selection can
 * span several cells and the pipes between them (or start outside the table and end inside it).
 * Replacing that raw range would delete `|` delimiters and corrupt the table. The plan below
 * edits only cell text inside partially intersected tables (pipes and padding stay) while
 * leaving full-table covering selections (`Ctrl+A` + Delete, outside-to-outside drags) untouched
 * so whole tables can still be deleted normally.
 */

export interface TableSelectionEditPlan {
  readonly changes: readonly ChangeSpec[]
  /** Caret after the edit, in post-change document coordinates. */
  readonly caret: number
}

interface TouchedTable {
  readonly from: number
  readonly to: number
  readonly data: TableData
}

interface EditSegment {
  readonly from: number
  readonly to: number
  readonly inTable: boolean
}

const LINE_BREAK_RE = /\r?\n/g
const CELL_LINE_BREAK = "<br>"

function sanitizeCellInsert(value: string): string {
  return escapeTableCellValue(value).replace(LINE_BREAK_RE, CELL_LINE_BREAK)
}

/** Collect every rendered (non-source-revealed) table *partially* intersected by `[from, to)`. */
function partialRenderedTables(state: EditorState, from: number, to: number): TouchedTable[] {
  const tables: TouchedTable[] = []
  syntaxTree(state).iterate({
    from,
    to,
    enter: node => {
      if (node.name !== "Table") return
      if (node.to <= from || node.from >= to) return false
      // A selection that covers the entire table intends to replace/delete the whole table.
      if (from <= node.from && to >= node.to) return false
      if (isTableShownAsSource(state, node.from, node.to)) return false
      const data = tableDataFromNode(node.node, state)
      if (data) tables.push({ from: node.from, to: node.to, data })
      return false
    },
  })
  return tables
}

/** Plan for replacing `[from, to)` with `insert`, or `null` when the default edit is safe. */
export function planTableSelectionEdit(
  state: EditorState,
  from: number,
  to: number,
  insert: string,
  /** Also plan a selection inside one cell (typed input; cell-session commits must stay untouched). */
  singleCell = false,
): TableSelectionEditPlan | null {
  if (from >= to) return null
  const tables = partialRenderedTables(state, from, to)
  if (tables.length === 0) return null

  const segments: EditSegment[] = []
  let cursor = from
  for (const table of tables) {
    if (cursor < table.from) {
      segments.push({ from: cursor, to: table.from, inTable: false })
    }
    const tFrom = Math.max(from, table.from)
    const tTo = Math.min(to, table.to)
    let withinOneCell = false
    for (const row of [table.data.header, ...table.data.rows]) {
      for (const cell of row.cells) {
        if (!cell) continue
        const lead = cell.source.length - cell.source.trimStart().length
        const trail = cell.source.length - cell.source.trimEnd().length
        const contentFrom = table.from + cell.from + (lead === cell.source.length ? 0 : lead)
        const contentTo = table.from + cell.to - (lead === cell.source.length ? 0 : trail)
        if (tables.length === 1 && from >= table.from + cell.from && to <= table.from + cell.to) {
          withinOneCell = true
        }
        const start = Math.max(tFrom, contentFrom)
        const end = Math.min(tTo, contentTo)
        if (start < end) segments.push({ from: start, to: end, inTable: true })
      }
    }
    if (withinOneCell && !singleCell) return null
    cursor = Math.max(cursor, tTo)
  }
  if (cursor < to) {
    segments.push({ from: cursor, to, inTable: false })
  }

  if (segments.length === 0) return { changes: [], caret: from }
  const firstInsert = segments[0].inTable ? sanitizeCellInsert(insert) : insert
  const changes: ChangeSpec[] = segments.map((segment, index) => ({
    from: segment.from,
    to: segment.to,
    insert: index === 0 ? firstInsert : "",
  }))
  return { changes, caret: segments[0].from + firstInsert.length }
}

function beforeInputText(event: InputEvent): string | null {
  if (event.inputType === "insertText") return event.data ?? null
  if (event.inputType === "insertFromPaste") {
    return event.dataTransfer?.getData("text/plain") ?? event.data ?? null
  }
  return null
}

/** Rewrites a destructive user edit over a rendered-table selection into the plan above. */
export const tableSelectionGuard: Extension = [
  EditorState.transactionFilter.of(tr => {
    if (!tr.docChanged || !(tr.isUserEvent("input") || tr.isUserEvent("delete"))) return tr
    if (tr.annotation(Transaction.remote)) return tr
    const state = tr.startState
    if (!state.field(isLivePreview, false)) return tr
    let range: { from: number; to: number; insert: string } | null = null
    let count = 0
    tr.changes.iterChanges((from, to, _fromB, _toB, inserted) => {
      count++
      range = { from, to, insert: inserted.toString() }
    })
    if (count !== 1 || !range) return tr
    const { from, to, insert } = range as { from: number; to: number; insert: string }
    const plan = planTableSelectionEdit(state, from, to, insert)
    if (!plan) return tr
    return {
      changes: plan.changes,
      selection: { anchor: plan.caret },
      userEvent: tr.isUserEvent("delete") ? "delete" : "input",
      effects: tr.effects,
      scrollIntoView: true,
    }
  }),
  // Typing or pasting over a painted selection inside the (non-editable) widget never reaches
  // the document natively: the browser inserts at the nearest editable position instead (the
  // blank line after the table). Route the text through the same plan so it replaces the range.
  EditorView.domEventHandlers({
    beforeinput(event, view) {
      const selection = view.state.selection.main
      if (selection.empty) return false
      const text = beforeInputText(event)
      if (!text) return false
      if (!view.state.field(isLivePreview, false)) return false
      const plan = planTableSelectionEdit(view.state, selection.from, selection.to, text, true)
      if (!plan) return false
      event.preventDefault()
      view.dispatch({
        changes: plan.changes,
        selection: { anchor: plan.caret },
        userEvent: event.inputType === "insertFromPaste" ? "input.paste" : "input.type",
        scrollIntoView: true,
      })
      return true
    },
  }),
]
