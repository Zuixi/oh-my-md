import type { EditorState } from "@codemirror/state"
import type { SyntaxNode } from "@lezer/common"
import { imageAlignDefault } from "../decorations/widgets/image"
import { parseComplexTableBlock } from "../parse/complexTable"
import { resolveEmoji } from "../parse/emoji"
import { decodeHtmlEntity } from "../parse/entities"
import { parseFenceInfo } from "../fenceInfo"
import { linkParts, type LinkParts } from "../semantic/link"
import { headingPlainText, isEffectiveHeading, isEffectiveSetextHeading } from "../semantic/heading"
import { parseSafeHtmlImageBlock, parseSafeHtmlImgTag, type SafeHtmlImgBlock } from "../semantic/htmlImg"
import { imageParagraph, imageParts, type ImageAlign } from "../semantic/image"
import { escapeParts } from "../semantic/breaks"
import {
  footnoteIdFromDef, footnoteIdFromRef, footnoteSlug, joinRendered, mapRendered,
  prepareExportDocument, prepareExportDocumentAsync, taskCheckboxHtml, type ExportContext,
} from "./exportDoc"
import { loadKatexExportCss } from "./katexAssets"
import { EXPORT_BODY_CSS } from "./styles"
import { anchorHtml, escapeHtml, imageHtml, richImageSrc, type RichImageOptions } from "./primitives"
import { mathTexOf } from "../semantic/math"
import { renderCodeHtml, renderMathHtml, renderMermaidHtml, type ExportMermaidLabels } from "./richRenderers"
import { richComplexTableHtml, richTableHtml, syncComplexTableHtml, syncTableHtml } from "./tableHtml"
import { sanitizeRawAnchorTag } from "./sanitize"
import { EXPORT_NATIVE_CSP_META, EXPORT_READY_SCRIPT } from "./readyScript"
import {
  DEFAULT_PRINT_SETUP, isExplicitPageBreakHtml, PAGE_BREAK_HTML, renderPrintCss, type PrintSetup,
} from "./printSetup"

const SKIP = new Set([
  "HeaderMark", "EmphasisMark", "StrikethroughMark", "HighlightMark",
  "UnderlineMark", "KbdMark", "CodeMark", "CodeInfo", "LinkMark", "QuoteMark",
  "ListMark", "TableDelimiter", "RiseMark", "FootnoteMark",
])

function imageAlignClassAttr(align: ImageAlign): string {
  if (align === "center") return ' class="omd-image-line--center"'
  if (align === "right") return ' class="omd-image-line--right"'
  return ""
}

function paragraphOpenTag(node: SyntaxNode, state: EditorState, ctx: ExportContext): string {
  const imgPara = imageParagraph(node, ctx.refs)
  if (!imgPara) return "<p>"
  const effective = imgPara.explicitAlign ?? state.facet(imageAlignDefault)
  return `<p${imageAlignClassAttr(effective)}>`
}

function wrapHtmlImageBlock(
  block: SafeHtmlImgBlock,
  effective: ImageAlign,
  itemsHtml: string,
): string {
  if (block.tag === null && effective === "left") return itemsHtml
  return `<div${imageAlignClassAttr(effective)}>${itemsHtml}</div>`
}

function syncHtmlImageBlock(block: SafeHtmlImgBlock, state: EditorState): string {
  const effective = block.align ?? state.facet(imageAlignDefault)
  const itemsHtml = block.items
    .map(item => `${item.breakBefore ? "<br>" : ""}${imageHtml(item.parts)}`)
    .join("")
  return wrapHtmlImageBlock(block, effective, itemsHtml)
}

function richHtmlImageBlock(
  block: SafeHtmlImgBlock,
  state: EditorState,
  opts: ExportRichHtmlOptions,
  ctx: ExportContext,
): string | Promise<string> {
  const effective = block.align ?? state.facet(imageAlignDefault)
  const renderedItems = block.items.map(item =>
    ctx.schedule(() => richImageSrc(item.parts.src, opts))
      .then(src => `${item.breakBefore ? "<br>" : ""}${imageHtml({ ...item.parts, src })}`),
  )
  return mapRendered(joinRendered(renderedItems), itemsHtml =>
    wrapHtmlImageBlock(block, effective, itemsHtml))
}

