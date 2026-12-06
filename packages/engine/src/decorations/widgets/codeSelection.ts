import type { EditorState, Line } from "@codemirror/state"
import type { EditorView } from "@codemirror/view"
import { blockPrefixOf } from "../../format/blockPrefix"
import { mountedBlockWidgets } from "../blockSelectionOverlay"
import {
  domCaretPoint,
  resolveOutsideWidgetPointer,
  startBlockSelectionDrag,
  type BlockSelectionDragHandle,
} from "./blockDragController"

/** Pointer travel below which a press stays a click (source entry) instead of a drag. */
export const CODE_POINTER_DRIFT_PX = 4

/** Lines measured per drag snapshot: a pathological block must not stall a drag. */
const MAX_CAPTURED_LINES = 400
/** Characters measured via binary Range search; longer lines map columns proportionally. */
const MAX_MEASURED_LINE_CHARS = 4096
/** Rows a line starting above the viewport may still reach into it (no wrapping today). */
const VISIBLE_LINE_LOOKBACK = 4

export interface CodeSourceRange {
  readonly from: number
  readonly to: number
}

const clamp = (value: number, min: number, max: number): number =>
  Math.max(min, Math.min(value, max))

/**
 * Map a rendered code line/column to an EditorState offset.
 *
 * `src` is the source-derived fence content (`fencedCodeSource`), so the result can
 * never invent DOM text. Content lines map 1:1 onto the physical lines after the
 * opening fence; see `contentStart` for where the content begins inside its line.
 */
export function codeSourceOffset(
  state: EditorState,
  range: CodeSourceRange,
  src: string,
  lineIndex: number,
  column: number,
): number {
  const sourceLines = src.split("\n")
  const index = clamp(lineIndex, 0, sourceLines.length - 1)
  const content = sourceLines[index]
  const openingLine = state.doc.lineAt(clamp(range.from, 0, state.doc.length)).number
  const line = state.doc.line(clamp(openingLine + 1 + index, 1, state.doc.lines))
  const start = contentStart(state, line, content)
  return clamp(start + clamp(column, 0, content.length), line.from, line.to)
}

/**
 * Lezer's `CodeText` always ends at the physical line end — quote/list prefixes and
 * their whitespace belong to the surrounding structure — so fence content is a
 * suffix of its source line and starts at `line.to - content.length`.
 *
 * Derived from that structure and *verified* against the text, never searched:
 * substring search answers from text that merely looks like the content
 * (`> foo > foo` matches the quoted `foo` before the real content start) and would
 * silently shift if `src` ever stopped being a physical-line suffix.
 */
export function contentStart(state: EditorState, line: Line, content: string): number {
  const start = line.to - content.length
  if (start >= line.from && line.text.slice(start - line.from) === content) return start
  const prefix = blockPrefixOf(state, line)
  return prefix ? line.from + prefix.text.length : line.from
}

interface CachedLineEntry {
  /** Original 0-based content line index, including lines skipped as offscreen. */
  readonly index: number
  /** Shiki `.line` element, or `null` when falling back to plaintext `<pre>`. */
  readonly element: HTMLElement | null
  readonly text: string
  /** UTF-16 offset of this line inside `<pre>` (always `0` for Shiki `.line`). */
  readonly startOffset: number
  readonly top: number
  readonly bottom: number
}

interface LineRectSnapshot {
  readonly left: number
  readonly right: number
  readonly top: number
  readonly bottom: number
  readonly bodyScrollLeft: number
  readonly bodyScrollTop: number
  readonly viewScrollTop: number
  readonly pre: HTMLElement | null
  readonly lines: readonly CachedLineEntry[]
}

/**
 * Binary-search the first `.line` element reaching into the viewport (line tops
 * are ordered), then step back over rows that start above it.
 */
function firstVisibleLine(elements: readonly HTMLElement[], viewportTop: number): number {
  let low = 0
  let high = elements.length
  while (low < high) {
    const middle = (low + high) >> 1
    if (elements[middle].getBoundingClientRect().top >= viewportTop) high = middle
    else low = middle + 1
  }
  let index = Math.min(low, elements.length - 1)
  for (let back = 0; back < VISIBLE_LINE_LOOKBACK && index > 0; back++) {
    if (elements[index - 1].getBoundingClientRect().bottom <= viewportTop) break
    index--
  }
  return index
}

