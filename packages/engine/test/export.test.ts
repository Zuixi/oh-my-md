import { describe, expect, it } from "vitest"
import { exportHtml, exportRichHtml } from "../src/export/html"
import { EXPORT_BODY_CSS } from "../src/export/styles"
import { makeState } from "./helpers"

const ALL_RISE = { subscript: true, superscript: true } as const

const COMBO_TABLE = [
  "| cell |",
  "|------|",
  "| <kbd>Ctrl</kbd> H~2~O 2^10^ [ref][id] ![pic][img] `a \\| b` |",
  "",
  '[id]: https://r.example "RT"',
  '[img]: ./c.png "CT"',
].join("\n")

const COMBO_HTML_RISE_TABLE = [
  "| cell |",
  "|------|",
  "| <kbd>Ctrl</kbd> H<sub>2</sub>O 2<sup>10</sup> [ref][id] ![pic][img] `a \\| b` |",
  "",
  '[id]: https://r.example "RT"',
  '[img]: ./c.png "CT"',
].join("\n")

describe("html export", () => {
  it("projects headings, emphasis, and lists without rewriting the source", () => {
    const doc = "# Hello\n\nThis is **bold** and `code`.\n\n- one\n- two\n"
    const html = exportHtml(makeState(doc))
    expect(html).toContain('<h1 id="hello">Hello</h1>')
    expect(html).toContain("<strong>bold</strong>")
    expect(html).toContain("<code>code</code>")
    expect(html).toContain("<li>")
    expect(html).toContain("one")
    expect(makeState(doc).doc.toString()).toBe(doc)
  })

  it("projects fenced code and tables", () => {
    const doc = "```js\nconst x = 1\n```\n\n| a | b |\n|---|---|\n| 1 | 2 |\n"
    const html = exportHtml(makeState(doc))
    expect(html).toContain("<pre><code")
    expect(html).toContain("const x = 1")
    expect(html).toContain("<table>")
    expect(html).toContain("<th>a</th>")
    expect(html).toContain("<td>1</td>")
  })

  it("exports autolinks and same-document anchors as links", () => {
    const html = exportHtml(makeState("# Guide\n\n[GitHub][]\n\n[GitHub]: https://github.com\n\n<a id=\"custom-anchor\"></a>\n\n<https://www.runoob.com> <foo@bar.com> https://example.com foo@example.com\n\n[Back](#guide)"))
    expect(html).toContain('<a href="https://github.com">GitHub</a>')
    expect(html).toContain('<a id="custom-anchor"></a>')
    expect(html).toContain('<a href="https://www.runoob.com">https://www.runoob.com</a>')
    expect(html).toContain('<a href="mailto:foo@bar.com">foo@bar.com</a>')
    expect(html).toContain('<a href="https://example.com">https://example.com</a>')
    expect(html).toContain('<a href="mailto:foo@example.com">foo@example.com</a>')
    expect(html).toContain('<a href="#guide">Back</a>')
  })

  it("exports rich markdown inside table cells", () => {
    const doc = "| **a** | [x](https://e.com) | ~~del~~ |\n|---|---|---|\n| - one | `code` | > q |\n"
    const html = exportHtml(makeState(doc))
    expect(html).toContain("<th><strong>a</strong></th>")
    expect(html).toContain('<th><a href="https://e.com">x</a></th>')
    expect(html).toContain("<th><del>del</del></th>")
    expect(html).toContain("<td>- one</td>")
    expect(html).toContain("<td><code>code</code></td>")
    expect(html).toContain("<td>&gt; q</td>")
  })

  it("resolves inline and reference link/image semantics with titles", () => {
    const doc = "See [the *site*](https://e.com \"T & T\"), [ref][id], and ![pic][img].\n\n[id]: https://ref.example \"R\"\n[img]: ./p.png \"P\"\n"
    const html = exportHtml(makeState(doc))
    expect(html).toContain('<a href="https://e.com" title="T &amp; T">the <em>site</em></a>')
    expect(html).toContain('<a href="https://ref.example" title="R">ref</a>')
    expect(html).toContain('<img src="./p.png" alt="pic" title="P">')
  })

  it("escapes titles, entity labels and image alt text", () => {
    const doc = "[q](https://q.example 'has \"quotes\"')\n\n[a &amp; b](https://x.example)\n\n![a *b* &amp; c](a.png)\n"
    const html = exportHtml(makeState(doc))
    expect(html).toContain('<a href="https://q.example" title="has &quot;quotes&quot;">q</a>')
    expect(html).toContain('<a href="https://x.example">a &amp; b</a>')
    expect(html).toContain('<img src="a.png" alt="a b &amp; c">')
  })

  it("normalizes www and bare-email autolinks", () => {
    const html = exportHtml(makeState("www.example.com and foo@example.com\n"))
    expect(html).toContain('<a href="https://www.example.com">www.example.com</a>')
    expect(html).toContain('<a href="mailto:foo@example.com">foo@example.com</a>')
  })

  it("resolves reference links and image titles inside table cells", () => {
    const doc = "| [ref][id] | ![pic][img] |\n|---|---|\n\n[id]: https://r.example \"RT\"\n[img]: ./c.png \"CT\"\n"
    const html = exportHtml(makeState(doc))
    expect(html).toContain('<th><a href="https://r.example" title="RT">ref</a></th>')
    expect(html).toContain('<th><img src="./c.png" alt="pic" title="CT"></th>')
  })

  it("projects every cell construct through the single cell model", () => {
    const htmlRiseDoc = [
      "| pipe | break | list | image | math | rise |",
      "|---|---|---|---|---|---|",
      "| a \\| b | before<br>after | 1. one<br>2. `two` | ![alt](x.png) | $x_1$ | H<sub>2</sub>O 2<sup>10</sup> |",
    ].join("\n")
    const html = exportHtml(makeState(htmlRiseDoc))
    expect(html).toContain("<td>a | b</td>")
    expect(html).not.toContain("a \\| b")
    expect(html).toContain("<td>before<br>after</td>")
    expect(html).toContain("<td>1. one<br>2. <code>two</code></td>")
    expect(html).toContain('<img src="x.png" alt="alt">')
    expect(html).toContain("<td><code>x_1</code></td>")
    expect(html).toContain("<sub>2</sub>")
    expect(html).toContain("<sup>10</sup>")

    const shorthandDoc = [
      "| rise |",
      "|---|",
      "| H~2~O 2^10^ |",
    ].join("\n")
    const defaultHtml = exportHtml(makeState(shorthandDoc))
    expect(defaultHtml).toContain("H~2~O 2^10^")
    expect(defaultHtml).not.toContain("<sub>2</sub>")
    expect(defaultHtml).not.toContain("<sup>10</sup>")
    const optInHtml = exportHtml(makeState(shorthandDoc, [], undefined, ALL_RISE))
    expect(optInHtml).toContain("<sub>2</sub>")
    expect(optInHtml).toContain("<sup>10</sup>")
  })

  it("resolves cell references defined after the table, with titles", () => {
    const doc = [
      "| link | image |",
      "|---|---|",
      "| [ref][id] | ![pic][img] |",
      "",
      '[id]: https://r.example "RT"',
      '[img]: ./after.png "CT"',
    ].join("\n")
    const html = exportHtml(makeState(doc))
    expect(html).toContain('<th>link</th>')
    expect(html).toContain('<td><a href="https://r.example" title="RT">ref</a></td>')
    expect(html).toContain('<td><img src="./after.png" alt="pic" title="CT"></td>')
    expect(html).not.toContain("[ref][id]")
    expect(html).not.toContain("![pic][img]")
  })

  it("exports a fixed <kbd> pair as a kbd container", () => {
    const html = exportHtml(makeState("Press <kbd>Ctrl</kbd> now"))
    expect(html).toContain("<p>Press <kbd>Ctrl</kbd> now</p>")
  })

  it("keeps the inline semantics nested inside a kbd pair", () => {
    const html = exportHtml(makeState("<kbd>**Ctrl** + *K*</kbd>"))
    expect(html).toContain("<kbd><strong>Ctrl</strong> + <em>K</em></kbd>")
  })

  it("exports a kbd pair inside a table cell", () => {
    const html = exportHtml(makeState("| key |\n|---|\n| <kbd>Ctrl</kbd> |"))
    expect(html).toContain("<td><kbd>Ctrl</kbd></td>")
  })

  it("keeps invalid kbd forms literal", () => {
    const cases: Array<[string, string[]]> = [
      ['<kbd class="x">Ctrl</kbd>', ["&lt;kbd class=&quot;x&quot;&gt;Ctrl&lt;/kbd&gt;"]],
      ["<kbd>Ctrl", ["&lt;kbd&gt;Ctrl"]],
      ["<kbd>a\n\nb</kbd>", ["&lt;kbd&gt;a", "b&lt;/kbd&gt;"]],
    ]
    for (const [doc, expected] of cases) {
      const html = exportHtml(makeState(doc))
      for (const snippet of expected) expect(html).toContain(snippet)
      expect(html).not.toContain("<kbd>")
    }
  })

  it("projects kbd beside sub/sup, titled references and a shielded pipe without loss", () => {
    const html = exportHtml(makeState(COMBO_HTML_RISE_TABLE))
    expect(html).toContain("<kbd>Ctrl</kbd>")
    expect(html).toContain("<sub>2</sub>")
    expect(html).toContain("<sup>10</sup>")
    expect(html).toContain('<a href="https://r.example" title="RT">ref</a>')
    expect(html).toContain('<img src="./c.png" alt="pic" title="CT">')
    expect(html).toContain("<code>a | b</code>")

    const optInHtml = exportHtml(makeState(COMBO_TABLE, [], undefined, ALL_RISE))
    expect(optInHtml).toContain("<kbd>Ctrl</kbd>")
    expect(optInHtml).toContain("<sub>2</sub>")
    expect(optInHtml).toContain("<sup>10</sup>")
    expect(optInHtml).toContain("<code>a | b</code>")
  })

  it("includes base typography CSS in sync export", () => {
    const html = exportHtml(makeState("# Hi\n\nbody\n"))
    expect(html).toContain(`<style>${EXPORT_BODY_CSS}</style>`)
  })

  it("exports valid complex table HTMLBlock as semantic table and escapes invalid HTMLBlock", () => {
    const doc = [
      "<table>",
      "<thead>",
      "<tr>",
      '<th scope="col" colspan="2" align="center">Header</th>',
      "</tr>",
      "</thead>",
      "<tbody>",
      "<tr>",
      '<td rowspan="2">Span</td>',
      '<td><a href="https://example.com" title="Ex">Link</a><br><img src="./pic.png" alt="pic"></td>',
      "</tr>",
      "<tr>",
      "<td><strong>Cell</strong></td>",
      "</tr>",
      "</tbody>",
      "</table>",
      "",
      "<div>arbitrary html</div>",
    ].join("\n")
    const html = exportHtml(makeState(doc))
    expect(html).toContain('<th colspan="2" scope="col" align="center">Header</th>')
    expect(html).toContain('<td rowspan="2">Span</td>')
    expect(html).toContain('<a href="https://example.com" title="Ex">Link</a><br><img src="./pic.png" alt="pic">')
    expect(html).toContain("<td><strong>Cell</strong></td>")
    expect(html).toContain("&lt;div&gt;arbitrary html&lt;/div&gt;")
  })

  it("normalizes explicit page-break markers and escapes unsafe HTML", () => {
    const doc = [
      "Before",
      "",
      '<div class="page-break"></div>',
      "",
      '<hr class="pagebreak" />',
      "",
      '<div style="page-break-after: always;"></div>',
      "",
      '<div style="page-break-after: always; color: red"></div>',
      "",
      '<p style="break-after: page"></p>',
      "",
      '<div class="page-break" onclick="alert(1)"></div>',
      "",
      "After",
    ].join("\n")
    const html = exportHtml(makeState(doc))
    expect(html.match(/<div class="page-break"><\/div>/g)).toHaveLength(5)
    expect(html).toContain("&lt;div class=&quot;page-break&quot; onclick=&quot;alert(1)&quot;&gt;&lt;/div&gt;")
  })

  it("drops leading source whitespace so the first heading is the first body child", () => {
    const html = exportHtml(makeState("\n\n# Title\n\nAfter\n"))
    expect(html).toContain('<body><h1 id="title">Title</h1>')
    expect(html).toContain("<p>After</p>")
  })

  it("embeds the shared print contract after typography CSS", () => {
    const html = exportHtml(makeState("# Hi\n"))
    const page = html.indexOf("@page{size:210mm 297mm;margin:16mm 16mm 16mm 16mm}")
    const body = html.indexOf(`<style>${EXPORT_BODY_CSS}</style>`)
    expect(body).toBeGreaterThan(0)
    expect(page).toBeGreaterThan(body)
    expect(html).toContain(".page-break,.pagebreak{break-after:page")
  })

  it("uses escaped print headerTitle for document title and falls back to oh-my-md", async () => {
    const { DEFAULT_PRINT_SETUP } = await import("../src/export/printSetup")
    const defaultHtml = exportHtml(makeState("# Hi\n"))
    expect(defaultHtml).toContain("<title>oh-my-md</title>")
    const titledHtml = exportHtml(makeState("# Hi\n"), {
      ...DEFAULT_PRINT_SETUP,
      headerTitle: "Q4 <Report> & Notes",
    })
    expect(titledHtml).toContain("<title>Q4 &lt;Report&gt; &amp; Notes</title>")
  })

  it("derives heading ids from visible heading text matching outline anchors", async () => {
    const doc = [
      "## 3\\. Write your own skills",
      "",
      "## See [my *guide*](https://example.com) &amp; <kbd>Ctrl</kbd>",
      "",
      "## [ref][id] Heading",
      "",
      "[id]: https://ref.example",
    ].join("\n")
    for (const html of [exportHtml(makeState(doc)), await exportRichHtml(makeState(doc))]) {
      expect(html).toContain('<h2 id="3-write-your-own-skills">3. Write your own skills</h2>')
      expect(html).toContain('<h2 id="see-my-guide-ctrl">See <a href="https://example.com">my <em>guide</em></a> &amp; <kbd>Ctrl</kbd></h2>')
      expect(html).toContain('<h2 id="ref-heading"><a href="https://ref.example">ref</a> Heading</h2>')
    }
  })

  it("keeps Object.prototype entity names literal without throwing in sync and rich export", async () => {
    const doc = [
      "# &toString; Heading",
      "",
      "Body &constructor; &valueOf; &hasOwnProperty;",
      "",
      "| col |",
      "|---|",
      "| &toString; &hasOwnProperty; |",
    ].join("\n")
    for (const html of [exportHtml(makeState(doc)), await exportRichHtml(makeState(doc))]) {
      expect(html).toContain("&amp;toString;")
      expect(html).toContain("&amp;constructor;")
      expect(html).toContain("&amp;valueOf;")
      expect(html).toContain("&amp;hasOwnProperty;")
      expect(html).not.toContain("[native code]")
    }
  })
})

