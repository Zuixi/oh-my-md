import { Language } from "@codemirror/language"
import type { SyntaxNode } from "@lezer/common"
import { BoundedLru } from "../cache/boundedLru"
import { markdownLanguageSupport } from "./markdown"
import { decodeHtmlEntity } from "./entities"
import { resolveEmoji } from "./emoji"
import { linkParts } from "../semantic/link"
import { parseSafeHtmlImgTag, type SafeHtmlImgSize } from "../semantic/htmlImg"
import { imageParts } from "../semantic/image"
import { escapeParts } from "../semantic/breaks"
import { labelRange } from "../semantic/inlineText"
import { stringReferenceContext, type MarkdownReferenceContext } from "../semantic/references"

/** `parseCell` 的参考式链接解析入口：单元格外的定义由调用方提供。 */
export interface CellParseOptions {
  resolveReference?: MarkdownReferenceContext["resolveReference"]
  // "gfm-table"：源是 GFM 行切分后的原始 cell Markdown，表格层已经吃掉了 `\|` 的
  // 屏蔽反斜杠（行内代码没有 Escape 子节点，只能在这里补那一个）。默认 "markdown"
  // 保持独立调用的 Markdown 语义。
  pipeEscapes?: "markdown" | "gfm-table"
}

// Table cell rendering AST parsed by the engine's Markdown parser and shared by
// live preview (decorations/widgets/tableCell.ts) and HTML export (export/tableHtml.ts).
export type CellNode =
  | { readonly type: "text"; readonly text: string }
  | { readonly type: "code"; readonly text: string }
  | { readonly type: "math"; readonly text: string }
  | { readonly type: "em"; readonly children: readonly CellNode[] }
  | { readonly type: "strong"; readonly children: readonly CellNode[] }
  | { readonly type: "del"; readonly children: readonly CellNode[] }
  | { readonly type: "mark"; readonly children: readonly CellNode[] }
  | { readonly type: "underline"; readonly children: readonly CellNode[] }
  | { readonly type: "kbd"; readonly children: readonly CellNode[] }
  | { readonly type: "sub"; readonly children: readonly CellNode[] }
  | { readonly type: "sup"; readonly children: readonly CellNode[] }
  | { readonly type: "link"; readonly href: string; readonly title: string | null; readonly children: readonly CellNode[] }
  | { readonly type: "image"; readonly src: string; readonly alt: string; readonly title: string | null; readonly size?: SafeHtmlImgSize | null }
  | { readonly type: "br" }
  | { readonly type: "hr" }
  | { readonly type: "ul"; readonly children: readonly CellNode[] }
  | { readonly type: "ol"; readonly children: readonly CellNode[] }
  | { readonly type: "li"; readonly children: readonly CellNode[] }
  | { readonly type: "blockquote"; readonly children: readonly CellNode[] }
  | { readonly type: "pre"; readonly text: string }

let language: Language | null = null

/** 单元格解析与格内投影共用的 Language。不要在调用方再造一份。 */
export function cellLanguage(): Language {
  if (!language) language = markdownLanguageSupport().language
  return language
}

// 有界上下文：切片只读本 cell 的 source，定义解析用调用方给的 resolver，
// 否则用片段自身的定义（同一个引擎 parser 解析，不另造 AST）。
interface CellContext extends MarkdownReferenceContext {
  readonly gfmPipes: boolean
}

function cellContext(source: string, options?: CellParseOptions): CellContext {
  const gfmPipes = options?.pipeEscapes === "gfm-table"
  const resolve = options?.resolveReference
  if (!resolve) return { ...stringReferenceContext(source), gfmPipes }
  return { sliceString: (from, to) => source.slice(from, to), resolveReference: resolve, gfmPipes }
}

// 行内代码是不透明值：GFM 行切分只为 `\|` 保留了「奇数个反斜杠 + 管道」里的一个
// 屏蔽反斜杠，去掉的只能是这一个；其余反斜杠是代码的字面量，必须原样保留。
export function decodeShieldedPipes(text: string): string {
  return text.replace(/(\\+)\|/g, (match, run: string) =>
    run.length % 2 === 1 ? `${run.slice(1)}|` : match)
}

// Syntax marker nodes carry delimiter structure rather than visible cell text.
export const CELL_HIDDEN_NODES: ReadonlySet<string> = new Set([
  "EmphasisMark", "StrikethroughMark", "HighlightMark", "UnderlineMark", "KbdMark",
  "LinkMark", "CodeMark", "MathMark", "HeaderMark", "ListMark", "QuoteMark",
  "TaskMarker", "CodeInfo", "TableDelimiter", "RiseMark",
])

const HTML_BR_TAG_RE = /^<br\s*\/?>$/i
const HTML_HR_TAG_RE = /^<hr\s*\/?>$/i

/** Recognizes standalone `<br>` / `<hr>` HTML tags rendered as break/rule elements inside table cells. */
export function cellHtmlBreakTag(raw: string): "br" | "hr" | null {
  if (HTML_BR_TAG_RE.test(raw)) return "br"
  if (HTML_HR_TAG_RE.test(raw)) return "hr"
  return null
}

