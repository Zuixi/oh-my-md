import { CHAR_BACKSLASH } from "../parse/chars"

export const MAX_HTML_IMG_DIMENSION_PX = 10_000
export const MAX_HTML_IMG_WIDTH_PERCENT = 100

export type ImageAlign = "left" | "center" | "right"
export type ImageAlignDefault = "left" | "center"

export type SafeHtmlImgWidth = number | `${number}%`

export interface SafeHtmlImgSize {
  readonly width?: SafeHtmlImgWidth
  readonly height?: number
}

export interface ImageParts {
  readonly src: string
  readonly alt: string
  readonly title: string | null
  readonly size: SafeHtmlImgSize | null
  readonly align: ImageAlign | null
}

export interface SplitImageLabelResult {
  readonly altEnd: number
  readonly size: SafeHtmlImgSize | null
  readonly align: ImageAlign | null
}

const PX_DIMENSION_RE = /^([1-9]\d{0,4})(?:px)?$/i
const PCT_DIMENSION_RE = /^([1-9]\d{0,2})%$/
const WX_H_DIMENSION_RE = /^([1-9]\d{0,4})x([1-9]\d{0,4})$/i
const ALIGN_TOKEN_RE = /^(left|center|right)$/i

export function parseSafeHtmlImgWidth(raw: string): SafeHtmlImgWidth | null {
  const trimmed = raw.trim()
  const pct = PCT_DIMENSION_RE.exec(trimmed)
  if (pct) {
    const value = Number.parseInt(pct[1]!, 10)
    return value >= 1 && value <= MAX_HTML_IMG_WIDTH_PERCENT ? `${value}%` : null
  }
  return parseSafeHtmlImgHeight(trimmed)
}

export function parseSafeHtmlImgHeight(raw: string): number | null {
  const match = PX_DIMENSION_RE.exec(raw.trim())
  if (!match) return null
  const value = Number.parseInt(match[1]!, 10)
  return value >= 1 && value <= MAX_HTML_IMG_DIMENSION_PX ? value : null
}

export function isValidSafeHtmlImgSize(size: SafeHtmlImgSize): boolean {
  const { width, height } = size
  if (width === undefined && height === undefined) return false
  if (width !== undefined) {
    if (typeof width === "number") {
      if (!Number.isInteger(width) || width < 1 || width > MAX_HTML_IMG_DIMENSION_PX) {
        return false
      }
    } else if (parseSafeHtmlImgWidth(width) !== width) {
      return false
    }
  }
  if (height !== undefined) {
    if (!Number.isInteger(height) || height < 1 || height > MAX_HTML_IMG_DIMENSION_PX) {
      return false
    }
  }
  return true
}

export function parseImageAlignToken(raw: string): ImageAlign | null {
  const match = ALIGN_TOKEN_RE.exec(raw.trim())
  if (!match) return null
  return match[1]!.toLowerCase() as ImageAlign
}

export function sameSafeHtmlImgSize(
  a: SafeHtmlImgSize | null | undefined,
  b: SafeHtmlImgSize | null | undefined,
): boolean {
  return (a?.width ?? null) === (b?.width ?? null)
    && (a?.height ?? null) === (b?.height ?? null)
}

export function sameImageParts(a: ImageParts, b: ImageParts): boolean {
  return a.src === b.src
    && a.alt === b.alt
    && a.title === b.title
    && a.align === b.align
    && sameSafeHtmlImgSize(a.size, b.size)
}

export function splitImageLabel(raw: string): SplitImageLabelResult {
  let cursor = raw.length
  let size: SafeHtmlImgSize | null = null
  let align: ImageAlign | null = null

  while (cursor > 0) {
    const pipeIndex = raw.lastIndexOf("|", cursor - 1)
    if (pipeIndex < 0) break
    const token = raw.slice(pipeIndex + 1, cursor)
    let matched = false
    if (size === null) {
      const parsedSize = parseImageSizeToken(token)
      if (parsedSize !== null) {
        size = parsedSize
        matched = true
      }
    }
    if (!matched && align === null) {
      const parsedAlign = parseImageAlignToken(token)
      if (parsedAlign !== null) {
        align = parsedAlign
        matched = true
      }
    }
    if (!matched) break
    let backslashes = 0
    while (
      pipeIndex - 1 - backslashes >= 0
      && raw.charCodeAt(pipeIndex - 1 - backslashes) === CHAR_BACKSLASH
    ) {
      backslashes++
    }
    cursor = backslashes % 2 === 1 ? pipeIndex - 1 : pipeIndex
  }

  return { altEnd: cursor, size, align }
}

export function formatImageModifiers(
  align: ImageAlign | null,
  size: SafeHtmlImgSize | null,
): string {
  let out = ""
  if (align !== null) out += `|${align}`
  if (size !== null) {
    if (typeof size.width === "number" && typeof size.height === "number") {
      out += `|${size.width}x${size.height}`
    } else if (size.width !== undefined) {
      out += `|${size.width}`
    }
  }
  return out
}

function parseImageSizeToken(raw: string): SafeHtmlImgSize | null {
  const trimmed = raw.trim()
  const wxh = WX_H_DIMENSION_RE.exec(trimmed)
  if (wxh) {
    const width = Number.parseInt(wxh[1]!, 10)
    const height = Number.parseInt(wxh[2]!, 10)
    if (
      width >= 1 && width <= MAX_HTML_IMG_DIMENSION_PX
      && height >= 1 && height <= MAX_HTML_IMG_DIMENSION_PX
    ) {
      return { width, height }
    }
    return null
  }
  const width = parseSafeHtmlImgWidth(trimmed)
  if (width === null) return null
  return { width }
}
