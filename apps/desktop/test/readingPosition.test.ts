import { afterEach, describe, expect, it, vi } from "vitest"
import { Text } from "@codemirror/state"
import { undoDepth } from "@codemirror/commands"
import type { EditorView } from "@codemirror/view"
import {
  MAX_READING_POSITIONS,
  captureEditorReadingPosition,
  createReadingPositionStore,
  hasPendingEditorReadingScroll,
  isOriginReadingPosition,
  parseReadingPosition,
  parseReadingPositionMap,
  readingPositionKey,
  resolveReadingScrollAnchorPos,
  resolveReadingSelection,
  scheduleEditorReadingScroll,
  type ReadingPosition,
} from "../src/readingPosition"
import { createEditor, resetEditorDocument, type CreateEditorOptions, type EditorStatus } from "../src/Editor"

const mountedViews: EditorView[] = []

function makeEditorOptions(
  doc: string | Text,
  overrides: Partial<CreateEditorOptions> = {},
): CreateEditorOptions {
  return {
    doc,
    tabId: 1,
    documentId: 1,
    getDocPath: () => "/notes/test.md",
    getDocumentId: () => 1,
    onDocumentUpdate: () => undefined,
    onError: () => undefined,
    ...overrides,
  }
}

function mountEditor(
  doc: string | Text,
  overrides: Partial<CreateEditorOptions> = {},
  host?: HTMLElement,
): { view: EditorView; parent: HTMLElement } {
  const parent = host ?? document.createElement("div")
  if (!parent.isConnected) document.body.appendChild(parent)
  const view = createEditor(parent, makeEditorOptions(doc, overrides))
  mountedViews.push(view)
  return { view, parent }
}

afterEach(() => {
  while (mountedViews.length > 0) {
    const view = mountedViews.pop()
    const parent = view?.dom.parentElement
    view?.destroy()
    parent?.remove()
  }
  delete document.documentElement.dataset.typewriter
})

describe("readingPositionKey", () => {
  it("produces a 16-character lowercase hex digest with no plaintext path fragments", () => {
    const key = readingPositionKey("/Users/alice/Documents/secret-project/roadmap.md")
    expect(key).toMatch(/^[0-9a-f]{16}$/)
    expect(key).not.toContain("secret")
    expect(key).not.toContain("roadmap")
  })

  it("maps Windows verbatim, forward-slash, drive-case, segment-case, and UNC variants to the exact same key", () => {
    const verbatim = readingPositionKey("\\\\?\\C:\\Notes\\Report.md")
    const slashLower = readingPositionKey("c:/notes/report.md")
    const backslashUpper = readingPositionKey("C:\\NOTES\\REPORT.md")
    expect(verbatim).toMatch(/^[0-9a-f]{16}$/)
    expect(verbatim).toBe(slashLower)
    expect(slashLower).toBe(backslashUpper)

    const uncUpper = readingPositionKey("\\\\SERVER\\Share\\Docs\\Report.md")
    const uncLower = readingPositionKey("//server/share/docs/report.md")
    expect(uncUpper).toBe(uncLower)
  })

  it("produces distinct keys for distinct paths", () => {
    const keys = new Set([
      readingPositionKey("/notes/a.md"),
      readingPositionKey("/notes/b.md"),
      readingPositionKey("/notes/ab.md"),
      readingPositionKey("/笔记/第一章.md"),
      readingPositionKey("/笔记/第二章.md"),
    ])
    expect(keys.size).toBe(5)
  })
})

