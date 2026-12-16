import { cellEdgeOffsetAt, spanOffsetAtPoint } from "./tableCellHit"
import {
  renderEditableCell,
  type EditableCellOptions,
  type EditableCellSelection,
} from "./tableCellProjection"
import {
  bindRenderedTableCellOpener,
  openRenderedTableCell,
  setTableSelectionDragActive,
  tableCaretFollower,
  type OpenTableCellOptions,
  type RenderedTableCellOpener,
} from "./tableCaretFollower"

export {
  bindRenderedTableCellOpener,
  openRenderedTableCell,
  renderEditableCell,
  setTableSelectionDragActive,
  tableCaretFollower,
  type EditableCellOptions,
  type EditableCellSelection,
  type OpenTableCellOptions,
  type RenderedTableCellOpener,
}

const INPUT_ANCHOR_PX = "1px"

export interface EditableCellSyncOptions extends EditableCellOptions {
  readonly composing?: boolean
  readonly readOnly?: boolean
}

interface SyncSnapshot {
  readonly source: string
  readonly selStart: number
  readonly selEnd: number
  readonly composing: boolean
  readonly resolveSrc: EditableCellOptions["resolveSrc"]
  readonly resolveReference: EditableCellOptions["resolveReference"]
  readonly readOnly: boolean
}

interface InputAnchorOffset {
  readonly left: number
  readonly top: number
}

const lastSyncSnapshots = new WeakMap<HTMLElement, SyncSnapshot>()
const lastInputPositions = new WeakMap<HTMLInputElement, InputAnchorOffset>()

export function cellSourceOffsetAt(root: HTMLElement, clientX: number, clientY: number): number | null {
  if (typeof document.elementFromPoint !== "function") return null
  const hit = document.elementFromPoint(clientX, clientY)
  if (!(hit instanceof Element) || !root.contains(hit)) return null
  const span = nearestOffsetHost(hit, root)
  if (!span) return null
  const from = Number(span.dataset.from)
  const to = Number(span.dataset.to)
  if (!Number.isInteger(from) || !Number.isInteger(to) || to < from) return null
  return spanOffsetAtPoint(span, from, to, clientX, clientY)
}

export function trimmedCellCaret(source: string): number {
  return source.length - source.trimStart().length
}

export function freezeEditableTableColumns(cell: HTMLElement): HTMLTableColElement | null {
  // Pixel width snapshot is freed when the session closes; avoids column jitter while editing.
  const table = cell.closest("table")
  if (!table) return null
  const widths = [...table.querySelectorAll("thead th")].map(th => th.getBoundingClientRect().width)
  const group = document.createElement("colgroup")
  for (const width of widths) {
    const column = document.createElement("col")
    column.style.width = `${width}px`
    group.appendChild(column)
  }
  table.prepend(group)
  return group
}

export function mountEditableCell(cell: HTMLElement, input: HTMLInputElement): HTMLElement {
  lastInputPositions.delete(input)
  const projection = document.createElement("div")
  projection.className = "omd-table-cell-view"
  input.style.position = "absolute"
  input.style.width = INPUT_ANCHOR_PX
  input.style.height = INPUT_ANCHOR_PX
  input.style.opacity = "0"
  cell.style.position = "relative"
  cell.replaceChildren(projection, input)
  return projection
}

function sameSyncSnapshot(prev: SyncSnapshot, next: SyncSnapshot): boolean {
  return prev.source === next.source
    && prev.selStart === next.selStart
    && prev.selEnd === next.selEnd
    && prev.composing === next.composing
    && prev.resolveSrc === next.resolveSrc
    && prev.resolveReference === next.resolveReference
    && prev.readOnly === next.readOnly
}

export function syncEditableCell(
  projection: HTMLElement,
  cell: HTMLElement,
  input: HTMLInputElement,
  options?: EditableCellSyncOptions,
): void {
  const start = input.selectionStart ?? trimmedCellCaret(input.value)
  const end = input.selectionEnd ?? start
  const snapshot: SyncSnapshot = {
    source: input.value,
    selStart: start,
    selEnd: end,
    composing: options?.composing ?? false,
    resolveSrc: options?.resolveSrc,
    resolveReference: options?.resolveReference,
    readOnly: options?.readOnly ?? false,
  }
  const previous = lastSyncSnapshots.get(projection)
  if (previous && projection.childNodes.length > 0 && sameSyncSnapshot(previous, snapshot)) {
    return
  }
  const hasSelection = end > start
  const caret = hasSelection ? -1 : start
  renderEditableCell(
    projection,
    input.value,
    caret,
    options,
    hasSelection ? { from: start, to: end } : undefined,
  )
  positionTableCellInput(cell, input)
  lastSyncSnapshots.set(projection, snapshot)
}

