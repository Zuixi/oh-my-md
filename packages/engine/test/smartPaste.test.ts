import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { EditorState } from "@codemirror/state"
import { markdownLanguageSupport } from "../src/parse/markdown"
import {
  pasteValidationTestParseCalls,
  setPasteValidationTestSeams,
} from "../src/paste/validate"
import {
  planSmartPaste,
  preparePlainTextFallback,
  prepareSmartPaste,
  type PasteRange,
} from "../src/paste/smartPaste"
import type { PreparedSmartPaste, SmartPastePlan } from "../src/paste/model"
import { makeState } from "./helpers"

// Smart Paste 编排契约（plan 02 Task 4）。每条用例都断言 exact kind / text /
// diagnostics 与**解析次数**：整个转换最多一次本地解析，回退路径零解析。

function plain(html: string, plainText: string): PreparedSmartPaste {
  return prepareSmartPaste({ html, plainText })
}

function parsesOf(fn: () => void): number {
  const before = pasteValidationTestParseCalls()
  fn()
  return pasteValidationTestParseCalls() - before
}

/** 合成文档的顶层节点名序列（Paragraph / ATXHeading1 / …）。 */
function topLevelKinds(source: string): string[] {
  const kinds: string[] = []
  for (let child = markdownLanguageSupport().language.parser.parse(source).topNode.firstChild; child !== null; child = child.nextSibling) {
    if (!child.type.isAnonymous) kinds.push(child.name)
  }
  return kinds
}

beforeEach(() => setPasteValidationTestSeams(null))
afterEach(() => setPasteValidationTestSeams(null))

describe("planSmartPaste: plain fast path", () => {
  it("chooses the original plain text in one parse", () => {
    const prepared = plain("<p>access_token</p>", "access_token")
    const state = makeState("hello world")
    const range: PasteRange = { from: 6, to: 6 }
    let plan: SmartPastePlan | undefined
    expect(parsesOf(() => { plan = planSmartPaste(prepared, state, range) })).toBe(1)
    expect(plan).toEqual({ kind: "plain", text: "access_token", diagnostics: [] })
  })

  it("inserts the plain text byte-identically mid-line", () => {
    const prepared = plain("<p>some words</p>", "some words")
    const plan = planSmartPaste(prepared, makeState("hello world"), { from: 6, to: 6 })
    expect(plan.text).toBe("some words")
    expect(plan.kind).toBe("plain")
  })

  it("clamps an out-of-document range instead of throwing", () => {
    const prepared = plain("<p>access_token</p>", "access_token")
    const plan = planSmartPaste(prepared, makeState("hi"), { from: 9, to: 12 })
    expect(plan).toEqual({ kind: "plain", text: "access_token", diagnostics: [] })
  })

  it("ignores CRLF in the equivalence check but keeps the plain bytes", () => {
    const prepared = plain("<p>a<br>b</p>", "a\r\nb")
    const plan = planSmartPaste(prepared, makeState("xy"), { from: 1, to: 1 })
    expect(plan.kind).toBe("plain")
    expect(plan.text).toBe("a\r\nb")
  })
})

