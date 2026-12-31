import { EditorSelection, EditorState, type Text } from "@codemirror/state"
import type { EditorView } from "@codemirror/view"
import { recoveryKeyHash } from "./session"
import { comparablePath, isWindowsPath } from "./workspace"

export const MAX_READING_POSITIONS = 128

const MIN_TOP_OFFSET_PX = -100_000
const MAX_TOP_OFFSET_PX = 1_000_000
const READING_POSITION_KEY_PATTERN = /^[0-9a-f]{16}$/
const READING_SCROLL_MEASURE_KEY = {}
const DOM_ABORT_EVENTS = ["mousedown", "keydown", "touchstart"] as const
const activeScrollRestores = new WeakMap<EditorView, () => void>()

export interface ReadingPosition {
  readonly line: number
  readonly col: number
  readonly topLine: number
  readonly topOffsetPx: number
}

export type ReadingPositionMap = Readonly<Record<string, ReadingPosition>>

export interface ReadingPositionStore {
  readonly lookup: (path: string | null | undefined) => ReadingPosition | undefined
  readonly remember: (path: string | null | undefined, position: ReadingPosition | null | undefined) => void
  readonly hydrate: (persisted: ReadingPositionMap | undefined) => void
  readonly snapshot: () => ReadingPositionMap
  readonly clear: () => void
}

export function readingPositionKey(path: string): string {
  const normalized = comparablePath(path)
  return recoveryKeyHash(isWindowsPath(path) ? normalized.toLowerCase() : normalized)
}

export function isOriginReadingPosition(position: ReadingPosition): boolean {
  return position.line <= 1 && position.col <= 0 && position.topLine <= 1 && position.topOffsetPx <= 0
}

export function parseReadingPosition(raw: unknown): ReadingPosition | null {
  if (!isPlainRecord(raw)) return null
  if (!isSafeIntAtLeast(raw.line, 1) || !isSafeIntAtLeast(raw.col, 0) || !isSafeIntAtLeast(raw.topLine, 1)) {
    return null
  }
  if (typeof raw.topOffsetPx !== "number" || !Number.isInteger(raw.topOffsetPx)) return null
  const clampedOffset = Math.max(MIN_TOP_OFFSET_PX, Math.min(MAX_TOP_OFFSET_PX, raw.topOffsetPx))
  return {
    line: raw.line,
    col: raw.col,
    topLine: raw.topLine,
    topOffsetPx: clampedOffset || 0,
  }
}

export function parseReadingPositionMap(raw: unknown): ReadingPositionMap | undefined {
  if (!isPlainRecord(raw)) return undefined
  const kept = new Map<string, ReadingPosition>()
  for (const [key, value] of Object.entries(raw)) {
    if (!READING_POSITION_KEY_PATTERN.test(key)) continue
    const parsed = parseReadingPosition(value)
    if (parsed && !isOriginReadingPosition(parsed)) setBoundedEntry(kept, key, parsed)
  }
  return kept.size === 0 ? undefined : Object.fromEntries(kept)
}

export function createReadingPositionStore(initial?: ReadingPositionMap): ReadingPositionStore {
  const entries = new Map<string, ReadingPosition>()
  const hydrate = (persisted: ReadingPositionMap | undefined): void => {
    entries.clear()
    const validated = parseReadingPositionMap(persisted)
    if (!validated) return
    for (const [key, value] of Object.entries(validated)) entries.set(key, value)
  }
  if (initial) hydrate(initial)
  return {
    lookup: path => (path ? entries.get(readingPositionKey(path)) : undefined),
    remember(path, position) {
      if (!path) return
      const key = readingPositionKey(path)
      if (!position || isOriginReadingPosition(position)) {
        entries.delete(key)
        return
      }
      setBoundedEntry(entries, key, position)
    },
    hydrate,
    snapshot: () => Object.fromEntries(entries),
    clear: () => entries.clear(),
  }
}

export function resolveReadingSelection(doc: Text, position: ReadingPosition): EditorSelection {
  const targetLine = doc.line(Math.max(1, Math.min(position.line, doc.lines)))
  let safeCol = Math.max(0, Math.min(position.col, targetLine.length))
  if (safeCol > 0 && safeCol < targetLine.length && (targetLine.text.codePointAt(safeCol - 1) ?? 0) > 0xffff) {
    safeCol -= 1
  }
  return EditorSelection.single(targetLine.from + safeCol)
}

