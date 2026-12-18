import { convertFileSrc } from "@tauri-apps/api/core"
import { OMDASSET_TOKEN_EXPIRED, OMDASSET_TOKEN_STATUS_HEADER } from "./constants"
import {
  formatOmdAssetQuery,
  isPassthroughAssetUrl,
  resolveDocRelativePath,
} from "./workspace"

export { resolveDocRelativePath }

/** Per-image cap for inlining; the native HTML cap is 32 MiB. */
export const EXPORT_MAX_IMAGE_BYTES = 10 * 1024 * 1024
/**
 * Total raw image bytes embedded into one export document. Base64 expands by
 * ~4/3, so this leaves headroom under the native 32 MiB HTML cap for markup
 * and KaTeX CSS.
 */
export const EXPORT_MAX_TOTAL_IMAGE_BYTES = 16 * 1024 * 1024
/** A hung network mount must not hold the export (and its single-flight lock) forever. */
export const EXPORT_IMAGE_FETCH_TIMEOUT_MS = 15_000

export type ExportImageErrorCode =
  | "no-document-path"
  | "read-failed"
  | "not-image"
  | "too-large"
  | "total-too-large"
  | "timeout"
  | "cancelled"

/**
 * A tagged image failure the export pipeline can turn into an actionable,
 * localized message. The plain `message` stays readable for logs and tests;
 * `src` is the Markdown source as written, so the user is told *which* image
 * failed even after the path was resolved.
 */
export class ExportImageError extends Error {
  readonly code: ExportImageErrorCode
  readonly src: string

  constructor(code: ExportImageErrorCode, src: string) {
    super(imageErrorDetail(code, src))
    this.name = "ExportImageError"
    this.code = code
    this.src = src
  }
}

function imageErrorDetail(code: ExportImageErrorCode, src: string): string {
  switch (code) {
    case "no-document-path":
      return `cannot resolve a relative image without a saved document: ${src}`
    case "read-failed":
      return `failed to read image: ${src}`
    case "not-image":
      return `not an image: ${src}`
    case "too-large":
      return `image is too large to embed: ${src}`
    case "total-too-large":
      return `the document's images are too large to embed in one export: ${src}`
    case "timeout":
      return `timed out reading image: ${src}`
    case "cancelled":
      return `image export cancelled: ${src}`
  }
}

function blobToDataUrl(blob: Blob, src: string): Promise<string> {
  // ES2020 lib: Promise.withResolvers is not available in this compile target.
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(new ExportImageError("read-failed", src))
    reader.readAsDataURL(blob)
  })
}

/**
 * Export-only image resolver: local images become data URLs via the per-window
 * tokenized `omdasset` protocol so exported HTML/PDF/PNG artifacts are
 * self-contained without ever falling back to raw-path `asset:` URLs.
 */
export function makeExportImageResolver(
  getDocPath: () => string | null,
  signal?: AbortSignal,
  getAssetToken?: () => string | null | Promise<string | null>,
  refreshAssetToken?: () => Promise<string | null>,
) {
  const cache = new Map<string, Promise<string>>()
  let totalBytes = 0
  let tokenPromise: Promise<string | null> | null = null
  let refreshInFlight: Promise<string | null> | null = null

  const resolveToken = (): Promise<string | null> => {
    if (!getAssetToken) return Promise.resolve(null)
    tokenPromise ??= Promise.resolve()
      .then(() => getAssetToken())
      .then(
        value => (typeof value === "string" && value.length > 0 ? value : null),
        () => null,
      )
    return tokenPromise
  }

  const refreshEvictedToken = (failedToken: string): Promise<string | null> => {
    if (!refreshAssetToken) return Promise.resolve(null)
    refreshInFlight ??= Promise.resolve()
      .then(() => refreshAssetToken())
      .then(
        next => {
          const valid = typeof next === "string" && next.length > 0 ? next : null
          if (valid && valid !== failedToken) {
            tokenPromise = Promise.resolve(valid)
            return valid
          }
          return null
        },
        () => null,
      )
      .finally(() => {
        refreshInFlight = null
      })
    return refreshInFlight
  }

  return async (src: string): Promise<string> => {
    if (isPassthroughAssetUrl(src)) return src
    if (signal?.aborted) throw new ExportImageError("cancelled", src)
    const docPath = getDocPath()
    if (!docPath) {
      throw new ExportImageError("no-document-path", src)
    }
    const encodedSrc = formatOmdAssetQuery(src)
    if (!encodedSrc) {
      throw new ExportImageError("read-failed", src)
    }
    const token = await resolveToken()
    if (signal?.aborted) throw new ExportImageError("cancelled", src)
    if (!token) {
      throw new ExportImageError("read-failed", src)
    }
    const cacheKey = `${docPath}\0${encodedSrc}`
    const cached = cache.get(cacheKey)
    if (cached) return cached

    const pending = (async () => {
      if (signal?.aborted) throw new ExportImageError("cancelled", src)
      const controller = new AbortController()
      const abortFromCaller = (): void => controller.abort()
      signal?.addEventListener("abort", abortFromCaller, { once: true })
      const timer = setTimeout(
        () => controller.abort(),
        EXPORT_IMAGE_FETCH_TIMEOUT_MS,
      )
      let blob: Blob
      try {
        let response = await fetch(`${convertFileSrc(token, "omdasset")}?src=${encodedSrc}`, {
          signal: controller.signal,
        })
        if (
          response.status === 404
          && response.headers.get(OMDASSET_TOKEN_STATUS_HEADER) === OMDASSET_TOKEN_EXPIRED
          && refreshAssetToken
        ) {
          const refreshed = await refreshEvictedToken(token)
          if (refreshed) {
            response = await fetch(`${convertFileSrc(refreshed, "omdasset")}?src=${encodedSrc}`, {
              signal: controller.signal,
            })
          }
        }
        if (!response.ok) throw new ExportImageError("read-failed", src)
        blob = await response.blob()
      } catch (error) {
        if (error instanceof ExportImageError) throw error
        throw new ExportImageError(
          signal?.aborted
            ? "cancelled"
            : controller.signal.aborted
              ? "timeout"
              : "read-failed",
          src,
        )
      } finally {
        clearTimeout(timer)
        signal?.removeEventListener("abort", abortFromCaller)
      }
      if (signal?.aborted) throw new ExportImageError("cancelled", src)
      if (!blob.type.startsWith("image/")) {
        throw new ExportImageError("not-image", src)
      }
      if (blob.size > EXPORT_MAX_IMAGE_BYTES) {
        throw new ExportImageError("too-large", src)
      }
      totalBytes += blob.size
      if (totalBytes > EXPORT_MAX_TOTAL_IMAGE_BYTES) {
        throw new ExportImageError("total-too-large", src)
      }
      return await blobToDataUrl(blob, src)
    })()
    cache.set(cacheKey, pending)
    return pending
  }
}
