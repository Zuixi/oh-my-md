/**
 * Live CodeMirror view ownership for the whole window.
 *
 * `App` used to hold four parallel refs (`hostsRef`, `viewsRef`, `viewRef`, and
 * the per-tab scale registry) and rebuilt their invariants in a dozen places.
 * This registry is the single owner of host elements and views, and adds a
 * bounded live-view budget: past `MAX_LIVE_EDITOR_VIEWS` the least recently
 * activated *clean* background tab is torn down (its text already lives in
 * `DocumentStore`) and rebuilt on return. A plain HTML host div stays mounted so
 * React keeps its DOM position; only the CodeMirror view and its DOM are released.
 */
import { EditorState, type Text } from "@codemirror/state"
import { EditorView } from "@codemirror/view"
import { isLivePreview, setLivePreview } from "@omd/engine"
import {
  cancelEditorReadingScroll,
  captureEditorReadingPosition,
  createReadingPositionStore,
  hasPendingEditorReadingScroll,
  isOriginReadingPosition,
  type ReadingPosition,
  type ReadingPositionStore,
} from "./readingPosition"

/**
 * Clean documents larger than this threshold drop their detached `EditorState`
 * on eviction (releasing the parse tree, history, and decoration fields) while
 * keeping the immutable `Text` rope so revive avoids re-splitting a huge string.
 */
export const MAX_DETACHED_STATE_CHARS = 2_000_000

export interface EvictedViewState {
  readonly anchor: number
  readonly head: number
  readonly scrollTop: number
  /**
   * The tab's own `EditorState`, kept across eviction for tabs at or below
   * `MAX_DETACHED_STATE_CHARS` so Undo/Redo history, the text rope, selection,
   * source/live mode, ordered-list normalization and every bound view callback
   * survive the round trip. Absent for large tabs (which keep `detachedDoc`)
   * and plain fake views used by unit tests.
   */
  readonly detachedState?: EditorState
  /** Immutable `Text` rope retained when a large tab drops `detachedState`. */
  readonly detachedDoc?: Text
  /** Whether the tab was in Live mode when it was evicted (decorations stripped). */
  readonly wasLive?: boolean
  readonly discarded?: boolean
}

/**
 * A live view is expensive for large documents (rope + decorations + widgets).
 * Eight keeps every ordinary multi-tab session churn-free while bounding memory
 * for a window that accumulates dozens of tabs.
 */
export const MAX_LIVE_EDITOR_VIEWS = 8

export interface EditorRegistry {
  readonly readingPositions: ReadingPositionStore
  readonly clearReadingPositions: () => void
  readonly captureReadingPosition: (tabId: number) => ReadingPosition | null
  readonly stageTabReadingPosition: (tabId: number, position: ReadingPosition | null) => void
  readonly hasStagedReadingPosition: (tabId: number) => boolean
  readonly resolveInitialPosition: (
    tabId: number,
    path: string | null,
    enabled: boolean,
  ) => ReadingPosition | undefined
  /** React host ref callback: `null` unbinds, a node binds. */
  readonly bindHost: (tabId: number, el: HTMLDivElement | null) => void
  readonly getHost: (tabId: number) => HTMLDivElement | undefined
  readonly getView: (tabId: number) => EditorView | undefined
  readonly getActiveView: () => EditorView | null
  readonly setActiveView: (tabId: number) => void
  /** Clears active view tracking (e.g. while switching to an unloaded lazy tab). */
  readonly clearActiveView: () => void
  /** Subscribes to active-view identity transitions (set/clear/revive/destroy). */
  readonly subscribeActiveView: (listener: () => void) => () => void
  /** Captures a tab's scrollTop before its host is hidden (`display: none` zeroes scrollTop). */
  readonly saveScrollTop: (tabId: number) => void
  /** Re-applies the tab's saved scrollTop after React clears `hidden` on its host. */
  readonly restoreScrollTop: (tabId: number) => void
  readonly views: () => ReadonlyMap<number, EditorView>
  readonly add: (tabId: number, view: EditorView) => void
  /** Rebuilds an evicted tab into its mounted host, restoring caret + scroll.
   *  `onReusedState` runs only when a preserved `detachedState` is re-mounted
   *  (fresh `create` already reads current settings). */
  readonly revive: (
    tabId: number,
    create: (host: HTMLDivElement, detachedDoc?: Text) => EditorView,
    onReusedState?: (view: EditorView) => void,
  ) => EditorView | null
  /** Defers revive while the target host is `hidden` so CodeMirror avoids
   *  measuring into `display: none`; runs synchronously when already visible. */
  readonly scheduleRevive: (
    tabId: number,
    run: () => (() => void) | undefined,
  ) => "ran" | "deferred" | "skipped"
  /** Executes a deferred revive once React clears `hidden` on `tabId`'s host. */
  readonly flushPendingRevive: (tabId: number) => (() => void) | undefined
  /** Whether a tab's view was released and must be revived before use. */
  readonly isEvicted: (tabId: number) => boolean
  /**
   * Drops an evicted tab's preserved `EditorState` so `revive` rebuilds it from
   * the current document text through `create`, while keeping the tab evicted
   * (it must still be rebuilt on activation, not eagerly by `ensureViews`).
   */
  readonly discardDetachedState: (tabId: number) => void
  readonly destroy: (tabId: number) => void
  readonly destroyAll: () => void
  /**
   * Tears down clean background views beyond the live budget. `flush` receives
   * the tab's final text so a pending edit is never lost with the view; when
   * `needsFlush` returns `false`, the expensive `doc.toString()` is skipped.
   */
  readonly evictOverBudget: (input: {
    readonly activeTabId: number
    readonly isEvictable: (tabId: number) => boolean
    readonly needsFlush?: (tabId: number) => boolean
    readonly flush: (tabId: number, contents: string) => void
    readonly maxLiveViews?: number
  }) => void
}

