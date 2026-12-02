import { ViewPlugin, type EditorView, type ViewUpdate } from "@codemirror/view"
import type { EditorState, Text } from "@codemirror/state"
import { cellAt, tableStartAt } from "./navigate"
import { isTableShownAsSource, tableSourceRevealed } from "./sourceReveal"
import { isLivePreview } from "../modes/livePreview"

/**
 * Start of the table the floating toolbar serves, or null. In Live Preview it serves only a
 * table currently projected as source (`isTableShownAsSource`, the rule `blocks.ts` renders
 * by): whenever `.omd-table` is mounted the widget has its own toolbar, so a second one must
 * not float over its corner. Global Source mode has no widget and keeps the toolbar.
 */
function sourceTableStartAt(state: EditorState, head: number): number | null {
  const from = tableStartAt(state, head)
  if (from === null || !(state.field(isLivePreview, false) ?? false)) return from
  const revealed = state.field(tableSourceRevealed, false)
  return revealed?.from === from && isTableShownAsSource(state, revealed.from, revealed.to) ? from : null
}
import { TABLE_TOOL_BUTTONS, tableToolChanges, type TableToolAction } from "./tools"
import type { TableAlignment, TableData } from "./model"
import { icon } from "../decorations/icons"

// 源码态表格浮层工具栏。表格聚焦时整表以源码网格呈现、没有块 widget，渲染态工具栏
// （.omd-table-toolbar，住在 widget 里）此时不可达 —— 结构编辑入口只剩键盘。这个浮层
// 补回鼠标入口，并且**只**改源码：行列一律由 cellAt 解析光标所在格，绝不猜。
/** 浮层高度（px）：工具栏画在表格首行上方，position 用它的负偏移。 */
const TOOLBAR_OFFSET = 28
/**
 * 离屏判定容差（px）= 浮层自身高度，不另起一个字面量：锚点高于宿主上沿、但没高出
 * 一整条浮层时，浮层自己仍压在可视区里（表格首行离顶太近的正常情况）；再高就整条
 * 落在编辑区之外，必须收起而不是钳位。
 */
const OFFSCREEN_MARGIN = TOOLBAR_OFFSET

/** 测量阶段算出的表格首行屏幕坐标（相对编辑器容器）与目标格按钮状态。 */
interface Placement {
  readonly top: number
  readonly left: number
  readonly canInsertRowAbove: boolean
  readonly canDeleteRow: boolean
  readonly canDeleteCol: boolean
  readonly align: TableAlignment
}

/**
 * 执行一个结构动作的三方共享核心：显式给出行/列与表格相对基准点 `from`。
 * 渲染态工具栏拿 widget 的 pos/src/table 调用它，源码态浮层拿 cellAt 的结果调用它。
 *
 * 两道校验缺一不可：
 * 1. `from`/`source` 必须与活文档一致。`tableToolChanges` 只校验 `source` 与 `table`
 *    互相自洽（edit.ts::tableMatches 是源码对源码），一份**过期但自洽**的源码照样能
 *    通过 —— 源码态不会遇到（hit.table 直接从活 state 切出），但渲染态调用方持有的是
 *    widget 渲染时的 pos/src，渲染后文档再被编辑过就会把偏移写到错误位置。
 * 2. `tableToolChanges` 自己对源码校验，陈旧输入返回 null（→ false）。
 *
 * 任何一步不过就返回 false，这里绝不重试或猜测。
 */
/** Expand a full-table delete across one adjacent blank-line separator so no orphan gap remains. */
export function tableDeleteRange(
  sliceDoc: (from: number, to: number) => string,
  from: number,
  to: number,
  docLength?: number,
): { from: number; to: number } {
  const afterEnd = docLength === undefined ? to + 2 : Math.min(docLength, to + 2)
  const after = sliceDoc(to, afterEnd)
  const before = sliceDoc(Math.max(0, from - 2), from)
  if (after.startsWith("\n\n")) {
    return { from, to: to + (from === 0 || before.endsWith("\n\n") ? 2 : 1) }
  }
  if (after.startsWith("\n")) return { from, to: to + 1 }
  if (before.endsWith("\n\n")) return { from: from - 2, to }
  if (before.endsWith("\n")) return { from: from - 1, to }
  return { from, to }
}

export function applyTableToolAt(
  view: EditorView,
  from: number,
  source: string,
  table: TableData,
  row: number,
  col: number,
  act: TableToolAction,
): boolean {
  if (view.state.readOnly) return false
  // sliceDoc 对越界区间会截断，因此"长度对不上"也走这条拒绝路径。
  if (view.state.sliceDoc(from, from + source.length) !== source) return false
  const changes = tableToolChanges(act, source, table, row, col)
  if (!changes) return false
  if (act === "delete-table") {
    const range = tableDeleteRange(
      (a, b) => view.state.sliceDoc(a, b),
      from,
      from + source.length,
      view.state.doc?.length,
    )
    view.dispatch({ changes: { from: range.from, to: range.to, insert: "" } })
    return true
  }
  view.dispatch({
    changes: changes.map(c => ({ from: from + c.from, to: from + c.to, insert: c.insert })),
  })
  return true
}

/** 源码态：行列一律由 cellAt 解析，绝不猜。 */
export function applyTableTool(view: EditorView, act: TableToolAction): boolean {
  const hit = cellAt(view.state, view.state.selection.main.head)
  if (!hit) return false
  return applyTableToolAt(
    view,
    hit.table.from,
    hit.table.source,
    hit.table.data,
    hit.slot.row,
    hit.slot.col,
    act,
  )
}

