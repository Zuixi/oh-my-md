import type { StateEffect } from "@codemirror/state"
import type { EditorView } from "@codemirror/view"
import { BoundedLru } from "../../cache/boundedLru"
import { CELL_HIDDEN_NODES, cellHtmlBreakTag, cellLanguage, type CellParseOptions } from "../../parse/cell"
import { decodeHtmlEntity } from "../../parse/entities"
import { escapeParts } from "../../semantic/breaks"
import { parseSafeHtmlImgTag } from "../../semantic/htmlImg"
import { imageParts } from "../../semantic/image"
import { linkParts } from "../../semantic/link"
import { stringReferenceContext, type MarkdownReferenceContext } from "../../semantic/references"
import { trimmedCellLeadingOffset } from "../../tables/edit"
import type { TableCellData } from "../../tables/model"
import type { TableContext } from "../../tables/navigate"
import {
  domCaretPoint,
  resolveOutsideWidgetPointer,
  startBlockSelectionDrag,
  type BlockSelectionDragHandle,
  type DomCaretPoint,
} from "./blockDragController"
import { setTableSelectionDragActive } from "./tableCaretFollower"

export const TABLE_POINTER_DRIFT_PX = 4
const MAX_ALIGN_CACHE_ENTRIES = 256
const MAX_ALIGN_CACHE_GLYPHS = 65_536

export interface TableCellSlot {
  readonly element: HTMLTableCellElement
  readonly row: number
  readonly column: number
}

export function tableCellSlotAt(target: EventTarget | null): TableCellSlot | null {
  if (!(target instanceof Element)) return null
  const element = target.closest<HTMLTableCellElement>("td, th")
  if (!element) return null
  const row = element.parentElement instanceof HTMLTableRowElement
    ? element.parentElement.rowIndex
    : 0
  return { element, row, column: element.cellIndex }
}

export function cellVisibleSourceOffset(
  source: string,
  visible: string,
  index: number,
  resolveReference?: CellParseOptions["resolveReference"],
): number {
  const target = Math.max(0, Math.min(index, visible.length))
  const glyphs = alignVisibleGlyphs(source, visible, resolveReference)
  let before = 0
  while (before < glyphs.length && glyphs[before].visibleStart < target) {
    before++
  }
  for (let at = before - 1; at >= 0; at--) {
    const end = glyphs[at]?.end
    if (end !== undefined) return end
  }
  const first = glyphs.find(glyph => glyph.start !== undefined)
  return first?.start ?? 0
}

export interface VisibleGlyph {
  readonly visibleStart: number
  readonly visibleEnd: number
  readonly start: number | undefined
  readonly end: number | undefined
}

type AlignCache = BoundedLru<string, readonly VisibleGlyph[]>

function createAlignCache(): AlignCache {
  return new BoundedLru({
    maxEntries: MAX_ALIGN_CACHE_ENTRIES,
    maxSize: MAX_ALIGN_CACHE_GLYPHS,
    sizeOf: glyphs => Math.max(1, glyphs.length),
  })
}

const defaultAlignCache = createAlignCache()
const refAlignCaches = new WeakMap<
  NonNullable<CellParseOptions["resolveReference"]>,
  AlignCache
>()

function alignCacheFor(
  resolveReference?: CellParseOptions["resolveReference"],
): AlignCache {
  if (!resolveReference) return defaultAlignCache
  let cache = refAlignCaches.get(resolveReference)
  if (!cache) {
    cache = createAlignCache()
    refAlignCaches.set(resolveReference, cache)
  }
  return cache
}

export function alignVisibleGlyphs(
  source: string,
  visible: string,
  resolveReference?: CellParseOptions["resolveReference"],
): readonly VisibleGlyph[] {
  const cache = alignCacheFor(resolveReference)
  const key = `${source}\u0000${visible}`
  const cached = cache.get(key)
  if (cached) return cached

  const glyphs: VisibleGlyph[] = []
  const markup = unspellableSpans(source, resolveReference)
  let search = 0
  for (let at = 0; at < visible.length;) {
    const glyph = glyphAt(visible, at)
    const found = spellingIndex(source, glyph, search, markup)
    glyphs.push(found < 0
      ? { visibleStart: at, visibleEnd: at + glyph.length, start: undefined, end: undefined }
      : {
          visibleStart: at,
          visibleEnd: at + glyph.length,
          start: found,
          end: found + glyph.length,
        })
    if (found >= 0) search = found + glyph.length
    at += glyph.length
  }
  cache.set(key, glyphs)
  return glyphs
}

