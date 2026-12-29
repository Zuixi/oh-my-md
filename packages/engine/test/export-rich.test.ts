import { describe, expect, it, vi, beforeEach } from "vitest"
import { readFileSync } from "node:fs"
import { createRequire } from "node:module"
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

vi.mock("mermaid", () => ({
  default: {
    initialize: vi.fn(),
    render: vi.fn().mockResolvedValue({ svg: "<svg>mock-mermaid</svg>" }),
  },
}))

vi.mock("katex/dist/katex.min.css?raw", () => {
  const require = createRequire(import.meta.url)
  return { default: readFileSync(require.resolve("katex/dist/katex.min.css"), "utf8") }
})

const { exportRichHtml, exportHtml } = await import("../src/export/html")
const { rewriteKatexExportCss } = await import("../src/export/katexAssets")

describe("exportRichHtml", () => {
  beforeEach(() => { vi.clearAllMocks() })

  it("sets window.__omdExportReady = true in the script tag", async () => {
    const html = await exportRichHtml(makeState("hello"))
    expect(html).toContain("window.__omdExportReady = true")
  })

  it("renders inline math with KaTeX, not bare <code>$a$</code>", async () => {
    const html = await exportRichHtml(makeState("Here is $a$ inline."))
    expect(html).toMatch(/katex|<math/)
    expect(html).not.toContain("<code>$a$</code>")
  })

  it("renders block math with KaTeX, not bare <code>", async () => {
    const html = await exportRichHtml(makeState("$$\n\\alpha\n$$"))
    expect(html).toMatch(/katex|<math/)
    expect(html).not.toMatch(/<code>\$\$/)
  })

  it("keeps repeat math exports byte-identical", async () => {
    const state = makeState("$x_1$\n\n$$\ny^2\n$$")
    const first = await exportRichHtml(state)
    const second = await exportRichHtml(state)
    expect(second).toBe(first)
    expect(second).toMatch(/katex|<math/)
  })

  it("shares the KaTeX HTML cache between live-preview widgets and exportRichHtml", async () => {
    const katex = (await import("katex")).default
    const { MathBlockWidget, InlineMathWidget } = await import("../src/decorations/widgets/math")
    const { loadKatexForDom } = await import("../src/math/service")
    await loadKatexForDom()

    const renderSpy = vi.spyOn(katex, "renderToString")
    try {
      const blockTex = "shared_{export} = \\frac{1}{2}"
      const inlineTex = "s_{i}"
      const blockDom = new MathBlockWidget(`$$\n${blockTex}\n$$`, 0).toDOM({ requestMeasure() {} } as never)
      const inlineDom = new InlineMathWidget(inlineTex).toDOM({ requestMeasure() {} } as never)
      blockDom.remove()
      inlineDom.remove()

      renderSpy.mockClear()
      const html = await exportRichHtml(makeState(`$${inlineTex}$\n\n$$\n${blockTex}\n$$`))
      expect(html).toMatch(/katex/)
      expect(renderSpy).not.toHaveBeenCalled()
    } finally {
      renderSpy.mockRestore()
    }
  })

  it("renders js fenced code with Shiki highlighting (style attributes or span)", async () => {
    const html = await exportRichHtml(makeState("```js\nconst x = 1\n```"))
    expect(html).toMatch(/class=|style=/)
    expect(html).toContain("const")
  })

  it("emits dual-theme code colors and a dark-scheme stylesheet", async () => {
    const html = await exportRichHtml(makeState("```js\nconst x = 1\n```"))
    expect(html).toContain("--shiki-dark")
    expect(html).toContain('html[data-omd-theme="dark"] .shiki')
  })

  it("renders valid mermaid as SVG wrapped in .omd-mermaid with intrinsic dimensions", async () => {
    const { clearMermaidSvgCache } = await import("../src/mermaid/renderer")
    clearMermaidSvgCache()
    const { default: mermaid } = await import("mermaid")
    vi.mocked(mermaid.render).mockResolvedValueOnce({
      svg: '<svg id="m1" width="100%" style="max-width: 1674px; background: transparent;" viewBox="0 0 1674 420"><g/></svg>',
    } as never)
    const html = await exportRichHtml(makeState("```mermaid\ngraph LR; A-->B\n```"))
    expect(html).toContain('<div class="omd-mermaid"><svg ')
    expect(html).toContain('width="1674"')
    expect(html).toContain('height="420"')
    expect(html).not.toContain('width="100%"')
    expect(html).not.toContain("max-width: 1674px")
    expect(html).toContain("background: transparent")
  })

  it("reuses the shared Mermaid cache across repeated diagrams while isolating exported SVG ids", async () => {
    const { clearMermaidSvgCache } = await import("../src/mermaid/renderer")
    clearMermaidSvgCache()
    const { default: mermaid } = await import("mermaid")
    vi.mocked(mermaid.render).mockClear()
    vi.mocked(mermaid.render).mockImplementation(async (id: string) => ({
      svg: `<svg id="${id}" width="100%" viewBox="0 0 900 300"><style>#${id} .n{}</style></svg>`,
    } as never))

    const doc = [
      "```mermaid",
      "flowchart LR; CacheExport1 --> CacheExport2",
      "```",
      "",
      "```mermaid",
      "flowchart LR; CacheExport1 --> CacheExport2",
      "```",
    ].join("\n")
    const html = await exportRichHtml(makeState(doc))
    expect(mermaid.render).toHaveBeenCalledTimes(1)
    const ids = [...html.matchAll(/<svg id="([^"]+)"/g)].map(match => match[1])
    expect(ids).toHaveLength(2)
    expect(ids[0]).not.toBe(ids[1])
  })

  it("caps mermaid SVG width in fullWidth mode so static PNG exports never clip wide diagrams", async () => {
    const html = await exportRichHtml(makeState("```mermaid\ngraph LR; A-->B\n```"), { fullWidth: true })
    expect(html).toContain(".omd-mermaid svg{max-width:100%;height:auto}")
  })

  it("exports an empty mermaid fence as a labeled empty state without leaking raw fence markers", async () => {
    const { default: mermaid } = await import("mermaid")
    const html = await exportRichHtml(makeState("```mermaid\n```"))
    expect(mermaid.render).not.toHaveBeenCalled()
    expect(html).toContain('class="omd-mermaid-fallback omd-mermaid-empty"')
    expect(html).toContain('data-omd-mermaid-state="empty"')
    expect(html).not.toContain("```mermaid")
  })

  it("exports a whitespace-only mermaid fence as a labeled empty state", async () => {
    const { default: mermaid } = await import("mermaid")
    const html = await exportRichHtml(makeState("```mermaid\n   \n```"))
    expect(mermaid.render).not.toHaveBeenCalled()
    expect(html).toContain('data-omd-mermaid-state="empty"')
    expect(html).not.toContain("```mermaid")
  })

  it("keeps empty non-mermaid code fences empty without leaking raw fence markers", async () => {
    const rich = await exportRichHtml(makeState("```js\n```"))
    const sync = exportHtml(makeState("```js\n```"))
    expect(rich).not.toContain("```js")
    expect(sync).toContain("<pre><code></code></pre>")
    expect(sync).not.toContain("```js")
  })

  it("falls back to a labeled details block with escaped source for bad mermaid, does not throw", async () => {
    const { default: mermaid } = await import("mermaid")
    vi.mocked(mermaid.render).mockRejectedValueOnce(new Error("parse error"))
    const src = "```mermaid\n<script>alert(1)</script> !!!invalid syntax!!!\n```"
    const html = await exportRichHtml(makeState(src))
    expect(html).toContain('class="omd-mermaid-fallback omd-mermaid-error"')
    expect(html).toContain('data-omd-mermaid-state="error"')
    expect(html).toContain("<summary>Mermaid diagram could not be rendered</summary>")
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt; !!!invalid syntax!!!")
    expect(html).not.toContain("<script>alert(1)</script>")
  })

  it("preserves source document (does not mutate state)", async () => {
    const doc = "# Title\n\n$x^2$\n\n```js\nfoo()\n```\n"
    const state = makeState(doc)
    await exportRichHtml(state)
    expect(state.doc.toString()).toBe(doc)
  })

  it("renders $a$ inside a table cell with KaTeX, not bare <code>", async () => {
    const doc = "| math |\n|------|\n| $a$  |\n"
    const html = await exportRichHtml(makeState(doc))
    expect(html).toContain("<table>")
    expect(html).toMatch(/katex|<math/)
    expect(html).not.toContain("<code>$a$</code>")
  })

  it("agrees with sync export on inline/reference link and image semantics", async () => {
    const doc = "See [the *site*](https://e.com \"T & T\"), [ref][id], ![pic][img], www.example.com, foo@example.com, and [a &amp; b](https://x.example).\n\n[id]: https://ref.example \"R\"\n[img]: ./p.png \"P\"\n"
    const sync = exportHtml(makeState(doc))
    const rich = await exportRichHtml(makeState(doc))
    const snippets = [
      '<a href="https://e.com" title="T &amp; T">the <em>site</em></a>',
      '<a href="https://ref.example" title="R">ref</a>',
      '<img src="./p.png" alt="pic" title="P">',
      '<a href="https://www.example.com">www.example.com</a>',
      '<a href="mailto:foo@example.com">foo@example.com</a>',
      '<a href="https://x.example">a &amp; b</a>',
    ]
    for (const snippet of snippets) {
      expect(sync).toContain(snippet)
      expect(rich).toContain(snippet)
    }
  })

  it("resolves reference links and image titles inside rich table cells", async () => {
    const doc = "| [ref][id] | ![pic][img] |\n|---|---|\n\n[id]: https://r.example \"RT\"\n[img]: ./c.png \"CT\"\n"
    const html = await exportRichHtml(makeState(doc))
    expect(html).toContain('<th><a href="https://r.example" title="RT">ref</a></th>')
    expect(html).toContain('<th><img src="./c.png" alt="pic" title="CT"></th>')
  })

  it("projects every cell construct through the single cell model", async () => {
    const doc = [
      "| pipe | break | list | image | math | rise |",
      "|---|---|---|---|---|---|",
      "| a \\| b | before<br>after | 1. one<br>2. `two` | ![alt](x.png) | $x_1$ | H<sub>2</sub>O 2<sup>10</sup> |",
    ].join("\n")
    const html = await exportRichHtml(makeState(doc), {
      resolveImageSrc: src => `data:image/png;base64,${src}`,
    })
    expect(html).toContain("<td>a | b</td>")
    expect(html).not.toContain("a \\| b")
    expect(html).toContain("<td>before<br>after</td>")
    expect(html).toContain("<td>1. one<br>2. <code>two</code></td>")
    expect(html).toContain('<img src="data:image/png;base64,x.png" alt="alt">')
    expect(html).toMatch(/katex/)
    expect(html).not.toContain("<code>x_1</code>")
    expect(html).toContain("<sub>2</sub>")
    expect(html).toContain("<sup>10</sup>")

    const shorthandDoc = "| rise |\n|---|\n| H~2~O 2^10^ |"
    const defaultHtml = await exportRichHtml(makeState(shorthandDoc))
    expect(defaultHtml).toContain("H~2~O 2^10^")
    expect(defaultHtml).not.toContain("<sub>2</sub>")
    const optInHtml = await exportRichHtml(makeState(shorthandDoc, [], undefined, ALL_RISE))
    expect(optInHtml).toContain("<sub>2</sub>")
    expect(optInHtml).toContain("<sup>10</sup>")
  })

  it("resolves cell references defined after the table, with titles", async () => {
    const doc = [
      "| link | image |",
      "|---|---|",
      "| [ref][id] | ![pic][img] |",
      "",
      '[id]: https://r.example "RT"',
      '[img]: ./after.png "CT"',
    ].join("\n")
    const html = await exportRichHtml(makeState(doc), {
      resolveImageSrc: src => `data:image/png;base64,${src}`,
    })
    expect(html).toContain('<td><a href="https://r.example" title="RT">ref</a></td>')
    expect(html).toContain('<td><img src="data:image/png;base64,./after.png" alt="pic" title="CT"></td>')
    expect(html).not.toContain("[ref][id]")
    expect(html).not.toContain("![pic][img]")
  })

  it("reports remote images through onRemoteImage, including reference and table images", async () => {
    const seen: string[] = []
    const doc = [
      "![inline](https://a.example/x.png)",
      "",
      "![ref][img]",
      "",
      "| cell |",
      "|---|",
      "| ![table](https://b.example/y.png) |",
      "",
      "[img]: https://c.example/z.png",
    ].join("\n")
    await exportRichHtml(makeState(doc), { onRemoteImage: src => { seen.push(src) } })
    expect(seen.sort()).toEqual([
      "https://a.example/x.png",
      "https://b.example/y.png",
      "https://c.example/z.png",
    ])
  })

  it("does not report local images as remote", async () => {
    const seen: string[] = []
    await exportRichHtml(makeState("![local](./pic.png)"), {
      resolveImageSrc: src => `data:image/png;base64,resolved-${src}`,
      onRemoteImage: src => { seen.push(src) },
    })
    expect(seen).toEqual([])
  })

  it("escapes a closing style tag in custom CSS", async () => {
    const html = await exportRichHtml(makeState("hello"), {
      customCss: "body{color:red}</style><script>globalThis.pwned=true</script>",
    })
    expect(html).not.toContain("</style><script>")
    expect(html).toContain("<\\/style><script>")
  })

  it("rewrites local relative image src via resolveImageSrc", async () => {
    const doc = "![pic](./pic.png \"P\")"
    const html = await exportRichHtml(makeState(doc), {
      resolveImageSrc: (src) => `data:image/png;base64,resolved-${src}`,
    })
    expect(html).toContain('data:image/png;base64,resolved-./pic.png')
    expect(html).toContain('alt="pic"')
    expect(html).toContain('title="P"')
  })

  it("rewrites a reference image src without dropping alt or title", async () => {
    const doc = "![pic][img]\n\n[img]: ./ref.png \"CT\"\n"
    const html = await exportRichHtml(makeState(doc), {
      resolveImageSrc: (src) => `data:image/png;base64,resolved-${src}`,
    })
    expect(html).toContain('<img src="data:image/png;base64,resolved-./ref.png" alt="pic" title="CT">')
  })

  it("exports valid complex table HTMLBlock with resolveImageSrc and escapes invalid HTMLBlock", async () => {
    const doc = [
      "<table>",
      "<tbody>",
      "<tr>",
      '<td rowspan="2">A</td>',
      '<td><img src="./local.png" alt="local" title="LT"></td>',
      "</tr>",
      "<tr>",
      '<td><img src="https://example.com/remote.png" alt="remote"></td>',
      "</tr>",
      "</tbody>",
      "</table>",
      "",
      "<table><tbody><tr><td onclick=\"alert(1)\">bad</td></tr></tbody></table>",
    ].join("\n")
    const html = await exportRichHtml(makeState(doc), {
      resolveImageSrc: (src) => `data:image/png;base64,resolved-${src}`,
    })
    expect(html).toContain('<td rowspan="2">A</td>')
    expect(html).toContain('<img src="data:image/png;base64,resolved-./local.png" alt="local" title="LT">')
    expect(html).toContain('<img src="https://example.com/remote.png" alt="remote">')
    expect(html).toContain("&lt;table&gt;&lt;tbody&gt;&lt;tr&gt;&lt;td onclick=&quot;alert(1)&quot;&gt;bad&lt;/td&gt;&lt;/tr&gt;&lt;/tbody&gt;&lt;/table&gt;")
  })

  it("exports a fixed <kbd> pair as a kbd container", async () => {
    const html = await exportRichHtml(makeState("Press <kbd>Ctrl</kbd> now"))
    expect(html).toContain("<p>Press <kbd>Ctrl</kbd> now</p>")
  })

  it("keeps the inline semantics nested inside a kbd pair", async () => {
    const html = await exportRichHtml(makeState("<kbd>**Ctrl** + *K*</kbd>"))
    expect(html).toContain("<kbd><strong>Ctrl</strong> + <em>K</em></kbd>")
  })

  it("exports a kbd pair inside a table cell", async () => {
    const html = await exportRichHtml(makeState("| key |\n|---|\n| <kbd>Ctrl</kbd> |"))
    expect(html).toContain("<td><kbd>Ctrl</kbd></td>")
  })

  it("keeps invalid kbd forms literal", async () => {
    const cases: Array<[string, string[]]> = [
      ['<kbd class="x">Ctrl</kbd>', ["&lt;kbd class=&quot;x&quot;&gt;Ctrl&lt;/kbd&gt;"]],
      ["<kbd>Ctrl", ["&lt;kbd&gt;Ctrl"]],
      ["<kbd>a\n\nb</kbd>", ["&lt;kbd&gt;a", "b&lt;/kbd&gt;"]],
    ]
    for (const [doc, expected] of cases) {
      const html = await exportRichHtml(makeState(doc))
      for (const snippet of expected) expect(html).toContain(snippet)
      expect(html).not.toContain("<kbd>")
    }
  })

  it("projects kbd beside sub/sup, titled references and a shielded pipe without loss", async () => {
    const html = await exportRichHtml(makeState(COMBO_HTML_RISE_TABLE), {
      resolveImageSrc: src => `data:image/png;base64,${src}`,
    })
    expect(html).toContain("<kbd>Ctrl</kbd>")
    expect(html).toContain("<sub>2</sub>")
    expect(html).toContain("<sup>10</sup>")
    expect(html).toContain('<a href="https://r.example" title="RT">ref</a>')
    expect(html).toContain('<img src="data:image/png;base64,./c.png" alt="pic" title="CT">')
    expect(html).toContain("<code>a | b</code>")

    const optInHtml = await exportRichHtml(makeState(COMBO_TABLE, [], undefined, ALL_RISE), {
      resolveImageSrc: src => `data:image/png;base64,${src}`,
    })
    expect(optInHtml).toContain("<kbd>Ctrl</kbd>")
    expect(optInHtml).toContain("<sub>2</sub>")
    expect(optInHtml).toContain("<sup>10</sup>")
    expect(optInHtml).toContain("<code>a | b</code>")
  })

  it("does not rewrite remote http image src", async () => {
    const doc = "![alt](http://example.com/img.png)"
    const html = await exportRichHtml(makeState(doc), {
      resolveImageSrc: () => "should-not-be-used",
    })
    expect(html).toContain("http://example.com/img.png")
    expect(html).toContain('alt="alt"')
    expect(html).not.toContain("should-not-be-used")
  })

  it("emits explicit light theme attributes by default", async () => {
    const html = await exportRichHtml(makeState("# Hi"))
    expect(html).toMatch(/<html data-omd-theme="light" data-theme="light">/)
  })

  it("emits explicit dark theme attributes and dark-scoped base CSS", async () => {
    const html = await exportRichHtml(makeState("# Hi"), { theme: "dark" })
    expect(html).toMatch(/<html data-omd-theme="dark" data-theme="dark">/)
    expect(html).toContain('html[data-omd-theme="dark"] body')
    expect(html).not.toContain("prefers-color-scheme")
  })

  it("awaits a promise-returning resolveImageSrc for inline images", async () => {
    const html = await exportRichHtml(makeState("![pic](./pic.png \"P\")"), {
      resolveImageSrc: async (src) => `data:image/png;base64,${src}`,
    })
    expect(html).toContain('<img src="data:image/png;base64,./pic.png" alt="pic" title="P">')
  })

  it("awaits a promise-returning resolveImageSrc for a complex table image", async () => {
    const doc = [
      "<table>",
      "<tbody>",
      "<tr>",
      '<td><img src="./local.png" alt="local"></td>',
      "</tr>",
      "</tbody>",
      "</table>",
    ].join("\n")
    const html = await exportRichHtml(makeState(doc), {
      resolveImageSrc: async (src) => `data:image/png;base64,${src}`,
    })
    expect(html).toContain('<td><img src="data:image/png;base64,./local.png" alt="local"></td>')
  })

  it("can use the full render width for native screenshots", async () => {
    const html = await exportRichHtml(makeState("hello"), { fullWidth: true })
    expect(html).toContain("<style>html,body{max-width:none;overflow-x:hidden}</style>")
    const reading = await exportRichHtml(makeState("hello"))
    expect(reading).not.toContain("<style>html,body{max-width:none")
  })

  it("embeds the KaTeX stylesheet with single woff2 data URLs and no external font URLs", async () => {
    const html = await exportRichHtml(makeState("$a$"))
    expect(html).toContain(".katex")
    expect(html).toContain("data:font/woff2")
    expect(html).not.toContain("fonts/KaTeX_")
    expect(html).not.toContain("/assets/KaTeX_")
    const dataUrlMatches = html.match(/data:font\/woff2;base64,/g) ?? []
    expect(dataUrlMatches).toHaveLength(20)
    expect(html).not.toMatch(/url\(\s*(?!(?:['"]?\s*data:))/i)
  })

  it("omits KaTeX stylesheet and embedded fonts when exporting a document without math", async () => {
    const html = await exportRichHtml(makeState("# Plain Document\n\nJust prose."))
    expect(html).not.toContain("data:font/woff2;base64,")
    expect(html).not.toContain("KaTeX_Main")
  })

  it("rewrites Vite-hashed /assets/ font URLs and rejects surviving external URLs", () => {
    const sample = '@font-face{font-family:KaTeX_Main;src:url(/assets/KaTeX_Main-Regular-B22Nviop.woff2) format("woff2"),url(/assets/KaTeX_Main-Regular-Dr94JaBh.woff) format("woff")}'
    const map = new Map([["KaTeX_Main-Regular", "data:font/woff2;base64,AAA"]])
    const out = rewriteKatexExportCss(sample, map)
    expect(out).toBe('@font-face{font-family:KaTeX_Main;src:url("data:font/woff2;base64,AAA") format("woff2")}')
    expect(() => rewriteKatexExportCss("@font-face{src:url(/assets/other.woff2)}", map)).toThrow()
  })

  it("waits for fonts and image decodes before marking the export ready", async () => {
    const html = await exportRichHtml(makeState("hello"))
    expect(html).toContain("document.fonts.ready")
    expect(html).toContain("img.decode()")
    expect(html).toContain("catch(() => { incomplete = true })")
    expect(html).toContain("4500")
    expect(html).toContain("window.__omdExportIncomplete")
    expect(html).toContain("window.__omdExportHeight")
    expect(html).toContain("window.__omdExportReady = true")
  })

  it("normalizes explicit page-break markers in rich export", async () => {
    const doc = [
      "Page 1",
      "",
      '<div style="page-break-after: always;"></div>',
      "",
      '<div class="page-break"></div>',
      "",
      "Page 3",
    ].join("\n")
    const html = await exportRichHtml(makeState(doc))
    expect(html.match(/<div class="page-break"><\/div>/g)).toHaveLength(2)
  })

  it("drops leading source whitespace so the first heading is the first body child", async () => {
    const html = await exportRichHtml(makeState("\n\n# Title\n\nAfter\n"))
    expect(html).toContain('<body><h1 id="title">Title</h1>')
    expect(html).toContain("<p>After</p>")
  })

  it("highlights fenced code blocks that carry a title", async () => {
    const html = await exportRichHtml(makeState("```ts app.ts\nconst n: number = 1\n```"))
    expect(html).toContain('<div class="omd-code-title">app.ts</div>')
    expect(html).toContain("--shiki-dark")
  })

  it("places print styles after base typography and before customCss and sets title", async () => {
    const { DEFAULT_PRINT_SETUP } = await import("../src/export/printSetup")
    const { EXPORT_BODY_CSS } = await import("../src/export/styles")
    const custom = "@page{margin:25mm}"
    const html = await exportRichHtml(makeState("# Hi"), {
      customCss: custom,
      print: { ...DEFAULT_PRINT_SETUP, headerTitle: "Spec & Notes" },
    })
    const bodyPos = html.indexOf(`<style>${EXPORT_BODY_CSS}</style>`)
    const printPos = html.indexOf("@page{size:210mm 297mm")
    const customPos = html.indexOf(`<style>${custom}</style>`)
    expect(bodyPos).toBeGreaterThan(0)
    expect(printPos).toBeGreaterThan(bodyPos)
    expect(customPos).toBeGreaterThan(printPos)
    expect(html).toContain("<title>Spec &amp; Notes</title>")
  })

  it("assigns deterministic heading IDs even when an earlier heading resolves slower than a later duplicate", async () => {
    const doc = [
      "# ![icon](./slow.png) Heading",
      "",
      "# ![icon](./fast.png) Heading",
      "",
      "# ![icon](./medium.png) Heading",
    ].join("\n")
    const html = await exportRichHtml(makeState(doc), {
      resolveImageSrc: async (src) => {
        if (src.includes("slow")) await new Promise(resolve => setTimeout(resolve, 40))
        if (src.includes("medium")) await new Promise(resolve => setTimeout(resolve, 15))
        return `data:image/png;base64,${src}`
      },
    })
    const ids = [...html.matchAll(/<h1 id="([^"]+)">/g)].map(match => match[1])
    expect(ids).toEqual(["icon-heading", "icon-heading-1", "icon-heading-2"])
  })

  it("embeds KaTeX CSS when the only math in the document is inside a GFM table cell", async () => {
    const doc = [
      "| formula |",
      "|---------|",
      "| $a^2 + b^2 = c^2$ |",
    ].join("\n")
    const html = await exportRichHtml(makeState(doc))
    expect(html).toContain(".katex")
    expect(html).toContain("data:font/woff2;base64,")
  })

  it("bounds async sibling task concurrency without serializing every task", async () => {
    const images = Array.from({ length: 18 }, (_, i) => `![img${i}](./img-${i}.png)`).join("\n\n")
    let inFlight = 0
    let maxInFlight = 0
    const html = await exportRichHtml(makeState(images), {
      resolveImageSrc: async (src) => {
        inFlight += 1
        maxInFlight = Math.max(maxInFlight, inFlight)
        await new Promise(resolve => setTimeout(resolve, 10))
        inFlight -= 1
        return `data:image/png;base64,${src}`
      },
    })
    expect(maxInFlight).toBeGreaterThan(1)
    expect(maxInFlight).toBeLessThanOrEqual(8)
    expect(html).toContain("data:image/png;base64,./img-17.png")
  })

  it("prepareExportDocumentAsync matches prepareExportDocument and yields across time slices", async () => {
    const { prepareExportDocument, prepareExportDocumentAsync } = await import("../src/export/exportDoc")
    const { EditorState } = await import("@codemirror/state")
    const { markdownLanguageSupport } = await import("../src/parse/markdown")
    const doc = Array.from({ length: 120 }, (_, i) =>
      `## Section ${i}\n\nParagraph with [link][r${i}] and **bold**.\n\n[r${i}]: https://example.com/${i}`,
    ).join("\n\n")
    const state = EditorState.create({ doc, extensions: [markdownLanguageSupport()] })
    const syncCtx = prepareExportDocument(state)
    let ticks = 0
    let yields = 0
    const asyncCtx = await prepareExportDocumentAsync(state, {
      budgetMs: 1,
      now: () => {
        ticks += 2
        return ticks
      },
      yieldSlice: async () => {
        yields += 1
      },
    })
    expect(yields).toBeGreaterThan(0)
    expect(asyncCtx.topNode.toString()).toBe(syncCtx.topNode.toString())
    expect(asyncCtx.refs.resolveReference("r42")?.href).toBe("https://example.com/42")
  })

  it("tracks ctx.hasMath only on non-fallback KaTeX markup", async () => {
    const { prepareExportDocumentAsync } = await import("../src/export/exportDoc")
    const ctx = await prepareExportDocumentAsync(makeState("plain"))
    expect(ctx.hasMath()).toBe(false)
    ctx.markMathFromHtml("<code>$bad$</code>")
    expect(ctx.hasMath()).toBe(false)
    ctx.markMathFromHtml('<span class="katex">x</span>')
    expect(ctx.hasMath()).toBe(true)
  })

  it("renders inline code with <code> tags and escaped HTML matching sync export", async () => {
    const doc = "use `foo` and `<script>` and `a & b`"
    const rich = await exportRichHtml(makeState(doc))
    const sync = exportHtml(makeState(doc))
    const expected = "<p>use <code>foo</code> and <code>&lt;script&gt;</code> and <code>a &amp; b</code></p>"
    expect(sync).toContain(expected)
    expect(rich).toContain(expected)
  })

  it("cancels queued async export tasks immediately when an early task rejects", async () => {
    const images = [
      ...Array.from({ length: 18 }, (_, i) => `![img${i}](./fail-cancel-${i}.png)`),
      "![remote](https://late.example/should-not-run.png)",
    ].join("\n\n")
    const invoked: string[] = []
    const remoteSeen: string[] = []
    await expect(
      exportRichHtml(makeState(images), {
        resolveImageSrc: async (src) => {
          invoked.push(src)
          if (src.includes("fail-cancel-0")) {
            await new Promise(resolve => setTimeout(resolve, 5))
            throw new Error("boom-image-0")
          }
          await new Promise(resolve => setTimeout(resolve, 30))
          return `data:image/png;base64,${src}`
        },
        onRemoteImage: src => { remoteSeen.push(src) },
      }),
    ).rejects.toThrow("boom-image-0")
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(invoked.length).toBeLessThanOrEqual(6)
    expect(remoteSeen).toEqual([])
  })

  it("drains synchronously throwing tasks iteratively without stack overflow and cancels the rest", async () => {
    const { prepareExportDocumentAsync } = await import("../src/export/exportDoc")
    const ctx = await prepareExportDocumentAsync(makeState("plain"))
    let calls = 0
    const tasks = Array.from({ length: 500 }, () =>
      ctx.schedule(() => {
        calls += 1
        throw new Error("sync-boom")
      }),
    )
    await expect(Promise.all(tasks)).rejects.toThrow("sync-boom")
    expect(calls).toBe(1)
  })

  it("normalizes whitespace around table-cell math to share mathHtmlCache with top-level math", async () => {
    const katex = (await import("katex")).default
    const { renderMathHtml } = await import("../src/export/richRenderers")
    const { prepareExportDocumentAsync } = await import("../src/export/exportDoc")
    const { richTableHtml } = await import("../src/export/tableHtml")
    const renderSpy = vi.spyOn(katex, "renderToString")
    try {
      const top = "table_{trim_probe} + 1"
      await renderMathHtml(top, false)
      expect(renderSpy).toHaveBeenCalledTimes(1)
      renderSpy.mockClear()

      const state = makeState(`| formula |\n|---|\n| $$ ${top} $$ |`)
      const ctx = await prepareExportDocumentAsync(state)
      const tableNode = ctx.topNode.getChild("Table")!
      const html = await richTableHtml(tableNode, state, ctx, {})
      expect(html).toMatch(/katex/)
      expect(ctx.hasMath()).toBe(true)
      expect(renderSpy).not.toHaveBeenCalled()
    } finally {
      renderSpy.mockRestore()
    }
  })

  it("uses structure-only detached parsing for partial-tree fenced code export without touching live syntaxTree", async () => {
    const { EditorState } = await import("@codemirror/state")
    const { syntaxTree } = await import("@codemirror/language")
    const { markdownLanguageSupport } = await import("../src/parse/markdown")
    const filler = Array.from({ length: 1800 }, (_, i) => `Paragraph ${i} with enough text to exceed initial parse window.`).join("\n\n")
    const doc = `${filler}\n\n\`\`\`ts\nconst tailValue: number = 42\n\`\`\`\n`
    const state = EditorState.create({ doc, extensions: [markdownLanguageSupport()] })
    const liveBefore = syntaxTree(state).length
    expect(liveBefore).toBeLessThan(state.doc.length)

    const sync = exportHtml(state)
    const rich = await exportRichHtml(state)
    expect(sync).toContain("<pre><code>const tailValue: number = 42</code></pre>")
    expect(rich).toContain("tailValue")
    expect(rich).toContain("--shiki-dark")
    expect(syntaxTree(state).length).toBe(liveBefore)
  })

  it("deduplicates repeated image sources inside a complex table", async () => {
    const doc = [
      "<table>",
      "<tbody>",
      "<tr>",
      '<td><img src="./dup.png" alt="a"></td>',
      '<td><img src="./dup.png" alt="b"></td>',
      '<td><img src="./dup.png" alt="c"></td>',
      "</tr>",
      "</tbody>",
      "</table>",
    ].join("\n")
    const resolveImageSrc = vi.fn(async (src: string) => `data:image/png;base64,resolved-${src}`)
    const html = await exportRichHtml(makeState(doc), { resolveImageSrc })
    expect(resolveImageSrc).toHaveBeenCalledTimes(1)
    expect(html.match(/data:image\/png;base64,resolved-\.\/dup\.png/g)).toHaveLength(3)
  })
})
