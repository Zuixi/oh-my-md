import {
  deleteTable,
  deleteTableColumn,
  deleteTableRow,
  insertTableColumn,
  insertTableColumnBefore,
  insertTableRow,
  setTableColumnAlignment,
  type TableSourceChange,
} from "./edit"
import type { TableData } from "./model"
import type { IconName } from "../decorations/icons"

// 表格结构工具栏的 action 词汇表。源码态浮层（tables/sourceToolbar.ts）与渲染态
// 工具栏（decorations/widgets/table.ts）共用同一套名词，避免两个工具栏对同一动作
// 各写一份源码改写逻辑（此前渲染态把映射逻辑内嵌在 widget 私有方法里）。
export type TableToolAction =
  | "insert-row-above"
  | "insert-row"
  | "insert-col-left"
  | "insert-col"
  | "delete-row"
  | "delete-col"
  | "delete-table"
  | "align-left"
  | "align-center"
  | "align-right"

/** row 为 0-based 行序（0 = 表头）；删除与上插行内部转成数据行下标。 */
export function tableToolChanges(
  act: TableToolAction,
  source: string,
  table: TableData,
  row: number,
  col: number,
): readonly TableSourceChange[] | null {
  // Header row (0) cannot have a row inserted above it in GFM; data row r>=1 inserts before index r-1.
  if (act === "insert-row-above") {
    return row <= 0 ? null : insertTableRow(source, table, Math.min(row - 1, table.rows.length))
  }
  // 插行一律"插在当前行之后"：表头行之后 = 首数据行之前。row 越界时夹到表尾，
  // 由 insertTableRow 自己校验 afterRow 边界（表头 → 0 = 首数据行之前）。
  if (act === "insert-row") return insertTableRow(source, table, Math.min(row, table.rows.length))
  if (act === "insert-col-left") return insertTableColumnBefore(source, table, col)
  if (act === "insert-col") return insertTableColumn(source, table, col)
  // 表头（row 0）映射到 -1，被 deleteTableRow 的边界检查自然拒绝。
  if (act === "delete-row") return deleteTableRow(source, table, row - 1)
  if (act === "delete-col") return deleteTableColumn(source, table, col)
  if (act === "delete-table") return deleteTable(source, table)
  const alignment = act === "align-left" ? "left" : act === "align-center" ? "center" : "right"
  const change = setTableColumnAlignment(source, table, col, alignment)
  return change ? [change] : null
}

/**
 * 结构工具栏的按钮表（图标 + 文案）。渲染态工具栏（TableWidget.renderInto）与
 * 源码态浮层（sourceToolbar）共用这一份 —— 两处各写一遍会漂移，而漂移的症状是
 * "同一个按钮在两个状态下叫法/图标不一样"，很难被测试发现。
 */
export const TABLE_TOOL_BUTTONS: readonly [TableToolAction, IconName, string][] = [
  ["align-left", "align-left", "Align column left"],
  ["align-center", "align-center", "Align column center"],
  ["align-right", "align-right", "Align column right"],
  ["insert-row-above", "row-insert-top", "Insert row above"],
  ["insert-row", "row-insert-bottom", "Insert row below"],
  ["insert-col-left", "column-insert-left", "Insert column left"],
  ["insert-col", "column-insert-right", "Insert column right"],
  ["delete-row", "row-remove", "Delete row"],
  ["delete-col", "column-remove", "Delete column"],
  ["delete-table", "trash-2", "Delete table"],
]