function unspellableSpans(
  source: string,
  resolveReference?: CellParseOptions["resolveReference"],
): readonly (readonly [number, number])[] {
  const spans: (readonly [number, number])[] = []
  const baseRefs = stringReferenceContext(source)
  const references: MarkdownReferenceContext = resolveReference
    ? {
        sliceString: (from, to) => baseRefs.sliceString(from, to),
        resolveReference: label => resolveReference(label) ?? baseRefs.resolveReference(label),
      }
    : baseRefs
  cellLanguage().parser.parse(source).iterate({
    enter: node => {
      if (node.name === "LinkReference") return false
      if (node.name === "Autolink") {
        const parts = linkParts(node.node, references)
        if (parts) {
          if (parts.labelFrom > node.from) spans.push([node.from, parts.labelFrom])
          if (node.to > parts.labelTo) spans.push([parts.labelTo, node.to])
        }
        return false
      }
      if (node.name === "Link") {
        const parts = linkParts(node.node, references)
        if (parts) {
          spans.push([node.from, parts.labelFrom], [parts.labelTo, node.to])
        }
        return
      }
      if (node.name === "Image") {
        if (imageParts(node.node, references)) {
          spans.push([node.from, node.to])
          return false
        }
        return
      }
      if (node.name !== "LinkMark" && (CELL_HIDDEN_NODES.has(node.name) || node.name === "Emoji")) {
        spans.push([node.from, node.to])
        return
      }
      if (node.name === "Entity") {
        const decoded = decodeHtmlEntity(source.slice(node.from, node.to))
        spans.push([decoded === "&" ? node.from + 1 : node.from, node.to])
        return
      }
      if (node.name === "Escape") {
        const parts = escapeParts(node.node)
        if (parts) spans.push([parts.markerFrom, parts.markerTo])
        return
      }
      if (node.name === "HTMLTag") {
        const raw = source.slice(node.from, node.to)
        if (cellHtmlBreakTag(raw.trim()) !== null || parseSafeHtmlImgTag(raw) !== null) {
          spans.push([node.from, node.to])
        }
      }
    },
  })
  return spans
}

function spellingIndex(
  source: string,
  glyph: string,
  from: number,
  markup: readonly (readonly [number, number])[],
): number {
  const inside = (at: number): boolean =>
    markup.some(([start, end]) => at < end && at + glyph.length > start)
  let found = source.indexOf(glyph, from)
  while (found >= 0 && inside(found)) found = source.indexOf(glyph, found + 1)
  return found
}

function glyphAt(text: string, index: number): string {
  return String.fromCodePoint(text.codePointAt(index) ?? 0)
}

export function renderedCellSourceOffset(
  cell: TableCellData,
  element: HTMLElement,
  clientX: number,
  clientY: number,
  resolveReference?: CellParseOptions["resolveReference"],
): number {
  const visible = element.textContent ?? ""
  const point = domCaretPoint(element.ownerDocument, clientX, clientY)
  if (point && element.contains(point.node)) {
    return cellVisibleSourceOffset(cell.source, visible, visiblePrefixLength(element, point), resolveReference)
  }
  const rect = element.getBoundingClientRect()
  const near = rect.width <= 0 || clientX < rect.left + rect.width / 2 ? 0 : visible.length
  return cellVisibleSourceOffset(cell.source, visible, near, resolveReference)
}

export function renderedTableOffsetAtPoint(
  host: HTMLElement,
  tableFrom: number,
  cellAt: (row: number, column: number) => TableCellData | null,
  clientX: number,
  clientY: number,
  resolveReference?: CellParseOptions["resolveReference"],
): number | null {
  const hit = tableCellSlotAt(host.ownerDocument.elementFromPoint(clientX, clientY))
  if (!hit || !host.contains(hit.element)) return null
  const cell = cellAt(hit.row, hit.column)
  if (!cell) return null
  const offset = renderedCellSourceOffset(cell, hit.element, clientX, clientY, resolveReference)
  return tableFrom + cell.from + offset
}

export function renderedTablePointerOffset(
  event: MouseEvent,
  host: HTMLElement,
  table: TableContext,
  cellAt: (row: number, column: number) => TableCellData | null,
  resolveReference?: CellParseOptions["resolveReference"],
): number | null {
  return renderedTableOffsetAtPoint(host, table.from, cellAt, event.clientX, event.clientY, resolveReference)
}

export function pressCaretOffset(
  cell: TableCellData,
  element: HTMLElement,
  input: HTMLInputElement | null,
  event: MouseEvent,
  resolveReference?: CellParseOptions["resolveReference"],
): number {
  const offset = input
    ? input.selectionStart ?? trimmedCellLeadingOffset(cell.source)
    : renderedCellSourceOffset(cell, element, event.clientX, event.clientY, resolveReference)
  return Math.max(0, Math.min(offset, cell.source.length))
}

function visiblePrefixLength(root: HTMLElement, point: DomCaretPoint): number {
  try {
    const range = root.ownerDocument.createRange()
    range.setStart(root, 0)
    range.setEnd(point.node, point.offset)
    return range.toString().length
  } catch {
    return 0
  }
}

export interface TableSelectionDragOptions {
  readonly view: EditorView
  readonly event: MouseEvent
  readonly anchor: number
  readonly renderedOffset: (event: MouseEvent) => number | null
  readonly onPromote?: () => void
  readonly promoteEffects: readonly StateEffect<unknown>[]
  readonly hostWrap?: HTMLElement
  readonly startImmediately?: boolean
  readonly initialHead?: number
}

export type TableSelectionDragHandle = BlockSelectionDragHandle

export function startTableSelectionDrag(
  options: TableSelectionDragOptions,
): TableSelectionDragHandle | null {
  const {
    view,
    event,
    anchor,
    renderedOffset,
    onPromote,
    promoteEffects,
    hostWrap,
    startImmediately = false,
    initialHead = anchor,
  } = options

  return startBlockSelectionDrag({
    view,
    event,
    driftPx: TABLE_POINTER_DRIFT_PX,
    startImmediately,
    initialAnchor: anchor,
    initialHead,
    resolvePosition: move => {
      const direct = renderedOffset(move)
      if (direct !== null) return direct
      return resolveOutsideWidgetPointer(view, hostWrap, move.clientX, move.clientY)
    },
    onPromote,
    promoteEffects,
    allowCollapsedPromotion: true,
    focusOnPromote: true,
    onReadOnlyClickCollapse: () => anchor,
    onStart: () => setTableSelectionDragActive(view, true),
    onEnd: () => setTableSelectionDragActive(view, false),
  })
}
