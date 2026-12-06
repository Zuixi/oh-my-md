import {
  EditorSelection,
  Prec,
  type EditorState,
  type SelectionRange,
} from "@codemirror/state"
import { EditorView, keymap, type Command } from "@codemirror/view"
import { blockPrefixOf, clampToContentStart, lineContentStart } from "../format/blockPrefix"
import { isLivePreview } from "../modes/livePreview"

// Keep carets out of folded line-block prefixes (`> `, `> - `, `- [ ] `) in Live mode.
//
// Why this lives in commands and pointer handlers rather than `atomicRanges`:
// repo invariants forbid line-start/cross-line atomic ranges (they break cross-line
// and drag selections). Clamping runs only in Live mode (`isLivePreview !== false`);
// Source mode leaves prefixes directly navigable.

function inLiveMode(state: EditorState): boolean {
  return state.field(isLivePreview, false) !== false
}

/**
 * Home / Shift-Home (and macOS Cmd-ArrowLeft): land at the content start after a
 * block prefix in Live mode; pass through in Source mode or on prefix-less lines.
 */
export const homeToContentStart = (extend: boolean): Command => view => {
  if (!inLiveMode(view.state)) return false
  const sel = view.state.selection.main
  const line = view.state.doc.lineAt(sel.head)
  if (blockPrefixOf(view.state, line) === null) return false
  const start = lineContentStart(view.state, line)
  if (sel.head === start && (extend || sel.empty)) return true
  view.dispatch(extend
    ? { selection: { anchor: sel.empty ? sel.head : sel.anchor, head: start }, scrollIntoView: true, userEvent: "select" }
    : { selection: { anchor: start }, scrollIntoView: true, userEvent: "select" })
  return true
}

function clampedVerticalRange(
  view: EditorView,
  range: SelectionRange,
  forward: boolean,
  extend: boolean,
): { range: SelectionRange; clamped: boolean } {
  const state = view.state
  if (!extend) {
    if (!range.empty) {
      const edge = forward ? range.to : range.from
      const clamped = clampToContentStart(state, edge)
      return { range: EditorSelection.cursor(clamped), clamped: clamped !== edge }
    }
    const moved = view.moveVertically(range, forward)
    const target = moved.head !== range.head ? moved : view.moveToLineBoundary(range, forward)
    const clamped = clampToContentStart(state, target.head)
    if (clamped === target.head) return { range: target, clamped: false }
    return {
      range: EditorSelection.cursor(clamped, target.assoc, target.bidiLevel ?? undefined, target.goalColumn),
      clamped: true,
    }
  }
  const base = range.undirectional && (range.head >= range.anchor) !== forward
    ? EditorSelection.range(range.head, range.anchor)
    : range
  const moved = view.moveVertically(base, forward)
  const clamped = clampToContentStart(state, moved.head)
  return {
    range: EditorSelection.range(base.anchor, clamped, moved.goalColumn, moved.bidiLevel ?? undefined, moved.assoc),
    clamped: clamped !== moved.head,
  }
}

/** Vertical motion in Live mode: clamp in a single dispatch while preserving `goalColumn`. */
function moveVerticallyClamped(forward: boolean, extend: boolean): Command {
  return view => {
    if (!inLiveMode(view.state)) return false
    let clampedAny = false
    const ranges = view.state.selection.ranges.map(range => {
      const result = clampedVerticalRange(view, range, forward, extend)
      if (result.clamped) clampedAny = true
      return result.range
    })
    const selection = EditorSelection.create(ranges, view.state.selection.mainIndex)
    if (selection.eq(view.state.selection, !extend)) return clampedAny
    view.dispatch({ selection, scrollIntoView: true, userEvent: "select" })
    return true
  }
}

export const caretClampKeymap = Prec.high(keymap.of([
  { key: "Home", run: homeToContentStart(false) },
  { key: "Shift-Home", run: homeToContentStart(true) },
  { key: "ArrowUp", run: moveVerticallyClamped(false, false) },
  { key: "Shift-ArrowUp", run: moveVerticallyClamped(false, true) },
  { key: "ArrowDown", run: moveVerticallyClamped(true, false) },
  { key: "Shift-ArrowDown", run: moveVerticallyClamped(true, true) },
]))

const activeMarginDrags = new WeakMap<EditorView, () => void>()

/**
 * Pointer clamping in Live mode. Only intercepts clicks landing inside a folded
 * line prefix, and attaches a lightweight drag tracker so dragging out of the left
 * margin still extends a selection smoothly instead of being swallowed.
 */
export const caretClampHandlers = EditorView.domEventHandlers({
  mousedown(event, view) {
    if (!inLiveMode(view.state)) return false
    if (event.button !== 0 || event.detail > 1) return false
    if (
      event.target instanceof Element
      && event.target.closest(".cm-editor") !== view.dom
    ) {
      return false
    }
    const pos = view.posAtCoords({ x: event.clientX, y: event.clientY })
    if (pos == null) return false
    const target = clampToContentStart(view.state, pos)
    if (target === pos) return false

    activeMarginDrags.get(view)?.()
    event.preventDefault()
    const doc = view.state.doc
    const anchor = event.shiftKey ? view.state.selection.main.anchor : target
    let head = target
    view.dispatch({ selection: { anchor, head }, userEvent: "select.pointer" })
    view.focus()

    const win = view.dom.ownerDocument.defaultView ?? window
    const cleanup = () => {
      win.removeEventListener("mousemove", onMove)
      win.removeEventListener("mouseup", cleanup)
      win.removeEventListener("blur", cleanup)
      win.removeEventListener("keydown", onKeyDown)
      if (activeMarginDrags.get(view) === cleanup) activeMarginDrags.delete(view)
    }
    const onMove = (move: MouseEvent) => {
      if (view.state.doc !== doc || !view.dom.isConnected) {
        cleanup()
        return
      }
      const raw = view.posAtCoords({ x: move.clientX, y: move.clientY }, false)
      if (raw == null) return
      const nextHead = clampToContentStart(view.state, raw)
      if (nextHead === head) return
      head = nextHead
      view.dispatch({ selection: { anchor, head }, scrollIntoView: true, userEvent: "select.pointer" })
    }
    const onKeyDown = (keyEvent: KeyboardEvent) => {
      if (keyEvent.key === "Escape") cleanup()
    }
    win.addEventListener("mousemove", onMove)
    win.addEventListener("mouseup", cleanup)
    win.addEventListener("blur", cleanup)
    win.addEventListener("keydown", onKeyDown)
    activeMarginDrags.set(view, cleanup)
    return true
  },
})
