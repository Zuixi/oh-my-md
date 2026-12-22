import type { SyntaxNode } from "@lezer/common"
import { ViewPlugin, type EditorView, type ViewUpdate } from "@codemirror/view"
import { syntaxTree, syntaxTreeAvailable } from "@codemirror/language"
import { getTableEditSession } from "../../tables/directEdit"
import { cellAt, type TableContext } from "../../tables/navigate"
import { isTableShownAsSource } from "../../tables/sourceReveal"

export interface OpenTableCellOptions {
  /** Also move the outer editor selection to `table.from` in the same `beginTableEdit` dispatch. */
  readonly anchorAtTable?: boolean
  /** Scroll the opened cell element into view (`block: "nearest"`). */
  readonly scrollTargetCell?: boolean
}

export type RenderedTableCellOpener = (
  view: EditorView,
  host: HTMLElement,
  row: number,
  column: number,
  table: TableContext,
  clientX?: number,
  clientY?: number,
  /** Cell-relative caret offset preserving external jumps (footnote back-jump / goto-line). */
  cellCaret?: number,
  clickDetail?: number,
  options?: OpenTableCellOptions,
) => unknown

let renderedTableCellOpener: RenderedTableCellOpener | null = null
const tableSelectionDragViews = new WeakSet<EditorView>()

/** Called by `tableSelection.ts` while a rendered-table pointer drag owns the window listeners. */
export function setTableSelectionDragActive(view: EditorView, active: boolean): void {
  if (active) tableSelectionDragViews.add(view)
  else tableSelectionDragViews.delete(view)
}

/** Click and keyboard entry share `tableInputController`'s cell opener. */
export function bindRenderedTableCellOpener(opener: RenderedTableCellOpener): void {
  renderedTableCellOpener = opener
}

export function openRenderedTableCell(
  view: EditorView,
  table: TableContext,
  row: number,
  column: number,
  cellCaret?: number,
  options?: OpenTableCellOptions,
): boolean {
  // Source-revealed tables have no rendered widget and must never get a cell input.
  if (isTableShownAsSource(view.state, table.from, table.to)) return false
  const host = renderedTableBody(view, table.from)
  if (!host || !renderedTableCellOpener) return false
  return Boolean(
    renderedTableCellOpener(view, host, row, column, table, undefined, undefined, cellCaret, undefined, options),
  )
}

function renderedTableBody(view: EditorView, tableFrom: number): HTMLElement | null {
  for (const wrap of view.dom.querySelectorAll<HTMLElement>(".omd-table")) {
    let pos: number
    try {
      pos = view.posAtDOM(wrap)
    } catch {
      continue
    }
    if (pos !== tableFrom) continue
    return wrap.querySelector<HTMLElement>(".omd-block-body")
  }
  return null
}

/** Collapsed caret strictly inside a rendered table, with no live cell session. */
function caretInsideUnrevealedTable(view: EditorView) {
  const state = view.state
  if (state.readOnly || tableSelectionDragViews.has(view)) return null
  const selection = state.selection.main
  if (!selection.empty || getTableEditSession(state)) return null
  // Cheap `Table` node probe before `cellAt`, which builds `TableData` (one
  // `sliceString` per cell) on every keystroke: a caret outside any table, on the
  // table's start boundary or in a source-revealed table is decidable from the node.
  // `side = -1` also catches the `head === Table.to` end boundary that `side = 1`
  // skips, which the checks below treat as inside the table.
  if (!syntaxTreeAvailable(state, Math.min(selection.head + 1, state.doc.length))) return null
  let table: SyntaxNode | null = syntaxTree(state).resolveInner(selection.head, -1)
  while (table && table.name !== "Table") table = table.parent
  if (!table || selection.head <= table.from || selection.head > table.to) return null
  if (isTableShownAsSource(state, table.from, table.to)) return null
  return cellAt(state, selection.head)
}

/** Next frame after an in-table caret closed the session: reopen with the click opener and park on `table.from`. */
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
    if (!renderedTableBody(view, table.from)) return
    const cellCaret = Math.min(Math.max(view.state.selection.main.head - slot.from, 0), slot.to - slot.from)
    openRenderedTableCell(view, table, slot.row, slot.col, cellCaret, {
      anchorAtTable: true,
      scrollTargetCell: true,
    })
  }
})
