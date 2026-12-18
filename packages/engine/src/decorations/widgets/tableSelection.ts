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
import type { TableCellData } from "../../tables/model"
import type { TableContext } from "../../tables/navigate"
import {
  domCaretPoint,
  resolveOutsideWidgetPointer,
  startBlockSelectionDrag,
  type BlockSelectionDragHandle,
  type DomCaretPoint,
} from "./blockDragController"
import { setTableSelectionDragActive, trimmedCellCaret } from "./tableCellEdit"

/**
 * Pointer selection inside a rendered GFM table.
 *
 * A press still keeps its click behavior (opening the cell session unchanged), but once the
 * pointer travels past the drift threshold the gesture closes the cell input and commits a
 * source-backed CodeMirror range while keeping the rendered table mounted. The selection
 * layer (`blockSelectionLayer.ts`) paints the range over the rendered cells so `EditorState.selection`
 * remains the single clipboard truth without flipping the table into pipe rows.
 */

/** Pointer travel (px) below which a table press stays a click on the cell session. */
export const TABLE_POINTER_DRIFT_PX = 4
const MAX_ALIGN_CACHE_ENTRIES = 256
const MAX_ALIGN_CACHE_GLYPHS = 65_536

export interface TableCellSlot {
  readonly element: HTMLTableCellElement
  /** Source slot row: 0 is the header row, 1..n are the body rows (same order as `TableData`). */
  readonly row: number
  readonly column: number
}

/** The rendered `td`/`th` under an event and the source slot it projects. */
export function tableCellSlotAt(target: EventTarget | null): TableCellSlot | null {
  if (!(target instanceof Element)) return null
  const element = target.closest<HTMLTableCellElement>("td, th")
  if (!element) return null
  // `rowIndex` counts the thead row, which is the same order as `[header, ...rows]`.
  const row = element.parentElement instanceof HTMLTableRowElement
    ? element.parentElement.rowIndex
    : 0
  return { element, row, column: element.cellIndex }
}

/**
 * Map a position inside a rendered cell's visible text onto a real source offset.
 *
 * The projection folds inline syntax (`**bold**` renders as `bold`, `\|` as `|`, a link as
 * its label, an image as no text), so the rendered text is not `TableCellData.source`.
 * `visible` is the DOM text the user actually saw and the result is an index into `source`
 * that always falls on a real boundary:
 *
 * - any boundary → the end of the last visible glyph the source can spell before it, so the
 *   bytes between two visible glyphs (markup, escape backslashes, entity tails) belong to a
 *   selection that spans them and never leak into one that stops before;
 * - a boundary with no spellable glyph in front of it → where the first spellable glyph
 *   really starts, so folded markup in front of it stays outside a selection that starts at
 *   the press;
 * - a visible glyph the source cannot spell (an emoji shortcode resolving to another code
 *   point, an entity with no literal form) is skipped instead of ending the alignment, and
 *   the boundaries around it land on the nearest real boundary. The projection may render
 *   text the source cannot anchor, and inventing an offset there would copy bytes the user
 *   never selected. The characters *inside* an entity or shortcode are markup too, so the
 *   search never claims them as the rendered glyph.
 */
export function cellVisibleSourceOffset(
  source: string,
  visible: string,
  index: number,
  resolveReference?: CellParseOptions["resolveReference"],
): number {
  const target = Math.max(0, Math.min(index, visible.length))
  const glyphs = alignVisibleGlyphs(source, visible, resolveReference)
  // Glyphs entirely before the requested boundary, so a boundary inside a surrogate pair
  // reads as the boundary in front of that glyph.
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
  /** UTF-16 start index in `visible`. */
  readonly visibleStart: number
  /** UTF-16 end index in `visible` (exclusive). */
  readonly visibleEnd: number
  /** Source index where this visible glyph starts, undefined when the source cannot spell it. */
  readonly start: number | undefined
  /** Source index just past it, undefined for the same reason. */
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

/** Visible glyphs in order, each matched to the next place the source spells it. */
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
    // A match only ever moves the search forward, so skipping an unspellable glyph can never
    // pull a later match back onto bytes an earlier glyph already claimed.
    if (found >= 0) search = found + glyph.length
    at += glyph.length
  }
  cache.set(key, glyphs)
  return glyphs
}


