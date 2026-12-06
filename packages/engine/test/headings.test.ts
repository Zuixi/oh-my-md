import { describe, expect, it } from "vitest"
import { buildLiveDecorations, collectDecorationSpecs, livePreviewField } from "../src/decorations/build"
import { makeState } from "./helpers"

describe("headings", () => {
  it("tags heading line and hides the HeaderMark + trailing space", () => {
    // Cursor must be on a different line for the heading mark to be folded.
    // Place cursor at 'body' (line 3) so H1's mark on line 1 is collapsed.
    const doc = "# Title\n\nbody"
    let state = makeState(doc)
    state = state.update({ selection: { anchor: doc.length } }).state  // cursor on 'body' line
    const t = collectDecorationSpecs(state, 0, state.doc.length).map(d => `${d.tag}@${d.from}-${d.to}`)
    expect(t).toContain("line:omd-h1@0-0")
    expect(t).toContain("replace:HeaderMark@0-2")   // "# " hidden (cursor is on a different line)
  })

  it("keeps the HeaderMark folded even when the cursor is on the heading line", () => {
    const doc = "# Title"
    let state = makeState(doc)
    // 路线 A：光标落在标题行也折叠 —— 点击只定位光标，不显源码。
    state = state.update({ selection: { anchor: 1 } }).state
    const t = collectDecorationSpecs(state, 0, state.doc.length).map(d => `${d.tag}@${d.from}-${d.to}`)
    expect(t).toContain("replace:HeaderMark@0-2")
  })

  it("styles a Setext H1 title line and hides the underline when the cursor is away", () => {
    const doc = "Title\n=====\n\nbody"
    let state = makeState(doc)
    state = state.update({ selection: { anchor: doc.length } }).state
    const away = collectDecorationSpecs(state, 0, state.doc.length).map(d => `${d.tag}@${d.from}-${d.to}`)
    expect(away).toContain("line:omd-h1@0-0")
    expect(away).toContain("replace:HeaderMark@6-12")
  })

  it("styles a Setext H2 title line and hides the dash underline when the cursor is away", () => {
    const doc = "Title\n-----\n\nbody"
    let state = makeState(doc)
    state = state.update({ selection: { anchor: doc.length } }).state
    const away = collectDecorationSpecs(state, 0, state.doc.length).map(d => `${d.tag}@${d.from}-${d.to}`)
    expect(away).toContain("line:omd-h2@0-0")
    expect(away).toContain("replace:HeaderMark@6-12")
  })

  it("collapses the Setext underline line when the next paragraph is adjacent", () => {
    const doc = "Title\n=====\nNext"
    let state = makeState(doc)
    state = state.update({ selection: { anchor: doc.length } }).state
    const away = collectDecorationSpecs(state, 0, state.doc.length).map(d => `${d.tag}@${d.from}-${d.to}`)
    expect(away).toContain("line:omd-h1@0-0")
    expect(away).toContain("replace:HeaderMark@6-12")
  })

  it("keeps the Setext underline hidden when the cursor is on the title line", () => {
    const doc = "Title\n====="
    let state = makeState(doc)
    state = state.update({ selection: { anchor: 0 } }).state
    const t = collectDecorationSpecs(state, 0, state.doc.length).map(d => d.tag)
    expect(t).toContain("replace:HeaderMark")
    expect(t.some(tag => tag.startsWith("line:omd-h1"))).toBe(true)
  })

  it("keeps the Setext underline line editable (not block-collapsed) when the cursor is on the underline", () => {
    const doc = "Title\n====="
    let state = makeState(doc)
    state = state.update({ selection: { anchor: 6 } }).state
    const t = collectDecorationSpecs(state, 0, state.doc.length).map(d => d.tag)
    expect(t).not.toContain("replace:HeaderMark")
    expect(t.some(tag => tag.startsWith("line:omd-h1"))).toBe(true)
  })

  it("does not project a single-character '-' or '=' underline as a Setext heading", () => {
    for (const doc of ["nvp的启动时机：\n-", "Title\n="]) {
      let state = makeState(doc)
      state = state.update({ selection: { anchor: 0 } }).state
      const tags = collectDecorationSpecs(state, 0, state.doc.length).map(d => d.tag)
      expect(tags).toEqual([])
    }

    for (const [doc, expectedLine] of [["Title\n--", "line:omd-h2 omd-h-active"], ["Title\n==", "line:omd-h1 omd-h-active"]] as const) {
      let state = makeState(doc)
      state = state.update({ selection: { anchor: 0 } }).state
      const tags = collectDecorationSpecs(state, 0, state.doc.length).map(d => d.tag)
      expect(tags).toContain(expectedLine)
      expect(tags).toContain("replace:HeaderMark")
    }
  })

  it("incrementally toggles Setext underline collapse and active badge when cursor moves across lines", () => {
    const doc = "Title\n=====\n\nbody"
    let state = makeState(doc, [livePreviewField], { anchor: doc.length })
    expect(state.field(livePreviewField).specs.map(s => `${s.tag}@${s.from}-${s.to}`))
      .toEqual(buildLiveDecorations(state).specs.map(s => `${s.tag}@${s.from}-${s.to}`))

    // Move onto the Setext underline line: underline unfolds, title gets active badge.
    state = state.update({ selection: { anchor: 8 } }).state
    expect(state.field(livePreviewField).specs.map(s => `${s.tag}@${s.from}-${s.to}`))
      .toEqual(buildLiveDecorations(state).specs.map(s => `${s.tag}@${s.from}-${s.to}`))
    expect(state.field(livePreviewField).specs.map(s => s.tag)).not.toContain("replace:HeaderMark")

    // Move back to body: underline folds again and title active badge clears.
    state = state.update({ selection: { anchor: doc.length } }).state
    expect(state.field(livePreviewField).specs.map(s => `${s.tag}@${s.from}-${s.to}`))
      .toEqual(buildLiveDecorations(state).specs.map(s => `${s.tag}@${s.from}-${s.to}`))
    expect(state.field(livePreviewField).specs.map(s => s.tag)).toContain("replace:HeaderMark")
    expect(state.field(livePreviewField).specs.map(s => s.tag)).not.toContain("line:omd-h1 omd-h-active")
  })
})

