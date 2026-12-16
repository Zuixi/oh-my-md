import { EditorView, ViewPlugin, type ViewUpdate } from "@codemirror/view"
import { livePreviewField } from "./build"
import type { DecoSpec } from "./types"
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

function widgetFromSpec(spec: DecoSpec): BlockWidget | undefined {
  if (!spec.tag.startsWith("widget:block:")) return undefined
  return (spec.deco.spec as { widget?: BlockWidget }).widget
}

function sameOrEqualWidget(a: BlockWidget, b: BlockWidget): boolean {
  return a === b || (a.constructor === b.constructor && (a.eq(b) || b.eq(a)))
}

function resolveDomPos(view: EditorView, dom: HTMLElement): number | null {
  if (!view.dom || !view.dom.contains(dom) || typeof view.posAtDOM !== "function") return null
  try {
    return view.posAtDOM(dom)
  } catch {
    return null
  }
}

export function blockWidgetRange(widget: BlockWidget, view: EditorView, dom?: HTMLElement): { from: number; to: number } | null {
  const state = (view as EditorView & { state?: EditorView["state"] }).state
  if (!state || typeof state.field !== "function") return null
  const field = state.field(livePreviewField, false)
  const specs = field?.blockSpecs ?? field?.specs ?? []

  // Prefer identity before eq(): two blocks may intentionally have identical
  // source/embed values, but their DOM must stay bound to distinct ranges.
  for (const spec of specs) {
    const candidate = widgetFromSpec(spec)
    if (candidate === widget) {
      const range = { from: spec.from, to: spec.to }
      if (dom) liveRanges.set(dom, range)
      return range
    }
  }
  if (!dom) return null

  const equalAt = (from: number): { from: number; to: number } | null => {
    for (const spec of specs) {
      if (spec.from !== from) continue
      const candidate = widgetFromSpec(spec)
      if (candidate && sameOrEqualWidget(candidate, widget)) {
        return { from: spec.from, to: spec.to }
      }
    }
    return null
  }

  let matched: { from: number; to: number } | null = null
  const domPos = resolveDomPos(view, dom)
  if (domPos !== null) matched = equalAt(domPos)
  if (!matched) {
    const cached = liveRanges.get(dom)
    if (cached) matched = equalAt(cached.from)
  }
  if (!matched) return null
  liveRanges.set(dom, matched)
  return matched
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

function findSpecIndexAt(
  specs: readonly DecoSpec[],
  pos: number,
  widget: BlockWidget,
  matchedSpecs: Set<number>,
): number {
  let low = 0
  let high = specs.length
  while (low < high) {
    const mid = (low + high) >>> 1
    if (specs[mid].from < pos) low = mid + 1
    else high = mid
  }
  for (let i = low; i < specs.length && specs[i].from === pos; i++) {
    if (matchedSpecs.has(i)) continue
    const candidate = widgetFromSpec(specs[i])
    if (candidate && sameOrEqualWidget(candidate, widget)) return i
  }
  return -1
}

function resolveMountedWidgets(
  view: EditorView,
  wraps: Map<BlockWidget, HTMLElement> | undefined,
): MountedBlockWidget[] {
  const state = (view as EditorView & { state?: EditorView["state"] }).state
  if (!state || typeof state.field !== "function") return []
  const field = state.field(livePreviewField, false)
  const specs = field?.blockSpecs ?? field?.specs ?? []
  if (specs.length === 0) return []

  const mounted: MountedBlockWidget[] = []
  const matchedSpecs = new Set<number>()
  const usedDoms = new Set<HTMLElement>()
  const unmatched: { widget: BlockWidget; dom: HTMLElement }[] = []

  // Iterate mounted wraps (M) rather than all block specs (B) so unmounted blocks
  // never incur eq() or DOM containment scans on selection moves or drags.
  const matchMap = (map: Map<BlockWidget, HTMLElement> | undefined) => {
    if (!map || map.size === 0) return
    for (const [widget, dom] of map) {
      if (usedDoms.has(dom) || !dom.isConnected || !belongsToView(view, dom)) continue
      let idx = -1
      const domPos = resolveDomPos(view, dom)
      if (domPos !== null) idx = findSpecIndexAt(specs, domPos, widget, matchedSpecs)
      if (idx === -1) {
        const cached = liveRanges.get(dom)
        if (cached) idx = findSpecIndexAt(specs, cached.from, widget, matchedSpecs)
      }
      if (idx !== -1) {
        const spec = specs[idx]
        matchedSpecs.add(idx)
        usedDoms.add(dom)
        mounted.push({ widget: widgetFromSpec(spec)!, dom, from: spec.from, to: spec.to })
      } else {
        unmatched.push({ widget, dom })
      }
    }
  }
  matchMap(wraps)
  matchMap(fallbackWraps)

  if (unmatched.length > 0) {
    let remaining = unmatched.length
    const unmatchedByWidget = new Map<BlockWidget, number>()
    for (let u = 0; u < unmatched.length; u++) unmatchedByWidget.set(unmatched[u].widget, u)
    const done = new Uint8Array(unmatched.length)
    for (let i = 0; i < specs.length && remaining > 0; i++) {
      if (matchedSpecs.has(i)) continue
      const spec = specs[i]
      const candidate = widgetFromSpec(spec)
      if (!candidate) continue
      let hit = unmatchedByWidget.get(candidate)
      if (hit !== undefined && (done[hit] || usedDoms.has(unmatched[hit].dom))) hit = undefined
      if (hit === undefined) {
        for (let u = 0; u < unmatched.length; u++) {
          if (done[u] || usedDoms.has(unmatched[u].dom)) continue
          if (sameOrEqualWidget(unmatched[u].widget, candidate)) {
            hit = u
            break
          }
        }
      }
      if (hit !== undefined) {
        const entry = unmatched[hit]
        done[hit] = 1
        usedDoms.add(entry.dom)
        matchedSpecs.add(i)
        mounted.push({ widget: candidate, dom: entry.dom, from: spec.from, to: spec.to })
        remaining--
      }
    }
  }

  if (mounted.length > 1) mounted.sort((a, b) => a.from - b.from)
  return mounted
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
  const wraps = viewWraps.get(view)
  if ((!wraps || wraps.size === 0) && fallbackWraps.size === 0) return []
  return resolveMountedWidgets(view, wraps)
}

function refresh(view: EditorView, docChanged: boolean) {
  const sel = view.state.selection.main
  const wraps = viewWraps.get(view)
  if ((!wraps || wraps.size === 0) && fallbackWraps.size === 0) {
    coveredViews.delete(view)
    return
  }
  // Sweep first, in both paths: a collapsed caret in an uncovered view has no state to
  // toggle, so cursor moves, blinks and typing skip spec resolution entirely.
  if (sel.empty && !coveredViews.has(view)) {
    if (docChanged) {
      sweepDisconnected(wraps)
      sweepDisconnected(fallbackWraps)
    }
    return
  }
  sweepDisconnected(wraps)
  sweepDisconnected(fallbackWraps)
  if ((!wraps || wraps.size === 0) && fallbackWraps.size === 0) {
    coveredViews.delete(view)
    return
  }
  let anyCovered = false
  for (const { dom, from, to } of resolveMountedWidgets(view, wraps)) {
    liveRanges.set(dom, { from, to })
    const covered = sel.from <= from && sel.to >= to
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
