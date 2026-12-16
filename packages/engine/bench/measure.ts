import { EditorState, type StateEffect } from "@codemirror/state"
import { EditorView, type WidgetType } from "@codemirror/view"
import { forceParsing } from "@codemirror/language"
import { editorExtensions, buildTextFromChunks } from "../src/index"
import {
  buildLiveDecorations,
  drainPendingLiveBuild,
  LIVE_BUILD_CHUNK_CHARS,
  liveBuildChunk,
  livePreviewField,
  livePruneOutside,
  mergeRanges,
  seedLiveDecorations,
} from "../src/decorations/build"
import { setLivePreview } from "../src/modes/livePreview"
import { documentStats } from "../src/stats"
import {
  editorPerformancePolicy,
  performancePruneMarginChars,
  performanceWindowChars,
  type EditorPerformancePolicy,
} from "../src/performancePolicy"
import { nearestChunk, pendingInWindow } from "../src/decorations/buildDriver"

export const TYPING_P95_BUDGET_MS = 16
export const STATS_BUDGET_MS = 8
// Advisory per-table viewport reveal script budget: `toDOM` (wrap + toolbar) +
// microtask table DOM build (`parseCell` per cell) + `view.requestMeasure()`
// (zero `collectDecorationSpecs` decoration rebuilds). happy-dom has no layout,
// so numbers measure script cost excluding browser layout/paint.
export const TABLE_DRAW_BUDGET_MS = 16
// 估算增益下限：块 widget estimatedHeight 相对「全部按一行行高」基线的倍数。
// 修复前（estimatedHeight 缺省 -1）增益恒为 1x；20 行表格按行数外推应 ~30x。
export const ESTIMATE_GAIN_FLOOR = 5
// ⌘E 切 Live 的切换预算（source→live = compartment reconfigure + 光标种子构建，
// 成本以 LIVE_SEED_RADIUS_* 为界）：Task 1 前该路径是全量装饰构建（50MB 级秒级
// 冻结），100ms 是「切换无感」的宽松上限，两档大文档都应远低于此。
export const TOGGLE_SEED_BUDGET_MS = 100

export interface TypingLatency { p50Ms: number; p95Ms: number; samples: number }

export interface LiveToggleLatency { toggleP95Ms: number; seedP95Ms: number; samples: number }

function ranges(count: number, width: number, gap: number) {
  return Array.from({ length: count }, (_, index) => {
    const from = index * (width + gap)
    return { from, to: from + width - 1 }
  })
}

function percentile(sorted: number[], p: number): number {
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)
  return sorted[Math.max(0, idx)]
}

function baseState(doc: string, policy?: EditorPerformancePolicy | null): EditorState {
  return EditorState.create({ doc, extensions: editorExtensions({ performancePolicy: policy ?? null }) })
}

export interface TypingViewOptions {
  mode: "live" | "source"
  tree: "steady" | "complete"
  /** 逐键前同步排空 pending（bench/test 专用，生产禁止调用 drainPendingLiveBuild）。
   * 排空范围 = 当前树已覆盖的区间：与 tree:"steady" 合用时即「生产 ParseWindow
   * 已消化完」的稳态，不会把树推到 doc.length。 */
  drain?: boolean
  /** 窗口化稳态（见 syncWindowReady）：配合 policy 的窗口半径落位。 */
  safeWindow?: boolean
  /** Per-view engine policy (defaults to the legacy module globals). */
  policy?: EditorPerformancePolicy | null
  /** 初始光标位置（窗口化稳态需要落在已构建窗口内，否则测的是窗口外逐键）。 */
  caret?: number
}

/** measureTyping 的准备段（挂 view + 解析到请求的树范围 + 可选 drain/safeWindow）。
 * 调用方负责 `view.destroy()` 并移除其父容器（`view.dom.parentElement`）。 */
export function prepareTypingView(doc: string, opts: TypingViewOptions): EditorView {
  let state = baseState(doc, opts.policy)
  if (opts.mode === "source") state = state.update(setLivePreview(false)).state
  if (opts.caret !== undefined) state = state.update({ selection: { anchor: opts.caret } }).state
  const parent = document.createElement("div")
  document.body.appendChild(parent)
  const view = new EditorView({ state, parent })
  forceParsing(view, opts.tree === "complete" ? doc.length : view.viewport.to + 100000, 60000)
  // 树范围定了之后才排空：drain 只消化树已覆盖的区间，不推进解析。
  if (opts.drain) drainPendingLiveBuild(view)
  // 窗口化稳态：生产由 liveBuildDriver 的微任务/idle 通道推进，而 bench 的同步
  // 度量循环期间那些回调不会运行 —— 同步落位等价稳态后再逐键。
  if (opts.safeWindow) syncWindowReady(view)
  return view
}

