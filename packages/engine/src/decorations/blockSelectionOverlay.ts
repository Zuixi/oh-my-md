import { EditorView, ViewPlugin, type ViewUpdate } from "@codemirror/view"
import { livePreviewField } from "./build"
import type { BlockWidget } from "./blockWidget"

// Live block widget instances -> wrap DOM, scoped per EditorView so side-by-side
// editors with identical Markdown never bleed overlays or mounted-widget lookups
// across views. A fallback map handles stub views without `view.dom` (unit tests),
// and `widgetOwners` lets zero-arg `WidgetType.destroy()` -> `unregisterBlockWidget`
// clean up without needing the view parameter.
const viewWraps = new WeakMap<EditorView, Map<BlockWidget, HTMLElement>>()
const fallbackWraps = new Map<BlockWidget, HTMLElement>()
const widgetOwners = new WeakMap<BlockWidget, EditorView | null>()
const liveRanges = new WeakMap<HTMLElement, { from: number; to: number }>()
// Views that currently hold at least one `.omd-block-covered` element. A collapsed
// caret can never cover a block, so an uncovered view needs no spec scan at all
// (cursor moves, blinks, typing) — only a non-empty selection or a view that is
// already covered has anything to toggle.
const coveredViews = new WeakSet<EditorView>()

function hasViewDom(view?: EditorView): view is EditorView {
  return Boolean(view && (view as { dom?: unknown }).dom instanceof HTMLElement)
}

export function registerBlockWidget(widget: BlockWidget, dom: HTMLElement, view?: EditorView) {
  if (widgetOwners.has(widget)) unregisterBlockWidget(widget)
  if (hasViewDom(view)) {
    let wraps = viewWraps.get(view)
    if (!wraps) {
      wraps = new Map()
      viewWraps.set(view, wraps)
    }
    wraps.set(widget, dom)
    widgetOwners.set(widget, view)
    return
  }
  fallbackWraps.set(widget, dom)
  widgetOwners.set(widget, null)
}

export function unregisterBlockWidget(widget: BlockWidget) {
  const owner = widgetOwners.get(widget)
  const wraps = owner ? viewWraps.get(owner) : fallbackWraps
  const dom = wraps?.get(widget)
  if (dom) liveRanges.delete(dom)
  wraps?.delete(widget)
  widgetOwners.delete(widget)
}

export function blockWidgetRange(widget: BlockWidget, view: EditorView, dom?: HTMLElement): { from: number; to: number } | null {
  const state = (view as EditorView & { state?: EditorView["state"] }).state
  if (!state || typeof state.field !== "function") return null
  const field = state.field(livePreviewField, false)
  const specs = field?.blockSpecs ?? field?.specs ?? []
  const candidates = specs.flatMap(spec => {
    if (!spec.tag.startsWith("widget:block:")) return []
    const candidate = (spec.deco.spec as { widget?: BlockWidget }).widget
    return candidate ? [{ spec, candidate }] : []
  })

  // Prefer identity before eq(): two blocks may intentionally have identical
  // source/embed values, but their DOM must stay bound to distinct ranges.
  const exact = candidates.find(({ candidate }) => candidate === widget)
  if (exact) {
    const range = { from: exact.spec.from, to: exact.spec.to }
    if (dom) liveRanges.set(dom, range)
    return range
  }

  const equalAt = (from: number) => candidates.find(({ spec, candidate }) =>
    spec.from === from &&
    candidate.constructor === widget.constructor &&
    (candidate.eq(widget) || widget.eq(candidate)))
  let matched = null
  if (dom && view.dom.contains(dom) && typeof view.posAtDOM === "function") {
    matched = equalAt(view.posAtDOM(dom)) ?? null
  }
  if (!matched && dom) {
    const cached = liveRanges.get(dom)
    if (cached) matched = equalAt(cached.from) ?? null
  }
  if (!matched) return null
  const range = { from: matched.spec.from, to: matched.spec.to }
  if (dom) liveRanges.set(dom, range)
  return range
}

const COVERED = "omd-block-covered"

export interface MountedBlockWidget {
  readonly widget: BlockWidget
  readonly dom: HTMLElement
  readonly from: number
  readonly to: number
}

function belongsToView(view: EditorView, dom: HTMLElement): boolean {
  return !view.dom || view.dom.contains(dom)
}

