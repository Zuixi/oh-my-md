import { isolateHistory } from "@codemirror/commands"
import type { EditorState, StateEffect } from "@codemirror/state"
import type { EditorView } from "@codemirror/view"
import {
  beginTableEdit,
  closeTableEdit,
  getTableEditSession,
  setTableComposition,
  tableCellInputSpec,
} from "../../tables/directEdit"
import { escapeTableCellValue } from "../../tables/edit"
import { tableAt, type TableContext } from "../../tables/navigate"
import { isTableShownAsSource } from "../../tables/sourceReveal"
import { tableCellDataRows, tableCellElements } from "./tableCell"
import {
  focusEditableCell,
  freezeEditableTableColumns,
  mountEditableCell,
  syncEditableCell,
  type EditableCellSyncOptions,
} from "./tableCellEdit"
import type { OpenTableCellOptions } from "./tableCaretFollower"
import { handleCellKeyDown } from "./tableCellKeys"
import {
  TABLE_INPUT_CLASS,
  decrementTableInputControllerCount,
  domOwner,
  incrementTableInputControllerCount,
  restoreTableCell,
  tableInputControllers,
  viewInputControllers,
  type TableInputController,
} from "./tableDomRegistry"

/**
 * Sanitize raw pasted text for a single-line table cell `<input>`: normalize line
 * breaks to HTML `<br>` and escape unescaped pipes via `escapeTableCellValue`.
 */
export function sanitizeCellInsert(raw: string): string {
  return escapeTableCellValue(raw.replace(/\r\n?|\n/g, "<br>"))
}

export function activeCellStart(state: EditorState, row: number, column: number): number | null {
  const session = getTableEditSession(state)
  if (!session) return null
  const table = tableAt(state, session.target.tableFrom)
  if (!table) return null
  const cell = tableCellDataRows(table.data)[row]?.[column]
  return cell ? table.from + cell.from : null
}

function editingCellOptions(
  view: EditorView,
  host: HTMLElement,
  composing = false,
): EditableCellSyncOptions {
  const owner = domOwner.get(host)
  return {
    pipeEscapes: "gfm-table",
    resolveReference: owner?.resolveReference,
    resolveSrc: owner?.resolveSrc,
    composing,
    readOnly: view.state.readOnly,
  }
}

function combineEffects(
  existing: StateEffect<unknown> | readonly StateEffect<unknown>[] | undefined,
  extra: readonly StateEffect<unknown>[],
): readonly StateEffect<unknown>[] {
  if (!existing) return extra
  const base = Array.isArray(existing) ? existing : [existing]
  return [...base, ...extra]
}

