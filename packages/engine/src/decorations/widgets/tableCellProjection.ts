import type { SyntaxNode } from "@lezer/common"
import {
  CELL_HIDDEN_NODES,
  cellHtmlBreakTag,
  cellLanguage,
  decodeShieldedPipes,
  type CellParseOptions,
} from "../../parse/cell"
import { decodeHtmlEntity } from "../../parse/entities"
import { resolveEmoji } from "../../parse/emoji"
import { escapeParts } from "../../semantic/breaks"
import { parseSafeHtmlImgTag } from "../../semantic/htmlImg"
import { imageParts } from "../../semantic/image"
import { labelRange } from "../../semantic/inlineText"
import { linkParts } from "../../semantic/link"
import {
  stringReferenceContext,
  type MarkdownReferenceContext,
} from "../../semantic/references"
import { applySafeHtmlImgSize } from "./image"
import type { ResolveSrc } from "./tableCell"

/**
 * In-cell live projection for GFM tables. Emphasis and inline code keep their
 * syntax marks folded; when the caret enters links, images, inline math, escapes,
 * entities, emoji shortcodes, or footnote references, the whole node unfolds to source.
 * Shares `cellLanguage()` with `parseCell` without altering `CellNode`.
 */

const EMPHASIS_TAG: Record<string, string> = {
  Emphasis: "em",
  StrongEmphasis: "strong",
  Strikethrough: "del",
  Highlight: "mark",
  Underline: "u",
  Kbd: "kbd",
  Subscript: "sub",
  Superscript: "sup",
}

const REVEAL_WHOLE = new Set([
  "Link",
  "Autolink",
  "Image",
  "InlineMath",
  "Escape",
  "HardBreak",
  "Entity",
  "Emoji",
  "FootnoteReference",
])

export interface EditableCellSelection {
  readonly from: number
  readonly to: number
}

export interface EditableCellOptions extends CellParseOptions {
  readonly resolveSrc?: ResolveSrc
}

interface RenderCtx {
  readonly source: string
  readonly caret: number
  readonly options?: EditableCellOptions
  readonly references: MarkdownReferenceContext
}

function parser(): { parse(source: string): { topNode: SyntaxNode } } {
  return cellLanguage().parser
}

function referenceContext(source: string, options?: EditableCellOptions): MarkdownReferenceContext {
  if (!options?.resolveReference) return stringReferenceContext(source)
  return {
    sliceString: (from, to) => source.slice(from, to),
    resolveReference: options.resolveReference,
  }
}

function caretInside(node: SyntaxNode, caret: number): boolean {
  return caret >= node.from && caret < node.to
}

function appendText(parent: HTMLElement, text: string, from: number, to: number): void {
  if (from >= to && text === "") return
  const span = document.createElement("span")
  span.dataset.from = String(from)
  span.dataset.to = String(to)
  span.textContent = text
  parent.appendChild(span)
}

function markedInner(node: SyntaxNode, source: string, markName: string): { from: number; to: number; text: string } {
  const marks: { from: number; to: number }[] = []
  for (let child = node.firstChild; child; child = child.nextSibling) {
    if (child.name === markName) marks.push({ from: child.from, to: child.to })
  }
  if (marks.length >= 2) {
    const from = marks[0].to
    const to = marks[marks.length - 1].from
    return { from, to, text: source.slice(from, to) }
  }
  return { from: node.from, to: node.to, text: source.slice(node.from, node.to) }
}

function isResolvedRevealNode(node: SyntaxNode, references: MarkdownReferenceContext): boolean {
  if (node.name === "Link" || node.name === "Autolink") return linkParts(node, references) !== null
  if (node.name === "Image") return imageParts(node, references) !== null
  return true
}

/**
 * Collect sorted, merged spans of permanently zero-width `*Mark` nodes inside an
 * editable cell (emphasis marks and inline code backticks, excluding marks inside
 * resolved `REVEAL_WHOLE` constructs like `InlineMath` which unfold when entered).
 */