function captureShikiLines(
  body: HTMLElement,
  viewportTop: number,
  viewportBottom: number,
): CachedLineEntry[] | null {
  const elements = [...body.querySelectorAll<HTMLElement>(".line")]
  if (elements.length === 0) return null
  const captured: CachedLineEntry[] = []
  for (let index = firstVisibleLine(elements, viewportTop); index < elements.length; index++) {
    if (captured.length >= MAX_CAPTURED_LINES) break
    const element = elements[index]
    const rect = element.getBoundingClientRect()
    if (rect.height <= 0) continue
    if (rect.top > viewportBottom) break
    if (rect.bottom < viewportTop) continue
    captured.push({
      index,
      element,
      text: element.textContent ?? "",
      startOffset: 0,
      top: rect.top,
      bottom: rect.bottom,
    })
  }
  return captured
}

function capturePlainLines(
  body: HTMLElement,
  src: string,
  viewportTop: number,
  viewportBottom: number,
): { pre: HTMLElement; lines: CachedLineEntry[] } | null {
  const pre = body.querySelector("pre")
  if (!pre) return null
  const style = getComputedStyle(pre)
  const paddingTop = Number.parseFloat(style.paddingTop) || 0
  const fontSize = Number.parseFloat(style.fontSize) || 16
  const lineHeight = Number.parseFloat(style.lineHeight) || fontSize * 1.4
  const contentTop = pre.getBoundingClientRect().top + paddingTop
  const captured: CachedLineEntry[] = []
  let start = 0
  for (const [index, text] of src.split("\n").entries()) {
    const top = contentTop + index * lineHeight
    const bottom = top + lineHeight
    const lineStart = start
    start += text.length + 1
    if (bottom < viewportTop || top > viewportBottom) continue
    if (captured.length >= MAX_CAPTURED_LINES) break
    captured.push({
      index,
      element: null,
      text,
      startOffset: lineStart,
      top,
      bottom,
    })
  }
  return { pre, lines: captured }
}

/**
 * Snapshot visible line rectangles once per drag (or scroll position), without
 * measuring any character glyph rectangles. Character columns are resolved on
 * demand for the single hovered line only.
 */
function captureLineRects(
  body: HTMLElement,
  src: string,
  viewportTop: number,
  viewportBottom: number,
  viewScrollTop: number,
): LineRectSnapshot | null {
  const shikiLines = captureShikiLines(body, viewportTop, viewportBottom)
  let lines: CachedLineEntry[]
  let pre: HTMLElement | null = null
  if (shikiLines) {
    lines = shikiLines
  } else {
    const plain = capturePlainLines(body, src, viewportTop, viewportBottom)
    if (!plain) return null
    lines = plain.lines
    pre = plain.pre
  }
  if (lines.length === 0) return null
  const bodyRect = body.getBoundingClientRect()
  let top = lines[0].top
  let bottom = lines[0].bottom
  for (let index = 1; index < lines.length; index++) {
    if (lines[index].top < top) top = lines[index].top
    if (lines[index].bottom > bottom) bottom = lines[index].bottom
  }
  return {
    left: bodyRect.left,
    right: bodyRect.right,
    top,
    bottom,
    bodyScrollLeft: body.scrollLeft,
    bodyScrollTop: body.scrollTop,
    viewScrollTop,
    pre,
    lines,
  }
}

function isInsideSnapshot(snapshot: LineRectSnapshot, x: number, y: number): boolean {
  return x >= snapshot.left && x <= snapshot.right && y >= snapshot.top && y <= snapshot.bottom
}

/** O(log L) nearest-line lookup over vertically ordered cached lines. */
function findLineAtY(lines: readonly CachedLineEntry[], y: number): CachedLineEntry {
  let low = 0
  let high = lines.length - 1
  while (low < high) {
    const mid = (low + high) >> 1
    if (lines[mid].bottom < y) low = mid + 1
    else high = mid
  }
  const current = lines[low]
  if (y >= current.top && y <= current.bottom) return current
  if (low > 0) {
    const prev = lines[low - 1]
    const prevDist = y < prev.top ? prev.top - y : Math.max(0, y - prev.bottom)
    const currDist = y < current.top ? current.top - y : Math.max(0, y - current.bottom)
    if (prevDist <= currDist) return prev
  }
  return current
}

