/**
 * Table HTML projection shared by the sync and rich exporters: GFM cells
 * (parsed once by `parseCell`, the widget's own AST) and closed Complex Table
 * HTMLBlocks. Both walkers emit links/images through `primitives.ts`, so a
 * `javascript:` destination cannot slip past the top-level URL gate.
 */

import type { EditorState } from "@codemirror/state"
import type { SyntaxNode } from "@lezer/common"
import { parseCell, type CellNode } from "../parse/cell"
import {
  type ComplexTableCell,
  type ComplexTableInline,
  type ComplexTableModel,
} from "../parse/complexTable"
import { tableDataFromNode, type TableAlignment, type TableRowData } from "../tables/model"
import { joinRendered, mapRendered, type ExportContext } from "./exportDoc"
import { anchorHtml, escapeHtml, imageHtml, richImageSrc, type RichImageOptions } from "./primitives"
import { renderMathHtml } from "./richRenderers"


function cellChildrenHtml(children: readonly CellNode[]): string {
  return children.map(cellNodeHtml).join("")
}

// Same parseCell AST the preview's renderTableCellContent consumes, so the export
// projection cannot drift from what the editor shows.
function cellNodeHtml(node: CellNode): string {
  switch (node.type) {
    case "text": return escapeHtml(node.text)
    case "code": return `<code>${escapeHtml(node.text)}</code>`
    // Known sync-export limitation: no KaTeX here, so cell math degrades to
    // <code>tex</code> without the `$` markers; the rich path renders KaTeX.
    case "math": return `<code>${escapeHtml(node.text)}</code>`
    case "em": return `<em>${cellChildrenHtml(node.children)}</em>`
    case "strong": return `<strong>${cellChildrenHtml(node.children)}</strong>`
    case "del": return `<del>${cellChildrenHtml(node.children)}</del>`
    case "mark": return `<mark>${cellChildrenHtml(node.children)}</mark>`
    case "underline": return `<u>${cellChildrenHtml(node.children)}</u>`
    case "kbd": return `<kbd>${cellChildrenHtml(node.children)}</kbd>`
    case "sub": return `<sub>${cellChildrenHtml(node.children)}</sub>`
    case "sup": return `<sup>${cellChildrenHtml(node.children)}</sup>`
    case "link": return anchorHtml(node.href, node.title, cellChildrenHtml(node.children))
    case "image": return imageHtml(node.src, node.alt, node.title, node.size)
    case "br": return "<br>"
    case "hr": return "<hr>"
    case "ul": return `<ul>${cellChildrenHtml(node.children)}</ul>`
    case "ol": return `<ol>${cellChildrenHtml(node.children)}</ol>`
    case "li": return `<li>${cellChildrenHtml(node.children)}</li>`
    case "blockquote": return `<blockquote>${cellChildrenHtml(node.children)}</blockquote>`
    case "pre": return `<pre><code>${escapeHtml(node.text)}</code></pre>`
  }
}

// The rich projection of the same CellNode tree: identical semantics, with two
// differences — cell math goes through the KaTeX renderer, and local images go
// through the rich resolveImageSrc policy.
function richCellNodeHtml(
  node: CellNode,
  ctx: ExportContext,
  opts: RichImageOptions,
): string | Promise<string> {
  switch (node.type) {
    case "text": return escapeHtml(node.text)
    case "code": return `<code>${escapeHtml(node.text)}</code>`
    case "math":
      return ctx.schedule(() => renderMathHtml(node.text.trim(), false)).then(ctx.markMathFromHtml)
    case "em": return mapRendered(richCellNodesHtml(node.children, ctx, opts), s => `<em>${s}</em>`)
    case "strong": return mapRendered(richCellNodesHtml(node.children, ctx, opts), s => `<strong>${s}</strong>`)
    case "del": return mapRendered(richCellNodesHtml(node.children, ctx, opts), s => `<del>${s}</del>`)
    case "mark": return mapRendered(richCellNodesHtml(node.children, ctx, opts), s => `<mark>${s}</mark>`)
    case "underline": return mapRendered(richCellNodesHtml(node.children, ctx, opts), s => `<u>${s}</u>`)
    case "kbd": return mapRendered(richCellNodesHtml(node.children, ctx, opts), s => `<kbd>${s}</kbd>`)
    case "sub": return mapRendered(richCellNodesHtml(node.children, ctx, opts), s => `<sub>${s}</sub>`)
    case "sup": return mapRendered(richCellNodesHtml(node.children, ctx, opts), s => `<sup>${s}</sup>`)
    case "link":
      return mapRendered(richCellNodesHtml(node.children, ctx, opts), s => anchorHtml(node.href, node.title, s))
    case "image":
      return ctx.schedule(() => richImageSrc(node.src, opts)).then(src => imageHtml(src, node.alt, node.title, node.size))
    case "br": return "<br>"
    case "hr": return "<hr>"
    case "ul": return mapRendered(richCellNodesHtml(node.children, ctx, opts), s => `<ul>${s}</ul>`)
    case "ol": return mapRendered(richCellNodesHtml(node.children, ctx, opts), s => `<ol>${s}</ol>`)
    case "li": return mapRendered(richCellNodesHtml(node.children, ctx, opts), s => `<li>${s}</li>`)
    case "blockquote":
      return mapRendered(richCellNodesHtml(node.children, ctx, opts), s => `<blockquote>${s}</blockquote>`)
    case "pre": return `<pre><code>${escapeHtml(node.text)}</code></pre>`
  }
}

