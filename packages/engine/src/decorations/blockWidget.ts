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

/**
 * 引用/列表嵌入：把嵌入类与列表深度写到元素上（块 widget 与代码 chrome 共用一份，
 * 不再各自复制一套类名拼接）。列表深度是语义值 —— 一个稳定类 + `--omd-list-depth`
 * 行内自定义属性，视觉换算（padding/引用条位置）归 desktop CSS。
 *
 * 同步而非叠加：块 widget 的 DOM 会被 CM pass-1 复用（eq 失败 → updateDOM），旧 DOM
 * 上还留着上一层的 `omd-li` / `omd-quote-in-li` / 引用类和深度属性。先清空嵌入自己的
 * 状态再写入当前值，否则深度会停在旧值、`omd-li` 与 `omd-quote-in-li` 会并存。
 * 只碰嵌入自己的类：`omd-block` / `omd-table` / `omd-math` / `omd-code` / `omd-code-header`
 * 属于 widget 本体，删不得。
 */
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

// 光标/选区与 [from, to] 重叠（含边界）且**未完整包含**→ 块处于编辑态（显示源码）。
// 完整包含（sel.from <= from && sel.to >= to，Cmd+A / 跨块拖选 / Shift+↓ 跨块）
// 保持渲染 + omd-block-covered 选中态覆盖（Typora 语义：选区是视觉的，光标才是编辑）。
// 边界算块内（root cause C）：敲完 closing fence 光标恰停在 node.to，
// 若算块外，widget 会在打字中途吞掉整块、光标被卡死在边界。
// 光标彻底离开块后才渲染 widget（Typora 行为）。
export { blockSelected } from "./blockSelection"

// 统一块 widget 生命周期：创建(src) → toDOM/renderInto(可异步)
// → eq 按 src/embed 比较（文本和嵌套位置均未变时不重渲染） → 点击任意处把光标放进
// 块内 → 装饰重建、widget 消失（销毁态由 CM 回收）。渲染失败显示错误+原文。
export abstract class BlockWidget extends WidgetType {
  private alive = true
  private pendingEntry: PendingRender | null = null
  /**
   * 本实例当前挂载的 DOM（toDOM 的产物）。异步渲染写回前用它判断"这块 DOM 还归我吗"。
   * 存在的理由：`alive` 记的是**实例**生命期，而 CM/装饰重建产生的是 **tile** 级事件 ——
   * 同一个实例会被重新 toDOM 到新 tile 上，并可能乱序收到旧 tile 的 destroy()
   * （实测时序：toDOM#1 → toDOM#2 → destroy(#1)）；只按 alive 判断会让新 DOM 永远
   * 停在同步占位（引用内代码块在文档首块时丢失 Shiki 高亮，见 docs/memory/gotchas-engine.md）。
   */
  protected currentDom: HTMLElement | undefined

  constructor(
    readonly src: string,
    readonly pos: number,
    readonly embed: BlockEmbed = EMPTY_EMBED,
  ) { super() }

  eq(other: BlockWidget) {
    // pos 不参与相等性：click handler 使用实时 DOM 边界或坐标定位，
    // 此处只需 src/embed 相同即可复用 DOM，避免在块前插入文字（pos 变但内容不变）时
    // 触发不必要的 Shiki/KaTeX/Mermaid 重渲。ImageWidget 同样不含 pos in eq。
    return this.src === other.src
      && this.embed.quoteDepth === other.embed.quoteDepth
      && this.embed.listDepth === other.embed.listDepth
      && this.embed.quoteInList === other.embed.quoteInList
  }

