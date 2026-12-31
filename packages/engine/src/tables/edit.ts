import type { TableAlignment, TableCellData, TableData, TableRowData } from "./model"

export const CELL_LINE_BREAK = "<br>"
const CELL_NEWLINE_RE = /\r\n?|\n/g

export interface TableSourceChange {
  readonly from: number
  readonly to: number
  readonly insert: string
}

export interface PipelessCellEdit {
  readonly column: number
  readonly from: number
  readonly to: number
  readonly insert: string
  readonly leavesEmpty: boolean
}

export interface PipelessBoundaryResult {
  readonly changes: readonly TableSourceChange[]
  readonly leadingPrefixLength: number
}

export function trimmedCellLeadingOffset(source: string): number {
  return source.length - source.trimStart().length
}

export function lastPresentCellColumn(row: TableRowData): number {
  for (let index = row.cells.length - 1; index >= 0; index--) {
    if (row.cells[index] !== null) return index
  }
  return -1
}

export function ensurePipelessBoundaryPipes(
  row: TableRowData,
  edits: readonly PipelessCellEdit[],
  baseOffset = 0,
): PipelessBoundaryResult {
  if (edits.length === 0) return { changes: [], leadingPrefixLength: 0 }
  const lastColumn = lastPresentCellColumn(row)
  const firstEdit = edits[0]
  const lastEdit = edits[edits.length - 1]
  const needLeading = firstEdit.column === 0 && firstEdit.leavesEmpty && !row.leadingPipe
  const needTrailing = lastEdit.column === lastColumn && lastEdit.leavesEmpty && !row.trailingPipe
  if (!needLeading && !needTrailing) {
    return {
      changes: edits.map(({ from, to, insert }) => ({ from, to, insert })),
      leadingPrefixLength: 0,
    }
  }
  const leadingPrefix = "| "
  const changes = edits.map((edit, index): TableSourceChange => {
    const addLead = needLeading && index === 0
    const addTrail = needTrailing && index === edits.length - 1
    return {
      from: addLead ? baseOffset + row.from : edit.from,
      to: addTrail ? baseOffset + row.to : edit.to,
      insert: `${addLead ? leadingPrefix : ""}${edit.insert}${addTrail ? " |" : ""}`,
    }
  })
  return { changes, leadingPrefixLength: needLeading ? leadingPrefix.length : 0 }
}

const BLANK_CELL = "  "
const MARKER_PIPED = " --- "
const MARKER_NO_PIPE = "---"
const LEADING_PIPE_INSERT = "| "
const TRAILING_PIPE_INSERT = " |"

export function escapeTableCellValue(value: string): string {
  let escaped = ""
  let backslashes = 0
  for (const char of value) {
    if (char === "\\") {
      escaped += char
      backslashes++
      continue
    }
    if (char === "|" && backslashes % 2 === 0) escaped += "\\"
    escaped += char
    backslashes = 0
  }
  return escaped
}

export function sanitizeTableCellInsert(raw: string): string {
  return escapeTableCellValue(raw.replace(CELL_NEWLINE_RE, CELL_LINE_BREAK))
}

export function replaceTableCell(
  source: string,
  cell: TableCellData,
  value: string,
): TableSourceChange | null {
  const { from, to } = cell
  if (from < 0 || from > to || to > source.length) return null
  if (source.slice(from, to) !== cell.source) return null
  return { from, to, insert: sanitizeTableCellInsert(value) }
}

function cellMatches(source: string, cell: TableCellData): boolean {
  return (
    cell.from >= 0
    && cell.from <= cell.to
    && cell.to <= source.length
    && source.slice(cell.from, cell.to) === cell.source
  )
}

function lineBreakAt(source: string, pos: number): number {
  if (source.startsWith("\r\n", pos)) return 2
  const char = source[pos]
  return char === "\n" || char === "\r" ? 1 : 0
}

function lineBreakBefore(source: string, pos: number): number {
  if (pos >= 2 && source.startsWith("\r\n", pos - 2)) return 2
  return pos > 0 ? lineBreakAt(source, pos - 1) : 0
}