function children(
  node: SyntaxNode,
  state: EditorState,
  ctx: ExportContext,
  from = node.from,
  to = node.to,
): string {
  let html = ""
  let pos = from
  for (let child = node.firstChild; child && child.from < to; child = child.nextSibling) {
    if (child.from > pos) html += escapeHtml(state.doc.sliceString(pos, child.from))
    html += render(child, state, ctx)
    pos = Math.min(child.to, to)
  }
  if (pos < to) html += escapeHtml(state.doc.sliceString(pos, to))
  return html
}

function inline(node: SyntaxNode, state: EditorState, ctx: ExportContext): string {
  if (!node.firstChild) return escapeHtml(state.doc.sliceString(node.from, node.to))
  return children(node, state, ctx)
}

function headingTag(level: number, node: SyntaxNode, ctx: ExportContext, inner: string): string {
  const id = ctx.nextHeadingId(headingPlainText(node, ctx.refs))
  const attr = id ? ` id="${escapeHtml(id)}"` : ""
  return `<h${level}${attr}>${inner.trim()}</h${level}>`
}

function codeBlockText(node: SyntaxNode, state: EditorState): string {
  const parts: string[] = []
  for (let child = node.firstChild; child; child = child.nextSibling) {
    if (child.name === "CodeText") parts.push(state.doc.sliceString(child.from, child.to))
  }
  if (node.name === "FencedCode") return parts.join("")
  return parts.length > 0 ? parts.join("") : state.doc.sliceString(node.from, node.to)
}

function orderedListOpen(node: SyntaxNode, state: EditorState): string {
  const mark = node.getChild("ListItem")?.getChild("ListMark")
  const start = mark ? Number.parseInt(state.doc.sliceString(mark.from, mark.to), 10) : 1
  return Number.isFinite(start) && start !== 1 ? `ol start="${start}"` : "ol"
}

function labelHtml(
  node: SyntaxNode,
  state: EditorState,
  ctx: ExportContext,
  parts: LinkParts,
): string {
  if (parts.kind === "autolink") return escapeHtml(parts.text)
  return children(node, state, ctx, parts.labelFrom, parts.labelTo)
}

function skippedMarkHtml(node: SyntaxNode, state: EditorState): string | null {
  if (!SKIP.has(node.name)) return null
  if (node.name === "HeaderMark" && node.parent && !isEffectiveHeading(node.parent)) {
    return escapeHtml(state.doc.sliceString(node.from, node.to))
  }
  return ""
}