describe("rich html export", () => {
  it("includes base typography CSS and preserves Shiki dark CSS", async () => {
    const html = await exportRichHtml(makeState("# Hi\n\nbody\n"))
    expect(html).toContain(`<style>${EXPORT_BODY_CSS}</style>`)
    expect(html).toContain('html[data-omd-theme="dark"] .shiki')
  })

  it("injects customCss after the base CSS so user rules win", async () => {
    const custom = ".foo{color:red}"
    const html = await exportRichHtml(makeState("# Hi\n"), { customCss: custom })
    expect(html).toContain(`<style>${EXPORT_BODY_CSS}</style>`)
    expect(html).toContain(`<style>${custom}</style>`)
    expect(html.indexOf(custom)).toBeGreaterThan(html.indexOf(EXPORT_BODY_CSS))
  })

  it("omits customCss style block when not provided", async () => {
    const html = await exportRichHtml(makeState("# Hi\n"))
    expect(html).not.toContain("<style></style>")
  })

  it("renders heading ids, task checkboxes, emoji, footnotes, and strips front matter", async () => {
    const doc = [
      "---",
      "title: Hidden",
      "---",
      "",
      "# Section",
      "",
      "## Section",
      "",
      "- [x] Done",
      "- [ ] Todo",
      "",
      "Hi :smile:[^1]",
      "",
      "[^1]: Footnote body",
    ].join("\n")
    for (const html of [exportHtml(makeState(doc)), await exportRichHtml(makeState(doc))]) {
      expect(html).not.toContain("title: Hidden")
      expect(html).toContain('<h1 id="section">Section</h1>')
      expect(html).toContain('<h2 id="section-1">Section</h2>')
      expect(html).toContain('type="checkbox" class="omd-task-checkbox" disabled checked')
      expect(html).toContain('type="checkbox" class="omd-task-checkbox" disabled>')
      expect(html).toContain("😄")
      expect(html).toContain('href="#fn-1"')
      expect(html).toContain('id="fn-1"')
      expect(html).toContain("Footnote body")
    }
  })

  it("exports full content and bottom references when live syntaxTree is partial", async () => {
    const { EditorState } = await import("@codemirror/state")
    const { syntaxTree } = await import("@codemirror/language")
    const { markdownLanguageSupport } = await import("../src/parse/markdown")
    const filler = Array.from({ length: 1800 }, (_, i) => `Paragraph ${i} with enough text to exceed initial parse window.`).join("\n\n")
    const doc = `${filler}\n\n# Tail Heading\n\nSee [end][tail-ref].\n\n[tail-ref]: https://tail.example\n`
    const state = EditorState.create({ doc, extensions: [markdownLanguageSupport()] })
    const liveBefore = syntaxTree(state).length
    expect(liveBefore).toBeLessThan(state.doc.length)

    const html = await exportRichHtml(state)
    expect(html).toContain('<h1 id="tail-heading">Tail Heading</h1>')
    expect(html).toContain('<a href="https://tail.example">end</a>')
    expect(syntaxTree(state).length).toBe(liveBefore)
  })
})