function rowMatches(source: string, row: TableRowData): boolean {
  if (row.lineFrom < 0 || row.lineFrom > row.from || row.from > row.to || row.to > row.lineTo) return false
  if (row.lineTo > source.length) return false
  if (row.lineFrom !== row.from && source.slice(row.lineFrom, row.from) !== row.prefix) return false
  if (row.lineTo < source.length && lineBreakAt(source, row.lineTo) === 0) return false
  return row.cells.every(cell => cell === null || cellMatches(source, cell))
}

export function tableSourceMatches(source: string, table: TableData): boolean {
  if (table.header.cells.length === 0) return false
  if (table.delimiter.cells.length !== table.header.cells.length) return false
  if (!rowMatches(source, table.header)) return false
  if (!rowMatches(source, table.delimiter)) return false
  return table.rows.every(row => rowMatches(source, row))
}

export function setTableColumnAlignment(
  source: string,
  table: TableData,
  column: number,
  alignment: TableAlignment,
): TableSourceChange | null {
  if (!tableSourceMatches(source, table)) return null
  if (column < 0 || column >= table.delimiter.cells.length) return null
  const cell = table.delimiter.cells[column]
  if (!cell) return null

  const hyphens = "-".repeat(Math.max(3, cell.source.replace(/:/g, "").length))
  const marker =
    alignment === "center" ? `:${hyphens}:`
    : alignment === "right" ? `${hyphens}:`
    : alignment === "left" ? `:${hyphens}`
    : hyphens

  return { from: cell.from, to: cell.to, insert: marker }
}

export function insertTableRow(
  source: string,
  table: TableData,
  afterRow: number,
): readonly TableSourceChange[] | null {
  if (afterRow < 0 || afterRow > table.rows.length) return null
  if (!tableSourceMatches(source, table)) return null

  const cols = table.header.cells.length
  const neighbor: TableRowData =
    table.rows.length > 0
      ? table.rows[Math.min(afterRow, table.rows.length - 1)]
      : table.delimiter
  const body = `|${Array.from({ length: cols }, () => BLANK_CELL).join("|")}|`
  const rowLine = `${neighbor.prefix}${body}`

  const hasFollowingRow = table.rows.length > 0 && afterRow < table.rows.length
  const insertAt = hasFollowingRow
    ? table.rows[afterRow].lineFrom
    : table.rows.length > 0
      ? table.rows[table.rows.length - 1].lineTo
      : table.delimiter.lineTo

  const insert = hasFollowingRow ? `${rowLine}\n` : `\n${rowLine}`
  return [{ from: insertAt, to: insertAt, insert }]
}

export function deleteTableRow(
  source: string,
  table: TableData,
  row: number,
): readonly TableSourceChange[] | null {
  if (row < 0 || row >= table.rows.length || table.rows.length <= 1) return null
  if (!tableSourceMatches(source, table)) return null
  const target = table.rows[row]
  const lineFrom = target.lineFrom
  const lineTo = target.lineTo
  if (lineTo > source.length) return null
  const hasTrailingNewline = lineTo < source.length
  const from = hasTrailingNewline ? lineFrom : lineFrom - lineBreakBefore(source, lineFrom)
  const to = hasTrailingNewline ? lineTo + Math.max(1, lineBreakAt(source, lineTo)) : lineTo
  return [{ from, to, insert: "" }]
}

export function insertTableColumn(
  source: string,
  table: TableData,
  afterColumn: number,
): readonly TableSourceChange[] | null {
  const cols = table.header.cells.length
  if (cols === 0 || afterColumn < 0 || afterColumn >= cols) return null
  if (!tableSourceMatches(source, table)) return null

  const changes: TableSourceChange[] = []
  const insertAfter = (row: TableRowData, fill: string, emptySlot: boolean): boolean => {
    const cells = row.cells
    const present = cells.reduce((count, cell) => count + (cell === null ? 0 : 1), 0)
    if (present === 0) return false
    const anchorIndex = Math.min(afterColumn, present - 1)
    const anchor = cells[anchorIndex]
    if (!anchor) return false

    if (anchorIndex < present - 1) {
      const next = cells[anchorIndex + 1]!
      changes.push({ from: anchor.to, to: next.from, insert: ` |${fill}| ` })
      return true
    }

    const fillers = Math.max(0, afterColumn - present + 1)
    const slots = fillers + 1
    const pack = ` |${Array.from({ length: slots }, () => fill).join("|")}`
    if (row.trailingPipe) {
      changes.push({ from: anchor.to, to: row.to, insert: `${pack}|` })
    } else if (emptySlot) {
      changes.push({ from: anchor.to, to: anchor.to, insert: `${pack}|` })
    } else {
      changes.push({ from: anchor.to, to: anchor.to, insert: pack })
    }
    return true
  }

  if (!insertAfter(table.header, BLANK_CELL, true)) return null
  if (!insertAfter(table.delimiter, table.delimiter.trailingPipe ? MARKER_PIPED : MARKER_NO_PIPE, false)) return null
  for (const row of table.rows) if (!insertAfter(row, BLANK_CELL, true)) return null
  return changes.sort((a, b) => a.from - b.from)
}