export function hiddenCellMarkSpans(
  source: string,
  options?: EditableCellOptions,
): readonly (readonly [number, number])[] {
  const raw: [number, number][] = []
  const references = referenceContext(source, options)
  const visit = (node: SyntaxNode): void => {
    if (node.name === "LinkReference") return
    if (REVEAL_WHOLE.has(node.name)) {
      if (isResolvedRevealNode(node, references)) return
      const label = labelRange(node, references)
      if (!label) return
      for (let child = node.firstChild; child; child = child.nextSibling) {
        if (child.from >= label.from && child.to <= label.to) visit(child)
      }
      return
    }
    if (CELL_HIDDEN_NODES.has(node.name)) {
      if (node.to > node.from) raw.push([node.from, node.to])
      return
    }
    for (let child = node.firstChild; child; child = child.nextSibling) visit(child)
  }
  visit(parser().parse(source).topNode)
  if (raw.length <= 1) return raw
  raw.sort((a, b) => a[0] - b[0] || a[1] - b[1])
  const merged: [number, number][] = [raw[0]]
  for (let i = 1; i < raw.length; i++) {
    const prev = merged[merged.length - 1]
    const cur = raw[i]
    if (cur[0] <= prev[1]) prev[1] = Math.max(prev[1], cur[1])
    else merged.push(cur)
  }
  return merged
}

function stepCodePoint(text: string, pos: number, dir: 1 | -1): number {
  if (dir === 1) {
    if (pos >= text.length) return text.length
    const code = text.codePointAt(pos) ?? 0
    return Math.min(text.length, pos + (code > 0xffff ? 2 : 1))
  }
  if (pos <= 0) return 0
  const prev = pos - 1
  const low = text.charCodeAt(prev)
  if (prev > 0 && low >= 0xdc00 && low <= 0xdfff) {
    const high = text.charCodeAt(prev - 1)
    if (high >= 0xd800 && high <= 0xdbff) return prev - 1
  }
  return prev
}

function skipMarks(
  spans: readonly (readonly [number, number])[],
  pos: number,
  dir: 1 | -1,
): number {
  let cursor = pos
  for (;;) {
    let moved = false
    for (const [from, to] of spans) {
      if (dir === 1 && cursor >= from && cursor < to) {
        cursor = to
        moved = true
        break
      }
      if (dir === -1 && cursor > from && cursor <= to) {
        cursor = from
        moved = true
        break
      }
    }
    if (!moved) return cursor
  }
}

export type HiddenMarkStep =
  | { readonly kind: "edge" }
  | { readonly kind: "move"; readonly caret: number }

/**
 * Compute horizontal arrow movement across permanently hidden `*Mark` spans so
 * pressing `ArrowLeft`/`ArrowRight` in a cell with `**bold**` or `` `code` ``
 * never stalls on zero-width syntax marks. Returns `null` when native input
 * movement already advances one visible character.
 */
export function stepOverHiddenCellMarks(
  source: string,
  pos: number,
  dir: 1 | -1,
): HiddenMarkStep | null {
  const spans = hiddenCellMarkSpans(source)
  if (spans.length === 0) return null
  const leading = source.length - source.trimStart().length
  const trailing = source.trimEnd().length
  const skipped = skipMarks(spans, pos, dir)
  if (dir === -1 && skipped <= leading) return { kind: "edge" }
  if (dir === 1 && skipped >= trailing) return { kind: "edge" }
  if (skipped === pos) return null
  return { kind: "move", caret: stepCodePoint(source, skipped, dir) }
}

export function renderEditableCell(
  parent: HTMLElement,
  source: string,
  caret: number,
  options?: EditableCellOptions,
  selection?: EditableCellSelection,
): void {
  parent.replaceChildren()
  const bounded = caret < 0 ? -1 : Math.min(Math.max(caret, 0), source.length)
  const ctx: RenderCtx = {
    source,
    caret: bounded,
    options,
    references: referenceContext(source, options),
  }
  const top = parser().parse(source).topNode
  if (top.from > 0) appendText(parent, source.slice(0, top.from), 0, top.from)
  renderChildren(parent, top, ctx, source.length)
  if (selection && selection.to > selection.from) {
    paintCellSelection(parent, selection.from, selection.to)
  } else {
    placeCaret(parent, Math.max(0, bounded))
  }
}

