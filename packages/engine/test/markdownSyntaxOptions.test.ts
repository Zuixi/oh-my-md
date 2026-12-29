import { EditorState, Text } from "@codemirror/state"
import { EditorView } from "@codemirror/view"
import { forceParsing, syntaxTree } from "@codemirror/language"
import { afterEach, describe, expect, it } from "vitest"
import {
  DEFAULT_MARKDOWN_SYNTAX,
  createDocumentIndexEngine,
  editorExtensions,
  exportHtml,
  exportRichHtml,
  findAnchorPosition,
  markdownSyntaxFacet,
  planSmartPaste,
  prepareSmartPaste,
  setMarkdownSyntax,
  type MarkdownSyntaxOptions,
} from "../src/index"
import { parseCell } from "../src/parse/cell"
import { collectDecorationSpecs, drainPendingLiveBuild } from "../src/decorations/build"
import { makeState } from "./helpers"

const REPRO_LINE = "**合计：基础方案约 4~6 人日；含弱网缓存优化约 4~7 人日（1人约 1 周，多人并行可压缩）。**"
const ALL_RISE: MarkdownSyntaxOptions = { subscript: true, superscript: true }

const views: EditorView[] = []

afterEach(() => {
  for (const view of views.splice(0)) {
    view.dom.parentElement?.remove()
    view.destroy()
  }
})

function mountEditor(doc: string, markdownSyntax?: MarkdownSyntaxOptions): EditorView {
  const host = document.createElement("div")
  document.body.appendChild(host)
  const view = new EditorView({
    state: EditorState.create({
      doc,
      extensions: [editorExtensions({ markdownSyntax })],
    }),
    parent: host,
  })
  forceParsing(view, view.state.doc.length, 10000)
  drainPendingLiveBuild(view)
  views.push(view)
  return view
}

function syntaxNodeNames(state: EditorState): string[] {
  const out: string[] = []
  syntaxTree(state).iterate({ enter: node => { out.push(node.name) } })
  return out
}

