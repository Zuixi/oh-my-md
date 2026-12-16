/**
 * Intrinsic dimension extraction and normalization for Mermaid SVGs.
 *
 * Mermaid 11 emits root `<svg>` tags with `width="100%"` and an inline
 * `style="max-width: ...px;"`. Both the live-preview editor widget (M1) and
 * standalone HTML export (M2) need the SVG to render at its intrinsic `viewBox`
 * size inside an `overflow-x: auto` container so wide diagrams scroll instead
 * of shrinking labels into illegibility.
 */

export interface SvgDimensions {
  readonly width: number
  readonly height: number
}

export interface NormalizedMermaidSvg {
  readonly svg: string
  readonly dimensions: SvgDimensions | null
  readonly rootId: string | null
}

// Quote-aware match so a `>` inside an attribute value (e.g. `aria-label="A -> B"`)
// does not truncate the `<svg>` opening tag.
const SVG_OPEN_TAG_RE = /<svg\b(?:"[^"]*"|'[^']*'|[^>"'])*>/i
const ATTR_RE = /\b([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g
// Accept only unitless numbers or explicit `px` lengths; preserve non-px units (em/pt/cm).
const PX_LENGTH_RE = /^\d+(?:\.\d+)?(?:px)?$/i

function parsePositiveNumber(raw: string | null | undefined): number | null {
  if (!raw) return null
  const trimmed = raw.trim()
  if (!PX_LENGTH_RE.test(trimmed)) return null
  const value = Number.parseFloat(trimmed)
  return Number.isFinite(value) && value > 0 ? value : null
}

export function parseViewBoxSize(raw: string | null | undefined): SvgDimensions | null {
  if (!raw) return null
  const parts = raw.trim().split(/[\s,]+/).map(Number)
  if (parts.length !== 4 || parts.some(v => !Number.isFinite(v))) return null
  const [, , width, height] = parts
  return width > 0 && height > 0 ? { width, height } : null
}

function cleanInlineStyle(rawStyle: string): string {
  return rawStyle
    .split(";")
    .map(part => part.trim())
    .filter(part =>
      part.length > 0
      && !/^max-width\s*:/i.test(part)
      && !/^width\s*:\s*[^;]*%/i.test(part),
    )
    .join("; ")
}

function formatSvgNumber(value: number): string {
  const rounded = Math.round(value * 100) / 100
  return String(rounded)
}

/**
 * Parse and normalize a Mermaid SVG markup string in a single pass over the
 * root `<svg>` tag:
 * - derives explicit numeric `width` and `height` attributes from `viewBox`
 *   (falling back to existing numeric attributes)
 * - strips `width="100%"`, percentage heights, and inline `max-width`
 * - returns the normalized markup alongside intrinsic dimensions and root `id`
 */
export function normalizeMermaidSvg(svg: string): NormalizedMermaidSvg {
  const match = SVG_OPEN_TAG_RE.exec(svg)
  if (!match) return { svg, dimensions: null, rootId: null }

  const openTag = match[0]
  const attrs = new Map<string, { name: string; value: string }>()
  const order: string[] = []
  ATTR_RE.lastIndex = 0
  for (let m = ATTR_RE.exec(openTag); m; m = ATTR_RE.exec(openTag)) {
    const key = m[1].toLowerCase()
    const value = m[2] ?? m[3] ?? ""
    if (!attrs.has(key)) order.push(key)
    attrs.set(key, { name: m[1], value })
  }

  const rootId = attrs.get("id")?.value || null
  const vb = parseViewBoxSize(attrs.get("viewbox")?.value)
  const width = vb?.width ?? parsePositiveNumber(attrs.get("width")?.value)
  const height = vb?.height ?? parsePositiveNumber(attrs.get("height")?.value)
  const dimensions = width !== null && height !== null ? { width, height } : null

  const styleEntry = attrs.get("style")
  const hasPercentWidth = attrs.get("width")?.value.trim().endsWith("%") ?? false
  const hasPercentHeight = attrs.get("height")?.value.trim().endsWith("%") ?? false

  if (width === null && height === null && !styleEntry && !hasPercentWidth && !hasPercentHeight) {
    return { svg, dimensions, rootId }
  }

  if (width !== null) {
    if (!attrs.has("width")) order.push("width")
    attrs.set("width", { name: "width", value: formatSvgNumber(width) })
  } else if (hasPercentWidth) {
    attrs.delete("width")
  }

  if (height !== null) {
    if (!attrs.has("height")) order.push("height")
    attrs.set("height", { name: "height", value: formatSvgNumber(height) })
  } else if (hasPercentHeight) {
    attrs.delete("height")
  }

  if (styleEntry) {
    const cleaned = cleanInlineStyle(styleEntry.value)
    if (cleaned) attrs.set("style", { name: styleEntry.name, value: cleaned })
    else attrs.delete("style")
  }

  const selfClosing = openTag.endsWith("/>")
  const serializedAttrs = order
    .map(key => attrs.get(key))
    .filter((entry): entry is { name: string; value: string } => entry !== undefined)
    .map(entry => `${entry.name}="${entry.value.replace(/"/g, "&quot;")}"`)
    .join(" ")

  const nextTag = serializedAttrs
    ? `<svg ${serializedAttrs}${selfClosing ? " />" : ">"}`
    : `<svg${selfClosing ? " />" : ">"}`

  return {
    svg: svg.slice(0, match.index) + nextTag + svg.slice(match.index + openTag.length),
    dimensions,
    rootId,
  }
}

export function normalizeMermaidSvgMarkup(svg: string): string {
  return normalizeMermaidSvg(svg).svg
}

export function normalizeMermaidSvgElement(svg: Element): SvgDimensions | null {
  const rawStyle = svg.getAttribute("style")
  if (rawStyle) {
    const cleaned = cleanInlineStyle(rawStyle)
    if (cleaned) svg.setAttribute("style", cleaned)
    else svg.removeAttribute("style")
  }
  const vb = parseViewBoxSize(svg.getAttribute("viewBox"))
  const width = vb?.width ?? parsePositiveNumber(svg.getAttribute("width"))
  const height = vb?.height ?? parsePositiveNumber(svg.getAttribute("height"))
  if (width !== null) svg.setAttribute("width", formatSvgNumber(width))
  else if (svg.getAttribute("width")?.trim().endsWith("%")) svg.removeAttribute("width")
  if (height !== null) svg.setAttribute("height", formatSvgNumber(height))
  else if (svg.getAttribute("height")?.trim().endsWith("%")) svg.removeAttribute("height")
  return width !== null && height !== null ? { width, height } : null
}