function placeCaret(root: HTMLElement, caret: number): void {
  const caretEl = document.createElement("span")
  caretEl.className = "omd-table-caret"
  caretEl.setAttribute("aria-hidden", "true")
  const spans = [...root.querySelectorAll<HTMLElement>("[data-from]")]
  for (const span of spans) {
    if (span.tagName === "BR" || span.tagName === "HR" || span.tagName === "IMG") continue
    const from = Number(span.dataset.from)
    const to = Number(span.dataset.to)
    if (caret > from && caret < to) {
      const text = span.textContent ?? ""
      const cut = Math.min(text.length, caret - from)
      const before = document.createElement("span")
      before.dataset.from = String(from)
      before.dataset.to = String(caret)
      before.textContent = text.slice(0, cut)
      const after = document.createElement("span")
      after.dataset.from = String(caret)
      after.dataset.to = String(to)
      after.textContent = text.slice(cut)
      span.replaceWith(before, caretEl, after)
      return
    }
  }
  for (const span of spans) {
    if (Number(span.dataset.from) >= caret) {
      span.before(caretEl)
      return
    }
  }
  root.appendChild(caretEl)
}

function paintCellSelection(root: HTMLElement, selFrom: number, selTo: number): void {
  const spans = [...root.querySelectorAll<HTMLElement>("[data-from]")]
  for (const span of spans) {
    const from = Number(span.dataset.from)
    const to = Number(span.dataset.to)
    if (!Number.isInteger(from) || !Number.isInteger(to) || to <= selFrom || from >= selTo) continue
    if (span.tagName === "BR" || span.tagName === "HR" || span.tagName === "IMG") {
      span.classList.add("omd-table-cell-selected")
      continue
    }
    const text = span.textContent ?? ""
    if (selFrom <= from && selTo >= to) {
      span.classList.add("omd-table-cell-selected")
      continue
    }
    const spanLen = to - from
    // Unspellable / decoded tokens (entities, emoji) highlight as a whole unit.
    if (spanLen !== text.length) {
      span.classList.add("omd-table-cell-selected")
      continue
    }
    const cutStart = Math.max(0, selFrom - from)
    const cutEnd = Math.min(text.length, selTo - from)
    const parts: HTMLElement[] = []
    if (cutStart > 0) {
      const before = document.createElement("span")
      before.dataset.from = String(from)
      before.dataset.to = String(from + cutStart)
      before.textContent = text.slice(0, cutStart)
      parts.push(before)
    }
    const mid = document.createElement("span")
    mid.className = "omd-table-cell-selected"
    mid.dataset.from = String(from + cutStart)
    mid.dataset.to = String(from + cutEnd)
    mid.textContent = text.slice(cutStart, cutEnd)
    parts.push(mid)
    if (cutEnd < text.length) {
      const after = document.createElement("span")
      after.dataset.from = String(from + cutEnd)
      after.dataset.to = String(to)
      after.textContent = text.slice(cutEnd)
      parts.push(after)
    }
    span.replaceWith(...parts)
  }
}

function renderChildren(parent: HTMLElement, node: SyntaxNode, ctx: RenderCtx, end: number): void {
  let pos = node.from
  for (let child = node.firstChild; child && child.from < end; child = child.nextSibling) {
    const stop = Math.min(child.to, end)
    if (child.from > pos) {
      const gapTo = Math.min(child.from, end)
      appendText(parent, ctx.source.slice(pos, gapTo), pos, gapTo)
    }
    renderNode(parent, child, ctx)
    pos = stop
  }
  if (pos < end) appendText(parent, ctx.source.slice(pos, end), pos, end)
}

function renderUnresolvedBrackets(parent: HTMLElement, node: SyntaxNode, ctx: RenderCtx): void {
  const label = labelRange(node, ctx.references)
  if (!label) {
    appendText(parent, ctx.source.slice(node.from, node.to), node.from, node.to)
    return
  }
  if (label.from > node.from) appendText(parent, ctx.source.slice(node.from, label.from), node.from, label.from)
  renderRange(parent, node, ctx, label.from, label.to)
  if (node.to > label.to) appendText(parent, ctx.source.slice(label.to, node.to), label.to, node.to)
}

