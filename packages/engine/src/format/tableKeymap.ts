import { syntaxTreeAvailable } from "@codemirror/language"
import { Prec, type EditorState, type TransactionSpec } from "@codemirror/state"
import { keymap, type Command, type EditorView } from "@codemirror/view"
import { isLivePreview } from "../modes/livePreview"
import { CELL_LINE_BREAK, insertTableRow, trimmedCellLeadingOffset } from "../tables/edit"
import {
  cellAt,
  cellBelowFromHit,
  nextCellFromHit,
  tableAt,
  type CellSlot,
  type TableContext,
} from "../tables/navigate"
import { hideTableSource, isTableAuthoredAsSource, isTableShownAsSource } from "../tables/sourceReveal"

function dispatchSpec(spec: (state: EditorState) => TransactionSpec | null): Command {
  return target => {
    if (target.state.readOnly) return false
    const result = spec(target.state)
    if (!result) return false
    target.dispatch(result)
    return true
  }
}

const caret = (pos: number) => ({ selection: { anchor: pos } })

function contentStart(state: EditorState, slot: CellSlot): number {
  return slot.from + trimmedCellLeadingOffset(state.doc.sliceString(slot.from, slot.to))
}

function appendRowForTable(
  table: TableContext,
  hideAuthored = false,
): TransactionSpec | null {
  const change = insertTableRow(table.source, table.data, table.data.rows.length)?.[0]
  if (!change) return null
  const neighbor = table.data.rows[table.data.rows.length - 1] ?? table.data.delimiter
  const rowLine = change.insert.replace(/^\n/, "")
  const prefixLength = neighbor.prefix.length
  const leading = rowLine.slice(prefixLength).startsWith("|") ? 1 : 0
  const rowStart = table.from + change.from + (change.insert.startsWith("\n") ? 1 : 0)
  const caretInRow = rowStart + prefixLength + leading + 1
  return {
    changes: { from: table.from + change.from, to: table.from + change.to, insert: change.insert },
    selection: { anchor: caretInRow },
    ...(hideAuthored ? { effects: hideTableSource.of(null) } : {}),
  }
}

export function exitTableBelowSpec(state: EditorState, table: TableContext): TransactionSpec {
  const after = state.doc.sliceString(table.to, Math.min(state.doc.length, table.to + 3))
  if (after === "\n\n" || after.startsWith("\n\n\n")) {
    return { selection: { anchor: table.to + 2 } }
  }
  if (after === "\n" || after.startsWith("\n\n")) {
    return {
      changes: { from: table.to + 1, to: table.to + 1, insert: "\n" },
      selection: { anchor: table.to + 2 },
    }
  }
  if (after.startsWith("\n")) {
    return {
      changes: { from: table.to + 1, to: table.to + 1, insert: "\n\n" },
      selection: { anchor: table.to + 2 },
    }
  }
  return {
    changes: { from: table.to, to: table.to, insert: "\n\n" },
    selection: { anchor: table.to + 2 },
  }
}

export function exitTableAboveSpec(table: TableContext): TransactionSpec {
  if (table.from > 0) {
    return { selection: { anchor: table.from - 1 } }
  }
  return {
    changes: { from: 0, to: 0, insert: "\n" },
    selection: { anchor: 0 },
  }
}

function isAfterRenderedTable(state: EditorState, table: TableContext, pos: number): boolean {
  return pos === table.to
    && table.to === state.doc.length
    && (state.field(isLivePreview, false) ?? false)
    && !isTableShownAsSource(state, table.from, table.to)
}

function unresolvedTableRowSpec(state: EditorState, pos: number): TransactionSpec | null {
  if (syntaxTreeAvailable(state, Math.min(pos + 1, state.doc.length))) return null
  return /^[ \t]*(?:>[ \t]*)*\|/.test(state.doc.lineAt(pos).text)
    ? { selection: state.selection }
    : null
}

export function tableNextCellSpec(state: EditorState): TransactionSpec | null {
  const pos = state.selection.main.head
  const hit = cellAt(state, pos)
  if (!hit) return unresolvedTableRowSpec(state, pos)
  if (isAfterRenderedTable(state, hit.table, pos)) return null
  const authored = isTableAuthoredAsSource(state, hit.table.from, hit.table.to)
  const onDelimiter = isPosOnDelimiter(hit.table, pos)
  if (onDelimiter) {
    const firstBody = hit.table.data.rows[0]?.cells[0]
    if (firstBody) {
      return {
        selection: { anchor: hit.table.from + firstBody.from + trimmedCellLeadingOffset(firstBody.source) },
        ...(authored ? { effects: hideTableSource.of(null) } : {}),
      }
    }
    return appendRowForTable(hit.table, authored)
  }
  const next = nextCellFromHit(hit, 1)
  if (next) {
    return {
      ...caret(contentStart(state, next)),
      ...(authored ? { effects: hideTableSource.of(null) } : {}),
    }
  }
  return appendRowForTable(hit.table, authored)
}