/** O(log L) single-point line lookup for outside-in drags (reads only ~log2(L) rects). */
function shikiLineAtY(elements: readonly HTMLElement[], y: number): CachedLineEntry | null {
  if (elements.length === 0) return null
  let low = 0
  let high = elements.length - 1
  while (low < high) {
    const mid = (low + high) >> 1
    const r = elements[mid].getBoundingClientRect()
    if (r.bottom < y) low = mid + 1
    else high = mid
  }
  let chosenIndex = low
  let chosenRect = elements[low].getBoundingClientRect()
  if (low > 0 && y < chosenRect.top) {
    const prevRect = elements[low - 1].getBoundingClientRect()
    if (Math.abs(y - prevRect.bottom) <= Math.abs(chosenRect.top - y)) {
      chosenIndex = low - 1
      chosenRect = prevRect
    }
  }
  const element = elements[chosenIndex]
  return {
    index: chosenIndex,
    element,
    text: element.textContent ?? "",
    startOffset: 0,
    top: chosenRect.top,
    bottom: chosenRect.bottom,
  }
}

interface TextSegment {
  readonly node: Text
  readonly start: number
  readonly end: number
}

function collectLineSegments(root: HTMLElement, start: number, end: number): TextSegment[] {
  const segments: TextSegment[] = []
  const walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  let global = 0
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const textNode = node as Text
    const nodeStart = global
    global += textNode.data.length
    if (global <= start || nodeStart >= end) continue
    segments.push({ node: textNode, start: nodeStart, end: global })
    if (global >= end) break
  }
  return segments
}

function domOffsetInRoot(root: HTMLElement, targetNode: Node, targetOffset: number): number | null {
  if (!root.contains(targetNode)) return null
  const range = root.ownerDocument.createRange()
  range.selectNodeContents(root)
  try {
    range.setEnd(targetNode, targetOffset)
  } catch {
    return null
  }
  return range.toString().length
}

function proportionalColumn(root: HTMLElement, textLength: number, clientX: number): number {
  const rect = root.getBoundingClientRect()
  const style = getComputedStyle(root)
  const left = rect.left + (Number.parseFloat(style.paddingLeft) || 0)
  const right = rect.right - (Number.parseFloat(style.paddingRight) || 0)
  const width = right - left
  if (width <= 0) return 0
  return clamp(Math.round(((clientX - left) / width) * textLength), 0, textLength)
}

/**
 * Resolve UTF-16 column inside ONE line: try native `domCaretPoint` first (O(1)
 * layout), then fall back to an O(log C) binary `Range.getBoundingClientRect()`
 * search on this single line only.
 */