export function createEditorRegistry(): EditorRegistry {
  const hosts = new Map<number, HTMLDivElement>()
  const views = new Map<number, EditorView>()
  const lastActivatedAt = new Map<number, number>()
  const scrollTops = new Map<number, number>()
  const savedPositions = new Map<number, ReadingPosition>()
  const stagedPositions = new Map<number, ReadingPosition>()
  const readingPositions = createReadingPositionStore()
  const evicted = new Map<number, EvictedViewState>()
  const pendingRevives = new Map<number, () => (() => void) | undefined>()
  const activeViewListeners = new Set<() => void>()
  let activationClock = 0
  let activeViewId: number | null = null

  const currentActiveView = (): EditorView | null =>
    activeViewId === null ? null : views.get(activeViewId) ?? null

  const notifyIfActiveViewChanged = (before: EditorView | null): void => {
    if (currentActiveView() === before) return
    for (const listener of [...activeViewListeners]) listener()
  }

  const touch = (tabId: number): void => {
    lastActivatedAt.set(tabId, ++activationClock)
  }

  const safeCapturePosition = (view: EditorView | undefined): ReadingPosition | null => {
    try {
      return captureEditorReadingPosition(view)
    } catch {
      return null
    }
  }

  const captureViewPosition = (
    tabId: number,
    view: EditorView | undefined,
    background = false,
  ): ReadingPosition | null => {
    const live = safeCapturePosition(view)
    if (!live) return null
    const hasLayout = (view?.scrollDOM?.clientHeight ?? 0) > 0 || (view?.scrollDOM?.scrollHeight ?? 0) > 0
    const preserveViewport = (
      background
      || tabId !== activeViewId
      || Boolean(hosts.get(tabId)?.hidden)
      || hasPendingEditorReadingScroll(view)
      || (!hasLayout && !isOriginReadingPosition(live))
    ) && (view?.scrollDOM?.scrollTop ?? 0) === 0
    const prev = preserveViewport ? savedPositions.get(tabId) : undefined
    return prev
      ? { line: live.line, col: live.col, topLine: prev.topLine, topOffsetPx: prev.topOffsetPx }
      : live
  }

  const saveScrollTop = (tabId: number): void => {
    const view = views.get(tabId)
    const top = view?.scrollDOM?.scrollTop
    if (typeof top === "number") scrollTops.set(tabId, top)
    const pos = captureViewPosition(tabId, view)
    if (pos) savedPositions.set(tabId, pos)
  }

  const restoreScrollTop = (tabId: number): void => {
    const saved = scrollTops.get(tabId)
    const scrollDOM = views.get(tabId)?.scrollDOM
    if (saved !== undefined && scrollDOM) scrollDOM.scrollTop = saved
  }

  const restore = (view: EditorView, state: EvictedViewState): void => {
    cancelEditorReadingScroll(view)
    const length = docLength(view)
    const anchor = clampToDoc(state.anchor, length)
    const head = clampToDoc(state.head, length)
    const sameSelection = view.state instanceof EditorState
      && view.state.selection.main.anchor === anchor
      && view.state.selection.main.head === head
    if (!sameSelection) {
      try {
        view.dispatch({ selection: { anchor, head } })
      } catch {
      }
    }
    if (state.wasLive === false) {
      try {
        view.dispatch(setLivePreview(false))
      } catch {
      }
    }
    if (view.scrollDOM) {
      view.scrollDOM.scrollTop = state.scrollTop
      if (view.state instanceof EditorState) {
        view.requestMeasure?.({
          read: () => state.scrollTop,
          write: (top, targetView) => { targetView.scrollDOM.scrollTop = top },
        })
      }
    }
  }

  return {
    readingPositions,
    clearReadingPositions: () => {
      readingPositions.clear()
      savedPositions.clear()
      stagedPositions.clear()
    },
    captureReadingPosition: tabId => {
      const view = views.get(tabId)
      if (view) {
        const captured = captureViewPosition(tabId, view)
        if (!captured) return savedPositions.get(tabId) ?? stagedPositions.get(tabId) ?? null
        savedPositions.set(tabId, captured)
        return captured
      }
      return savedPositions.get(tabId) ?? stagedPositions.get(tabId) ?? null
    },
    stageTabReadingPosition: (tabId, position) => {
      if (!position || isOriginReadingPosition(position)) {
        stagedPositions.delete(tabId)
        savedPositions.delete(tabId)
        scrollTops.delete(tabId)
        return
      }
      stagedPositions.set(tabId, position)
    },
    hasStagedReadingPosition: tabId => stagedPositions.has(tabId),
    resolveInitialPosition: (tabId, path, enabled) => {
      if (!enabled) {
        stagedPositions.delete(tabId)
        return undefined
      }
      const resolved = stagedPositions.get(tabId)
        ?? savedPositions.get(tabId)
        ?? (path ? readingPositions.lookup(path) : undefined)
      stagedPositions.delete(tabId)
      if (!resolved) return undefined
      savedPositions.set(tabId, resolved)
      scrollTops.delete(tabId)
      return resolved
    },
    bindHost: (tabId, el) => {
      if (el) hosts.set(tabId, el)
      else hosts.delete(tabId)
    },
    getHost: tabId => hosts.get(tabId),
    getView: tabId => views.get(tabId),
    getActiveView: currentActiveView,
    setActiveView: tabId => {
      const before = currentActiveView()
      activeViewId = tabId
      touch(tabId)
      notifyIfActiveViewChanged(before)
    },
    clearActiveView: () => {
      const before = currentActiveView()
      activeViewId = null
      notifyIfActiveViewChanged(before)
    },
    subscribeActiveView: listener => {
      activeViewListeners.add(listener)
      return () => { activeViewListeners.delete(listener) }
    },
    saveScrollTop,
    restoreScrollTop,
    views: () => views,
    add: (tabId, view) => {
      const before = currentActiveView()
      pendingRevives.delete(tabId)
      views.set(tabId, view)
      touch(tabId)
      notifyIfActiveViewChanged(before)
    },
    revive: (tabId, create, onReusedState) => {
      const host = hosts.get(tabId)
      if (!host) return null
      const before = currentActiveView()
      const state = evicted.get(tabId)
      evicted.delete(tabId)
      pendingRevives.delete(tabId)
      if (state?.detachedState) {
        scrollTops.set(tabId, state.scrollTop)
        const restored = state.wasLive
          ? state.detachedState.update(setLivePreview(true)).state
          : state.detachedState
        const view = new EditorView({ state: restored, parent: host })
        views.set(tabId, view)
        touch(tabId)
        if (view.scrollDOM) view.scrollDOM.scrollTop = state.scrollTop
        onReusedState?.(view)
        notifyIfActiveViewChanged(before)
        return view
      }
      const view = create(host, state?.detachedDoc)
      views.set(tabId, view)
      touch(tabId)
      if (state && (!state.discarded || !(view.state instanceof EditorState))) {
        scrollTops.set(tabId, state.scrollTop)
        restore(view, state)
      }
      notifyIfActiveViewChanged(before)
      return view
    },
    scheduleRevive: (tabId, run) => {
      if (!evicted.has(tabId)) return "skipped"
      const host = hosts.get(tabId)
      if (!host) return "skipped"
      pendingRevives.delete(tabId)
      if (!host.hidden) {
        const afterScroll = run()
        afterScroll?.()
        return "ran"
      }
      const before = currentActiveView()
      pendingRevives.set(tabId, run)
      activeViewId = null
      notifyIfActiveViewChanged(before)
      return "deferred"
    },
    flushPendingRevive: tabId => {
      const run = pendingRevives.get(tabId)
      if (!run) return undefined
      pendingRevives.delete(tabId)
      if (!hosts.get(tabId)) return undefined
      return run()
    },
    isEvicted: tabId => evicted.has(tabId),
    discardDetachedState: tabId => {
      if (!evicted.has(tabId)) return
      evicted.set(tabId, { anchor: 0, head: 0, scrollTop: 0, discarded: true })
      scrollTops.delete(tabId)
    },
    destroy: tabId => {
      const before = currentActiveView()
      if (activeViewId === tabId) activeViewId = null
      pendingRevives.delete(tabId)
      const view = views.get(tabId)
      if (view) {
        cancelEditorReadingScroll(view)
        view.destroy()
      }
      views.delete(tabId)
      lastActivatedAt.delete(tabId)
      scrollTops.delete(tabId)
      savedPositions.delete(tabId)
      stagedPositions.delete(tabId)
      evicted.delete(tabId)
      notifyIfActiveViewChanged(before)
    },
    destroyAll: () => {
      const before = currentActiveView()
      for (const view of views.values()) {
        cancelEditorReadingScroll(view)
        view.destroy()
      }
      views.clear()
      lastActivatedAt.clear()
      scrollTops.clear()
      savedPositions.clear()
      stagedPositions.clear()
      evicted.clear()
      pendingRevives.clear()
      activeViewId = null
      notifyIfActiveViewChanged(before)
    },
    evictOverBudget: ({ activeTabId, isEvictable, needsFlush, flush, maxLiveViews }) => {
      const budget = maxLiveViews ?? MAX_LIVE_EDITOR_VIEWS
      if (views.size <= budget) return
      const before = currentActiveView()
      const candidates = [...views.keys()]
        .filter(tabId => tabId !== activeTabId && isEvictable(tabId))
        .sort((a, b) => (lastActivatedAt.get(a) ?? 0) - (lastActivatedAt.get(b) ?? 0))
      for (const tabId of candidates) {
        if (views.size <= budget) break
        const view = views.get(tabId)
        if (!view) continue
        if (!needsFlush || needsFlush(tabId)) {
          flush(tabId, view.state.doc.toString())
        }
        const captured = captureViewPosition(tabId, view, true)
        if (captured) savedPositions.set(tabId, captured)
        evicted.set(tabId, detachSnapshot(view, scrollTops.get(tabId)))
        cancelEditorReadingScroll(view)
        view.destroy()
        views.delete(tabId)
        lastActivatedAt.delete(tabId)
      }
      notifyIfActiveViewChanged(before)
    },
  }
}

