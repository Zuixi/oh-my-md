/**
 * Shared HTML output primitives for every export path. The document walkers
 * and the table helpers emit links and images only through `anchorHtml` /
 * `imageHtml`, so an unsafe href/src can never bypass the URL gate.
 */

import {
  MAX_HTML_IMG_DIMENSION_PX,
  type SafeHtmlImgSize,
} from "../semantic/htmlImg"
import { safeExportHref, safeExportImageSrc } from "./sanitize"

/** Host capabilities the rich image path needs (document and table cells). */
export interface RichImageOptions {
  /** Local image resolver; may return a promise (e.g. to read the file first). */
  readonly resolveImageSrc?: (src: string) => string | Promise<string>
  /** Called once per http(s) image so native hosts can warn before capture. */
  readonly onRemoteImage?: (src: string) => void
}

const REMOTE_IMAGE = /^https?:\/\//i

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
}

/** Optional `title` attribute: omitted for null, escaped otherwise. */
export function titleAttr(title: string | null): string {
  return title === null ? "" : ` title="${escapeHtml(title)}"`
}

/**
 * The single link emitter. A rejected href keeps its label as plain text
 * inside a `<span>` (no host text is trusted to be HTML).
 */
export function anchorHtml(href: string, title: string | null, labelHtml: string): string {
  const safe = safeExportHref(href)
  if (safe === null) return `<span>${labelHtml || escapeHtml(href)}</span>`
  return `<a href="${escapeHtml(safe)}"${titleAttr(title)}>${labelHtml || escapeHtml(safe)}</a>`
}

const PCT_WIDTH_RE = /^(?:[1-9]\d?|100)%$/

function imageSizeAttrs(size?: SafeHtmlImgSize | null): string {
  if (!size) return ""
  const w = size.width
  const h = size.height
  const pxWidth = typeof w === "number" && Number.isInteger(w) && w >= 1 && w <= MAX_HTML_IMG_DIMENSION_PX
    ? w
    : null
  const pctWidth = typeof w === "string" && PCT_WIDTH_RE.test(w) ? w : null
  const pxHeight = typeof h === "number" && Number.isInteger(h) && h >= 1 && h <= MAX_HTML_IMG_DIMENSION_PX
    ? h
    : null
  let attrs = ""
  if (pxWidth !== null) attrs += ` width="${pxWidth}"`
  if (pxHeight !== null) attrs += ` height="${pxHeight}"`
  if (pctWidth !== null && pxHeight !== null) {
    attrs += ` style="width: ${pctWidth}; height: ${pxHeight}px"`
  } else if (pctWidth !== null) {
    attrs += ` style="width: ${pctWidth}; height: auto"`
  } else if (pxHeight !== null) {
    attrs += ` style="height: ${pxHeight}px"`
  }
  return attrs
}

/** The single image emitter: an unsafe source degrades to the escaped alt text. */
export function imageHtml(
  src: string,
  alt: string,
  title: string | null,
  size?: SafeHtmlImgSize | null,
): string {
  const safe = safeExportImageSrc(src)
  if (safe === null) return escapeHtml(alt)
  return `<img src="${escapeHtml(safe)}" alt="${escapeHtml(alt)}"${titleAttr(title)}${imageSizeAttrs(size)}>`
}

/**
 * Rich export rewrites only local relative paths: remote http/https images are
 * never inlined. The source is validated *before* the host resolver runs, so
 * `javascript:`, `file:` or an SVG data URL never reaches the file reader;
 * `""` makes `imageHtml` degrade to the escaped alt text.
 */
export async function richImageSrc(src: string, opts: RichImageOptions): Promise<string> {
  const safe = safeExportImageSrc(src)
  if (safe === null) return ""
  if (REMOTE_IMAGE.test(safe)) {
    opts.onRemoteImage?.(safe)
    return safe
  }
  if (!opts.resolveImageSrc) return safe
  return (await opts.resolveImageSrc(safe)) ?? safe
}
