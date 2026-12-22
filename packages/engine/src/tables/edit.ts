import type { TableAlignment, TableCellData, TableData, TableRowData } from "./model"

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
  /** Extra characters prepended before the first edit in this row (0 or 2 for `"| "`). */
  readonly leadingPrefixLength: number
}

/** Index of the last non-null cell actually present on a (possibly ragged) row. */
export function lastPresentCellColumn(row: TableRowData): number {
  for (let index = row.cells.length - 1; index >= 0; index--) {
    if (row.cells[index] !== null) return index
  }
  return -1
}

/**
 * Clearing an outer cell on a pipeless row (`A | B` -> ` | B`, or ragged
 * `1 | 2` -> `1 | `) turns the inner delimiter into a boundary pipe and drops a
 * column in GFM. Add only the missing outer pipe(s) on this row while keeping
 * every returned range strictly disjoint.
 */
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

/** Blank source slot inserted for new cells/rows so Lezer still sees a cell. */
const BLANK_CELL = "  "
/** Alignment marker padded like a piped separator row (` | --- |`). */
const MARKER_PIPED = " --- "
/** Pipeless alignment marker attached directly to the pipe (` |---`). */
const MARKER_NO_PIPE = "---"
/** Minimal pipe insertions used when a row needs an outer pipe added. */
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

export function replaceTableCell(
  source: string,
  cell: TableCellData,
  value: string,
): TableSourceChange | null {
  const { from, to } = cell
  if (from < 0 || from > to || to > source.length) return null
  if (source.slice(from, to) !== cell.source) return null
  return { from, to, insert: escapeTableCellValue(value) }
}

function cellMatches(source: string, cell: TableCellData): boolean {
  return (
    cell.from >= 0
    && cell.from <= cell.to
    && cell.to <= source.length
    && source.slice(cell.from, cell.to) === cell.source
  )
}

/** Length of the line break starting at `pos` (0 when there is none). */
function lineBreakAt(source: string, pos: number): number {
  if (source.startsWith("\r\n", pos)) return 2
  const char = source[pos]
  return char === "\n" || char === "\r" ? 1 : 0
}

/** Length of the line break ending at `pos` (0 when there is none). */
function lineBreakBefore(source: string, pos: number): number {
  if (pos >= 2 && source.startsWith("\r\n", pos - 2)) return 2
  return pos > 0 ? lineBreakAt(source, pos - 1) : 0
}

/**
 * Validate every table-relative offset against the captured source before any
 * structural operator runs. `lineTo` must rest on a line break (or the document
 * end) because the changes own exactly one break per row boundary; a row whose
 * line boundary drifted fails here and the operator returns `null`.
 *
 * `source` is the table substring itself (`Table` node text), so no absolute
 * base is needed: cell, line, and prefix slices all address `source` directly.
 */
function rowMatches(source: string, row: TableRowData): boolean {
  if (row.lineFrom < 0 || row.lineFrom > row.from || row.from > row.to || row.to > row.lineTo) return false
  if (row.lineTo > source.length) return false
  if (row.lineFrom !== row.from && source.slice(row.lineFrom, row.from) !== row.prefix) return false
  if (row.lineTo < source.length && lineBreakAt(source, row.lineTo) === 0) return false
  return row.cells.every(cell => cell === null || cellMatches(source, cell))
}

/**
 * Range validation shared by every table operator: every cell slice must still
 * match the captured source. Engine-internal — not part of the public barrel.
 */
export function tableSourceMatches(source: string, table: TableData): boolean {
  if (table.header.cells.length === 0) return false
  if (table.delimiter.cells.length !== table.header.cells.length) return false
  if (!rowMatches(source, table.header)) return false
  if (!rowMatches(source, table.delimiter)) return false
  return table.rows.every(row => rowMatches(source, row))
}