/** 在文档中部连续逐键输入，度量每笔事务耗时（含增量重解析+装饰更新）。
 *
 * tree 口径（Spec 05a §10.4）：
 * - "steady"（默认）= 生产稳态：只解析到 viewport.to + 100000（镜像 CM idle worker
 *   的 Work.MaxParseAhead），大文档永远保持部分树 —— 实测 10MB/38 万行逐键 p95 1.5ms。
 * - "complete" = worst-case 上限参考：全树解析后每键的 fragment 重启随文档规模增长
 *   （1MB=23.5ms、10MB=70.6ms）。生产代码禁止制造该状态
 *   （apps/desktop/test/crossLayerNoFullTree.test.ts 护栏）。 */
export function measureTyping(
  doc: string,
  opts: TypingMeasureOptions = {},
): TypingLatency {
  const count = opts.keystrokes ?? 200
  const view = prepareTypingView(doc, {
    mode: opts.mode ?? "live",
    tree: opts.tree ?? "steady",
    drain: opts.drain,
    safeWindow: opts.safeWindow,
    policy: opts.policy,
    caret: opts.caret,
  })
  const parent = view.dom.parentElement
  let pos = opts.caret ?? Math.floor(doc.length / 2)
  const samples: number[] = []
  for (let i = 0; i < count; i++) {
    const t0 = performance.now()
    view.dispatch({ changes: { from: pos, insert: "字" }, selection: { anchor: pos + 1 } })
    samples.push(performance.now() - t0)
    pos += 1
  }
  view.destroy()
  parent?.remove()
  return latencyOf(samples, count)
}

/** Per-keystroke options of `measureTyping` / `measureTypingWithMicrotasks`. */
export interface TypingMeasureOptions {
  keystrokes?: number
  mode?: "live" | "source"
  tree?: "steady" | "complete"
  /** 窗口化稳态（需 mode:"live"）：逐键前先把「窗口内已建、窗口外归还 pending」
   * 落位（见 syncWindowReady），度量窗口为界的每键装饰映射成本。 */
  safeWindow?: boolean
  /** 逐键前同步排空当前树的 pending（见 prepareTypingView）；tree:"steady" 即
   * 生产 ParseWindow 消化完的稳态。 */
  drain?: boolean
  /** 逐键起点（默认文档中点，保持既有基准不变）。 */
  caret?: number
  /** Per-view engine policy (windowed presets shrink the build window). */
  policy?: EditorPerformancePolicy | null
}

/** `measureTyping` plus a microtask checkpoint after every keystroke: state fields and view
 * plugins that defer work (ordered-list renumbering runs in a microtask, block widgets dispatch
 * from one) settle inside the sample, so the number covers what the host actually pays per
 * keystroke instead of only the synchronous dispatch return. */
export async function measureTypingWithMicrotasks(
  doc: string,
  opts: TypingMeasureOptions = {},
): Promise<TypingLatency> {
  const count = opts.keystrokes ?? 200
  const view = prepareTypingView(doc, {
    mode: opts.mode ?? "live",
    tree: opts.tree ?? "steady",
    drain: opts.drain,
    safeWindow: opts.safeWindow,
    policy: opts.policy,
    caret: opts.caret,
  })
  const parent = view.dom.parentElement
  let pos = opts.caret ?? Math.floor(doc.length / 2)
  const samples: number[] = []
  for (let i = 0; i < count; i++) {
    const t0 = performance.now()
    view.dispatch({ changes: { from: pos, insert: "字" }, selection: { anchor: pos + 1 } })
    await Promise.resolve()
    samples.push(performance.now() - t0)
    pos += 1
  }
  view.destroy()
  parent?.remove()
  return latencyOf(samples, count)
}

function latencyOf(samples: number[], count: number): TypingLatency {
  const sorted = [...samples].sort((a, b) => a - b)
  return { p50Ms: percentile(sorted, 50), p95Ms: percentile(sorted, 95), samples: count }
}

