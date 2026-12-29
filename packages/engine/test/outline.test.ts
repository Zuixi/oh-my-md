import { describe, expect, it } from "vitest"
import { headingPositionForAnchor } from "../src/links"
import { collectOutline, outlineCurrentIndex } from "../src/outline"
import { makeState } from "./helpers"

describe("document outline", () => {
  it("collects ATX and Setext headings with levels and positions", () => {
    const doc = "# Top\n\n## Nested\n\nTitle\n=====\n\n## Also"
    const items = collectOutline(makeState(doc))
    expect(items).toEqual([
      { level: 1, text: "Top", from: 0 },
      { level: 2, text: "Nested", from: doc.indexOf("## Nested") },
      { level: 1, text: "Title", from: doc.indexOf("Title") },
      { level: 2, text: "Also", from: doc.lastIndexOf("## Also") },
    ])
  })

  it("does not invent headings from paragraph text", () => {
    expect(collectOutline(makeState("not a heading\n\n# Real"))).toEqual([
      { level: 1, text: "Real", from: "not a heading\n\n".length },
    ])
  })

  it("keeps full heading text and decodes escapes instead of returning only the Escape node", () => {
    const doc = [
      "## First, pick where your agents live",
      "",
      "## 1\\. Start small",
      "",
      "## 3\\. Write your own skills",
      "",
      "## Save as skills/\\[name\\]/SKILL.md",
      "",
      "## Trailing escaped \\##",
    ].join("\n")

    const state = makeState(doc)
    expect(collectOutline(state).map(item => item.text)).toEqual([
      "First, pick where your agents live",
      "1. Start small",
      "3. Write your own skills",
      "Save as skills/[name]/SKILL.md",
      "Trailing escaped ##",
    ])
    expect(headingPositionForAnchor(state, "#3-write-your-own-skills"))
      .toBe(doc.indexOf("## 3\\. Write your own skills"))
  })

  it("projects inline formatting, code, math, entities, emoji, links, images, and anchors cleanly", () => {
    const doc = [
      "## Hello **bold**, *italic*, ~~del~~, ==mark==, <u>under</u>, <kbd>Ctrl</kbd>, H<sub>2</sub>O, 2<sup>10</sup>",
      "",
      "## Use `a\\.b` and `` `c` `` here",
      "",
      "## Energy $E = mc^2$ law",
      "",
      "## A &amp; B :rocket: Launch",
      "",
      '## See [my *guide*](https://example.com "title"), [ref][id], [collapsed][], and [short]',
      "",
      "## ![Logo *v2*](logo.png) and [![Badge](b.png)](https://example.com) and ![](empty.png) Status",
      "",
      "## Visit <https://example.com> today",
      "",
      '## <a id="custom-sec"></a>Section Title and <div> literal',
      "",
      "[id]: https://ref.example",
      "[collapsed]: https://collapsed.example",
      "[short]: https://short.example",
    ].join("\n")

    const state = makeState(doc)
    expect(collectOutline(state).map(item => item.text)).toEqual([
      "Hello bold, italic, del, mark, under, Ctrl, H2O, 210",
      "Use a\\.b and  `c`  here",
      "Energy E = mc^2 law",
      "A & B 🚀 Launch",
      "See my guide, ref, collapsed, and short",
      "Logo v2 and Badge and  Status",
      "Visit https://example.com today",
      "Section Title and <div> literal",
    ])
    expect(headingPositionForAnchor(state, "#see-my-guide-ref-collapsed-and-short"))
      .toBe(doc.indexOf('## See [my *guide*]'))
  })

  it("keeps unresolved bracketed text literal while decoding escapes and formatting inside", () => {
    const doc = [
      "## [WIP] Refactor array[0] and [3\\.1] and [*beta*]",
      "",
      "## [unmatched][missing] and ![img][missing] Heading",
    ].join("\n")

    expect(collectOutline(makeState(doc)).map(item => item.text)).toEqual([
      "[WIP] Refactor array[0] and [3.1] and [beta]",
      "[unmatched][missing] and ![img][missing] Heading",
    ])
  })

  it("handles closing ATX marks, indented/quoted headings, empty headings, and multi-line Setext headings", () => {
    const doc = [
      "## Closing Marks ##",
      "",
      "  ## Indented **Heading**",
      "",
      "> # Quoted 3\\. Heading",
      "",
      "##",
      "",
      "##   ",
      "",
      "## ##",
      "",
      "First line",
      "Second **line**",
      "=====",
      "",
      "Hard\\",
      "Break",
      "-----",
      "",
      "Spaces  ",
      "Break",
      "-----",
      "",
      "> Quoted 1",
      "> Quoted 2",
      "> =====",
    ].join("\n")

    expect(collectOutline(makeState(doc)).map(item => ({ level: item.level, text: item.text }))).toEqual([
      { level: 2, text: "Closing Marks" },
      { level: 2, text: "Indented Heading" },
      { level: 1, text: "Quoted 3. Heading" },
      { level: 2, text: "" },
      { level: 2, text: "" },
      { level: 2, text: "" },
      { level: 1, text: "First line Second line" },
      { level: 2, text: "Hard Break" },
      { level: 2, text: "Spaces Break" },
      { level: 1, text: "Quoted 1 Quoted 2" },
    ])
  })
})

describe("outlineCurrentIndex", () => {
  const DOC = "# Intro\n\nbody\n\n## A\n\ntext\n\n# Next\n\nend"
  const items = collectOutline(makeState(DOC))
  // from 值取真实收集结果，避免测试文档与手工偏移漂移。
  const [intro, a, next] = items

  it("returns -1 before the first heading and for an empty outline", () => {
    const withPreamble = collectOutline(makeState("preamble\n\n# H\n\nbody"))
    expect(outlineCurrentIndex(withPreamble, 3)).toBe(-1) // 首标题之前
    expect(outlineCurrentIndex(items, 0)).toBe(0) // 标题行自身属于该节
    expect(outlineCurrentIndex([], 5)).toBe(-1)
  })

  it("tracks the deepest section containing the cursor", () => {
    expect(outlineCurrentIndex(items, DOC.indexOf("body"))).toBe(0)
    expect(outlineCurrentIndex(items, DOC.indexOf("text"))).toBe(1)
    expect(outlineCurrentIndex(items, DOC.indexOf("end"))).toBe(2)
  })

  it("clamps positions past the document end to the last section", () => {
    expect(outlineCurrentIndex(items, DOC.length + 100)).toBe(2)
  })

  it("is robust to unordered input by scanning for the latest start", () => {
    // 防御性：collectOutline 产物有序，但纯函数不假设调用方顺序。
    const shuffled = [next, intro, a]
    expect(outlineCurrentIndex(shuffled, DOC.indexOf("text"))).toBe(2)
  })
})