function richCellNodesHtml(
  nodes: readonly CellNode[],
  ctx: ExportContext,
  opts: RichImageOptions,
): string | Promise<string> {
  return joinRendered(nodes.map(node => richCellNodeHtml(node, ctx, opts)))
}

interface ExportTableGrid {
  readonly header: string[]
  readonly rows: string[][]
  readonly aligns: readonly TableAlignment[]
}

/**
 * Cell sources per row from the shared table model (`tables/model.ts`, the
 * one the table widget uses). Lezer emits no TableCell node for an empty slot
 * (`| 1 |  | 3 |`), so walking TableCell children dropped empty cells and
 * shifted the rest left. Rows are normalized to the delimiter-row column count
 * (GFM: short rows are padded, extra cells ignored).
 */
function tableGrid(node: SyntaxNode, state: EditorState): ExportTableGrid | null {
  const data = tableDataFromNode(node, state)
  if (!data) return null
  const width = data.delimiter.cells.length
  const sources = (row: TableRowData) => Array.from({ length: width }, (_, i) => row.cells[i]?.source.trim() ?? "")
  return { header: sources(data.header), rows: data.rows.map(sources), aligns: data.aligns }
}

function alignAttr(align: TableAlignment | undefined): string {
  return align ? ` align="${align}"` : ""
}

function cellNodes(source: string, ctx: ExportContext): readonly CellNode[] {
  return parseCell(source, { pipeEscapes: "gfm-table", resolveReference: ctx.refs.resolveReference })
}

function cellSourceHtml(source: string, ctx: ExportContext): string {
  return cellChildrenHtml(cellNodes(source, ctx))
}

/** The GFM table, or null when the shared table model rejects the node. */
export function syncTableHtml(node: SyntaxNode, state: EditorState, ctx: ExportContext): string | null {
  const grid = tableGrid(node, state)
  if (!grid) return null
  const row = (cells: string[], tag: "th" | "td") =>
    `<tr>${cells.map((source, i) => `<${tag}${alignAttr(grid.aligns[i])}>${cellSourceHtml(source, ctx)}</${tag}>`).join("")}</tr>`
  return `<table><thead>${row(grid.header, "th")}</thead>${grid.rows.map(cells => row(cells, "td")).join("")}</table>`
}

/** The rich GFM table, or null when the shared table model rejects the node. */
export function richTableHtml(
  node: SyntaxNode,
  state: EditorState,
  ctx: ExportContext,
  opts: RichImageOptions,
): string | Promise<string> | null {
  const grid = tableGrid(node, state)
  if (!grid) return null
  const renderRow = (cells: readonly string[], tag: "th" | "td"): string | Promise<string> => {
    const renderedCells = cells.map((source, i) =>
      mapRendered(
        richCellNodesHtml(cellNodes(source, ctx), ctx, opts),
        inner => `<${tag}${alignAttr(grid.aligns[i])}>${inner}</${tag}>`,
      ))
    return mapRendered(joinRendered(renderedCells), inner => `<tr>${inner}</tr>`)
  }
  const head = renderRow(grid.header, "th")
  const body = joinRendered(grid.rows.map(cells => renderRow(cells, "td")))
  return joinRendered(["<table><thead>", head, "</thead>", body, "</table>"])
}

