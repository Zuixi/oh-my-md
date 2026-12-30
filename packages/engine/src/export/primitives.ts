import {
  isValidSafeHtmlImgSize,
  type ImageParts,
  type SafeHtmlImgSize,
} from "../semantic/imageLayout"
import { safeExportHref, safeExportImageSrc } from "./sanitize"

export interface RichImageOptions {
  readonly resolveImageSrc?: (src: string) => string | Promise<string>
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

export function titleAttr(title: string | null): string {
  return title === null ? "" : ` title="${escapeHtml(title)}"`
}

export function anchorHtml(href: string, title: string | null, labelHtml: string): string {
  const safe = safeExportHref(href)
  if (safe === null) return `<span>${labelHtml || escapeHtml(href)}</span>`
  return `<a href="${escapeHtml(safe)}"${titleAttr(title)}>${labelHtml || escapeHtml(safe)}</a>`
}

function imageSizeAttrs(size: SafeHtmlImgSize | null): string {
  if (!size || !isValidSafeHtmlImgSize(size)) return ""
  const { width, height } = size
  if (typeof width === "number" && typeof height === "number") {
    return ` width="${width}" height="${height}" style="width: ${width}px; aspect-ratio: ${width} / ${height}; height: auto"`
  }
  if (typeof width === "number") return ` width="${width}"`
  if (typeof width === "string" && typeof height === "number") {
    return ` height="${height}" style="width: ${width}; height: ${height}px"`
  }
  if (typeof width === "string") return ` style="width: ${width}; height: auto"`
  if (typeof height === "number") return ` height="${height}" style="height: ${height}px"`
  return ""
}

export function imageHtml(parts: ImageParts): string {
  const safe = safeExportImageSrc(parts.src)
  if (safe === null) return escapeHtml(parts.alt)
  return `<img src="${escapeHtml(safe)}" alt="${escapeHtml(parts.alt)}"${titleAttr(parts.title)}${imageSizeAttrs(parts.size)}>`
}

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