describe("parseReadingPosition and parseReadingPositionMap", () => {
  it("identifies origin positions and clamps extreme topOffsetPx integers", () => {
    expect(isOriginReadingPosition({ line: 1, col: 0, topLine: 1, topOffsetPx: 0 })).toBe(true)
    expect(isOriginReadingPosition({ line: 2, col: 0, topLine: 1, topOffsetPx: 0 })).toBe(false)
    expect(isOriginReadingPosition({ line: 1, col: 1, topLine: 1, topOffsetPx: 0 })).toBe(false)
    expect(isOriginReadingPosition({ line: 1, col: 0, topLine: 2, topOffsetPx: 0 })).toBe(false)
    expect(isOriginReadingPosition({ line: 1, col: 0, topLine: 1, topOffsetPx: 1 })).toBe(false)

    expect(parseReadingPosition({ line: 4, col: 2, topLine: 3, topOffsetPx: -999_999 })).toEqual({
      line: 4,
      col: 2,
      topLine: 3,
      topOffsetPx: -100_000,
    })
    expect(parseReadingPosition({ line: 4, col: 2, topLine: 3, topOffsetPx: 9_999_999 })).toEqual({
      line: 4,
      col: 2,
      topLine: 3,
      topOffsetPx: 1_000_000,
    })
    expect(parseReadingPosition({ line: 0, col: 0, topLine: 1, topOffsetPx: 0 })).toBeNull()
    expect(parseReadingPosition({ line: 1, col: -1, topLine: 1, topOffsetPx: 0 })).toBeNull()
    expect(parseReadingPosition({ line: 1, col: 0, topLine: 0, topOffsetPx: 0 })).toBeNull()
    expect(parseReadingPosition({ line: 1.5, col: 0, topLine: 1, topOffsetPx: 0 })).toBeNull()
    expect(parseReadingPosition({ line: 1, col: 0, topLine: 1, topOffsetPx: 2.5 })).toBeNull()
    expect(parseReadingPosition(null)).toBeNull()
    expect(parseReadingPosition([])).toBeNull()
  })

  it("drops invalid keys, invalid values, and origin entries while capping at 128 valid entries", () => {
    const validKey = readingPositionKey("/notes/valid.md")
    const originKey = readingPositionKey("/notes/origin.md")
    const badValueKey = readingPositionKey("/notes/bad.md")
    const parsed = parseReadingPositionMap({
      [validKey]: { line: 12, col: 5, topLine: 10, topOffsetPx: 24 },
      [originKey]: { line: 1, col: 0, topLine: 1, topOffsetPx: 0 },
      [badValueKey]: { line: -3, col: 0, topLine: 1, topOffsetPx: 0 },
      "/notes/plaintext.md": { line: 8, col: 0, topLine: 8, topOffsetPx: 0 },
      "ABCDEF0123456789": { line: 8, col: 0, topLine: 8, topOffsetPx: 0 },
    })
    expect(parsed).toEqual({
      [validKey]: { line: 12, col: 5, topLine: 10, topOffsetPx: 24 },
    })

    const oversized: Record<string, ReadingPosition> = {}
    for (let i = 0; i < MAX_READING_POSITIONS + 10; i++) {
      oversized[readingPositionKey(`/notes/bulk-${i}.md`)] = { line: i + 2, col: 0, topLine: 1, topOffsetPx: 0 }
    }
    const capped = parseReadingPositionMap(oversized)
    expect(Object.keys(capped ?? {})).toHaveLength(MAX_READING_POSITIONS)
    expect(parseReadingPositionMap({})).toBeUndefined()
    expect(parseReadingPositionMap([])).toBeUndefined()
    expect(parseReadingPositionMap("bad")).toBeUndefined()
  })
})

describe("createReadingPositionStore", () => {
  it("remembers, looks up, and deletes entries when restored back to origin", () => {
    const store = createReadingPositionStore()
    const pos: ReadingPosition = { line: 15, col: 6, topLine: 10, topOffsetPx: 18 }
    store.remember("C:\\notes\\chapter.md", pos)
    expect(store.lookup("c:/notes/chapter.md")).toEqual(pos)
    expect(store.lookup(null)).toBeUndefined()
    expect(store.lookup("")).toBeUndefined()

    store.remember("\\\\?\\C:\\notes\\chapter.md", { line: 1, col: 0, topLine: 1, topOffsetPx: 0 })
    expect(store.lookup("C:\\notes\\chapter.md")).toBeUndefined()
    expect(store.snapshot()).toEqual({})
  })

  it("evicts the least-recently updated entry beyond 128 items and refreshes updated keys", () => {
    const store = createReadingPositionStore()
    for (let i = 0; i < MAX_READING_POSITIONS; i++) {
      store.remember(`/notes/doc-${i}.md`, { line: i + 2, col: 0, topLine: i + 2, topOffsetPx: 0 })
    }
    store.remember("/notes/doc-0.md", { line: 99, col: 3, topLine: 90, topOffsetPx: 12 })
    store.remember("/notes/doc-128.md", { line: 200, col: 1, topLine: 180, topOffsetPx: 4 })

    expect(Object.keys(store.snapshot())).toHaveLength(MAX_READING_POSITIONS)
    expect(store.lookup("/notes/doc-1.md")).toBeUndefined()
    expect(store.lookup("/notes/doc-0.md")).toEqual({ line: 99, col: 3, topLine: 90, topOffsetPx: 12 })
    expect(store.lookup("/notes/doc-128.md")).toEqual({ line: 200, col: 1, topLine: 180, topOffsetPx: 4 })
  })

  it("hydrates validated snapshots and clears cleanly", () => {
    const keyA = readingPositionKey("/notes/a.md")
    const keyOrigin = readingPositionKey("/notes/origin.md")
    const store = createReadingPositionStore({
      [keyA]: { line: 7, col: 2, topLine: 5, topOffsetPx: 10 },
      [keyOrigin]: { line: 1, col: 0, topLine: 1, topOffsetPx: 0 },
    })
    expect(store.lookup("/notes/a.md")).toEqual({ line: 7, col: 2, topLine: 5, topOffsetPx: 10 })
    expect(store.lookup("/notes/origin.md")).toBeUndefined()
    store.clear()
    expect(store.snapshot()).toEqual({})
  })
})