function render(node: SyntaxNode, state: EditorState, ctx: ExportContext): string {
  const skipped = skippedMarkHtml(node, state)
  if (skipped !== null) return skipped
  switch (node.name) {
    case "Document": return children(node, state, ctx)
    case "FrontMatter":
    case "LinkReference": return ""
    case "ATXHeading1": return headingTag(1, node, ctx, inline(node, state, ctx))
    case "SetextHeading1":
      return isEffectiveSetextHeading(node)
        ? headingTag(1, node, ctx, inline(node, state, ctx))
        : `<p>${inline(node, state, ctx)}</p>`
    case "ATXHeading2": return headingTag(2, node, ctx, inline(node, state, ctx))
    case "SetextHeading2":
      return isEffectiveSetextHeading(node)
        ? headingTag(2, node, ctx, inline(node, state, ctx))
        : `<p>${inline(node, state, ctx)}</p>`
    case "ATXHeading3": return headingTag(3, node, ctx, inline(node, state, ctx))
    case "ATXHeading4": return headingTag(4, node, ctx, inline(node, state, ctx))
    case "ATXHeading5": return headingTag(5, node, ctx, inline(node, state, ctx))
    case "ATXHeading6": return headingTag(6, node, ctx, inline(node, state, ctx))
    case "Paragraph": return `${paragraphOpenTag(node, state, ctx)}${inline(node, state, ctx)}</p>`
    case "Emphasis": return `<em>${inline(node, state, ctx)}</em>`
    case "StrongEmphasis": return `<strong>${inline(node, state, ctx)}</strong>`
    case "Strikethrough": return `<del>${inline(node, state, ctx)}</del>`
    case "Highlight": return `<mark>${inline(node, state, ctx)}</mark>`
    case "Underline": return `<u>${inline(node, state, ctx)}</u>`
    case "Kbd": return `<kbd>${inline(node, state, ctx)}</kbd>`
    case "Subscript": return `<sub>${inline(node, state, ctx)}</sub>`
    case "Superscript": return `<sup>${inline(node, state, ctx)}</sup>`
    case "TaskMarker": return taskCheckboxHtml(state.doc.sliceString(node.from, node.to))
    case "Emoji": {
      const raw = state.doc.sliceString(node.from, node.to)
      return escapeHtml(resolveEmoji(raw.slice(1, -1)) ?? raw)
    }
    case "FootnoteReference": {
      const id = footnoteIdFromRef(state.doc.sliceString(node.from, node.to))
      if (!id) return escapeHtml(state.doc.sliceString(node.from, node.to))
      const slug = footnoteSlug(id)
      return `<sup class="omd-fn-ref"><a href="#fn-${slug}" id="fnref-${slug}">${escapeHtml(id)}</a></sup>`
    }
    case "FootnoteDefinition": {
      const id = footnoteIdFromDef(node, state)
      if (!id) return escapeHtml(state.doc.sliceString(node.from, node.to))
      const slug = footnoteSlug(id)
      return `<section class="omd-fn-def" id="fn-${slug}"><span class="omd-fn-label">${escapeHtml(id)}.</span> ${children(node, state, ctx).trim()}</section>`
    }
    case "InlineCode": return `<code>${escapeHtml(state.doc.sliceString(node.from, node.to).replace(/^`+|`+$/g, ""))}</code>`
    case "Link":
    case "Autolink": {
      const parts = linkParts(node, ctx.refs)
      if (!parts) return escapeHtml(state.doc.sliceString(node.from, node.to))
      return anchorHtml(parts.href, parts.title, labelHtml(node, state, ctx, parts))
    }
    case "HTMLTag": {
      const raw = state.doc.sliceString(node.from, node.to)
      const anchor = sanitizeRawAnchorTag(raw)
      if (anchor !== null) return anchor
      if (isExplicitPageBreakHtml(raw)) return PAGE_BREAK_HTML
      const img = parseSafeHtmlImgTag(raw)
      if (img) return imageHtml(img)
      return escapeHtml(raw)
    }
    case "Image": {
      const parts = imageParts(node, ctx.refs)
      if (!parts) return escapeHtml(state.doc.sliceString(node.from, node.to))
      return imageHtml(parts)
    }
    case "Entity": {
      const raw = state.doc.sliceString(node.from, node.to)
      return escapeHtml(decodeHtmlEntity(raw) ?? raw)
    }
    case "Escape": {
      const parts = escapeParts(node)
      if (!parts) return escapeHtml(state.doc.sliceString(node.from, node.to))
      return escapeHtml(state.doc.sliceString(parts.valueFrom, parts.valueTo))
    }
    case "HardBreak": return "<br>"
    case "FencedCode":
    case "CodeBlock":
      return `<pre><code>${escapeHtml(codeBlockText(node, state))}</code></pre>`
    case "BulletList":
    case "OrderedList":
      return `<${node.name === "OrderedList" ? orderedListOpen(node, state) : "ul"}>${children(node, state, ctx)}</${node.name === "OrderedList" ? "ol" : "ul"}>`
    case "ListItem": return `<li>${children(node, state, ctx)}</li>`
    case "Blockquote": return `<blockquote>${children(node, state, ctx)}</blockquote>`
    case "HorizontalRule": return "<hr>"
    case "Table":
      return syncTableHtml(node, state, ctx) ?? escapeHtml(state.doc.sliceString(node.from, node.to))
    case "HTMLBlock": {
      const raw = state.doc.sliceString(node.from, node.to)
      if (isExplicitPageBreakHtml(raw)) return PAGE_BREAK_HTML
      const imgBlock = parseSafeHtmlImageBlock(raw)
      if (imgBlock) return syncHtmlImageBlock(imgBlock, state)
      const model = parseComplexTableBlock(raw)
      if (model) return syncComplexTableHtml(model)
      return escapeHtml(raw)
    }
    case "InlineMath":
    case "MathBlock":
      return `<code>${escapeHtml(state.doc.sliceString(node.from, node.to))}</code>`
    default:
      if (node.firstChild) return children(node, state, ctx)
      return escapeHtml(state.doc.sliceString(node.from, node.to))
  }
}

