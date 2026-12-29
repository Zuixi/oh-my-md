import type { StateEffect } from "@codemirror/state"
import { EditorView } from "@codemirror/view"
import type { CellParseOptions } from "../../parse/cell"
import { markdownSyntaxKey, type MarkdownSyntaxOptions } from "../../parse/syntaxOptions"
import { closeTableEdit, getTableEditSession } from "../../tables/directEdit"
import { tableCellAt, type TableCellData, type TableData } from "../../tables/model"
import { tableAt } from "../../tables/navigate"
import { revealTableSource } from "../../tables/sourceReveal"
import { registerBlockWidget, unregisterBlockWidget } from "../blockSelectionOverlay"
import { BlockWidget, applyBlockEmbed, type BlockEmbed, type BlockSourceRange } from "../blockWidget"
import { icon } from "../icons"
import { withinRenderBudget } from "../renderBudget"
import { estimateTableHeightPx } from "../widgetHeights"
import {
  renderCellSlot,
  renderTableCellContent,
  sameTableShape,
  tableEqualityKey,
  tableRowCellCollections,
  type ResolveSrc,
} from "./tableCell"
import {
  TABLE_INPUT_CLASS,
  TABLE_INPUT_EVENT_TYPES,
  activeTableInputControllerCountForTest,
  domOwner,
  hostDragHandles,
  ownTableDom,
  releaseTableDom,
  restoreTableCell,
  tableInputControllers,
  viewInputControllers,
  type ResolveReference,
  type TableWidgetHost,
} from "./tableDomRegistry"
import {
  activateTableCellInput,
  activeCellStart,
  createTableInputController,
} from "./tableInputController"
import {
  pressCaretOffset,
  renderedCellSourceOffset,
  renderedTableOffsetAtPoint,
  renderedTablePointerOffset,
  startTableSelectionDrag,
  tableCellSlotAt,
} from "./tableSelection"
import { renderedTableSelectionRects } from "./tableSelectionRects"

export { activeTableInputControllerCountForTest, renderTableCellContent, tableEqualityKey }
export type { ResolveReference, ResolveSrc }

export class TableWidget extends BlockWidget implements TableWidgetHost {
  readonly table: TableData
  readonly cellOptions: CellParseOptions
  private _view: EditorView | undefined
  private wrap: HTMLDivElement | undefined
  private equalityKeyCache: string | undefined

  constructor(
    src: string,
    pos: number,
    table: TableData,
    embed?: BlockEmbed,
    readonly resolveSrc?: ResolveSrc,
    readonly resolveReference?: ResolveReference,
    readonly markdownSyntax?: MarkdownSyntaxOptions,
  ) {
    super(src, pos, embed)
    this.table = table
    this.cellOptions = {
      pipeEscapes: "gfm-table",
      resolveReference,
      markdownSyntax,
    }
  }

  get view(): EditorView | undefined { return this._view }

  cellDataAt(row: number, column: number): TableCellData | null {
    return tableCellAt(this.table, row, column)
  }

  private get equalityKey(): string {
    return (this.equalityKeyCache ??= tableEqualityKey(this.table))
  }

  eq(other: TableWidget) {
    return super.eq(other)
      && this.equalityKey === other.equalityKey
      && this.resolveSrc === other.resolveSrc
      && this.resolveReference === other.resolveReference
      && markdownSyntaxKey(this.markdownSyntax) === markdownSyntaxKey(other.markdownSyntax)
  }

  override get estimatedHeight() {
    return estimateTableHeightPx(this.table)
  }

  protected override renderPlaceholder(el: HTMLElement, view: EditorView): boolean {
    if (view && !withinRenderBudget(view, this.pos)) return false
    try {
      this.renderInto(el)
    } catch (err) {
      el.classList.add("omd-block-error")
      el.replaceChildren(
        icon("triangle-alert"),
        document.createTextNode(` ${err instanceof Error ? err.message : err}\n\n${this.src}`),
      )
    }
    return true
  }

  override toDOM(view: EditorView) {
    this._view = view
    this.wrap = super.toDOM(view)
    ownTableDom(this, this.wrap)
    return this.wrap
  }