/** 冷启动：建 state + 挂 view + 强制整树解析的总耗时。 */
export function measureColdParseMs(doc: string): number {
  const t0 = performance.now()
  const parent = document.createElement("div")
  document.body.appendChild(parent)
  const view = new EditorView({ state: baseState(doc), parent })
  forceParsing(view, doc.length, 60000)
  const ms = performance.now() - t0
  view.destroy()
  parent.remove()
  return ms
}

/** 完整树状态下整文档装饰重建（buildLiveDecorations）耗时。 */
export function measureDecoRebuildMs(state: EditorState): number {
  const t0 = performance.now()
  buildLiveDecorations(state)
  return performance.now() - t0
}

export function measureStatsMs(doc: string): number {
  const t0 = performance.now()
  documentStats(doc)
  return performance.now() - t0
}

export function measureFragmentedRangeSelection(options: {
  pendingCount: number
  regionCount: number
  iterations: number
}): number {
  const pending = ranges(options.pendingCount, 32, 32)
  const regions = ranges(options.regionCount, 16, 1000)
  const started = performance.now()
  for (let i = 0; i < options.iterations; i++) {
    const targets = pendingInWindow(pending, regions)
    if (targets.length > 0) nearestChunk(targets, regions)
  }
  return (performance.now() - started) / options.iterations
}

/** ⌘E 切 Live 的模式切换悬崖（本计划 Task 1 的动机场景）：source 稳态（挂 view、
 * steady 部分树，与 measureTyping 主口径一致）下切 Live，度量整笔切换交易的
 * 引擎成本。Task 1 前 reconfigure 即全量构建整篇装饰（50MB 级秒级冻结）；现在
 * = compartment reconfigure + 光标附近种子构建，成本以 LIVE_SEED_RADIUS_* 为
 * 界、与文档规模解耦 —— 各档数字应基本持平即验证成功。
 * 注意 StateField 值为惰性求值（槽位缓存在首次读取时才填充，非近期版本行为）：
 * state.update 本身不触发种子构建，
 * 真实 ⌘E 中种子发生在 view 更新读取装饰 facet 时 —— 故计时区间为 update +
 * field 读取（强制求值），与生产 dispatch 的实际工作量一致。同一 source state
 * 上重复采样（update 产生独立新 state，不回写 view），另单独度量
 * seedLiveDecorations 纯函数耗时作对照。 */
export function measureLiveToggleMs(doc: string): LiveToggleLatency {
  const source = EditorState.create({ doc, extensions: editorExtensions({ defaultLivePreview: false }) })
  const parent = document.createElement("div")
  document.body.appendChild(parent)
  const view = new EditorView({ state: source, parent })
  forceParsing(view, view.viewport.to + 100000, 60000)
  const steady = view.state
  const toggleSamples: number[] = []
  const seedSamples: number[] = []
  const count = 8
  for (let i = 0; i < count; i++) {
    let t0 = performance.now()
    steady.update(setLivePreview(true)).state.field(livePreviewField)
    toggleSamples.push(performance.now() - t0)
    t0 = performance.now()
    seedLiveDecorations(steady)
    seedSamples.push(performance.now() - t0)
  }
  view.destroy()
  parent.remove()
  return {
    toggleP95Ms: percentile([...toggleSamples].sort((a, b) => a - b), 95),
    seedP95Ms: percentile([...seedSamples].sort((a, b) => a - b), 95),
    samples: count,
  }
}

/** 窗口化稳态的确定性就绪（bench 专用）：同步复刻 liveBuildDriver 的收敛稳态
 * —— windowedFirstPass（可见区分片）叠加 idle 分片循环把构建窗口内 pending 排空
 * 后的净效果：pending∩构建窗口（可见段 ± 策略窗口半径，缺省 LIVE_WINDOW_CHARS）
 * 按 LIVE_BUILD_CHUNK_CHARS 切片并入同一笔 liveBuildChunk 交易，并随交易 dispatch
 * livePruneOutside（裁剪窗口 = 构建窗口再叠策略的 LIVE_PRUNE_MARGIN_CHARS 迟滞；
 * 驱动仅在确有窗口外装饰时附带该 effect，此处直接携带，无窗口外装饰时无活）。
 * bench 的同步度量循环期间微任务/idle 回调不会运行（驱动无法推进），故由本函数
 * 直接落位稳态；窗口算式与 buildDriver 同构（可见段先 mergeRanges 归并再外扩，
 * 避免多段可见区产出重叠分片；无布局宿主可见段退化为文档头小段，确定性）。
 * 树只覆盖 steady 区间：窗口内树未及的部分收不到 specs、仅移出 pending，
 * 与驱动路径行为一致。 */
