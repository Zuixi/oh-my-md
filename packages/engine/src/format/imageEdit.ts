import { isolateHistory } from "@codemirror/commands"
import { syntaxTree, syntaxTreeAvailable } from "@codemirror/language"
import { Transaction, type ChangeSpec, type EditorState, type TransactionSpec } from "@codemirror/state"
import type { SyntaxNode } from "@lezer/common"
import {
  CHAR_CARRIAGE_RETURN,
  CHAR_FORM_FEED,
  CHAR_NEWLINE,
  CHAR_SPACE,
  CHAR_TAB,
} from "../parse/chars"
import {
  parseSafeHtmlImageBlock,
  parseSafeHtmlImgTag,
  type SafeHtmlImg,
  type SafeHtmlImgBlock,
} from "../semantic/htmlImg"
import { imageParagraph, imageParts, type ImageParagraphInfo } from "../semantic/image"
import {
  formatImageModifiers,
  isValidSafeHtmlImgSize,
  splitImageLabel,
  type ImageAlign,
  type SafeHtmlImgSize,
  type SplitImageLabelResult,
} from "../semantic/imageLayout"
import { imageLabelSupportsModifiers, labelRange } from "../semantic/inlineText"
import { editorReferenceContext, type MarkdownReferenceContext } from "../semantic/references"
import { hasAncestor } from "./semantics"

export type ImageEdit =
  | { readonly size: SafeHtmlImgSize | null }
  | { readonly align: ImageAlign | null }

export interface InspectedImageTarget {
  readonly pos: number
  readonly currentSize: SafeHtmlImgSize | null
  readonly explicitAlign: ImageAlign | null
  readonly canResize: boolean
  readonly canAlign: boolean
}

const IMAGE_EDIT_USER_EVENT = "input.image"
const TABLE_ANCESTORS: ReadonlySet<string> = new Set(["Table"])
const SIZE_ATTR_NAMES: ReadonlySet<string> = new Set(["width", "height", "style"])

export function inspectImageTarget(state: EditorState, pos: number): InspectedImageTarget | null {
  const target = resolveValidImageTarget(state, pos)
  if (!target) return null

  if (target.name === "HTMLBlock") {
    const raw = state.doc.sliceString(target.from, target.to)
    const block = parseSafeHtmlImageBlock(raw)
    if (!block) return null
    const item = block.items.find(entry => target.from + entry.from <= pos && pos < target.from + entry.to)
    if (!item) return null
    return {
      pos,
      currentSize: item.parts.size,
      explicitAlign: block.align,
      canResize: true,
      canAlign: true,
    }
  }

  const refs = editorReferenceContext(state)
  if (target.name === "Image") {
    const parts = imageParts(target, refs)
    if (!parts) return null
    const label = labelRange(target, state.doc)
    const canResize = Boolean(label && imageLabelSupportsModifiers(target, state.doc, label))
    const alignInfo = inspectParagraphAlign(state, target, refs)
    return {
      pos,
      currentSize: parts.size,
      explicitAlign: alignInfo.explicitAlign,
      canResize,
      canAlign: alignInfo.canAlign,
    }
  }

  if (target.name === "HTMLTag") {
    const img = parseSafeHtmlImgTag(state.doc.sliceString(target.from, target.to))
    if (!img) return null
    const alignInfo = inspectParagraphAlign(state, target, refs)
    return {
      pos,
      currentSize: img.size,
      explicitAlign: alignInfo.explicitAlign,
      canResize: true,
      canAlign: alignInfo.canAlign,
    }
  }

  return null
}

export function planImageEdit(
  state: EditorState,
  pos: number,
  edit: ImageEdit,
): TransactionSpec | null {
  const target = resolveValidImageTarget(state, pos)
  if (!target) return null

  const changes = "size" in edit
    ? planSizeChanges(state, target, pos, edit.size)
    : planAlignChanges(state, target, edit.align)
  if (!changes || changes.length === 0) return null

  return {
    changes,
    annotations: [
      isolateHistory.of("full"),
      Transaction.userEvent.of(IMAGE_EDIT_USER_EVENT),
    ],
  }
}

function resolveValidImageTarget(state: EditorState, pos: number): SyntaxNode | null {
  if (!Number.isInteger(pos) || pos < 0 || pos >= state.doc.length) return null
  if (!syntaxTreeAvailable(state, pos)) return null
  const target = resolveImageTarget(state, pos)
  if (!target || !syntaxTreeAvailable(state, target.to)) return null
  if (hasAncestor(target, TABLE_ANCESTORS)) return null
  return target
}

function resolveImageTarget(state: EditorState, pos: number): SyntaxNode | null {
  let node: SyntaxNode | null = syntaxTree(state).resolveInner(pos, 1)
  while (node) {
    if (
      (node.name === "Image" || node.name === "HTMLTag" || node.name === "HTMLBlock")
      && node.from <= pos
      && pos < node.to
    ) {
      return node
    }
    node = node.parent
  }
  return null
}