/**
 * Modify the column alignment marker (the GFM `:---` / `:---:` / `---:` cell on
 * the delimiter row). The marker is the sole source of column alignment, so
 * replacing it updates both the rendered text-align (read by `tableDataFromNode`)
 * and the raw Markdown surface.
 *
 * Hyphen count preserves any pre-existing minimum width and is bounded to 3+
 * for visual stability; the marker is rebuilt exactly so the new alignment
 * collapses/expands without leaving the source range partially patched.
 */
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

  // When inserting before an existing row, terminate with the newline after the new row;
  // when appending at the table end, the newline precedes it. Both introduce exactly one
  // newline so the table never merges with the following block.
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
  // 拥有恰好一个换行：行内或表尾有换行则吞并它，否则吞并行首的前置换行，
  // 保证剩下的表与下一个块不粘连。CRLF 的换行是两个字符。
  const hasTrailingNewline = lineTo < source.length
  const from = hasTrailingNewline ? lineFrom : lineFrom - lineBreakBefore(source, lineFrom)
  const to = hasTrailingNewline ? lineTo + Math.max(1, lineBreakAt(source, lineTo)) : lineTo
  return [{ from, to, insert: "" }]
}

/** Insert a new column after `afterColumn` (0-based). */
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

    // Middle anchor: split the existing ` | ` separator into ` |<fill>| ` so the new
    // slot contains exactly `fill` with one padding space on each side.
    if (anchorIndex < present - 1) {
      const next = cells[anchorIndex + 1]!
      changes.push({ from: anchor.to, to: next.from, insert: ` |${fill}| ` })
      return true
    }

    // Tail anchor: pad the row up to the requested column first, then insert the new slot.
    // Missing slots = afterColumn + 1 - present, so at least one new slot is always inserted.
    const fillers = Math.max(0, afterColumn - present + 1)
    const slots = fillers + 1
    const pack = ` |${Array.from({ length: slots }, () => fill).join("|")}`
    if (row.trailingPipe) {
      // Existing outer pipe: replace the anchor's ` |` suffix with a new separator + slot + closing pipe.
      changes.push({ from: anchor.to, to: row.to, insert: `${pack}|` })
    } else if (emptySlot) {
      // Empty new last cell: GFM needs a closing pipe to recognize this cell.
      changes.push({ from: anchor.to, to: anchor.to, insert: `${pack}|` })
    } else {
      // No outer pipe and the new slot is non-empty (delimiter marker): insert ` |<fill>…` without a closing pipe.
      changes.push({ from: anchor.to, to: anchor.to, insert: pack })
    }
    return true
  }

  if (!insertAfter(table.header, BLANK_CELL, true)) return null
  if (!insertAfter(table.delimiter, table.delimiter.trailingPipe ? MARKER_PIPED : MARKER_NO_PIPE, false)) return null
  for (const row of table.rows) if (!insertAfter(row, BLANK_CELL, true)) return null
  return changes.sort((a, b) => a.from - b.from)
}

/** Insert a new column immediately to the left of `column` (0-based). */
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
    // Always include a leading pipe when prepending an empty leftmost slot so GFM does not
    // reinterpret `  | A` on a pipeless row as a leading-pipe row and drop the new column.
    changes.push({ from: row.from, to: first.from, insert: `|${fill}| ` })
    return true
  }
  if (!prepend(table.header, BLANK_CELL)) return null
  if (!prepend(table.delimiter, MARKER_PIPED)) return null
  for (const row of table.rows) if (!prepend(row, BLANK_CELL)) return null
  return changes.sort((a, b) => a.from - b.from)
}

export function deleteTable(
  source: string,
  table: TableData,
): readonly TableSourceChange[] | null {
  if (!tableSourceMatches(source, table)) return null
  return [{ from: 0, to: source.length, insert: "" }]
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
        // Take the right delimiter: from this cell start to the next cell start (includes the separator).
        const next = cells[column + 1]!
        raw = {
          from: cells[column]!.from,
          to: next.from,
          insert: "",
        }
      } else if (column > 0) {
        // Last column takes the left delimiter: from the previous cell end to this cell end.
        raw = {
          from: cells[column - 1]!.to,
          to: cells[column]!.to,
          insert: "",
        }
      } else {
        // Single-cell row: remove only the content and keep the outer pipes.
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

/**
 * Enforce the GFM row framing invariant on one structural edit: a row whose first cell is
 * empty needs a leading `|`, a row whose last cell is empty needs a trailing `|`, and a
 * single-column row needs a trailing `|` (`| ---` alone is not a valid separator). Missing
 * pipes are folded into an adjacent edit range when possible, otherwise added as minimal
 * zero-width insertions; untouched pipes keep the table's existing style.
 */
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
