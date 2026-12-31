import { isolateHistory } from "@codemirror/commands"
import type { Annotation, EditorState, StateEffect, TransactionSpec } from "@codemirror/state"
import type { EditorView } from "@codemirror/view"
import {
  beginTableEdit,
  closeTableEdit,
  getTableEditSession,
  setTableComposition,
  tableCellInputSpec,
} from "../../tables/directEdit"
import { sanitizeTableCellInsert } from "../../tables/edit"
import { tableCellAt } from "../../tables/model"
import { renderedGfmTableWrap, tableAt, type TableContext } from "../../tables/navigate"
import { isTableShownAsSource } from "../../tables/sourceReveal"
import { tableCellElements } from "./tableCell"
import {
  focusEditableCell,
  freezeEditableTableColumns,
  mountEditableCell,
  syncEditableCell,
  type EditableCellSyncOptions,
} from "./tableCellEdit"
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

const TABLE_EDITING_CLASS = "omd-table-editing"
const controllerPasteHandlers = new WeakMap<TableInputController, (raw: string) => void>()

export interface OpenTableCellOptions {
  readonly anchorAtTable?: boolean
  readonly scrollTargetCell?: boolean
}

export function activeCellStart(state: EditorState, row: number, column: number): number | null {
  const session = getTableEditSession(state)
  if (!session) return null
  const table = tableAt(state, session.target.tableFrom)
  if (!table) return null
  const cell = tableCellAt(table.data, row, column)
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
    ...owner?.cellOptions,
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

function combineAnnotations(
  existing: Annotation<unknown> | readonly Annotation<unknown>[] | undefined,
  extra: Annotation<unknown>,
): readonly Annotation<unknown>[] {
  if (!existing) return [extra]
  const base = Array.isArray(existing) ? existing : [existing]
  return [...base, extra]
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
  const hostWrap = host.closest<HTMLElement>(".omd-table")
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
    kind: "typing" | "composition" | "cut",
    extraEffects?: readonly StateEffect<unknown>[],
  ) => {
    const spec = tableCellInputSpec(view.state, value, kind)
    if (!spec) {
      if (extraEffects && extraEffects.length > 0) {
        view.dispatch({ effects: extraEffects })
      }
      return
    }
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

  const close = (extraSpec?: TransactionSpec) => {
    if (destroyed) return
    controller.destroy()
    restoreTableCell(host, row, column)
    view.dispatch({
      ...extraSpec,
      effects: combineEffects(extraSpec?.effects, [closeTableEdit()]),
      annotations: combineAnnotations(extraSpec?.annotations, isolateHistory.of("after")),
    })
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
    openNewRowCell: (table, targetRow) =>
      openRenderedTableCell(view, table, targetRow, 0, 0, {
        anchorAtTable: true,
        scrollTargetCell: true,
      }),
  })

  const onInput = (event: Event) => {
    const detail = event as InputEvent
    if (detail.isComposing || detail.inputType === "insertCompositionText") return
    commit(input.value, "typing")
  }

  const onCopy = (event: ClipboardEvent) => {
    const start = input.selectionStart ?? 0
    const end = input.selectionEnd ?? start
    event.preventDefault()
    if (start >= end) return
    event.clipboardData?.setData("text/plain", input.value.slice(start, end))
  }

  const onCut = (event: ClipboardEvent) => {
    const start = input.selectionStart ?? 0
    const end = input.selectionEnd ?? start
    event.preventDefault()
    if (start >= end) return
    event.clipboardData?.setData("text/plain", input.value.slice(start, end))
    if (view.state.readOnly) return
    const nextValue = `${input.value.slice(0, start)}${input.value.slice(end)}`
    input.value = nextValue
    input.setSelectionRange(start, start)
    commit(nextValue, "cut")
  }

  const applyPaste = (raw: string) => {
    if (destroyed || view.state.readOnly) return
    const sanitized = sanitizeTableCellInsert(raw)
    const start = input.selectionStart ?? input.value.length
    const end = input.selectionEnd ?? start
    const nextValue = `${input.value.slice(0, start)}${sanitized}${input.value.slice(end)}`
    input.value = nextValue
    const caret = start + sanitized.length
    input.setSelectionRange(caret, caret)
    commit(nextValue, "typing")
  }

  const onPaste = (event: ClipboardEvent) => {
    if (view.state.readOnly) {
      event.preventDefault()
      return
    }
    const raw = event.clipboardData?.getData("text/plain")
    if (!raw) return
    event.preventDefault()
    applyPaste(raw)
  }

  const onCompositionStart = () => {
    controller.composing = true
    view.dispatch({ effects: setTableComposition(true) })
  }

  const onCompositionEnd = () => {
    controller.composing = false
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
      input.removeEventListener("copy", onCopy)
      input.removeEventListener("cut", onCut)
      input.removeEventListener("paste", onPaste)
      input.removeEventListener("compositionstart", onCompositionStart)
      input.removeEventListener("compositionend", onCompositionEnd)
      input.removeEventListener("focusout", onFocusOut)
      if (tableInputControllers.get(host) === controller) {
        tableInputControllers.delete(host)
        hostWrap?.classList.remove(TABLE_EDITING_CLASS)
      }
      if (viewInputControllers.get(view) === controller) viewInputControllers.delete(view)
      controllerPasteHandlers.delete(controller)
      input.remove()
      frozenColumns?.remove()
    },
  }

  input.addEventListener("keydown", onKeyDown)
  input.addEventListener("input", onInput)
  input.addEventListener("copy", onCopy)
  input.addEventListener("cut", onCut)
  input.addEventListener("paste", onPaste)
  input.addEventListener("compositionstart", onCompositionStart)
  input.addEventListener("compositionend", onCompositionEnd)
  input.addEventListener("focusout", onFocusOut)
  document.addEventListener("selectionchange", onSelectionChange)
  incrementTableInputControllerCount()
  tableInputControllers.set(host, controller)
  viewInputControllers.set(view, controller)
  controllerPasteHandlers.set(controller, applyPaste)
  hostWrap?.classList.add(TABLE_EDITING_CLASS)
  return controller
}

export function pasteTextIntoActiveTableCell(view: EditorView, raw: string): boolean {
  const controller = viewInputControllers.get(view)
  if (!controller || !getTableEditSession(view.state)) return false
  if (view.state.readOnly) return true
  if (raw.length === 0) return true
  const applyPaste = controllerPasteHandlers.get(controller)
  if (!applyPaste) return false
  applyPaste(raw)
  return true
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
  const cell = tableCellAt(table.data, row, column)
  const cellEl = tableCellElements(host)[row]?.[column]
  if (!cell || !cellEl) return null
  const existing = viewInputControllers.get(view) ?? tableInputControllers.get(host)
  if (existing && existing.host === host && existing.row === row && existing.column === column) {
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
  controller.focusAt(clientX, clientY, cellCaret, clickDetail)
  if (options?.scrollTargetCell) cellEl.scrollIntoView?.({ block: "nearest" })
  return controller
}

export function openRenderedTableCell(
  view: EditorView,
  table: TableContext,
  row: number,
  column: number,
  cellCaret?: number,
  options?: OpenTableCellOptions,
): boolean {
  if (isTableShownAsSource(view.state, table.from, table.to)) return false
  const host = renderedGfmTableWrap(view, table.from)?.querySelector<HTMLElement>(".omd-block-body") ?? null
  if (!host) return false
  return Boolean(
    activateTableCellInput(view, host, row, column, table, undefined, undefined, cellCaret, undefined, options),
  )
}
