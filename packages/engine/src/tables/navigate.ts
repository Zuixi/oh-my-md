import { syntaxTree, syntaxTreeAvailable } from "@codemirror/language"
import type { EditorState } from "@codemirror/state"
import type { EditorView } from "@codemirror/view"
import type { SyntaxNode } from "@lezer/common"
import { tableCellAt, tableDataFromNode, tableRowAt, type TableData } from "./model"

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

const GFM_TABLE_WRAP_SELECTOR = ".omd-table:not(.omd-complex-table)"

export function renderedGfmTableWrap(view: EditorView, tableFrom: number): HTMLElement | null {
  for (const wrap of view.dom.querySelectorAll<HTMLElement>(GFM_TABLE_WRAP_SELECTOR)) {
    let pos: number
    try {
      pos = view.posAtDOM(wrap)
    } catch {
      continue
    }
    if (pos === tableFrom) return wrap
  }
  return null
}

export function tableNodeAt(state: EditorState, pos: number): SyntaxNode | null {
  const tree = syntaxTree(state)
  const walk = (side: -1 | 1) => {
    let node: SyntaxNode | null = tree.resolveInner(pos, side)
    while (node && node.name !== "Table") node = node.parent
    return node
  }
  return walk(1) ?? (pos > 0 ? walk(-1) : null)
}

export function tableAt(state: EditorState, pos: number): TableContext | null {
  const probe = Math.min(Math.max(pos, 0), state.doc.length)
  if (!syntaxTreeAvailable(state, Math.min(probe + 1, state.doc.length))) return null
  const node = tableNodeAt(state, probe)
  if (!node) return null
  const data = tableDataFromNode(node, state)
  if (!data) return null
  return { from: node.from, to: node.to, source: state.doc.sliceString(node.from, node.to), data }
}

function slotAt(table: TableContext, row: number, col: number): CellSlot | null {
  const cell = tableCellAt(table.data, row, col)
  if (!cell) return null
  return { row, col, from: table.from + cell.from, to: table.from + cell.to }
}

export function cellAt(state: EditorState, pos: number): CellHit | null {
  const table = tableAt(state, pos)
  if (!table) return null
  const totalRows = table.data.rows.length + 1
  let best: CellSlot | null = null
  let bestDistance = Infinity
  for (let row = 0; row < totalRows; row++) {
    const cells = tableRowAt(table.data, row)!.cells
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

export function nextCellFromHit(hit: CellHit, step: 1 | -1): CellSlot | null {
  const { table, slot } = hit
  const totalRows = table.data.rows.length + 1
  if (step === 1) {
    for (let row = slot.row; row < totalRows; row++) {
      const cells = tableRowAt(table.data, row)!.cells
      const startCol = row === slot.row ? slot.col + 1 : 0
      for (let col = startCol; col < cells.length; col++) {
        const next = slotAt(table, row, col)
        if (next) return next
      }
    }
    return null
  }
  for (let row = slot.row; row >= 0; row--) {
    const cells = tableRowAt(table.data, row)!.cells
    const startCol = row === slot.row ? slot.col - 1 : cells.length - 1
    for (let col = startCol; col >= 0; col--) {
      const prev = slotAt(table, row, col)
      if (prev) return prev
    }
  }
  return null
}

export function cellBelowFromHit(hit: CellHit, dir: 1 | -1): CellSlot | null {
  return slotAt(hit.table, hit.slot.row + dir, hit.slot.col)
}

export function nextCell(state: EditorState, pos: number, step: 1 | -1): CellSlot | null {
  const hit = cellAt(state, pos)
  return hit ? nextCellFromHit(hit, step) : null
}

export function cellBelow(state: EditorState, pos: number, dir: 1 | -1): CellSlot | null {
  const hit = cellAt(state, pos)
  return hit ? cellBelowFromHit(hit, dir) : null
}