function renderNode(parent: HTMLElement, node: SyntaxNode, ctx: RenderCtx): void {
  if (CELL_HIDDEN_NODES.has(node.name)) return
  if (node.name === "LinkReference") {
    appendText(parent, ctx.source.slice(node.from, node.to), node.from, node.to)
    return
  }
  if (node.name === "InlineCode") {
    renderInlineCode(parent, node, ctx)
    return
  }
  if (REVEAL_WHOLE.has(node.name)) {
    if (!isResolvedRevealNode(node, ctx.references)) {
      renderUnresolvedBrackets(parent, node, ctx)
      return
    }
    if (caretInside(node, ctx.caret)) {
      appendText(parent, ctx.source.slice(node.from, node.to), node.from, node.to)
      return
    }
    renderFolded(parent, node, ctx)
    return
  }
  const tag = EMPHASIS_TAG[node.name]
  if (tag) {
    const el = document.createElement(tag)
    renderChildren(el, node, ctx, node.to)
    parent.appendChild(el)
    return
  }
  // Keep `<br>`/`<hr>` rendered as elements while typing on either side (including boundary
  // offsets `caret === node.from` and `caret === node.to`), and reveal the raw tag only
  // when the caret steps strictly inside `(node.from, node.to)`.
  if (node.name === "HTMLTag" || node.name === "HTMLBlock") {
    const raw = ctx.source.slice(node.from, node.to)
    const tag = cellHtmlBreakTag(raw.trim())
    if (tag) {
      if (ctx.caret > node.from && ctx.caret < node.to) {
        appendText(parent, raw, node.from, node.to)
        return
      }
      const element = document.createElement(tag)
      element.dataset.from = String(node.from)
      element.dataset.to = String(node.to)
      parent.appendChild(element)
      return
    }
    const htmlImg = parseSafeHtmlImgTag(raw)
    if (htmlImg) {
      if (caretInside(node, ctx.caret)) {
        appendText(parent, raw, node.from, node.to)
        return
      }
      const img = document.createElement("img")
      img.className = "omd-image"
      img.alt = htmlImg.alt
      applySafeHtmlImgSize(img, htmlImg.size)
      img.src = ctx.options?.resolveSrc ? ctx.options.resolveSrc(htmlImg.src) : htmlImg.src
      img.dataset.omdSrc = htmlImg.src
      img.dataset.from = String(node.from)
      img.dataset.to = String(node.to)
      if (htmlImg.title !== null) img.title = htmlImg.title
      parent.appendChild(img)
      return
    }
  }
  if (node.firstChild) {
    renderChildren(parent, node, ctx, node.to)
    return
  }
  appendText(parent, ctx.source.slice(node.from, node.to), node.from, node.to)
}

function renderFolded(parent: HTMLElement, node: SyntaxNode, ctx: RenderCtx): void {
  switch (node.name) {
    case "InlineCode":
      renderInlineCode(parent, node, ctx)
      return
    case "Link":
    case "Autolink":
      renderLink(parent, node, ctx)
      return
    case "Image":
      renderImage(parent, node, ctx)
      return
    case "InlineMath":
      renderInlineMath(parent, node, ctx)
      return
    case "Escape":
      renderEscape(parent, node, ctx)
      return
    case "HardBreak":
      renderHardBreak(parent, node)
      return
    case "Entity":
      renderEntity(parent, node, ctx)
      return
    case "Emoji":
      renderEmoji(parent, node, ctx)
      return
    case "FootnoteReference":
      renderFootnote(parent, node, ctx)
      return
    default:
      appendText(parent, ctx.source.slice(node.from, node.to), node.from, node.to)
  }
}

function renderInlineCode(parent: HTMLElement, node: SyntaxNode, ctx: RenderCtx): void {
  const inner = markedInner(node, ctx.source, "CodeMark")
  const text = ctx.options?.pipeEscapes === "gfm-table" ? decodeShieldedPipes(inner.text) : inner.text
  const code = document.createElement("code")
  appendText(code, text, inner.from, inner.to)
  parent.appendChild(code)
}