/**
 * Source spans hidden or replaced by the cell projection (`parseCell`): syntax marks, link
 * URLs/titles, image syntax, `<br>`/`<hr>` tags, escape backslashes, emoji shortcodes, and
 * HTML entities. Matching a visible glyph inside these spans would anchor a selection to
 * hidden markup instead of the text the user actually pointed at.
 */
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
  // The cell parser owns what counts as an entity/shortcode; never re-detect the syntax here.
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
        // Descend so inner inline marks (e.g. `[**bold**](url)` or `[WIP *em*]`) are
        // still collected, while direct `LinkMark` children of unresolved links stay visible.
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
      if (node.name === "HTMLTag" || node.name === "HTMLBlock") {
        const raw = source.slice(node.from, node.to)
        if (cellHtmlBreakTag(raw.trim()) !== null || parseSafeHtmlImgTag(raw) !== null) {
          spans.push([node.from, node.to])
        }
      }
    },
  })
  return spans
}

/** Next place the source spells `glyph` outside hidden cell markup, or -1. */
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

/** Code-point safe: a surrogate pair is one visible glyph but two UTF-16 columns. */
function glyphAt(text: string, index: number): string {
  return String.fromCodePoint(text.codePointAt(index) ?? 0)
}

/**
 * Cell-source offset of a pointer press on a rendered cell without a live cell session
 * (read-only views). Live sessions reuse the input caret instead, so click and drag anchors
 * stay identical there.
 */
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
  // A press on cell padding or a textless glyph (image/`<br>`) has no rendered column:
  // pick the nearer cell edge instead of guessing a character inside the content.
  const rect = element.getBoundingClientRect()
  const near = rect.width <= 0 || clientX < rect.left + rect.width / 2 ? 0 : visible.length
  return cellVisibleSourceOffset(cell.source, visible, near, resolveReference)
}

/**
 * Document offset under a viewport point inside a specific rendered table container.
 * Checking `host.contains(hit.element)` prevents a drag over a second table in the same
 * document from indexing into the starting table's `TableContext`.
 */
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

/**
 * Cell-source offset of the press. `input` is the live cell session's input (its caret was
 * placed by the shared cell projection, `tableCellEdit.ts`); read-only views have none and
 * fall back to aligning the rendered cell text against the cell source.
 */
export function pressCaretOffset(
  cell: TableCellData,
  element: HTMLElement,
  input: HTMLInputElement | null,
  event: MouseEvent,
  resolveReference?: CellParseOptions["resolveReference"],
): number {
  const offset = input
    ? input.selectionStart ?? trimmedCellCaret(cell.source)
    : renderedCellSourceOffset(cell, element, event.clientX, event.clientY, resolveReference)
  return Math.max(0, Math.min(offset, cell.source.length))
}

/** Visible characters before a DOM caret point; text nodes decide the rendered text. */
function visiblePrefixLength(root: HTMLElement, point: DomCaretPoint): number {
  try {
    const range = root.ownerDocument.createRange()
    range.setStart(root, 0)
    range.setEnd(point.node, point.offset)
    return range.toString().length
  } catch {
    // A caret point outside `root` cannot describe a prefix; the caller picks a cell edge.
    return 0
  }
}

export interface TableSelectionDragOptions {
  readonly view: EditorView
  readonly event: MouseEvent
  /** Source offset of the press: fixed selection anchor for the whole gesture. */
  readonly anchor: number
  /**
   * Maps a pointer move against the rendered table (null when the pointer left this table).
   * The rendered table stays mounted during selection, so this mapping stays valid for the
   * entire drag.
   */
  readonly renderedOffset: (event: MouseEvent) => number | null
  /**
   * Called once on promotion before mapping the pointer move, so the caller can tear down
   * any active cell `<input>` and restore the rendered cell DOM before `renderedOffset` reads it.
   */
  readonly onPromote?: () => void
  /**
   * Dispatched with the first promoted selection (e.g. `closeTableEdit()`).
   */
  readonly promoteEffects: readonly StateEffect<unknown>[]
  /**
   * Outer `.omd-table` container. When the pointer stays inside this container over a
   * non-selectable gap (padding, borders, toolbar, ragged missing cell), keep the previous
   * head instead of snapping to the widget boundary via `pointerOffset`.
   */
  readonly hostWrap?: HTMLElement
  /** Start already promoted (used by Shift+Click / Shift+Drag extension). */
  readonly startImmediately?: boolean
  /** Initial head when `startImmediately` is true (defaults to `anchor`). */
  readonly initialHead?: number
}

export type TableSelectionDragHandle = BlockSelectionDragHandle

/**
 * Own a drag that starts on a rendered table cell.
 *
 * The press keeps its click meaning (the caller already opened the cell session), so nothing
 * is dispatched until the pointer exceeds the drift threshold. The first promoted move runs
 * `onPromote` to restore the rendered cell DOM, then commits a source-backed selection while
 * keeping the rendered table mounted. Copy always reads `EditorState.selection`.
 */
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
