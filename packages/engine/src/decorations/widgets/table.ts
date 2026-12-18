import { Facet, type StateEffect } from "@codemirror/state"
import { EditorView } from "@codemirror/view"
import { closeTableEdit, getTableEditSession } from "../../tables/directEdit"
import type { TableCellData, TableData } from "../../tables/model"
import { tableAt } from "../../tables/navigate"
import { revealTableSource } from "../../tables/sourceReveal"
import { BlockWidget, applyBlockEmbed, type BlockEmbed, type BlockSourceRange } from "../blockWidget"
import { registerBlockWidget, unregisterBlockWidget } from "../blockSelectionOverlay"
import { icon } from "../icons"
import { withinRenderBudget } from "../renderBudget"
import { estimateTableHeightPx } from "../widgetHeights"
import {
  renderCellSlot,
  renderTableCellContent,
  sameTableShape,
  tableCellAt,
  tableEqualityKey,
  tableRowCellCollections,
  type ResolveSrc,
} from "./tableCell"
import { bindRenderedTableCellOpener } from "./tableCaretFollower"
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
import { buildTableToolbar, syncTableToolbar } from "./tableToolbar"

export { activeTableInputControllerCountForTest, renderTableCellContent, tableEqualityKey }
export type { ResolveReference, ResolveSrc }

const TABLE_EDITING_CLASS = "omd-table-editing"

function syncTableEditingClass(wrap: HTMLElement | null | undefined, host?: HTMLElement | null): void {
  if (!wrap) return
  const body = host ?? findBlockBody(wrap)
  wrap.classList.toggle(TABLE_EDITING_CLASS, Boolean(body && tableInputControllers.has(body)))
}

export const tableDirectEditEnabled = Facet.define<boolean, boolean>({
  combine: values => values.some(Boolean),
})

/**
 * Rendered GFM table widget in Live Preview: supports in-cell direct editing,
 * source-backed rendered text selection, and explicit `</>` source reveal.
 */
export class TableWidget extends BlockWidget implements TableWidgetHost {
  readonly table: TableData
  private _view: EditorView | undefined
  private wrap: HTMLDivElement | undefined
  /** Toolbar target row/col (slot order: 0 = header, 1 = first data row). */
  private row = 0
  private col = 0
  /** True after pointer hover or cell focus established a target slot. */
  private hovered = false
  private equalityKeyCache: string | undefined

  constructor(
    src: string,
    pos: number,
    table: TableData,
    embed?: BlockEmbed,
    readonly resolveSrc?: ResolveSrc,
    readonly directEdit = false,
    readonly resolveReference?: ResolveReference,
  ) {
    super(src, pos, embed)
    this.table = table
  }

  get view(): EditorView | undefined { return this._view }
  get targetRow(): number { return this.row }
  get targetCol(): number { return this.col }

  cellDataAt(row: number, column: number): TableCellData | null {
    return tableCellAt(this.table, row, column)
  }

  private get equalityKey(): string {
    return (this.equalityKeyCache ??= tableEqualityKey(this.table))
  }

  eq(other: TableWidget) {
    // Both `resolveSrc` and `resolveReference` can change without modifying `src`.
    return super.eq(other)
      && this.equalityKey === other.equalityKey
      && this.resolveSrc === other.resolveSrc
      && this.resolveReference === other.resolveReference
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
    const wrap = this.wrap
    const sync = () => syncTableEditingClass(wrap)
    wrap.addEventListener("focusin", sync)
    wrap.addEventListener("focusout", sync)
    wrap.addEventListener("keydown", sync)
    return wrap
  }