describe("resolveReadingSelection and resolveReadingScrollAnchorPos", () => {
  it("handles CRLF documents converted to Text and clamps out-of-range coordinates", () => {
    const raw = "alpha\r\nbeta line\r\ngamma"
    const doc = Text.of(raw.split(/\r\n?|\n/))
    const selExact = resolveReadingSelection(doc, { line: 2, col: 4, topLine: 2, topOffsetPx: 0 })
    expect(selExact.main.head).toBe(doc.line(2).from + 4)

    const selHigh = resolveReadingSelection(doc, { line: 999, col: 999, topLine: 999, topOffsetPx: 0 })
    expect(selHigh.main.head).toBe(doc.line(3).to)

    const selLow = resolveReadingSelection(doc, { line: -5, col: -10, topLine: -3, topOffsetPx: 0 })
    expect(selLow.main.head).toBe(0)
    expect(resolveReadingScrollAnchorPos(doc, { line: 1, col: 0, topLine: 999, topOffsetPx: 0 })).toBe(
      doc.line(3).from,
    )
  })

  it("snaps UTF-16 surrogate-pair midpoints without shifting ASCII or CJK columns", () => {
    const emojiDoc = Text.of(["a😀b", "你好世界"])
    expect(
      resolveReadingSelection(emojiDoc, { line: 1, col: 1, topLine: 1, topOffsetPx: 0 }).main.head,
    ).toBe(1)
    expect(
      resolveReadingSelection(emojiDoc, { line: 1, col: 2, topLine: 1, topOffsetPx: 0 }).main.head,
    ).toBe(1)
    expect(
      resolveReadingSelection(emojiDoc, { line: 1, col: 3, topLine: 1, topOffsetPx: 0 }).main.head,
    ).toBe(3)
    expect(
      resolveReadingSelection(emojiDoc, { line: 2, col: 2, topLine: 1, topOffsetPx: 0 }).main.head,
    ).toBe(emojiDoc.line(2).from + 2)
  })
})