// 取首尾一对 mark 之间的内容，兼容 `` ` `` / `` `` ` `` `` 等不同宽度。
function betweenMarks(node: SyntaxNode, src: string, markName: string): string {
  const marks: { from: number; to: number }[] = []
  for (let child = node.firstChild; child; child = child.nextSibling)
    if (child.name === markName) marks.push({ from: child.from, to: child.to })
  if (marks.length >= 2) return src.slice(marks[0].to, marks[marks.length - 1].from)
  return src.slice(node.from, node.to).replace(/^`+|`+$/g, "")
}

function trimOuterText(nodes: CellNode[]): CellNode[] {
  if (nodes.length === 0) return nodes
  const first = nodes[0]
  if (first.type === "text") {
    nodes[0] = { type: "text", text: first.text.replace(/^[ \t]+/, "") }
  }
  if (nodes.length > 1) {
    const lastIdx = nodes.length - 1
    const last = nodes[lastIdx]
    if (last.type === "text") {
      nodes[lastIdx] = { type: "text", text: last.text.replace(/[ \t]+$/, "") }
    }
  }
  return nodes
}

function pushCellNode(out: CellNode[], node: CellNode): void {
  const last = out[out.length - 1]
  if (last?.type === "text" && node.type === "text") {
    out[out.length - 1] = { type: "text", text: last.text + node.text }
    return
  }
  out.push(node)
}

function unresolvedBracketNodes(node: SyntaxNode, src: string, ctx: CellContext): CellNode[] {
  const label = labelRange(node, ctx)
  if (!label) return [{ type: "text", text: src.slice(node.from, node.to) }]
  const out: CellNode[] = []
  if (label.from > node.from) pushCellNode(out, { type: "text", text: src.slice(node.from, label.from) })
  for (const child of cellChildren(node, src, ctx, label.to, label.from)) pushCellNode(out, child)
  if (node.to > label.to) pushCellNode(out, { type: "text", text: src.slice(label.to, node.to) })
  return out
}

function cellChild(node: SyntaxNode, src: string, ctx: CellContext): CellNode | readonly CellNode[] | null {
  switch (node.name) {
    case "Document":
    case "Paragraph":
      return null
    case "LinkReference":
      // Table cells are inline GFM contexts, never block reference definitions.
      return { type: "text", text: src.slice(node.from, node.to) }
    case "Emphasis": return { type: "em", children: cellChildren(node, src, ctx) }
    case "StrongEmphasis": return { type: "strong", children: cellChildren(node, src, ctx) }
    case "Strikethrough": return { type: "del", children: cellChildren(node, src, ctx) }
    case "Highlight": return { type: "mark", children: cellChildren(node, src, ctx) }
    case "Underline": return { type: "underline", children: cellChildren(node, src, ctx) }
    case "Kbd": return { type: "kbd", children: cellChildren(node, src, ctx) }
    case "Subscript": return { type: "sub", children: cellChildren(node, src, ctx) }
    case "Superscript": return { type: "sup", children: cellChildren(node, src, ctx) }
    case "InlineCode": {
      const text = betweenMarks(node, src, "CodeMark")
      return { type: "code", text: ctx.gfmPipes ? decodeShieldedPipes(text) : text }
    }
    case "InlineMath":
    case "MathBlock": return { type: "math", text: betweenMarks(node, src, "MathMark") }
    case "Link":
    case "Autolink": {
      const parts = linkParts(node, ctx)
      // Unresolved brackets keep outer `[`/`]` literal while formatting inner inline syntax.
      if (!parts) return unresolvedBracketNodes(node, src, ctx)
      return {
        type: "link",
        href: parts.href,
        title: parts.title,
        children: parts.kind === "autolink"
          ? [{ type: "text", text: parts.text }]
          : cellChildren(node, src, ctx, parts.labelTo, parts.labelFrom),
      }
    }
    case "Image": {
      const parts = imageParts(node, ctx)
      if (!parts) return unresolvedBracketNodes(node, src, ctx)
      return { type: "image", src: parts.src, alt: parts.alt, title: parts.title }
    }
    case "Entity": {
      const raw = src.slice(node.from, node.to)
      return { type: "text", text: decodeHtmlEntity(raw) ?? raw }
    }
    // Escape 是「marker + 真实字符」的双段语义：只保留被转义字符。
    case "Escape": {
      const parts = escapeParts(node)
      if (!parts) return { type: "text", text: src.slice(node.from, node.to) }
      return { type: "text", text: src.slice(parts.valueFrom, parts.valueTo) }
    }
    case "HardBreak": return { type: "br" }
    case "Emoji": {
      const raw = src.slice(node.from, node.to)
      return { type: "text", text: resolveEmoji(raw.slice(1, -1)) ?? raw }
    }
    case "HTMLTag":
    case "HTMLBlock": {
      const raw = src.slice(node.from, node.to)
      const trimmed = raw.trim()
      const breakTag = cellHtmlBreakTag(trimmed)
      if (breakTag) return { type: breakTag }
      const img = parseSafeHtmlImgTag(raw)
      if (img) {
        return img.size
          ? { type: "image", src: img.src, alt: img.alt, title: img.title, size: img.size }
          : { type: "image", src: img.src, alt: img.alt, title: img.title }
      }
      return { type: "text", text: raw }
    }
    case "BulletList": return { type: "ul", children: cellChildren(node, src, ctx) }
    case "OrderedList": return { type: "ol", children: cellChildren(node, src, ctx) }
    case "ListItem": return { type: "li", children: trimOuterText(cellChildren(node, src, ctx)) }
    case "Blockquote": return { type: "blockquote", children: trimOuterText(cellChildren(node, src, ctx)) }
    case "FencedCode": {
      const parts: string[] = []
      for (let child = node.firstChild; child; child = child.nextSibling)
        if (child.name === "CodeText") parts.push(src.slice(child.from, child.to))
      return { type: "pre", text: parts.join("") }
    }
    case "CodeBlock": return { type: "pre", text: src.slice(node.from, node.to) }
    case "HorizontalRule": return { type: "hr" }
    case "ATXHeading1": case "ATXHeading2": case "ATXHeading3":
    case "ATXHeading4": case "ATXHeading5": case "ATXHeading6":
    case "SetextHeading1": case "SetextHeading2":
      return { type: "strong", children: trimOuterText(cellChildren(node, src, ctx)) }
  }
  if (CELL_HIDDEN_NODES.has(node.name)) return null
  return { type: "text", text: src.slice(node.from, node.to) }
}

