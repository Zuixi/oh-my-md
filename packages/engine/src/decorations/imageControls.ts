import type { EditorState, Extension } from "@codemirror/state"
import { EditorView, ViewPlugin, type ViewUpdate } from "@codemirror/view"
import {
  inspectImageTarget,
  planImageEdit,
  type InspectedImageTarget,
} from "../format/imageEdit"
import { isLivePreview } from "../modes/livePreview"
import type { ImageAlign, SafeHtmlImgSize } from "../semantic/imageLayout"
import { bindDomEvents, ImageContextMenuController } from "./imageContextMenu"
import { imageAlignDefault } from "./widgets/image"

const MIN_IMAGE_RESIZE_PX = 32
const MIN_IMAGE_RESIZE_PERCENT = 5
const MAX_IMAGE_RESIZE_PERCENT = 100
const CENTER_DRAG_MULTIPLIER = 2
const TABLE_DOM_SELECTOR = ".omd-table, .omd-complex-table, table, td, th"

export function imageControls(): Extension {
  return imageControlsPlugin
}

type ResizeSide = "left" | "right"

interface ImageOverlayDom {
  readonly root: HTMLDivElement
  readonly left: HTMLDivElement
  readonly right: HTMLDivElement
  readonly badge: HTMLDivElement
}

interface ImageControlTarget extends InspectedImageTarget {
  readonly img: HTMLImageElement
  readonly effectiveAlign: ImageAlign
}

interface ImageDragSession {
  readonly img: HTMLImageElement
  readonly handleEl: HTMLDivElement
  readonly pointerId: number
  readonly pos: number
  readonly sign: 1 | -1
  readonly effectiveAlign: ImageAlign
  readonly isPercentMode: boolean
  readonly startX: number
  readonly startWidth: number
  readonly lineWidth: number
  readonly savedWidth: string
  readonly savedHeight: string
  readonly savedAspectRatio: string
  readonly cleanup: () => void
  pendingSize: SafeHtmlImgSize | null
  previewWidthCss: string
  badgeText: string
  moved: boolean
  rafId: number | null
}

class ImageControlsController {
  private overlay: ImageOverlayDom | null = null
  private hoveredImg: HTMLImageElement | null = null
  private drag: ImageDragSession | null = null
  private readonly menu: ImageContextMenuController
  private readonly cleanupView: () => void

  constructor(private readonly view: EditorView) {
    this.menu = new ImageContextMenuController(view)
    const onHover = (event: Event) => this.handlePointerHover(event as MouseEvent)
    const onLeave = () => {
      if (!this.drag) this.hideOverlay()
    }
    const onScroll = () => {
      if (this.drag) {
        if (this.drag.img.isConnected) {
          this.positionOverlayFor(this.drag.img)
        } else {
          this.endDrag(false)
          this.hideOverlay()
        }
        return
      }
      this.hideOverlay()
    }
    const onContextMenu = (event: Event) => this.handleContextMenu(event as MouseEvent)
    this.cleanupView = bindDomEvents([
      [view.scrollDOM, "mousemove", onHover],
      [view.scrollDOM, "mouseover", onHover],
      [view.scrollDOM, "mouseleave", onLeave],
      [view.scrollDOM, "scroll", onScroll, { passive: true }],
      [view.dom, "contextmenu", onContextMenu],
    ])
  }

  update(update: ViewUpdate): void {
    const modeChanged =
      update.startState.field(isLivePreview, false) !== update.state.field(isLivePreview, false)
    const alignChanged =
      update.startState.facet(imageAlignDefault) !== update.state.facet(imageAlignDefault)
    const invalidated = update.docChanged || update.state.readOnly || modeChanged || alignChanged
    if (this.menu.isOpen() && (invalidated || update.selectionSet)) this.menu.close(false)
    if (
      this.drag
      && (
        update.docChanged
        || update.state.readOnly
        || !isInteractiveLive(update.state)
        || !this.drag.img.isConnected
      )
    ) {
      this.endDrag(false)
      this.hideOverlay()
      return
    }
    if (!this.drag && (invalidated || update.geometryChanged)) this.hideOverlay()
  }