function columnInLine(
  root: HTMLElement,
  text: string,
  startOffset: number,
  clientX: number,
  clientY: number,
  lineTop: number,
  lineBottom: number,
): number {
  if (text.length === 0) return 0
  const doc = root.ownerDocument
  const clampedY = lineBottom > lineTop ? clamp(clientY, lineTop + 1, lineBottom - 1) : clientY
  const point = domCaretPoint(doc, clientX, clampedY)
  if (point && root.contains(point.node)) {
    const rootOffset = domOffsetInRoot(root, point.node, point.offset)
    if (rootOffset !== null) {
      const col = rootOffset - startOffset
      if (col >= 0 && col <= text.length) return col
    }
  }
  if (text.length > MAX_MEASURED_LINE_CHARS) {
    return proportionalColumn(root, text.length, clientX)
  }

  const segments = collectLineSegments(root, startOffset, startOffset + text.length)
  if (segments.length === 0) return 0
  const range = doc.createRange()

  const measureGlyph = (col: number): { rect: DOMRect; units: number } | null => {
    const abs = startOffset + col
    let low = 0
    let high = segments.length - 1
    while (low < high) {
      const mid = (low + high) >> 1
      if (segments[mid].end <= abs) low = mid + 1
      else high = mid
    }
    const seg = segments[low]
    if (!seg || abs < seg.start || abs >= seg.end) return null
    const localOffset = abs - seg.start
    const code = seg.node.data.codePointAt(localOffset) ?? 0
    const units = code > 0xffff ? 2 : 1
    range.setStart(seg.node, localOffset)
    range.setEnd(seg.node, Math.min(localOffset + units, seg.node.data.length))
    return { rect: range.getBoundingClientRect(), units }
  }

  const first = measureGlyph(0)
  if (!first || (first.rect.width === 0 && first.rect.height === 0)) return 0
  if (clientX <= first.rect.left) return 0

  let low = 0
  let high = text.length
  while (low < high) {
    let mid = (low + high) >> 1
    if (mid > low) {
      const unit = text.charCodeAt(mid)
      if (unit >= 0xdc00 && unit <= 0xdfff) mid--
    }
    const glyph = measureGlyph(mid)
    if (!glyph || (glyph.rect.width === 0 && glyph.rect.height === 0)) return low
    if (clientX < glyph.rect.left) {
      high = mid
    } else if (clientX > glyph.rect.right) {
      low = mid + glyph.units
    } else {
      return clientX <= (glyph.rect.left + glyph.rect.right) / 2 ? mid : mid + glyph.units
    }
  }
  return clamp(low, 0, text.length)
}

export interface CodeSelectionDragOptions {
  readonly view: EditorView
  readonly body: HTMLElement
  readonly src: string
  readonly range: CodeSourceRange
  readonly event: MouseEvent
  /** Outer `.omd-code` wrap used to suppress boundary snaps over header/padding gaps. */
  readonly hostWrap?: HTMLElement
}

/**
 * Resolve a viewport point inside a mounted `CodeWidget`'s `.omd-code-body` onto an
 * absolute document offset in O(log L + log C), or `null` when outside the body.
 */
export function renderedCodeOffsetAtPoint(
  view: EditorView,
  body: HTMLElement,
  src: string,
  range: CodeSourceRange,
  clientX: number,
  clientY: number,
): number | null {
  const bodyRect = body.getBoundingClientRect()
  if (
    clientX < bodyRect.left || clientX > bodyRect.right
    || clientY < bodyRect.top || clientY > bodyRect.bottom
  ) {
    return null
  }
  const elements = [...body.querySelectorAll<HTMLElement>(".line")]
  if (elements.length > 0) {
    const line = shikiLineAtY(elements, clientY)
    if (!line || !line.element) return null
    const column = columnInLine(
      line.element, line.text, 0, clientX, clientY, line.top, line.bottom,
    )
    return codeSourceOffset(view.state, range, src, line.index, column)
  }
  const pre = body.querySelector("pre")
  if (!pre) return null
  const style = getComputedStyle(pre)
  const paddingTop = Number.parseFloat(style.paddingTop) || 0
  const fontSize = Number.parseFloat(style.fontSize) || 16
  const lineHeight = Number.parseFloat(style.lineHeight) || fontSize * 1.4
  const contentTop = pre.getBoundingClientRect().top + paddingTop
  const sourceLines = src.split("\n")
  const index = clamp(Math.floor((clientY - contentTop) / lineHeight), 0, sourceLines.length - 1)
  let startOffset = 0
  for (let i = 0; i < index; i++) startOffset += sourceLines[i].length + 1
  const top = contentTop + index * lineHeight
  const column = columnInLine(
    pre, sourceLines[index], startOffset, clientX, clientY, top, top + lineHeight,
  )
  return codeSourceOffset(view.state, range, src, index, column)
}

export type CodeSelectionDragHandle = BlockSelectionDragHandle

function findMountedCodeBody(
  view: EditorView,
  range: CodeSourceRange,
): { body: HTMLElement; wrap: HTMLElement } | null {
  for (const entry of mountedBlockWidgets(view)) {
    if (entry.from !== range.from || entry.to !== range.to) continue
    if (!entry.dom.isConnected) continue
    const body = entry.dom.querySelector<HTMLElement>(".omd-code-body")
    if (body?.isConnected) return { body, wrap: entry.dom }
  }
  return null
}