// Read children within `[start, end)` (links slice their label range; defaults to whole node).
function cellChildren(
  node: SyntaxNode,
  src: string,
  ctx: CellContext,
  end = node.to,
  start = node.from,
): CellNode[] {
  const out: CellNode[] = []
  let pos = start
  for (let child = node.firstChild; child && child.from < end; child = child.nextSibling) {
    if (child.to <= start) continue
    const stop = Math.min(child.to, end)
    if (child.from > pos) out.push({ type: "text", text: src.slice(pos, Math.min(child.from, end)) })
    if (child.name === "Document" || child.name === "Paragraph") {
      out.push(...cellChildren(child, src, ctx, stop, Math.max(child.from, start)))
    } else {
      const rendered = cellChild(child, src, ctx)
      if (Array.isArray(rendered)) out.push(...rendered)
      else if (rendered) out.push(rendered as CellNode)
    }
    pos = Math.max(pos, stop)
  }
  if (pos < end) out.push({ type: "text", text: src.slice(pos, end) })
  return out
}

const CELL_CACHE_MAX_ENTRIES = 1024
const CELL_CACHE_MAX_CHARS = 262_144
export const MAX_CACHED_CELL_CHARS = 4_096
const EMPTY_CELL_NODES: readonly CellNode[] = Object.freeze([])

interface CachedCellEntry {
  readonly nodes: readonly CellNode[]
  readonly weight: number
}

type ResolveReference = NonNullable<CellParseOptions["resolveReference"]>
type CellParseCache = BoundedLru<string, CachedCellEntry>

function countCellNodes(nodes: readonly CellNode[]): number {
  let count = 0
  for (const node of nodes) {
    count++
    if ("children" in node) count += countCellNodes(node.children)
  }
  return count
}

function createCellCache(): CellParseCache {
  return new BoundedLru({
    maxEntries: CELL_CACHE_MAX_ENTRIES,
    maxSize: CELL_CACHE_MAX_CHARS,
    sizeOf: entry => entry.weight,
  })
}

const defaultCellCache = createCellCache()
const refCellCaches = new WeakMap<ResolveReference, CellParseCache>()

function cellCacheFor(resolveReference?: ResolveReference): CellParseCache {
  if (!resolveReference) return defaultCellCache
  let cache = refCellCaches.get(resolveReference)
  if (!cache) {
    cache = createCellCache()
    refCellCaches.set(resolveReference, cache)
  }
  return cache
}

export function parseCell(source: string, options?: CellParseOptions): readonly CellNode[] {
  if (!source) return EMPTY_CELL_NODES
  const cacheable = source.length <= MAX_CACHED_CELL_CHARS
  const cache = cacheable ? cellCacheFor(options?.resolveReference) : null
  const key = cacheable ? `${options?.pipeEscapes ?? "markdown"}\0${source}` : ""
  if (cache) {
    const cached = cache.get(key)
    if (cached !== undefined) return cached.nodes
  }
  const nodes = cellChildren(
    cellLanguage().parser.parse(source).topNode,
    source,
    cellContext(source, options),
  )
  if (cache) {
    const weight = Math.max(1, source.length, countCellNodes(nodes))
    cache.set(key, { nodes, weight })
  }
  return nodes
}
