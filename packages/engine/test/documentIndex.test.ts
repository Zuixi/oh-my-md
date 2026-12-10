import { ChangeSet, EditorState, Text } from "@codemirror/state"
import { syntaxTree } from "@codemirror/language"
import { describe, expect, it } from "vitest"
import {
  collectOutline,
  createDocumentIndexEngine,
  documentStats,
  documentStatsForText,
  editorExtensions,
  editorReferenceContext,
  findAnchorPosition,
  findFootnoteDefinitionPosition,
  findFootnoteReferencePosition,
  footnoteDefinitionPosition,
  headingPositionForAnchor,
  setExternalReferences,
} from "../src/index"

function buildLongArticle(): string {
  const filler = "Writing clearly requires concrete examples, specific details, and honest editing. ".repeat(40)
  return [
    "---",
    "title: Long Article",
    "---",
    "",
    "See ![arch][diagram] and note[^tail] and [jump](#bottom-anchor).",
    "",
    filler,
    "",
    "## Useful",
    "",
    filler,
    "",
    "## Clear",
    "",
    filler,
    "",
    "## Yours with [guide][ref-guide]",
    "",
    filler,
    "",
    '## <a id="bottom-anchor"></a>Making it',
    "",
    filler,
    "",
    "## Getting it on the page",
    "",
    "[diagram]: https://example.com/arch.png \"Diagram\"",
    "[ref-guide]: https://example.com/guide",
    "[^tail]: Footnote defined at the very bottom.",
  ].join("\n")
}

describe("DocumentIndexEngine", () => {
  it("extracts headings, references, anchors, footnotes, and stats in one complete pass", () => {
    const doc = buildLongArticle()
    const engine = createDocumentIndexEngine()
    engine.open("tab-1", Text.of(doc.split("\n")))

    const snapshot = engine.computeSync("tab-1")
    expect(snapshot).not.toBeNull()
    expect(snapshot!.docLength).toBe(doc.length)
    expect(snapshot!.headings.map(h => h.text)).toEqual([
      "Useful",
      "Clear",
      "Yours with guide",
      "Making it",
      "Getting it on the page",
    ])
    expect(findAnchorPosition(snapshot!, "#getting-it-on-the-page")).toBe(doc.indexOf("## Getting it on the page"))
    expect(findAnchorPosition(snapshot!, "#bottom-anchor")).toBe(doc.indexOf('<a id="bottom-anchor">'))
    expect(findFootnoteDefinitionPosition(snapshot!, "tail")).toBe(doc.indexOf("[^tail]:"))
    expect(findFootnoteReferencePosition(snapshot!, "tail")).toBe(doc.indexOf("[^tail]"))
    expect(snapshot!.references.map(r => r.label)).toEqual(["diagram", "ref-guide"])
    expect(snapshot!.stats).toEqual(documentStats(doc))
  })

  it("supports cooperative time-sliced stepping without losing completeness", () => {
    const sections = Array.from(
      { length: 40 },
      (_, index) => `## Section ${index + 1}\n\nParagraph ${index + 1} content.`,
    )
    const doc = sections.join("\n\n")
    let tick = 0
    const engine = createDocumentIndexEngine({ now: () => (tick += 20) })
    engine.open("tab-slice", Text.of(doc.split("\n")))

    let progressSteps = 0
    let readySnapshot = null
    for (let i = 0; i < 10_000; i += 1) {
      const result = engine.step("tab-slice", 1)
      if (result.kind === "progress") {
        progressSteps += 1
        continue
      }
      if (result.kind === "ready") {
        readySnapshot = result.snapshot
        break
      }
      throw new Error(`unexpected step kind: ${result.kind}`)
    }
    expect(progressSteps).toBeGreaterThan(0)
    expect(readySnapshot?.headings).toHaveLength(40)
    expect(readySnapshot?.headings[0]?.text).toBe("Section 1")
    expect(readySnapshot?.headings[39]?.text).toBe("Section 40")
  })

  it("updates incrementally via ChangeSet and rejects mismatched change lengths", () => {
    const initial = "# Alpha\n\nBody text.\n\n## Beta\n"
    const text = Text.of(initial.split("\n"))
    const engine = createDocumentIndexEngine()
    engine.open("tab-inc", text)
    expect(engine.computeSync("tab-inc")?.headings.map(h => h.text)).toEqual(["Alpha", "Beta"])

    const insertPos = initial.indexOf("## Beta")
    const change = ChangeSet.of({ from: insertPos, insert: "## Inserted\n\n" }, text.length)
    expect(engine.applyChanges("tab-inc", change.toJSON())).toBe(true)
    const updated = engine.computeSync("tab-inc")
    expect(updated?.headings.map(h => h.text)).toEqual(["Alpha", "Inserted", "Beta"])

    const badChange = ChangeSet.of({ from: 0, insert: "x" }, 3)
    expect(engine.applyChanges("tab-inc", badChange.toJSON())).toBe(false)
  })

  it("evicts least recently used documents past maxDocs and maxTotalChars", () => {
    const engine = createDocumentIndexEngine({ maxDocs: 2 })
    engine.open("a", Text.of(["# A"]))
    engine.open("b", Text.of(["# B"]))
    engine.computeSync("a")
    engine.open("c", Text.of(["# C"]))
    expect(engine.size()).toBe(2)
    expect(engine.has("a")).toBe(true)
    expect(engine.has("b")).toBe(false)
    expect(engine.has("c")).toBe(true)

    const byteBounded = createDocumentIndexEngine({ maxDocs: 8, maxTotalChars: 50 })
    byteBounded.open("old", Text.of(["a".repeat(30)]))
    byteBounded.open("big", Text.of(["b".repeat(40)]))
    expect(byteBounded.size()).toBe(1)
    expect(byteBounded.has("old")).toBe(false)
    expect(byteBounded.has("big")).toBe(true)
  })

  it("supports transitioning includeStats from false to true via applyChanges and setIncludeStats", () => {
    const engine = createDocumentIndexEngine()
    const initial = Text.of(["# Heading", "", "one two three four"])
    engine.open("safe", initial, { includeStats: false })
    expect(engine.computeSync("safe")?.stats).toEqual({ words: 0, chars: 0 })

    // Exiting safe mode via an edit (applyChanges with includeStats: true).
    const edit = ChangeSet.of({ from: initial.length, insert: " five" }, initial.length)
    expect(engine.applyChanges("safe", edit.toJSON(), { includeStats: true })).toBe(true)
    expect(engine.computeSync("safe")?.stats).toEqual(
      documentStats("# Heading\n\none two three four five"),
    )

    // Toggling back off and on via setIncludeStats without a document edit.
    expect(engine.setIncludeStats("safe", false)).toBe(true)
    expect(engine.computeSync("safe")?.stats).toEqual({ words: 0, chars: 0 })
    expect(engine.setIncludeStats("safe", true)).toBe(true)
    expect(engine.computeSync("safe")?.stats).toEqual(
      documentStats("# Heading\n\none two three four five"),
    )
    expect(engine.setIncludeStats("safe", true)).toBe(false)
  })
})

