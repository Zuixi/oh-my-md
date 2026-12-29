import { isolateHistory } from "@codemirror/commands"
import { Facet, Prec, type Extension } from "@codemirror/state"
import { EditorView, ViewPlugin, type ViewUpdate } from "@codemirror/view"
import { isLivePreview } from "../../modes/livePreview"
import { closeTableEdit } from "../../tables/directEdit"
import { trimmedCellLeadingOffset } from "../../tables/edit"
import { tableCellAt, type TableAlignment } from "../../tables/model"
import { cellAt, tableAt, type TableContext } from "../../tables/navigate"
import { planTableSelectionEdit } from "../../tables/selectionGuard"
import { hideTableSource, isTableShownAsSource, revealTableSource } from "../../tables/sourceReveal"
import { applyTableToolAt, type TableToolAction } from "../../tables/tools"
import { icon, type IconName } from "../icons"
import {
  domOwner,
  restoreTableCell,
  viewInputControllers,
} from "./tableDomRegistry"
import { tableCellSlotAt } from "./tableSelection"

const VIEWPORT_MARGIN_PX = 8
const IME_COMPOSING_KEYCODE = 229
const TARGET_CELL_CLASS = "omd-table-cell-context-target"

export interface TableMenuLabels {
  readonly ariaLabel: string
  readonly insertRowAbove: string
  readonly insertRowBelow: string
  readonly insertColumnLeft: string
  readonly insertColumnRight: string
  readonly alignment: string
  readonly alignLeft: string
  readonly alignCenter: string
  readonly alignRight: string
  readonly deleteRow: string
  readonly deleteColumn: string
  readonly deleteTable: string
  readonly clearCell: string
  readonly viewSource: string
  readonly exitSource: string
}

export type TableLabelsInput =
  | Partial<TableMenuLabels>
  | (() => Partial<TableMenuLabels>)

export const DEFAULT_TABLE_MENU_LABELS: TableMenuLabels = {
  ariaLabel: "Table actions",
  insertRowAbove: "Insert row above",
  insertRowBelow: "Insert row below",
  insertColumnLeft: "Insert column left",
  insertColumnRight: "Insert column right",
  alignment: "Alignment",
  alignLeft: "Align column left",
  alignCenter: "Align column center",
  alignRight: "Align column right",
  deleteRow: "Delete row",
  deleteColumn: "Delete column",
  deleteTable: "Delete table",
  clearCell: "Clear cell",
  viewSource: "View source",
  exitSource: "Exit source view",
}

export const tableLabels = Facet.define<TableMenuLabels, TableMenuLabels>({
  combine: values => values[values.length - 1] ?? DEFAULT_TABLE_MENU_LABELS,
})

const TABLE_LABEL_KEYS = Object.keys(DEFAULT_TABLE_MENU_LABELS) as readonly (keyof TableMenuLabels)[]

export function resolveTableLabels(overrides?: TableLabelsInput): TableMenuLabels {
  if (!overrides) return DEFAULT_TABLE_MENU_LABELS
  if (typeof overrides !== "function") {
    const merged = { ...DEFAULT_TABLE_MENU_LABELS }
    for (const key of TABLE_LABEL_KEYS) {
      const value = overrides[key]
      if (value !== undefined) (merged as Record<keyof TableMenuLabels, string>)[key] = value
    }
    return merged
  }
  const dynamic = {} as TableMenuLabels
  for (const key of TABLE_LABEL_KEYS) {
    Object.defineProperty(dynamic, key, {
      enumerable: true,
      get: () => overrides()[key] ?? DEFAULT_TABLE_MENU_LABELS[key],
    })
  }
  return dynamic
}

type TableMenuSurface = "rendered" | "revealed-source" | "global-source"

interface TableMenuTarget {
  readonly surface: TableMenuSurface
  readonly table: TableContext
  readonly row: number
  readonly col: number
  readonly cellEl: HTMLElement | null
}

class TableContextMenuController {
  private menuEl: HTMLDivElement | null = null
  private highlightedCell: HTMLElement | null = null
  private cleanupListeners: (() => void) | null = null