export function resolveReadingScrollAnchorPos(doc: Text, position: ReadingPosition): number {
  return doc.line(Math.max(1, Math.min(position.topLine, doc.lines))).from
}

export function captureEditorReadingPosition(view: EditorView | null | undefined): ReadingPosition | null {
  if (!view || !(view.state instanceof EditorState)) return null
  const head = view.state.selection.main.head
  const caret = view.state.doc.lineAt(head)
  const scrollTop = view.scrollDOM?.scrollTop ?? 0
  if (scrollTop <= 0 || typeof view.lineBlockAtHeight !== "function") {
    return { line: caret.number, col: head - caret.from, topLine: 1, topOffsetPx: 0 }
  }
  const padTop = view.documentPadding?.top ?? 0
  const block = view.lineBlockAtHeight(Math.max(0, scrollTop - padTop))
  return {
    line: caret.number,
    col: head - caret.from,
    topLine: view.state.doc.lineAt(block.from).number,
    topOffsetPx: Math.round(scrollTop - (padTop + block.top)) || 0,
  }
}

export function hasPendingEditorReadingScroll(view: EditorView | null | undefined): boolean {
  return Boolean(view && activeScrollRestores.has(view))
}

export function cancelEditorReadingScroll(view: EditorView | null | undefined): void {
  if (view) activeScrollRestores.get(view)?.()
}

export function scheduleEditorReadingScroll(view: EditorView, position: ReadingPosition): void {
  cancelEditorReadingScroll(view)
  if (position.topLine <= 1 && position.topOffsetPx <= 0) {
    if (view.scrollDOM) view.scrollDOM.scrollTop = 0
    return
  }
  if (!view.scrollDOM || !view.dom || typeof view.requestMeasure !== "function") return
  let cancelled = false
  let settled = false
  let observer: MutationObserver | null = null
  const cleanup = (): void => {
    if (cancelled) return
    cancelled = true
    observer?.disconnect()
    observer = null
    view.scrollDOM.removeEventListener("wheel", cleanup, true)
    for (const evt of DOM_ABORT_EVENTS) view.dom.removeEventListener(evt, cleanup, true)
    if (activeScrollRestores.get(view) === cleanup) activeScrollRestores.delete(view)
  }
  const request = {
    key: READING_SCROLL_MEASURE_KEY,
    read(v: EditorView) {
      if (cancelled || !v.dom.isConnected) {
        cleanup()
        return null
      }
      const hidden = v.dom.closest("[hidden]")
      if (hidden) {
        observer?.disconnect()
        observer = new MutationObserver(() => {
          observer?.disconnect()
          observer = null
          if (!cancelled) v.requestMeasure(request)
        })
        observer.observe(hidden, { attributes: true, attributeFilter: ["hidden"] })
        return null
      }
      const padTop = v.documentPadding?.top ?? 0
      const block = v.lineBlockAt(resolveReadingScrollAnchorPos(v.state.doc, position))
      const clamped = Math.max(-padTop, Math.min(position.topOffsetPx, block.height))
      return { targetTop: Math.max(0, Math.round(padTop + block.top + clamped)), settle: !settled }
    },
    write(result: { targetTop: number; settle: boolean } | null, v: EditorView) {
      if (cancelled || !v.dom.isConnected) {
        cleanup()
        return
      }
      if (!result || v.dom.closest("[hidden]")) return
      v.scrollDOM.scrollTop = result.targetTop
      if (!result.settle) {
        cleanup()
        return
      }
      settled = true
      queueMicrotask(() => {
        if (cancelled || !v.dom.isConnected) {
          cleanup()
          return
        }
        v.requestMeasure(request)
      })
    },
  }
  activeScrollRestores.set(view, cleanup)
  view.scrollDOM.addEventListener("wheel", cleanup, { capture: true, passive: true })
  for (const evt of DOM_ABORT_EVENTS) view.dom.addEventListener(evt, cleanup, { capture: true, passive: true })
  view.requestMeasure(request)
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function isSafeIntAtLeast(value: unknown, min: number): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= min
}

function setBoundedEntry(map: Map<string, ReadingPosition>, key: string, value: ReadingPosition): void {
  map.delete(key)
  map.set(key, value)
  const oldest = map.size > MAX_READING_POSITIONS ? map.keys().next().value : undefined
  if (oldest !== undefined) map.delete(oldest)
}