describe("partial live syntaxTree isolation and setExternalReferences", () => {
  it("keeps live sync helpers bounded to syntaxTree without forcing full-doc parses", () => {
    const doc = buildLongArticle()
    const state = EditorState.create({ doc, extensions: [editorExtensions()] })

    const initialTreeLen = syntaxTree(state).length
    expect(initialTreeLen).toBeLessThan(state.doc.length)

    // Sync helpers strictly inspect the live partial tree (never force a full parse).
    expect(collectOutline(state).length).toBeLessThan(5)
    expect(headingPositionForAnchor(state, "#getting-it-on-the-page")).toBeNull()
    expect(footnoteDefinitionPosition(state, "tail")).toBeNull()
    expect(syntaxTree(state).length).toBe(initialTreeLen)
  })

  it("resolves bottom-of-file references via setExternalReferences, drops stale docLength payloads, and maps across edits", () => {
    const doc = buildLongArticle()
    const state = EditorState.create({ doc, extensions: [editorExtensions()] })
    expect(syntaxTree(state).length).toBeLessThan(state.doc.length)
    expect(editorReferenceContext(state).resolveReference("diagram")).toBeNull()

    const engine = createDocumentIndexEngine()
    engine.open("doc", state.doc)
    const snapshot = engine.computeSync("doc")!

    // A stale payload whose docLength does not match must be ignored.
    const ignored = state.update({
      effects: setExternalReferences.of({
        docLength: snapshot.docLength - 1,
        definitions: snapshot.references,
      }),
    }).state
    expect(editorReferenceContext(ignored).resolveReference("diagram")).toBeNull()

    // Exact docLength applies cleanly and preserves resolver identity on repeat.
    const next = state.update({
      effects: setExternalReferences.of({
        docLength: snapshot.docLength,
        definitions: snapshot.references,
      }),
    }).state
    const ctx1 = editorReferenceContext(next)
    expect(ctx1.resolveReference("diagram")).toEqual({
      href: "https://example.com/arch.png",
      title: "Diagram",
    })
    const repeated = next.update({
      effects: setExternalReferences.of({
        docLength: snapshot.docLength,
        definitions: snapshot.references,
      }),
    }).state
    expect(editorReferenceContext(repeated).resolveReference).toBe(ctx1.resolveReference)

    // Applying external references in the same transaction as an edit maps their offsets cleanly.
    const edited = state.update({
      changes: { from: 0, insert: "Prefix\n\n" },
      effects: setExternalReferences.of({
        docLength: snapshot.docLength,
        definitions: snapshot.references,
      }),
    }).state
    expect(editorReferenceContext(edited).resolveReference("diagram")).toEqual({
      href: "https://example.com/arch.png",
      title: "Diagram",
    })
    // A subsequent edit near the top must not clobber the mapped bottom-of-file definition.
    const editedAgain = edited.update({ changes: { from: 0, insert: "X" } }).state
    expect(editorReferenceContext(editedAgain).resolveReference("diagram")).toEqual({
      href: "https://example.com/arch.png",
      title: "Diagram",
    })
  })
})

