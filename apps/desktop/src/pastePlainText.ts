import { EditorSelection } from "@codemirror/state"
import type { EditorView } from "@codemirror/view"
import { pasteTextIntoActiveTableCell } from "@omd/engine"
import { runPasteJob, type PasteJobOptions, type PasteJobTarget } from "./pasteJob"

/**
 * Insert literal plain text across every captured selection range, normalizing
 * CRLF/CR to LF first so cursor offsets match CodeMirror's LF document storage.
 */
export function dispatchPlainTextRanges(
  view: EditorView,
  target: Extract<PasteJobTarget, { kind: "active" }>,
  raw: string,
): void {
  const text = raw.replace(/\r\n?/g, "\n")
  if (!text) return
  const changes = target.ranges.map(range => ({ from: range.from, to: range.to, insert: text }))
  let delta = 0
  const cursors = target.ranges.map(range => {
    const anchor = range.from + delta + text.length
    delta += text.length - (range.to - range.from)
    return EditorSelection.cursor(anchor)
  })
  view.dispatch({
    changes,
    selection: EditorSelection.create(cursors),
    userEvent: "input.paste",
    scrollIntoView: true,
  })
}

export function pastePlainText(view: EditorView, options: PasteJobOptions): Promise<void> {
  return runPasteJob(
    view,
    options,
    async () => navigator.clipboard?.readText() ?? "",
    async (text, currentTarget) => {
      if (!text) return
      const target = currentTarget()
      if (target.kind !== "active") return
      if (pasteTextIntoActiveTableCell(view, text)) return
      dispatchPlainTextRanges(view, target, text)
    },
  )
}
