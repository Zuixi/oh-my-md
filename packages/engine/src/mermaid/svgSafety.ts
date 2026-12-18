/**
 * Structural trust validator for persisted Mermaid SVG payloads.
 *
 * Mirrors `apps/desktop/src-tauri/src/mermaid_svg_safety.rs`:
 * - Pre-DOM checks reject malformed/abrupt HTML5 comments (`<!-->`, `<!--->`,
 *   `--!>`), unclosed comments, `<!DOCTYPE`/`<!ENTITY`/`<?`, nested tags or
 *   malformed closing tags inside `<style>`, and unsafe CSS (working identically
 *   across Chromium, WebKit, WebKitGTK, and happy-dom).
 * - Full inert `<template>` DOM tree walk rejects forbidden tags, `srcdoc`,
 *   `srcset`, `imagesrcset`, `xml:base`, all `on*` attributes regardless of
 *   delimiter, non-`#fragment` URL attributes, and unsafe CSS in `<style>` or
 *   CSS/paint attributes (`style`, `cursor`, `color-profile`, `fill`, `stroke`,
 *   `filter`, `clip-path`, `mask`, `marker-*`).
 * - Fails closed when `document` is unavailable (non-DOM environments).
 */

export const MERMAID_MAX_CACHED_SVG_BYTES = 1024 * 1024
export const MERMAID_MAX_ID_BYTES = 128

const encoder = new TextEncoder()

const SVG_OPEN_PREFIX_RE = /^<svg(?:[\s/>]|$)/i
const SVG_CLOSE_SUFFIX_RE = /<\/svg>\s*$/i
const FORBIDDEN_PI_OR_DOCTYPE_RE = /<!(?:doctype|entity)\b|<\?/i

const FORBIDDEN_TAGS = new Set([
  "script",
  "iframe",
  "frame",
  "frameset",
  "object",
  "embed",
  "applet",
  "base",
  "meta",
  "link",
  "form",
  "input",
  "button",
  "textarea",
  "select",
  "option",
  "audio",
  "video",
  "source",
  "track",
  "animate",
  "animatetransform",
  "animatemotion",
  "animatecolor",
  "set",
  "handler",
  "listener",
  "portal",
  "noscript",
])

const FORBIDDEN_ATTRS = new Set([
  "srcdoc",
  "srcset",
  "imagesrcset",
  "xml:base",
])

const ALLOWED_COLON_ATTRS = new Set([
  "xmlns:xlink",
  "xlink:href",
  "xml:space",
  "xml:lang",
  "xml:id",
])

const FRAGMENT_ONLY_URL_ATTRS = new Set([
  "href",
  "xlink:href",
  "src",
  "action",
  "formaction",
  "poster",
  "data",
  "background",
  "ping",
  "dynsrc",
  "lowsrc",
])

const CSS_URL_ATTRS = new Set([
  "style",
  "cursor",
  "color-profile",
  "fill",
  "stroke",
  "filter",
  "clip-path",
  "mask",
  "marker-start",
  "marker-mid",
  "marker-end",
])

