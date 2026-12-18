import type { SyntaxNode } from "@lezer/common"
import { resolveEmoji } from "../parse/emoji"
import { decodeHtmlEntity } from "../parse/entities"
import { escapeParts, hardBreakParts } from "./breaks"
import { parseSafeHtmlImgTag } from "./htmlImg"
import type { MarkdownReferenceContext, MarkdownSlice } from "./references"

/** The visible label interval of a `Link`/`Image` node (brackets excluded). */
export interface LabelRange {
  readonly from: number
  readonly to: number
}

/** A resolved destination, as the reference resolver hands it back. */
export interface LinkTarget {
  readonly href: string
  readonly title: string | null
}

const BARE_ANCHOR_OPEN = /^<a\s+(id|name)=(?:"([^"<>]+)"|'([^'<>]+)')\s*>$/i
const BARE_ANCHOR_CLOSE = /^<\/a\s*>$/i

function isRawAnchorTag(raw: string): boolean {
  return BARE_ANCHOR_CLOSE.test(raw) || BARE_ANCHOR_OPEN.test(raw)
}

function isReferenceContext(
  source: MarkdownSlice | MarkdownReferenceContext,
): source is MarkdownReferenceContext {
  return "resolveReference" in source
}

// Syntax marks (`LinkMark`, `EmphasisMark`, `CodeMark`, …) are structure, not
// visible text; Lezer names every one of them `*Mark`.
function isSyntaxMark(name: string): boolean {
  return name.endsWith("Mark")
}

function appendLinkOrImage(
  source: MarkdownSlice | MarkdownReferenceContext,
  child: SyntaxNode,
  start: number,
  end: number,
  out: string[],
): void {
  const label = labelRange(child, source)
  if (!label) {
    out.push(source.sliceString(start, end))
    return
  }
  const resolved = inlineTarget(child, source, label.to) !== null
    || (isReferenceContext(source) && referenceTarget(child, source, label) !== null)
  const innerFrom = Math.max(label.from, start)
  const innerTo = Math.min(label.to, end)
  if (resolved) {
    if (innerTo > innerFrom) appendRange(source, child, innerFrom, innerTo, out)
    return
  }
  // Unresolved shortcut/reference brackets (e.g. `[WIP]`, `array[0]`) are literal
  // prose delimiters, not links; keep the outer brackets/suffix while still
  // projecting escapes, entities, and inline marks inside.
  const prefixEnd = Math.min(label.from, end)
  if (prefixEnd > start) out.push(source.sliceString(start, prefixEnd))
  if (innerTo > innerFrom) appendRange(source, child, innerFrom, innerTo, out)
  const suffixStart = Math.max(label.to, start)
  if (end > suffixStart) out.push(source.sliceString(suffixStart, end))
}

function appendChild(
  source: MarkdownSlice | MarkdownReferenceContext,
  child: SyntaxNode,
  from: number,
  to: number,
  out: string[],
): void {
  const start = Math.max(child.from, from)
  const end = Math.min(child.to, to)
  if (end <= start) return
  const wholeNode = start === child.from && end === child.to
  switch (child.name) {
    case "Entity": {
      const raw = source.sliceString(start, end)
      out.push(wholeNode ? (decodeHtmlEntity(raw) ?? raw) : raw)
      return
    }
    case "Escape": {
      const parts = escapeParts(child)
      if (!parts) {
        out.push(source.sliceString(start, end))
        return
      }
      const valueFrom = Math.max(parts.valueFrom, start)
      const valueTo = Math.min(parts.valueTo, end)
      if (valueTo > valueFrom) out.push(source.sliceString(valueFrom, valueTo))
      return
    }
    case "HardBreak": {
      const parts = hardBreakParts(child, source)
      if (!parts) {
        out.push(source.sliceString(start, end))
        return
      }
      const newlineFrom = Math.max(parts.newlineFrom, start)
      const newlineTo = Math.min(parts.newlineTo, end)
      if (newlineTo > newlineFrom) out.push(source.sliceString(newlineFrom, newlineTo))
      return
    }
    case "Emoji": {
      const raw = source.sliceString(start, end)
      out.push(wholeNode ? (resolveEmoji(raw.slice(1, -1)) ?? raw) : raw)
      return
    }
    case "HTMLTag": {
      const raw = source.sliceString(start, end)
      if (wholeNode) {
        if (isRawAnchorTag(raw)) return
        const img = parseSafeHtmlImgTag(raw)
        if (img) {
          if (img.alt) out.push(img.alt)
          return
        }
      }
      out.push(raw)
      return
    }
    case "Autolink": {
      const url = child.getChild("URL")
      if (!url) {
        out.push(source.sliceString(start, end))
        return
      }
      const urlFrom = Math.max(url.from, start)
      const urlTo = Math.min(url.to, end)
      if (urlTo > urlFrom) out.push(source.sliceString(urlFrom, urlTo))
      return
    }
    case "Link":
    case "Image":
      appendLinkOrImage(source, child, start, end, out)
      return
    default:
  }
  if (isSyntaxMark(child.name)) return
  if (child.firstChild) {
    appendRange(source, child, start, end, out)
    return
  }
  out.push(source.sliceString(start, end))
}

