/**
 * Async rich-export renderers for math, code, and Mermaid. The rich document
 * walker and the rich table-cell projection share them so a GFM cell and a
 * top-level block render the same way. Every renderer degrades to escaped
 * source text; none may throw into the export pipeline.
 */

import { nextMermaidId, renderMermaidSvg } from "../mermaid/renderer"
import { normalizeMermaidSvgMarkup } from "../mermaid/svgSize"
import { createMathHtmlCache } from "./mathHtmlCache"
import { escapeHtml } from "./primitives"

const DEFAULT_MERMAID_EMPTY_LABEL = "Empty Mermaid diagram"
const DEFAULT_MERMAID_ERROR_LABEL = "Mermaid diagram could not be rendered"

export interface ExportMermaidLabels {
  readonly empty?: string
  readonly error?: string
}

const mathHtmlCache = createMathHtmlCache()

export async function renderMathHtml(tex: string, displayMode: boolean): Promise<string> {
  const cacheKey = `${displayMode ? "d" : "i"}:${tex}`
  const cached = mathHtmlCache.get(cacheKey)
  if (cached !== undefined) return cached
  try {
    const katex = (await import("katex")).default
    const html = katex.renderToString(tex, { displayMode, throwOnError: true })
    mathHtmlCache.set(cacheKey, html)
    return html
  } catch {
    return `<code>${escapeHtml(displayMode ? `$$${tex}$$` : `$${tex}$`)}</code>`
  }
}

export async function renderMermaidHtml(
  src: string,
  theme: "light" | "dark",
  labels?: ExportMermaidLabels,
): Promise<string> {
  if (!src.trim()) {
    const label = escapeHtml(labels?.empty ?? DEFAULT_MERMAID_EMPTY_LABEL)
    return `<div class="omd-mermaid-fallback omd-mermaid-empty" data-omd-mermaid-state="empty">${label}</div>`
  }
  try {
    const id = nextMermaidId("omd-export-mmd")
    const { svg } = await renderMermaidSvg(src, { id, theme, useCache: false })
    return `<div class="omd-mermaid">${normalizeMermaidSvgMarkup(svg)}</div>`
  } catch {
    const label = escapeHtml(labels?.error ?? DEFAULT_MERMAID_ERROR_LABEL)
    return `<details class="omd-mermaid-fallback omd-mermaid-error" data-omd-mermaid-state="error" open><summary>${label}</summary><pre><code>${escapeHtml(src)}</code></pre></details>`
  }
}

export async function renderCodeHtml(src: string, lang: string, title = ""): Promise<string> {
  const { resolveCodeLanguage, getHighlighterForExport } = await import("./shikiExport")
  const canonical = resolveCodeLanguage(lang)
  let pre = `<pre><code>${escapeHtml(src)}</code></pre>`
  if (canonical) {
    try {
      const hl = await getHighlighterForExport(canonical)
      pre = hl.codeToHtml(src, {
        lang: canonical,
        themes: { light: "github-light", dark: "github-dark" },
        defaultColor: "light",
      })
    } catch {
      pre = `<pre><code>${escapeHtml(src)}</code></pre>`
    }
  }
  if (!title) return pre
  return `<div class="omd-code-block"><div class="omd-code-title">${escapeHtml(title)}</div>${pre}</div>`
}