function renderLink(parent: HTMLElement, node: SyntaxNode, ctx: RenderCtx): void {
  const parts = linkParts(node, ctx.references)
  if (!parts) {
    appendText(parent, ctx.source.slice(node.from, node.to), node.from, node.to)
    return
  }
  const anchor = document.createElement("a")
  anchor.className = "omd-link"
  anchor.href = parts.href
  if (parts.title !== null) anchor.title = parts.title
  renderRange(anchor, node, ctx, parts.labelFrom, parts.labelTo)
  parent.appendChild(anchor)
}

function renderRange(
  parent: HTMLElement,
  node: SyntaxNode,
  ctx: RenderCtx,
  from: number,
  to: number,
): void {
  let pos = from
  for (let child = node.firstChild; child; child = child.nextSibling) {
    if (child.to <= from) continue
    if (child.from >= to) break
    const start = Math.max(child.from, from)
    if (start > pos) appendText(parent, ctx.source.slice(pos, start), pos, start)
    if (child.from >= from && child.to <= to) renderNode(parent, child, ctx)
    pos = Math.min(child.to, to)
  }
  if (pos < to) appendText(parent, ctx.source.slice(pos, to), pos, to)
}

function renderImage(parent: HTMLElement, node: SyntaxNode, ctx: RenderCtx): void {
  const parts = imageParts(node, ctx.references)
  if (!parts) {
    appendText(parent, ctx.source.slice(node.from, node.to), node.from, node.to)
    return
  }
  const img = document.createElement("img")
  img.className = "omd-image"
  img.alt = parts.alt
  img.src = ctx.options?.resolveSrc ? ctx.options.resolveSrc(parts.src) : parts.src
  img.dataset.omdSrc = parts.src
  img.dataset.from = String(node.from)
  img.dataset.to = String(node.to)
  if (parts.title !== null) img.title = parts.title
  parent.appendChild(img)
}

function renderInlineMath(parent: HTMLElement, node: SyntaxNode, ctx: RenderCtx): void {
  const inner = markedInner(node, ctx.source, "MathMark")
  const code = document.createElement("code")
  code.className = "omd-cell-math"
  appendText(code, inner.text, inner.from, inner.to)
  parent.appendChild(code)
}

function renderEscape(parent: HTMLElement, node: SyntaxNode, ctx: RenderCtx): void {
  const parts = escapeParts(node)
  if (!parts) {
    appendText(parent, ctx.source.slice(node.from, node.to), node.from, node.to)
    return
  }
  appendText(
    parent,
    ctx.source.slice(parts.valueFrom, parts.valueTo),
    parts.valueFrom,
    parts.valueTo,
  )
}

function renderHardBreak(parent: HTMLElement, node: SyntaxNode): void {
  const br = document.createElement("br")
  br.dataset.from = String(node.from)
  br.dataset.to = String(node.to)
  parent.appendChild(br)
}

function renderEntity(parent: HTMLElement, node: SyntaxNode, ctx: RenderCtx): void {
  const raw = ctx.source.slice(node.from, node.to)
  appendText(parent, decodeHtmlEntity(raw) ?? raw, node.from, node.to)
}

function renderEmoji(parent: HTMLElement, node: SyntaxNode, ctx: RenderCtx): void {
  const raw = ctx.source.slice(node.from, node.to)
  appendText(parent, resolveEmoji(raw.slice(1, -1)) ?? raw, node.from, node.to)
}

function renderFootnote(parent: HTMLElement, node: SyntaxNode, ctx: RenderCtx): void {
  const sup = document.createElement("sup")
  sup.className = "omd-footnote"
  let pos = node.from
  for (let child = node.firstChild; child && child.from < node.to; child = child.nextSibling) {
    const stop = Math.min(child.to, node.to)
    if (child.from > pos) appendText(sup, ctx.source.slice(pos, child.from), pos, child.from)
    if (child.name !== "FootnoteMark") renderNode(sup, child, ctx)
    pos = stop
  }
  if (pos < node.to) appendText(sup, ctx.source.slice(pos, node.to), pos, node.to)
  parent.appendChild(sup)
}