describe("export html lang and locale-ordered CJK fonts", () => {
  it.each(["en", "zh-CN", "ja", "ko"] as const)(
    "emits valid BCP 47 lang=%s in sync and rich HTML exports",
    async (lang) => {
      const syncHtml = exportHtml(makeState("# Hello"), undefined, { lang })
      const richHtml = await exportRichHtml(makeState("# Hello"), { lang })
      expect(syncHtml).toContain(`<!doctype html><html lang="${lang}">`)
      expect(richHtml).toContain(`<!doctype html><html lang="${lang}" data-omd-theme="light" data-theme="light">`)
    },
  )

  it.each([
    "",
    "   ",
    'en" onclick="x',
    "invalid_tag!",
    "a",
    "en-",
    "-en",
  ])("omits invalid lang attribute %j in sync and rich HTML exports", async (lang) => {
    const syncHtml = exportHtml(makeState("# Hello"), undefined, { lang })
    const richHtml = await exportRichHtml(makeState("# Hello"), { lang })
    expect(syncHtml).toContain("<!doctype html><html>")
    expect(richHtml).toContain('<!doctype html><html data-omd-theme="light" data-theme="light">')
    expect(syncHtml).not.toContain("onclick=")
    expect(richHtml).not.toContain("onclick=")
  })

  it("orders CJK fallback fonts by html lang in EXPORT_BODY_CSS", () => {
    expect(EXPORT_BODY_CSS).toContain("--omd-export-cjk-font:")
    expect(EXPORT_BODY_CSS).toContain("var(--omd-export-cjk-font), sans-serif")

    const rootBlock = /:root\s*\{([^}]*)\}/.exec(EXPORT_BODY_CSS)?.[1] ?? ""
    const jaBlock = /html\[lang="ja"\][^{]*\{([^}]*)\}/.exec(EXPORT_BODY_CSS)?.[1] ?? ""
    const koBlock = /html\[lang="ko"\][^{]*\{([^}]*)\}/.exec(EXPORT_BODY_CSS)?.[1] ?? ""

    expect(rootBlock.indexOf('"PingFang SC"')).toBeGreaterThan(-1)
    expect(rootBlock.indexOf('"PingFang SC"')).toBeLessThan(rootBlock.indexOf('"Hiragino Sans"'))
    expect(rootBlock.indexOf('"Hiragino Sans"')).toBeLessThan(rootBlock.indexOf('"Apple SD Gothic Neo"'))

    expect(jaBlock.indexOf('"Hiragino Sans"')).toBeGreaterThan(-1)
    expect(jaBlock.indexOf('"Hiragino Sans"')).toBeLessThan(jaBlock.indexOf('"PingFang SC"'))
    expect(jaBlock.indexOf('"Yu Gothic UI"')).toBeLessThan(jaBlock.indexOf('"PingFang SC"'))
    expect(jaBlock.indexOf('"Noto Sans CJK JP"')).toBeLessThan(jaBlock.indexOf('"PingFang SC"'))

    expect(koBlock.indexOf('"Apple SD Gothic Neo"')).toBeGreaterThan(-1)
    expect(koBlock.indexOf('"Apple SD Gothic Neo"')).toBeLessThan(koBlock.indexOf('"PingFang SC"'))
    expect(koBlock.indexOf('"Malgun Gothic"')).toBeLessThan(koBlock.indexOf('"PingFang SC"'))
    expect(koBlock.indexOf('"Noto Sans CJK KR"')).toBeLessThan(koBlock.indexOf('"PingFang SC"'))
  })
})