function printStyleTag(setup?: PrintSetup): string {
  return `<style>${renderPrintCss(setup ?? DEFAULT_PRINT_SETUP)}</style>`
}

function exportDocumentBody(body: string): string {
  return body.trimStart()
}

function exportTitleHtml(setup?: PrintSetup): string {
  const title = setup?.headerTitle?.trim()
  return escapeHtml(title || "oh-my-md")
}

const EXPORT_CSP_META = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src 'self' data: https: http:; style-src 'unsafe-inline'; script-src 'none'; font-src data:; base-uri 'none'; form-action 'none'">`
const EXPORT_LANG_RE = /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/

function htmlLangAttr(lang?: string): string {
  return lang && EXPORT_LANG_RE.test(lang) ? ` lang="${lang}"` : ""
}

export interface ExportHtmlOptions {
  readonly lang?: string
}

export function exportHtml(state: EditorState, print?: PrintSetup, options?: ExportHtmlOptions): string {
  const ctx = prepareExportDocument(state)
  const body = exportDocumentBody(render(ctx.topNode, state, ctx))
  return `<!doctype html><html${htmlLangAttr(options?.lang)}><head><meta charset="utf-8">${EXPORT_CSP_META}<title>${exportTitleHtml(print)}</title><style>${EXPORT_BODY_CSS}</style>${printStyleTag(print)}</head><body>${body}</body></html>`
}

export interface ExportRichHtmlOptions extends RichImageOptions {
  lang?: string
  print?: PrintSetup
  theme?: "light" | "dark"
  fullWidth?: boolean
  customCss?: string
  includeReadyScript?: boolean
  mermaidLabels?: ExportMermaidLabels
}

function richChildren(
  node: SyntaxNode,
  state: EditorState,
  opts: ExportRichHtmlOptions,
  ctx: ExportContext,
  from = node.from,
  to = node.to,
): string | Promise<string> {
  const parts: Array<string | Promise<string>> = []
  let pos = from
  for (let child = node.firstChild; child && child.from < to; child = child.nextSibling) {
    if (child.from > pos) parts.push(escapeHtml(state.doc.sliceString(pos, child.from)))
    parts.push(renderRich(child, state, opts, ctx))
    pos = Math.min(child.to, to)
  }
  if (pos < to) parts.push(escapeHtml(state.doc.sliceString(pos, to)))
  return joinRendered(parts)
}

function richLabelHtml(
  node: SyntaxNode,
  state: EditorState,
  opts: ExportRichHtmlOptions,
  ctx: ExportContext,
  parts: LinkParts,
): string | Promise<string> {
  if (parts.kind === "autolink") return escapeHtml(parts.text)
  return richChildren(node, state, opts, ctx, parts.labelFrom, parts.labelTo)
}

function richHeading(
  level: number,
  node: SyntaxNode,
  state: EditorState,
  opts: ExportRichHtmlOptions,
  ctx: ExportContext,
): string | Promise<string> {
  const id = ctx.nextHeadingId(headingPlainText(node, ctx.refs))
  const attr = id ? ` id="${escapeHtml(id)}"` : ""
  return mapRendered(richChildren(node, state, opts, ctx), inner =>
    `<h${level}${attr}>${inner.trim()}</h${level}>`)
}