  destroy(): void {
    this.endDrag(false)
    this.menu.close(false)
    this.cleanupView()
    this.overlay?.root.remove()
    this.overlay = null
    this.hoveredImg = null
  }

  private ensureOverlay(): ImageOverlayDom {
    if (this.overlay) return this.overlay
    const root = document.createElement("div")
    root.className = "omd-image-overlay"
    root.hidden = true
    const left = this.createHandle("left")
    const right = this.createHandle("right")
    const badge = document.createElement("div")
    badge.className = "omd-image-size-badge"
    badge.hidden = true
    root.append(left, right, badge)
    this.view.scrollDOM.appendChild(root)
    this.overlay = { root, left, right, badge }
    return this.overlay
  }

  private createHandle(side: ResizeSide): HTMLDivElement {
    const handle = document.createElement("div")
    handle.className = `omd-image-resize-handle omd-image-resize-handle--${side}`
    handle.dataset.omdResize = side
    handle.hidden = true
    handle.addEventListener("mousedown", event => {
      if (event.button !== 0) return
      event.preventDefault()
      event.stopPropagation()
    })
    handle.addEventListener("pointerdown", event => this.startDrag(event, side, handle))
    return handle
  }

  private handlePointerHover(event: MouseEvent): void {
    if (this.drag || this.menu.isOpen()) return
    if (!isInteractiveLive(this.view.state)) {
      this.hideOverlay()
      return
    }
    const node = event.target
    if (this.overlay && node instanceof Node && this.overlay.root.contains(node)) {
      if (this.hoveredImg && !this.hoveredImg.isConnected) this.hideOverlay()
      return
    }
    if (node instanceof HTMLImageElement) {
      if (
        node === this.hoveredImg
        && this.overlay
        && !this.overlay.root.hidden
        && node.isConnected
      ) {
        return
      }
      const target = resolveImageControlTarget(this.view, node)
      if (target && target.canResize) {
        const ui = this.ensureOverlay()
        this.hoveredImg = target.img
        this.positionOverlayFor(target.img)
        ui.left.hidden = target.effectiveAlign === "left"
        ui.right.hidden = target.effectiveAlign === "right"
        ui.root.hidden = false
        return
      }
    }
    this.hideOverlay()
  }

  private hideOverlay(): void {
    if (!this.hoveredImg && (!this.overlay || this.overlay.root.hidden)) return
    this.hoveredImg = null
    if (!this.overlay) return
    this.overlay.root.hidden = true
    this.overlay.left.hidden = true
    this.overlay.right.hidden = true
    this.overlay.badge.hidden = true
  }

  private positionOverlayFor(img: HTMLImageElement): void {
    if (!this.overlay) return
    const imgRect = img.getBoundingClientRect()
    const scrollRect = this.view.scrollDOM.getBoundingClientRect()
    const { style } = this.overlay.root
    style.left = `${imgRect.left - scrollRect.left + this.view.scrollDOM.scrollLeft}px`
    style.top = `${imgRect.top - scrollRect.top + this.view.scrollDOM.scrollTop}px`
    style.width = `${imgRect.width}px`
    style.height = `${imgRect.height}px`
  }

