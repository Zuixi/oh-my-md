import { safeExportImageSrc } from "../export/sanitize"
import {
  CHAR_BACKTICK, CHAR_CARRIAGE_RETURN, CHAR_DOUBLE_QUOTE, CHAR_EQ, CHAR_FORM_FEED, CHAR_GT,
  CHAR_LOWER_A, CHAR_LOWER_Z, CHAR_LT, CHAR_NEWLINE, CHAR_SINGLE_QUOTE, CHAR_SLASH, CHAR_SPACE,
  CHAR_TAB, CHAR_UPPER_A, CHAR_UPPER_Z,
} from "../parse/chars"
import { decodeHtmlEntity } from "../parse/entities"
import {
  MAX_HTML_IMG_WIDTH_PERCENT, parseImageAlignToken, parseSafeHtmlImgHeight, parseSafeHtmlImgWidth,
  type ImageAlign, type ImageParts, type SafeHtmlImgSize, type SafeHtmlImgWidth,
} from "./imageLayout"

export {
  MAX_HTML_IMG_DIMENSION_PX, MAX_HTML_IMG_WIDTH_PERCENT, parseImageAlignToken,
  parseSafeHtmlImgHeight, parseSafeHtmlImgWidth, sameSafeHtmlImgSize,
  type ImageAlign, type ImageParts, type SafeHtmlImgSize, type SafeHtmlImgWidth,
} from "./imageLayout"

export const MAX_HTML_IMG_TAG_CHARS = 4096
export const MAX_HTML_IMG_BLOCK_CHARS = 16_384
export const MAX_HTML_IMG_BLOCK_ITEMS = 16

export type SafeHtmlImgLoading = "lazy" | "eager"
export type SafeHtmlImgDecoding = "async" | "sync" | "auto"
export type SafeHtmlImgWrapperTag = "center" | "p" | "div"

export interface SafeHtmlImgAttr {
  readonly name: string
  readonly from: number
  readonly to: number
  readonly value: string
}

export interface SafeHtmlImg extends ImageParts {
  readonly loading: SafeHtmlImgLoading | null
  readonly decoding: SafeHtmlImgDecoding | null
  readonly attrs: readonly SafeHtmlImgAttr[]
}

export interface SafeHtmlImgBlockItem {
  readonly parts: SafeHtmlImg
  readonly from: number
  readonly to: number
  readonly breakBefore: boolean
}

export interface SafeHtmlImgBlock {
  readonly tag: SafeHtmlImgWrapperTag | null
  readonly align: ImageAlign | null
  readonly items: readonly SafeHtmlImgBlockItem[]
  readonly open: { readonly from: number; readonly to: number } | null
  readonly close: { readonly from: number; readonly to: number } | null
}

interface ParsedImgStyle {
  readonly width?: SafeHtmlImgWidth | "auto"
  readonly height?: number | "auto"
  readonly zoom?: `${number}%`
}

interface ParsedImgTag {
  readonly img: SafeHtmlImg
  readonly next: number
}

interface ParsedWrapperOpen {
  readonly tag: SafeHtmlImgWrapperTag
  readonly align: ImageAlign | null
  readonly from: number
  readonly to: number
}

