import type { EditorView } from "@codemirror/view"
import {
  deleteTableColumn,
  deleteTableRow,
  ensurePipelessBoundaryPipes,
  insertTableColumn,
  insertTableColumnBefore,
  insertTableRow,
  setTableColumnAlignment,
  tableSourceMatches,
  trimmedCellLeadingOffset,
  type TableSourceChange,
} from "./edit"
import { tableCellAt, tableRowAt, type TableData } from "./model"

export type TableToolAction =
  | "insert-row-above"
  | "insert-row"
  | "insert-col-left"
  | "insert-col"
  | "delete-row"
  | "delete-col"
  | "delete-table"
  | "clear-cell"
  | "align-left"
  | "align-center"
  | "align-right"

export function clearTableCell(
  source: string,
  table: TableData,
  row: number,
  col: number,
): readonly TableSourceChange[] | null {
  if (!tableSourceMatches(source, table)) return null
  const rowData = tableRowAt(table, row)
  const cell = tableCellAt(table, row, col)
  if (!rowData || !cell) return null
  const lead = trimmedCellLeadingOffset(cell.source)
  if (lead === cell.source.length) return null
  const trail = cell.source.length - cell.source.trimEnd().length
  const { changes } = ensurePipelessBoundaryPipes(rowData, [{
    column: col,
    from: cell.from + lead,
    to: cell.to - trail,
    insert: "",
    leavesEmpty: true,
  }])
  return changes
}

export function tableToolChanges(
  act: TableToolAction,
  source: string,
  table: TableData,
  row: number,
  col: number,
): readonly TableSourceChange[] | null {
  if (act === "insert-row-above") {
    return row <= 0 ? null : insertTableRow(source, table, Math.min(row - 1, table.rows.length))
  }
  if (act === "insert-row") return insertTableRow(source, table, Math.min(row, table.rows.length))
  if (act === "insert-col-left") return insertTableColumnBefore(source, table, col)
  if (act === "insert-col") return insertTableColumn(source, table, col)
  if (act === "delete-row") return deleteTableRow(source, table, row - 1)
  if (act === "delete-col") return deleteTableColumn(source, table, col)
  if (act === "delete-table") {
    return tableSourceMatches(source, table) ? [{ from: 0, to: source.length, insert: "" }] : null
  }
  if (act === "clear-cell") return clearTableCell(source, table, row, col)
  const alignment = act === "align-left" ? "left" : act === "align-center" ? "center" : "right"
  const change = setTableColumnAlignment(source, table, col, alignment)
  return change ? [change] : null
}

export function tableDeleteRange(
  sliceDoc: (from: number, to: number) => string,
  from: number,
  to: number,
  docLength?: number,
): { from: number; to: number } {
  const afterEnd = docLength === undefined ? to + 2 : Math.min(docLength, to + 2)
  const after = sliceDoc(to, afterEnd)
  const before = sliceDoc(Math.max(0, from - 2), from)
  if (after.startsWith("\n\n")) {
    return { from, to: to + (from === 0 || before.endsWith("\n\n") ? 2 : 1) }
  }
  if (after.startsWith("\n")) return { from, to: to + 1 }
  if (before.endsWith("\n\n")) return { from: from - 2, to }
  if (before.endsWith("\n")) return { from: from - 1, to }
  return { from, to }
}

export function applyTableToolAt(
  view: EditorView,
  from: number,
  source: string,
  table: TableData,
  row: number,
  col: number,
  act: TableToolAction,
): boolean {
  if (view.state.readOnly) return false
  if (view.state.sliceDoc(from, from + source.length) !== source) return false
  const changes = tableToolChanges(act, source, table, row, col)
  if (!changes) return false
  if (act === "delete-table") {
    const range = tableDeleteRange(
      (a, b) => view.state.sliceDoc(a, b),
      from,
      from + source.length,
      view.state.doc?.length,
    )
    view.dispatch({ changes: { from: range.from, to: range.to, insert: "" } })
    return true
  }
  view.dispatch({
    changes: changes.map(c => ({ from: from + c.from, to: from + c.to, insert: c.insert })),
  })
  return true
}
