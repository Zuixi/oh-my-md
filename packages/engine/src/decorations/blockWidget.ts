import { EditorView, WidgetType } from "@codemirror/view"
import type { StateEffect } from "@codemirror/state"
import {
  deferBlockRender, dropPendingBlockRender, type PendingRender, withinRenderBudget,
} from "./renderBudget"
import { blockWidgetRange, registerBlockWidget, unregisterBlockWidget } from "./blockSelectionOverlay"
import { icon } from "./icons"
import { isInspectPointerEvent, mediaInspectHandler, trackInspectClick } from "./mediaInspect"

export interface BlockEmbed {
  quoteDepth: number
  listDepth: number
  quoteInList: boolean
}

export interface BlockSourceRange {
  readonly from: number
  readonly to: number
}

const EMPTY_EMBED: BlockEmbed = { quoteDepth: 0, listDepth: 0, quoteInList: false }
const EMBED_CLASS = /^omd-blockquote(-\d+)?$/

export function applyBlockEmbed(el: HTMLElement, embed: BlockEmbed): void {
  for (const cls of [...el.classList]) {
    if (cls === "omd-li" || cls === "omd-quote-in-li" || EMBED_CLASS.test(cls)) el.classList.remove(cls)
  }
  el.style.removeProperty("--omd-list-depth")
  if (embed.quoteDepth > 0) {
    el.classList.add("omd-blockquote", `omd-blockquote-${embed.quoteDepth}`)
  }
  if (embed.listDepth > 0) {
    el.classList.add(embed.quoteInList ? "omd-quote-in-li" : "omd-li")
    el.style.setProperty("--omd-list-depth", String(embed.listDepth))
  }
}

export { blockSelected } from "./blockSelection"

export abstract class BlockWidget extends WidgetType {
  private alive = true
  private pendingEntry: PendingRender | null = null
  protected currentDom: HTMLElement | undefined

  constructor(
    readonly src: string,
    readonly pos: number,
    readonly embed: BlockEmbed = EMPTY_EMBED,
  ) { super() }

  eq(other: BlockWidget) {
    return this.src === other.src
      && this.embed.quoteDepth === other.embed.quoteDepth
      && this.embed.listDepth === other.embed.listDepth
      && this.embed.quoteInList === other.embed.quoteInList
  }

  protected abstract get cssClass(): string
  protected renderPlaceholder(
    _el: HTMLElement,
    _view?: EditorView,
    _wrap?: HTMLElement,
  ): boolean | void {}
  protected renderErrorFallback(
    _el: HTMLElement,
    _error: unknown,
    _view?: EditorView,
    _wrap?: HTMLElement,
  ): boolean | void {}
  protected abstract renderInto(el: HTMLElement): boolean | void | Promise<boolean | void>
  protected clickPos(view: EditorView, _event: MouseEvent, wrap: HTMLElement): number {
    const range = blockWidgetRange(this, view, wrap)
    return range?.from ?? view.posAtDOM(wrap)
  }
  protected enterSourceOnClick(): boolean { return true }
  protected shouldEnterSource(_event: MouseEvent): boolean { return true }
  protected nativePointerInteraction(_event: MouseEvent): boolean { return false }
  protected showEditButton(): boolean { return true }
  protected editButtonEffects(): readonly StateEffect<unknown>[] { return [] }
  protected moveCaretIntoSource(view: EditorView, event: MouseEvent, wrap: HTMLElement): void {
    const pos = this.clickPos(view, event, wrap)
    view.dispatch({
      selection: { anchor: pos },
      effects: this.editButtonEffects(),
      scrollIntoView: true,
    })
    view.focus()
  }
  protected onWrapClick(view: EditorView, _wrap: HTMLElement, _event: MouseEvent): void { view.focus() }

  sourceOffsetAtPoint?(
    view: EditorView,
    dom: HTMLElement,
    blockRange: BlockSourceRange,
    clientX: number,
    clientY: number,
  ): number | null

  selectionRects?(
    view: EditorView,
    dom: HTMLElement,
    blockRange: BlockSourceRange,
    selRange: BlockSourceRange,
  ): DOMRect[]
  isActive(el?: HTMLElement) {
    if (!this.alive) return false
    if (el && this.currentDom && !this.currentDom.contains(el)) return false
    return true
  }

  protected activateDom(dom: HTMLElement): void {
    this.alive = true
    this.currentDom = dom
  }

