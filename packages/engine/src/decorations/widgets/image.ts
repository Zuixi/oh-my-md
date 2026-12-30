import { Annotation, Facet } from "@codemirror/state"
import { EditorView, WidgetType } from "@codemirror/view"
import { BoundedLru } from "../../cache/boundedLru"
import type {
  SafeHtmlImgDecoding,
  SafeHtmlImgLoading,
} from "../../semantic/htmlImg"
import {
  sameImageParts,
  type ImageAlignDefault,
  type ImageParts,
  type SafeHtmlImgSize,
} from "../../semantic/imageLayout"
import { isInspectPointerEvent, mediaInspectHandler, trackInspectClick } from "../mediaInspect"

export interface ImageDimensions {
  readonly width: number
  readonly height: number
}

export interface ImageElementOptions {
  readonly resolvedSrc: string
  readonly cached?: boolean
  readonly onLoad?: () => void
  readonly onError?: () => void
  readonly loading?: SafeHtmlImgLoading | null
  readonly decoding?: SafeHtmlImgDecoding | null
}

const IMAGE_DIMS_CACHE_MAX_ENTRIES = 512
export const MAX_IMAGE_CACHE_KEY_CHARS = 2048
const IMAGE_DIMS_CACHE_MAX_BYTES = 256 * 1024
const IMAGE_ENTRY_FIXED_BYTES = 64
const DATA_URI_RE = /^\s*data:/i

interface CachedImageDimensionsEntry {
  readonly dims: ImageDimensions
  readonly bytes: number
}

const imageDimensionsCache = new BoundedLru<string, CachedImageDimensionsEntry>({
  maxEntries: IMAGE_DIMS_CACHE_MAX_ENTRIES,
  maxSize: IMAGE_DIMS_CACHE_MAX_BYTES,
  sizeOf: entry => entry.bytes,
})

function isCacheableImageKey(resolvedSrc: string): boolean {
  return resolvedSrc.length > 0
    && resolvedSrc.length <= MAX_IMAGE_CACHE_KEY_CHARS
    && !DATA_URI_RE.test(resolvedSrc)
}

export function clearImageDimensionsCacheForTest(): void {
  imageDimensionsCache.clear()
}

export function peekCachedImageDimensions(resolvedSrc: string): ImageDimensions | undefined {
  if (!isCacheableImageKey(resolvedSrc)) return undefined
  return imageDimensionsCache.peek(resolvedSrc)?.dims
}

function applySafeHtmlImgSize(
  img: HTMLImageElement,
  size: SafeHtmlImgSize | null | undefined,
): boolean {
  const width = size?.width
  const height = size?.height
  if (width === undefined && height === undefined) return false
  if (typeof width === "number" && typeof height === "number") {
    img.width = width
    img.height = height
    img.style.width = `${width}px`
    img.style.aspectRatio = `${width} / ${height}`
    img.style.height = "auto"
    return true
  }
  if (typeof width === "string") {
    img.style.width = width
  } else if (typeof width === "number") {
    img.width = width
    img.style.width = `${width}px`
  }
  if (typeof height === "number") {
    img.height = height
    img.style.height = `${height}px`
  } else {
    img.style.height = "auto"
  }
  return true
}

function configureCachedImage(
  img: HTMLImageElement,
  resolvedSrc: string,
  size: SafeHtmlImgSize | null | undefined,
  onLoad?: () => void,
  onError?: () => void,
  loading?: SafeHtmlImgLoading | null,
  decoding?: SafeHtmlImgDecoding | null,
): void {
  img.decoding = decoding ?? "async"
  img.loading = loading ?? "lazy"
  const hasExplicitSize = applySafeHtmlImgSize(img, size)
  const cacheable = isCacheableImageKey(resolvedSrc)
  const cachedDims = !hasExplicitSize && cacheable
    ? imageDimensionsCache.get(resolvedSrc)?.dims
    : undefined
  if (cachedDims) {
    img.width = cachedDims.width
    img.height = cachedDims.height
  }
  img.onload = () => {
    if (img.naturalWidth > 0 && img.naturalHeight > 0) {
      if (!hasExplicitSize) {
        if (img.width !== img.naturalWidth) img.width = img.naturalWidth
        if (img.height !== img.naturalHeight) img.height = img.naturalHeight
      }
      if (cacheable) {
        imageDimensionsCache.set(resolvedSrc, {
          dims: { width: img.naturalWidth, height: img.naturalHeight },
          bytes: resolvedSrc.length * 2 + IMAGE_ENTRY_FIXED_BYTES,
        })
      }
    }
    onLoad?.()
  }
  img.onerror = () => {
    onError?.()
  }
  img.src = resolvedSrc
}