export function syncWindowReady(view: EditorView): void {
  const live = view.state.field(livePreviewField, false)
  if (!live) return
  const policy = editorPerformancePolicy(view.state)
  const windowChars = performanceWindowChars(policy)
  const pruneMarginChars = performancePruneMarginChars(policy)
  const length = view.state.doc.length
  const clamp = (n: number) => Math.max(0, Math.min(length, n))
  const ranges = view.visibleRanges
  const visible = ranges.length > 0
    ? ranges.map(range => ({ from: range.from, to: Math.max(range.from, range.to - 1) }))
    : [{ from: view.state.selection.main.head, to: view.state.selection.main.head }]
  const expand = (margin: number) => mergeRanges(visible.map(region => ({
    from: clamp(region.from - margin),
    to: clamp(region.to + margin),
  })))
  const effects: StateEffect<unknown>[] = []
  for (const region of expand(windowChars)) {
    for (const range of live.pending) {
      const from = Math.max(range.from, region.from)
      const to = Math.min(range.to, region.to)
      for (let start = from; start <= to; start += LIVE_BUILD_CHUNK_CHARS) {
        effects.push(liveBuildChunk.of({ from: start, to: Math.min(to, start + LIVE_BUILD_CHUNK_CHARS - 1) }))
      }
    }
  }
  effects.push(livePruneOutside.of(expand(windowChars + pruneMarginChars)))
  view.dispatch({ effects })
}

export function budgetLine(name: string, ms: number, budgetMs: number): string {
  const verdict = ms <= budgetMs ? "OK" : `OVER BUDGET (> ${budgetMs}ms)`
  return `${name}: ${ms.toFixed(2)}ms — ${verdict}`
}

// 供 bench 用例拿到"完整树"状态：live 模式（装饰重建在 live 下才有意义）。
export function fullyParsedLiveState(doc: string): EditorState {
  const parent = document.createElement("div")
  document.body.appendChild(parent)
  const view = new EditorView({ state: baseState(doc), parent })
  forceParsing(view, doc.length, 60000)
  const state = view.state
  view.destroy()
  parent.remove()
  return state
}

/** Spec 05b 冷打开口径：字符串 ingest（EditorState.create 切行）+ view 挂载
 * + 首屏视口解析（steady 树，不推到 doc.length）。不含 IPC/读盘——那两段
 * 由 Rust 命令与 Channel 承担，engine bench 度量主线程的最后一跳。
 * mode="live"（Task 5）：live 构造 + 挂载首帧 —— 挂载时装饰 facet 首次读取
 * 强制 livePreviewField 求值（Task 1 后 = 光标种子构建，不再全量；剩余区间
 * 由 idle 分片消化，不在此同步边界内）。source 档保持历史构造（live 创建 +
 * 切 source；字段惰性求值下创建与切换都不触发种子，等价于直接 source 构造）。 */
export function measureOpenIngestMs(doc: string, mode: "source" | "live" = "source"): number {
  const t0 = performance.now()
  const state = EditorState.create({ doc, extensions: editorExtensions() })
  return mountedIngestMs(t0, state, mode)
}

/** Task 10 对照口径：IPC 分块（字符串形态）→ 分块切行组 Text → Text 构造
 * state + 挂载。与 measureOpenIngestMs 的字符串路径唯一差异是 doc 来源 ——
 * EditorState.create 收到 Text 即跳过对整串的 regex 切行。 */
export function measureOpenIngestChunksMs(
  chunks: readonly string[],
  mode: "source" | "live" = "source",
): number {
  const t0 = performance.now()
  const state = EditorState.create({ doc: buildTextFromChunks(chunks), extensions: editorExtensions() })
  return mountedIngestMs(t0, state, mode)
}

/** 切行/组 rope 助手单独计时（不含 state 构造与挂载），量度摄入路径的可剥离收益。 */
export function measureChunkedTextBuildMs(chunks: readonly string[]): number {
  const t0 = performance.now()
  buildTextFromChunks(chunks)
  return performance.now() - t0
}

function mountedIngestMs(t0: number, state: EditorState, mode: "source" | "live"): number {
  const mounted = mode === "live" ? state : state.update(setLivePreview(false)).state
  const parent = document.createElement("div")
  document.body.appendChild(parent)
  const view = new EditorView({ state: mounted, parent })
  // Teardown is O(doc) DOM work and not part of the open budget — stop the
  // clock before destroy so teardown cost cannot pollute the tier budgets.
  const elapsed = performance.now() - t0
  view.destroy()
  parent.remove()
  return elapsed
}