describe("planSmartPaste: structured candidate", () => {
  it("escapes a literal `# title` before parsing", () => {
    // trigger policy 在宿主上下文里发现行首块隐患 → 走结构化候选（转义）而不是明文。
    const prepared = plain("<p># title</p>", "# title")
    const state = makeState("hello world")
    let plan: SmartPastePlan | undefined
    expect(parsesOf(() => { plan = planSmartPaste(prepared, state, { from: 6, to: 6 }) })).toBe(1)
    expect(plan).toEqual({ kind: "markdown", text: "\\# title", diagnostics: [] })
  })

  it("serializes a real heading without block separators when it replaces a whole line", () => {
    const prepared = plain("<h1>Title</h1>", "Title")
    const state = makeState("one\n\ntwo\n\nthree")
    let plan: SmartPastePlan | undefined
    expect(parsesOf(() => { plan = planSmartPaste(prepared, state, { from: 5, to: 8 }) })).toBe(1)
    expect(plan).toEqual({ kind: "markdown", text: "# Title", diagnostics: [] })
  })

  it("isolates a mid-line heading as `\\n\\n# Title\\n\\n`", () => {
    const prepared = plain("<h1>Title</h1>", "Title")
    const state = makeState("hello world")
    let plan: SmartPastePlan | undefined
    expect(parsesOf(() => { plan = planSmartPaste(prepared, state, { from: 5, to: 5 }) })).toBe(1)
    expect(plan).toEqual({ kind: "markdown", text: "\n\n# Title\n\n", diagnostics: [] })
    const next = state.update({ changes: { from: 5, to: 5, insert: plan!.text } }).state.doc.toString()
    expect(next).toBe("hello\n\n# Title\n\n world")
    expect(topLevelKinds(next)).toEqual(["Paragraph", "ATXHeading1", "Paragraph"])
  })

  it("treats a delimiter hazard inside an emphasis host as structured", () => {
    // 同一段可见文本：普通段落里 x^ 不会被读成语义，强调内部却是边界定界符。
    const prepared = plain("<p>x^</p>", "x^")
    expect(planSmartPaste(prepared, makeState("hello world"), { from: 6, to: 6 }).kind).toBe("plain")
    const inEmphasis = planSmartPaste(prepared, makeState("*a*"), { from: 1, to: 1 })
    expect(inEmphasis.kind).toBe("markdown")
    expect(inEmphasis.text).toBe("\n\nx\\^\n\n")
    expect(inEmphasis.diagnostics).toEqual([{ kind: "strictFallback", count: 1 }])
  })

  it("keeps a list item host's prefix and suffix", () => {
    const prepared = plain("<h1>Title</h1>", "Title")
    const source = "- one\n- two"
    const state = makeState(source)
    const plan = planSmartPaste(prepared, state, { from: 5, to: 5 })
    expect(plan.text).toBe("\n\n# Title")
    const next = state.update({ changes: { from: 5, to: 5, insert: plan.text } }).state.doc.toString()
    expect(next).toBe("- one\n\n# Title\n- two")
  })

  it("keeps a blockquote host intact", () => {
    const prepared = plain("<h1>Title</h1>", "Title")
    const source = "> quoted"
    const state = makeState(source)
    const plan = planSmartPaste(prepared, state, { from: source.length, to: source.length })
    expect(plan.text).toBe("\n\n# Title")
    expect(state.update({ changes: { from: 8, to: 8, insert: plan.text } }).state.doc.toString())
      .toBe("> quoted\n\n# Title")
  })

  it("lowers an unresolved asset to alt text", () => {
    const prepared = plain('<p><img src="data:image/png;base64,AAAA" alt="pic"></p>', "pic")
    const state = makeState("")
    let plan: SmartPastePlan | undefined
    expect(parsesOf(() => { plan = planSmartPaste(prepared, state, { from: 0, to: 0 }) })).toBe(1)
    expect(plan).toEqual({
      kind: "markdown",
      text: "pic",
      diagnostics: [{ kind: "unresolvedAsset", count: 1 }],
    })
  })

  it("keeps an image-only clipboard with no plain text on the structured path", () => {
    // Real image clipboards often carry no text/plain at all. The empty plain
    // candidate used to win before the semantic blocks were consulted, which
    // inserted nothing while the desktop had already written the asset.
    const prepared = plain('<p><img src="data:image/png;base64,AAAA" alt=""></p>', "")
    expect(prepared.isSingleImageOnly).toBe(true)
    const key = prepared.assets[0].key
    const plan = planSmartPaste(
      prepared,
      makeState(""),
      { from: 0, to: 0 },
      new Map([[key, "assets/pic.png"]]),
    )
    expect(plan.kind).toBe("markdown")
    expect(plan.text).toBe("![](assets/pic.png)")
  })

  it("resolves an asset from the supplied map", () => {
    const prepared = plain('<p><img src="data:image/png;base64,AAAA" alt="pic"></p>', "pic")
    const key = prepared.assets[0].key
    const plan = planSmartPaste(prepared, makeState(""), { from: 0, to: 0 }, new Map([[key, "https://x.dev/p.png"]]))
    expect(plan).toEqual({
      kind: "markdown",
      text: "![pic](https://x.dev/p.png)",
      diagnostics: [],
    })
  })

  it("emits canonical Type 6 HTML with blank-line closure for a top-level complex table", () => {
    const html = '<table><thead><tr><th scope="col">Stage</th><th scope="col">Owner</th></tr></thead><tbody><tr><td rowspan="2">Review</td><td>Ada</td></tr><tr><td>Lin</td></tr></tbody></table>'
    const prepared = plain(html, "Stage\tOwner\nReview\tAda\nLin")
    const canonical = [
      "<table>",
      "<thead>",
      "<tr>",
      '<th scope="col">Stage</th>',
      '<th scope="col">Owner</th>',
      "</tr>",
      "</thead>",
      "<tbody>",
      "<tr>",
      '<td rowspan="2">Review</td>',
      "<td>Ada</td>",
      "</tr>",
      "<tr>",
      "<td>Lin</td>",
      "</tr>",
      "</tbody>",
      "</table>",
    ].join("\n")

    const atStart = planSmartPaste(prepared, makeState(""), { from: 0, to: 0 })
    expect(atStart).toEqual({
      kind: "markdown",
      text: `${canonical}\n\n`,
      diagnostics: [],
    })

    const midLine = planSmartPaste(prepared, makeState("helloworld"), { from: 5, to: 5 })
    expect(midLine).toEqual({
      kind: "markdown",
      text: `\n\n${canonical}\n\n`,
      diagnostics: [],
    })
    const nextDoc = makeState("helloworld").update({
      changes: { from: 5, to: 5, insert: midLine.text },
    }).state.doc.toString()
    expect(topLevelKinds(nextDoc)).toEqual(["Paragraph", "HTMLBlock", "Paragraph"])
  })

  it("downgrades a complex table to visible cell text when pasted inside a list, blockquote, or unavailable host", () => {
    const html = '<table><thead><tr><th scope="col">Stage</th><th scope="col">Owner</th></tr></thead><tbody><tr><td rowspan="2">Review</td><td>Ada</td></tr><tr><td>Lin</td></tr></tbody></table>'
    const prepared = plain(html, "Stage\tOwner\nReview\tAda\nLin")

    const inList = planSmartPaste(prepared, makeState("- item"), { from: 6, to: 6 })
    expect(inList.text).not.toContain("<table")
    expect(inList.diagnostics).toEqual([{ kind: "unsupportedTable", count: 1 }])

    const inQuote = planSmartPaste(prepared, makeState("> quote"), { from: 7, to: 7 })
    expect(inQuote.text).not.toContain("<table")
    expect(inQuote.diagnostics).toEqual([{ kind: "unsupportedTable", count: 1 }])

    const unavailableState = EditorState.create({ doc: "plain host" })
    const inUnavailable = planSmartPaste(prepared, unavailableState, { from: 5, to: 5 })
    expect(inUnavailable.text).not.toContain("<table")
    expect(inUnavailable.diagnostics).toEqual([
      { kind: "strictFallback", count: 1 },
      { kind: "unsupportedTable", count: 1 },
    ])
  })

  it("produces a clean MathBlock and inline math when pasting issue #53 web HTML", () => {
    const html = [
      "<p>Problem. Display math written right after a text line does not render:</p>",
      "<p>The energy is:<br>$$<br>E = mc^2<br>$$<br>MathBlock has no endLeaf rule.</p>",
      '<p>Fix. MathBlock.endLeaf ends the paragraph on a line starting with <mjx-container class="MathJax" jax="CHTML"><mjx-assistive-mml><math><semantics><annotation encoding="application/x-tex">, except when the paragraph already has an unclosed</annotation></semantics></math></mjx-assistive-mml><mjx-math>,exceptwhentheparagraphalreadyhasanunclosed</mjx-math></mjx-container> (text $$ … $$ more).</p>',
    ].join("")
    const plainText = [
      "Problem. Display math written right after a text line does not render:",
      "",
      "The energy is:",
      "$$",
      "E = mc^2",
      "$$",
      "MathBlock has no endLeaf rule.",
    ].join("\n")
    const prepared = plain(html, plainText)
    const state = makeState("")
    let plan: SmartPastePlan | undefined
    expect(parsesOf(() => { plan = planSmartPaste(prepared, state, { from: 0, to: 0 }) })).toBe(1)
    expect(plan?.kind).toBe("markdown")
    expect(plan?.text).toContain("The energy is:\n\n$$\nE = mc^2\n$$\n\nMathBlock has no endLeaf rule.")
    expect(plan?.text).not.toContain("\\$$")
    expect(plan?.text).not.toContain("The energy is:\\")
    expect(plan?.text).toContain("$, except when the paragraph already has an unclosed$")
    expect(plan?.text).not.toContain(",exceptwhentheparagraphalreadyhasanunclosed")
    expect(topLevelKinds(plan!.text)).toEqual([
      "Paragraph",
      "Paragraph",
      "MathBlock",
      "Paragraph",
      "Paragraph",
    ])
  })

  it("handles mathInline containing unescaped $ and mathBlock inside blockquote/list without strict fallback", () => {
    const inlineWithDollar = plain('<p><span class="katex" data-tex="\\text{cost } $5">cost $5</span></p>', "cost $5")
    const inlinePlan = planSmartPaste(inlineWithDollar, makeState(""), { from: 0, to: 0 })
    expect(inlinePlan.diagnostics).toEqual([])
    expect(inlinePlan.text).toBe("$\\text{cost } \\$5$")

    const blockInQuote = plain("<blockquote><p>$$<br>a + b<br>$$</p></blockquote>", "$$ \na + b\n$$")
    const quotePlan = planSmartPaste(blockInQuote, makeState(""), { from: 0, to: 0 })
    expect(quotePlan.diagnostics).toEqual([])
    expect(quotePlan.text).toBe("> $$\n> a + b\n> $$")

    const blockInList = plain("<ul><li>$$<br>x = 1<br>$$</li></ul>", "x = 1")
    const listPlan = planSmartPaste(blockInList, makeState(""), { from: 0, to: 0 })
    expect(listPlan.diagnostics).toEqual([])
    expect(listPlan.text).toBe("- $x = 1$")
  })
})

