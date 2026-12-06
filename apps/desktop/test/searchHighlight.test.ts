import { EditorState, Text } from "@codemirror/state"
import { EditorView } from "@codemirror/view"
import { afterEach, describe, expect, it, vi } from "vitest"
import * as searchModule from "../src/currentDocumentSearch"
import {
  MAX_HIGHLIGHT_SCAN_CHARS,
  searchHighlightExtension,
  setSearchHighlight,
} from "../src/searchHighlight"

const mounted: { view: EditorView; parent: HTMLElement }[] = []

function mount(doc: string | Text, extra: readonly import("@codemirror/state").Extension[] = []): EditorView {
  const parent = document.createElement("div")
  document.body.appendChild(parent)
  const view = new EditorView({
    state: EditorState.create({ doc, extensions: [searchHighlightExtension, ...extra] }),
    parent,
  })
  mounted.push({ view, parent })
  return view
}

afterEach(() => {
  for (const item of mounted.splice(0)) {
    item.view.destroy()
    item.parent.remove()
  }
})

describe("searchHighlight", () => {
  it("stays empty when closed or query is empty, and highlights active vs inactive matches", () => {
    const view = mount("alpha beta alpha")
    expect(view.dom.querySelectorAll(".omd-search-match").length).toBe(0)

    view.dispatch({
      effects: setSearchHighlight.of({
        query: "alpha",
        caseSensitive: false,
        regexp: false,
        wholeWord: false,
        safeMode: false,
        activeFrom: 11,
        activeTo: 16,
      }),
    })
    expect(view.dom.querySelectorAll(".omd-search-match").length).toBe(2)
    expect(view.dom.querySelectorAll(".omd-search-match-active").length).toBe(1)

    // Clear with `null` (never boolean false).
    const clearEffect = setSearchHighlight.of(null)
    expect(clearEffect.value).toBeNull()
    view.dispatch({ effects: clearEffect })
    expect(view.dom.querySelectorAll(".omd-search-match").length).toBe(0)
  })

  it("never invokes collectViewportMatches or main-thread RegExpCursor in safe-mode regex", () => {
    const collectSpy = vi.spyOn(searchModule, "collectViewportMatches")
    const view = mount(`${"a".repeat(40)}!`)
    try {
      view.dispatch({
        effects: setSearchHighlight.of({
          query: "(a+)+$",
          caseSensitive: false,
          regexp: true,
          wholeWord: false,
          safeMode: true,
          activeFrom: 0,
          activeTo: 5,
        }),
      })
      expect(collectSpy).not.toHaveBeenCalled()
      // Active match from the worker still highlights cleanly without scanning.
      expect(view.dom.querySelectorAll(".omd-search-match-active").length).toBe(1)
    } finally {
      collectSpy.mockRestore()
    }
  })

  it("does not rescan on passive selectionSet transactions", () => {
    const collectSpy = vi.spyOn(searchModule, "collectViewportMatches")
    const view = mount("alpha beta alpha")
    try {
      view.dispatch({
        effects: setSearchHighlight.of({
          query: "alpha",
          caseSensitive: false,
          regexp: false,
          wholeWord: false,
          safeMode: false,
          activeFrom: null,
          activeTo: null,
        }),
      })
      expect(collectSpy).toHaveBeenCalledTimes(1)

      view.dispatch({ selection: { anchor: 6 } })
      view.dispatch({ selection: { anchor: 10 } })
      expect(collectSpy).toHaveBeenCalledTimes(1)
    } finally {
      collectSpy.mockRestore()
    }
  })

  it("clamps viewport highlight scans to MAX_HIGHLIGHT_SCAN_CHARS (256 KiB)", () => {
    expect(MAX_HIGHLIGHT_SCAN_CHARS).toBe(256 * 1024)
    const bigLine = `${"x".repeat(MAX_HIGHLIGHT_SCAN_CHARS + 50_000)}needle`
    const collectSpy = vi.spyOn(searchModule, "collectViewportMatches")
    const view = mount(bigLine)
    const visibleSpy = vi.spyOn(view, "visibleRanges", "get").mockReturnValue([{ from: 0, to: bigLine.length }])
    try {
      view.dispatch({
        effects: setSearchHighlight.of({
          query: "needle",
          caseSensitive: true,
          regexp: false,
          wholeWord: false,
          safeMode: false,
          activeFrom: null,
          activeTo: null,
        }),
      })
      expect(collectSpy).toHaveBeenCalledTimes(1)
      const ranges = collectSpy.mock.calls[0]?.[2] ?? []
      const totalScanned = ranges.reduce((sum, r) => sum + (r.to - r.from), 0)
      expect(totalScanned).toBe(MAX_HIGHLIGHT_SCAN_CHARS)
    } finally {
      visibleSpy.mockRestore()
      collectSpy.mockRestore()
    }
  })

  it("centers the 256 KiB highlight clamp around the caret and rescans when active match jumps outside", () => {
    const farOffset = MAX_HIGHLIGHT_SCAN_CHARS + 120_000
    const bigLine = `needle${"x".repeat(farOffset - 6)}needle ${"y".repeat(50)}needle`
    const collectSpy = vi.spyOn(searchModule, "collectViewportMatches")
    const view = mount(bigLine)
    // Simulate a huge single-line viewport spanning the entire line (> 256 KiB).
    const visibleSpy = vi.spyOn(view, "visibleRanges", "get").mockReturnValue([{ from: 0, to: bigLine.length }])
    try {
      // Park caret far past 256 KiB before opening search.
      view.dispatch({ selection: { anchor: farOffset } })
      view.dispatch({
        effects: setSearchHighlight.of({
          query: "needle",
          caseSensitive: true,
          regexp: false,
          wholeWord: false,
          safeMode: false,
          activeFrom: null,
          activeTo: null,
        }),
      })
      expect(collectSpy).toHaveBeenCalledTimes(1)
      const firstRanges = collectSpy.mock.calls[0]?.[2] ?? []
      const firstTotal = firstRanges.reduce((sum, r) => sum + (r.to - r.from), 0)
      expect(firstTotal).toBe(MAX_HIGHLIGHT_SCAN_CHARS)
      expect(firstRanges.some(r => r.from <= farOffset && r.to >= farOffset + 6)).toBe(true)
      expect(view.dom.querySelectorAll(".omd-search-match").length).toBe(2)

      // Jumping active match back to offset 0 (outside the clamped scan window) triggers a rescan.
      view.dispatch({
        effects: setSearchHighlight.of({
          query: "needle",
          caseSensitive: true,
          regexp: false,
          wholeWord: false,
          safeMode: false,
          activeFrom: 0,
          activeTo: 6,
        }),
      })
      expect(collectSpy).toHaveBeenCalledTimes(2)
      const secondRanges = collectSpy.mock.calls[1]?.[2] ?? []
      expect(secondRanges[0]?.from).toBe(0)
      expect(secondRanges[0]?.to).toBe(MAX_HIGHLIGHT_SCAN_CHARS)
    } finally {
      visibleSpy.mockRestore()
      collectSpy.mockRestore()
    }
  })
})