function complexInlineHtml(
  node: ComplexTableInline,
  resolveSrc?: (src: string) => string,
): string {
  switch (node.type) {
    case "text": return escapeHtml(node.value)
    case "code": return `<code>${escapeHtml(node.value)}</code>`
    case "strong": return `<strong>${complexInlinesHtml(node.children, resolveSrc)}</strong>`
    case "emphasis": return `<em>${complexInlinesHtml(node.children, resolveSrc)}</em>`
    case "strike": return `<del>${complexInlinesHtml(node.children, resolveSrc)}</del>`
    case "highlight": return `<mark>${complexInlinesHtml(node.children, resolveSrc)}</mark>`
    case "underline": return `<u>${complexInlinesHtml(node.children, resolveSrc)}</u>`
    case "kbd": return `<kbd>${complexInlinesHtml(node.children, resolveSrc)}</kbd>`
    case "subscript": return `<sub>${complexInlinesHtml(node.children, resolveSrc)}</sub>`
    case "superscript": return `<sup>${complexInlinesHtml(node.children, resolveSrc)}</sup>`
    case "link":
      return anchorHtml(node.href, node.title, complexInlinesHtml(node.children, resolveSrc))
    case "image":
      return imageHtml(resolveSrc ? resolveSrc(node.src) : node.src, node.alt, node.title, node.size)
    case "break": return "<br>"
  }
}

function complexInlinesHtml(
  nodes: readonly ComplexTableInline[],
  resolveSrc?: (src: string) => string,
): string {
  return nodes.map(n => complexInlineHtml(n, resolveSrc)).join("")
}

function complexCellHtml(
  cell: ComplexTableCell,
  resolveSrc?: (src: string) => string,
): string {
  const tag = cell.header ? "th" : "td"
  let attrs = ""
  if (cell.rowSpan > 1) attrs += ` rowspan="${cell.rowSpan}"`
  if (cell.colSpan > 1) attrs += ` colspan="${cell.colSpan}"`
  if (cell.header && cell.scope) attrs += ` scope="${cell.scope}"`
  if (cell.align) attrs += ` align="${cell.align}"`
  return `<${tag}${attrs}>${complexInlinesHtml(cell.children, resolveSrc)}</${tag}>`
}

function renderComplexTableHtml(
  model: ComplexTableModel,
  resolveSrc?: (src: string) => string,
): string {
  const headRows: string[] = []
  const bodyRows: string[] = []
  let inHead = true
  for (const row of model.rows) {
    if (inHead && row.length > 0 && row.every(c => c.header)) {
      headRows.push(`<tr>${row.map(c => complexCellHtml(c, resolveSrc)).join("")}</tr>`)
    } else {
      inHead = false
      bodyRows.push(`<tr>${row.map(c => complexCellHtml(c, resolveSrc)).join("")}</tr>`)
    }
  }
  const thead = headRows.length > 0 ? `<thead>${headRows.join("")}</thead>` : ""
  const tbody = bodyRows.length > 0 ? `<tbody>${bodyRows.join("")}</tbody>` : ""
  return `<table>${thead}${tbody}</table>`
}

export function syncComplexTableHtml(model: ComplexTableModel): string {
  return renderComplexTableHtml(model)
}

// renderComplexTableHtml stays sync by design: collect every image src from the
// parsed model, await the (possibly async) host resolver, then hand the renderer
// a pure Map-backed lookup so it keeps its synchronous shape.
export function richComplexTableHtml(
  model: ComplexTableModel,
  opts: RichImageOptions,
  ctx: ExportContext,
): string | Promise<string> {
  const srcs = collectComplexImageSrcs(model)
  if (srcs.length === 0) return renderComplexTableHtml(model)
  const resolved = new Map<string, string>()
  return Promise.all(
    srcs.map(src =>
      ctx.schedule(() => richImageSrc(src, opts)).then(url => {
        resolved.set(src, url)
      })),
  ).then(() => renderComplexTableHtml(model, src => resolved.get(src) ?? src))
}

function collectComplexImageSrcs(model: ComplexTableModel): string[] {
  const seen = new Set<string>()
  for (const row of model.rows) for (const cell of row) collectInlineImageSrcs(cell.children, seen)
  return Array.from(seen)
}

function collectInlineImageSrcs(nodes: readonly ComplexTableInline[], out: Set<string>): void {
  for (const node of nodes) {
    if (node.type === "image") out.add(node.src)
    if ("children" in node) collectInlineImageSrcs(node.children, out)
  }
}
