import { StateEffect, StateField, type EditorState, type Extension, type Range } from "@codemirror/state"
import { Decoration, EditorView, ViewPlugin, type DecorationSet, type ViewUpdate } from "@codemirror/view"
import { collectViewportMatches, type SearchMatch, type SearchRequest } from "./currentDocumentSearch"

/** Hard cap on characters scanned per viewport highlight pass (guards huge single lines). */
export const MAX_HIGHLIGHT_SCAN_CHARS = 256 * 1024
export const MAX_HIGHLIGHT_MATCHES = 1000

export interface SearchHighlightState {
  readonly query: string
  readonly caseSensitive: boolean
  readonly regexp: boolean
  readonly wholeWord: boolean
  readonly safeMode: boolean
  readonly activeFrom: number | null
  readonly activeTo: number | null
}

/**
 * Sets or clears search highlight state. Clearing MUST use `null` (never boolean
 * `false` — see `App.largeDoc.test.tsx`'s `forcedSourceOff` spy).
 */
export const setSearchHighlight = StateEffect.define<SearchHighlightState | null>()

const MATCH_MARK = Decoration.mark({ class: "omd-search-match" })
const ACTIVE_MATCH_MARK = Decoration.mark({ class: "omd-search-match omd-search-match-active" })

const searchHighlightConfig = StateField.define<SearchHighlightState | null>({
  create: () => null,
  update(value, tr) {
    let next = value
    let effectSet = false
    for (const effect of tr.effects) {
      if (effect.is(setSearchHighlight)) {
        next = effect.value
        effectSet = true
      }
    }
    if (!effectSet && next !== null && tr.docChanged && (next.activeFrom !== null || next.activeTo !== null)) {
      return { ...next, activeFrom: null, activeTo: null }
    }
    return next
  },
})

/** Reads the current search highlight state without exposing the internal StateField. */
export function getSearchHighlightConfig(state: EditorState | null | undefined): SearchHighlightState | null {
  if (!state || typeof state.field !== "function") return null
  return state.field(searchHighlightConfig, false) ?? null
}

function sameQuery(a: SearchHighlightState | null, b: SearchHighlightState | null): boolean {
  if (!a || !b) return a === b
  return a.query === b.query
    && a.caseSensitive === b.caseSensitive
    && a.regexp === b.regexp
    && a.wholeWord === b.wholeWord
    && a.safeMode === b.safeMode
}

export function sameSearchHighlightConfig(
  a: SearchHighlightState | null,
  b: SearchHighlightState | null,
): boolean {
  if (!sameQuery(a, b)) return false
  if (!a || !b) return true
  return a.activeFrom === b.activeFrom && a.activeTo === b.activeTo
}

interface ClampedScanResult {
  readonly ranges: readonly { readonly from: number; readonly to: number }[]
  readonly clamped: boolean
  readonly windowFrom: number
  readonly windowTo: number
}

function takeBudgetFromStart(
  source: readonly { readonly from: number; readonly to: number }[],
  docLength: number,
): readonly { readonly from: number; readonly to: number }[] {
  const out: { from: number; to: number }[] = []
  let remaining = MAX_HIGHLIGHT_SCAN_CHARS
  for (const range of source) {
    if (remaining <= 0) break
    const from = Math.max(0, Math.min(range.from, docLength))
    const to = Math.max(from, Math.min(range.to, docLength, from + remaining))
    if (to > from) {
      out.push({ from, to })
      remaining -= to - from
    }
  }
  return out
}

function clampedViewportRanges(view: EditorView, config: SearchHighlightState): ClampedScanResult {
  const docLength = view.state.doc.length
  if (docLength === 0) return { ranges: [], clamped: false, windowFrom: 0, windowTo: 0 }
  const source = view.visibleRanges.length > 0
    ? view.visibleRanges
    : [{ from: 0, to: docLength }]
  let totalVisible = 0
  for (const range of source) {
    const from = Math.max(0, Math.min(range.from, docLength))
    const to = Math.max(from, Math.min(range.to, docLength))
    totalVisible += to - from
  }
  if (totalVisible <= MAX_HIGHLIGHT_SCAN_CHARS) {
    const ranges = takeBudgetFromStart(source, docLength)
    const windowFrom = ranges[0]?.from ?? 0
    const windowTo = ranges[ranges.length - 1]?.to ?? 0
    return { ranges, clamped: false, windowFrom, windowTo }
  }
  // Huge single lines (or giant visible ranges) exceed the 256 KiB scan budget;
  // center the window around the active match or selection head before intersecting
  // with visibleRanges so matches near the caret still paint.
  const focusPos = Math.max(0, Math.min(config.activeFrom ?? view.state.selection.main.head, docLength))
  const half = Math.floor(MAX_HIGHLIGHT_SCAN_CHARS / 2)
  let winFrom = Math.max(0, focusPos - half)
  const winTo = Math.min(docLength, winFrom + MAX_HIGHLIGHT_SCAN_CHARS)
  if (winTo - winFrom < MAX_HIGHLIGHT_SCAN_CHARS) {
    winFrom = Math.max(0, winTo - MAX_HIGHLIGHT_SCAN_CHARS)
  }
  const intersected: { from: number; to: number }[] = []
  let remaining = MAX_HIGHLIGHT_SCAN_CHARS
  for (const range of source) {
    if (remaining <= 0) break
    const from = Math.max(winFrom, Math.min(range.from, docLength))
    const to = Math.max(from, Math.min(winTo, range.to, docLength, from + remaining))
    if (to > from) {
      intersected.push({ from, to })
      remaining -= to - from
    }
  }
  if (intersected.length > 0) {
    return {
      ranges: intersected,
      clamped: true,
      windowFrom: intersected[0].from,
      windowTo: intersected[intersected.length - 1].to,
    }
  }
  const fallback = takeBudgetFromStart(source, docLength)
  return {
    ranges: fallback,
    clamped: true,
    windowFrom: fallback[0]?.from ?? 0,
    windowTo: fallback[fallback.length - 1]?.to ?? 0,
  }
}

