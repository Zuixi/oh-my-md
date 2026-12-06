import type { StateEffect } from "@codemirror/state"
import type { EditorView } from "@codemirror/view"
import { widgetPointerTargetAtPoint } from "../blockSelectionLayer"

export interface DomCaretPoint {
  readonly node: Node
  readonly offset: number
}

/** `caretPositionFromPoint` (Firefox/Chrome) with the WebKit `caretRangeFromPoint` fallback. */
export function domCaretPoint(doc: Document, x: number, y: number): DomCaretPoint | null {
  const withPosition = doc as Document & {
    caretPositionFromPoint?: (px: number, py: number) => { offsetNode: Node; offset: number } | null
  }
  const position = withPosition.caretPositionFromPoint?.(x, y)
  if (position?.offsetNode) return { node: position.offsetNode, offset: position.offset }
  const withRange = doc as Document & {
    caretRangeFromPoint?: (px: number, py: number) => Range | null
  }
  const range = withRange.caretRangeFromPoint?.(x, y)
  return range ? { node: range.startContainer, offset: range.startOffset } : null
}

/** Clip `rect` against `clip`, returning `null` when the intersection is empty. */
export function clipRect(rect: DOMRectReadOnly, clip: DOMRectReadOnly): DOMRect | null {
  const left = Math.max(rect.left, clip.left)
  const right = Math.min(rect.right, clip.right)
  const top = Math.max(rect.top, clip.top)
  const bottom = Math.min(rect.bottom, clip.bottom)
  if (right <= left || bottom <= top) return null
  return new DOMRect(left, top, right - left, bottom - top)
}

/**
 * Document offset under a viewport pointer outside the initiating widget. Prefers
 * `posAtDOM` over `posAtCoords` because a just-revealed block can still be mid-measure
 * while `posAtCoords` answers from stale line blocks.
 */
export function pointerOffset(view: EditorView, x: number, y: number): number {
  const point = domCaretPoint(view.contentDOM.ownerDocument, x, y)
  if (point && view.contentDOM.contains(point.node)) {
    try {
      const pos = view.posAtDOM(point.node, point.offset)
      if (pos >= 0 && pos <= view.state.doc.length) return pos
    } catch {
      // Fall through: the DOM point may not belong to a document position.
    }
  }
  const direct = view.posAtCoords({ x, y })
  if (direct !== null) return direct
  const rect = view.contentDOM.getBoundingClientRect()
  const clamped = view.posAtCoords({
    x: Math.max(rect.left + 1, Math.min(x, rect.right - 1)),
    y: Math.max(rect.top + 1, Math.min(y, rect.bottom - 1)),
  })
  return clamped ?? view.state.selection.main.head
}

/**
 * Resolve a pointer move that left the initiating block's selectable interior:
 * - Staying inside `hostWrap` (header/padding/border/toolbar gap) returns `null` so the
 *   caller holds the previous head instead of snapping to the widget boundary.
 * - Entering another mounted widget delegates to its `sourceOffsetAtPoint`.
 * - Otherwise falls back to `pointerOffset` in the surrounding editor document.
 */
export function resolveOutsideWidgetPointer(
  view: EditorView,
  hostWrap: HTMLElement | undefined,
  clientX: number,
  clientY: number,
): number | null {
  if (hostWrap?.isConnected && typeof hostWrap.ownerDocument.elementFromPoint === "function") {
    const hit = hostWrap.ownerDocument.elementFromPoint(clientX, clientY)
    if (hit && hostWrap.contains(hit)) return null
  }
  const widget = widgetPointerTargetAtPoint(view, clientX, clientY)
  if (widget.insideWidget) return widget.offset
  return pointerOffset(view, clientX, clientY)
}

export interface BlockSelectionDragHandle {
  /** Remove every listener; no further selection update may be dispatched. */
  cancel(): void
  /** True once the gesture passed the click threshold and committed a selection. */
  readonly dragging: boolean
}

export interface BlockSelectionDragOptions {
  readonly view: EditorView
  readonly event: MouseEvent
  readonly driftPx: number
  readonly startImmediately?: boolean
  readonly initialAnchor?: number | null
  readonly initialHead?: number | null
  /**
   * Optional lazy anchor resolver run once when the pointer crosses `driftPx`.
   * Returning `null` cancels the drag instead of promoting.
   */
  readonly resolveAnchorOnPromote?: () => number | null
  /** Map a pointer move to a document offset, or `null` to hold the previous head. */
  readonly resolvePosition: (move: MouseEvent) => number | null
  /** Runs once right before the promoted move is mapped (e.g. close active cell input). */
  readonly onPromote?: () => void
  readonly promoteEffects?: readonly StateEffect<unknown>[]
  /**
   * When false (e.g. `CodeWidget`), a promoted move that still maps to `anchor` will NOT
   * dispatch a collapsed `{ anchor, head: anchor }` selection (which would flip the code
   * block into source editing).
   */
  readonly allowCollapsedPromotion?: boolean
  /** Call `event.preventDefault()`, `event.stopPropagation()`, and `view.focus()` on start. */
  readonly claimStartEvent?: boolean
  /** When `startImmediately` is true, dispatch `{ initialAnchor, initialHead }` if distinct. */
  readonly dispatchInitialIfMoved?: boolean
  /** Call `view.focus()` after dispatching the first promoted selection. */
  readonly focusOnPromote?: boolean
  /**
   * Resolve a click collapse target in read-only mode when `mouseup` finishes without
   * dragging while a non-empty selection exists.
   */
  readonly onReadOnlyClickCollapse?: () => number | null
  readonly onStart?: () => void
  readonly onEnd?: () => void
}