  override updateDOM(dom: HTMLElement, view: EditorView, prev: TableWidget): boolean {
    const before = prev.table
    const after = this.table
    if (!sameTableShape(before, after)) return false
    const body = findBlockBody(dom)
    const cells = tableRowCellCollections(body ?? dom)
    if (cells.length === 0) return false
    const referenceChanged = prev.resolveReference !== this.resolveReference
    const markdownSyntaxChanged = markdownSyntaxKey(prev.markdownSyntax) !== markdownSyntaxKey(this.markdownSyntax)
    const imageSrcChanged = prev.resolveSrc !== this.resolveSrc
    const hasImages = imageSrcChanged
      && (body ?? dom).querySelector("img.omd-image, .omd-image-broken") !== null
    const active = body ? tableInputControllers.get(body) : undefined
    const viewActive = viewInputControllers.get(view)
    this._view = view
    this.wrap = dom as HTMLDivElement
    this.activateDom(dom)
    ownTableDom(this, dom)

    const session = (active !== undefined || viewActive !== undefined) && view.state
      ? getTableEditSession(view.state)
      : null
    const sessionOnThisTable = session !== null
      && this.src === session.target.source
      && this.livePos() === session.target.tableFrom
    const keepInput = active !== undefined && sessionOnThisTable
      && session.target.row === active.row && session.target.column === active.column
    const moveInput = !keepInput && sessionOnThisTable && (active !== undefined || viewActive !== undefined)

    applyBlockEmbed(dom, this.embed)

    if (active && !keepInput) {
      active.destroy()
      const el = cells[active.row]?.[active.column]
      if (el) {
        renderCellSlot(el, this.cellDataAt(active.row, active.column), this.resolveSrc, this.cellOptions)
      }
    } else if (moveInput && viewActive && viewActive.host !== body) {
      viewActive.destroy()
      restoreTableCell(viewActive.host, viewActive.row, viewActive.column)
    }

    if (keepInput && active) {
      let painted = false
      if (session && !active.committing && !active.composing && !session.composing) {
        const stale = session.revision !== active.revision
        active.revision = session.revision
        const source = this.cellDataAt(active.row, active.column)?.source
        if (stale && source !== undefined && active.input.value !== source) {
          active.input.value = source
          active.paint()
          painted = true
        }
      }
      if (!painted && (referenceChanged || markdownSyntaxChanged || hasImages)) {
        active.paint()
      }
    }

    for (let r = 0; r < cells.length; r++) {
      const beforeRow = r === 0 ? before.header : before.rows[r - 1]
      const afterRow = r === 0 ? after.header : after.rows[r - 1]
      const rowEls = cells[r]
      for (let c = 0; c < rowEls.length; c++) {
        const el = rowEls[c]
        const keepCellInput = (keepInput && r === active.row && c === active.column)
          || (moveInput && session !== null && r === session.target.row && c === session.target.column)
        if (!keepCellInput) {
          const was = beforeRow?.cells[c] ?? null
          const now = afterRow?.cells[c] ?? null
          const cellNeedsImageRefresh = hasImages
            && el.querySelector("img.omd-image, .omd-image-broken") !== null
          if (referenceChanged || markdownSyntaxChanged || cellNeedsImageRefresh || was?.source !== now?.source) {
            renderCellSlot(el, now, this.resolveSrc, this.cellOptions)
          }
        }
        if (before.aligns[c] !== after.aligns[c]) {
          const align = after.aligns[c] ?? ""
          if (align) el.style.textAlign = align
          else el.style.removeProperty("text-align")
        }
      }
    }
    if (moveInput && body && session) {
      const targetEl = cells[session.target.row]?.[session.target.column]
      const targetCell = this.cellDataAt(session.target.row, session.target.column)
      if (targetEl && targetCell) {
        const moved = createTableInputController(
          view,
          body,
          targetEl,
          session.target.row,
          session.target.column,
          targetCell.source,
        )
        moved.revision = session.revision
        moved.focusAt()
      }
    }

    if (prev && prev !== this) unregisterBlockWidget(prev)
    registerBlockWidget(this, dom, view)
    return true
  }

  override destroy(dom?: HTMLElement) {
    const targetDom = dom ?? this.currentDom
    const host = targetDom ? findBlockBody(targetDom) : undefined
    const drag = host ? hostDragHandles.get(host) : undefined
    if (drag && !drag.dragging) drag.cancel()
    if (host) hostDragHandles.delete(host)
    if (host) tableInputControllers.get(host)?.destroy()
    if (dom) releaseTableDom(this, dom)
    if (!dom || dom === this.currentDom) {
      this._view = undefined
      this.wrap = undefined
    }
    super.destroy(dom)
  }

  override sourceOffsetAtPoint(
    _view: EditorView,
    dom: HTMLElement,
    blockRange: BlockSourceRange,
    clientX: number,
    clientY: number,
  ): number | null {
    const host = findBlockBody(dom) ?? dom
    const owner = domOwner.get(host) ?? this
    return renderedTableOffsetAtPoint(
      host,
      blockRange.from,
      (row, column) => tableCellAt(owner.table, row, column),
      clientX,
      clientY,
      owner.cellOptions,
    )
  }

  override selectionRects(
    _view: EditorView,
    dom: HTMLElement,
    blockRange: BlockSourceRange,
    selRange: BlockSourceRange,
  ): DOMRect[] {
    const host = findBlockBody(dom) ?? dom
    const owner = domOwner.get(host) ?? this
    return renderedTableSelectionRects(
      owner.table,
      dom,
      blockRange,
      selRange,
      owner.cellOptions,
    )
  }

