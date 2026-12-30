import { isolateHistory, redo, undo } from "@codemirror/commands"
import type { TransactionSpec } from "@codemirror/state"
import type { EditorView } from "@codemirror/view"
import { markdownSyntaxFacet, type MarkdownSyntaxOptions } from "../../parse/syntaxOptions"
import { exitTableAboveSpec, exitTableBelowSpec } from "../../format/tableKeymap"
import { getTableEditSession } from "../../tables/directEdit"
import { CELL_LINE_BREAK, trimmedCellLeadingOffset } from "../../tables/edit"
import { tableCellAt } from "../../tables/model"
import { tableAt, type TableContext } from "../../tables/navigate"
import { applyTableToolAt } from "../../tables/tools"
import { cellContentBounds } from "./tableCellEdit"
import { stepOverHiddenCellMarks } from "./tableCellProjection"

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
  readonly rows: number
  readonly columns: number
  readonly cell: (row: number, column: number) => string | null
  readonly value: string
  readonly start: number
  readonly end: number
  readonly markdownSyntax?: MarkdownSyntaxOptions
}

export interface CellKeyEvent {
  readonly key: string
  readonly shiftKey: boolean
  readonly ctrlKey: boolean
  readonly metaKey: boolean
  readonly altKey: boolean
}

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
const IME_COMPOSITION_KEYCODE = 229

interface CellLine {
  readonly from: number
  readonly to: number
}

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

function verticalEntryCaret(source: string, colOffset: number, fromAbove: boolean): number {
  const trimmed = source.trimEnd()
  const lines = cellLines(trimmed)
  const line = fromAbove ? lines[0] : lines[lines.length - 1]
  return line.from + Math.min(Math.max(colOffset, 0), line.to - line.from)
}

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
  const leading = trimmedCellLeadingOffset(ctx.value)
  if (event.key === "ArrowLeft") {
    if (ctx.start <= leading) {
      const prev = neighbor(ctx, -1)
      return prev && { kind: "move", ...prev, caret: clampCaret(ctx.cell(prev.row, prev.column), Infinity) }
    }
    const step = stepOverHiddenCellMarks(ctx.value, ctx.start, -1, { markdownSyntax: ctx.markdownSyntax })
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
    const step = stepOverHiddenCellMarks(ctx.value, ctx.start, 1, { markdownSyntax: ctx.markdownSyntax })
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
  readonly repaint: () => void
  readonly commit: (value: string) => void
  readonly close: (extraSpec?: TransactionSpec) => void
  readonly activate: (row: number, column: number, table: TableContext, caret?: number) => void
  readonly openNewRowCell: (table: TableContext, row: number) => boolean
}

function keyContext(table: TableContext, deps: CellKeyDeps): CellKeyContext {
  const { input } = deps
  return {
    row: deps.row,
    column: deps.column,
    rows: table.data.rows.length + 1,
    columns: table.data.header.cells.length,
    cell: (row, column) => tableCellAt(table.data, row, column)?.source ?? null,
    value: input.value,
    start: input.selectionStart ?? 0,
    end: input.selectionEnd ?? input.selectionStart ?? 0,
    markdownSyntax: deps.view.state.facet(markdownSyntaxFacet),
  }
}

function appendRow(table: TableContext, deps: CellKeyDeps): void {
  const { view } = deps
  deps.close()
  if (!applyTableToolAt(view, table.from, table.source, table.data, table.data.rows.length, 0, "insert-row")) {
    view.focus()
    return
  }
  const next = tableAt(view.state, table.from)
  if (!next) {
    view.focus()
    return
  }
  if (deps.openNewRowCell(next, next.data.rows.length)) {
    return
  }
  const created = next.data.rows[next.data.rows.length - 1]?.cells[0]
  if (created) view.dispatch({ selection: { anchor: next.from + created.from }, scrollIntoView: true })
  view.focus()
}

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
  const exitSpec = intent.kind === "exit-below"
    ? exitTableBelowSpec(view.state, table)
    : exitTableAboveSpec(table)
  deps.close({ ...exitSpec, scrollIntoView: true })
  view.focus()
}

function tabIntent(event: CellKeyEvent, ctx: CellKeyContext): CellKeyIntent | null {
  const target = neighbor(ctx, event.shiftKey ? -1 : 1)
  if (target) return { kind: "move", ...target }
  return event.shiftKey ? null : { kind: "append-row" }
}

export function handleCellKeyDown(event: KeyboardEvent, deps: CellKeyDeps): void {
  if (deps.composing() || event.isComposing || event.keyCode === IME_COMPOSITION_KEYCODE) return
  const { view } = deps
  const key = event.key
  if ((event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey && key.toLowerCase() === "a") {
    event.preventDefault()
    const { from, to } = cellContentBounds(deps.input.value)
    deps.input.setSelectionRange(from, to)
    deps.repaint()
    return
  }
  if ((event.metaKey || event.ctrlKey) && key.toLowerCase() === "z") {
    event.preventDefault()
    if (event.shiftKey) redo(view)
    else undo(view)
    return
  }
  if (event.ctrlKey && !event.metaKey && !event.shiftKey && key.toLowerCase() === "y") {
    event.preventDefault()
    redo(view)
    return
  }
  if (key === "Escape") {
    event.preventDefault()
    const tableFrom = getTableEditSession(view.state)?.target.tableFrom
    const validAnchor = tableFrom !== undefined && tableFrom >= 0 && tableFrom <= view.state.doc.length
    deps.close(validAnchor ? { selection: { anchor: tableFrom }, scrollIntoView: false } : undefined)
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
  if ((key === "Enter" || key === "Tab") && (intent === null || intent.kind === "move" || intent.kind === "move-caret")) {
    view.dispatch({ annotations: isolateHistory.of("after") })
  }
  if (!intent) return
  event.preventDefault()
  run(intent, table, deps)
}