  constructor(private readonly view: EditorView) {}

  open(clientX: number, clientY: number, target: TableMenuTarget): void {
    this.close(false)
    const labels = this.view.state.facet(tableLabels)
    const menu = this.buildMenuDom(target, labels)
    this.menuEl = menu
    if (target.cellEl) {
      target.cellEl.classList.add(TARGET_CELL_CLASS)
      this.highlightedCell = target.cellEl
    }
    this.view.dom.appendChild(menu)
    this.placeMenu(menu, clientX, clientY)
    this.bindDismissListeners(menu)
    enabledItems(menu)[0]?.focus({ preventScroll: true })
  }

  close(restoreEditorFocus: boolean): void {
    this.cleanupListeners?.()
    this.cleanupListeners = null
    if (this.highlightedCell) {
      this.highlightedCell.classList.remove(TARGET_CELL_CLASS)
      this.highlightedCell = null
    }
    if (this.menuEl) {
      this.menuEl.remove()
      this.menuEl = null
    }
    if (restoreEditorFocus) this.view.focus()
  }

  update(update: ViewUpdate): void {
    if (!this.menuEl) return
    const modeChanged =
      update.startState.field(isLivePreview, false) !== update.state.field(isLivePreview, false)
    if (update.docChanged || update.selectionSet || update.state.readOnly || modeChanged) {
      this.close(false)
    }
  }

  destroy(): void {
    this.close(false)
  }

  private placeMenu(menu: HTMLDivElement, clientX: number, clientY: number): void {
    menu.style.left = `${clientX}px`
    menu.style.top = `${clientY}px`
    const rect = menu.getBoundingClientRect()
    if (rect.width <= 0 && rect.height <= 0) return
    const maxLeft = Math.max(VIEWPORT_MARGIN_PX, window.innerWidth - rect.width - VIEWPORT_MARGIN_PX)
    const maxTop = Math.max(VIEWPORT_MARGIN_PX, window.innerHeight - rect.height - VIEWPORT_MARGIN_PX)
    const left = Math.max(VIEWPORT_MARGIN_PX, Math.min(clientX, maxLeft))
    const top = Math.max(VIEWPORT_MARGIN_PX, Math.min(clientY, maxTop))
    menu.style.left = `${left}px`
    menu.style.top = `${top}px`
  }

  private bindDismissListeners(menu: HTMLDivElement): void {
    const onPointerDown = (event: MouseEvent) => {
      if (event.target instanceof Node && menu.contains(event.target)) return
      this.close(false)
    }
    const onFocusIn = (event: FocusEvent) => {
      if (event.target instanceof Node && menu.contains(event.target)) return
      this.close(false)
    }
    const onDismiss = () => this.close(false)
    window.addEventListener("mousedown", onPointerDown, true)
    document.addEventListener("focusin", onFocusIn, true)
    window.addEventListener("resize", onDismiss)
    window.addEventListener("blur", onDismiss)
    this.view.scrollDOM.addEventListener("scroll", onDismiss, { capture: true, passive: true })
    this.cleanupListeners = () => {
      window.removeEventListener("mousedown", onPointerDown, true)
      document.removeEventListener("focusin", onFocusIn, true)
      window.removeEventListener("resize", onDismiss)
      window.removeEventListener("blur", onDismiss)
      this.view.scrollDOM.removeEventListener("scroll", onDismiss, true)
    }
  }