export function imageElement(
  parts: ImageParts,
  options: ImageElementOptions,
): HTMLImageElement {
  const img = document.createElement("img")
  img.className = "omd-image"
  img.alt = parts.alt
  if (parts.title) img.title = parts.title
  img.dataset.omdSrc = parts.src
  if (options.cached) {
    configureCachedImage(
      img,
      options.resolvedSrc,
      parts.size,
      options.onLoad,
      options.onError,
      options.loading,
      options.decoding,
    )
    return img
  }
  applySafeHtmlImgSize(img, parts.size)
  img.src = options.resolvedSrc
  return img
}

export const imageResolver = Facet.define<(src: string) => string, (src: string) => string>({
  combine: values => values[values.length - 1] ?? ((s: string) => s),
})

export const imageAlignDefault = Facet.define<ImageAlignDefault, ImageAlignDefault>({
  combine: values => values[values.length - 1] ?? "left",
})

export const imageResolverReconfigure = Annotation.define<boolean>()

export const defaultBroken = (src: string) => `🖼 ${src}（加载失败）`

export const imageBrokenLabel = Facet.define<(src: string) => string, (src: string) => string>({
  combine: values => values[values.length - 1] ?? defaultBroken,
})

export class ImageWidget extends WidgetType {
  private currentDom: HTMLElement | null = null
  constructor(
    readonly parts: ImageParts,
    readonly resolvedSrc: string,
    readonly htmlLoading: SafeHtmlImgLoading | null = null,
    readonly htmlDecoding: SafeHtmlImgDecoding | null = null,
  ) { super() }
  eq(other: ImageWidget) {
    return sameImageParts(this.parts, other.parts)
      && this.resolvedSrc === other.resolvedSrc
      && this.htmlLoading === other.htmlLoading
      && this.htmlDecoding === other.htmlDecoding
  }
  toDOM(view: EditorView) {
    const wrap = document.createElement("span")
    wrap.className = "omd-image-wrap"
    this.currentDom = wrap
    const img = imageElement(this.parts, {
      resolvedSrc: this.resolvedSrc,
      cached: true,
      loading: this.htmlLoading,
      decoding: this.htmlDecoding,
      onLoad: () => {
        if (wrap !== this.currentDom || !wrap.isConnected) return
        if (typeof view?.requestMeasure === "function") view.requestMeasure()
      },
      onError: () => {
        if (wrap !== this.currentDom || !wrap.isConnected) return
        const label = view.state.facet(imageBrokenLabel)(this.parts.src)
        const span = Object.assign(document.createElement("span"), {
          className: "omd-image-broken",
          textContent: label,
        })
        img.replaceWith(span)
        if (wrap.isConnected && typeof view?.requestMeasure === "function") view.requestMeasure()
      },
    })
    wrap.appendChild(img)
    img.addEventListener("mousedown", event => {
      if (!isInspectPointerEvent(event)) return
      const handler = view.state?.facet(mediaInspectHandler) ?? null
      if (!handler) return
      event.preventDefault()
      event.stopPropagation()
      trackInspectClick(event, () => {
        if (!wrap.isConnected || !view.dom?.isConnected) return
        const editSource = view.state.readOnly ? undefined : () => {
          if (!wrap.isConnected || !view.dom?.isConnected) return
          const pos = view.posAtDOM(wrap)
          view.dispatch({ selection: { anchor: pos }, scrollIntoView: true })
          view.focus()
        }
        handler({
          kind: "image",
          src: this.parts.src,
          resolvedSrc: this.resolvedSrc,
          alt: this.parts.alt,
          title: this.parts.title,
          editSource,
        })
      })
    })
    return wrap
  }
  destroy(dom: HTMLElement) {
    if (!dom || dom === this.currentDom) this.currentDom = null
  }
}
