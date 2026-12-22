import { Prec, type EditorState, type TransactionSpec } from "@codemirror/state"
import { keymap, type Command, type EditorView } from "@codemirror/view"
import { syntaxTreeAvailable } from "@codemirror/language"
import {
  cellAt,
  cellBelowFromHit,
  nextCellFromHit,
  tableAt,
  type CellSlot,
  type TableContext,
} from "../tables/navigate"
import { insertTableRow } from "../tables/edit"
import { isTableShownAsSource } from "../tables/sourceReveal"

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

/** 单元格内容起点：跳过源码前导空格（TableCell 节点可能含首空格）。 */
function contentStart(state: EditorState, slot: CellSlot): number {
  const text = state.doc.sliceString(slot.from, slot.to)
  return slot.from + (text.length - text.trimStart().length)
}

/** Append a row to the end of `table` and place the caret in its first cell. */
function appendRowForTable(table: TableContext): TransactionSpec | null {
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
  }
}

function exitTableForTable(state: EditorState, table: TableContext): TransactionSpec {
  const at = state.doc.length === table.to ? table.to : table.to + 1
  // If a blank line already follows the table, step into it idempotently instead of adding another.
  if (at < state.doc.length && state.doc.sliceString(at, at + 1) === "\n") {
    return { selection: { anchor: at } }
  }
  const insert = at >= state.doc.length ? "\n\n" : "\n"
  return {
    changes: { from: at, to: at, insert },
    selection: { anchor: at + insert.length },
  }
}

/**
 * 语法树尚未覆盖光标时的兜底：行首形状表明"这行是表格行"，但查不到 Table 节点
 * （大文档刚打开 / 刚滚到未解析区 / 刚粘贴），此时 Tab 必须**吞掉**而不是穿透。
 *
 * 穿透路径是 `defaultKeymap` 的 indentMore：它会把空白写进表格行首、破坏表格结构，
 * 而且用户看不到任何提示。吞掉最多让用户再按一次。
 *
 * 只在"树答不上来"时启用这条启发式（与 autoPair 的 fail-safe 同思路），树可用时
 * 一律以语法树为准 —— 否则任何以 `|` 开头的普通段落都会被误吞 Tab。
 * Enter / Shift-Enter 刻意**不**走这条兜底：换行是用户可见、可撤销的常规编辑，
 * 吞掉它比让用户重敲一次更意外。
 */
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
  const next = nextCellFromHit(hit, 1)
  return next ? caret(contentStart(state, next)) : appendRowForTable(hit.table)
}

export function tablePrevCellSpec(state: EditorState): TransactionSpec | null {
  const pos = state.selection.main.head
  const hit = cellAt(state, pos)
  if (!hit) return unresolvedTableRowSpec(state, pos)
  const prev = nextCellFromHit(hit, -1)
  return prev ? caret(contentStart(state, prev)) : null
}

/**
 * Enter: move to the cell below in the same column, or exit into a blank
 * paragraph after the table when on the final row / ragged last cell.
 */
export function tableNextRowSpec(state: EditorState): TransactionSpec | null {
  const pos = state.selection.main.head
  const hit = cellAt(state, pos)
  if (!hit) return null
  // A source-revealed table (explicit `</>` or authored by typing) keeps plain Enter as a
  // normal newline so raw rows can be typed; rendered tables keep cell navigation/exit.
  if (isTableShownAsSource(state, hit.table.from, hit.table.to)) return null
  const below = cellBelowFromHit(hit, 1)
  return below ? caret(contentStart(state, below)) : exitTableForTable(state, hit.table)
}

const CELL_LINE_BREAK = "<br>"

export function tablePrevRowSpec(state: EditorState): TransactionSpec | null {
  const pos = state.selection.main.head
  const hit = cellAt(state, pos)
  if (!hit) return null
  const above = cellBelowFromHit(hit, -1)
  return above ? caret(contentStart(state, above)) : null
}

/** Shift-Enter inside a source-mode table cell inserts `<br>` (never a raw newline). */
export function tableCellBreakSpec(state: EditorState): TransactionSpec | null {
  const sel = state.selection.main
  const hit = cellAt(state, sel.head)
  if (!hit) return null
  if (sel.from < hit.slot.from || sel.to > hit.slot.to) return { selection: state.selection }
  return {
    changes: { from: sel.from, to: sel.to, insert: CELL_LINE_BREAK },
    selection: { anchor: sel.from + CELL_LINE_BREAK.length },
  }
}

export function exitTableSpec(state: EditorState): TransactionSpec | null {
  const table = tableAt(state, state.selection.main.head)
  return table ? exitTableForTable(state, table) : null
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
  // Consume Shift-Tab even in cell (0, 0) so browser focus does not escape the editor.
  const prev = nextCellFromHit(hit, -1)
  if (prev) target.dispatch(caret(contentStart(target.state, prev)))
  return true
}

// Prec.highest and registered before codeLine/fence/quote/list so table bindings win inside tables.
export const tableKeymap = Prec.highest(keymap.of([
  { key: "Tab", run: dispatchSpec(tableNextCellSpec) },
  { key: "Shift-Tab", run: tablePrevCellCommand },
  { key: "Enter", run: dispatchSpec(tableNextRowSpec) },
  { key: "Shift-Enter", run: dispatchSpec(tableCellBreakSpec) },
  { key: "Mod-Enter", run: dispatchSpec(exitTableSpec) },
]))