  toDOM(view: EditorView) {
    const wrap = document.createElement("div")
    wrap.className = `omd-block ${this.cssClass}`
    applyBlockEmbed(wrap, this.embed)
    wrap.title = this.enterSourceOnClick() ? "Click to edit source" : ""
    wrap.addEventListener("mousedown", e => {
      if (e.button !== 0) return
      const targetEl = e.target instanceof Element
        ? e.target
        : e.target instanceof Node
          ? e.target.parentElement
          : null
      if (targetEl) {
        const onUnmodifiedFootnote = !e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey
          && targetEl.closest(".omd-footnote") !== null
        const onProtectedLink = targetEl.closest("a.omd-link") !== null
          && (e.ctrlKey || e.metaKey || Boolean(view?.state?.readOnly))
        if (onUnmodifiedFootnote || onProtectedLink) return
      }
      if (
        e.target instanceof HTMLImageElement
        && e.target.classList.contains("omd-image")
        && isInspectPointerEvent(e)
      ) {
        const handler = view.state?.facet(mediaInspectHandler) ?? null
        if (handler) {
          e.preventDefault()
          e.stopPropagation()
          const img = e.target
          trackInspectClick(e, () => {
            if (!img.isConnected || !wrap.isConnected || !view.dom?.isConnected) return
            handler({
              kind: "image",
              src: img.dataset.omdSrc || img.getAttribute("src") || "",
              resolvedSrc: img.src,
              alt: img.alt,
              title: img.title || null,
              editSource: view.state.readOnly ? undefined : () => {
                if (!wrap.isConnected || !view.dom?.isConnected) return
                const range = blockWidgetRange(this, view, wrap)
                const pos = range?.from ?? view.posAtDOM(wrap)
                view.dispatch({
                  selection: { anchor: pos },
                  effects: this.editButtonEffects(),
                  scrollIntoView: true,
                })
                view.focus()
              },
            })
          })
          return
        }
      }
      if (this.nativePointerInteraction(e)) return
      if (this.enterSourceOnClick() && !this.shouldEnterSource(e)) {
        e.preventDefault()
        view.focus()
        return
      }
      if (!this.enterSourceOnClick()) {
        e.preventDefault()
        this.onWrapClick(view, wrap, e)
        return
      }
      e.preventDefault()
      this.moveCaretIntoSource(view, e, wrap)
    })
    wrap.addEventListener("click", e => {
      const targetEl = e.target instanceof Element
        ? e.target
        : e.target instanceof Node
          ? e.target.parentElement
          : null
      if (targetEl?.closest("a.omd-link")) e.preventDefault()
    })

    if (this.showEditButton()) {
      const editBtn = document.createElement("button")
      editBtn.className = "omd-block-edit"
      editBtn.appendChild(icon("code"))
      editBtn.title = "View source"
      editBtn.setAttribute("aria-label", "View source")
      editBtn.tabIndex = -1
      editBtn.addEventListener("mousedown", e => {
        if (e.button !== 0) return
        e.preventDefault()
        e.stopPropagation()
        this.moveCaretIntoSource(view, e, wrap)
      })
      wrap.appendChild(editBtn)
    }

    const body = document.createElement("div")
    body.className = "omd-block-body"
    wrap.appendChild(body)
    this.activateDom(wrap)
    const renderedSynchronously = this.renderPlaceholder(body, view, wrap) === true
    if (renderedSynchronously) {
      registerBlockWidget(this, wrap, view)
      return wrap
    }

    const start = () => Promise.resolve()
      .then(() => {
        if (!this.isActive(body)) return false
        return this.renderInto(body)
      })
      .then(rendered => {
        if (rendered !== false && this.isActive(body)) {
          view.requestMeasure()
        }
      })
      .catch(err => {
        if (!this.isActive(body)) return
        if (this.renderErrorFallback(body, err, view, wrap) !== true) {
          body.classList.add("omd-block-error")
          body.replaceChildren(
            icon("triangle-alert"),
            document.createTextNode(` ${err instanceof Error ? err.message : err}\n\n${this.src}`),
          )
        }
        view.requestMeasure()
      })
    if (this.pendingEntry) {
      dropPendingBlockRender(this.pendingEntry)
      this.pendingEntry = null
    }
    if (withinRenderBudget(view, this.pos)) start()
    else {
      this.pendingEntry = { widget: this, view, pos: this.pos, start }
      deferBlockRender(this.pendingEntry)
    }
    registerBlockWidget(this, wrap, view)
    return wrap
  }

  ignoreEvent(event: Event) {
    return event.type === "mousedown" || event.type === "dblclick"
  }

  destroy(dom?: HTMLElement) {
    if (!dom || dom === this.currentDom) {
      this.alive = false
      this.currentDom = undefined
      unregisterBlockWidget(this)
      if (this.pendingEntry) {
        dropPendingBlockRender(this.pendingEntry)
        this.pendingEntry = null
      }
    }
  }
}