const CSS_COMMENT_RE = /\/\*[\s\S]*?\*\//g
const CSS_ESCAPE_RE = /\\([0-9a-f]{1,6})\s?|\\(.)/gi
const CSS_DANGEROUS_RE = /@import\b|expression\s*\(|image-set\s*\(|-moz-binding\b|behavior\s*:/i
const CSS_URL_OPEN_RE = /(?:^|[^a-z0-9_-])url\s*\(/gi
const STYLE_OPEN_RE = /<style\b[^>]*>/gi
const STYLE_CLOSE_EXACT_RE = /^<\/style\s*>/i
const HTML_ENTITY_RE = /&#x([0-9a-f]+);?|&#([0-9]+);?|&([a-z]{2,12});/gi
const UNRESOLVED_ENTITY_RE = /&[a-z0-9#]+;/i
const TRIM_ASCII_WS_AND_CTRL_RE = /^[\u0000-\u0020\u007f]+|[\u0000-\u0020\u007f]+$/g

const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  bsol: "\\",
  colon: ":",
  semi: ";",
  lpar: "(",
  rpar: ")",
  num: "#",
  tab: "\t",
  newline: "\n",
}

function decodeHtmlEntities(raw: string): string {
  if (!raw.includes("&")) return raw
  return raw.replace(HTML_ENTITY_RE, (full, hex?: string, dec?: string, name?: string) => {
    if (hex) {
      const stripped = hex.replace(/^0+/, "")
      if (!stripped || stripped.length > 7) return "\uFFFD"
      const cp = Number.parseInt(stripped, 16)
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : "\uFFFD"
    }
    if (dec) {
      const stripped = dec.replace(/^0+/, "")
      if (!stripped || stripped.length > 7) return "\uFFFD"
      const cp = Number.parseInt(stripped, 10)
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : "\uFFFD"
    }
    if (name) {
      return NAMED_ENTITIES[name.toLowerCase()] ?? full
    }
    return full
  })
}

function hasSafeComments(src: string): boolean {
  let idx = src.indexOf("<!--")
  while (idx !== -1) {
    const bodyStart = idx + 4
    if (src.startsWith(">", bodyStart) || src.startsWith("->", bodyStart)) {
      return false
    }
    const endIdx = src.indexOf("-->", bodyStart)
    if (endIdx === -1) return false
    if (src.slice(bodyStart, endIdx).includes("--!>")) return false
    idx = src.indexOf("<!--", endIdx + 3)
  }
  return true
}

function hasSafeRawStyleBlocks(src: string): boolean {
  STYLE_OPEN_RE.lastIndex = 0
  for (let open = STYLE_OPEN_RE.exec(src); open; open = STYLE_OPEN_RE.exec(src)) {
    const tagText = open[0]
    if (tagText.endsWith("/>")) continue
    const bodyStart = open.index + tagText.length
    const firstLt = src.indexOf("<", bodyStart)
    if (firstLt === -1) return false
    const closeMatch = STYLE_CLOSE_EXACT_RE.exec(src.slice(firstLt))
    if (!closeMatch) return false
    const rawBody = src.slice(bodyStart, firstLt)
    const decodedBody = decodeHtmlEntities(rawBody)
    if (UNRESOLVED_ENTITY_RE.test(decodedBody) || !isSafeCssValue(decodedBody)) return false
    STYLE_OPEN_RE.lastIndex = firstLt + closeMatch[0].length
  }
  return true
}

export function utf8ByteLength(text: string): number {
  return encoder.encode(text).byteLength
}

export function isValidMermaidEntryId(id: unknown): id is string {
  if (typeof id !== "string" || id.length === 0) return false
  if (utf8ByteLength(id) > MERMAID_MAX_ID_BYTES) return false
  for (let i = 0; i < id.length; i++) {
    const code = id.charCodeAt(i)
    if (code < 0x21 || code > 0x7e) return false
  }
  return true
}

function normalizeCssForCheck(raw: string): string {
  return raw
    .replace(/\r\n|\r|\f/g, "\n")
    .replace(CSS_COMMENT_RE, "")
    .replace(CSS_ESCAPE_RE, (_m, hex?: string, ch?: string) => {
      if (hex) {
        const cp = Number.parseInt(hex, 16)
        return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : ""
      }
      return ch ?? ""
    })
}

function isSafeCssValue(raw: string): boolean {
  const normalized = normalizeCssForCheck(raw)
  if (CSS_DANGEROUS_RE.test(normalized)) return false
  CSS_URL_OPEN_RE.lastIndex = 0
  for (let m = CSS_URL_OPEN_RE.exec(normalized); m; m = CSS_URL_OPEN_RE.exec(normalized)) {
    const argStart = m.index + m[0].length
    const argEnd = normalized.indexOf(")", argStart)
    if (argEnd === -1) return false
    const inner = normalized.slice(argStart, argEnd).trim().replace(/^["']|["']$/g, "").trim()
    if (!inner.startsWith("#")) return false
    CSS_URL_OPEN_RE.lastIndex = argEnd
  }
  return true
}

function isSafeElementTree(root: ParentNode): boolean {
  const stack: Element[] = []
  for (let i = 0; i < root.children.length; i++) {
    stack.push(root.children[i])
  }

  while (stack.length > 0) {
    const el = stack.pop()!
    if (el.tagName.includes(":") || el.localName.includes(":")) return false
    const tag = el.localName.toLowerCase()
    if (FORBIDDEN_TAGS.has(tag)) return false

    for (let i = 0; i < el.attributes.length; i++) {
      const attr = el.attributes[i]
      const name = attr.name.toLowerCase()
      const value = attr.value
      if (name.startsWith("on") || FORBIDDEN_ATTRS.has(name)) return false
      if (name.includes(":") && !ALLOWED_COLON_ATTRS.has(name)) return false
      if (FRAGMENT_ONLY_URL_ATTRS.has(name)) {
        const decoded = decodeHtmlEntities(value)
        if (UNRESOLVED_ENTITY_RE.test(decoded)) return false
        const trimmed = decoded.replace(TRIM_ASCII_WS_AND_CTRL_RE, "")
        if (trimmed.length > 0 && !trimmed.startsWith("#")) return false
      }
      if (CSS_URL_ATTRS.has(name)) {
        const decoded = decodeHtmlEntities(value)
        if (UNRESOLVED_ENTITY_RE.test(decoded) || !isSafeCssValue(decoded)) return false
      }
    }

    if (tag === "style") {
      const decoded = decodeHtmlEntities(el.textContent ?? "")
      if (UNRESOLVED_ENTITY_RE.test(decoded) || !isSafeCssValue(decoded)) {
        return false
      }
    }

    if (tag === "template" && "content" in el) {
      if (!isSafeElementTree((el as HTMLTemplateElement).content)) return false
    }

    for (let i = 0; i < el.children.length; i++) {
      stack.push(el.children[i])
    }
  }
  return true
}

export function isSafeCachedMermaidSvg(svg: unknown): svg is string {
  if (typeof svg !== "string") return false
  if (svg.length === 0 || svg.includes("\0")) return false
  if (utf8ByteLength(svg) > MERMAID_MAX_CACHED_SVG_BYTES) return false
  const trimmed = svg.trim()
  if (!SVG_OPEN_PREFIX_RE.test(trimmed) || !SVG_CLOSE_SUFFIX_RE.test(trimmed)) return false
  if (FORBIDDEN_PI_OR_DOCTYPE_RE.test(trimmed)) return false
  if (!hasSafeComments(trimmed) || !hasSafeRawStyleBlocks(trimmed)) return false

  if (typeof document === "undefined") {
    // Non-DOM environments cannot run the structural `<template>` tree walk;
    // fail closed instead of relying on partial regex checks.
    return false
  }

  const tpl = document.createElement("template")
  tpl.innerHTML = trimmed
  const fragment = tpl.content
  if (fragment.children.length !== 1) return false
  if (fragment.children[0].localName.toLowerCase() !== "svg") return false
  for (let i = 0; i < fragment.childNodes.length; i++) {
    const node = fragment.childNodes[i]
    if (node.nodeType === 1) continue
    if (node.nodeType === 3 && (node.textContent ?? "").trim() === "") continue
    return false
  }
  return isSafeElementTree(fragment)
}