/** Per-view active drag cancel handle; a new press in the same view replaces only its own drag. */
const activeDrags = new WeakMap<EditorView, () => void>()

/**
 * Unified per-view pointer-drag state machine for rendered block widgets (`CodeWidget`
 * and `TableWidget`). Uses a non-capturing `window` `blur` listener so inner element focus
 * transitions never abort an active drag while genuine window blurs still cancel cleanly.
 */
export function startBlockSelectionDrag(
  options: BlockSelectionDragOptions,
): BlockSelectionDragHandle | null {
  const {
    view,
    event,
    driftPx,
    startImmediately = false,
    initialAnchor = null,
    initialHead = null,
    resolveAnchorOnPromote,
    resolvePosition,
    onPromote,
    promoteEffects,
    allowCollapsedPromotion = true,
    claimStartEvent = false,
    dispatchInitialIfMoved = false,
    focusOnPromote = false,
    onReadOnlyClickCollapse,
    onStart,
    onEnd,
  } = options
  if (event.button !== 0 || !view.dom.isConnected) return null

  const document = view.state.doc
  const origin = { x: event.clientX, y: event.clientY }
  let dragging = startImmediately
  let anchor: number | null = initialAnchor
  let head: number | null = initialHead
  let disposed = false

  // A destroyed view (or a document that changed under the gesture) invalidates every mapped
  // offset: stop instead of retargeting a new document.
  const stale = (): boolean => view.state.doc !== document || !view.dom.isConnected

  const commit = (pos: number, effects?: readonly StateEffect<unknown>[]): void => {
    if (anchor === null) return
    head = pos
    view.dispatch({
      selection: { anchor, head: pos },
      ...(effects && effects.length > 0 ? { effects } : {}),
      scrollIntoView: false,
    })
  }

  const onMove = (move: MouseEvent): void => {
    if (stale()) {
      cancel()
      return
    }
    if (!dragging) {
      const drift = Math.abs(move.clientX - origin.x) + Math.abs(move.clientY - origin.y)
      if (drift <= driftPx) return
      if (anchor === null && resolveAnchorOnPromote) {
        anchor = resolveAnchorOnPromote()
        if (anchor === null) {
          cancel()
          return
        }
      }
      dragging = true
      move.preventDefault()
      onPromote?.()
      const pos = resolvePosition(move)
      if (allowCollapsedPromotion) {
        const target = pos ?? head
        if (target !== null) commit(target, promoteEffects)
        if (focusOnPromote) view.focus()
      } else if (pos !== null && pos !== anchor) {
        commit(pos, promoteEffects)
        if (focusOnPromote) view.focus()
      }
      return
    }
    move.preventDefault()
    const pos = resolvePosition(move)
    if (pos !== null && pos !== head) commit(pos)
  }

  const cancel = (): void => {
    if (disposed) return
    disposed = true
    window.removeEventListener("mousemove", onMove, true)
    window.removeEventListener("mouseup", onUp, true)
    // Non-capturing `blur` receives only window blur, never inner element focus changes
    // (such as a table cell input blurring on promotion or focus moving inside the page).
    window.removeEventListener("blur", onDismiss)
    window.removeEventListener("keydown", onKeyDown, true)
    if (activeDrags.get(view) === cancel) {
      activeDrags.delete(view)
      onEnd?.()
    }
  }

  const onUp = (up: MouseEvent): void => {
    if (dragging) {
      up.preventDefault()
    } else if (!stale() && view.state.readOnly && !view.state.selection.main.empty) {
      const collapseTo = onReadOnlyClickCollapse?.() ?? null
      if (collapseTo !== null) {
        view.dispatch({ selection: { anchor: collapseTo }, scrollIntoView: false })
      }
    }
    cancel()
  }

  // Releasing outside the window, alt-tabbing, or Escape must end the gesture: the
  // listeners are gone, so a later move cannot drive this view again.
  const onDismiss = (): void => cancel()
  const onKeyDown = (key: KeyboardEvent): void => {
    if (key.key === "Escape") cancel()
  }

  activeDrags.get(view)?.()
  if (claimStartEvent) {
    event.preventDefault()
    event.stopPropagation()
    view.focus()
  }
  if (dispatchInitialIfMoved && startImmediately && head !== null && anchor !== null && head !== anchor) {
    commit(head)
  }
  window.addEventListener("mousemove", onMove, true)
  window.addEventListener("mouseup", onUp, true)
  window.addEventListener("blur", onDismiss)
  window.addEventListener("keydown", onKeyDown, true)
  activeDrags.set(view, cancel)
  onStart?.()
  return { cancel, get dragging() { return dragging } }
}