  protected abstract get cssClass(): string
  /**
   * Synchronous placeholder installed before CM's first layout measure.
   * Return `true` when the widget has already painted its final DOM synchronously
   * (e.g. LRU cache hit or empty state) so `BlockWidget` skips the async
   * `renderInto` + `requestMeasure` cycle.
   */
  protected renderPlaceholder(
    _el: HTMLElement,
    _view?: EditorView,
    _wrap?: HTMLElement,
  ): boolean | void {}
  /**
   * Optional custom error renderer. Return `true` to replace the generic
   * `.omd-block-error` text fallback; `BlockWidget` still handles layout measure.
   */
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
  /** Live 预览代码块保持渲染以便复制；其它块仍单击进源码编辑。 */
  protected enterSourceOnClick(): boolean { return true }
  /** 点击是否应该让光标进入源码。默认 true；表格只在 td/th 上返回 true。 */
  protected shouldEnterSource(_event: MouseEvent): boolean { return true }
  protected nativePointerInteraction(_event: MouseEvent): boolean { return false }
  /** 编辑按钮（以及不走单元格会话的 wrap 点击）随选区一起派发的 effects。 */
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
  /** 点击不进源码的块（代码块、数学弹窗）由此钩子接管后续交互；默认保持聚焦编辑器。 */
  protected onWrapClick(view: EditorView, _wrap: HTMLElement, _event: MouseEvent): void { view.focus() }

  /**
   * Optional rendered-selection contract: map a viewport pointer position inside this
   * widget's mounted DOM onto an absolute document source offset, or `null` when the
   * pointer is not over a selectable slot of this widget.
   */
  sourceOffsetAtPoint?(
    view: EditorView,
    dom: HTMLElement,
    blockRange: BlockSourceRange,
    clientX: number,
    clientY: number,
  ): number | null

  /**
   * Optional rendered-selection contract: project a partial document selection range
   * intersecting `blockRange` into viewport-space rectangles clipped to any inner scroll
   * container. Fully covered blocks are painted by `.omd-block-covered` instead.
   */
  selectionRects?(
    view: EditorView,
    dom: HTMLElement,
    blockRange: BlockSourceRange,
    selRange: BlockSourceRange,
  ): DOMRect[]
  // public：renderBudget 的 flush 需要检查挂起块是否已被销毁。
  isActive(el?: HTMLElement) {
    if (!this.alive) return false
    if (el && this.currentDom && !this.currentDom.contains(el)) return false
    return true
  }

  /**
   * 登记本实例当前 DOM 并重新激活：**每个 toDOM 都必须调用**。同一个实例被重新挂到
   * 新 tile 上是正常路径（装饰重建会复用同一 Decoration/实例），toDOM 即"重新激活"。
   */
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
        // 误触点（边框/padding/工具栏空隙）：既不进源码，也不把事件交给 CM。
        // 但焦点仍要进编辑器：D3 只禁止"翻源码"，未聚焦时点这块 padding 不该整个失效。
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

    const editBtn = document.createElement("button")
    editBtn.className = "omd-block-edit"
    // 语义反转：`</>`（code 图标）= 显式看源码；铅笔保留给未来的“就地编辑”
    // 入口（math popup 模式），避免再出现“铅笔=翻源码”的方向歧义。
    editBtn.appendChild(icon("code"))
    editBtn.title = "View source"
    editBtn.setAttribute("aria-label", "View source")
    editBtn.tabIndex = -1
    // `</>` 按钮是显式的“进源码”控件：自带处理器（不依赖冒泡到 wrap）。
    // wrap 点击不进源码的块分两类：代码块/数学弹窗（enterSourceOnClick=false，
    // 点击交给 onWrapClick），以及表格这类按目标门控的块（enterSourceOnClick=true
    // 但 shouldEnterSource 只对 td/th 点头）。两类都能经这个按钮显式进入源码。
    editBtn.addEventListener("mousedown", e => {
      if (e.button !== 0) return
      e.preventDefault()
      e.stopPropagation()
      this.moveCaretIntoSource(view, e, wrap)
    })
    wrap.appendChild(editBtn)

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
    // Drop any stale deferred render left from an earlier tile before creating the new one.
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

  // mousedown 由 widget 自己处理（进编辑态）；dblclick 也屏蔽，防止 widget DOM 上
  // 的双击冒泡给 CM 产生跨 replace 装饰的异常选区；其余事件交给 CM。
  ignoreEvent(event: Event) {
    return event.type === "mousedown" || event.type === "dblclick"
  }

  destroy(dom?: HTMLElement) {
    // Tile-scoped event, not instance-scoped: only retire the instance, its
    // overlay registration, and its pending render when the active tile is
    // discarded. An out-of-order destroy(#1) after toDOM#2 must leave tile #2
    // untouched. Calling destroy() without a dom retires the instance unconditionally.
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