describe("Editor initialPosition integration", () => {
  it("restores exact line:col on createEditor and resetEditorDocument without docChanged or undo history", () => {
    const updates: boolean[] = []
    const statuses: EditorStatus[] = []
    const doc = "first\r\nsecond line\r\nthird line here"
    const { view } = mountEditor(doc, {
      initialPosition: { line: 3, col: 6, topLine: 2, topOffsetPx: 8 },
      onDocumentUpdate: u => updates.push(u.docChanged),
      onStatusChange: s => statuses.push(s),
    })

    expect(updates).toEqual([])
    expect(undoDepth(view.state)).toBe(0)
    expect(statuses[statuses.length - 1]?.cursor).toBe("3:7")
    expect(view.state.selection.main.head).toBe(view.state.doc.line(3).from + 6)
    expect(captureEditorReadingPosition(view)).toMatchObject({ line: 3, col: 6 })

    const resetStatuses: EditorStatus[] = []
    resetEditorDocument(
      view,
      makeEditorOptions("one\ntwo\nthree\nfour", {
        initialPosition: { line: 4, col: 2, topLine: 1, topOffsetPx: 0 },
        onDocumentUpdate: u => updates.push(u.docChanged),
        onStatusChange: s => resetStatuses.push(s),
      }),
    )

    expect(updates).toEqual([])
    expect(undoDepth(view.state)).toBe(0)
    expect(resetStatuses[resetStatuses.length - 1]?.cursor).toBe("4:3")
    expect(view.state.selection.main.head).toBe(view.state.doc.line(4).from + 2)
  })

  it("does not trigger typewriterExtension to center the caret when restoring initialPosition", () => {
    document.documentElement.dataset.typewriter = "on"
    const lines = Array.from({ length: 120 }, (_, index) => `Paragraph line ${index + 1}`)
    const doc = lines.join("\n")
    const host = document.createElement("div")
    host.style.height = "300px"
    document.body.appendChild(host)

    const { view } = mountEditor(
      doc,
      {
        initialPosition: { line: 2, col: 4, topLine: 80, topOffsetPx: 12 },
      },
      host,
    )

    const selectionTransactions: number[] = []
    const originalDispatch = view.dispatch.bind(view)
    const dispatchSpy = vi.spyOn(view, "dispatch").mockImplementation((...transactions) => {
      for (const spec of transactions) {
        if (spec && typeof spec === "object" && "selection" in spec && spec.selection) {
          selectionTransactions.push(1)
        }
      }
      return originalDispatch(...transactions)
    })

    resetEditorDocument(
      view,
      makeEditorOptions(doc, {
        initialPosition: { line: 2, col: 4, topLine: 80, topOffsetPx: 12 },
      }),
    )

    expect(selectionTransactions).toEqual([])
    expect(view.state.selection.main.head).toBe(view.state.doc.line(2).from + 4)
    dispatchSpy.mockRestore()
  })

  it("keeps hidden-host scroll restoration armed without writing scrollTop=0 while hidden and aborts on user wheel", async () => {
    const lines = Array.from({ length: 60 }, (_, index) => `Line ${index + 1}`).join("\n")
    const host = document.createElement("div")
    host.hidden = true
    document.body.appendChild(host)

    const { view } = mountEditor(lines, { defaultLivePreview: false }, host)
    view.scrollDOM.scrollTop = 77
    scheduleEditorReadingScroll(view, { line: 1, col: 0, topLine: 20, topOffsetPx: 10 })
    await new Promise(resolve => setTimeout(resolve, 25))
    expect(view.scrollDOM.scrollTop).toBe(77)

    expect(hasPendingEditorReadingScroll(view)).toBe(true)
    view.scrollDOM.dispatchEvent(new Event("wheel", { bubbles: true }))
    expect(hasPendingEditorReadingScroll(view)).toBe(false)
    host.hidden = false
    view.requestMeasure()
    await new Promise(resolve => setTimeout(resolve, 25))
    expect(view.scrollDOM.scrollTop).toBe(77)
  })

  it("cleans up pending hidden-host scroll restoration when view is destroyed or programmatically jumped", () => {
    const lines = Array.from({ length: 60 }, (_, index) => `Line ${index + 1}`).join("\n")
    const hiddenHost = document.createElement("div")
    hiddenHost.hidden = true
    document.body.appendChild(hiddenHost)

    const { view: hiddenView } = mountEditor(lines, { defaultLivePreview: false }, hiddenHost)
    scheduleEditorReadingScroll(hiddenView, { line: 1, col: 0, topLine: 25, topOffsetPx: 8 })
    expect(hasPendingEditorReadingScroll(hiddenView)).toBe(true)
    hiddenView.destroy()
    expect(hasPendingEditorReadingScroll(hiddenView)).toBe(false)
    hiddenHost.remove()

    const { view: liveView } = mountEditor(lines, {
      initialPosition: { line: 2, col: 0, topLine: 30, topOffsetPx: 4 },
    })
    expect(hasPendingEditorReadingScroll(liveView)).toBe(true)
    liveView.dispatch({ selection: { anchor: liveView.state.doc.line(10).from }, scrollIntoView: true })
    expect(hasPendingEditorReadingScroll(liveView)).toBe(false)
  })
})