function wordRangeAt(text: string, offset: number): { from: number; to: number } {
  if (text.length === 0) return { from: 0, to: 0 }
  const clamped = Math.min(Math.max(offset, 0), text.length)
  const isWord = (ch: string) => /[\p{L}\p{N}_]/u.test(ch)
  const isSpace = (ch: string) => /\s/.test(ch)
  const pivot = clamped < text.length ? clamped : clamped - 1
  const kind = isWord(text[pivot]) ? isWord : isSpace(text[pivot]) ? isSpace : null
  if (!kind) return { from: pivot, to: pivot + 1 }
  let from = pivot
  let to = pivot + 1
  while (from > 0 && kind(text[from - 1])) from--
  while (to < text.length && kind(text[to])) to++
  return { from, to }
}

export function focusEditableCell(
  projection: HTMLElement,
  cell: HTMLElement,
  input: HTMLInputElement,
  clientX: number | undefined,
  clientY: number | undefined,
  options?: EditableCellSyncOptions,
  cellCaret?: number,
  clickDetail = 1,
): void {
  if (projection.childNodes.length === 0) {
    const start = trimmedCellCaret(input.value)
    input.setSelectionRange(start, start)
    if (cellCaret === undefined && clientX !== undefined && clientY !== undefined) {
      // Initial pointer entry hits a folded cell; render with caret = -1 so leading
      // entities/links/emojis do not unfold at offset 0 and shift the text under (clientX, clientY).
      lastSyncSnapshots.delete(projection)
      renderEditableCell(projection, input.value, -1, options)
      positionTableCellInput(cell, input)
    } else {
      syncEditableCell(projection, cell, input, options)
    }
  }
  input.focus()
  // A press beside the glyphs (cell padding, past the end of a line) has no span under it:
  // snap to the nearest edge instead of falling back to the cell start.
  const hit = clientX !== undefined && clientY !== undefined
    ? cellSourceOffsetAt(projection, clientX, clientY)
      ?? cellEdgeOffsetAt(projection, clientX, clientY, input.value)
    : null
  const caret = hit
    ?? (cellCaret !== undefined ? Math.min(Math.max(cellCaret, 0), input.value.length) : null)
    ?? trimmedCellCaret(input.value)
  if (clickDetail >= 3) {
    input.setSelectionRange(0, input.value.length)
  } else if (clickDetail === 2) {
    const { from, to } = wordRangeAt(input.value, caret)
    input.setSelectionRange(from, to)
  } else {
    input.setSelectionRange(caret, caret)
  }
  syncEditableCell(projection, cell, input, options)
}

function positionTableCellInput(cell: HTMLElement, input: HTMLInputElement): void {
  const anchor = cell.querySelector<HTMLElement>(".omd-table-caret, .omd-table-cell-selected")
  if (!anchor) return
  const cellRect = cell.getBoundingClientRect()
  const anchorRect = anchor.getBoundingClientRect()
  const left = anchorRect.left - cellRect.left
  const top = anchorRect.top - cellRect.top
  const prev = lastInputPositions.get(input)
  if (prev && prev.left === left && prev.top === top) return
  lastInputPositions.set(input, { left, top })
  input.style.left = `${left}px`
  input.style.top = `${top}px`
}

function nearestOffsetHost(hit: Element, root: HTMLElement): HTMLElement | null {
  const closest = hit.closest<HTMLElement>("[data-from]")
  if (closest && root.contains(closest)) return closest
  let cursor: Element | null = hit
  while (cursor && cursor !== root) {
    const previous = cursor.previousElementSibling
    if (previous instanceof HTMLElement && previous.matches("[data-from]")) return previous
    cursor = cursor.parentElement
  }
  return null
}