  override ignoreEvent(event: Event) {
    if (TABLE_INPUT_EVENT_TYPES.has(event.type)) {
      const target = event.target
      const input = target instanceof Element ? target.closest(`.${TABLE_INPUT_CLASS}`) : null
      const host = input?.closest(".omd-block-body")
      if (input && host instanceof HTMLElement
        && tableInputControllers.get(host)?.input === input) return true
    }
    return super.ignoreEvent(event)
  }

  protected nativePointerInteraction(event: MouseEvent): boolean {
    const target = event.target
    if (!(target instanceof Element)) return false
    if (target.closest(`.${TABLE_INPUT_CLASS}`)) return true
    const slot = tableCellSlotAt(target)
    const host = slot?.element.closest<HTMLElement>(".omd-block-body")
    const owner = host ? domOwner.get(host) : undefined
    const view = owner?.view ?? this._view
    if (!slot || !host || !owner || !view) return false
    const table = tableAt(view.state, owner.livePos())
    const cell = table ? tableCellAt(owner.table, slot.row, slot.column) : null
    if (!table || !cell) return false
    event.preventDefault()
    const hostWrap = host.closest<HTMLElement>(".omd-table") ?? host
    const closeActiveInput = () => {
      const active = tableInputControllers.get(host)
      if (!active) return
      active.destroy()
      restoreTableCell(active.host, active.row, active.column)
    }
    const renderedOffset = (move: MouseEvent) => renderedTablePointerOffset(
      move,
      host,
      table,
      (row, column) => tableCellAt(owner.table, row, column),
      owner.cellOptions,
    )
    if (event.shiftKey) {
      const active = viewInputControllers.get(view)
      const activeStart = active ? activeCellStart(view.state, active.row, active.column) : null
      const anchor = active && activeStart !== null
        ? activeStart + (active.input.selectionStart ?? 0)
        : view.state.selection.main.anchor
      if (active) {
        active.destroy()
        restoreTableCell(active.host, active.row, active.column)
      }
      const head = table.from + cell.from
        + renderedCellSourceOffset(cell, slot.element, event.clientX, event.clientY, owner.cellOptions)
      view.dispatch({ selection: { anchor, head }, effects: [closeTableEdit()], scrollIntoView: false })
      view.focus()
      const drag = startTableSelectionDrag({
        view, event, anchor, initialHead: head, startImmediately: true,
        renderedOffset, promoteEffects: [], hostWrap,
      })
      if (drag) hostDragHandles.set(host, drag)
      else hostDragHandles.delete(host)
      return true
    }
    const controller = view.state.readOnly
      ? null
      : activateTableCellInput(
        view, host, slot.row, slot.column, table, event.clientX, event.clientY, undefined, event.detail,
      )
    const drag = startTableSelectionDrag({
      view,
      event,
      anchor: table.from + cell.from
        + pressCaretOffset(cell, slot.element, controller?.input ?? null, event, owner.cellOptions),
      renderedOffset,
      onPromote: closeActiveInput,
      promoteEffects: [closeTableEdit()],
      hostWrap,
    })
    if (drag) hostDragHandles.set(host, drag)
    else hostDragHandles.delete(host)
    if (view.state.readOnly) view.focus()
    return true
  }

  protected override showEditButton(): boolean {
    return false
  }

  protected override editButtonEffects(): readonly StateEffect<unknown>[] {
    return [revealTableSource.of(null), closeTableEdit()]
  }

  protected override enterSourceOnClick(): boolean {
    return false
  }

  protected get cssClass() { return "omd-table" }

  protected renderInto(el: HTMLElement) {
    const table = document.createElement("table")
    const thead = document.createElement("thead")
    const hr = document.createElement("tr")
    for (const [i, c] of this.table.header.cells.entries()) {
      const th = document.createElement("th")
      renderCellSlot(th, c ?? null, this.resolveSrc, this.cellOptions)
      if (this.table.aligns[i]) th.style.textAlign = this.table.aligns[i]
      hr.appendChild(th)
    }
    thead.appendChild(hr)
    table.appendChild(thead)
    const tbody = document.createElement("tbody")
    for (const row of this.table.rows) {
      const tr = document.createElement("tr")
      for (let i = 0; i < this.table.header.cells.length; i++) {
        const cell = row.cells[i]
        const td = document.createElement("td")
        renderCellSlot(td, cell ?? null, this.resolveSrc, this.cellOptions)
        if (this.table.aligns[i]) td.style.textAlign = this.table.aligns[i]
        tr.appendChild(td)
      }
      tbody.appendChild(tr)
    }
    table.appendChild(tbody)
    el.appendChild(table)
  }

  livePos(): number {
    if (this._view && this.wrap) {
      try { return this._view.posAtDOM(this.wrap) }
      catch { return this.pos }
    }
    return this.pos
  }
}

function findBlockBody(dom: HTMLElement): HTMLElement | undefined {
  for (let child = dom.firstElementChild; child; child = child.nextElementSibling) {
    if (child instanceof HTMLElement && child.classList.contains("omd-block-body")) return child
  }
  return dom.querySelector<HTMLElement>(".omd-block-body") ?? undefined
}