describe("MarkdownSyntaxOptions end-to-end regressions", () => {
  it("preserves the exact Chinese tilde-range repro string across Live Preview, tables, export, and smart paste", async () => {
    for (const syntax of [DEFAULT_MARKDOWN_SYNTAX, ALL_RISE]) {
      const state = makeState(REPRO_LINE, [], undefined, syntax)
      const names = syntaxNodeNames(state)
      expect(names).toContain("StrongEmphasis")
      expect(names).not.toContain("Subscript")
      expect(names).not.toContain("RiseMark")

      const specs = collectDecorationSpecs(state, 0, REPRO_LINE.length)
      expect(specs.some(spec => spec.tag === "mark:omd-sub")).toBe(false)
      expect(specs.some(spec => spec.tag === "replace:RiseMark")).toBe(false)

      const cellNodes = parseCell(REPRO_LINE, { pipeEscapes: "gfm-table", markdownSyntax: syntax })
      expect(cellNodes).toEqual([
        {
          type: "strong",
          children: [
            { type: "text", text: "合计：基础方案约 4~6 人日；含弱网缓存优化约 4~7 人日（1人约 1 周，多人并行可压缩）。" },
          ],
        },
      ])

      const tableDoc = `| 估算 |\n| --- |\n| ${REPRO_LINE} |`
      const tableView = mountEditor(tableDoc, syntax)
      const td = tableView.dom.querySelector("td")
      expect(td?.querySelector("sub")).toBeNull()
      expect(td?.querySelector("strong")?.textContent).toBe(
        "合计：基础方案约 4~6 人日；含弱网缓存优化约 4~7 人日（1人约 1 周，多人并行可压缩）。",
      )

      const syncHtml = exportHtml(state)
      expect(syncHtml).toContain("<strong>合计：基础方案约 4~6 人日；含弱网缓存优化约 4~7 人日（1人约 1 周，多人并行可压缩）。</strong>")
      expect(syncHtml).not.toContain("<sub>")

      const richHtml = await exportRichHtml(state, { includeReadyScript: false })
      expect(richHtml).toContain("<strong>合计：基础方案约 4~6 人日；含弱网缓存优化约 4~7 人日（1人约 1 周，多人并行可压缩）。</strong>")
      expect(richHtml).not.toContain("<sub>")

      const preparedPlain = prepareSmartPaste({
        plainText: "合计：基础方案约 4~6 人日；含弱网缓存优化约 4~7 人日（1人约 1 周，多人并行可压缩）。",
        html: "<p>合计：基础方案约 4~6 人日；含弱网缓存优化约 4~7 人日（1人约 1 周，多人并行可压缩）。</p>",
      })
      const hostState = makeState("", [], undefined, syntax)
      const plainPlan = planSmartPaste(preparedPlain, hostState, { from: 0, to: 0 })
      expect(plainPlan.kind).toBe("plain")
      expect(plainPlan.text).toBe("合计：基础方案约 4~6 人日；含弱网缓存优化约 4~7 人日（1人约 1 周，多人并行可压缩）。")

      const preparedStrong = prepareSmartPaste({
        plainText: "合计：基础方案约 4~6 人日；含弱网缓存优化约 4~7 人日（1人约 1 周，多人并行可压缩）。",
        html: "<p><strong>合计：基础方案约 4~6 人日；含弱网缓存优化约 4~7 人日（1人约 1 周，多人并行可压缩）。</strong></p>",
      })
      const strongPlan = planSmartPaste(preparedStrong, hostState, { from: 0, to: 0 })
      expect(strongPlan.kind).toBe("markdown")
      expect(strongPlan.text).toBe(REPRO_LINE)
    }
  })

  it("supports always-on <sub> and <sup> tags in Live Preview, table cells, and export with toggles off", async () => {
    const doc = "H<sub>2</sub>O and x<sup>2</sup>\n\n| formula |\n| --- |\n| H<sub>2</sub>O 2<sup>10</sup> |"
    const view = mountEditor(doc, DEFAULT_MARKDOWN_SYNTAX)
    expect(view.state.facet(markdownSyntaxFacet)).toEqual(DEFAULT_MARKDOWN_SYNTAX)

    const specs = collectDecorationSpecs(view.state, 0, doc.length)
    expect(specs.some(spec => spec.tag === "mark:omd-sub")).toBe(true)
    expect(specs.some(spec => spec.tag === "mark:omd-sup")).toBe(true)
    expect(view.dom.querySelector("td sub")?.textContent).toBe("2")
    expect(view.dom.querySelector("td sup")?.textContent).toBe("10")

    const html = exportHtml(view.state)
    expect(html).toContain("<p>H<sub>2</sub>O and x<sup>2</sup></p>")
    expect(html).toContain("<td>H<sub>2</sub>O 2<sup>10</sup></td>")

    const rich = await exportRichHtml(view.state, { includeReadyScript: false })
    expect(rich).toContain("<p>H<sub>2</sub>O and x<sup>2</sup></p>")
    expect(rich).toContain("<td>H<sub>2</sub>O 2<sup>10</sup></td>")

    expect(exportHtml(makeState('<sub class="x">2</sub>'))).toContain('&lt;sub class=&quot;x&quot;&gt;2&lt;/sub&gt;')
    expect(exportHtml(makeState("<sub>unclosed"))).toContain("&lt;sub&gt;unclosed")
    expect(exportHtml(makeState("<sub>`</sub>`ok</sub>"))).toContain("<sub><code>&lt;/sub&gt;</code>ok</sub>")
  })

  it("enforces strict Pandoc-style whitespace rules when opt-in ~x~ and ^x^ are enabled", () => {
    const valid = makeState("H~2~O x^2^ ~a\\ b~", [], undefined, ALL_RISE)
    expect(exportHtml(valid)).toContain("H<sub>2</sub>O x<sup>2</sup> <sub>a\\ b</sub>")

    for (const rejected of ["~a b~", "~a\tb~", "~a\u3000b~", "^a b^", "^a\tb^", "^a\u3000b^"]) {
      const state = makeState(rejected, [], undefined, ALL_RISE)
      expect(syntaxNodeNames(state)).not.toContain("Subscript")
      expect(syntaxNodeNames(state)).not.toContain("Superscript")
    }

    const tildeRuns = makeState("~~strike~~ and ~~unclosed~", [], undefined, ALL_RISE)
    expect(syntaxNodeNames(tildeRuns)).toContain("Strikethrough")
    expect(syntaxNodeNames(tildeRuns)).not.toContain("Subscript")
  })

  it("hot-toggles body decorations and mounted TableWidget DOM in place and skips no-op dispatches", () => {
    const doc = "H~2~O and x^2^\n\n| sub | sup |\n| --- | --- |\n| H~2~O | 2^10^ |"
    const view = mountEditor(doc, DEFAULT_MARKDOWN_SYNTAX)

    expect(view.dom.querySelector(".omd-sub")).toBeNull()
    expect(view.dom.querySelector(".omd-sup")).toBeNull()
    expect(view.dom.querySelector("td sub")).toBeNull()
    expect(view.dom.querySelector("td sup")).toBeNull()
    const cellsBefore = view.dom.querySelectorAll("td")
    expect(cellsBefore[0]?.textContent).toBe("H~2~O")
    expect(cellsBefore[1]?.textContent).toBe("2^10^")

    view.dispatch({ effects: setMarkdownSyntax(ALL_RISE) })
    forceParsing(view, view.state.doc.length, 10000)
    drainPendingLiveBuild(view)

    expect(view.state.facet(markdownSyntaxFacet)).toEqual(ALL_RISE)
    expect(view.dom.querySelector(".omd-sub")).not.toBeNull()
    expect(view.dom.querySelector(".omd-sup")).not.toBeNull()
    expect(view.dom.querySelector("td sub")?.textContent).toBe("2")
    expect(view.dom.querySelector("td sup")?.textContent).toBe("10")

    view.dispatch({ effects: setMarkdownSyntax({ subscript: false, superscript: true }) })
    forceParsing(view, view.state.doc.length, 10000)
    drainPendingLiveBuild(view)
    expect(view.dom.querySelector(".omd-sub")).toBeNull()
    expect(view.dom.querySelector(".omd-sup")).not.toBeNull()
    expect(view.dom.querySelector("td sub")).toBeNull()
    expect(view.dom.querySelector("td sup")?.textContent).toBe("10")
  })

  it("updates DocumentIndexEngine headings and anchors when setMarkdownSyntax changes", () => {
    const engine = createDocumentIndexEngine()
    const doc = Text.of([
      "## 估算 4~6 人日与 4~7 人日",
      "",
      "## 公式 H~2~O 与 2^10^",
    ])
    engine.open("1", doc)

    const initial = engine.computeSync("1")
    expect(initial?.headings.map(heading => heading.text)).toEqual([
      "估算 4~6 人日与 4~7 人日",
      "公式 H~2~O 与 2^10^",
    ])
    expect(initial?.headings.map(heading => heading.slug)).toEqual([
      "估算-46-人日与-47-人日",
      "公式-h2o-与-210",
    ])
    expect(initial && findAnchorPosition(initial, "#估算-46-人日与-47-人日")).toBe(0)

    expect(engine.setMarkdownSyntax(DEFAULT_MARKDOWN_SYNTAX)).toBe(false)
    expect(engine.setMarkdownSyntax(ALL_RISE)).toBe(true)
    const enabled = engine.computeSync("1")
    expect(enabled?.headings.map(heading => heading.text)).toEqual([
      "估算 4~6 人日与 4~7 人日",
      "公式 H2O 与 210",
    ])
    expect(enabled?.headings.map(heading => heading.slug)).toEqual([
      "估算-46-人日与-47-人日",
      "公式-h2o-与-210",
    ])
    expect(enabled && findAnchorPosition(enabled, "#公式-h2o-与-210")).toBeGreaterThan(0)
  })
})