function inspectParagraphAlign(
  state: EditorState,
  target: SyntaxNode,
  refs: MarkdownReferenceContext,
): { readonly canAlign: boolean; readonly explicitAlign: ImageAlign | null } {
  const paragraph = target.parent
  if (!paragraph || paragraph.name !== "Paragraph" || !syntaxTreeAvailable(state, paragraph.to)) {
    return { canAlign: false, explicitAlign: null }
  }
  const info = imageParagraph(paragraph, refs)
  if (!info || !info.items.some(item => item.from === target.from && item.to === target.to)) {
    return { canAlign: false, explicitAlign: null }
  }
  if (!allParagraphItemsEditable(state, paragraph, info)) {
    return { canAlign: false, explicitAlign: null }
  }
  return { canAlign: true, explicitAlign: info.explicitAlign }
}

function allParagraphItemsEditable(
  state: EditorState,
  paragraph: SyntaxNode,
  info: ImageParagraphInfo,
): boolean {
  let child = paragraph.firstChild
  for (const item of info.items) {
    while (child && child.from < item.from) child = child.nextSibling
    if (item.kind !== "markdown") continue
    if (!child || child.name !== "Image" || child.from !== item.from || child.to !== item.to) {
      return false
    }
    const label = labelRange(child, state.doc)
    if (!label || !imageLabelSupportsModifiers(child, state.doc, label)) return false
  }
  return true
}

function planSizeChanges(
  state: EditorState,
  target: SyntaxNode,
  pos: number,
  size: SafeHtmlImgSize | null,
): ChangeSpec[] | null {
  if (size !== null && !isValidSafeHtmlImgSize(size)) return null
  if (target.name === "Image") return planMarkdownSizeChange(state, target, size)
  if (target.name === "HTMLTag") return planHtmlTagSizeChange(state, target, size)
  if (target.name === "HTMLBlock") return planHtmlBlockSizeChange(state, target, pos, size)
  return null
}

function planMarkdownLabelEdit(
  state: EditorState,
  node: SyntaxNode,
  nextModifiers: (split: SplitImageLabelResult) => {
    readonly align: ImageAlign | null
    readonly size: SafeHtmlImgSize | null
  },
): ChangeSpec | null | "invalid" {
  const label = labelRange(node, state.doc)
  if (!label || !imageLabelSupportsModifiers(node, state.doc, label)) return "invalid"
  const rawLabel = state.doc.sliceString(label.from, label.to)
  const split = splitImageLabel(rawLabel)
  const { align, size } = nextModifiers(split)
  const nextLabel = rawLabel.slice(0, split.altEnd) + formatImageModifiers(align, size)
  if (nextLabel === rawLabel) return null
  return { from: label.from, to: label.to, insert: nextLabel }
}

function planMarkdownSizeChange(
  state: EditorState,
  node: SyntaxNode,
  size: SafeHtmlImgSize | null,
): ChangeSpec[] | null {
  if (
    size !== null
    && (size.width === undefined || (typeof size.width === "string" && size.height !== undefined))
  ) {
    return null
  }
  if (!imageParts(node, editorReferenceContext(state))) return null
  const edit = planMarkdownLabelEdit(state, node, split => ({ align: split.align, size }))
  return edit && edit !== "invalid" ? [edit] : null
}

function planHtmlTagSizeChange(
  state: EditorState,
  node: SyntaxNode,
  size: SafeHtmlImgSize | null,
): ChangeSpec[] | null {
  const raw = state.doc.sliceString(node.from, node.to)
  const img = parseSafeHtmlImgTag(raw)
  if (!img) return null
  const next = rewriteImgTagSize(raw, img, size)
  if (next === raw) return null
  return [{ from: node.from, to: node.to, insert: next }]
}

function planHtmlBlockSizeChange(
  state: EditorState,
  node: SyntaxNode,
  pos: number,
  size: SafeHtmlImgSize | null,
): ChangeSpec[] | null {
  const raw = state.doc.sliceString(node.from, node.to)
  const block = parseSafeHtmlImageBlock(raw)
  if (!block) return null
  const item = block.items.find(entry => node.from + entry.from <= pos && pos < node.from + entry.to)
  if (!item) return null
  const itemRaw = raw.slice(item.from, item.to)
  const next = rewriteImgTagSize(itemRaw, item.parts, size)
  if (next === itemRaw) return null
  return [{ from: node.from + item.from, to: node.from + item.to, insert: next }]
}

function planAlignChanges(
  state: EditorState,
  target: SyntaxNode,
  align: ImageAlign | null,
): ChangeSpec[] | null {
  if (target.name === "HTMLBlock") return planHtmlBlockAlignChanges(state, target, align)
  if (target.name === "Image" || target.name === "HTMLTag") {
    return planParagraphAlignChanges(state, target, align)
  }
  return null
}

