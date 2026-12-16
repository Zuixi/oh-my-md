import { describe, expect, it, vi } from "vitest"
import { EditorState } from "@codemirror/state"
import { ensureSyntaxTree, forceParsing, syntaxTreeAvailable } from "@codemirror/language"
import { EditorView } from "@codemirror/view"
import { buildLiveDecorations, collectDecorationSpecs, livePreviewField } from "../src/decorations/build"
import { icon } from "../src/decorations/icons"
import { renderedCodeSelectionRects } from "../src/decorations/widgets/codeSelectionRects"
import { renderedTableSelectionRects } from "../src/decorations/widgets/tableSelectionRects"
import { editorReferenceContext, referenceIndexExtension } from "../src/semantic/references"
import { markdownLanguageSupport } from "../src/parse/markdown"
import { tableAt } from "../src/tables/navigate"
import { makeState } from "./helpers"

function specKeys(state: EditorState): string[] {
  return state.field(livePreviewField).specs
    .map(spec => `${spec.tag}:${spec.from}:${spec.to}`)
    .sort()
}

function freshKeys(state: EditorState): string[] {
  while (!syntaxTreeAvailable(state, state.doc.length)) {
    ensureSyntaxTree(state, state.doc.length, 10_000)
  }
  return buildLiveDecorations(state).specs
    .map(spec => `${spec.tag}:${spec.from}:${spec.to}`)
    .sort()
}

