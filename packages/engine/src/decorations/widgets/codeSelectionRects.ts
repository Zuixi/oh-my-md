import type { EditorState } from "@codemirror/state"
import type { BlockSourceRange } from "../blockWidget"
import { clipRect } from "./blockDragController"
import { contentStart } from "./codeSelection"

/** Width (px) of the selection nub painted for an empty code line spanned by a selection. */
const EMPTY_LINE_NUB_PX = 4

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(value, max))
}

function collectTextRangeRects(
  root: HTMLElement,
  localFrom: number,
  localTo: number,
  clip: DOMRectReadOnly,
  out: DOMRect[],
): void {
  if (localFrom >= localTo) return
  const doc = root.ownerDocument
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  let offset = 0
  let startNode: Text | null = null
  let startOffset = 0
  let endNode: Text | null = null
  let endOffset = 0
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = node as Text
    const len = text.data.length
    const nodeStart = offset
    const nodeEnd = offset + len
    offset = nodeEnd
    if (len === 0) continue
    if (!startNode && nodeEnd > localFrom) {
      startNode = text
      startOffset = Math.max(0, localFrom - nodeStart)
    }
    if (nodeStart < localTo) {
      endNode = text
      endOffset = Math.min(len, localTo - nodeStart)
    }
    if (nodeEnd >= localTo) break
  }
  if (!startNode || !endNode) return
  const range = doc.createRange()
  range.setStart(startNode, startOffset)
  range.setEnd(endNode, endOffset)
  for (const rect of range.getClientRects()) {
    const clipped = clipRect(rect, clip)
    if (clipped) out.push(clipped)
  }
}

function emptyLineNub(lineEl: HTMLElement, clip: DOMRectReadOnly): DOMRect | null {
  const rect = lineEl.getBoundingClientRect()
  if (rect.height <= 0) return null
  return clipRect(new DOMRect(rect.left, rect.top, EMPTY_LINE_NUB_PX, rect.height), clip)
}

function plainEmptyLineNub(
  pre: HTMLElement,
  lineIndex: number,
  clip: DOMRectReadOnly,
): DOMRect | null {
  const style = getComputedStyle(pre)
  const padLeft = Number.parseFloat(style.paddingLeft) || 0
  const padTop = Number.parseFloat(style.paddingTop) || 0
  const fontSize = Number.parseFloat(style.fontSize) || 16
  const lineHeight = Number.parseFloat(style.lineHeight) || fontSize * 1.4
  const preRect = pre.getBoundingClientRect()
  const top = preRect.top + padTop + lineIndex * lineHeight
  return clipRect(new DOMRect(preRect.left + padLeft, top, EMPTY_LINE_NUB_PX, lineHeight), clip)
}

/**
 * Project a partial document selection intersecting a rendered `CodeWidget` into
 * viewport-space rectangles clipped to `.omd-code-body`.
 */
export function renderedCodeSelectionRects(
  state: EditorState,
  src: string,
  dom: HTMLElement,
  blockRange: BlockSourceRange,
  selRange: BlockSourceRange,
): DOMRect[] {
  const body = dom.querySelector<HTMLElement>(".omd-code-body") ?? dom
  const clip = body.getBoundingClientRect()
  if (clip.width <= 0 || clip.height <= 0) return []

  const shikiLines = body.querySelectorAll<HTMLElement>(".line")
  const pre = shikiLines.length === 0 ? body.querySelector<HTMLElement>("pre") : null
  if (shikiLines.length === 0 && !pre) return []

  const firstContentLine = state.doc.lineAt(clamp(blockRange.from, 0, state.doc.length)).number + 1
  if (firstContentLine > state.doc.lines) return []
  const selStartLine = state.doc.lineAt(clamp(selRange.from, 0, state.doc.length)).number
  const selEndLine = state.doc.lineAt(clamp(selRange.to, 0, state.doc.length)).number
  const startIdx = Math.max(0, selStartLine - firstContentLine)
  const endIdx = Math.min(state.doc.lines, selEndLine) - firstContentLine
  if (endIdx < startIdx) return []

  let lineStartInSrc = 0
  for (let line = 0; line < startIdx; line++) {
    const nl = src.indexOf("\n", lineStartInSrc)
    if (nl === -1) return []
    lineStartInSrc = nl + 1
  }

  const out: DOMRect[] = []
  for (let i = startIdx; i <= endIdx; i++) {
    const docLineNum = firstContentLine + i
    if (docLineNum > state.doc.lines) break
    const nl = src.indexOf("\n", lineStartInSrc)
    const lineEndInSrc = nl === -1 ? src.length : nl
    const content = src.slice(lineStartInSrc, lineEndInSrc)
    const lineStartInPlain = lineStartInSrc
    const docLine = state.doc.line(docLineNum)
    const lineFrom = contentStart(state, docLine, content)
    const lineTo = lineFrom + content.length

    const interFrom = Math.max(selRange.from, lineFrom)
    const interTo = Math.min(selRange.to, lineTo)
    const spansEmpty = content.length === 0 && selRange.from <= lineFrom && selRange.to > lineFrom
    if (interFrom < interTo || spansEmpty) {
      if (shikiLines.length > 0) {
        const lineEl = shikiLines[i]
        if (lineEl) {
          const rect = lineEl.getBoundingClientRect()
          if (rect.bottom >= clip.top && rect.top <= clip.bottom) {
            if (spansEmpty) {
              const nub = emptyLineNub(lineEl, clip)
              if (nub) out.push(nub)
            } else {
              collectTextRangeRects(lineEl, interFrom - lineFrom, interTo - lineFrom, clip, out)
            }
          }
        }
      } else if (pre) {
        if (spansEmpty) {
          const nub = plainEmptyLineNub(pre, i, clip)
          if (nub) out.push(nub)
        } else {
          collectTextRangeRects(
            pre,
            lineStartInPlain + (interFrom - lineFrom),
            lineStartInPlain + (interTo - lineFrom),
            clip,
            out,
          )
        }
      }
    }
    if (nl === -1) break
    lineStartInSrc = nl + 1
  }
  return out
}