function snapshotConnected(snapshot: LineRectSnapshot): boolean {
  const probe = snapshot.lines[0]?.element ?? snapshot.pre
  return probe !== null && probe.isConnected
}

/**
 * Own a drag that starts inside a rendered code body. Plain `mousedown` defers
 * all geometry reads until pointer travel crosses `CODE_POINTER_DRIFT_PX` so
 * clicking a code block performs zero `Range.getBoundingClientRect()` work;
 * active drags cache visible line rects across `mousemove` events and invalidate
 * whenever the code body or editor scroller scrolls or the widget remounts.
 */
export function startCodeSelectionDrag(
  options: CodeSelectionDragOptions,
): CodeSelectionDragHandle | null {
  const { view, body, src, range, event, hostWrap } = options
  if (event.button !== 0 || !view.dom.isConnected) return null
  if (!body.querySelector(".line, pre")) return null

  const origin = { x: event.clientX, y: event.clientY }
  const shiftExtend = event.shiftKey
  let activeBody = body
  let activeWrap = hostWrap
  let cachedSnapshot: LineRectSnapshot | null = null

  const currentSnapshot = (): LineRectSnapshot | null => {
    // CodeMirror can remount a mid-line block widget (e.g. a quoted fenced code block)
    // on the first selection dispatch inside it; rebind to the mounted replacement body
    // instead of resolving glyphs against a detached DOM node.
    if (!activeBody.isConnected) {
      const remounted = findMountedCodeBody(view, range)
      if (!remounted) {
        cachedSnapshot = null
        return null
      }
      activeBody = remounted.body
      activeWrap = remounted.wrap
      cachedSnapshot = null
    }
    const viewScrollTop = view.scrollDOM.scrollTop
    if (
      cachedSnapshot
      && snapshotConnected(cachedSnapshot)
      && cachedSnapshot.bodyScrollLeft === activeBody.scrollLeft
      && cachedSnapshot.bodyScrollTop === activeBody.scrollTop
      && cachedSnapshot.viewScrollTop === viewScrollTop
    ) {
      return cachedSnapshot
    }
    const scrollRect = view.scrollDOM.getBoundingClientRect()
    cachedSnapshot = captureLineRects(activeBody, src, scrollRect.top, scrollRect.bottom, viewScrollTop)
    return cachedSnapshot
  }

  const resolveFromSnapshot = (snapshot: LineRectSnapshot, x: number, y: number): number | null => {
    const line = findLineAtY(snapshot.lines, y)
    const root = line.element ?? snapshot.pre
    if (!root) return null
    const column = columnInLine(root, line.text, line.startOffset, x, y, line.top, line.bottom)
    return codeSourceOffset(view.state, range, src, line.index, column)
  }

  const resolveOriginOffset = (): number | null => {
    const snap = currentSnapshot()
    return snap ? resolveFromSnapshot(snap, origin.x, origin.y) : null
  }

  // Shift+Click resolves its target immediately on mousedown (only one line/point).
  let initialShiftOffset: number | null = null
  if (shiftExtend) {
    initialShiftOffset = resolveOriginOffset()
    if (initialShiftOffset === null) return null
  }

  return startBlockSelectionDrag({
    view,
    event,
    driftPx: CODE_POINTER_DRIFT_PX,
    startImmediately: shiftExtend,
    initialAnchor: shiftExtend ? view.state.selection.main.anchor : null,
    initialHead: initialShiftOffset,
    resolveAnchorOnPromote: resolveOriginOffset,
    resolvePosition: move => {
      const snap = currentSnapshot()
      if (snap && isInsideSnapshot(snap, move.clientX, move.clientY)) {
        return resolveFromSnapshot(snap, move.clientX, move.clientY)
      }
      return resolveOutsideWidgetPointer(view, activeWrap, move.clientX, move.clientY)
    },
    allowCollapsedPromotion: false,
    claimStartEvent: true,
    dispatchInitialIfMoved: true,
    onReadOnlyClickCollapse: resolveOriginOffset,
  })
}