/**
 * Snapshot for eviction. Ordinary CodeMirror views keep their `EditorState` with
 * live-preview decorations stripped so Undo/Redo history, rope, and mode survive
 * eviction. Clean large documents above `MAX_DETACHED_STATE_CHARS` drop the full
 * `EditorState` (releasing parse trees and history) and keep only the immutable
 * `Text` rope plus mode/selection/scroll so revive stays fast without leaking memory.
 */
function detachSnapshot(view: EditorView, savedScrollTop?: number): EvictedViewState {
  const length = docLength(view)
  const liveScrollTop = view.scrollDOM?.scrollTop ?? 0
  const base: EvictedViewState = {
    anchor: clampToDoc(view.state.selection?.main.anchor ?? 0, length),
    head: clampToDoc(view.state.selection?.main.head ?? 0, length),
    // A hidden background tab has its DOM `scrollTop` clamped to 0 by the browser;
    // prefer the pre-hide snapshot captured before `display: none` took effect.
    scrollTop: liveScrollTop > 0 ? liveScrollTop : (savedScrollTop ?? 0),
  }
  if (!(view.state instanceof EditorState)) return base
  const wasLive = view.state.field(isLivePreview, false) === true
  if (length > MAX_DETACHED_STATE_CHARS) {
    return { ...base, detachedDoc: view.state.doc, wasLive }
  }
  const detachedState = wasLive ? view.state.update(setLivePreview(false)).state : view.state
  return { ...base, detachedState, wasLive }
}

function docLength(view: EditorView): number {
  // Fake views created by the test harness expose only `toString`/`lines`.
  const length = (view.state.doc as { length?: number }).length
  return typeof length === "number" ? length : 0
}

function clampToDoc(offset: number, length: number): number {
  if (length <= 0) return 0
  return Math.max(0, Math.min(offset, length))
}