function isPosOnDelimiter(table: TableContext, pos: number): boolean {
  const delimFrom = table.from + table.data.delimiter.lineFrom
  const delimTo = table.from + table.data.delimiter.lineTo
  return pos >= delimFrom && pos <= delimTo
}

export function tablePrevCellSpec(state: EditorState): TransactionSpec | null {
  const pos = state.selection.main.head
  const hit = cellAt(state, pos)
  if (!hit) return unresolvedTableRowSpec(state, pos)
  if (isAfterRenderedTable(state, hit.table, pos)) return null
  const prev = nextCellFromHit(hit, -1)
  return prev ? caret(contentStart(state, prev)) : null
}

export function tableNextRowSpec(state: EditorState): TransactionSpec | null {
  const pos = state.selection.main.head
  const hit = cellAt(state, pos)
  if (!hit) return null
  if (isAfterRenderedTable(state, hit.table, pos)) return exitTableBelowSpec(state, hit.table)
  const authored = isTableAuthoredAsSource(state, hit.table.from, hit.table.to)
  const onDelimiter = isPosOnDelimiter(hit.table, pos)
  const below = onDelimiter
    ? (hit.table.data.rows[0]?.cells[0]
        ? {
            row: 1,
            col: 0,
            from: hit.table.from + hit.table.data.rows[0].cells[0]!.from,
            to: hit.table.from + hit.table.data.rows[0].cells[0]!.to,
          }
        : null)
    : cellBelowFromHit(hit, 1)
  if (below) {
    return {
      ...caret(contentStart(state, below)),
      ...(authored ? { effects: hideTableSource.of(null) } : {}),
    }
  }
  if (authored && onDelimiter && hit.table.data.rows.length === 0) {
    return appendRowForTable(hit.table, true)
  }
  const exit = () => {
    const spec = exitTableBelowSpec(state, hit.table)
    return authored ? { ...spec, effects: hideTableSource.of(null) } : spec
  }
  if (onDelimiter || hit.slot.row >= hit.table.data.rows.length) {
    return exit()
  }
  const nextRow = hit.table.data.rows[hit.slot.row]
  for (let col = (nextRow?.cells.length ?? 0) - 1; col >= 0; col--) {
    const cell = nextRow?.cells[col]
    if (cell) {
      return {
        ...caret(hit.table.from + cell.from + trimmedCellLeadingOffset(cell.source)),
        ...(authored ? { effects: hideTableSource.of(null) } : {}),
      }
    }
  }
  return exit()
}

export function tableCellBreakSpec(state: EditorState): TransactionSpec | null {
  const sel = state.selection.main
  const hit = cellAt(state, sel.head)
  if (!hit) return null
  if (isAfterRenderedTable(state, hit.table, sel.head)) return null
  if (sel.from < hit.slot.from || sel.to > hit.slot.to) return { selection: state.selection }
  return {
    changes: { from: sel.from, to: sel.to, insert: CELL_LINE_BREAK },
    selection: { anchor: sel.from + CELL_LINE_BREAK.length },
  }
}

export function exitTableSpec(state: EditorState): TransactionSpec | null {
  const table = tableAt(state, state.selection.main.head)
  return table ? exitTableBelowSpec(state, table) : null
}

function tablePrevCellCommand(target: EditorView): boolean {
  if (target.state.readOnly) return false
  const pos = target.state.selection.main.head
  const hit = cellAt(target.state, pos)
  if (!hit) {
    const unresolved = unresolvedTableRowSpec(target.state, pos)
    if (!unresolved) return false
    target.dispatch(unresolved)
    return true
  }
  if (isAfterRenderedTable(target.state, hit.table, pos)) return false
  const prev = nextCellFromHit(hit, -1)
  if (prev) target.dispatch(caret(contentStart(target.state, prev)))
  return true
}

export const tableKeymap = Prec.highest(keymap.of([
  { key: "Tab", run: dispatchSpec(tableNextCellSpec) },
  { key: "Shift-Tab", run: tablePrevCellCommand },
  { key: "Enter", run: dispatchSpec(tableNextRowSpec) },
  { key: "Shift-Enter", run: dispatchSpec(tableCellBreakSpec) },
  { key: "Mod-Enter", run: dispatchSpec(exitTableSpec) },
]))
