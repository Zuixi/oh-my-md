import { isolateHistory, redo, undo } from "@codemirror/commands"
import type { EditorView } from "@codemirror/view"
import { exitTableSpec } from "../../format/tableKeymap"
import { getTableEditSession } from "../../tables/directEdit"
import { tableAt, type TableContext } from "../../tables/navigate"
import { applyTableToolAt } from "../../tables/sourceToolbar"
import { tableCellDataRows } from "./tableCell"
import { stepOverHiddenCellMarks } from "./tableCellProjection"

/**
 * Keyboard model of a live in-cell session (the `<input>` of `table.ts`). A single-line input
 * cannot move between cells on its own, so the keys the native input would swallow or clamp
 * (Enter, arrows at a cell edge, Tab on the last cell) are translated into cell navigation.
 * Source-mode tables use `format/tableKeymap.ts`; both share `exitTableSpec` and
 * `insertTableRow`, so exit/append semantics cannot drift.
 */

export type CellKeyIntent =
  | { readonly kind: "move"; readonly row: number; readonly column: number; readonly caret?: number }
  | { readonly kind: "move-caret"; readonly caret: number }
  | { readonly kind: "insert-break" }
  | { readonly kind: "append-row" }
  | { readonly kind: "exit-below" }
  | { readonly kind: "exit-above" }

export interface CellKeyContext {
  readonly row: number
  readonly column: number
  /** Total rows including the header. */
  readonly rows: number
  readonly columns: number
  /** Source of the cell at a slot, `null` for a missing ragged cell. */
  readonly cell: (row: number, column: number) => string | null
  readonly value: string
  readonly start: number
  readonly end: number
}

export interface CellKeyEvent {
  readonly key: string
  readonly shiftKey: boolean
  readonly ctrlKey: boolean
  readonly metaKey: boolean
  readonly altKey: boolean
}

/** Next/previous existing cell in reading order, or `null` at the table's edge. */
function neighbor(ctx: CellKeyContext, step: 1 | -1): { row: number; column: number } | null {
  let index = ctx.row * ctx.columns + ctx.column + step
  while (index >= 0 && index < ctx.rows * ctx.columns) {
    const row = Math.floor(index / ctx.columns)
    const column = index % ctx.columns
    if (ctx.cell(row, column) !== null) return { row, column }
    index += step
  }
  return null
}

const CELL_BREAK_TAG_RE = /<\s*br\s*\/?>/gi
/** Standard DOM keyCode emitted while an IME owns the keydown event. */
const IME_COMPOSITION_KEYCODE = 229

interface CellLine {
  readonly from: number
  readonly to: number
}

/** Split a cell's source around HTML `<br>` tags into visual line segments. */
function cellLines(value: string): CellLine[] {
  const lines: CellLine[] = []
  let start = 0
  CELL_BREAK_TAG_RE.lastIndex = 0
  for (let match = CELL_BREAK_TAG_RE.exec(value); match; match = CELL_BREAK_TAG_RE.exec(value)) {
    lines.push({ from: start, to: match.index })
    start = match.index + match[0].length
  }
  lines.push({ from: start, to: value.length })
  return lines
}

function lineIndexAt(lines: readonly CellLine[], pos: number): number {
  for (let i = lines.length - 1; i >= 0; i--) {
    if (pos >= lines[i].from) return i
  }
  return 0
}

function clampCaret(source: string | null, wanted: number): number {
  return Math.min(Math.max(wanted, 0), (source ?? "").trimEnd().length)
}

/** Caret offset when entering a target cell vertically: first line from above, last line from below. */
function verticalEntryCaret(source: string, colOffset: number, fromAbove: boolean): number {
  const trimmed = source.trimEnd()
  const lines = cellLines(trimmed)
  const line = fromAbove ? lines[0] : lines[lines.length - 1]
  return line.from + Math.min(Math.max(colOffset, 0), line.to - line.from)
}