describe("heading level badge", () => {
  it("adds the active line class + data-omd-h attribute only when the cursor is inside the heading", () => {
    const doc = "##### 深\n\nbody"
    let state = makeState(doc)
    state = state.update({ selection: { anchor: 6 } }).state  // cursor inside the heading text
    const inside = collectDecorationSpecs(state, 0, state.doc.length)
    const line = inside.find(d => d.tag.startsWith("line:omd-h"))!
    expect(line.tag).toBe("line:omd-h5 omd-h-active")
    expect((line.deco.spec as { class?: string }).class).toBe("omd-h5 omd-h-active")
    expect((line.deco.spec as { attributes?: Record<string, string> }).attributes)
      .toEqual({ "data-omd-h": "5" })

    state = state.update({ selection: { anchor: doc.length } }).state  // cursor on 'body'
    const away = collectDecorationSpecs(state, 0, state.doc.length)
    expect(away.find(d => d.tag.startsWith("line:omd-h"))!.tag).toBe("line:omd-h5")
  })

  it("badges Setext headings with the same level", () => {
    const doc = "Title\n=====\n\nbody"
    let state = makeState(doc)
    state = state.update({ selection: { anchor: 2 } }).state  // cursor inside title text
    const t = collectDecorationSpecs(state, 0, state.doc.length)
    const line = t.find(d => d.tag.startsWith("line:omd-h"))!
    expect(line.tag).toBe("line:omd-h1 omd-h-active")
  })

  it("places heading line decorations at line.from for quoted, listed, and indented headings", () => {
    for (const doc of ["> # Title\n\nbody", "- # Title\n\nbody", "  # Title\n\nbody"]) {
      let state = makeState(doc)
      state = state.update({ selection: { anchor: doc.length } }).state
      const line = collectDecorationSpecs(state, 0, state.doc.length)
        .find(d => d.tag.startsWith("line:omd-h1"))
      expect(line, doc).toBeTruthy()
      expect(line!.from, doc).toBe(0)
      expect(line!.to, doc).toBe(0)
    }
  })

  it("styles all title lines of a multi-line Setext heading with omd-h-active only on line 1", () => {
    const doc = "First title\nSecond title\n=====\n\nbody"
    let state = makeState(doc)
    state = state.update({ selection: { anchor: 2 } }).state
    const headingLines = collectDecorationSpecs(state, 0, state.doc.length)
      .filter(d => d.tag.startsWith("line:omd-h1"))
      .map(d => `${d.tag}@${d.from}`)
    expect(headingLines).toEqual([
      `line:omd-h1 omd-h-active@0`,
      `line:omd-h1@${state.doc.line(2).from}`,
    ])
  })
})