  private startDrag(event: PointerEvent, side: ResizeSide, handleEl: HTMLDivElement): void {
    if (event.button !== 0 || !isInteractiveLive(this.view.state) || !this.hoveredImg) return
    const target = resolveImageControlTarget(this.view, this.hoveredImg)
    if (!target || !target.canResize) {
      this.hideOverlay()
      return
    }
    event.preventDefault()
    event.stopPropagation()
    this.menu.close(false)
    this.endDrag(false)

    const pointerId = event.pointerId
    trySetPointerCapture(handleEl, pointerId)

    const onMove = (e: Event) => {
      const pointerEvent = e as PointerEvent
      if (pointerEvent.pointerId !== pointerId) return
      this.handleDragMove(pointerEvent)
    }
    const onUp = (e: Event) => {
      const pointerEvent = e as PointerEvent
      if (pointerEvent.pointerId !== pointerId) return
      if (pointerEvent.button <= 0) this.endDrag(true)
    }
    const onCancel = (e: Event) => {
      const pointerEvent = e as PointerEvent
      if (pointerEvent.pointerId !== pointerId) return
      this.endDrag(false)
    }
    const onBlur = () => this.endDrag(false)
    const onKeyDown = (e: Event) => {
      const keyEvent = e as KeyboardEvent
      if (keyEvent.key !== "Escape") return
      keyEvent.preventDefault()
      keyEvent.stopPropagation()
      this.endDrag(false)
    }
    const { img } = target
    this.drag = {
      img,
      handleEl,
      pointerId,
      pos: target.pos,
      sign: side === "right" ? 1 : -1,
      effectiveAlign: target.effectiveAlign,
      isPercentMode: typeof target.currentSize?.width === "string",
      startX: event.clientX,
      startWidth: measureImageStartWidth(img),
      lineWidth: measureLineContentWidth(this.view, img),
      savedWidth: img.style.width,
      savedHeight: img.style.height,
      savedAspectRatio: img.style.aspectRatio,
      cleanup: bindDomEvents([
        [window, "pointermove", onMove],
        [window, "pointerup", onUp],
        [window, "pointercancel", onCancel],
        [window, "blur", onBlur],
        [window, "keydown", onKeyDown, true],
      ]),
      pendingSize: null,
      previewWidthCss: "",
      badgeText: "",
      moved: false,
      rafId: null,
    }
    this.overlay?.root.classList.add("is-dragging")
  }

  private handleDragMove(event: PointerEvent): void {
    const drag = this.drag
    if (!drag || event.pointerId !== drag.pointerId) return
    const mult = drag.effectiveAlign === "center" ? CENTER_DRAG_MULTIPLIER : 1
    const maxPx = Math.max(MIN_IMAGE_RESIZE_PX, Math.floor(drag.lineWidth))
    const raw = drag.startWidth + drag.sign * (event.clientX - drag.startX) * mult
    const clampedPx = Math.max(MIN_IMAGE_RESIZE_PX, Math.min(maxPx, raw))
    if (drag.isPercentMode || event.shiftKey) {
      const pct = Math.max(
        MIN_IMAGE_RESIZE_PERCENT,
        Math.min(MAX_IMAGE_RESIZE_PERCENT, Math.round((clampedPx / maxPx) * 100)),
      )
      drag.previewWidthCss = `${pct}%`
      drag.badgeText = `${pct}%`
      drag.pendingSize = { width: `${pct}%` }
    } else {
      const px = Math.round(clampedPx)
      drag.previewWidthCss = `${px}px`
      drag.badgeText = `${px}px`
      drag.pendingSize = { width: px }
    }
    drag.moved = true
    if (drag.rafId !== null) return
    if (typeof requestAnimationFrame !== "function") {
      this.applyDragFrame()
      return
    }
    drag.rafId = requestAnimationFrame(() => {
      if (this.drag !== drag) return
      drag.rafId = null
      this.applyDragFrame()
    })
  }

  private applyDragFrame(): void {
    const drag = this.drag
    if (!drag || !drag.moved) return
    drag.img.style.width = drag.previewWidthCss
    drag.img.style.height = "auto"
    drag.img.style.aspectRatio = ""
    this.positionOverlayFor(drag.img)
    if (this.overlay) {
      this.overlay.badge.textContent = drag.badgeText
      this.overlay.badge.hidden = false
    }
  }

  private endDrag(commit: boolean): void {
    const drag = this.drag
    if (!drag) return
    if (drag.rafId !== null && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(drag.rafId)
    }
    tryReleasePointerCapture(drag.handleEl, drag.pointerId)
    drag.cleanup()
    this.drag = null
    if (this.overlay) {
      this.overlay.root.classList.remove("is-dragging")
      this.overlay.badge.hidden = true
    }
    if (commit && drag.moved && drag.pendingSize && isInteractiveLive(this.view.state)) {
      const spec = planImageEdit(this.view.state, drag.pos, { size: drag.pendingSize })
      if (spec) {
        this.view.dispatch(spec)
        return
      }
    }
    drag.img.style.width = drag.savedWidth
    drag.img.style.height = drag.savedHeight
    drag.img.style.aspectRatio = drag.savedAspectRatio
    if (drag.img.isConnected) this.positionOverlayFor(drag.img)
  }

