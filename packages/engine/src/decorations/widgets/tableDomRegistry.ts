import type { EditorView } from "@codemirror/view"
import type { CellParseOptions } from "../../parse/cell"
import { tableCellAt, type TableData } from "../../tables/model"
import type { BlockSelectionDragHandle } from "./blockDragController"
import { renderCellSlot, tableCellElements, type ResolveSrc } from "./tableCell"

export type ResolveReference = CellParseOptions["resolveReference"]

export const TABLE_INPUT_CLASS = "omd-table-cell-input"

export function isActiveTableInputEventTarget(target: EventTarget | null): boolean {
  const element = target instanceof Element
    ? target
    : target instanceof Node
      ? target.parentElement
      : null
  const input = element?.closest(`.${TABLE_INPUT_CLASS}`)
  const host = input?.closest(".omd-block-body")
  return Boolean(input && host instanceof HTMLElement && tableInputControllers.get(host)?.input === input)
}

export interface TableWidgetHost {
  readonly table: TableData
  readonly src: string
  readonly view: EditorView | undefined
  readonly resolveSrc?: ResolveSrc
  readonly cellOptions: CellParseOptions
  livePos(): number
}

export interface TableInputController {
  readonly input: HTMLInputElement
  readonly host: HTMLElement
  readonly row: number
  readonly column: number
  composing: boolean
  committing: boolean
  revision: number
  paint(): void
  focusAt(clientX?: number, clientY?: number, cellCaret?: number, clickDetail?: number): void
  destroy(): void
}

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
    tableCellAt(owner.table, row, column),
    owner.resolveSrc,
    owner.cellOptions,
  )
}