function buildDecorationSet(
  docLength: number,
  matches: readonly SearchMatch[],
  activeFrom: number | null,
  activeTo: number | null,
): DecorationSet {
  const validActive = activeFrom !== null
    && activeTo !== null
    && activeFrom >= 0
    && activeTo <= docLength
    && activeFrom < activeTo
  const ranges: Range<Decoration>[] = []
  let activeIncluded = false
  for (const match of matches) {
    if (match.from < 0 || match.to > docLength || match.from >= match.to) continue
    const isActive = validActive && match.from === activeFrom && match.to === activeTo
    if (isActive) activeIncluded = true
    ranges.push((isActive ? ACTIVE_MATCH_MARK : MATCH_MARK).range(match.from, match.to))
  }
  if (validActive && !activeIncluded) {
    ranges.push(ACTIVE_MATCH_MARK.range(activeFrom, activeTo))
  }
  if (ranges.length === 0) return Decoration.none
  return Decoration.set(ranges, true)
}

const searchHighlightPlugin = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet = Decoration.none
    private cachedMatches: readonly SearchMatch[] = []
    private scanClamped = false
    private scanFrom = 0
    private scanTo = 0

    constructor(view: EditorView) {
      this.rescan(view, view.state.field(searchHighlightConfig))
    }

    update(update: ViewUpdate) {
      const prev = update.startState.field(searchHighlightConfig)
      const next = update.state.field(searchHighlightConfig)
      if (!next || next.query === "") {
        if (this.cachedMatches.length > 0 || this.decorations !== Decoration.none) {
          this.cachedMatches = []
          this.scanClamped = false
          this.decorations = Decoration.none
        }
        return
      }
      const queryChanged = !sameQuery(prev, next)
      const configChanged = !sameSearchHighlightConfig(prev, next)
      if (!queryChanged && !configChanged && !update.docChanged && !update.viewportChanged) {
        // Pure selectionSet / focus / unrelated transactions never rescan or rebuild.
        return
      }
      const activeEscapedWindow = this.scanClamped
        && next.activeFrom !== null
        && (next.activeFrom < this.scanFrom || next.activeFrom > this.scanTo)
      if (!queryChanged && !update.docChanged && !update.viewportChanged && !activeEscapedWindow) {
        // Only active match coordinates moved within the same scanned window.
        this.decorations = buildDecorationSet(
          update.state.doc.length,
          this.cachedMatches,
          next.activeFrom,
          next.activeTo,
        )
        return
      }
      this.rescan(update.view, next)
    }

    private rescan(view: EditorView, config: SearchHighlightState | null): void {
      if (!config || config.query === "") {
        this.cachedMatches = []
        this.scanClamped = false
        this.decorations = Decoration.none
        return
      }
      // Safe-mode regex never runs RegExpCursor on the main thread (guards ReDoS);
      // paint only the worker-located active match.
      if (config.safeMode && config.regexp) {
        this.cachedMatches = []
        this.scanClamped = false
        this.decorations = buildDecorationSet(
          view.state.doc.length,
          [],
          config.activeFrom,
          config.activeTo,
        )
        return
      }
      const scan = clampedViewportRanges(view, config)
      this.scanClamped = scan.clamped
      this.scanFrom = scan.windowFrom
      this.scanTo = scan.windowTo
      const request: SearchRequest = {
        query: config.query,
        caseSensitive: config.caseSensitive,
        regexp: config.regexp,
        wholeWord: config.wholeWord,
        revision: 0,
      }
      this.cachedMatches = collectViewportMatches(
        view.state.doc,
        request,
        scan.ranges,
        MAX_HIGHLIGHT_MATCHES,
      )
      this.decorations = buildDecorationSet(
        view.state.doc.length,
        this.cachedMatches,
        config.activeFrom,
        config.activeTo,
      )
    }
  },
  { decorations: v => v.decorations },
)

export const searchHighlightExtension: Extension = [searchHighlightConfig, searchHighlightPlugin]
