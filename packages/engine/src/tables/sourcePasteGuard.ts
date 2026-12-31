import { syntaxTree } from "@codemirror/language"
import type { EditorState } from "@codemirror/state"
import type { SyntaxNode } from "@lezer/common"
import { isLivePreview } from "../modes/livePreview"
import {
  ensurePipelessBoundaryPipes,
  sanitizeTableCellInsert,
  type TableSourceChange,
} from "./edit"
import { tableDataFromNode, type TableData, type TableRowData } from "./model"
import { isTableShownAsSource } from "./sourceReveal"

export interface SourceTablePastePlan {
  readonly changes: readonly TableSourceChange[]
  readonly caret: number
}

interface SourceCellSlot {
  readonly row: TableRowData
  readonly column: number
  readonly slotFrom: number
  readonly slotTo: number
}

interface MatchedSourceCellSlot extends SourceCellSlot {
  readonly tableFrom: number
}

function directChildren(node: SyntaxNode, name: string): SyntaxNode[] {
  const children: SyntaxNode[] = []
  for (let child = node.firstChild; child; child = child.nextSibling) {
    if (child.name === name) children.push(child)
  }
  return children
}

function findSourceCellSlot(
  tableNode: SyntaxNode,
  data: TableData,
  from: number,
  to: number,
): SourceCellSlot | null {
  const headerNode = directChildren(tableNode, "TableHeader")[0]
  if (!headerNode) return null
  const rowNodes = directChildren(tableNode, "TableRow")
  const rows: readonly [SyntaxNode, TableRowData | undefined][] = [
    [headerNode, data.header],
    ...rowNodes.map((rowNode, index): [SyntaxNode, TableRowData | undefined] => [rowNode, data.rows[index]]),
  ]
  for (const [rowNode, rowData] of rows) {
    if (!rowData) continue
    if (from < rowNode.from || to > rowNode.to) continue
    const pipes = directChildren(rowNode, "TableDelimiter")
    const boundaries = [rowNode.from, ...pipes.map(pipe => pipe.to), rowNode.to]
    const segmentEnds = [...pipes.map(pipe => pipe.from), rowNode.to]
    const first = rowData.leadingPipe ? 1 : 0
    const last = segmentEnds.length - (rowData.trailingPipe ? 1 : 0)
    for (let index = first; index < last; index++) {
      const slotFrom = boundaries[index]
      const slotTo = segmentEnds[index]
      if (from >= slotFrom && to <= slotTo) {
        const column = index - first
        if (!rowData.cells[column]) return null
        return { row: rowData, column, slotFrom, slotTo }
      }
    }
    return null
  }
  return null
}

export function planSourceTableCellPaste(
  state: EditorState,
  from: number,
  to: number,
  insert: string,
): SourceTablePastePlan | null {
  if (from > to || insert.length === 0) return null
  const sanitized = sanitizeTableCellInsert(insert)
  if (sanitized === insert) return null

  const livePreview = Boolean(state.field(isLivePreview, false))
  let match: MatchedSourceCellSlot | null = null
  syntaxTree(state).iterate({
    from,
    to,
    enter: node => {
      if (node.name !== "Table") return
      if (from <= node.from && to >= node.to) return false
      if (from < node.from || to > node.to) return false
      if (livePreview && !isTableShownAsSource(state, node.from, node.to)) return false
      const data = tableDataFromNode(node.node, state)
      if (!data) return false
      const slot = findSourceCellSlot(node.node, data, from, to)
      if (slot) match = { tableFrom: node.from, ...slot }
      return false
    },
  })
  if (!match) return null

  const { tableFrom, row, column, slotFrom, slotTo } = match
  const remaining =
    state.doc.sliceString(slotFrom, from)
    + sanitized
    + state.doc.sliceString(to, slotTo)
  const { changes, leadingPrefixLength } = ensurePipelessBoundaryPipes(
    row,
    [{
      column,
      from,
      to,
      insert: sanitized,
      leavesEmpty: remaining.trim().length === 0,
    }],
    tableFrom,
  )
  const caret = changes.length > 0
    ? changes[0].from + leadingPrefixLength + sanitized.length
    : from
  return { changes, caret }
}
