import { safeExportImageSrc } from "../export/sanitize"
import { decodeHtmlEntity } from "../parse/entities"

export const MAX_HTML_IMG_TAG_CHARS = 4096
export const MAX_HTML_IMG_DIMENSION_PX = 10_000
export const MAX_HTML_IMG_WIDTH_PERCENT = 100

export type SafeHtmlImgWidth = number | `${number}%`

export interface SafeHtmlImgSize {
  readonly width?: SafeHtmlImgWidth
  readonly height?: number
}

export type SafeHtmlImgLoading = "lazy" | "eager"
export type SafeHtmlImgDecoding = "async" | "sync" | "auto"

export interface SafeHtmlImg {
  readonly src: string
  readonly alt: string
  readonly title: string | null
  readonly size: SafeHtmlImgSize | null
  readonly loading: SafeHtmlImgLoading | null
  readonly decoding: SafeHtmlImgDecoding | null
}

const ALLOWED_ATTRS: ReadonlySet<string> = new Set([
  "src",
  "alt",
  "title",
  "width",
  "height",
  "loading",
  "decoding",
])

const PX_DIMENSION_RE = /^([1-9]\d{0,4})(?:px)?$/i
const PCT_DIMENSION_RE = /^([1-9]\d{0,2})%$/
const IMMEDIATE_CLOSE_IMG_RE = /^<\/img[ \t\n\r\f]*>/i
const ATTR_ENTITY_RE = /&(?:#x([0-9a-fA-F]+);?|#([0-9]+);?|([a-zA-Z][a-zA-Z0-9]*);)/g

const WORKER_SAFE_NAMED_ENTITIES: ReadonlyMap<string, string> = new Map([
  ["amp", "&"],
  ["lt", "<"],
  ["gt", ">"],
  ["quot", '"'],
  ["apos", "'"],
  ["nbsp", "\u00a0"],
  ["colon", ":"],
  ["tab", "\t"],
  ["newline", "\n"],
])

/**
 * Parse an explicit HTML `<img>` width (`"1"`..`"10000"`, optional `"px"`, or `"1%"`..`"100%"`).
 * Rejects zero, negative values, decimals, CSS expressions, and other units.
 */
export function parseSafeHtmlImgWidth(raw: string): SafeHtmlImgWidth | null {
  const trimmed = raw.trim()
  const pct = PCT_DIMENSION_RE.exec(trimmed)
  if (pct) {
    const value = Number.parseInt(pct[1]!, 10)
    return value >= 1 && value <= MAX_HTML_IMG_WIDTH_PERCENT ? `${value}%` : null
  }
  return parseSafeHtmlImgHeight(trimmed)
}

/**
 * Parse an explicit HTML `<img>` height (`"1"`..`"10000"`, optional `"px"`).
 * Percentage and non-pixel values are rejected.
 */
export function parseSafeHtmlImgHeight(raw: string): number | null {
  const match = PX_DIMENSION_RE.exec(raw.trim())
  if (!match) return null
  const value = Number.parseInt(match[1]!, 10)
  return value >= 1 && value <= MAX_HTML_IMG_DIMENSION_PX ? value : null
}

export function sameSafeHtmlImgSize(
  a: SafeHtmlImgSize | null | undefined,
  b: SafeHtmlImgSize | null | undefined,
): boolean {
  return (a?.width ?? null) === (b?.width ?? null)
    && (a?.height ?? null) === (b?.height ?? null)
}

/**
 * Parse a single script-free HTML `<img ...>` tag under a strict closed attribute whitelist.
 * Any unknown/duplicate attribute, unsafe URL scheme, invalid dimension, extra tag, comment,
 * or trailing text returns `null` so callers preserve literal raw text.
 */
export function parseSafeHtmlImgTag(raw: string): SafeHtmlImg | null {
  if (raw.length < 10 || raw.length > MAX_HTML_IMG_TAG_CHARS || raw.includes("\0")) return null
  const len = raw.length
  let i = skipAsciiWhitespace(raw, 0)
  if (i + 4 >= len || raw.charCodeAt(i) !== 0x3c /* < */) return null
  if (raw.slice(i + 1, i + 4).toLowerCase() !== "img") return null
  i += 4
  const afterName = raw.charCodeAt(i)
  if (!isAsciiWhitespace(afterName) && afterName !== 0x2f /* / */ && afterName !== 0x3e /* > */) {
    return null
  }

  const seen = new Set<string>()
  let rawSrc: string | undefined
  let alt = ""
  let title: string | null = null
  let width: SafeHtmlImgWidth | undefined
  let height: number | undefined
  let loading: SafeHtmlImgLoading | null = null
  let decoding: SafeHtmlImgDecoding | null = null
  let selfClosing = false

  for (;;) {
    i = skipAsciiWhitespace(raw, i)
    if (i >= len) return null
    const ch = raw.charCodeAt(i)
    if (ch === 0x2f /* / */) {
      if (i + 1 >= len || raw.charCodeAt(i + 1) !== 0x3e /* > */) return null
      selfClosing = true
      i += 2
      break
    }
    if (ch === 0x3e /* > */) {
      i += 1
      break
    }

    const nameStart = i
    while (i < len && isAsciiAlpha(raw.charCodeAt(i))) i++
    if (i === nameStart) return null
    const name = raw.slice(nameStart, i).toLowerCase()
    if (!ALLOWED_ATTRS.has(name) || seen.has(name)) return null
    seen.add(name)

    i = skipAsciiWhitespace(raw, i)
    if (i >= len || raw.charCodeAt(i) !== 0x3d /* = */) return null
    i = skipAsciiWhitespace(raw, i + 1)
    if (i >= len) return null

    const valueChar = raw.charCodeAt(i)
    let attrRaw: string
    if (valueChar === 0x22 /* " */ || valueChar === 0x27 /* ' */) {
      const close = raw.indexOf(raw[i]!, i + 1)
      if (close < 0) return null
      attrRaw = raw.slice(i + 1, close)
      i = close + 1
      if (i < len) {
        const next = raw.charCodeAt(i)
        if (!isAsciiWhitespace(next) && next !== 0x2f /* / */ && next !== 0x3e /* > */) {
          return null
        }
      }
    } else {
      const valStart = i
      while (i < len) {
        const c = raw.charCodeAt(i)
        if (isAsciiWhitespace(c) || c === 0x3e /* > */) break
        if (
          c === 0x22 /* " */
          || c === 0x27 /* ' */
          || c === 0x3c /* < */
          || c === 0x3d /* = */
          || c === 0x60 /* ` */
        ) {
          return null
        }
        i++
      }
      if (i === valStart) return null
      attrRaw = raw.slice(valStart, i)
    }

    if (name === "src") {
      rawSrc = attrRaw
    } else if (name === "alt") {
      alt = decodeAttrEntities(attrRaw, false)
    } else if (name === "title") {
      title = decodeAttrEntities(attrRaw, false)
    } else if (name === "width") {
      const parsed = parseSafeHtmlImgWidth(decodeAttrEntities(attrRaw, true))
      if (parsed === null) return null
      width = parsed
    } else if (name === "height") {
      const parsed = parseSafeHtmlImgHeight(decodeAttrEntities(attrRaw, true))
      if (parsed === null) return null
      height = parsed
    } else if (name === "loading") {
      const normalized = decodeAttrEntities(attrRaw, true).trim().toLowerCase()
      if (normalized !== "lazy" && normalized !== "eager") return null
      loading = normalized
    } else if (name === "decoding") {
      const normalized = decodeAttrEntities(attrRaw, true).trim().toLowerCase()
      if (normalized !== "async" && normalized !== "sync" && normalized !== "auto") return null
      decoding = normalized
    }
  }

  if (!selfClosing && i < len && raw.charCodeAt(i) === 0x3c /* < */) {
    const closeMatch = IMMEDIATE_CLOSE_IMG_RE.exec(raw.slice(i))
    if (!closeMatch) return null
    i += closeMatch[0].length
  }
  if (skipAsciiWhitespace(raw, i) !== len) return null

  if (rawSrc === undefined) return null
  const src = safeExportImageSrc(decodeAttrEntities(rawSrc, true))
  if (src === null) return null

  const size: SafeHtmlImgSize | null =
    width !== undefined || height !== undefined
      ? {
          ...(width !== undefined ? { width } : {}),
          ...(height !== undefined ? { height } : {}),
        }
      : null

  return { src, alt, title, size, loading, decoding }
}

function isAsciiWhitespace(code: number): boolean {
  return code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0c || code === 0x0d
}

function skipAsciiWhitespace(raw: string, start: number): number {
  let i = start
  while (i < raw.length && isAsciiWhitespace(raw.charCodeAt(i))) i++
  return i
}

function isAsciiAlpha(code: number): boolean {
  return (code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a)
}

function decodeNumericCodePoint(digits: string, radix: 10 | 16, zeroAsNull: boolean): string {
  // Trim leading zeros before bounding digit length so padded refs (`&#0000106`) still decode.
  const stripped = digits.replace(/^0+/, "")
  if (stripped === "") return zeroAsNull ? "\u0000" : "\uFFFD"
  if (stripped.length > (radix === 16 ? 6 : 7)) return "\uFFFD"
  const cp = Number.parseInt(stripped, radix)
  if (!Number.isFinite(cp) || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) return "\uFFFD"
  return String.fromCodePoint(cp)
}

function decodeAttrEntities(value: string, zeroAsNull: boolean): string {
  if (!value.includes("&")) return value
  return value.replace(
    ATTR_ENTITY_RE,
    (whole, hex: string | undefined, dec: string | undefined, named: string | undefined) => {
      if (hex !== undefined) return decodeNumericCodePoint(hex, 16, zeroAsNull)
      if (dec !== undefined) return decodeNumericCodePoint(dec, 10, zeroAsNull)
      if (named !== undefined) {
        const direct = WORKER_SAFE_NAMED_ENTITIES.get(named)
          ?? WORKER_SAFE_NAMED_ENTITIES.get(named.toLowerCase())
        if (direct !== undefined) return direct
        return decodeHtmlEntity(whole) ?? whole
      }
      return whole
    },
  )
}