export const tableSourceToolbar = ViewPlugin.fromClass(class {
  readonly dom: HTMLDivElement

  constructor(private readonly view: EditorView) {
    this.dom = document.createElement("div")
    this.dom.className = "omd-table-toolbar-floating"
    this.dom.hidden = true
    for (const [act, name, title] of TABLE_TOOL_BUTTONS) {
      const btn = document.createElement("button")
      btn.type = "button"
      btn.dataset.act = act
      btn.appendChild(icon(name))
      btn.title = title
      btn.setAttribute("aria-label", title)
      // 表内 Tab 被 tableKeymap 接管，键盘永远到不了这里 —— 不要让它进 tab 序。
      btn.tabIndex = -1
      // 按钮不抢焦点：光标离开表格会立刻让浮层消失、动作也就无目标（与渲染态
      // 工具栏同样的 mousedown 语义）。
      btn.addEventListener("mousedown", e => e.preventDefault())
      btn.addEventListener("click", e => {
        e.preventDefault()
        applyTableTool(this.view, act)
      })
      this.dom.appendChild(btn)
    }
    view.dom.appendChild(this.dom)
    // 构造时排一次定位：会话恢复到"光标已在表内"的场景不会等第一次 update。
    this.place()
  }

  /**
   * 定位浮层。
   *
   * coordsAtPos 会调用 readMeasured()，在 update 期间（UpdateState.Updating）直接
   * 抛 "Reading the editor layout isn't allowed during an update" —— 因此坐标**只能**
   * 在 requestMeasure 的 read 阶段读取（此时测量已完成、状态已是 Idle），DOM 写入
   * 放在 write 阶段。直接写在 update 里会被 catch 吞掉，浮层永远不出现。
   *
   * key 用插件实例：连续的 update 合并成一次测量，滚动/换格不会堆请求。
   */
  private place(anchor?: { doc: Text; head: number; from: number }) {
    this.view.requestMeasure<Placement | null>({
      key: this,
      read: (view): Placement | null => {
        const state = view.state
        if (state.readOnly) return null
        // 锚点只在「文档与光标都没变」时复用 update 阶段的结果：测量在下一帧才跑，
        // 期间文档可能被改（打字把表格撑高）或光标可能离开表格 —— 后者若复用旧
        // 锚点会把浮层重新显示在一张已经不再聚焦的表格上。
        const from = anchor && anchor.doc === state.doc && anchor.head === state.selection.main.head
          ? anchor.from
          : sourceTableStartAt(state, state.selection.main.head)
        if (from === null) return null
        try {
          // 构造/极端布局下视图可能尚未完成首次测量：拿不到坐标就按"暂不显示"处理。
          const coords = view.coordsAtPos(from)
          if (!coords) return null
          const host = view.dom.getBoundingClientRect()
          // 表格被滚出视野时 coordsAtPos 只给估算坐标。钳位会把浮层钉死在编辑区顶
          // （或底）沿，视觉上贴到无关内容上；整条离屏时宁可收起。滚动若没触发
          // ViewUpdate 的极端情况仍可能残留旧坐标 —— 真实 WebView 里滚动必有
          // viewportChanged update，需要人工 QA 确认（见 task-7-report）。
          if (coords.top < host.top - OFFSCREEN_MARGIN || coords.top > host.bottom) return null
          const hit = cellAt(state, state.selection.main.head)
          const row = hit?.slot.row ?? 0
          const col = hit?.slot.col ?? 0
          const data = hit?.table.data
          return {
            top: Math.max(0, coords.top - host.top - TOOLBAR_OFFSET),
            left: coords.left - host.left,
            canInsertRowAbove: hit !== null && row > 0,
            canDeleteRow: data !== undefined && data.rows.length > 1 && row > 0,
            canDeleteCol: data !== undefined && data.header.cells.length > 1,
            align: data?.aligns[col] ?? "",
          }
        } catch {
          return null
        }
      },
      write: (placement) => {
        if (!placement) {
          this.dom.hidden = true
          return
        }
        this.dom.hidden = false
        this.dom.style.top = `${placement.top}px`
        this.dom.style.left = `${placement.left}px`
        for (const btn of this.dom.querySelectorAll<HTMLButtonElement>("button")) {
          const act = btn.dataset.act
          btn.disabled = (act === "insert-row-above" && !placement.canInsertRowAbove)
            || (act === "delete-row" && !placement.canDeleteRow)
            || (act === "delete-col" && !placement.canDeleteCol)
          if (act === "align-left" || act === "align-center" || act === "align-right") {
            btn.classList.toggle("omd-table-tool-active", act === `align-${placement.align}`)
          }
        }
      },
    })
  }

  update(update: ViewUpdate) {
    // 只读档：立即收起（readOnly 是建档时固定的 facet，这里只是防御性兜底）。
    if (update.state.readOnly) {
      this.dom.hidden = true
      return
    }
    // 纯装饰/焦点类更新既不会移动锚点也不改变几何：连表都不用查。
    // 判断放在查询之前 —— 否则每次更新仍要付一次语法树遍历。
    if (!update.docChanged && !update.selectionSet && !update.viewportChanged && !update.geometryChanged) return
    const head = update.state.selection.main.head
    // tableStartAt 只取 Table 节点起点，不构建 TableData：浮层定位只需要这个偏移。
    const from = sourceTableStartAt(update.state, head)
    if (from === null) {
      this.dom.hidden = true
      return
    }
    this.place({ doc: update.state.doc, head, from })
  }

  destroy() {
    this.dom.remove()
  }
})