function appendRange(
  source: MarkdownSlice | MarkdownReferenceContext,
  node: SyntaxNode,
  from: number,
  to: number,
  out: string[],
): void {
  let pos = from
  for (let child = node.firstChild; child; child = child.nextSibling) {
    if (child.to <= from) continue
    if (child.from >= to) break
    const start = Math.max(child.from, from)
    if (start > pos) out.push(source.sliceString(pos, start))
    appendChild(source, child, from, to, out)
    pos = Math.max(pos, Math.min(child.to, to))
  }
  if (pos < to) out.push(source.sliceString(pos, to))
}

/**
 * Visible text of an inline subtree: syntax marks dropped, escapes/entities/emoji
 * decoded, resolved links/images reduced to their labels, everything else kept.
 * Reads only `[from, to)` (plus optional reference resolution via `source`).
 */
export function visibleInlineText(
  source: MarkdownSlice | MarkdownReferenceContext,
  node: SyntaxNode,
  from: number,
  to: number,
): string {
  if (to <= from) return ""
  const out: string[] = []
  appendRange(source, node, from, to, out)
  return out.join("")
}

/** Destination text without CommonMark's `<…>` wrapper. */
export function destinationOf(raw: string): string {
  const text = raw.trim()
  return text.length >= 2 && text.startsWith("<") && text.endsWith(">") ? text.slice(1, -1) : text
}

/** Title text without its `"…"` / `'…'` / `(…)` delimiters. */
export function titleOf(node: SyntaxNode | null, source: MarkdownSlice): string | null {
  if (!node) return null
  const raw = source.sliceString(node.from, node.to).trim()
  if (raw.length < 2) return raw || null
  const open = raw[0]
  const close = open === "(" ? ")" : open
  if ((open === '"' || open === "'" || open === "(") && raw.endsWith(close)) return raw.slice(1, -1)
  return raw
}

/**
 * The label interval of a `Link`/`Image`: after its opening bracket mark, up to
 * the last closing `]` mark (a reference `LinkLabel` is a separate node).
 */
export function labelRange(node: SyntaxNode, source: MarkdownSlice): LabelRange | null {
  const open = node.firstChild
  if (!open || open.name !== "LinkMark") return null
  if (!source.sliceString(open.from, open.to).endsWith("[")) return null
  let close: SyntaxNode | null = null
  for (let child = open.nextSibling; child; child = child.nextSibling) {
    if (child.name === "LinkMark" && source.sliceString(child.from, child.to) === "]") close = child
  }
  return close ? { from: open.to, to: close.from } : null
}

/** Direct `URL` child of a `Link`/`Image` located at or after `afterPos` (past its label). */
export function destinationUrl(node: SyntaxNode, afterPos: number): SyntaxNode | null {
  for (let child = node.firstChild; child; child = child.nextSibling) {
    if (child.name === "URL" && child.from >= afterPos) return child
  }
  return null
}

/**
 * Inline `( ... )` destination and title past `afterPos` (`label.to`), including
 * empty destinations (`[docs]()`, `[docs]( "title")`) that omit a `URL` node and
 * must never fall back to shortcut reference lookup.
 */
function inlineTarget(
  node: SyntaxNode,
  source: MarkdownSlice,
  afterPos: number,
): LinkTarget | null {
  let sawOpenParen = false
  let url: SyntaxNode | null = null
  let title: SyntaxNode | null = null
  for (let child = node.firstChild; child; child = child.nextSibling) {
    if (child.from < afterPos) continue
    if (child.name === "LinkMark" && source.sliceString(child.from, child.to) === "(") {
      sawOpenParen = true
    } else if (child.name === "URL" && !url) {
      url = child
    } else if (child.name === "LinkTitle" && !title) {
      title = child
    }
  }
  if (!url && !sawOpenParen) return null
  return {
    href: url ? destinationOf(source.sliceString(url.from, url.to)) : "",
    title: titleOf(title, source),
  }
}

/**
 * Destination and title of a `Link`/`Image`: inline `( ... )` tail (`URL` and/or
 * `LinkTitle`, or empty `""`), or a reference label resolved through the bounded
 * lookup. `null` when a reference does not resolve.
 */
export function referenceTarget(
  node: SyntaxNode,
  source: MarkdownReferenceContext,
  label: LabelRange,
): LinkTarget | null {
  const inline = inlineTarget(node, source, label.to)
  if (inline) return inline
  const reference = node.getChild("LinkLabel")
  const key = reference
    ? source.sliceString(reference.from, reference.to)
    : source.sliceString(label.from, label.to)
  // `[]` is a collapsed reference: it resolves by its own label text.
  const lookup = key === "[]" ? source.sliceString(label.from, label.to) : key
  if (!lookup) return null
  return source.resolveReference(lookup)
}
