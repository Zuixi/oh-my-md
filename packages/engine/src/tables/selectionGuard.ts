import { isolateHistory } from "@codemirror/commands"
import { syntaxTree } from "@codemirror/language"
import {
  Annotation,
  EditorSelection,
  EditorState,
  Transaction,
  type ChangeSpec,
  type Extension,
} from "@codemirror/state"
import { EditorView } from "@codemirror/view"
import { isLivePreview } from "../modes/livePreview"
import { suppressOrderedRenumberForTableEdit } from "./directEdit"
import {
  ensurePipelessBoundaryPipes,
  escapeTableCellValue,
  type PipelessCellEdit,
  type TableSourceChange,
} from "./edit"
import { tableDataFromNode, type TableCellData, type TableData, type TableRowData } from "./model"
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

interface PlannedRowEntry {
  readonly kind: "row"
  readonly tableFrom: number
  readonly row: TableRowData
  readonly cells: readonly {
    readonly column: number
    readonly cell: TableCellData
    readonly start: number
    readonly end: number
  }[]
}

interface PlannedProseEntry {
  readonly kind: "prose"
  readonly from: number
  readonly to: number
}

type PlannedEntry = PlannedProseEntry | PlannedRowEntry

const LINE_BREAK_RE = /\r?\n/g
const CELL_LINE_BREAK = "<br>"

function sanitizeCellInsert(value: string): string {
  return escapeTableCellValue(value).replace(LINE_BREAK_RE, CELL_LINE_BREAK)
}