/** Pure decision: what a key does in the active cell, `null` to leave it to the native input. */
export function cellKeyIntent(event: CellKeyEvent, ctx: CellKeyContext): CellKeyIntent | null {
  if (event.altKey) return null
  const mod = event.ctrlKey || event.metaKey
  const collapsed = ctx.start === ctx.end
  const lastRow = ctx.row === ctx.rows - 1
  if (event.key === "Enter") {
    if (mod) return { kind: "exit-below" }
    if (event.shiftKey) return { kind: "insert-break" }
    const row = ctx.row + 1
    if (row >= ctx.rows) return { kind: "exit-below" }
    const target = ctx.cell(row, ctx.column)
    return target === null ? null : { kind: "move", row, column: ctx.column, caret: clampCaret(target, ctx.start) }
  }
  if (event.shiftKey || mod) return null
  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    const down = event.key === "ArrowDown"
    const lines = cellLines(ctx.value)
    const lineIdx = lineIndexAt(lines, ctx.start)
    const colOffset = Math.max(0, ctx.start - lines[lineIdx].from)
    const nextLineIdx = lineIdx + (down ? 1 : -1)
    if (nextLineIdx >= 0 && nextLineIdx < lines.length) {
      const nextLine = lines[nextLineIdx]
      return {
        kind: "move-caret",
        caret: nextLine.from + Math.min(colOffset, nextLine.to - nextLine.from),
      }
    }
    const row = ctx.row + (down ? 1 : -1)
    if (row < 0) return { kind: "exit-above" }
    if (row >= ctx.rows) return lastRow ? { kind: "exit-below" } : null
    const target = ctx.cell(row, ctx.column)
    return target === null
      ? null
      : { kind: "move", row, column: ctx.column, caret: verticalEntryCaret(target, colOffset, down) }
  }
  if (!collapsed) return null
  const leading = ctx.value.length - ctx.value.trimStart().length
  if (event.key === "ArrowLeft") {
    if (ctx.start <= leading) {
      const prev = neighbor(ctx, -1)
      return prev && { kind: "move", ...prev, caret: clampCaret(ctx.cell(prev.row, prev.column), Infinity) }
    }
    const step = stepOverHiddenCellMarks(ctx.value, ctx.start, -1)
    if (step?.kind === "edge") {
      const prev = neighbor(ctx, -1)
      return prev && { kind: "move", ...prev, caret: clampCaret(ctx.cell(prev.row, prev.column), Infinity) }
    }
    if (step?.kind === "move") return { kind: "move-caret", caret: step.caret }
  }
  if (event.key === "ArrowRight") {
    if (ctx.start >= ctx.value.trimEnd().length) {
      const next = neighbor(ctx, 1)
      return next && { kind: "move", ...next }
    }
    const step = stepOverHiddenCellMarks(ctx.value, ctx.start, 1)
    if (step?.kind === "edge") {
      const next = neighbor(ctx, 1)
      return next && { kind: "move", ...next }
    }
    if (step?.kind === "move") return { kind: "move-caret", caret: step.caret }
  }
  return null
}

export interface CellKeyDeps {
  readonly view: EditorView
  readonly row: number
  readonly column: number
  readonly input: HTMLInputElement
  readonly composing: () => boolean
  /** Repaints the projected cell caret after an intra-cell selection move. */
  readonly repaint: () => void
  /** Commits a synthetic in-cell edit (e.g. Shift+Enter inserting `<br>`). */
  readonly commit: (value: string) => void
  /** Ends the active session and restores the rendered cell. */
  readonly close: () => void
  readonly activate: (row: number, column: number, table: TableContext, caret?: number) => void
}

function keyContext(table: TableContext, deps: CellKeyDeps): CellKeyContext {
  const rows = tableCellDataRows(table.data)
  const { input } = deps
  return {
    row: deps.row,
    column: deps.column,
    rows: rows.length,
    columns: table.data.header.cells.length,
    cell: (row, column) => rows[row]?.[column]?.source ?? null,
    value: input.value,
    start: input.selectionStart ?? 0,
    end: input.selectionEnd ?? input.selectionStart ?? 0,
  }
}

function appendRow(table: TableContext, deps: CellKeyDeps): void {
  const { view } = deps
  deps.close()
  // `rows.length` is the last data row's slot index (header = 0): insert after it.
  if (!applyTableToolAt(view, table.from, table.source, table.data, table.data.rows.length, 0, "insert-row")) return
  // The rebuilt widget does not exist yet: park the caret in the new row and let
  // `tableCaretFollower` reopen the cell session once the rendered table is back.
  const next = tableAt(view.state, table.from)
  const created = next?.data.rows[next.data.rows.length - 1]?.cells[0]
  if (next && created) view.dispatch({ selection: { anchor: next.from + created.from }, scrollIntoView: true })
}

