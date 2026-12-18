import type { EditorView } from "@codemirror/view"
import type { SafeHtmlImg } from "../../semantic/htmlImg"
import { BlockWidget, type BlockEmbed } from "../blockWidget"
import { estimateHtmlImageBlockHeightPx } from "../widgetHeights"
import {
  applyCachedImageAttributes,
  defaultBroken,
  imageBrokenLabel,
  peekCachedImageDimensions,
} from "./image"

/**
 * Block-level projection for a standalone CommonMark Type 7 `<img ...>` `HTMLBlock`.
 * Inherits `BlockWidget` `MediaLightbox` inspection on `.omd-image`, `</>` source reveal,
 * quote/list `BlockEmbed` styling, and full-cover `.omd-block-covered` selection overlays.
 */
export class HtmlImageBlockWidget extends BlockWidget {
  constructor(
    rawSrc: string,
    pos: number,
    readonly img: SafeHtmlImg,
    readonly resolvedSrc: string,
    embed?: BlockEmbed,
  ) {
    super(rawSrc, pos, embed)
  }

  protected get cssClass(): string {
    return "omd-html-image"
  }

  override get estimatedHeight(): number {
    return estimateHtmlImageBlockHeightPx(
      this.img.size,
      peekCachedImageDimensions(this.resolvedSrc),
    )
  }

  override eq(other: HtmlImageBlockWidget): boolean {
    return super.eq(other) && this.resolvedSrc === other.resolvedSrc
  }

  protected override renderPlaceholder(
    el: HTMLElement,
    view?: EditorView,
    wrap?: HTMLElement,
  ): boolean {
    const imgEl = document.createElement("img")
    imgEl.className = "omd-image"
    imgEl.alt = this.img.alt
    if (this.img.title !== null) imgEl.title = this.img.title
    imgEl.dataset.omdSrc = this.img.src
    applyCachedImageAttributes(
      imgEl,
      this.resolvedSrc,
      () => {
        if (!this.isActive(el) || (wrap && !wrap.isConnected)) return
        if (typeof view?.requestMeasure === "function") view.requestMeasure()
      },
      () => {
        if (!this.isActive(el) || (wrap && !wrap.isConnected)) return
        const label = view?.state
          ? view.state.facet(imageBrokenLabel)(this.img.src)
          : defaultBroken(this.img.src)
        const span = Object.assign(document.createElement("span"), {
          className: "omd-image-broken",
          textContent: label,
        })
        imgEl.replaceWith(span)
        if (typeof view?.requestMeasure === "function") view.requestMeasure()
      },
      this.img.size,
    )
    el.appendChild(imgEl)
    return true
  }

  protected renderInto(): void {}
}