describe("planSmartPaste: strict fallback", () => {
  it("falls back to strict literal output when the plain candidate is rejected", () => {
    // 真解析，但候选在合成文档里被读成语义：literal 意图 → unrequestedNode。
    setPasteValidationTestSeams({
      parse: source => markdownLanguageSupport().language.parser.parse(source.replace("access_token", "**x**")),
    })
    const prepared = plain("<p>access_token</p>", "access_token")
    const state = makeState("hello world")
    let plan: SmartPastePlan | undefined
    expect(parsesOf(() => { plan = planSmartPaste(prepared, state, { from: 6, to: 6 }) })).toBe(1)
    expect(plan).toEqual({
      kind: "markdown",
      text: "\n\naccess\\_token\n\n",
      diagnostics: [{ kind: "strictFallback", count: 1 }],
    })
  })

  it("falls back to whole-fragment strict output when the structured candidate is rejected", () => {
    // 宿主 `a\` 后面直接插 `**x**`：反斜杠会把开标记吃掉 → crossingNode。
    const prepared = plain("<p><strong>x</strong></p>", "x")
    const source = "a\\ b"
    const state = makeState(source)
    let plan: SmartPastePlan | undefined
    expect(parsesOf(() => { plan = planSmartPaste(prepared, state, { from: 2, to: 2 }) })).toBe(1)
    expect(plan).toEqual({
      kind: "markdown",
      text: "\n\n**x**\n\n",
      diagnostics: [{ kind: "strictFallback", count: 1 }],
    })
    const next = state.update({ changes: { from: 2, to: 2, insert: plan!.text } }).state.doc.toString()
    // 落单反斜杠留在原处，字面片段不跟它邻接。
    expect(next).toBe("a\\\n\n**x**\n\n b")
  })

  it("uses strict output without parsing when the syntax tree is unavailable", () => {
    // 没有挂 Markdown 语言扩展：树长度 0 → unavailable，零解析。
    const state = EditorState.create({ doc: "hello world" })
    const prepared = plain("<p>access_token</p>", "access_token")
    let plan: SmartPastePlan | undefined
    expect(parsesOf(() => { plan = planSmartPaste(prepared, state, { from: 6, to: 6 }) })).toBe(0)
    expect(plan).toEqual({
      kind: "markdown",
      text: "\n\naccess\\_token\n\n",
      diagnostics: [{ kind: "strictFallback", count: 1 }],
    })
  })

  it("uses strict output without parsing above the insert limit", () => {
    setPasteValidationTestSeams({ maxInsertChars: 4 })
    const prepared = plain("<p>access_token</p>", "access_token")
    let plan: SmartPastePlan | undefined
    expect(parsesOf(() => {
      plan = planSmartPaste(prepared, makeState("hello world"), { from: 6, to: 6 })
    })).toBe(0)
    expect(plan).toEqual({
      kind: "markdown",
      text: "\n\naccess\\_token\n\n",
      diagnostics: [{ kind: "strictFallback", count: 1 }],
    })
  })

  it("uses strict output without parsing above the context limit", () => {
    setPasteValidationTestSeams({ maxContextChars: 2 })
    const prepared = plain("<p>access_token</p>", "access_token")
    let plan: SmartPastePlan | undefined
    expect(parsesOf(() => {
      plan = planSmartPaste(prepared, makeState("hello world"), { from: 6, to: 6 })
    })).toBe(0)
    expect(plan?.kind).toBe("markdown")
    expect(plan?.diagnostics).toEqual([{ kind: "strictFallback", count: 1 }])
  })

  it("emits protected visible text for a literalFallback without parsing", () => {
    const prepared = preparePlainTextFallback("# title\n$x$\n**x**")
    let plan: SmartPastePlan | undefined
    expect(parsesOf(() => {
      plan = planSmartPaste(prepared, makeState("hello world"), { from: 6, to: 6 })
    })).toBe(0)
    expect(plan).toEqual({
      kind: "markdown",
      text: "\n\n\\# title\\\n\\$x\\$\\\n\\*\\*x\\*\\*\n\n",
      diagnostics: [{ kind: "strictFallback", count: 1 }],
    })
  })

  it("isolates strict literal text at a document start without extra separators", () => {
    const plan = planSmartPaste(preparePlainTextFallback("$x$"), makeState(""), { from: 0, to: 0 })
    expect(plan.text).toBe("\\$x\\$")
    expect(plan.diagnostics).toEqual([{ kind: "strictFallback", count: 1 }])
  })
})