const CELL_LINE_BREAK = "<br>"

function run(intent: CellKeyIntent, table: TableContext, deps: CellKeyDeps): void {
  const { view } = deps
  if (intent.kind === "move-caret") {
    deps.input.setSelectionRange(intent.caret, intent.caret)
    deps.repaint()
    return
  }
  if (intent.kind === "insert-break") {
    const { input } = deps
    const start = input.selectionStart ?? input.value.length
    const end = input.selectionEnd ?? start
    const nextValue = `${input.value.slice(0, start)}${CELL_LINE_BREAK}${input.value.slice(end)}`
    input.value = nextValue
    const caret = start + CELL_LINE_BREAK.length
    input.setSelectionRange(caret, caret)
    deps.commit(nextValue)
    return
  }
  if (intent.kind === "move") {
    deps.activate(intent.row, intent.column, table, intent.caret)
    return
  }
  if (intent.kind === "append-row") {
    appendRow(table, deps)
    return
  }
  deps.close()
  // The document caret may be parked anywhere while a cell session is live: anchor it on this
  // table before `exitTableSpec` resolves "the table under the caret".
  if (intent.kind === "exit-below") {
    view.dispatch({ selection: { anchor: table.from } })
    const spec = exitTableSpec(view.state)
    if (spec) view.dispatch({ ...spec, scrollIntoView: true })
  } else if (table.from > 0) {
    view.dispatch({ selection: { anchor: table.from - 1 }, scrollIntoView: true })
  }
  view.focus()
}

/** Tab / Shift-Tab: next or previous cell; Tab past the last cell appends a row. */
function tabIntent(event: CellKeyEvent, ctx: CellKeyContext): CellKeyIntent | null {
  const target = neighbor(ctx, event.shiftKey ? -1 : 1)
  if (target) return { kind: "move", ...target }
  return event.shiftKey ? null : { kind: "append-row" }
}

export function handleCellKeyDown(event: KeyboardEvent, deps: CellKeyDeps): void {
  // Never steal Escape/Enter/arrows from an active IME candidate window.
  if (deps.composing() || event.isComposing || event.keyCode === IME_COMPOSITION_KEYCODE) return
  const { view } = deps
  const key = event.key
  if ((event.metaKey || event.ctrlKey) && key.toLowerCase() === "z") {
    event.preventDefault()
    if (event.shiftKey) redo(view)
    else undo(view)
    return
  }
  // Windows/Linux redo chord; the platform keymap of the outer editor never sees input keys.
  if (event.ctrlKey && !event.metaKey && !event.shiftKey && key.toLowerCase() === "y") {
    event.preventDefault()
    redo(view)
    return
  }
  if (key === "Escape") {
    event.preventDefault()
    const tableFrom = getTableEditSession(view.state)?.target.tableFrom
    deps.close()
    // Anchor outer selection at `table.from` so later typing stays at the table
    // instead of jumping scroll back to wherever the document caret sat earlier.
    // `table.from` keeps the table rendered and will not re-trigger `tableCaretFollower`.
    if (tableFrom !== undefined && tableFrom >= 0 && tableFrom <= view.state.doc.length) {
      view.dispatch({ selection: { anchor: tableFrom }, scrollIntoView: false })
    }
    view.focus()
    return
  }
  const isNavKey = key === "Enter" || key === "Tab" || key.startsWith("Arrow")
  if (!isNavKey) return
  const session = getTableEditSession(view.state)
  const table = session ? tableAt(view.state, session.target.tableFrom) : null
  if (key === "Enter" || key === "Tab") event.preventDefault()
  if (!table) {
    if (key === "Enter" || key === "Tab") view.dispatch({ annotations: isolateHistory.of("after") })
    return
  }
  const ctx = keyContext(table, deps)
  const intent = key === "Tab" ? tabIntent(event, ctx) : cellKeyIntent(event, ctx)
  // Finish the typing run on cell moves/exits so each cell stays its own undo step;
  // in-cell `<br>` insertion stays in the active cell's typing flow.
  if ((key === "Enter" || key === "Tab") && intent?.kind !== "insert-break") {
    view.dispatch({ annotations: isolateHistory.of("after") })
  }
  if (!intent) return
  event.preventDefault()
  run(intent, table, deps)
}
