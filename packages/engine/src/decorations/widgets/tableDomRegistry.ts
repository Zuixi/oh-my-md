import type { EditorView } from "@codemirror/view"
import type { CellParseOptions } from "../../parse/cell"
import type { TableData } from "../../tables/model"
import { renderCellSlot, tableCellDataRows, tableCellElements, type ResolveSrc } from "./tableCell"
import type { BlockSelectionDragHandle } from "./blockDragController"

export type ResolveReference = CellParseOptions["resolveReference"]

export const TABLE_INPUT_CLASS = "omd-table-cell-input"
export const TABLE_INPUT_EVENT_TYPES = new Set([
  "keydown", "keyup", "keypress", "beforeinput", "input", "paste", "click",
  "compositionstart", "compositionupdate", "compositionend",
])

/** Narrow host contract shared between `TableWidget`, `tableInputController`, and `tableToolbar`. */
export interface TableWidgetHost {
  readonly table: TableData
  readonly src: string
  readonly view: EditorView | undefined
  readonly resolveSrc?: ResolveSrc
  readonly resolveReference?: ResolveReference
  readonly directEdit: boolean
  readonly targetRow: number
  readonly targetCol: number
  hasRowCol(): boolean
  livePos(): number
  setTargetCell(wrap: HTMLElement, row: number, col: number): void
}

export interface TableInputController {
  readonly input: HTMLInputElement
  readonly host: HTMLElement
  readonly row: number
  readonly column: number
  composing: boolean
  /** True while `commit()` dispatches its own table input transaction. */
  committing: boolean
  /** Session revision this controller last saw; a mismatch means history moved the doc. */
  revision: number
  paint(): void
  focusAt(clientX?: number, clientY?: number, cellCaret?: number, clickDetail?: number): void
  destroy(): void
}

/**
 * DOM event listeners are attached by the widget instance that ran `toDOM`/`renderInto`,
 * while CodeMirror pass-1 reuse (`updateDOM`) swaps `tile.widget` to a newer instance.
 * Listeners therefore resolve the current owner from the DOM container (`wrap` or
 * `.omd-block-body`) rather than closing over `this`.
 */
export const domOwner = new WeakMap<HTMLElement, TableWidgetHost>()
export const tableInputControllers = new WeakMap<HTMLElement, TableInputController>()
export const viewInputControllers = new WeakMap<EditorView, TableInputController>()
export const hostDragHandles = new WeakMap<HTMLElement, BlockSelectionDragHandle>()

let tableInputControllerCount = 0

export function incrementTableInputControllerCount(): void {
  tableInputControllerCount++
}

export function decrementTableInputControllerCount(): void {
  tableInputControllerCount--
}

export function activeTableInputControllerCountForTest(): number {
  return tableInputControllerCount
}

export function ownTableDom(widget: TableWidgetHost, dom: HTMLElement): void {
  domOwner.set(dom, widget)
  const body = dom.querySelector<HTMLElement>(".omd-block-body")
  if (body) domOwner.set(body, widget)
}

export function releaseTableDom(widget: TableWidgetHost, dom: HTMLElement): void {
  if (domOwner.get(dom) === widget) domOwner.delete(dom)
  const body = dom.querySelector<HTMLElement>(".omd-block-body")
  if (body && domOwner.get(body) === widget) domOwner.delete(body)
}

export function restoreTableCell(host: HTMLElement, row: number, column: number): void {
  const owner = domOwner.get(host)
  const el = tableCellElements(host)[row]?.[column]
  if (!owner || !el) return
  renderCellSlot(
    el,
    tableCellDataRows(owner.table)[row]?.[column] ?? null,
    owner.resolveSrc,
    owner.resolveReference,
  )
}
