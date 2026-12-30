import type { EditorView } from "@codemirror/view"
import type { ImageAlign, SafeHtmlImgBlock } from "../../semantic/htmlImg"
import { BlockWidget, type BlockEmbed } from "../blockWidget"
import { estimateHtmlImageBlockItemsHeightPx } from "../widgetHeights"
import {
  defaultBroken,
  imageBrokenLabel,
  imageElement,
  peekCachedImageDimensions,
} from "./image"

export class HtmlImageBlockWidget extends BlockWidget {
  constructor(
    rawSrc: string,
    pos: number,
    readonly block: SafeHtmlImgBlock,
    readonly resolvedSrcs: readonly string[],
    readonly effectiveAlign: ImageAlign,
    embed?: BlockEmbed,
  ) {
    super(rawSrc, pos, embed)
  }

  protected get cssClass(): string {
    return this.effectiveAlign === "left"
      ? "omd-html-image"
      : `omd-html-image omd-image-line--${this.effectiveAlign}`
  }

  override get estimatedHeight(): number {
    return estimateHtmlImageBlockItemsHeightPx(
      this.block,
      this.resolvedSrcs,
      peekCachedImageDimensions,
    )
  }

  override eq(other: HtmlImageBlockWidget): boolean {
    return super.eq(other)
      && this.effectiveAlign === other.effectiveAlign
      && this.resolvedSrcs.length === other.resolvedSrcs.length
      && this.resolvedSrcs.every((src, i) => src === other.resolvedSrcs[i])
  }

  protected override renderPlaceholder(
    el: HTMLElement,
    view?: EditorView,
    wrap?: HTMLElement,
  ): boolean {
    for (let i = 0; i < this.block.items.length; i++) {
      const item = this.block.items[i]
      if (item.breakBefore) {
        el.appendChild(document.createElement("br"))
      }
      const resolvedSrc = this.resolvedSrcs[i] ?? item.parts.src
      const imgEl = imageElement(item.parts, {
        resolvedSrc,
        cached: true,
        loading: item.parts.loading,
        decoding: item.parts.decoding,
        onLoad: () => {
          if (!this.isActive(el) || (wrap && !wrap.isConnected)) return
          if (typeof view?.requestMeasure === "function") view.requestMeasure()
        },
        onError: () => {
          if (!this.isActive(el) || (wrap && !wrap.isConnected)) return
          const label = view?.state
            ? view.state.facet(imageBrokenLabel)(item.parts.src)
            : defaultBroken(item.parts.src)
          const span = Object.assign(document.createElement("span"), {
            className: "omd-image-broken",
            textContent: label,
          })
          imgEl.replaceWith(span)
          if (typeof view?.requestMeasure === "function") view.requestMeasure()
        },
      })
      imgEl.dataset.omdImageOffset = String(item.from)
      el.appendChild(imgEl)
    }
    return true
  }

  protected renderInto(): void {}
}
