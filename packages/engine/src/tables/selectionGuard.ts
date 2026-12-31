import { isolateHistory } from "@codemirror/commands"
import { syntaxTree, syntaxTreeAvailable } from "@codemirror/language"
import type { SyntaxNode } from "@lezer/common"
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
  sanitizeTableCellInsert,
  trimmedCellLeadingOffset,
  type PipelessCellEdit,
  type TableSourceChange,
} from "./edit"
import { tableDataFromNode, tableRowAt, type TableCellData, type TableData, type TableRowData } from "./model"
import { cellAt, renderedGfmTableWrap } from "./navigate"
import { planSourceTableCellPaste } from "./sourcePasteGuard"
import { isTableShownAsSource } from "./sourceReveal"

export interface TableSelectionEditPlan {
  readonly changes: readonly ChangeSpec[]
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

function isOnHeaderOrBodyRow(table: TouchedTable, pos: number): boolean {
  for (const row of [table.data.header, ...table.data.rows]) {
    const lineFrom = table.from + row.lineFrom
    const lineTo = table.from + row.lineTo
    if (pos >= lineFrom && pos <= lineTo) return true
  }
  return false
}

function partialRenderedTables(state: EditorState, from: number, to: number): TouchedTable[] {
  const tables: TouchedTable[] = []
  syntaxTree(state).iterate({
    from,
    to,
    enter: node => {
      if (node.name !== "Table") return
      if (from === to ? (from < node.from || from >= node.to) : (node.to <= from || node.from >= to)) {
        return false
      }
      if (from <= node.from && to >= node.to) return false
      if (isTableShownAsSource(state, node.from, node.to)) return false
      const data = tableDataFromNode(node.node, state)
      if (!data) return false
      if (from === to && from === node.from && data.header.leadingPipe) return false
      tables.push({ from: node.from, to: node.to, data })
      return false
    },
  })
  return tables
}

export function planTableSelectionEdit(
  state: EditorState,
  from: number,
  to: number,
  insert: string,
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
        const lead = trimmedCellLeadingOffset(cell.source)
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

  if (entries.length === 0) {
    if (insert.length === 0) return { changes: [], caret: from }
    if (!tables.some(table => isOnHeaderOrBodyRow(table, from))) {
      return { changes: [], caret: from }
    }
    const hit = cellAt(state, from)
    if (!hit) return { changes: [], caret: from }
    const row = tableRowAt(hit.table.data, hit.slot.row)
    const cell = row?.cells[hit.slot.col] ?? null
    if (!row || !cell) return { changes: [], caret: from }
    const absCellFrom = hit.table.from + cell.from
    const absCellTo = hit.table.from + cell.to
    const lead = trimmedCellLeadingOffset(cell.source)
    const trail = cell.source.length - cell.source.trimEnd().length
    const contentFrom = absCellFrom + (lead === cell.source.length ? 0 : lead)
    const contentTo = absCellTo - (lead === cell.source.length ? 0 : trail)
    const targetPos = Math.min(Math.max(from, contentFrom), contentTo)
    const segInsert = sanitizeTableCellInsert(insert)
    const { changes: rowChanges, leadingPrefixLength } = ensurePipelessBoundaryPipes(
      row,
      [{
        column: hit.slot.col,
        from: targetPos,
        to: targetPos,
        insert: segInsert,
        leavesEmpty: `${cell.source}${segInsert}`.trim().length === 0,
      }],
      hit.table.from,
    )
    return {
      changes: rowChanges,
      caret: targetPos + leadingPrefixLength + segInsert.length,
    }
  }
  const changes: TableSourceChange[] = []
  let placedInsert = false
  let caret = from
  for (let index = 0; index < entries.length; index++) {
    const entry = entries[index]
    if (entry.kind === "prose") {
      const text = placedInsert ? "" : insert
      if (!placedInsert) {
        placedInsert = true
        caret = entry.from + text.length
      }
      const nextEntry = entries[index + 1]
      let suffix = ""
      if (text.length > 0 && nextEntry?.kind === "row" && nextEntry.tableFrom === entry.to) {
        const tableLineFrom = state.doc.lineAt(entry.to).from
        const prefix = entry.from <= tableLineFrom ? state.doc.sliceString(tableLineFrom, entry.to) : ""
        const sep = text.endsWith("\n\n") ? "" : text.endsWith("\n") ? "\n" : "\n\n"
        suffix = `${sep}${prefix}`
      }
      changes.push({ from: entry.from, to: entry.to, insert: `${text}${suffix}` })
      continue
    }
    const rowHasFirst = !placedInsert
    let firstRowInsertLen = 0
    const rowEdits: PipelessCellEdit[] = entry.cells.map(({ column, cell, start, end }) => {
      const isFirst = !placedInsert
      const segInsert = isFirst ? sanitizeTableCellInsert(insert) : ""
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

const CLICK_DRIFT_PX = 4
const tableSelectionPlanned = Annotation.define<boolean>()
const pointerDownCoords = new WeakMap<EditorView, { readonly x: number; readonly y: number }>()

function isClickBelowRenderedTable(view: EditorView, tableFrom: number, clientY: number): boolean {
  const wrap = renderedGfmTableWrap(view, tableFrom)
  if (!wrap) return false
  const rect = wrap.getBoundingClientRect()
  return rect.height > 0 && clientY >= rect.bottom - 1
}

function renderedTableEndingBefore(state: EditorState, pos: number): SyntaxNode | null {
  if (pos <= 0 || pos > state.doc.length) return null
  const probe = state.doc.sliceString(pos - 1, pos) === "\n" ? pos - 1 : pos
  if (probe <= 0 || !syntaxTreeAvailable(state, probe)) return null
  let node: SyntaxNode | null = syntaxTree(state).resolveInner(probe, -1)
  while (node && node.name !== "Table") node = node.parent
  if (!node || node.to !== probe) return null
  if (isTableShownAsSource(state, node.from, node.to)) return null
  return node
}

export function planPostRenderedTableInsert(
  state: EditorState,
  from: number,
  to: number,
  insert: string,
): TableSelectionEditPlan | null {
  if (from > to || insert.length === 0) return null
  const table = renderedTableEndingBefore(state, from)
  if (!table || from < table.to) return null
  let prefix = ""
  if (from === table.to) {
    if (insert.startsWith("\n\n")) return null
    prefix = insert.startsWith("\n") ? "\n" : "\n\n"
  } else if (from === table.to + 1) {
    if (insert.startsWith("\n")) return null
    prefix = "\n"
  } else {
    return null
  }
  const text = `${prefix}${insert}`
  return {
    changes: [{ from, to, insert: text }],
    caret: from + text.length,
  }
}

function planGuardedChange(
  state: EditorState,
  from: number,
  to: number,
  insert: string,
  livePreview: boolean,
  isInput: boolean,
  isPasteOrDrop: boolean,
  guardSingleCell: boolean,
): TableSelectionEditPlan | null {
  if (!livePreview) {
    return isPasteOrDrop ? planSourceTableCellPaste(state, from, to, insert) : null
  }
  const renderedPlan = planTableSelectionEdit(state, from, to, insert, guardSingleCell)
  if (renderedPlan) return renderedPlan
  if (isPasteOrDrop) {
    const sourcePlan = planSourceTableCellPaste(state, from, to, insert)
    if (sourcePlan) return sourcePlan
  }
  return isInput ? planPostRenderedTableInsert(state, from, to, insert) : null
}

export const tableSelectionGuard: Extension = [
  EditorState.transactionFilter.of(tr => {
    const isPasteOrDrop =
      tr.isUserEvent("input.paste")
      || tr.isUserEvent("input.drop")
      || tr.isUserEvent("move.drop")
    if (!tr.docChanged || !(tr.isUserEvent("input") || tr.isUserEvent("delete") || isPasteOrDrop)) {
      return tr
    }
    if (
      tr.isUserEvent("input.format")
      || tr.isUserEvent("input.image")
      || tr.isUserEvent("input.complete")
    ) {
      return tr
    }
    if (tr.annotation(Transaction.remote)) return tr
    if (tr.annotation(suppressOrderedRenumberForTableEdit)) return tr
    if (tr.annotation(tableSelectionPlanned)) return tr
    const state = tr.startState
    const livePreview = Boolean(state.field(isLivePreview, false))
    if (!livePreview && !isPasteOrDrop) return tr
    const rawChanges: Array<{ from: number; to: number; insert: string }> = []
    tr.changes.iterChanges((from, to, _fromB, _toB, inserted) => {
      rawChanges.push({ from, to, insert: inserted.toString() })
    })
    if (rawChanges.length === 0) return tr
    const userEvent = carriedUserEvent(tr)
    const annotations = carriedAnnotations(tr)
    const isInput = tr.isUserEvent("input") || tr.isUserEvent("move.drop")
    if (rawChanges.length === 1) {
      const { from, to, insert } = rawChanges[0]
      const guardSingleCell = from < to || isPasteOrDrop || /[|\r\n]/.test(insert)
      const plan = planGuardedChange(
        state,
        from,
        to,
        insert,
        livePreview,
        isInput,
        isPasteOrDrop,
        guardSingleCell,
      )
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

    const plans = rawChanges.map(rc =>
      planGuardedChange(state, rc.from, rc.to, rc.insert, livePreview, isInput, isPasteOrDrop, true),
    )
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
    const collapseMoveDrop = tr.isUserEvent("move.drop") && state.selection.ranges.length === 1
    const selection = collapseMoveDrop
      ? EditorSelection.cursor(
          carets[Math.max(0, rawChanges.findIndex(rc => rc.insert.length > 0))] ?? carets[0],
        )
      : EditorSelection.create(
          carets.map(pos => EditorSelection.cursor(pos)),
          Math.min(state.selection.mainIndex, carets.length - 1),
        )
    return {
      changes: combinedChanges,
      selection,
      userEvent,
      annotations,
      effects: tr.effects,
      scrollIntoView: true,
    }
  }),
  EditorView.domEventHandlers({
    mousedown(event, view) {
      if (event.button === 0) {
        pointerDownCoords.set(view, { x: event.clientX, y: event.clientY })
      }
      return false
    },
    click(event, view) {
      if (view.state.readOnly || !view.state.field(isLivePreview, false)) return false
      if (event.button !== 0 || event.detail > 1) return false
      if (event.shiftKey || event.metaKey || event.ctrlKey || event.altKey) return false
      if (event.target instanceof Element && event.target.closest(".omd-block")) return false
      const down = pointerDownCoords.get(view)
      if (down && Math.hypot(event.clientX - down.x, event.clientY - down.y) > CLICK_DRIFT_PX) {
        return false
      }
      const sel = view.state.selection.main
      if (!sel.empty) return false
      const table = renderedTableEndingBefore(view.state, sel.head)
      if (!table || !isClickBelowRenderedTable(view, table.from, event.clientY)) return false
      const tail = view.state.doc.sliceString(table.to, Math.min(view.state.doc.length, table.to + 3))
      if (tail.length === 0) {
        view.dispatch({
          changes: { from: table.to, to: table.to, insert: "\n\n" },
          selection: { anchor: table.to + 2 },
          scrollIntoView: true,
        })
        view.focus()
        return true
      }
      if (
        tail === "\n"
        || (tail.startsWith("\n\n") && tail !== "\n\n" && !tail.startsWith("\n\n\n") && sel.head === table.to + 1)
      ) {
        view.dispatch({
          changes: { from: table.to + 1, to: table.to + 1, insert: "\n" },
          selection: { anchor: table.to + 2 },
          scrollIntoView: true,
        })
        view.focus()
        return true
      }
      if ((tail === "\n\n" || tail.startsWith("\n\n\n")) && sel.head === table.to + 1) {
        view.dispatch({ selection: { anchor: table.to + 2 } })
        view.focus()
        return true
      }
      return false
    },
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