/** Collect every rendered (non-source-revealed) table *partially* intersected by `[from, to]`. */
function partialRenderedTables(state: EditorState, from: number, to: number): TouchedTable[] {
  const tables: TouchedTable[] = []
  syntaxTree(state).iterate({
    from,
    to,
    enter: node => {
      if (node.name !== "Table") return
      if (from === to ? (from <= node.from || from >= node.to) : (node.to <= from || node.from >= to)) {
        return false
      }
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
  if (from > to) return null
  if (from === to && (!singleCell || insert.length === 0)) return null
  const tables = partialRenderedTables(state, from, to)
  if (tables.length === 0) return null

  const entries: PlannedEntry[] = []
  let cursor = from
  for (const table of tables) {
    if (cursor < table.from) {
      entries.push({ kind: "prose", from: cursor, to: table.from })
    }
    const tFrom = Math.max(from, table.from)
    const tTo = Math.min(to, table.to)
    let withinOneCell = false
    for (const row of [table.data.header, ...table.data.rows]) {
      const rowCells: { column: number; cell: TableCellData; start: number; end: number }[] = []
      for (let column = 0; column < row.cells.length; column++) {
        const cell = row.cells[column]
        if (!cell) continue
        const absCellFrom = table.from + cell.from
        const absCellTo = table.from + cell.to
        if (tables.length === 1 && from >= absCellFrom && to <= absCellTo) {
          withinOneCell = true
        }
        if (from === to) {
          if (from >= absCellFrom && from <= absCellTo) {
            rowCells.push({ column, cell, start: from, end: from })
          }
          continue
        }
        const lead = cell.source.length - cell.source.trimStart().length
        const trail = cell.source.length - cell.source.trimEnd().length
        const contentFrom = absCellFrom + (lead === cell.source.length ? 0 : lead)
        const contentTo = absCellTo - (lead === cell.source.length ? 0 : trail)
        const start = Math.max(tFrom, contentFrom)
        const end = Math.min(tTo, contentTo)
        if (start < end) rowCells.push({ column, cell, start, end })
      }
      if (rowCells.length > 0) {
        entries.push({ kind: "row", tableFrom: table.from, row, cells: rowCells })
      }
    }
    if (withinOneCell && !singleCell) return null
    cursor = Math.max(cursor, tTo)
  }
  if (cursor < to) {
    entries.push({ kind: "prose", from: cursor, to })
  }

  if (entries.length === 0) return { changes: [], caret: from }
  const changes: TableSourceChange[] = []
  let placedInsert = false
  let caret = from
  for (const entry of entries) {
    if (entry.kind === "prose") {
      const text = placedInsert ? "" : insert
      if (!placedInsert) {
        placedInsert = true
        caret = entry.from + text.length
      }
      changes.push({ from: entry.from, to: entry.to, insert: text })
      continue
    }
    const rowHasFirst = !placedInsert
    let firstRowInsertLen = 0
    const rowEdits: PipelessCellEdit[] = entry.cells.map(({ column, cell, start, end }) => {
      const isFirst = !placedInsert
      const segInsert = isFirst ? sanitizeCellInsert(insert) : ""
      if (isFirst) {
        placedInsert = true
        firstRowInsertLen = segInsert.length
      }
      const relStart = start - (entry.tableFrom + cell.from)
      const relEnd = end - (entry.tableFrom + cell.from)
      const remaining = cell.source.slice(0, relStart) + segInsert + cell.source.slice(relEnd)
      return {
        column,
        from: start,
        to: end,
        insert: segInsert,
        leavesEmpty: remaining.trim().length === 0,
      }
    })
    const { changes: rowChanges, leadingPrefixLength } = ensurePipelessBoundaryPipes(
      entry.row,
      rowEdits,
      entry.tableFrom,
    )
    if (rowHasFirst && rowChanges.length > 0) {
      caret = rowChanges[0].from + leadingPrefixLength + firstRowInsertLen
    }
    changes.push(...rowChanges)
  }
  return { changes, caret }
}

function changeListDelta(changes: readonly ChangeSpec[]): number {
  let delta = 0
  for (const spec of changes) {
    const change = spec as TableSourceChange
    delta += change.insert.length - (change.to - change.from)
  }
  return delta
}

function beforeInputText(event: InputEvent): string | null {
  if (event.inputType === "insertText") return event.data ?? null
  if (event.inputType === "insertFromPaste") {
    return event.dataTransfer?.getData("text/plain") ?? event.data ?? null
  }
  return null
}

function carriedAnnotations(tr: Transaction): readonly Annotation<unknown>[] {
  const annotations: Annotation<unknown>[] = []
  const time = tr.annotation(Transaction.time)
  if (time !== undefined) annotations.push(Transaction.time.of(time))
  const addToHistory = tr.annotation(Transaction.addToHistory)
  if (addToHistory !== undefined) annotations.push(Transaction.addToHistory.of(addToHistory))
  const isolated = tr.annotation(isolateHistory)
  if (isolated !== undefined) annotations.push(isolateHistory.of(isolated))
  return annotations
}

function carriedUserEvent(tr: Transaction): string {
  return tr.annotation(Transaction.userEvent) ?? (tr.isUserEvent("delete") ? "delete" : "input")
}

const tableSelectionPlanned = Annotation.define<boolean>()

/** Rewrites a destructive user edit over a rendered-table selection into the plan above. */
export const tableSelectionGuard: Extension = [
  EditorState.transactionFilter.of(tr => {
    if (!tr.docChanged || !(tr.isUserEvent("input") || tr.isUserEvent("delete"))) return tr
    if (tr.annotation(Transaction.remote)) return tr
    if (tr.annotation(suppressOrderedRenumberForTableEdit)) return tr
    if (tr.annotation(tableSelectionPlanned)) return tr
    const state = tr.startState
    if (!state.field(isLivePreview, false)) return tr
    const rawChanges: Array<{ from: number; to: number; insert: string }> = []
    tr.changes.iterChanges((from, to, _fromB, _toB, inserted) => {
      rawChanges.push({ from, to, insert: inserted.toString() })
    })
    if (rawChanges.length === 0) return tr
    const userEvent = carriedUserEvent(tr)
    const annotations = carriedAnnotations(tr)
    if (rawChanges.length === 1) {
      const { from, to, insert } = rawChanges[0]
      const plan = planTableSelectionEdit(state, from, to, insert)
      if (!plan) return tr
      return {
        changes: plan.changes,
        selection: { anchor: plan.caret },
        userEvent,
        annotations,
        effects: tr.effects,
        scrollIntoView: true,
      }
    }

    const plans = rawChanges.map(rc => planTableSelectionEdit(state, rc.from, rc.to, rc.insert, true))
    if (!plans.some(plan => plan !== null)) return tr

    const combinedChanges: ChangeSpec[] = []
    const carets: number[] = []
    let runningDelta = 0
    for (let index = 0; index < rawChanges.length; index++) {
      const rc = rawChanges[index]
      const plan = plans[index]
      if (plan) {
        combinedChanges.push(...plan.changes)
        carets.push(plan.caret + runningDelta)
        runningDelta += changeListDelta(plan.changes)
      } else {
        combinedChanges.push({ from: rc.from, to: rc.to, insert: rc.insert })
        carets.push(rc.from + rc.insert.length + runningDelta)
        runningDelta += rc.insert.length - (rc.to - rc.from)
      }
    }
    const ranges = carets.map(pos => EditorSelection.cursor(pos))
    const mainIndex = Math.min(state.selection.mainIndex, ranges.length - 1)
    return {
      changes: combinedChanges,
      selection: EditorSelection.create(ranges, mainIndex),
      userEvent,
      annotations,
      effects: tr.effects,
      scrollIntoView: true,
    }
  }),
  // Typing or pasting over a painted selection inside the (non-editable) widget never reaches
  // the document natively: the browser inserts at the nearest editable position instead (the
  // blank line after the table). Route the text through the same plan so it replaces the range.
  EditorView.domEventHandlers({
    beforeinput(event, view) {
      if (view.state.readOnly) return false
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
        annotations: tableSelectionPlanned.of(true),
        scrollIntoView: true,
      })
      return true
    },
  }),
]
