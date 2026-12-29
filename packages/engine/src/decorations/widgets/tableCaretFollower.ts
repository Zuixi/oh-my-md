import { syntaxTree, syntaxTreeAvailable } from "@codemirror/language"
import { ViewPlugin, type EditorView, type ViewUpdate } from "@codemirror/view"
import type { SyntaxNode } from "@lezer/common"
import { getTableEditSession } from "../../tables/directEdit"
import { cellAt, renderedGfmTableWrap } from "../../tables/navigate"
import { isTableShownAsSource } from "../../tables/sourceReveal"
import { openRenderedTableCell } from "./tableInputController"

const tableSelectionDragViews = new WeakSet<EditorView>()

export function setTableSelectionDragActive(view: EditorView, active: boolean): void {
  if (active) tableSelectionDragViews.add(view)
  else tableSelectionDragViews.delete(view)
}

function caretInsideUnrevealedTable(view: EditorView) {
  const state = view.state
  if (state.readOnly || tableSelectionDragViews.has(view)) return null
  const selection = state.selection.main
  if (!selection.empty || getTableEditSession(state)) return null
  if (!syntaxTreeAvailable(state, Math.min(selection.head + 1, state.doc.length))) return null
  let table: SyntaxNode | null = syntaxTree(state).resolveInner(selection.head, -1)
  while (table && table.name !== "Table") table = table.parent
  if (
    !table
    || selection.head <= table.from
    || selection.head > table.to
    || (selection.head === table.to && table.to === state.doc.length)
  ) return null
  if (isTableShownAsSource(state, table.from, table.to)) return null
  return cellAt(state, selection.head)
}

export const tableCaretFollower = ViewPlugin.fromClass(class {
  private frame: number | null = null
  private destroyed = false

  update(update: ViewUpdate) {
    if (this.destroyed || (!update.selectionSet && !update.docChanged)) return
    this.schedule(update.view)
  }

  destroy() {
    this.destroyed = true
    if (this.frame !== null) cancelAnimationFrame(this.frame)
    this.frame = null
  }

  private schedule(view: EditorView) {
    if (this.frame !== null || !caretInsideUnrevealedTable(view)) return
    this.frame = requestAnimationFrame(() => {
      this.frame = null
      if (!this.destroyed) this.follow(view)
    })
  }

  private follow(view: EditorView) {
    const hit = caretInsideUnrevealedTable(view)
    if (!hit) return
    const { table, slot } = hit
    if (!renderedGfmTableWrap(view, table.from)) return
    const cellCaret = Math.min(Math.max(view.state.selection.main.head - slot.from, 0), slot.to - slot.from)
    openRenderedTableCell(view, table, slot.row, slot.col, cellCaret, {
      anchorAtTable: true,
      scrollTargetCell: true,
    })
  }
})