function renderRich(
  node: SyntaxNode,
  state: EditorState,
  opts: ExportRichHtmlOptions,
  ctx: ExportContext,
): string | Promise<string> {
  const skipped = skippedMarkHtml(node, state)
  if (skipped !== null) return skipped
  switch (node.name) {
    case "FrontMatter":
    case "LinkReference": return ""
    case "InlineCode": return render(node, state, ctx)
    case "InlineMath": {
      const tex = state.doc.sliceString(node.from, node.to).replace(/^\$|\$$/g, "")
      return ctx.schedule(() => renderMathHtml(tex.trim(), false)).then(ctx.markMathFromHtml)
    }
    case "MathBlock": {
      const tex = mathTexOf(state.doc.sliceString(node.from, node.to))
      return ctx.schedule(() => renderMathHtml(tex, true)).then(ctx.markMathFromHtml)
    }
    case "FencedCode":
    case "CodeBlock": {
      const codeText = codeBlockText(node, state)
      const infoNode = node.getChild("CodeInfo")
      const { lang, title } = parseFenceInfo(infoNode ? state.doc.sliceString(infoNode.from, infoNode.to) : "")
      if (lang.toLowerCase() === "mermaid") {
        return ctx.schedule(() => renderMermaidHtml(codeText, opts.theme ?? "light", opts.mermaidLabels))
      }
      return ctx.schedule(() => renderCodeHtml(codeText, lang, title))
    }
    case "Image": {
      const parts = imageParts(node, ctx.refs)
      if (!parts) return escapeHtml(state.doc.sliceString(node.from, node.to))
      return ctx.schedule(() => richImageSrc(parts.src, opts)).then(src => imageHtml({ ...parts, src }))
    }
    case "Link":
    case "Autolink": {
      const parts = linkParts(node, ctx.refs)
      if (!parts) return escapeHtml(state.doc.sliceString(node.from, node.to))
      return mapRendered(richLabelHtml(node, state, opts, ctx, parts), label =>
        anchorHtml(parts.href, parts.title, label))
    }
    case "Table":
      return richTableHtml(node, state, ctx, opts) ?? escapeHtml(state.doc.sliceString(node.from, node.to))
    case "HTMLTag": {
      const raw = state.doc.sliceString(node.from, node.to)
      const anchor = sanitizeRawAnchorTag(raw)
      if (anchor !== null) return anchor
      if (isExplicitPageBreakHtml(raw)) return PAGE_BREAK_HTML
      const img = parseSafeHtmlImgTag(raw)
      if (img) {
        return ctx.schedule(() => richImageSrc(img.src, opts))
          .then(src => imageHtml({ ...img, src }))
      }
      return escapeHtml(raw)
    }
    case "HTMLBlock": {
      const raw = state.doc.sliceString(node.from, node.to)
      if (isExplicitPageBreakHtml(raw)) return PAGE_BREAK_HTML
      const imgBlock = parseSafeHtmlImageBlock(raw)
      if (imgBlock) return richHtmlImageBlock(imgBlock, state, opts, ctx)
      const model = parseComplexTableBlock(raw)
      if (model) return richComplexTableHtml(model, opts, ctx)
      return escapeHtml(raw)
    }
    case "FootnoteDefinition": {
      const id = footnoteIdFromDef(node, state)
      if (!id) return escapeHtml(state.doc.sliceString(node.from, node.to))
      const slug = footnoteSlug(id)
      return mapRendered(
        richChildren(node, state, opts, ctx),
        s => `<section class="omd-fn-def" id="fn-${slug}"><span class="omd-fn-label">${escapeHtml(id)}.</span> ${s.trim()}</section>`,
      )
    }
    case "ATXHeading1": return richHeading(1, node, state, opts, ctx)
    case "SetextHeading1":
      return isEffectiveSetextHeading(node)
        ? richHeading(1, node, state, opts, ctx)
        : mapRendered(richChildren(node, state, opts, ctx), s => `<p>${s}</p>`)
    case "ATXHeading2": return richHeading(2, node, state, opts, ctx)
    case "SetextHeading2":
      return isEffectiveSetextHeading(node)
        ? richHeading(2, node, state, opts, ctx)
        : mapRendered(richChildren(node, state, opts, ctx), s => `<p>${s}</p>`)
    case "ATXHeading3": return richHeading(3, node, state, opts, ctx)
    case "ATXHeading4": return richHeading(4, node, state, opts, ctx)
    case "ATXHeading5": return richHeading(5, node, state, opts, ctx)
    case "ATXHeading6": return richHeading(6, node, state, opts, ctx)
    case "Paragraph": {
      const open = paragraphOpenTag(node, state, ctx)
      return mapRendered(richChildren(node, state, opts, ctx), s => `${open}${s}</p>`)
    }
    case "Emphasis": return mapRendered(richChildren(node, state, opts, ctx), s => `<em>${s}</em>`)
    case "StrongEmphasis": return mapRendered(richChildren(node, state, opts, ctx), s => `<strong>${s}</strong>`)
    case "Strikethrough": return mapRendered(richChildren(node, state, opts, ctx), s => `<del>${s}</del>`)
    case "Highlight": return mapRendered(richChildren(node, state, opts, ctx), s => `<mark>${s}</mark>`)
    case "Underline": return mapRendered(richChildren(node, state, opts, ctx), s => `<u>${s}</u>`)
    case "Kbd": return mapRendered(richChildren(node, state, opts, ctx), s => `<kbd>${s}</kbd>`)
    case "Subscript": return mapRendered(richChildren(node, state, opts, ctx), s => `<sub>${s}</sub>`)
    case "Superscript": return mapRendered(richChildren(node, state, opts, ctx), s => `<sup>${s}</sup>`)
    case "BulletList": return mapRendered(richChildren(node, state, opts, ctx), s => `<ul>${s}</ul>`)
    case "OrderedList": return mapRendered(richChildren(node, state, opts, ctx), s => `<${orderedListOpen(node, state)}>${s}</ol>`)
    case "ListItem": return mapRendered(richChildren(node, state, opts, ctx), s => `<li>${s}</li>`)
    case "Blockquote": return mapRendered(richChildren(node, state, opts, ctx), s => `<blockquote>${s}</blockquote>`)
    default:
      if (node.firstChild) return richChildren(node, state, opts, ctx)
      return render(node, state, ctx)
  }
}