describe("documentStatsForText rope parity", () => {
  it("matches documentStats across multi-chunk ropes, CJK, and front matter", () => {
    const lines = [
      "---",
      "author: test",
      "---",
      "",
      ...Array.from({ length: 120 }, (_, i) => `Paragraph ${i} 中文测试 word${i}`),
    ]
    const full = lines.join("\n")
    const bodyStart = full.indexOf("\n---\n") + "\n---\n".length
    const rope = Text.of(lines)
    expect(documentStatsForText(rope, bodyStart)).toEqual(documentStats(full))
  })

  it("maintains exact incremental stats across edits, line merges/splits, multi-range changes, whitespace, and frontmatter", () => {
    const engine = createDocumentIndexEngine()
    let doc = Text.of([
      "---",
      "title: incremental",
      "---",
      "",
      "# Intro 开头",
      "alpha beta gamma",
      "delta epsilon zeta",
      "中文测试 one123 two456",
      "   trailing space   ",
    ])
    engine.open("inc", doc, { includeStats: true })
    expect(engine.computeSync("inc")?.stats).toEqual(documentStats(doc.toString()))

    const applyAndVerify = (changes: ChangeSet) => {
      doc = changes.apply(doc)
      expect(engine.applyChanges("inc", changes.toJSON(), { includeStats: true })).toBe(true)
      expect(engine.computeSync("inc")?.stats).toEqual(documentStats(doc.toString()))
    }

    // Word split inside ASCII token, word merge across spaces, line merge, line split, multi-range edit on same line.
    const alphaPos = doc.toString().indexOf("alpha")
    applyAndVerify(ChangeSet.of({ from: alphaPos + 2, insert: " " }, doc.length))
    const betaPos = doc.toString().indexOf(" beta")
    applyAndVerify(ChangeSet.of({ from: betaPos, to: betaPos + 1 }, doc.length))
    const nlAfterGamma = doc.toString().indexOf("\ndelta")
    applyAndVerify(ChangeSet.of({ from: nlAfterGamma, to: nlAfterGamma + 1 }, doc.length))
    applyAndVerify(ChangeSet.of({ from: nlAfterGamma, insert: "\n\n## Split 标题\n" }, doc.length))

    // Multi-range edit touching two positions on the exact same line.
    const lineStart = doc.toString().indexOf("one123")
    applyAndVerify(ChangeSet.of([
      { from: lineStart, to: lineStart + 3, insert: "ONE" },
      { from: lineStart + 7, to: lineStart + 10, insert: "TWO" },
    ], doc.length))

    // Leading/trailing whitespace mutation and CJK insertion.
    applyAndVerify(ChangeSet.of({ from: doc.length, insert: "\n   \n  " }, doc.length))
    applyAndVerify(ChangeSet.of({ from: doc.length, insert: "结尾词" }, doc.length))

    // Deterministic seeded fuzz over 50 random body edits.
    let seed = 0x51a75
    const nextRand = (bound: number) => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      return seed % bound
    }
    const snippets = ["word", " ", "\n", "汉字", "ab12", "   ", "\n## H\n", "x"]
    const bodyFloor = doc.toString().indexOf("\n---\n") + "\n---\n".length
    for (let step = 0; step < 50; step += 1) {
      const from = bodyFloor + nextRand(Math.max(1, doc.length - bodyFloor))
      const maxDel = Math.min(12, doc.length - from)
      const to = from + (nextRand(3) === 0 ? nextRand(maxDel + 1) : 0)
      const insert = nextRand(4) === 0 ? "" : snippets[nextRand(snippets.length)]
      applyAndVerify(ChangeSet.of({ from, to, insert }, doc.length))
    }

    // Editing frontmatter itself invalidates incremental cache and matches full recompute.
    applyAndVerify(ChangeSet.of({ from: 4, insert: "author: a\n" }, doc.length))
    // Removing frontmatter opening fence turns frontmatter lines into body text cleanly.
    applyAndVerify(ChangeSet.of({ from: 0, to: 3, insert: "###" }, doc.length))
    // Clearing entire body to whitespace yields 0/0.
    applyAndVerify(ChangeSet.of({ from: 0, to: doc.length, insert: "   \n\t  " }, doc.length))
  })
})
