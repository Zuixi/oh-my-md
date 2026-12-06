import type { EditorState } from "@codemirror/state"
import { syntaxTree, syntaxTreeAvailable } from "@codemirror/language"
import type { SyntaxNode } from "@lezer/common"
import { tableDataFromNode, type TableData, type TableRowData } from "./model"

export interface TableContext {
  readonly from: number
  readonly to: number
  readonly source: string
  readonly data: TableData
}

export interface CellSlot {
  readonly row: number
  readonly col: number
  readonly from: number
  readonly to: number
}

export interface CellHit {
  readonly table: TableContext
  readonly slot: CellSlot
}

/**
 * 光标所在的 Table 节点。
 *
 * `side = 1`（向前看）会跳过任何 `to <= pos` 的节点，所以在表尾边界（`pos === Table.to`，
 * 末行 End / Cmd+→ 可达）它直接越过整张表、返回 null —— 而装饰层刻意把两个边界都算作
 * "在表内"（blockWidget.ts::blockSelected）。边界上退回 `side = -1`（向后看）再试一次，
 * 让查询层与装饰层对"在表内"的判定一致。
 */
export function tableNodeAt(state: EditorState, pos: number): SyntaxNode | null {
  const tree = syntaxTree(state)
  const walk = (side: -1 | 1) => {
    let node: SyntaxNode | null = tree.resolveInner(pos, side)
    while (node && node.name !== "Table") node = node.parent
    return node
  }
  return walk(1) ?? (pos > 0 ? walk(-1) : null)
}

/**
 * 便宜的"表格在哪"查询：只走到 `Table` 节点取起点，**不构建 `TableData`**。
 * 浮层工具栏每次 ViewUpdate 都要判断"光标是否还在表内"，而它只需要那个起点；
 * 走 `tableAt` 会为每个单元格做一次 sliceString —— 大表上是逐键 O(单元格数)。
 */
export function tableStartAt(state: EditorState, pos: number): number | null {
  const probe = Math.min(Math.max(pos, 0), state.doc.length)
  if (!syntaxTreeAvailable(state, Math.min(probe + 1, state.doc.length))) return null
  return tableNodeAt(state, probe)?.from ?? null
}

/** 只读查询：树未覆盖 pos 时返回 null（绝不推进解析）。 */
export function tableAt(state: EditorState, pos: number): TableContext | null {
  const probe = Math.min(Math.max(pos, 0), state.doc.length)
  if (!syntaxTreeAvailable(state, Math.min(probe + 1, state.doc.length))) return null
  const node = tableNodeAt(state, probe)
  if (!node) return null
  const data = tableDataFromNode(node, state)
  if (!data) return null
  return { from: node.from, to: node.to, source: state.doc.sliceString(node.from, node.to), data }
}

function rowAt(data: TableData, row: number): TableRowData | null {
  if (row === 0) return data.header
  return data.rows[row - 1] ?? null
}

function slotAt(table: TableContext, row: number, col: number): CellSlot | null {
  const cell = rowAt(table.data, row)?.cells[col]
  if (!cell) return null
  return { row, col, from: table.from + cell.from, to: table.from + cell.to }
}

/**
 * Return the cell covering (or closest to) `pos`. Positions on pipes or the
 * delimiter row snap to the nearest cell, breaking ties to the left.
 */
export function cellAt(state: EditorState, pos: number): CellHit | null {
  const table = tableAt(state, pos)
  if (!table) return null
  const totalRows = table.data.rows.length + 1
  let best: CellSlot | null = null
  let bestDistance = Infinity
  for (let row = 0; row < totalRows; row++) {
    const cells = rowAt(table.data, row)!.cells
    for (let col = 0; col < cells.length; col++) {
      const cell = cells[col]
      if (!cell) continue
      const from = table.from + cell.from
      const to = table.from + cell.to
      if (pos >= from && pos <= to) {
        return { table, slot: { row, col, from, to } }
      }
      const d = pos < from ? from - pos : pos - to
      if (d < bestDistance || (d === bestDistance && best !== null && from < best.from)) {
        best = { row, col, from, to }
        bestDistance = d
      }
    }
  }
  return best ? { table, slot: best } : null
}

/** Walk forward or backward across present cells using an already-resolved `CellHit`. */
export function nextCellFromHit(hit: CellHit, step: 1 | -1): CellSlot | null {
  const { table, slot } = hit
  const totalRows = table.data.rows.length + 1
  if (step === 1) {
    for (let row = slot.row; row < totalRows; row++) {
      const cells = rowAt(table.data, row)!.cells
      const startCol = row === slot.row ? slot.col + 1 : 0
      for (let col = startCol; col < cells.length; col++) {
        const next = slotAt(table, row, col)
        if (next) return next
      }
    }
    return null
  }
  for (let row = slot.row; row >= 0; row--) {
    const cells = rowAt(table.data, row)!.cells
    const startCol = row === slot.row ? slot.col - 1 : cells.length - 1
    for (let col = startCol; col >= 0; col--) {
      const prev = slotAt(table, row, col)
      if (prev) return prev
    }
  }
  return null
}

/** Move vertically in the same column using an already-resolved `CellHit`. */
export function cellBelowFromHit(hit: CellHit, dir: 1 | -1): CellSlot | null {
  return slotAt(hit.table, hit.slot.row + dir, hit.slot.col)
}

export function nextCell(state: EditorState, pos: number, step: 1 | -1): CellSlot | null {
  const hit = cellAt(state, pos)
  return hit ? nextCellFromHit(hit, step) : null
}

/** Move vertically in the same column; returns `null` out of bounds or on a missing ragged cell. */
export function cellBelow(state: EditorState, pos: number, dir: 1 | -1): CellSlot | null {
  const hit = cellAt(state, pos)
  return hit ? cellBelowFromHit(hit, dir) : null
}