function findWrapInMap(
  wraps: Map<BlockWidget, HTMLElement> | undefined,
  view: EditorView,
  widget: BlockWidget,
  used: Set<HTMLElement>,
): HTMLElement | undefined {
  if (!wraps || wraps.size === 0) return undefined
  const exact = wraps.get(widget)
  if (exact && !used.has(exact) && exact.isConnected && belongsToView(view, exact)) return exact
  for (const [w, dom] of wraps) {
    if (used.has(dom) || !dom.isConnected || !belongsToView(view, dom)) continue
    if (w.constructor === widget.constructor && (w.eq(widget) || widget.eq(w))) return dom
  }
  return undefined
}

// Decoration rebuilds allocate fresh widget instances while CM pass-0 reuses DOM
// via `eq()`. Resolve exact identity first, then fall back to same-class `eq()`
// within this view's registry, tracking `used` so identical blocks stay 1:1.
function findWrap(view: EditorView, widget: BlockWidget, used: Set<HTMLElement>): HTMLElement | undefined {
  return findWrapInMap(viewWraps.get(view), view, widget, used)
    ?? findWrapInMap(fallbackWraps, view, widget, used)
}

function sweepDisconnected(wraps: Map<BlockWidget, HTMLElement> | undefined): void {
  if (!wraps || wraps.size === 0) return
  for (const [widget, dom] of wraps) {
    if (!dom.isConnected) {
      wraps.delete(widget)
      liveRanges.delete(dom)
      widgetOwners.delete(widget)
    }
  }
}

/** Mounted block widgets paired with their current `livePreviewField` document ranges. */
export function mountedBlockWidgets(view: EditorView): MountedBlockWidget[] {
  const state = (view as EditorView & { state?: EditorView["state"] }).state
  if (!state || typeof state.field !== "function") return []
  const field = state.field(livePreviewField, false)
  const specs = field?.blockSpecs ?? field?.specs ?? []
  const used = new Set<HTMLElement>()
  const mounted: MountedBlockWidget[] = []
  for (const spec of specs) {
    if (!spec.tag.startsWith("widget:block:")) continue
    const widget = (spec.deco.spec as { widget?: BlockWidget }).widget
    if (!widget) continue
    const dom = findWrap(view, widget, used)
    if (!dom) continue
    used.add(dom)
    mounted.push({ widget, dom, from: spec.from, to: spec.to })
  }
  return mounted
}

function refresh(view: EditorView, docChanged: boolean) {
  const sel = view.state.selection.main
  const wraps = viewWraps.get(view)
  // Sweep first, in both paths: a collapsed caret in an uncovered view has no state to
  // toggle, so cursor moves, blinks and typing skip the O(specs) scan entirely (a large
  // doc carries 62 000+ specs). `viewWraps` holds this view's mounted block widgets only
  // (5–20 entries), and entries can only go stale behind a document change.
  if (sel.empty && !coveredViews.has(view)) {
    if (docChanged) {
      sweepDisconnected(wraps)
      sweepDisconnected(fallbackWraps)
    }
    return
  }
  sweepDisconnected(wraps)
  sweepDisconnected(fallbackWraps)
  const field = view.state.field(livePreviewField, false)
  const specs = field?.blockSpecs ?? field?.specs ?? []
  const used = new Set<HTMLElement>()
  let anyCovered = false
  for (const spec of specs) {
    if (!spec.tag.startsWith("widget:block:")) continue
    const widget = (spec.deco.spec as { widget?: BlockWidget }).widget
    if (!widget) continue
    const dom = findWrap(view, widget, used)
    if (!dom) continue
    used.add(dom)
    liveRanges.set(dom, { from: spec.from, to: spec.to })
    const covered = sel.from <= spec.from && sel.to >= spec.to
    if (covered) anyCovered = true
    dom.classList.toggle(COVERED, covered)
  }
  if (anyCovered) coveredViews.add(view)
  else coveredViews.delete(view)
}

/**
 * 选区变化时给“被完整包含”的存活块 widget 切换 omd-block-covered 选中态覆盖。
 * 纯 DOM 操作、不产 decoration（块装饰只能来自 StateField 的约束不受影响）。
 */
export const blockSelectionOverlay = ViewPlugin.fromClass(
  class {
    constructor(view: EditorView) { refresh(view, false) }
    update(u: ViewUpdate) {
      if (u.selectionSet || u.docChanged || u.viewportChanged) refresh(u.view, u.docChanged)
    }
  },
)
