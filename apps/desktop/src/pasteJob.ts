import type { EditorView } from "@codemirror/view"
import type { PasteRange } from "@omd/engine"
import {
  clearPasteBookmark,
  pasteBookmarks,
  pasteViewDestroyed,
  readPasteBookmark,
  startPasteBookmark,
  type PasteBookmarkHandle,
} from "./pasteBookmark"

export interface PasteJobOptions {
  readonly getTabId: () => number
  readonly getDocumentId: () => number
  readonly getDocPath: () => string | null
  readonly onError: (message: string) => void
}

export interface PasteJobConfig {
  /** Explicit target ranges (e.g. drop coordinates) instead of `view.state.selection.ranges`. */
  readonly ranges?: readonly PasteRange[]
}

export type PasteJobTarget =
  | { readonly kind: "active"; readonly ranges: readonly PasteRange[]; readonly documentPath: string | null }
  | { readonly kind: "cancelled" }

const queues = new WeakMap<EditorView, Promise<void>>()

function initialRanges(view: EditorView, config?: PasteJobConfig): readonly PasteRange[] {
  if (config?.ranges && config.ranges.length > 0) return config.ranges
  const selection = view.state.selection as {
    ranges?: readonly { from: number; to: number }[]
    main?: { from: number; to: number }
  } | undefined
  if (Array.isArray(selection?.ranges) && selection.ranges.length > 0) {
    return selection.ranges.map(range => ({ from: range.from, to: range.to }))
  }
  if (selection?.main) {
    return [{ from: selection.main.from, to: selection.main.to }]
  }
  return [{ from: 0, to: 0 }]
}

function hasPasteBookmarkField(view: EditorView): boolean {
  const state = view.state as { field?: typeof view.state.field }
  return typeof state.field === "function" && state.field(pasteBookmarks, false) !== undefined
}

export function runPasteJob<T>(
  view: EditorView,
  options: PasteJobOptions,
  acquire: () => Promise<T>,
  apply: (payload: T, currentTarget: () => PasteJobTarget) => Promise<void>,
  config?: PasteJobConfig,
): Promise<void> {
  if (view.state.readOnly || pasteViewDestroyed(view)) return Promise.resolve()

  const tabId = options.getTabId()
  const documentId = options.getDocumentId()
  const documentPath = options.getDocPath()
  const capturedRanges = initialRanges(view, config)
  const useBookmarks = hasPasteBookmarkField(view)
  const initialDoc = view.state.doc
  const handles = useBookmarks
    ? capturedRanges.map(range => startPasteBookmark(view, range.from, range.to))
    : []

  let acquisition: Promise<T>
  try {
    acquisition = acquire()
  } catch (error) {
    acquisition = Promise.reject(error)
  }
  const settled = acquisition.then(
    value => ({ ok: true as const, value }),
    error => ({ ok: false as const, error }),
  )

  const currentTarget = (): PasteJobTarget => {
    if (
      pasteViewDestroyed(view) ||
      view.state.readOnly ||
      options.getTabId() !== tabId ||
      options.getDocumentId() !== documentId ||
      options.getDocPath() !== documentPath
    ) return { kind: "cancelled" }
    if (!useBookmarks) {
      if (view.state.doc !== initialDoc) return { kind: "cancelled" }
      return { kind: "active", ranges: capturedRanges, documentPath }
    }
    const ranges: PasteRange[] = []
    for (const handle of handles) {
      const range = readPasteBookmark(view.state, handle)
      if (!range || range.kind !== "active") return { kind: "cancelled" }
      ranges.push({ from: range.from, to: range.to })
    }
    return { kind: "active", ranges, documentPath }
  }

  const predecessor = queues.get(view) ?? Promise.resolve()
  const job = predecessor.catch(() => undefined).then(async () => {
    const result = await settled
    if (!result.ok) throw result.error
    await apply(result.value, currentTarget)
  }).catch(error => {
    options.onError(error instanceof Error ? error.message : String(error))
  }).finally(() => {
    for (const handle of handles) clearHandle(view, handle)
  })
  queues.set(view, job)
  return job
}

function clearHandle(view: EditorView, handle: PasteBookmarkHandle): void {
  if (!pasteViewDestroyed(view)) clearPasteBookmark(view, handle)
}