  // Pass-1 in-place patch when `eq()` fails with unchanged table shape: reclaim DOM
  // ownership for the new widget instance and patch only changed cells without rebuilding.
  override updateDOM(dom: HTMLElement, view: EditorView, prev: TableWidget): boolean {
    const before = prev.table
    const after = this.table
    if (!sameTableShape(before, after)) return false
    const body = findBlockBody(dom)
    const cells = tableRowCellCollections(body ?? dom)
    if (cells.length === 0) return false
    const referenceChanged = prev.resolveReference !== this.resolveReference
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
    this.row = prev.row
    this.col = prev.col
    this.hovered = prev.hovered

    if (active && !keepInput) {
      active.destroy()
      const el = cells[active.row]?.[active.column]
      if (el) {
        renderCellSlot(
          el, this.cellDataAt(active.row, active.column), this.resolveSrc, this.resolveReference,
        )
      }
    } else if (moveInput && viewActive && viewActive.host !== body) {
      viewActive.destroy()
      restoreTableCell(viewActive.host, viewActive.row, viewActive.column)
    }

    // History replay (undo/redo) advances `session.revision` outside `committing`:
    // sync the live input's value to the restored cell source. Resolver changes
    // repaint the read-only `.omd-table-cell-view` overlay even during IME composition
    // without touching `active.input.value`.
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
      if (!painted && (referenceChanged || hasImages)) {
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
          if (referenceChanged || cellNeedsImageRefresh || was?.source !== now?.source) {
            renderCellSlot(el, now, this.resolveSrc, this.resolveReference)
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
    const toolbar = findToolbar(body ?? dom)
    if (toolbar) syncTableToolbar(toolbar, this)
    syncTableEditingClass(dom, body)

    if (prev && prev !== this) unregisterBlockWidget(prev)
    registerBlockWidget(this, dom, view)
    return true
  }

  override destroy(dom?: HTMLElement) {
    const targetDom = dom ?? this.currentDom
    const host = targetDom ? findBlockBody(targetDom) : undefined
    // A gesture that already committed a selection may outlive an unrelated unmount; only a
    // press that never moved would otherwise keep window listeners bound to this widget.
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
      owner.resolveReference,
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
    return renderedTableSelectionRects(owner.table, dom, blockRange, selRange, owner.resolveReference)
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
    if (!this.directEdit) return false
    const target = event.target
    if (!(target instanceof Element)) return false
    if (target.closest(`.${TABLE_INPUT_CLASS}`)) return true
    const slot = tableCellSlotAt(target)
    const host = slot?.element.closest<HTMLElement>(".omd-block-body")
    const owner = host ? domOwner.get(host) : undefined
    const view = owner?.view ?? this._view
    if (!slot || !host || !owner || !owner.directEdit || !view) return false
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
      syncTableEditingClass(hostWrap, host)
    }
    const renderedOffset = (move: MouseEvent) => renderedTablePointerOffset(
      move,
      host,
      table,
      (row, column) => tableCellAt(owner.table, row, column),
      owner.resolveReference,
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
        syncTableEditingClass(hostWrap, host)
      }
      const head = table.from + cell.from
        + renderedCellSourceOffset(cell, slot.element, event.clientX, event.clientY, owner.resolveReference)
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
        + pressCaretOffset(cell, slot.element, controller?.input ?? null, event, owner.resolveReference),
      renderedOffset,
      onPromote: closeActiveInput,
      promoteEffects: [closeTableEdit()],
      hostWrap,
    })
    if (drag) hostDragHandles.set(host, drag)
    else hostDragHandles.delete(host)
    syncTableEditingClass(hostWrap, host)
    if (view.state.readOnly) view.focus()
    return true
  }

  hasRowCol(): boolean { return this.hovered }

  protected editButtonEffects(): readonly StateEffect<unknown>[] {
    return [revealTableSource.of(null), closeTableEdit()]
  }

  protected enterSourceOnClick(): boolean { return !this.directEdit }

  protected shouldEnterSource(event: MouseEvent): boolean {
    const target = event.target
    return target instanceof Element && target.closest("td, th") !== null
  }

  protected clickPos(view: EditorView, event: MouseEvent, wrap: HTMLElement): number {
    const slot = tableCellSlotAt(event.target)
    if (!slot) {
      const host = findBlockBody(wrap)
      const active = host ? tableInputControllers.get(host) : undefined
      if (active) {
        active.destroy()
        restoreTableCell(active.host, active.row, active.column)
        syncTableEditingClass(wrap, host)
      }
      return this.livePos()
    }
    const table = tableAt(view.state, this.livePos())
    if (!table) return this.livePos()
    const cell = tableCellAt(table.data, slot.row, slot.column)
    if (!cell) return this.livePos()
    const leading = cell.source.length - cell.source.trimStart().length
    return table.from + cell.from + leading
  }

  protected get cssClass() { return "omd-table" }

  /** Updates the toolbar target from either pointer hover or an active cell session. */
  setTargetCell(wrap: HTMLElement, row: number, col: number): void {
    if (this.hovered && this.row === row && this.col === col) return
    this.row = row
    this.col = col
    this.hovered = true
    const toolbar = findToolbar(wrap)
    if (toolbar) syncTableToolbar(toolbar, this)
  }

  protected renderInto(el: HTMLElement) {
    el.appendChild(buildTableToolbar(el, this))

    const table = document.createElement("table")
    const thead = document.createElement("thead")
    const hr = document.createElement("tr")
    for (const [i, c] of this.table.header.cells.entries()) {
      const th = document.createElement("th")
      renderCellSlot(th, c ?? null, this.resolveSrc, this.resolveReference)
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
        renderCellSlot(td, cell ?? null, this.resolveSrc, this.resolveReference)
        if (this.table.aligns[i]) td.style.textAlign = this.table.aligns[i]
        tr.appendChild(td)
      }
      tbody.appendChild(tr)
    }
    table.appendChild(tbody)
    table.addEventListener("mouseover", event => {
      const slot = tableCellSlotAt(event.target)
      if (!slot || slot.element.classList.contains("omd-table-cell-missing")) return
      const owner = domOwner.get(el)
      if (!owner) return
      const cell = owner instanceof TableWidget
        ? owner.cellDataAt(slot.row, slot.column)
        : tableCellAt(owner.table, slot.row, slot.column)
      if (cell === null) return
      owner.setTargetCell(el, slot.row, slot.column)
    })
    el.appendChild(table)
  }

  livePos(): number {
    if (this._view && this.wrap) {
      try { return this._view.posAtDOM(this.wrap) }
      catch { /* widget detached */ }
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

function findToolbar(root: HTMLElement): HTMLElement | null {
  for (let child = root.firstElementChild; child; child = child.nextElementSibling) {
    if (child instanceof HTMLElement && child.classList.contains("omd-table-toolbar")) return child
  }
  return root.querySelector<HTMLElement>(".omd-table-toolbar")
}

bindRenderedTableCellOpener((view, host, ...rest) => {
  const controller = activateTableCellInput(view, host, ...rest)
  syncTableEditingClass(host.closest<HTMLElement>(".omd-table"), host)
  return controller
})