const IMG_TAG_PROBE_RE = /<img[\s/>]/i
const IMMEDIATE_CLOSE_IMG_RE = /^<\/img[ \t\n\r\f]*>/i
const ATTR_ENTITY_RE = /&(?:#x([0-9a-fA-F]+);?|#([0-9]+);?|([a-zA-Z][a-zA-Z0-9]*);)/g
const FORBIDDEN_STYLE_RE = /\/\*|\*\/|url\s*\(|calc\s*\(|expression\s*\(|!\s*important|\0/i
const ZOOM_DECIMAL_RE = /^(?:0?\.\d+|1(?:\.0+)?)$/

const WORKER_SAFE_NAMED_ENTITIES: ReadonlyMap<string, string> = new Map([
  ["amp", "&"], ["lt", "<"], ["gt", ">"], ["quot", '"'], ["apos", "'"],
  ["nbsp", "\u00a0"], ["colon", ":"], ["tab", "\t"], ["newline", "\n"],
])

export function parseSafeHtmlImgTag(raw: string): SafeHtmlImg | null {
  if (raw.length < 10 || raw.length > MAX_HTML_IMG_TAG_CHARS || raw.includes("\0")) return null
  const start = skipAsciiWhitespace(raw, 0, raw.length)
  const parsed = parseImgTagAt(raw, start, raw.length, 0)
  if (parsed === null || skipAsciiWhitespace(raw, parsed.next, raw.length) !== raw.length) return null
  return parsed.img
}

export function parseSafeHtmlImageBlock(raw: string): SafeHtmlImgBlock | null {
  if (raw.length < 10 || raw.length > MAX_HTML_IMG_BLOCK_CHARS || raw.includes("\0")) return null
  if (!IMG_TAG_PROBE_RE.test(raw)) return null

  const trimmedStart = skipAsciiWhitespace(raw, 0, raw.length)
  const trimmedEnd = trimEndAsciiWhitespace(raw, trimmedStart, raw.length)
  if (trimmedEnd - trimmedStart <= MAX_HTML_IMG_TAG_CHARS) {
    const bare = parseImgTagAt(raw, trimmedStart, trimmedEnd, trimmedStart)
    if (bare !== null && bare.next === trimmedEnd) {
      return {
        tag: null,
        align: bare.img.align,
        items: [{ parts: bare.img, from: trimmedStart, to: trimmedEnd, breakBefore: false }],
        open: null,
        close: null,
      }
    }
  }

  const open = parseWrapperOpenTag(raw, trimmedStart, trimmedEnd)
  if (open === null) return null
  const close = findWrapperCloseTag(raw, open.to, trimmedEnd, open.tag)
  if (close === null) return null

  const items: SafeHtmlImgBlockItem[] = []
  let cursor = open.to
  let sawBreak = false

  while (cursor < close.from) {
    cursor = skipAsciiWhitespace(raw, cursor, close.from)
    if (cursor >= close.from) break
    if (raw.charCodeAt(cursor) !== CHAR_LT) return null

    const brEnd = matchBrTagEnd(raw, cursor, close.from)
    if (brEnd >= 0) {
      if (items.length > 0) sawBreak = true
      cursor = brEnd
      continue
    }

    if (items.length >= MAX_HTML_IMG_BLOCK_ITEMS) return null
    const parsed = parseImgTagAt(raw, cursor, close.from, cursor)
    if (parsed === null || parsed.next - cursor > MAX_HTML_IMG_TAG_CHARS) return null
    items.push({
      parts: parsed.img,
      from: cursor,
      to: parsed.next,
      breakBefore: items.length > 0 && sawBreak,
    })
    sawBreak = false
    cursor = parsed.next
  }

  if (items.length === 0) return null
  return { tag: open.tag, align: open.align, items, open: { from: open.from, to: open.to }, close }
}

function parseImgTagAt(
  raw: string,
  start: number,
  end: number,
  attrBaseOffset: number,
): ParsedImgTag | null {
  if (start + 4 >= end || raw.charCodeAt(start) !== CHAR_LT) return null
  if (raw.slice(start + 1, start + 4).toLowerCase() !== "img") return null
  let i = start + 4
  const afterName = raw.charCodeAt(i)
  if (!isAsciiWhitespace(afterName) && afterName !== CHAR_SLASH && afterName !== CHAR_GT) return null

  const seen = new Set<string>()
  const attrs: SafeHtmlImgAttr[] = []
  let decodedSrc: string | undefined
  let alt = ""
  let title: string | null = null
  let attrWidth: SafeHtmlImgWidth | undefined
  let attrHeight: number | undefined
  let align: ImageAlign | null = null
  let parsedStyle: ParsedImgStyle | null = null
  let loading: SafeHtmlImgLoading | null = null
  let decoding: SafeHtmlImgDecoding | null = null
  let selfClosing = false

  for (;;) {
    i = skipAsciiWhitespace(raw, i, end)
    if (i >= end) return null
    const ch = raw.charCodeAt(i)
    if (ch === CHAR_SLASH) {
      if (i + 1 >= end || raw.charCodeAt(i + 1) !== CHAR_GT) return null
      selfClosing = true
      i += 2
      break
    }
    if (ch === CHAR_GT) {
      i += 1
      break
    }

    const attr = readAttrAssignment(raw, i, end, true)
    if (attr === null || seen.has(attr.name)) return null
    seen.add(attr.name)
    const decoded = decodeAttrEntities(attr.rawValue, attr.name !== "alt" && attr.name !== "title")
    switch (attr.name) {
      case "src": decodedSrc = decoded; break
      case "alt": alt = decoded; break
      case "title": title = decoded; break
      case "width": {
        const parsed = parseSafeHtmlImgWidth(decoded)
        if (parsed === null) return null
        attrWidth = parsed
        break
      }
      case "height": {
        const parsed = parseSafeHtmlImgHeight(decoded)
        if (parsed === null) return null
        attrHeight = parsed
        break
      }
      case "loading": {
        const normalized = decoded.trim().toLowerCase()
        if (normalized !== "lazy" && normalized !== "eager") return null
        loading = normalized
        break
      }
      case "decoding": {
        const normalized = decoded.trim().toLowerCase()
        if (normalized !== "async" && normalized !== "sync" && normalized !== "auto") return null
        decoding = normalized
        break
      }
      case "align": {
        const parsed = parseImageAlignToken(decoded)
        if (parsed === null) return null
        align = parsed
        break
      }
      case "style": {
        const parsed = parseSafeHtmlImgStyle(decoded)
        if (parsed === null) return null
        parsedStyle = parsed
        break
      }
      default: return null
    }
    attrs.push({ name: attr.name, from: attr.nameStart - attrBaseOffset, to: attr.next - attrBaseOffset, value: decoded })
    i = attr.next
  }

  if (!selfClosing && i < end && raw.charCodeAt(i) === CHAR_LT) {
    const closeMatch = IMMEDIATE_CLOSE_IMG_RE.exec(raw.slice(i, end))
    if (closeMatch) i += closeMatch[0].length
  }

  if (decodedSrc === undefined) return null
  const src = safeExportImageSrc(decodedSrc)
  if (src === null) return null

  const size = resolveImgSize(attrWidth, attrHeight, parsedStyle)
  return { img: { src, alt, title, size, align, loading, decoding, attrs }, next: i }
}

function resolveImgSize(
  attrWidth: SafeHtmlImgWidth | undefined,
  attrHeight: number | undefined,
  parsedStyle: ParsedImgStyle | null,
): SafeHtmlImgSize | null {
  let width: SafeHtmlImgWidth | undefined = attrWidth
  let height: number | undefined = attrHeight
  if (parsedStyle !== null) {
    if (parsedStyle.width === "auto") width = undefined
    else if (parsedStyle.width !== undefined) width = parsedStyle.width
    if (parsedStyle.height === "auto") height = undefined
    else if (parsedStyle.height !== undefined) height = parsedStyle.height
    if (width === undefined && parsedStyle.zoom !== undefined && parsedStyle.width !== "auto") {
      width = parsedStyle.zoom
    }
  }
  if (width === undefined && height === undefined) return null
  if (width !== undefined && height !== undefined) return { width, height }
  return width !== undefined ? { width } : { height }
}

function parseSafeHtmlImgStyle(decoded: string): ParsedImgStyle | null {
  if (FORBIDDEN_STYLE_RE.test(decoded)) return null
  const seen = new Set<string>()
  let width: SafeHtmlImgWidth | "auto" | undefined
  let height: number | "auto" | undefined
  let zoom: `${number}%` | undefined

  for (const segment of decoded.split(";")) {
    const trimmed = segment.trim()
    if (trimmed === "") continue
    const colon = trimmed.indexOf(":")
    if (colon <= 0) return null
    const prop = trimmed.slice(0, colon).trim().toLowerCase()
    const val = trimmed.slice(colon + 1).trim()
    if (val === "" || seen.has(prop)) return null
    seen.add(prop)

    switch (prop) {
      case "width": {
        const parsed = val.toLowerCase() === "auto" ? "auto" : parseSafeHtmlImgWidth(val)
        if (parsed === null) return null
        width = parsed
        break
      }
      case "height": {
        const parsed = val.toLowerCase() === "auto" ? "auto" : parseSafeHtmlImgHeight(val)
        if (parsed === null) return null
        height = parsed
        break
      }
      case "zoom": {
        const parsed = parseStyleZoom(val)
        if (parsed === null) return null
        zoom = parsed
        break
      }
      default: return null
    }
  }

  return { width, height, zoom }
}

function parseStyleZoom(raw: string): `${number}%` | null {
  if (raw.endsWith("%")) {
    const width = parseSafeHtmlImgWidth(raw)
    return typeof width === "string" ? width : null
  }
  if (!ZOOM_DECIMAL_RE.test(raw)) return null
  const num = Number.parseFloat(raw)
  if (!Number.isFinite(num) || num < 0.01 || num > 1) return null
  const pct = Math.round(num * 100)
  return pct >= 1 && pct <= MAX_HTML_IMG_WIDTH_PERCENT ? `${pct}%` : null
}

function parseWrapperOpenTag(raw: string, start: number, end: number): ParsedWrapperOpen | null {
  if (start >= end || raw.charCodeAt(start) !== CHAR_LT) return null
  let i = start + 1
  const nameStart = i
  while (i < end && isAsciiAlpha(raw.charCodeAt(i))) i++
  const tagName = raw.slice(nameStart, i).toLowerCase()
  if (tagName !== "center" && tagName !== "p" && tagName !== "div") return null
  if (i >= end) return null
  const afterName = raw.charCodeAt(i)
  if (!isAsciiWhitespace(afterName) && afterName !== CHAR_GT) return null

  i = skipAsciiWhitespace(raw, i, end)
  if (i >= end) return null
  if (raw.charCodeAt(i) === CHAR_GT) {
    return { tag: tagName, align: tagName === "center" ? "center" : null, from: start, to: i + 1 }
  }
  if (tagName === "center") return null

  const attr = readAttrAssignment(raw, i, end, false)
  if (attr === null || attr.name !== "align") return null
  const align = parseImageAlignToken(decodeAttrEntities(attr.rawValue, true))
  if (align === null) return null

  i = skipAsciiWhitespace(raw, attr.next, end)
  if (i >= end || raw.charCodeAt(i) !== CHAR_GT) return null
  return { tag: tagName, align, from: start, to: i + 1 }
}

function readAttrAssignment(
  raw: string,
  start: number,
  end: number,
  allowSelfCloseAfterQuote: boolean,
): { readonly name: string; readonly nameStart: number; readonly rawValue: string; readonly next: number } | null {
  let i = start
  while (i < end && isAsciiAlpha(raw.charCodeAt(i))) i++
  if (i === start) return null
  const name = raw.slice(start, i).toLowerCase()
  i = skipAsciiWhitespace(raw, i, end)
  if (i >= end || raw.charCodeAt(i) !== CHAR_EQ) return null
  i = skipAsciiWhitespace(raw, i + 1, end)
  const attrVal = readAttrValue(raw, i, end, allowSelfCloseAfterQuote)
  return attrVal === null ? null : { name, nameStart: start, rawValue: attrVal.raw, next: attrVal.next }
}

function findWrapperCloseTag(
  raw: string,
  minStart: number,
  end: number,
  tag: SafeHtmlImgWrapperTag,
): { readonly from: number; readonly to: number } | null {
  if (end <= minStart || raw.charCodeAt(end - 1) !== CHAR_GT) return null
  let i = end - 1
  while (i > minStart && isAsciiWhitespace(raw.charCodeAt(i - 1))) i--
  const tagStart = i - tag.length
  if (tagStart - 2 < minStart) return null
  if (raw.charCodeAt(tagStart - 2) !== CHAR_LT || raw.charCodeAt(tagStart - 1) !== CHAR_SLASH) return null
  if (raw.slice(tagStart, i).toLowerCase() !== tag) return null
  return { from: tagStart - 2, to: end }
}

function matchBrTagEnd(raw: string, start: number, end: number): number {
  if (start + 4 > end || raw.charCodeAt(start) !== CHAR_LT) return -1
  if (raw.slice(start + 1, start + 3).toLowerCase() !== "br") return -1
  let i = skipAsciiWhitespace(raw, start + 3, end)
  if (i < end && raw.charCodeAt(i) === CHAR_SLASH) i++
  if (i >= end || raw.charCodeAt(i) !== CHAR_GT) return -1
  return i + 1
}

function readAttrValue(
  raw: string,
  start: number,
  end: number,
  allowSelfCloseAfterQuote: boolean,
): { readonly raw: string; readonly next: number } | null {
  if (start >= end) return null
  const valueChar = raw.charCodeAt(start)
  if (valueChar === CHAR_DOUBLE_QUOTE || valueChar === CHAR_SINGLE_QUOTE) {
    const close = raw.indexOf(raw[start]!, start + 1)
    if (close < 0 || close >= end) return null
    const next = close + 1
    if (next < end) {
      const after = raw.charCodeAt(next)
      const allowed = isAsciiWhitespace(after) || after === CHAR_GT || (allowSelfCloseAfterQuote && after === CHAR_SLASH)
      if (!allowed) return null
    }
    return { raw: raw.slice(start + 1, close), next }
  }
  let i = start
  while (i < end) {
    const c = raw.charCodeAt(i)
    if (isAsciiWhitespace(c) || c === CHAR_GT) break
    if (c === CHAR_DOUBLE_QUOTE || c === CHAR_SINGLE_QUOTE || c === CHAR_LT || c === CHAR_EQ || c === CHAR_BACKTICK) {
      return null
    }
    i++
  }
  return i === start ? null : { raw: raw.slice(start, i), next: i }
}

function isAsciiWhitespace(code: number): boolean {
  return code === CHAR_SPACE || code === CHAR_TAB || code === CHAR_NEWLINE
    || code === CHAR_FORM_FEED || code === CHAR_CARRIAGE_RETURN
}

function skipAsciiWhitespace(raw: string, start: number, end: number): number {
  let i = start
  while (i < end && isAsciiWhitespace(raw.charCodeAt(i))) i++
  return i
}

function trimEndAsciiWhitespace(raw: string, start: number, end: number): number {
  let i = end
  while (i > start && isAsciiWhitespace(raw.charCodeAt(i - 1))) i--
  return i
}

function isAsciiAlpha(code: number): boolean {
  return (code >= CHAR_UPPER_A && code <= CHAR_UPPER_Z) || (code >= CHAR_LOWER_A && code <= CHAR_LOWER_Z)
}

function decodeNumericCodePoint(digits: string, radix: 10 | 16, zeroAsNull: boolean): string {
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
        const direct = WORKER_SAFE_NAMED_ENTITIES.get(named) ?? WORKER_SAFE_NAMED_ENTITIES.get(named.toLowerCase())
        return direct ?? decodeHtmlEntity(whole) ?? whole
      }
      return whole
    },
  )
}
