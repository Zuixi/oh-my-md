import { isolateHistory } from "@codemirror/commands"
import { closeTableEdit } from "../../tables/directEdit"
import type { TableAlignment } from "../../tables/model"
import { applyTableToolAt } from "../../tables/sourceToolbar"
import { TABLE_TOOL_BUTTONS } from "../../tables/tools"
import { icon } from "../icons"
import {
  domOwner,
  restoreTableCell,
  tableInputControllers,
  type TableWidgetHost,
} from "./tableDomRegistry"

/** Highlight the active column's alignment button (shared by initial render and in-place patch). */
export function applyAlignActive(toolbar: HTMLElement, currentAlign: TableAlignment): void {
  for (const act of ["align-left", "align-center", "align-right"] as const) {
    const btn = toolbar.querySelector<HTMLElement>(`[data-act='${act}']`)
    if (btn) btn.classList.toggle("omd-table-tool-active", act === `align-${currentAlign}`)
  }
}

/**
 * Sync toolbar button disabled states (read-only, no hovered cell, single-row/column
 * deletes, header-row insert-above) and active alignment indicator.
 */
export function syncTableToolbar(toolbar: HTMLElement, owner: TableWidgetHost): void {
  const readonly = owner.view?.state?.readOnly ?? false
  const canDeleteRow = owner.table.rows.length > 1 && owner.targetRow > 0
  const canInsertRowAbove = owner.targetRow > 0
  const canDeleteCol = owner.table.header.cells.length > 1
  for (const btn of toolbar.querySelectorAll<HTMLButtonElement>("button")) {
    const act = btn.dataset.act
    btn.disabled = readonly
      || !owner.hasRowCol()
      || (act === "insert-row-above" && !canInsertRowAbove)
      || (act === "delete-row" && !canDeleteRow)
      || (act === "delete-col" && !canDeleteCol)
  }
  applyAlignActive(toolbar, owner.table.aligns[owner.targetCol] ?? "")
}

/** Build the rendered-table structural toolbar DOM bound to `bodyEl`'s live `domOwner`. */
export function buildTableToolbar(bodyEl: HTMLElement, initialOwner: TableWidgetHost): HTMLElement {
  const toolbar = document.createElement("div")
  toolbar.className = "omd-table-toolbar"
  for (const [act, iconName, title] of TABLE_TOOL_BUTTONS) {
    const btn = document.createElement("button")
    btn.type = "button"
    btn.dataset.act = act
    btn.appendChild(icon(iconName))
    btn.title = title
    btn.setAttribute("aria-label", title)
    btn.tabIndex = -1
    btn.addEventListener("mousedown", e => {
      e.preventDefault()
      e.stopPropagation()
    })
    btn.addEventListener("click", e => {
      e.preventDefault()
      e.stopPropagation()
      // Resolve the current owner from `domOwner` because pass-1 `updateDOM` rotates widget instances.
      const owner = domOwner.get(bodyEl)
      if (!owner || !owner.hasRowCol()) return
      const view = owner.view
      if (!view) return
      // Keep an active IME composition intact; otherwise close the cell session cleanly before
      // applying a whole-table structural edit.
      const active = tableInputControllers.get(bodyEl)
      if (active?.composing) return
      if (active) {
        view.dispatch({ effects: closeTableEdit(), annotations: isolateHistory.of("after") })
        active.destroy()
        restoreTableCell(active.host, active.row, active.column)
      }
      const applied = applyTableToolAt(
        view,
        owner.livePos(),
        owner.src,
        owner.table,
        owner.targetRow,
        owner.targetCol,
        act,
      )
      if (applied && act === "delete-table") view.focus()
    })
    toolbar.appendChild(btn)
  }
  syncTableToolbar(toolbar, initialOwner)
  return toolbar
}