  private buildMenuDom(target: TableMenuTarget, labels: TableMenuLabels): HTMLDivElement {
    const { table, row, col, surface } = target
    const data = table.data
    const canInsertRowAbove = row > 0
    const canDeleteRow = data.rows.length > 1 && row > 0
    const canDeleteCol = data.header.cells.length > 1
    const align: TableAlignment = data.aligns[col] ?? ""
    const canClearCell = this.canClearTarget(target)

    const menu = document.createElement("div")
    menu.className = "omd-table-menu"
    menu.setAttribute("role", "menu")
    menu.setAttribute("aria-label", labels.ariaLabel)
    menu.addEventListener("contextmenu", event => {
      event.preventDefault()
      event.stopPropagation()
    })
    menu.addEventListener("keydown", event => this.onMenuKeyDown(event, menu))

    const addAction = (
      act: TableToolAction,
      iconName: IconName,
      label: string,
      options: { readonly disabled?: boolean; readonly danger?: boolean } = {},
    ) => {
      const btn = createMenuButton(act, iconName, label, options)
      btn.addEventListener("click", event => {
        event.preventDefault()
        event.stopPropagation()
        this.runToolAction(target, act)
      })
      menu.appendChild(btn)
    }

    addAction("insert-row-above", "row-insert-top", labels.insertRowAbove, { disabled: !canInsertRowAbove })
    addAction("insert-row", "row-insert-bottom", labels.insertRowBelow)
    addAction("insert-col-left", "column-insert-left", labels.insertColumnLeft)
    addAction("insert-col", "column-insert-right", labels.insertColumnRight)

    appendSeparator(menu)
    menu.appendChild(this.buildAlignmentRow(target, align, labels))
    appendSeparator(menu)

    addAction("delete-row", "row-remove", labels.deleteRow, { disabled: !canDeleteRow })
    addAction("delete-col", "column-remove", labels.deleteColumn, { disabled: !canDeleteCol })
    addAction("delete-table", "trash-2", labels.deleteTable, { danger: true })

    appendSeparator(menu)
    addAction("clear-cell", "eraser", labels.clearCell, { disabled: !canClearCell })

    if (surface === "rendered") {
      const viewBtn = createMenuButton("view-source", "code", labels.viewSource)
      viewBtn.addEventListener("click", event => {
        event.preventDefault()
        event.stopPropagation()
        this.revealSource(target)
      })
      menu.appendChild(viewBtn)
    } else if (surface === "revealed-source") {
      const exitBtn = createMenuButton("exit-source", "eye", labels.exitSource)
      exitBtn.addEventListener("click", event => {
        event.preventDefault()
        event.stopPropagation()
        this.exitSource(target)
      })
      menu.appendChild(exitBtn)
    }

    return menu
  }

  private buildAlignmentRow(
    target: TableMenuTarget,
    currentAlign: TableAlignment,
    labels: TableMenuLabels,
  ): HTMLElement {
    const row = document.createElement("div")
    row.className = "omd-table-menu-align-row"
    row.setAttribute("role", "group")
    row.setAttribute("aria-label", labels.alignment)

    const caption = document.createElement("span")
    caption.className = "omd-table-menu-align-label"
    caption.setAttribute("role", "none")
    caption.setAttribute("aria-hidden", "true")
    caption.textContent = labels.alignment
    row.appendChild(caption)

    const group = document.createElement("div")
    group.className = "omd-table-menu-align-group"
    group.setAttribute("role", "none")
    const options: readonly [TableToolAction, IconName, TableAlignment, string][] = [
      ["align-left", "align-left", "left", labels.alignLeft],
      ["align-center", "align-center", "center", labels.alignCenter],
      ["align-right", "align-right", "right", labels.alignRight],
    ]
    for (const [act, iconName, alignValue, label] of options) {
      const active = currentAlign === alignValue
      const btn = document.createElement("button")
      btn.type = "button"
      btn.className = active
        ? "omd-table-menu-align-btn is-active"
        : "omd-table-menu-align-btn"
      btn.dataset.act = act
      btn.setAttribute("role", "menuitemradio")
      btn.setAttribute("aria-checked", active ? "true" : "false")
      btn.setAttribute("aria-label", label)
      btn.title = label
      btn.appendChild(icon(iconName))
      btn.addEventListener("mousedown", event => event.preventDefault())
      btn.addEventListener("click", event => {
        event.preventDefault()
        event.stopPropagation()
        this.runToolAction(target, act)
      })
      group.appendChild(btn)
    }
    row.appendChild(group)
    return row
  }