function planParagraphAlignChanges(
  state: EditorState,
  target: SyntaxNode,
  align: ImageAlign | null,
): ChangeSpec[] | null {
  const paragraph = target.parent
  if (!paragraph || paragraph.name !== "Paragraph") return null
  if (!syntaxTreeAvailable(state, paragraph.to)) return null
  const info = imageParagraph(paragraph, editorReferenceContext(state))
  if (!info) return null
  if (!info.items.some(item => item.from === target.from && item.to === target.to)) return null

  const changes: ChangeSpec[] = []
  let child = paragraph.firstChild
  for (const item of info.items) {
    while (child && child.from < item.from) child = child.nextSibling
    if (item.kind === "markdown") {
      if (!child || child.name !== "Image" || child.from !== item.from || child.to !== item.to) {
        return null
      }
      const edit = planMarkdownLabelEdit(state, child, split => ({ align, size: split.size }))
      if (edit === "invalid") return null
      if (edit) changes.push(edit)
      continue
    }
    const rawTag = state.doc.sliceString(item.from, item.to)
    const img = parseSafeHtmlImgTag(rawTag)
    if (!img) return null
    const nextTag = rewriteImgTagAlign(rawTag, img, align)
    if (nextTag !== rawTag) {
      changes.push({ from: item.from, to: item.to, insert: nextTag })
    }
  }
  return changes.length > 0 ? changes : null
}

function planHtmlBlockAlignChanges(
  state: EditorState,
  node: SyntaxNode,
  align: ImageAlign | null,
): ChangeSpec[] | null {
  const raw = state.doc.sliceString(node.from, node.to)
  const block = parseSafeHtmlImageBlock(raw)
  if (!block) return null
  if (block.tag !== null) return planWrappedBlockAlignChanges(node.from, raw, block, align)
  const item = block.items[0]
  if (!item) return null
  const itemRaw = raw.slice(item.from, item.to)
  const next = rewriteImgTagAlign(itemRaw, item.parts, align)
  if (next === itemRaw) return null
  return [{ from: node.from + item.from, to: node.from + item.to, insert: next }]
}

function planWrappedBlockAlignChanges(
  blockFrom: number,
  raw: string,
  block: SafeHtmlImgBlock,
  align: ImageAlign | null,
): ChangeSpec[] | null {
  if (!block.tag || !block.open || !block.close) return null
  if (block.tag === "center") {
    if (align === "center") return null
    const nextOpen = align === null ? "<p>" : `<p align="${align}">`
    return [
      { from: blockFrom + block.open.from, to: blockFrom + block.open.to, insert: nextOpen },
      { from: blockFrom + block.close.from, to: blockFrom + block.close.to, insert: "</p>" },
    ]
  }
  const nextOpen = align === null ? `<${block.tag}>` : `<${block.tag} align="${align}">`
  const currentOpen = raw.slice(block.open.from, block.open.to)
  if (nextOpen === currentOpen) return null
  return [{ from: blockFrom + block.open.from, to: blockFrom + block.open.to, insert: nextOpen }]
}

function rewriteImgTagSize(raw: string, img: SafeHtmlImg, size: SafeHtmlImgSize | null): string {
  const lastAttr = img.attrs[img.attrs.length - 1]
  if (!lastAttr) return raw
  let out = ""
  let cursor = 0
  for (const attr of img.attrs) {
    if (!SIZE_ATTR_NAMES.has(attr.name)) continue
    const removeFrom = leadingWhitespaceStart(raw, attr.from)
    out += raw.slice(cursor, removeFrom)
    cursor = attr.to
  }
  out += raw.slice(cursor, lastAttr.to)
  out += formatHtmlSizeAttrs(size)
  out += raw.slice(lastAttr.to)
  return out
}

function rewriteImgTagAlign(raw: string, img: SafeHtmlImg, align: ImageAlign | null): string {
  const lastAttr = img.attrs[img.attrs.length - 1]
  if (!lastAttr) return raw
  const existing = img.attrs.find(attr => attr.name === "align")
  if (existing) {
    if (align === null) {
      const removeFrom = leadingWhitespaceStart(raw, existing.from)
      return raw.slice(0, removeFrom) + raw.slice(existing.to)
    }
    return `${raw.slice(0, existing.from)}align="${align}"${raw.slice(existing.to)}`
  }
  if (align === null) return raw
  return `${raw.slice(0, lastAttr.to)} align="${align}"${raw.slice(lastAttr.to)}`
}

function formatHtmlSizeAttrs(size: SafeHtmlImgSize | null): string {
  if (size === null) return ""
  let out = ""
  if (size.width !== undefined) out += ` width="${size.width}"`
  if (size.height !== undefined) out += ` height="${size.height}"`
  return out
}

function leadingWhitespaceStart(raw: string, pos: number): number {
  let i = pos
  while (i > 0 && isAsciiWhitespace(raw.charCodeAt(i - 1))) i--
  return i
}

function isAsciiWhitespace(code: number): boolean {
  return code === CHAR_SPACE
    || code === CHAR_TAB
    || code === CHAR_NEWLINE
    || code === CHAR_FORM_FEED
    || code === CHAR_CARRIAGE_RETURN
}