/** 块 widget 高度估算增益（滚动性能修复口径）：live 装饰里全部块 widget 的
 * estimatedHeight 之和，对比「缺省（-1）一行行高」基线（块数 × 行高）。修复前
 * 两者相等（gain = 1）；估算随内容规模外推后 gain ≈ 平均块行数。gain 崩回 1
 * 即 estimatedHeight 被移除（视口像素→字符换算回到严重过绘 + 测量回环）。
 * 字段值必须先排空 pending（种子只建光标附近；且挂载时树只覆盖同步初解析
 * ~3k 字符，specs 里块极少）——挂载 → 光标移文末（首块离开 blockSelected）→
 * 全树 → drainPendingLiveBuild，与 test/helpers.ts::makeState 同构。 */
export function tableEstimateGain(doc: string): {
  gain: number
  estimatedPx: number
  baselinePx: number
  blockCount: number
} {
  // 一行行高基线：默认排版 .cm-content 16px × line-height 1.6 ≈ 26px
  //（与 src/decorations/widgetHeights.ts 的标定口径一致）。
  const LINE_ONLY_BASELINE_PX = 26
  const parent = document.createElement("div")
  document.body.appendChild(parent)
  const view = new EditorView({ state: baseState(doc), parent })
  view.dispatch({ selection: { anchor: doc.length } })
  forceParsing(view, doc.length, 60000)
  drainPendingLiveBuild(view)
  const state = view.state
  view.destroy()
  parent.remove()
  const live = state.field(livePreviewField)
  const widgets = live.specs
    .filter(spec => spec.tag.startsWith("widget:block:"))
    .map(spec => (spec.deco.spec as { widget?: WidgetType }).widget)
    .filter((widget): widget is WidgetType => widget !== undefined)
  const estimatedPx = widgets.reduce((sum, widget) => sum + Math.max(0, widget.estimatedHeight), 0)
  const baselinePx = widgets.length * LINE_ONLY_BASELINE_PX
  return {
    gain: baselinePx > 0 ? estimatedPx / baselinePx : 1,
    estimatedPx,
    baselinePx,
    blockCount: widgets.length,
  }
}

/**
 * Engine-side cost sample for scrolling a table into view: calls `toDOM` on the
 * first `tables` blocks in the document (wrap + toolbar + microtask table DOM
 * build) and waits for the microtask chain to settle (`view.requestMeasure()`,
 * with zero `collectDecorationSpecs` rebuilds). Scrolling out and back in
 * repeats this work; calling `toDOM` on the same widget instances measures the
 * equivalent script cost in happy-dom (excluding layout).
 */
export async function measureTableDrawsMs(
  doc: string,
  opts: { tables?: number } = {},
): Promise<TypingLatency> {
  const limit = opts.tables ?? 8
  const parent = document.createElement("div")
  document.body.appendChild(parent)
  const view = new EditorView({ state: baseState(doc), parent })
  forceParsing(view, doc.length, 60000)
  drainPendingLiveBuild(view)
  // 等一拍：挂载/drain 排下的微任务与 idle 回调全部落定，计时窗口内无背景 dispatch。
  await new Promise(resolve => setTimeout(resolve, 0))
  const tables = view.state.field(livePreviewField).specs
    .filter(spec => spec.tag === "widget:block:table")
    .map(spec => (spec.deco.spec as { widget?: WidgetType }).widget)
    .filter((widget): widget is WidgetType => widget !== undefined)
    .slice(0, limit)
  const samples: number[] = []
  for (const widget of tables) {
    const t0 = performance.now()
    const dom = widget.toDOM(view)
    // `toDOM`'s `renderInto` builds the table DOM in `Promise.resolve().then(...)`
    // and requests `view.requestMeasure()` with zero `collectDecorationSpecs` rebuilds;
    // `setTimeout(0)` drains the full microtask chain before sampling.
    await new Promise(resolve => setTimeout(resolve, 0))
    samples.push(performance.now() - t0)
    dom.remove()
  }
  view.destroy()
  parent.remove()
  const sorted = [...samples].sort((a, b) => a - b)
  return { p50Ms: percentile(sorted, 50), p95Ms: percentile(sorted, 95), samples: samples.length }
}