export function insertTableColumnBefore(
  source: string,
  table: TableData,
  column: number,
): readonly TableSourceChange[] | null {
  const cols = table.header.cells.length
  if (cols === 0 || column < 0 || column >= cols) return null
  if (column > 0) return insertTableColumn(source, table, column - 1)
  if (!tableSourceMatches(source, table)) return null

  const changes: TableSourceChange[] = []
  const prepend = (row: TableRowData, fill: string): boolean => {
    const first = row.cells[0]
    if (!first) return false
    changes.push({ from: row.from, to: first.from, insert: `|${fill}| ` })
    return true
  }
  if (!prepend(table.header, BLANK_CELL)) return null
  if (!prepend(table.delimiter, MARKER_PIPED)) return null
  for (const row of table.rows) if (!prepend(row, BLANK_CELL)) return null
  return changes.sort((a, b) => a.from - b.from)
}

export function deleteTableColumn(
  source: string,
  table: TableData,
  column: number,
): readonly TableSourceChange[] | null {
  const cols = table.header.cells.length
  if (cols <= 1 || column < 0 || column >= cols) return null
  if (!tableSourceMatches(source, table)) return null

  const changes: TableSourceChange[] = []
  const singleColumn = cols - 1 === 1
  const dropRow = (row: TableRowData) => {
    const cells = row.cells
    const present = cells.reduce((count, cell) => count + (cell === null ? 0 : 1), 0)
    let raw: TableSourceChange | null = null
    if (column < present) {
      const last = present - 1
      if (column < last) {
        const next = cells[column + 1]!
        raw = {
          from: cells[column]!.from,
          to: next.from,
          insert: "",
        }
      } else if (column > 0) {
        raw = {
          from: cells[column - 1]!.to,
          to: cells[column]!.to,
          insert: "",
        }
      } else {
        raw = {
          from: cells[0]!.from,
          to: cells[column]!.to,
          insert: "",
        }
      }
    }
    const remaining: (string | null)[] = []
    for (let index = 0; index < cells.length; index++) {
      if (index === column) continue
      const cell = cells[index]
      remaining.push(cell ? cell.source : null)
    }
    changes.push(...frameRowChange(row, raw, remaining, singleColumn))
  }

  dropRow(table.header)
  dropRow(table.delimiter)
  for (const row of table.rows) dropRow(row)
  return changes.sort((a, b) => a.from - b.from)
}

function frameRowChange(
  row: TableRowData,
  raw: TableSourceChange | null,
  resultingCells: readonly (string | null)[],
  singleColumn: boolean,
): TableSourceChange[] {
  const present = resultingCells.filter((cell): cell is string => cell !== null)
  const first = present[0]
  const last = present[present.length - 1]
  const emptyFirst = first !== undefined && first.trim() === ""
  const emptyLast = last !== undefined && last.trim() === ""
  let needsLeading = emptyFirst && !row.leadingPipe
  let needsTrailing = !row.trailingPipe && (emptyLast || singleColumn)
  let change = raw
  if (change && needsLeading && change.from === row.from) {
    change = { from: change.from, to: change.to, insert: `${LEADING_PIPE_INSERT}${change.insert}` }
    needsLeading = false
  }
  if (change && needsTrailing && change.to === row.to) {
    change = { from: change.from, to: change.to, insert: `${change.insert}${TRAILING_PIPE_INSERT}` }
    needsTrailing = false
  }
  const changes: TableSourceChange[] = []
  if (needsLeading) changes.push({ from: row.from, to: row.from, insert: LEADING_PIPE_INSERT })
  if (change) changes.push(change)
  if (needsTrailing) changes.push({ from: row.to, to: row.to, insert: TRAILING_PIPE_INSERT })
  return changes
}