const SHIKI_DARK_CSS = `<style>
html[data-omd-theme="dark"] .shiki,
html[data-omd-theme="dark"] .shiki span {
  color: var(--shiki-dark) !important;
  background-color: var(--shiki-dark-bg) !important;
  font-style: var(--shiki-dark-font-style) !important;
  font-weight: var(--shiki-dark-font-weight) !important;
  text-decoration: var(--shiki-dark-text-decoration) !important;
}
</style>`

function escapeStyleText(css: string): string {
  return css.replace(/<\/style/gi, "<\\/style")
}

export async function exportRichHtml(
  state: EditorState,
  options: ExportRichHtmlOptions = {},
): Promise<string> {
  const theme = options.theme ?? "light"
  const includeReadyScript = options.includeReadyScript ?? true
  const csp = includeReadyScript ? EXPORT_NATIVE_CSP_META : EXPORT_CSP_META
  const readyScript = includeReadyScript ? EXPORT_READY_SCRIPT : ""
  const ctx = await prepareExportDocumentAsync(state)
  let rendered: string | Promise<string>
  try {
    rendered = renderRich(ctx.topNode, state, options, ctx)
  } catch (error) {
    ctx.cancel(error, { rejectPending: false })
    throw error
  }
  let renderedBody: string
  try {
    renderedBody = await rendered
  } catch (error) {
    ctx.cancel(error)
    throw error
  }
  const body = exportDocumentBody(renderedBody)
  const katexCss = ctx.hasMath() ? await loadKatexExportCss() : ""
  const katexStyle = katexCss ? `<style>${katexCss}</style>` : ""
  const baseStyle = `<style>${EXPORT_BODY_CSS}</style>`
  const widthStyle = options.fullWidth
    ? "<style>html,body{max-width:none;overflow-x:hidden}</style><style>body>.omd-mermaid{width:auto;max-width:100%;left:auto;transform:none;overflow-x:visible}.omd-mermaid svg{max-width:100%;height:auto}</style>"
    : ""
  const printStyle = printStyleTag(options.print)
  const customStyle = options.customCss
    ? `<style>${escapeStyleText(options.customCss)}</style>`
    : ""
  return `<!doctype html><html${htmlLangAttr(options.lang)} data-omd-theme="${theme}" data-theme="${theme}"><head><meta charset="utf-8">${csp}<title>${exportTitleHtml(options.print)}</title>${katexStyle}${baseStyle}${widthStyle}${printStyle}${customStyle}${SHIKI_DARK_CSS}</head><body>${body}${readyScript}</body></html>`
}
