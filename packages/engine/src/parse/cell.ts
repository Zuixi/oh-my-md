import type { Parser, SyntaxNode } from "@lezer/common"
import { parser as baseMarkdownParser } from "@lezer/markdown"
import { BoundedLru } from "../cache/boundedLru"
import { escapeParts } from "../semantic/breaks"
import { parseSafeHtmlImgTag, type SafeHtmlImgSize } from "../semantic/htmlImg"
import { imageParts } from "../semantic/image"
import { labelRange } from "../semantic/inlineText"
import { linkParts } from "../semantic/link"
import { stringReferenceContext, type MarkdownReferenceContext } from "../semantic/references"
import { resolveEmoji } from "./emoji"
import { decodeHtmlEntity } from "./entities"
import { markdownSyntaxExtensions } from "./markdownStructure"
import { markdownSyntaxKey, type MarkdownSyntaxOptions } from "./syntaxOptions"

export interface CellParseOptions {
  resolveReference?: MarkdownReferenceContext["resolveReference"]
  pipeEscapes?: "markdown" | "gfm-table"
  markdownSyntax?: MarkdownSyntaxOptions
}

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

const CELL_REMOVED_BLOCKS = [
  "IndentedCode",
  "FencedCode",
  "Blockquote",
  "HorizontalRule",
  "BulletList",
  "OrderedList",
  "ATXHeading",
  "HTMLBlock",
  "SetextHeading",
  "Table",
  "FrontMatter",
  "EmptyBulletItem",
  "FootnoteDefinition",
] as const

export interface CellLanguage {
  readonly parser: Parser
}

const cachedCellLanguages: Array<CellLanguage | undefined> = []

export function cellLanguage(options?: Partial<MarkdownSyntaxOptions>): CellLanguage {
  const key = markdownSyntaxKey(options)
  const existing = cachedCellLanguages[key]
  if (existing) return existing
  const parser = baseMarkdownParser
    .configure([...markdownSyntaxExtensions(options)])
    .configure({ remove: CELL_REMOVED_BLOCKS })
  const created: CellLanguage = { parser }
  cachedCellLanguages[key] = created
  return created
}

interface CellContext extends MarkdownReferenceContext {
  readonly gfmPipes: boolean
}

function cellContext(source: string, options?: CellParseOptions): CellContext {
  const gfmPipes = options?.pipeEscapes === "gfm-table"
  const resolve = options?.resolveReference
  if (!resolve) return { ...stringReferenceContext(source), gfmPipes }
  return { sliceString: (from, to) => source.slice(from, to), resolveReference: resolve, gfmPipes }
}

export function decodeShieldedPipes(text: string): string {
  return text.replace(/(\\+)\|/g, (match, run: string) =>
    run.length % 2 === 1 ? `${run.slice(1)}|` : match)
}

export const CELL_HIDDEN_NODES: ReadonlySet<string> = new Set([
  "EmphasisMark",
  "StrikethroughMark",
  "HighlightMark",
  "UnderlineMark",
  "KbdMark",
  "LinkMark",
  "CodeMark",
  "MathMark",
  "RiseMark",
])

const HTML_BR_TAG_RE = /^<br\s*\/?>$/i
const HTML_HR_TAG_RE = /^<hr\s*\/?>$/i

export function cellHtmlBreakTag(raw: string): "br" | "hr" | null {
  if (HTML_BR_TAG_RE.test(raw)) return "br"
  if (HTML_HR_TAG_RE.test(raw)) return "hr"
  return null
}

function betweenMarks(node: SyntaxNode, src: string, markName: string): string {
  const marks: { from: number; to: number }[] = []
  for (let child = node.firstChild; child; child = child.nextSibling)
    if (child.name === markName) marks.push({ from: child.from, to: child.to })
  if (marks.length >= 2) return src.slice(marks[0].to, marks[marks.length - 1].from)
  return src.slice(node.from, node.to).replace(/^`+|`+$/g, "")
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
    case "HTMLTag": {
      const raw = src.slice(node.from, node.to)
      const breakTag = cellHtmlBreakTag(raw.trim())
      if (breakTag) return { type: breakTag }
      const img = parseSafeHtmlImgTag(raw)
      if (img) {
        return img.size
          ? { type: "image", src: img.src, alt: img.alt, title: img.title, size: img.size }
          : { type: "image", src: img.src, alt: img.alt, title: img.title }
      }
      return { type: "text", text: raw }
    }
  }
  if (CELL_HIDDEN_NODES.has(node.name)) return null
  return { type: "text", text: src.slice(node.from, node.to) }
}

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
  const syntaxKey = markdownSyntaxKey(options?.markdownSyntax)
  const key = cacheable ? `${syntaxKey}\0${options?.pipeEscapes ?? "markdown"}\0${source}` : ""
  if (cache) {
    const cached = cache.get(key)
    if (cached !== undefined) return cached.nodes
  }
  const nodes = cellChildren(
    cellLanguage(options?.markdownSyntax).parser.parse(source).topNode,
    source,
    cellContext(source, options),
  )
  if (cache) {
    const weight = Math.max(1, source.length, countCellNodes(nodes))
    cache.set(key, { nodes, weight })
  }
  return nodes
}
