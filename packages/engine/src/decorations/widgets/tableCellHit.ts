/**
 * Geometry-based caret lookup for projected live table cells.
 *
 * Uses the browser's native `caretPositionFromPoint` / `caretRangeFromPoint` for exact glyph
 * offsets (proportional fonts, CJK/ASCII mixes, wrapped lines) and falls back to per-line
 * `getClientRects()` geometry for padding presses, trailing `<br>` blank lines, and headless
 * DOM test environments.
 */

export interface DomCaretPoint {
  readonly node: Node
  readonly offset: number
}

interface LineBox {
  readonly span: HTMLElement
  readonly rect: DOMRect
  readonly lineIndex: number
  readonly lineCount: number
  readonly vertical: number
  readonly horizontal: number
}

/** `caretPositionFromPoint` (Firefox/Chrome) with the WebKit `caretRangeFromPoint` fallback. */
export function domCaretPoint(doc: Document, x: number, y: number): DomCaretPoint | null {
  const withPosition = doc as Document & {
    caretPositionFromPoint?: (px: number, py: number) => { offsetNode: Node; offset: number } | null
  }
  const position = withPosition.caretPositionFromPoint?.(x, y)
  if (position?.offsetNode) return { node: position.offsetNode, offset: position.offset }
  const withRange = doc as Document & {
    caretRangeFromPoint?: (px: number, py: number) => Range | null
  }
  const range = withRange.caretRangeFromPoint?.(x, y)
  return range ? { node: range.startContainer, offset: range.startOffset } : null
}

function isVoidElement(span: HTMLElement): boolean {
  return span.tagName === "BR" || span.tagName === "HR"
}

function lineRectsOf(span: HTMLElement): DOMRect[] {
  if (typeof span.getClientRects === "function") {
    const list = Array.from(span.getClientRects()).filter(rect => rect.height > 0)
    if (list.length > 0) return list
  }
  const rect = span.getBoundingClientRect()
  return rect.height > 0 ? [rect] : []
}

function boxMetrics(
  span: HTMLElement,
  rect: DOMRect,
  lineIndex: number,
  lineCount: number,
  clientX: number,
  clientY: number,
): LineBox {
  const vertical = clientY < rect.top ? rect.top - clientY : clientY > rect.bottom ? clientY - rect.bottom : 0
  const horizontal = clientX < rect.left ? rect.left - clientX : clientX > rect.right ? clientX - rect.right : 0
  return { span, rect, lineIndex, lineCount, vertical, horizontal }
}

function nearestBox(boxes: readonly LineBox[]): LineBox {
  return boxes.reduce((a, b) =>
    b.vertical < a.vertical || (b.vertical === a.vertical && b.horizontal < a.horizontal) ? b : a)
}

function prefixLengthIn(span: HTMLElement, point: DomCaretPoint): number | null {
  if (!span.contains(point.node)) return null
  try {
    const range = span.ownerDocument.createRange()
    range.setStart(span, 0)
    range.setEnd(point.node, point.offset)
    return range.toString().length
  } catch {
    return null
  }
}

/**
 * Source offset inside a hit `[data-from]` span. Prefers the browser's native caret point for
 * 1:1 text spans (accurate on proportional fonts, CJK, and wrapped lines) and falls back to the
 * nearest line rect's horizontal ratio for entities/emoji and headless DOMs.
 */
export function spanOffsetAtPoint(
  span: HTMLElement,
  from: number,
  to: number,
  clientX: number,
  clientY: number,
): number {
  const text = span.textContent ?? ""
  if (text.length > 0 && to - from === text.length) {
    const point = domCaretPoint(span.ownerDocument, clientX, clientY)
    const prefix = point ? prefixLengthIn(span, point) : null
    if (prefix !== null) return Math.min(to, from + prefix)
  }
  const rects = lineRectsOf(span).filter(rect => rect.width > 0)
  if (rects.length === 0) return from
  const best = nearestBox(
    rects.map((rect, index) => boxMetrics(span, rect, index, rects.length, clientX, clientY)),
  )
  const ratio = Math.min(1, Math.max(0, (clientX - best.rect.left) / best.rect.width))
  if (to - from > 1 && Array.from(text).length <= 1) {
    return ratio < 0.5 ? from : to
  }
  return from + Math.round((to - from) * ratio)
}

/**
 * Cell-source offset for a press that did not hit a glyph, or `null` when the projection has
 * no layout to compare against (the caller then keeps its own fallback).
 *
 * Inspects every visual line box (`getClientRects`) so wrapped cells and trailing `<br>` blank
 * lines resolve to the clicked line's edge instead of collapsing to the cell start.
 */
export function cellEdgeOffsetAt(
  root: HTMLElement,
  clientX: number,
  clientY: number,
  source: string,
): number | null {
  const spans = [...root.querySelectorAll<HTMLElement>("[data-from]")]
    .filter(span => !isVoidElement(span))
  const boxes: LineBox[] = []
  for (const span of spans) {
    const rects = lineRectsOf(span)
    for (let index = 0; index < rects.length; index++) {
      boxes.push(boxMetrics(span, rects[index], index, rects.length, clientX, clientY))
    }
  }
  if (boxes.length === 0) return null

  const minTop = boxes.reduce((min, box) => Math.min(min, box.rect.top), Infinity)
  const maxBottom = boxes.reduce((max, box) => Math.max(max, box.rect.bottom), -Infinity)
  if (clientY > maxBottom) return source.trimEnd().length
  if (clientY < minTop) return source.length - source.trimStart().length

  const best = nearestBox(boxes)
  const from = Number(best.span.dataset.from)
  const to = Number(best.span.dataset.to)
  if (!Number.isInteger(from) || !Number.isInteger(to) || to < from) return null

  const afterGlyph = clientX >= best.rect.left + best.rect.width / 2
  const first = boxes[0]
  const last = boxes[boxes.length - 1]
  if (afterGlyph && best === last && clientX >= best.rect.right) return source.trimEnd().length
  if (!afterGlyph && best === first && clientX <= best.rect.left) {
    return source.length - source.trimStart().length
  }
  // Clicking beside an intermediate wrapped line of a multi-line span: probe inside that line's edge.
  if (best.lineCount > 1 && best.rect.width > 0) {
    const probeX = afterGlyph ? Math.max(best.rect.left, best.rect.right - 0.5) : best.rect.left + 0.5
    const probeY = best.rect.top + best.rect.height / 2
    const point = domCaretPoint(best.span.ownerDocument, probeX, probeY)
    const prefix = point ? prefixLengthIn(best.span, point) : null
    if (prefix !== null && (best.span.textContent ?? "").length === to - from) {
      return Math.min(to, from + prefix)
    }
  }
  return afterGlyph ? to : from
}
