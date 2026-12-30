import type { SyntaxNode } from "@lezer/common"
import { visibleInlineText } from "./inlineText"
import type { MarkdownReferenceContext, MarkdownSlice } from "./references"

/**
 * Minimum underline length (`--` or `==`) required before a `SetextHeading`
 * projects as an H1/H2 across live preview, outline, format commands, and
 * export. CommonMark allows a single `-` or `=`, which turns the preceding
 * paragraph into an H2/H1 on the very first keystroke of typing `- item` or
 * `---`. We cannot replace `DefaultLeafBlocks.SetextHeading` in `@lezer/markdown`
 * directly because its `isHorizontalRule` checks that parser reference by
 * identity; gating Setext semantics here preserves `Title\n---` while keeping
 * transient single-character `-` / `=` lines as plain paragraph text.
 */
export const MIN_SETEXT_UNDERLINE_CHARS = 2

const HEADING_LINE_BREAK_RE = /[ \t]*\r?\n[ \t]*/g

export function isEffectiveSetextHeading(node: SyntaxNode): boolean {
  if (node.name !== "SetextHeading1" && node.name !== "SetextHeading2") return false
  for (let child = node.firstChild; child; child = child.nextSibling) {
    if (child.name === "HeaderMark") {
      return child.to - child.from >= MIN_SETEXT_UNDERLINE_CHARS
    }
  }
  return false
}

export function isEffectiveHeading(node: SyntaxNode): boolean {
  if (node.name === "SetextHeading1" || node.name === "SetextHeading2") {
    return isEffectiveSetextHeading(node)
  }
  return /^ATXHeading[1-6]$/.test(node.name)
}

/**
 * Visible plain text of a heading node, shared by the document outline,
 * anchor navigation, and HTML export heading IDs.
 */
export function headingPlainText(
  node: SyntaxNode,
  source: MarkdownSlice | MarkdownReferenceContext,
): string {
  return visibleInlineText(source, node, node.from, node.to)
    .replace(HEADING_LINE_BREAK_RE, " ")
    .trim()
}

export function headingSlug(text: string): string {
  return text
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .normalize("NFC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, "")
    .trim()
    .replace(/\s+/g, "-")
}

export interface AnchorLookup {
  readonly raw: string
  readonly decoded: string
  readonly slug: string | null
}

/**
 * Normalizes a `#fragment` link into raw, percent-decoded, and heading-slugged
 * candidates (falling back to the raw fragment on malformed `%` sequences).
 */
export function parseAnchorHref(href: string): AnchorLookup | null {
  if (!href.startsWith("#")) return null
  const fragment = href.slice(1)
  if (fragment.trim() === "") return null
  let decodedText = fragment
  if (fragment.includes("%")) {
    try {
      decodedText = decodeURIComponent(fragment)
    } catch {
      decodedText = fragment
    }
  }
  if (decodedText.trim() === "") return null
  const raw = fragment.toLowerCase()
  const decoded = decodedText.toLowerCase()
  const normalized = headingSlug(decodedText)
  return {
    raw,
    decoded,
    slug: normalized.length > 0 ? normalized : null,
  }
}

export function matchesAnchorSlug(itemSlug: string, lookup: AnchorLookup): boolean {
  if (!itemSlug) return false
  return itemSlug === lookup.raw
    || itemSlug === lookup.decoded
    || (lookup.slug !== null && itemSlug === lookup.slug)
}

export function matchesHtmlAnchor(idLower: string, lookup: AnchorLookup): boolean {
  if (!idLower) return false
  return idLower === lookup.raw || idLower === lookup.decoded
}