  private handleContextMenu(event: MouseEvent): void {
    if (this.drag) this.endDrag(false)
    const img = !event.defaultPrevented && event.target instanceof HTMLImageElement ? event.target : null
    const target = img ? resolveImageControlTarget(this.view, img) : null
    if (!target) {
      this.menu.close(false)
      return
    }
    event.preventDefault()
    event.stopPropagation()
    this.hideOverlay()
    this.menu.open(target, event.clientX, event.clientY)
  }
}

const imageControlsPlugin = ViewPlugin.fromClass(ImageControlsController)

function isInteractiveLive(state: EditorState): boolean {
  return (state.field(isLivePreview, false) ?? false) && !state.readOnly
}

function resolveImageControlTarget(view: EditorView, img: HTMLImageElement): ImageControlTarget | null {
  if (!isInteractiveLive(view.state)) return null
  if (!img.matches("img.omd-image") || img.closest(".cm-editor") !== view.dom) return null
  if (img.closest(TABLE_DOM_SELECTOR) !== null) return null

  const pos = resolveImageSourcePos(view, img)
  if (pos === null) return null
  const inspected = inspectImageTarget(view.state, pos)
  if (!inspected) return null

  const effectiveAlign: ImageAlign = inspected.canAlign
    ? (inspected.explicitAlign ?? view.state.facet(imageAlignDefault))
    : "left"
  return {
    ...inspected,
    img,
    effectiveAlign,
  }
}

function resolveImageSourcePos(view: EditorView, img: HTMLImageElement): number | null {
  const blockRoot = img.closest<HTMLElement>(".omd-block.omd-html-image")
  if (blockRoot) {
    const basePos = safePosAtDOM(view, blockRoot)
    return basePos === null ? null : basePos + (Number.parseInt(img.dataset.omdImageOffset ?? "0", 10) || 0)
  }
  const inlineRoot = img.closest<HTMLElement>(".omd-image-wrap")
  return inlineRoot ? safePosAtDOM(view, inlineRoot) : null
}

function safePosAtDOM(view: EditorView, dom: HTMLElement): number | null {
  if (!dom.isConnected || !view.dom.contains(dom)) return null
  try {
    return view.posAtDOM(dom)
  } catch (error) {
    if (error instanceof Error) return null
    throw error
  }
}

function trySetPointerCapture(el: HTMLElement, pointerId: number): boolean {
  if (typeof el.setPointerCapture !== "function") return false
  try {
    el.setPointerCapture(pointerId)
    return true
  } catch {
    return false
  }
}

function tryReleasePointerCapture(el: HTMLElement, pointerId: number): boolean {
  if (typeof el.releasePointerCapture !== "function") return false
  try {
    if (typeof el.hasPointerCapture === "function" && !el.hasPointerCapture(pointerId)) {
      return false
    }
    el.releasePointerCapture(pointerId)
    return true
  } catch {
    return false
  }
}

function measureImageStartWidth(img: HTMLImageElement): number {
  return img.getBoundingClientRect().width || img.offsetWidth || img.width || MIN_IMAGE_RESIZE_PX
}

function measureContainerContentWidth(el: HTMLElement | null): number {
  if (!el) return 0
  const rect = el.getBoundingClientRect()
  if (rect.width <= 0) return 0
  const style = window.getComputedStyle(el)
  const pad = (Number.parseFloat(style.paddingLeft) || 0) + (Number.parseFloat(style.paddingRight) || 0)
  return Math.max(0, rect.width - pad)
}

function measureLineContentWidth(view: EditorView, img: HTMLImageElement): number {
  return measureContainerContentWidth(img.closest<HTMLElement>(".omd-block-body, .cm-line"))
    || measureContainerContentWidth(view.contentDOM)
    || MIN_IMAGE_RESIZE_PX
}