describe("planSmartPaste: table cell host", () => {
  const HOST_TABLE = [
    "| 配置项               | 说明                       |",
    "| -------------------- | -------------------------- |",
    "| 授权方               | 数据所属账户               |",
    "| 被授权方             | 获得访问数据               |",
    "| 组织架构             | 双方的组织架构关系，是或否 |",
    "| 授权内容（数据范围） | 允许访问的数据归属细类；   |",
  ].join("\n")

  it("keeps the host table intact when pasting inline rich HTML into a cell", () => {
    const state = makeState(HOST_TABLE)
    const from = HOST_TABLE.indexOf("访问数据")
    const to = from + "访问数据".length
    const prepared = plain(
      '<p><strong>加粗</strong> 和 <a href="https://example.com/a|b">链接</a></p>',
      "加粗 和 链接",
    )
    let plan: SmartPastePlan | undefined
    expect(parsesOf(() => { plan = planSmartPaste(prepared, state, { from, to }) })).toBe(1)
    expect(plan).toEqual({
      kind: "markdown",
      text: "**加粗** 和 [链接](https://example.com/a%7Cb)",
      diagnostics: [],
    })
    const next = state.update({ changes: { from, to, insert: plan!.text } }).state.doc.toString()
    expect(topLevelKinds(next)).toEqual(["Table"])
  })

  it("flattens block HTML into single-line cell content without splitting the host table", () => {
    const state = makeState(HOST_TABLE)
    const from = HOST_TABLE.indexOf("访问数据")
    const to = from + "访问数据".length
    const codePrepared = plain("<pre><code>    | 数据所属账户</code></pre>", "    | 数据所属账户")
    const codePlan = planSmartPaste(codePrepared, state, { from, to })
    expect(codePlan.text).not.toContain("\n")
    const afterCode = state.update({ changes: { from, to, insert: codePlan.text } }).state.doc.toString()
    expect(topLevelKinds(afterCode)).toEqual(["Table"])

    const multiPrepared = plain("<h1>标题</h1><p>第一行 | 第二列</p>", "标题\n第一行 | 第二列")
    const multiPlan = planSmartPaste(multiPrepared, state, { from, to })
    expect(multiPlan.text).toBe("标题<br>第一行 \\| 第二列")
    const afterMulti = state.update({ changes: { from, to, insert: multiPlan.text } }).state.doc.toString()
    expect(topLevelKinds(afterMulti)).toEqual(["Table"])
  })

  it("applies table-cell trigger hazards before inline markup and inside inline markup in cells", () => {
    const tableWithInline = "| **bold** | [link](https://example.com) |\n| --- | --- |\n| 1 | 2 |"
    const state = makeState(tableWithInline)
    const beforeBold = tableWithInline.indexOf("**bold**")
    const insideBold = tableWithInline.indexOf("ld**")
    const insideLink = tableWithInline.indexOf("nk]")

    const pipePaste = plain("<p>x | y</p>", "x | y")
    const multilinePaste = plain("<p>a<br>b</p>", "a\nb")

    let beforeBoldPipe: SmartPastePlan | undefined
    expect(parsesOf(() => {
      beforeBoldPipe = planSmartPaste(pipePaste, state, { from: beforeBold, to: beforeBold })
    })).toBe(1)
    expect(beforeBoldPipe).toEqual({ kind: "markdown", text: "x \\| y", diagnostics: [] })

    let beforeBoldMulti: SmartPastePlan | undefined
    expect(parsesOf(() => {
      beforeBoldMulti = planSmartPaste(multilinePaste, state, { from: beforeBold, to: beforeBold })
    })).toBe(1)
    expect(beforeBoldMulti).toEqual({ kind: "markdown", text: "a<br>b", diagnostics: [] })

    const insideBoldMulti = planSmartPaste(multilinePaste, state, { from: insideBold, to: insideBold })
    expect(insideBoldMulti.text).toBe("a<br>b")
    expect(insideBoldMulti.text).not.toContain("\n")

    const insideLinkPipe = planSmartPaste(pipePaste, state, { from: insideLink, to: insideLink })
    expect(insideLinkPipe.text).toBe("x \\| y")
  })

  it("applies table-cell hazards for outside-in selections and nested blockquote tables", () => {
    const withIntro = "intro\n\n| a | b |\n| --- | --- |\n| 1 | 2 |"
    const introState = makeState(withIntro)
    const pipePaste = plain("<p>x | y</p>", "x | y")
    const multilinePaste = plain("<p>a<br>b</p>", "a\nb")
    const intoCell = withIntro.indexOf("a |") + 1

    const outsideInPipe = planSmartPaste(pipePaste, introState, { from: 2, to: intoCell })
    expect(outsideInPipe.text).toBe("x \\| y")

    const outsideInMulti = planSmartPaste(multilinePaste, introState, { from: 2, to: intoCell })
    expect(outsideInMulti.text).toBe("a<br>b")

    const quotedTable = "> | **bold** | b |\n> | --- | --- |\n> | 1 | 2 |"
    const quotedState = makeState(quotedTable)
    const beforeBold = quotedTable.indexOf("**bold**")
    let quotedPipe: SmartPastePlan | undefined
    expect(parsesOf(() => {
      quotedPipe = planSmartPaste(pipePaste, quotedState, { from: beforeBold, to: beforeBold })
    })).toBe(1)
    expect(quotedPipe).toEqual({ kind: "markdown", text: "x \\| y", diagnostics: [] })
  })

  it("treats pipeless table outer edges as table-cell hosts while keeping piped outer edges outside", () => {
    const pipeless = "A | B\n--- | ---\n1 | 2"
    const pipelessState = makeState(pipeless)
    const pipePaste = plain("<p>x | y</p>", "x | y")
    const multiPaste = plain("<p>a<br>b</p>", "a\nb")
    const headingPaste = plain("<h1>Title</h1>", "Title")

    let atStartPipe: SmartPastePlan | undefined
    expect(parsesOf(() => {
      atStartPipe = planSmartPaste(pipePaste, pipelessState, { from: 0, to: 0 })
    })).toBe(1)
    expect(atStartPipe).toEqual({ kind: "markdown", text: "x \\| y", diagnostics: [] })
    expect(topLevelKinds(pipelessState.update({ changes: { from: 0, to: 0, insert: atStartPipe!.text } }).state.doc.toString()))
      .toEqual(["Table"])

    let atEndMulti: SmartPastePlan | undefined
    expect(parsesOf(() => {
      atEndMulti = planSmartPaste(multiPaste, pipelessState, { from: pipeless.length, to: pipeless.length })
    })).toBe(1)
    expect(atEndMulti).toEqual({ kind: "markdown", text: "a<br>b", diagnostics: [] })
    expect(topLevelKinds(pipelessState.update({
      changes: { from: pipeless.length, to: pipeless.length, insert: atEndMulti!.text },
    }).state.doc.toString())).toEqual(["Table"])

    const fullReplace = planSmartPaste(headingPaste, pipelessState, { from: 0, to: pipeless.length })
    expect(fullReplace).toEqual({ kind: "markdown", text: "# Title", diagnostics: [] })

    const surrounded = `pre\n\n${pipeless}\n\npost`
    const surroundedState = makeState(surrounded)
    const tableStart = surrounded.indexOf(pipeless)
    const tableEnd = tableStart + pipeless.length
    const touchingStart = planSmartPaste(pipePaste, surroundedState, { from: 0, to: tableStart })
    expect(touchingStart.text).toBe("x \\| y")
    const touchingEnd = planSmartPaste(multiPaste, surroundedState, { from: tableEnd, to: surrounded.length })
    expect(touchingEnd.text).toBe("a<br>b")

    const piped = "| A | B |\n| --- | --- |\n| 1 | 2 |"
    const pipedState = makeState(piped)
    const beforePiped = planSmartPaste(headingPaste, pipedState, { from: 0, to: 0 })
    expect(beforePiped).toEqual({ kind: "markdown", text: "# Title\n\n", diagnostics: [] })
    const afterPiped = planSmartPaste(headingPaste, pipedState, { from: piped.length, to: piped.length })
    expect(afterPiped).toEqual({ kind: "markdown", text: "\n\n# Title", diagnostics: [] })
  })

  it("emits a block separator instead of corrupting the delimiter row at table.to of 0-body-row tables", () => {
    const headingPaste = plain("<h1>Heading</h1>", "Heading")
    for (const source of ["A | B\n--- | ---", "A | B\n| --- | --- |"]) {
      const state = makeState(source)
      let plan: SmartPastePlan | undefined
      expect(parsesOf(() => {
        plan = planSmartPaste(headingPaste, state, { from: source.length, to: source.length })
      })).toBe(1)
      expect(plan).toEqual({ kind: "markdown", text: "\n\n# Heading", diagnostics: [] })
      const next = state.update({
        changes: { from: source.length, to: source.length, insert: plan!.text },
      }).state.doc.toString()
      expect(topLevelKinds(next)).toEqual(["Table", "ATXHeading1"])
    }
  })

  it("escapes pipes inside mathBlock when pasting into a table cell", () => {
    const state = makeState(HOST_TABLE)
    const from = HOST_TABLE.indexOf("访问数据")
    const to = from + "访问数据".length

    const pipedMath = plain('<div class="katex-display" data-tex="|x| + 1">|x| + 1</div>', "|x| + 1")
    let pipedPlan: SmartPastePlan | undefined
    expect(parsesOf(() => { pipedPlan = planSmartPaste(pipedMath, state, { from, to }) })).toBe(1)
    expect(pipedPlan).toEqual({ kind: "markdown", text: "\\|x\\| + 1", diagnostics: [] })
    const afterPiped = state.update({ changes: { from, to, insert: pipedPlan!.text } }).state.doc.toString()
    expect(topLevelKinds(afterPiped)).toEqual(["Table"])

    const cleanMath = plain('<div class="katex-display" data-tex="E = mc^2">E = mc^2</div>', "E = mc^2")
    const cleanPlan = planSmartPaste(cleanMath, state, { from, to })
    expect(cleanPlan).toEqual({ kind: "markdown", text: "$E = mc^2$", diagnostics: [] })
  })

  it("preserves intra-paragraph hard breaks as <br> in strict table-cell fallback", () => {
    const state = makeState(HOST_TABLE)
    const from = HOST_TABLE.indexOf("访问数据")
    const to = from + "访问数据".length

    const fallbackPrepared = preparePlainTextFallback("line1\nline2\n\nline3 | col")
    let fallbackPlan: SmartPastePlan | undefined
    expect(parsesOf(() => { fallbackPlan = planSmartPaste(fallbackPrepared, state, { from, to }) })).toBe(0)
    expect(fallbackPlan).toEqual({
      kind: "markdown",
      text: "line1<br>line2<br>line3 \\| col",
      diagnostics: [{ kind: "strictFallback", count: 1 }],
    })

    setPasteValidationTestSeams({ maxInsertChars: 4 })
    const strictHtml = plain("<p><strong>alpha<br>beta</strong> | gamma</p>", "alpha\nbeta | gamma")
    const strictPlan = planSmartPaste(strictHtml, state, { from, to })
    expect(strictPlan).toEqual({
      kind: "markdown",
      text: "alpha<br>beta \\| gamma",
      diagnostics: [{ kind: "strictFallback", count: 1 }],
    })
  })
})

describe("planSmartPaste: determinism", () => {
  it("returns identical plans for repeated calls", () => {
    const first = prepareSmartPaste({ html: "<h2>Title</h2><p>text</p>", plainText: "Title\ntext" })
    const second = prepareSmartPaste({ html: "<h2>Title</h2><p>text</p>", plainText: "Title\ntext" })
    expect(second).toEqual(first)
    const state = makeState("hello world")
    const range: PasteRange = { from: 5, to: 5 }
    const a = planSmartPaste(first, state, range)
    const b = planSmartPaste(first, state, range)
    expect(b).toEqual(a)
    expect(planSmartPaste(second, state, range)).toEqual(a)
  })
})