export function createTableInputController(
  view: EditorView,
  host: HTMLElement,
  cellEl: HTMLElement,
  row: number,
  column: number,
  source: string,
): TableInputController {
  const input = document.createElement("input")
  input.type = "text"
  input.className = TABLE_INPUT_CLASS
  input.value = source
  let destroyed = false
  const frozenColumns = freezeEditableTableColumns(cellEl)
  const projection = mountEditableCell(cellEl, input)
  const repaint = () => {
    if (destroyed) return
    syncEditableCell(projection, cellEl, input, editingCellOptions(view, host, controller.composing))
  }
  const onSelectionChange = () => {
    if (destroyed || document.activeElement !== input) return
    repaint()
  }

  const commit = (
    value: string,
    kind: "typing" | "composition",
    extraEffects?: readonly StateEffect<unknown>[],
  ) => {
    const spec = tableCellInputSpec(view.state, value, kind)
    if (!spec) {
      if (extraEffects && extraEffects.length > 0) {
        view.dispatch({ effects: extraEffects })
      }
      return
    }
    // `view.dispatch` synchronously invokes `updateDOM` before `controller.revision`
    // advances. Flagging `committing` tells `updateDOM` to preserve the live input's
    // untrimmed value while this commit is in flight, then reconcile `revision` afterward.
    controller.committing = true
    try {
      const merged = extraEffects && extraEffects.length > 0
        ? { ...spec, effects: combineEffects(spec.effects, extraEffects) }
        : spec
      view.dispatch(merged)
    } finally {
      controller.committing = false
      const session = getTableEditSession(view.state)
      if (session) controller.revision = session.revision
    }
    repaint()
  }

  const close = () => {
    if (destroyed) return
    view.dispatch({ effects: closeTableEdit(), annotations: isolateHistory.of("after") })
    controller.destroy()
    restoreTableCell(host, row, column)
  }

  const onKeyDown = (event: KeyboardEvent) => handleCellKeyDown(event, {
    view,
    row,
    column,
    input,
    composing: () => controller.composing,
    repaint,
    commit: value => commit(value, "typing"),
    close,
    activate: (targetRow, targetColumn, table, caret) =>
      void activateTableCellInput(view, host, targetRow, targetColumn, table, undefined, undefined, caret),
  })

  const onInput = (event: Event) => {
    const detail = event as InputEvent
    if (detail.isComposing || detail.inputType === "insertCompositionText") return
    commit(input.value, "typing")
  }

  const onPaste = (event: ClipboardEvent) => {
    const raw = event.clipboardData?.getData("text/plain")
    if (!raw) return
    event.preventDefault()
    const sanitized = sanitizeCellInsert(raw)
    const start = input.selectionStart ?? input.value.length
    const end = input.selectionEnd ?? start
    const nextValue = `${input.value.slice(0, start)}${sanitized}${input.value.slice(end)}`
    input.value = nextValue
    const caret = start + sanitized.length
    input.setSelectionRange(caret, caret)
    commit(nextValue, "typing")
  }

  const onCompositionStart = () => {
    controller.composing = true
    view.dispatch({ effects: setTableComposition(true) })
  }

  const onCompositionEnd = () => {
    controller.composing = false
    // Emit the cell edit and `setTableComposition(false)` in a single transaction
    // so listeners, undo history, and updateDOM never observe an intermediate frame.
    commit(input.value, "composition", [setTableComposition(false)])
  }

  const onFocusOut = () => {
    if (destroyed) return
    close()
  }

  const controller: TableInputController = {
    input,
    host,
    row,
    column,
    composing: false,
    committing: false,
    revision: 0,
    paint: repaint,
    focusAt(clientX?: number, clientY?: number, cellCaret?: number, clickDetail?: number) {
      if (destroyed) return
      focusEditableCell(
        projection,
        cellEl,
        input,
        clientX,
        clientY,
        editingCellOptions(view, host, controller.composing),
        cellCaret,
        clickDetail,
      )
    },
    destroy() {
      if (destroyed) return
      destroyed = true
      decrementTableInputControllerCount()
      document.removeEventListener("selectionchange", onSelectionChange)
      input.removeEventListener("keydown", onKeyDown)
      input.removeEventListener("input", onInput)
      input.removeEventListener("paste", onPaste)
      input.removeEventListener("compositionstart", onCompositionStart)
      input.removeEventListener("compositionend", onCompositionEnd)
      input.removeEventListener("focusout", onFocusOut)
      if (tableInputControllers.get(host) === controller) tableInputControllers.delete(host)
      if (viewInputControllers.get(view) === controller) viewInputControllers.delete(view)
      input.remove()
      frozenColumns?.remove()
    },
  }

  input.addEventListener("keydown", onKeyDown)
  input.addEventListener("input", onInput)
  input.addEventListener("paste", onPaste)
  input.addEventListener("compositionstart", onCompositionStart)
  input.addEventListener("compositionend", onCompositionEnd)
  input.addEventListener("focusout", onFocusOut)
  document.addEventListener("selectionchange", onSelectionChange)
  incrementTableInputControllerCount()
  tableInputControllers.set(host, controller)
  viewInputControllers.set(view, controller)
  return controller
}

export function activateTableCellInput(
  view: EditorView,
  host: HTMLElement,
  row: number,
  column: number,
  table: TableContext,
  clientX?: number,
  clientY?: number,
  cellCaret?: number,
  clickDetail?: number,
  options?: OpenTableCellOptions,
): TableInputController | null {
  if (view.state.readOnly) return null
  if (isTableShownAsSource(view.state, table.from, table.to)) return null
  const cell = tableCellDataRows(table.data)[row]?.[column]
  const cellEl = tableCellElements(host)[row]?.[column]
  if (!cell || !cellEl) return null
  const existing = viewInputControllers.get(view) ?? tableInputControllers.get(host)
  if (existing && existing.host === host && existing.row === row && existing.column === column) {
    domOwner.get(host)?.setTargetCell(host, row, column)
    existing.focusAt(clientX, clientY, cellCaret, clickDetail)
    if (options?.scrollTargetCell) cellEl.scrollIntoView?.({ block: "nearest" })
    return existing
  }
  if (existing) {
    existing.destroy()
    restoreTableCell(existing.host, existing.row, existing.column)
  }
  const shouldAnchorAtTable = options?.anchorAtTable || !view.state.selection.main.empty
  view.dispatch({
    selection: shouldAnchorAtTable ? { anchor: table.from } : undefined,
    effects: beginTableEdit({
      tableFrom: table.from,
      tableTo: table.to,
      row,
      column,
      source: table.source,
    }),
    scrollIntoView: false,
  })
  const controller = createTableInputController(view, host, cellEl, row, column, cell.source)
  controller.revision = getTableEditSession(view.state)?.revision ?? 0
  domOwner.get(host)?.setTargetCell(host, row, column)
  controller.focusAt(clientX, clientY, cellCaret, clickDetail)
  if (options?.scrollTargetCell) cellEl.scrollIntoView?.({ block: "nearest" })
  return controller
}