describe("O(N) decoration, selection, icon, and reference parity", () => {
  it("clips 500-line nested Blockquote line walks to the query range and preserves full parity", () => {
    const lines = Array.from({ length: 500 }, (_, i) =>
      i % 3 === 0 ? `> > nested line ${i}` : `> outer line ${i}`,
    )
    const doc = `${lines.join("\n")}\n\ntail`
    const state = makeState(doc, [livePreviewField], { anchor: doc.length })
    const targetLine = state.doc.line(250)

    const lineAtSpy = vi.spyOn(state.doc, "lineAt")
    try {
      const clipped = collectDecorationSpecs(state, targetLine.from, targetLine.to)
      expect(clipped.some(s => s.tag.startsWith("line:omd-blockquote-"))).toBe(true)
      // Must not scan all 500 blockquote lines for a 1-line query.
      expect(lineAtSpy.mock.calls.length).toBeLessThan(30)

      const fullSub = collectDecorationSpecs(state, 0, state.doc.length)
        .filter(s => s.from <= targetLine.to && s.to >= targetLine.from)
        .map(s => `${s.tag}:${s.from}:${s.to}`)
      expect(clipped.map(s => `${s.tag}:${s.from}:${s.to}`)).toEqual(fullSub)
    } finally {
      lineAtSpy.mockRestore()
    }

    // Incremental edit inside line 250 must match a fresh full rebuild.
    const next = state.update({
      changes: { from: targetLine.to, insert: " edited" },
      selection: { anchor: targetLine.to + 7 },
    }).state
    expect(specKeys(next)).toEqual(freshKeys(next))
  })

  it("clips 500-line editing FencedCode line walks to the query range", () => {
    const body = Array.from({ length: 500 }, (_, i) => `const line_${i} = ${i}`).join("\n")
    const doc = `\`\`\`js\n${body}\n\`\`\`\n`
    const midLineOffset = doc.indexOf("const line_250")
    const state = makeState(doc, [], { anchor: midLineOffset })
    const targetLine = state.doc.lineAt(midLineOffset)

    const lineSpy = vi.spyOn(state.doc, "line")
    try {
      const clipped = collectDecorationSpecs(state, targetLine.from, targetLine.to)
      expect(clipped.some(s => s.tag === "line:omd-codeblock")).toBe(true)
      expect(lineSpy.mock.calls.length).toBeLessThan(10)
    } finally {
      lineSpy.mockRestore()
    }
  })

  it("filters block-covered specs in collectDecorationSpecs accurately on block-dense chunks", () => {
    const blocks = Array.from({ length: 200 }, (_, i) =>
      i % 2 === 0 ? `> ---\n> quoted **b${i}**` : `| h${i} |\n|---|\n| v${i} |`,
    ).join("\n\n")
    const state = makeState(blocks, [livePreviewField], { anchor: blocks.length })
    const full = buildLiveDecorations(state).specs
    // No non-block spec may sit strictly inside any block widget's [from, to).
    const blockSpecs = full.filter(s => s.tag.startsWith("widget:block:"))
    expect(blockSpecs.length).toBeGreaterThanOrEqual(150)
    for (const s of full) {
      if (s.tag.startsWith("widget:block:")) continue
      const covered = blockSpecs.some(b => s.from >= b.from && s.to <= b.to && s.from < b.to)
      expect(covered).toBe(false)
    }
  })

  it("clones cached SVG templates in icon() without re-parsing innerHTML per call", () => {
    // Prime cache once, then spy on innerHTML setter during subsequent calls.
    const primed = icon("check")
    expect(primed.tagName.toLowerCase()).toBe("svg")

    const proto = Element.prototype
    const desc = Object.getOwnPropertyDescriptor(proto, "innerHTML")!
    const setSpy = vi.fn(desc.set!)
    Object.defineProperty(proto, "innerHTML", { ...desc, set: setSpy })
    try {
      const a = icon("check")
      const b = icon("check")
      expect(a).not.toBe(b)
      expect(setSpy).not.toHaveBeenCalled()
    } finally {
      Object.defineProperty(proto, "innerHTML", desc)
    }
  })

  it("short-circuits semantic/references without rebuilding Map when defs are unchanged", () => {
    const defs = Array.from({ length: 50 }, (_, i) => `[ref${i}]: https://example.com/${i}`).join("\n")
    const filler = Array.from({ length: 300 }, (_, i) => `paragraph ${i} filler text`).join("\n\n")
    const doc = `intro paragraph\n\n${defs}\n\n${filler}\n`
    const state = EditorState.create({
      doc,
      extensions: [markdownLanguageSupport(), referenceIndexExtension],
    })
    const before = editorReferenceContext(state)
    const mapSetSpy = vi.spyOn(Map.prototype, "set")
    try {
      const nextState = state.update({ changes: { from: 5, insert: " edited" } }).state
      const after = editorReferenceContext(nextState)
      expect(after.resolveReference).toBe(before.resolveReference)
      expect(after.resolveReference("[ref42]")).toEqual({ href: "https://example.com/42", title: null })
      expect(mapSetSpy).not.toHaveBeenCalled()

      // Advancing syntaxTree over filler paragraphs with no definitions also keeps identity.
      mapSetSpy.mockRestore()
      const parent = document.createElement("div")
      document.body.appendChild(parent)
      const view = new EditorView({ state: nextState, parent })
      try {
        forceParsing(view, nextState.doc.length, 10_000)
        expect(editorReferenceContext(view.state).resolveReference).toBe(before.resolveReference)
      } finally {
        view.destroy()
        parent.remove()
      }
    } finally {
      mapSetSpy.mockRestore()
    }
  })

  it("slices renderedCodeSelectionRects to the selected line bounds without iterating 0..N", () => {
    const codeLines = Array.from({ length: 200 }, (_, i) => `const x_${i} = ${i}`)
    const src = codeLines.join("\n")
    const doc = `\`\`\`js\n${src}\n\`\`\`\n`
    const state = makeState(doc, [], { anchor: doc.length })

    const body = document.createElement("div")
    body.className = "omd-code-body"
    body.getBoundingClientRect = () => new DOMRect(0, 0, 500, 4000)
    const lineEls = codeLines.map((text, idx) => {
      const span = document.createElement("span")
      span.className = "line"
      span.textContent = text
      span.getBoundingClientRect = () => new DOMRect(0, idx * 20, 400, 20)
      body.appendChild(span)
      return span
    })
    document.body.appendChild(body)

    const selFrom = doc.indexOf("const x_150")
    const selTo = doc.indexOf("const x_151") + "const x_151 = 151".length
    const lineSpy = vi.spyOn(state.doc, "line")
    const rangeRectSpy = vi.spyOn(Range.prototype, "getClientRects").mockImplementation(function (this: Range) {
      const el = this.startContainer.parentElement
      const rect = el ? el.getBoundingClientRect() : new DOMRect(0, 0, 100, 20)
      return [rect] as unknown as DOMRectList
    })
    try {
      const rects = renderedCodeSelectionRects(
        state,
        src,
        body,
        { from: 0, to: doc.length - 1 },
        { from: selFrom, to: selTo },
      )
      expect(rects).toHaveLength(2)
      expect(lineSpy).toHaveBeenCalledTimes(2)
      expect(lineEls[150].textContent).toBe("const x_150 = 150")
    } finally {
      lineSpy.mockRestore()
      rangeRectSpy.mockRestore()
      body.remove()
    }

    // Plaintext <pre> fallback also slices to selected lines and preserves plainOffset.
    const plainBody = document.createElement("div")
    plainBody.className = "omd-code-body"
    plainBody.getBoundingClientRect = () => new DOMRect(0, 0, 500, 4000)
    const pre = document.createElement("pre")
    pre.textContent = src
    plainBody.appendChild(pre)
    document.body.appendChild(plainBody)
    const plainLineSpy = vi.spyOn(state.doc, "line")
    const plainRangeRectSpy = vi.spyOn(Range.prototype, "getClientRects").mockImplementation(function (this: Range) {
      return [new DOMRect(10, 0, Math.max(1, this.endOffset - this.startOffset), 20)] as unknown as DOMRectList
    })
    try {
      const plainRects = renderedCodeSelectionRects(
        state,
        src,
        plainBody,
        { from: 0, to: doc.length - 1 },
        { from: selFrom, to: selTo },
      )
      expect(plainRects).toHaveLength(2)
      expect(plainLineSpy).toHaveBeenCalledTimes(2)
    } finally {
      plainLineSpy.mockRestore()
      plainRangeRectSpy.mockRestore()
      plainBody.remove()
    }
  })

  it("hoists getComputedStyle out of the empty-cell loop in renderedTableSelectionRects", () => {
    const tableMd = [
      "| A | B | C | D |",
      "| --- | --- | --- | --- |",
      ...Array.from({ length: 6 }, () => "| | | | |"),
    ].join("\n")
    const tableData = tableAt(makeState(tableMd), 0)!.data

    const wrap = document.createElement("div")
    const body = document.createElement("div")
    body.className = "omd-block-body"
    body.getBoundingClientRect = () => new DOMRect(0, 0, 500, 500)
    const table = document.createElement("table")
    const thead = document.createElement("thead")
    const hr = document.createElement("tr")
    for (const h of ["A", "B", "C", "D"]) {
      const th = document.createElement("th")
      th.textContent = h
      th.getBoundingClientRect = () => new DOMRect(0, 0, 100, 24)
      hr.appendChild(th)
    }
    thead.appendChild(hr)
    const tbody = document.createElement("tbody")
    for (let r = 0; r < 6; r++) {
      const tr = document.createElement("tr")
      for (let c = 0; c < 4; c++) {
        const td = document.createElement("td")
        td.getBoundingClientRect = () => new DOMRect(c * 100, (r + 1) * 24, 100, 24)
        tr.appendChild(td)
      }
      tbody.appendChild(tr)
    }
    table.append(thead, tbody)
    body.appendChild(table)
    wrap.appendChild(body)
    document.body.appendChild(wrap)

    const styleSpy = vi.spyOn(globalThis, "getComputedStyle")
    try {
      const rects = renderedTableSelectionRects(
        tableData,
        wrap,
        { from: 0, to: tableMd.length },
        { from: 0, to: tableMd.length },
      )
      expect(rects.length).toBe(28)
      // Once for TH and once for TD instead of once per cell (28 calls).
      expect(styleSpy).toHaveBeenCalledTimes(2)
    } finally {
      styleSpy.mockRestore()
      wrap.remove()
    }
  })
})
