import type { SyntaxNode } from "@lezer/common"
import { parseSafeHtmlImgTag } from "./htmlImg"
import {
  splitImageLabel,
  type ImageAlign,
  type ImageParts,
  type SafeHtmlImgSize,
} from "./imageLayout"
import {
  imageLabelSupportsModifiers,
  labelRange,
  referenceTarget,
  visibleInlineText,
} from "./inlineText"
import type { MarkdownReferenceContext, MarkdownSlice } from "./references"

export type { ImageAlign, ImageParts, SafeHtmlImgSize }

export interface ImageParagraphItem {
  readonly kind: "markdown" | "html"
  readonly from: number
  readonly to: number
  readonly parts: ImageParts
}

export interface ImageParagraphInfo {
  readonly items: readonly ImageParagraphItem[]
  readonly explicitAlign: ImageAlign | null
}

const ASCII_WHITESPACE_ONLY = /^[ \t\r\n]*$/

export function imageParts(node: SyntaxNode, source: MarkdownReferenceContext): ImageParts | null {
  if (node.name !== "Image") return null
  const label = labelRange(node, source)
  if (!label) return null
  const target = referenceTarget(node, source, label)
  if (!target) return null
  const split = imageLabelSupportsModifiers(node, source, label)
    ? splitImageLabel(source.sliceString(label.from, label.to))
    : null
  const altEnd = split ? label.from + split.altEnd : label.to
  return {
    src: target.href,
    alt: visibleInlineText(source, node, label.from, altEnd),
    title: target.title,
    size: split?.size ?? null,
    align: split?.align ?? null,
  }
}

export function imageParagraph(
  node: SyntaxNode,
  source: MarkdownReferenceContext,
): ImageParagraphInfo | null {
  if (node.name !== "Paragraph") return null
  if (sharesFirstLineWithListMark(node, source)) return null

  const items: ImageParagraphItem[] = []
  let explicitAlign: ImageAlign | null = null
  let pos = node.from

  for (let child = node.firstChild; child; child = child.nextSibling) {
    if (child.from > pos && !ASCII_WHITESPACE_ONLY.test(source.sliceString(pos, child.from))) {
      return null
    }
    if (child.name === "HardBreak" || child.name === "QuoteMark") {
      pos = child.to
      continue
    }
    if (child.name === "Image") {
      const parts = imageParts(child, source)
      if (!parts || parts.src === "") return null
      items.push({ kind: "markdown", from: child.from, to: child.to, parts })
      if (explicitAlign === null && parts.align !== null) explicitAlign = parts.align
      pos = child.to
      continue
    }
    if (child.name === "HTMLTag") {
      const img = parseSafeHtmlImgTag(source.sliceString(child.from, child.to))
      if (!img || img.src === "") return null
      items.push({ kind: "html", from: child.from, to: child.to, parts: img })
      if (explicitAlign === null && img.align !== null) explicitAlign = img.align
      pos = child.to
      continue
    }
    return null
  }

  if (node.to > pos && !ASCII_WHITESPACE_ONLY.test(source.sliceString(pos, node.to))) {
    return null
  }
  if (items.length === 0) return null
  return { items, explicitAlign }
}

function sharesFirstLineWithListMark(node: SyntaxNode, source: MarkdownSlice): boolean {
  let current: SyntaxNode = node
  for (let ancestor = node.parent; ancestor; ancestor = ancestor.parent) {
    const prev = current.prevSibling
    if (ancestor.name === "ListItem") {
      if (!prev || prev.name !== "ListMark") return false
      return !hasLineBreak(source.sliceString(prev.from, node.from))
    }
    if (ancestor.name !== "Blockquote") return false
    if (prev && (prev.name !== "QuoteMark" || prev.prevSibling !== null)) return false
    current = ancestor
  }
  return false
}

function hasLineBreak(text: string): boolean {
  return text.includes("\n") || text.includes("\r")
}