  private canClearTarget(target: TableMenuTarget): boolean {
    const selectionPlan = this.multiCellClearPlan(target)
    if (selectionPlan) return true
    const cell = tableCellAt(target.table.data, target.row, target.col)
    return cell !== null && cell.source.trim().length > 0
  }

  private multiCellClearPlan(target: TableMenuTarget) {
    const { state } = this.view
    const sel = state.selection.main
    const { table, row, col } = target
    if (sel.empty || sel.to <= table.from || sel.from >= table.to) return null
    if (sel.from <= table.from && sel.to >= table.to) return null
    const cell = tableCellAt(table.data, row, col)
    if (!cell) return null
    const absFrom = table.from + cell.from
    const absTo = table.from + cell.to
    if (sel.to < absFrom || sel.from > absTo) return null
    if (sel.from >= absFrom && sel.to <= absTo) return null
    const plan = planTableSelectionEdit(state, sel.from, sel.to, "", true)
    return plan && plan.changes.length > 0 ? plan : null
  }

  private runToolAction(target: TableMenuTarget, act: TableToolAction): void {
    const { view } = this
    if (view.state.readOnly || viewInputControllers.get(view)?.composing) {
      this.close(false)
      return
    }
    const { table, row, col } = target
    this.close(false)
    if (act === "clear-cell") {
      if (view.state.sliceDoc(table.from, table.from + table.source.length) !== table.source) return
      const multiPlan = this.multiCellClearPlan(target)
      if (multiPlan) {
        view.dispatch({
          changes: multiPlan.changes,
          selection: { anchor: multiPlan.caret },
          annotations: [isolateHistory.of("full")],
        })
        view.focus()
        return
      }
    }
    applyTableToolAt(view, table.from, table.source, table.data, row, col, act)
    view.focus()
  }

  private revealSource(target: TableMenuTarget): void {
    const { view } = this
    const { table, row, col } = target
    this.close(false)
    if (view.state.sliceDoc(table.from, table.from + table.source.length) !== table.source) return
    const cell = tableCellAt(table.data, row, col)
    const anchor = cell ? table.from + cell.from + trimmedCellLeadingOffset(cell.source) : table.from
    view.dispatch({
      selection: { anchor },
      effects: [revealTableSource.of(null), closeTableEdit()],
      scrollIntoView: true,
    })
    view.focus()
  }

  private exitSource(target: TableMenuTarget): void {
    const { view } = this
    const { table } = target
    this.close(false)
    if (view.state.sliceDoc(table.from, table.from + table.source.length) !== table.source) return
    view.dispatch({
      selection: { anchor: table.from },
      effects: [hideTableSource.of(null)],
      scrollIntoView: false,
    })
    view.focus()
  }

