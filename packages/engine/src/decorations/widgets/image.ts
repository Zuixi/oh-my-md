import { Annotation, Facet } from "@codemirror/state"
import { EditorView, WidgetType } from "@codemirror/view"
import { BoundedLru } from "../../cache/boundedLru"
import {
  sameSafeHtmlImgSize,
  type SafeHtmlImgSize,
} from "../../semantic/htmlImg"
import { isInspectPointerEvent, mediaInspectHandler, trackInspectClick } from "../mediaInspect"

export interface ImageDimensions {
  readonly width: number
  readonly height: number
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

/** Return cached natural dimensions for `resolvedSrc` without changing LRU order. */
export function peekCachedImageDimensions(resolvedSrc: string): ImageDimensions | undefined {
  if (!isCacheableImageKey(resolvedSrc)) return undefined
  return imageDimensionsCache.peek(resolvedSrc)?.dims
}

/**
 * Apply explicit HTML `<img>` width/height constraints (`px` or `%` width, `px` height).
 * Returns `true` when at least one explicit dimension was specified so callers preserve
 * the author's dimensions across `onload` instead of overwriting with `naturalWidth`/`Height`.
 */
export function applySafeHtmlImgSize(
  img: HTMLImageElement,
  size: SafeHtmlImgSize | null | undefined,
): boolean {
  const width = size?.width
  const height = size?.height
  if (width === undefined && height === undefined) return false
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

/**
 * Configure decode/lazy hints, explicit or cached aspect-ratio dimensions, and load/error
 * handlers before assigning `img.src` so synchronous or cached loads never miss
 * them and CM6 avoids late heightmap jumps.
 */
export function applyCachedImageAttributes(
  img: HTMLImageElement,
  resolvedSrc: string,
  onLoad?: () => void,
  onError?: () => void,
  size?: SafeHtmlImgSize | null,
): void {
  img.decoding = "async"
  img.loading = "lazy"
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

// 引擎不猜路径解析规则（http/data/相对路径/convertFileSrc 都是宿主的事），
// desktop 通过 facet 注入；缺省原样返回。
export const imageResolver = Facet.define<(src: string) => string, (src: string) => string>({
  combine: values => values[values.length - 1] ?? ((s: string) => s),
})

/** Marks a targeted `setImageResolver` transaction so live decorations invalidate in place instead of re-seeding. */
export const imageResolverReconfigure = Annotation.define<boolean>()

// 缺省文案保持原样（🖼 ${src}（加载失败）），以便现有 view 测试与回归不破。
// Desktop 通过 EngineOptions.imageBrokenLabel 注入本地化文案。
export const defaultBroken = (src: string) => `🖼 ${src}（加载失败）`

export const imageBrokenLabel = Facet.define<(src: string) => string, (src: string) => string>({
  combine: values => values[values.length - 1] ?? defaultBroken,
})

export class ImageWidget extends WidgetType {
  private currentDom: HTMLElement | null = null
  constructor(
    readonly src: string,
    readonly alt: string,
    readonly resolvedSrc: string,
    readonly title: string | null = null,
    readonly size: SafeHtmlImgSize | null = null,
  ) { super() }
  eq(other: ImageWidget) {
    return this.src === other.src &&
      this.alt === other.alt &&
      this.resolvedSrc === other.resolvedSrc &&
      this.title === other.title &&
      sameSafeHtmlImgSize(this.size, other.size)
  }
  toDOM(view: EditorView) {
    // Keep a stable wrapper as CodeMirror's tile.dom so onerror can swap the
    // inner <img> for a broken-image label without detaching the widget root.
    const wrap = document.createElement("span")
    wrap.className = "omd-image-wrap"
    const img = document.createElement("img")
    img.alt = this.alt
    if (this.title) img.title = this.title
    img.className = "omd-image"
    img.dataset.omdSrc = this.src
    wrap.appendChild(img)
    this.currentDom = wrap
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
          src: this.src,
          resolvedSrc: this.resolvedSrc,
          alt: this.alt,
          title: this.title,
          editSource,
        })
      })
    })
    applyCachedImageAttributes(
      img,
      this.resolvedSrc,
      () => {
        if (wrap !== this.currentDom || !wrap.isConnected) return
        if (typeof view?.requestMeasure === "function") view.requestMeasure()
      },
      () => {
        if (wrap !== this.currentDom || !wrap.isConnected) return
        const label = view.state.facet(imageBrokenLabel)(this.src)
        const span = Object.assign(document.createElement("span"), {
          className: "omd-image-broken", textContent: label,
        })
        img.replaceWith(span)
        // The broken label replaces an unsized <img>: re-measure where the swap happened.
        if (wrap.isConnected && typeof view?.requestMeasure === "function") view.requestMeasure()
      },
      this.size,
    )
    return wrap
  }
  destroy(dom: HTMLElement) {
    if (!dom || dom === this.currentDom) this.currentDom = null
  }
}