  private onMenuKeyDown(event: KeyboardEvent, menu: HTMLElement): void {
    if (event.isComposing || event.keyCode === IME_COMPOSING_KEYCODE) return
    if (event.ctrlKey || event.metaKey || event.altKey) {
      if (event.key !== "Control" && event.key !== "Meta" && event.key !== "Alt") {
        this.close(false)
      }
      return
    }
    if (event.key === "Escape") {
      event.preventDefault()
      event.stopPropagation()
      this.close(true)
      return
    }
    const items = enabledItems(menu)
    if (items.length === 0) return
    if (event.key === "Home") {
      event.preventDefault()
      event.stopPropagation()
      items[0]?.focus()
      return
    }
    if (event.key === "End") {
      event.preventDefault()
      event.stopPropagation()
      items[items.length - 1]?.focus()
      return
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp" && event.key !== "Tab") return
    event.preventDefault()
    event.stopPropagation()
    const current = items.findIndex(item => item === document.activeElement)
    const backward = event.key === "ArrowUp" || (event.key === "Tab" && event.shiftKey)
    const step = backward ? -1 : 1
    const next = current < 0
      ? (step > 0 ? 0 : items.length - 1)
      : (current + step + items.length) % items.length
    items[next]?.focus()
  }
}

function createMenuButton(
  act: string,
  iconName: IconName,
  label: string,
  options: { readonly disabled?: boolean; readonly danger?: boolean } = {},
): HTMLButtonElement {
  const btn = document.createElement("button")
  btn.type = "button"
  btn.className = options.danger ? "omd-table-menu-item is-danger" : "omd-table-menu-item"
  btn.dataset.act = act
  btn.setAttribute("role", "menuitem")
  btn.disabled = Boolean(options.disabled)
  btn.appendChild(icon(iconName))
  const text = document.createElement("span")
  text.className = "omd-table-menu-label"
  text.textContent = label
  btn.appendChild(text)
  btn.addEventListener("mousedown", event => event.preventDefault())
  return btn
}

function appendSeparator(menu: HTMLElement): void {
  const sep = document.createElement("div")
  sep.className = "omd-table-menu-separator"
  sep.setAttribute("role", "separator")
  menu.appendChild(sep)
}

function enabledItems(menu: HTMLElement): HTMLButtonElement[] {
  return Array.from(menu.querySelectorAll<HTMLButtonElement>('[role^="menuitem"]:not(:disabled)'))
}

function closeActiveCellInput(view: EditorView): "none" | "closed" | "composing" {
  const active = viewInputControllers.get(view)
  if (!active) return "none"
  if (active.composing) return "composing"
  active.destroy()
  restoreTableCell(active.host, active.row, active.column)
  view.dispatch({ effects: closeTableEdit(), annotations: isolateHistory.of("after") })
  return "closed"
}

function resolveContextMenuTarget(event: MouseEvent, view: EditorView): TableMenuTarget | null {
  if (event.shiftKey || view.state.readOnly) return null
  const targetEl = event.target instanceof Element
    ? event.target
    : event.target instanceof Node
      ? event.target.parentElement
      : null
  if (!targetEl || targetEl.closest(".cm-editor") !== view.dom) return null
  if (viewInputControllers.get(view)?.composing) return null

  const renderedWrap = targetEl.closest<HTMLElement>(".omd-table:not(.omd-complex-table)")
  if (renderedWrap) {
    const slot = tableCellSlotAt(targetEl)
    const host = slot?.element.closest<HTMLElement>(".omd-block-body")
    const owner = host ? domOwner.get(host) : undefined
    if (!slot || !host || !owner) return null
    const initialTable = tableAt(view.state, owner.livePos())
    if (!initialTable) return null
    const sel = view.state.selection.main
    if (!sel.empty && sel.from <= initialTable.from && sel.to >= initialTable.to) return null
    const status = closeActiveCellInput(view)
    if (status === "composing") return null
    const table = status === "closed" ? tableAt(view.state, owner.livePos()) : initialTable
    if (!table) return null
    return {
      surface: "rendered",
      table,
      row: slot.row,
      col: slot.column,
      cellEl: slot.element,
    }
  }

  if (targetEl.closest(".omd-block")) return null
  const pos = view.posAtCoords({ x: event.clientX, y: event.clientY })
  if (pos === null) return null
  const hit = cellAt(view.state, pos)
  if (!hit) return null
  const sel = view.state.selection.main
  if (!sel.empty && sel.from <= hit.table.from && sel.to >= hit.table.to) return null
  const live = view.state.field(isLivePreview, false) ?? false
  if (live && !isTableShownAsSource(view.state, hit.table.from, hit.table.to)) return null
  return {
    surface: live ? "revealed-source" : "global-source",
    table: hit.table,
    row: hit.slot.row,
    col: hit.slot.col,
    cellEl: null,
  }
}

const tableContextMenuPlugin = ViewPlugin.fromClass(TableContextMenuController)

export const tableContextMenu: Extension = [
  tableContextMenuPlugin,
  Prec.highest(EditorView.domEventHandlers({
    contextmenu(event, view) {
      const controller = view.plugin(tableContextMenuPlugin)
      if (!controller) return false
      const target = resolveContextMenuTarget(event, view)
      if (!target) {
        controller.close(false)
        return false
      }
      event.preventDefault()
      controller.open(event.clientX, event.clientY, target)
      return true
    },
  })),
]
