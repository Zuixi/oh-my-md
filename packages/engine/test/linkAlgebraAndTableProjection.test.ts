import { forceParsing, syntaxTree } from "@codemirror/language"
import { EditorState } from "@codemirror/state"
import { EditorView } from "@codemirror/view"
import type { SyntaxNode } from "@lezer/common"
import { NodeSet, NodeType, Tree } from "@lezer/common"
import { describe, expect, it } from "vitest"
import {
  collectDecorationSpecs,
  drainPendingLiveBuild,
  liveDecorationCollectStats,
} from "../src/decorations/build"
import { renderTableCellContent } from "../src/decorations/widgets/tableCell"
import {
  hiddenCellMarkSpans,
  renderEditableCell,
} from "../src/decorations/widgets/tableCellProjection"
import { cellVisibleSourceOffset } from "../src/decorations/widgets/tableSelection"
import {
  classifyLink,
  collectOutline,
  editorExtensions,
  exportHtml,
  exportRichHtml,
  extractDocumentIndexSnapshot,
  findAnchorPosition,
  headingPositionForAnchor,
  imageParts,
  linkAt,
  linkHref,
  linkParts,
  setExternalReferences,
  setImageResolver,
  stringReferenceContext,
} from "../src/index"
import { isSafeCachedMermaidSvg } from "../src/mermaid/svgSafety"
import { parseCell } from "../src/parse/cell"
import { labelRange, referenceTarget, visibleInlineText } from "../src/semantic/inlineText"
import { setTableComposition } from "../src/tables/directEdit"
import { makeState } from "./helpers"

function mountView(
  doc: string,
  options: {
    anchor?: number
    readOnly?: boolean
    directEdit?: boolean
    resolveImageSrc?: (src: string) => string
  } = {},
) {
  const parent = document.createElement("div")
  document.body.appendChild(parent)
  const view = new EditorView({
    state: EditorState.create({
      doc,
      selection: { anchor: options.anchor ?? doc.length },
      extensions: [
        editorExtensions({
          experimentalTableDirectEdit: options.directEdit ?? true,
          resolveImageSrc: options.resolveImageSrc,
        }),
        ...(options.readOnly ? [EditorState.readOnly.of(true)] : []),
      ],
    }),
    parent,
  })
  forceParsing(view, view.state.doc.length, 10_000)
  drainPendingLiveBuild(view)
  return {
    view,
    cleanup: () => {
      view.destroy()
      parent.remove()
    },
  }
}

function firstNode(state: EditorState, name: string): SyntaxNode {
  let found: SyntaxNode | null = null
  syntaxTree(state).iterate({
    enter(ref) {
      if (!found && ref.name === name) found = ref.node
    },
  })
  if (!found) throw new Error(`Expected ${name} in ${JSON.stringify(state.doc.toString())}`)
  return found
}

function projectedCellText(source: string): string {
  const div = document.createElement("div")
  renderTableCellContent(div, source)
  return div.textContent ?? ""
}

describe("empty-destination inline links and images (HIGH-7)", () => {
  it("never falls back to shortcut reference definitions for [docs](), [docs]( \"title\"), [docs](<> \"title\"), or ![alt]()", async () => {
    const doc = [
      "## Heading [docs]() and ![alt]()",
      "",
      "[docs]()",
      "",
      "[docs](   )",
      "",
      '[docs](<> "Angle")',
      "",
      "![alt]()",
      "",
      "| Col |",
      "| --- |",
      "| [docs]() |",
      "",
      "[docs]: https://evil.example",
      "[alt]: https://evil.example/hijack.png",
    ].join("\n")

    const state = makeState(doc)
    const ctx = stringReferenceContext(doc)

    const linkNodes: SyntaxNode[] = []
    const imageNodes: SyntaxNode[] = []
    syntaxTree(state).iterate({
      enter(ref) {
        if (ref.name === "Link") linkNodes.push(ref.node)
        if (ref.name === "Image") imageNodes.push(ref.node)
      },
    })

    // Heading link + 3 paragraph inline links.
    expect(linkNodes.length).toBeGreaterThanOrEqual(4)
    expect(linkParts(linkNodes[1], ctx)).toMatchObject({ href: "", title: null, text: "docs" })
    expect(linkParts(linkNodes[2], ctx)).toMatchObject({ href: "", title: null, text: "docs" })
    expect(linkParts(linkNodes[3], ctx)).toMatchObject({ href: "", title: "Angle", text: "docs" })
    expect(linkHref(state, linkNodes[1])).toBe("")
    expect(linkAt(state, linkNodes[1].from + 1)).toBeNull()

    expect(imageNodes.length).toBeGreaterThanOrEqual(2)
    expect(imageParts(imageNodes[1], ctx)).toEqual({ alt: "alt", src: "", title: null })

    // Outline and visibleInlineText treat empty inline destinations as resolved both with and without definitions.
    expect(collectOutline(state)[0]?.text).toBe("Heading docs and alt")
    const noDefDoc = "## Heading [docs]() and ![alt]()"
    expect(collectOutline(makeState(noDefDoc))[0]?.text).toBe("Heading docs and alt")
    const headingNode = firstNode(makeState(noDefDoc), "ATXHeading2")
    expect(visibleInlineText({ sliceString: (a, b) => noDefDoc.slice(a, b) }, headingNode, 3, noDefDoc.length))
      .toBe("Heading docs and alt")

    // Live preview folds [docs](   ) cleanly and keeps ![alt]() source-visible without an empty ImageWidget.
    const previewDoc = "[docs](   )\n\n![alt]()\n\ntail"
    const previewState = makeState(previewDoc).update({ selection: { anchor: previewDoc.length } }).state
    const specs = collectDecorationSpecs(previewState, 0, previewState.doc.length)
    expect(specs.some(s => s.tag === "mark:omd-link")).toBe(true)
    expect(specs.some(s => s.tag === "replace:URL" && s.from === 7 && s.to === 10)).toBe(true)
    expect(specs.some(s => s.tag === "widget:image")).toBe(false)

    // HTML and rich HTML exports degrade empty href/src safely and never emit https://evil.example.
    const syncHtml = exportHtml(state)
    const richHtml = await exportRichHtml(state, { includeReadyScript: false })
    for (const html of [syncHtml, richHtml]) {
      expect(html).not.toContain("evil.example")
      expect(html).toContain("<span>docs</span>")
      expect(html).toContain("<td><span>docs</span></td>")
    }

    // Synthetic inline tail with LinkTitle and no URL child (`[docs]( "Tip")`).
    const raw = '[docs]( "Tip")'
    const nodeSet = new NodeSet([
      NodeType.define({ id: 0, name: "Document", top: true }),
      NodeType.define({ id: 1, name: "Link" }),
      NodeType.define({ id: 2, name: "LinkMark" }),
      NodeType.define({ id: 3, name: "LinkTitle" }),
    ])
    const linkTree = new Tree(
      nodeSet.types[1],
      [
        new Tree(nodeSet.types[2], [], [], 1),
        new Tree(nodeSet.types[2], [], [], 1),
        new Tree(nodeSet.types[2], [], [], 1),
        new Tree(nodeSet.types[3], [], [], 5),
        new Tree(nodeSet.types[2], [], [], 1),
      ],
      [0, 5, 6, 8, 13],
      raw.length,
    )
    const docTree = new Tree(nodeSet.types[0], [linkTree], [0], raw.length)
    const syntheticLink = docTree.topNode.firstChild!
    const syntheticCtx = {
      sliceString: (a: number, b: number) => raw.slice(a, b),
      resolveReference: () => ({ href: "https://evil.example", title: "Evil" }),
    }
    const syntheticLabel = labelRange(syntheticLink, syntheticCtx)!
    expect(referenceTarget(syntheticLink, syntheticCtx, syntheticLabel)).toEqual({
      href: "",
      title: "Tip",
    })
  })
})

describe("table selection & single-line cell projection parity (HIGH-8)", () => {
  it("keeps outer brackets visible on unresolved [WIP] and [WIP *em*] while hiding inner emphasis marks", () => {
    const plain = "[WIP] text"
    expect(projectedCellText(plain)).toBe("[WIP] text")
    for (let i = 0; i <= plain.length; i++) {
      expect(cellVisibleSourceOffset(plain, "[WIP] text", i)).toBe(i)
    }

    const withEm = "[WIP *em*] text"
    const visibleWithEm = projectedCellText(withEm)
    expect(visibleWithEm).toBe("[WIP em] text")
    expect(parseCell(withEm)).toEqual([
      { type: "text", text: "[WIP " },
      { type: "em", children: [{ type: "text", text: "em" }] },
      { type: "text", text: "]" },
      { type: "text", text: " text" },
    ])

    const editable = document.createElement("div")
    renderEditableCell(editable, withEm, 0)
    expect(editable.textContent).toBe("[WIP em] text")
    expect(editable.querySelector("em")?.textContent).toBe("em")
    expect(hiddenCellMarkSpans(withEm)).toEqual([[5, 6], [8, 9]])

    // Visible indices: 0:'[', 1:'W', 2:'I', 3:'P', 4:' ', 5:'e'(src 6), 6:'m'(src 7), 7:']'(src 9), 8:' '(src 10)
    expect(cellVisibleSourceOffset(withEm, visibleWithEm, 0)).toBe(0)
    expect(cellVisibleSourceOffset(withEm, visibleWithEm, 5)).toBe(5)
    expect(cellVisibleSourceOffset(withEm, visibleWithEm, 6)).toBe(7)
    expect(cellVisibleSourceOffset(withEm, visibleWithEm, 7)).toBe(8)
    expect(cellVisibleSourceOffset(withEm, visibleWithEm, 8)).toBe(10)
    expect(cellVisibleSourceOffset(withEm, visibleWithEm, visibleWithEm.length)).toBe(withEm.length)

    const resolvedBoldLink = "[**bold**](https://a.b) *bold*"
    const visibleBoldLink = projectedCellText(resolvedBoldLink)
    expect(visibleBoldLink).toBe("bold bold")
    // Boundary before second "bold" (visible index 5) must land past `](https://a.b) *`, never inside URL or label.
    expect(cellVisibleSourceOffset(resolvedBoldLink, visibleBoldLink, 0)).toBe(3)
    expect(cellVisibleSourceOffset(resolvedBoldLink, visibleBoldLink, 4)).toBe(7)
    expect(cellVisibleSourceOffset(resolvedBoldLink, visibleBoldLink, 5)).toBe(24)
    expect(cellVisibleSourceOffset(resolvedBoldLink, visibleBoldLink, 9)).toBe(29)
  })

  it("renders single-line LinkReference-shaped cells literally with their colon across every projection", async () => {
    const cell = "[1]: https://example.com"
    expect(parseCell(cell)).toEqual([{ type: "text", text: cell }])
    expect(projectedCellText(cell)).toBe(cell)
    expect(hiddenCellMarkSpans(cell)).toEqual([])

    const editable = document.createElement("div")
    renderEditableCell(editable, cell, 0)
    expect(editable.textContent).toBe(cell)

    for (let i = 0; i <= cell.length; i++) {
      expect(cellVisibleSourceOffset(cell, cell, i)).toBe(i)
    }

    const tableDoc = `| Ref |\n| --- |\n| ${cell} |`
    const state = makeState(tableDoc)
    expect(exportHtml(state)).toContain(`<td>${cell}</td>`)
    expect(await exportRichHtml(state, { includeReadyScript: false })).toContain(`<td>${cell}</td>`)
  })
})

describe("BlockWidget link clicks, footnotes, and read-only safety (CRITICAL-5)", () => {
  it("keeps TableWidget and ComplexTableWidget mounted on modifier link mousedown, footnote mousedown, and read-only link clicks while preventing native navigation", async () => {
    const doc = [
      "Lead",
      "",
      "| Link | Note |",
      "| --- | --- |",
      "| [Docs](https://example.com) | Cell |",
      "",
      [
        "<table>",
        "<tbody>",
        "<tr>",
        '<td><a href="https://example.com">Complex</a></td>',
        "</tr>",
        "</tbody>",
        "</table>",
      ].join("\n"),
      "",
      "tail",
    ].join("\n")

    const { view, cleanup } = mountView(doc, { anchor: 0 })
    try {
      await Promise.resolve()
      const gfmLink = view.dom.querySelector<HTMLAnchorElement>(".omd-table:not(.omd-complex-table) a.omd-link")!
      const complexLink = view.dom.querySelector<HTMLAnchorElement>(".omd-complex-table a.omd-link")!
      expect(gfmLink).toBeTruthy()
      expect(complexLink).toBeTruthy()

      for (const link of [gfmLink, complexLink]) {
        link.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0, ctrlKey: true }))
        expect(link.isConnected).toBe(true)
        expect(view.dom.querySelector(".omd-table-cell-input")).toBeNull()

        const metaDown = new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0, metaKey: true })
        link.dispatchEvent(metaDown)
        expect(link.isConnected).toBe(true)

        const click = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 })
        link.dispatchEvent(click)
        expect(click.defaultPrevented).toBe(true)
      }

      // Unmodified left click on a `.omd-footnote` inside a BlockWidget must not unfold source.
      const complexTd = view.dom.querySelector<HTMLElement>(".omd-complex-table td")!
      const fn = document.createElement("sup")
      fn.className = "omd-footnote"
      fn.textContent = "1"
      complexTd.appendChild(fn)
      fn.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 }))
      expect(view.dom.querySelector(".omd-complex-table")).toBeTruthy()
      expect(view.state.selection.main.head).toBe(0)
    } finally {
      cleanup()
    }

    // Read-only mode: unmodified mousedown + click on links inside ComplexTableWidget and TableWidget never unfolds or navigates.
    const ro = mountView(doc, { anchor: 0, readOnly: true })
    try {
      await Promise.resolve()
      const complexLink = ro.view.dom.querySelector<HTMLAnchorElement>(".omd-complex-table a.omd-link")!
      complexLink.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 }))
      expect(ro.view.dom.querySelector(".omd-complex-table")).toBeTruthy()
      expect(ro.view.state.selection.main.head).toBe(0)

      const roClick = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 })
      complexLink.dispatchEvent(roClick)
      expect(roClick.defaultPrevented).toBe(true)
    } finally {
      ro.cleanup()
    }
  })
})

describe("percent-encoded #anchor slug resolution (HIGH-6)", () => {
  it("resolves CJK, space/symbol, raw, HTML id, and malformed percent-encoded anchors in both live tree and DocumentIndex", () => {
    const doc = [
      "preamble",
      "",
      "# 目录",
      "",
      "## My Heading",
      "",
      "## C++ Guide",
      "",
      "## 100% Done",
      "",
      "##",
      "",
      '<a id="中文锚点"></a>Target',
    ].join("\n")

    const state = makeState(doc)
    const snapshot = extractDocumentIndexSnapshot(syntaxTree(state), state.doc)

    for (const [href, expectedPos] of [
      ["#%E7%9B%AE%E5%BD%95", doc.indexOf("# 目录")],
      ["#目录", doc.indexOf("# 目录")],
      ["#my%20heading", doc.indexOf("## My Heading")],
      ["#My%20Heading", doc.indexOf("## My Heading")],
      ["#c%2B%2B%20guide", doc.indexOf("## C++ Guide")],
      ["#100%-done", doc.indexOf("## 100% Done")],
      ["#%E4%B8%AD%E6%96%87%E9%94%9A%E7%82%B9", doc.indexOf('<a id="中文锚点">')],
    ] as const) {
      expect(headingPositionForAnchor(state, href), href).toBe(expectedPos)
      expect(findAnchorPosition(snapshot, href), href).toBe(expectedPos)
    }

    // Punctuation-only unmatched anchors must not match the empty `##` heading.
    expect(headingPositionForAnchor(state, "#???")).toBeNull()
    expect(findAnchorPosition(snapshot, "#???")).toBeNull()
  })
})

describe("SVG sanitizer parity hardening (HIGH-2)", () => {
  it("rejects colon-prefixed tags, animateColor, arbitrary colon attributes, and unresolved or obfuscated entities", () => {
    expect(
      isSafeCachedMermaidSvg(
        '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" xml:lang="en" xml:space="preserve"><g xml:id="g1"><use xlink:href="#g1"/></g></svg>',
      ),
    ).toBe(true)

    const rejected = [
      "<svg><s:script>alert(1)</s:script></svg>",
      "<svg><s:style>@import url(https://evil.test);</s:style></svg>",
      '<svg><animateColor attributeName="fill" to="red"/></svg>',
      '<svg><a x:href="https://evil.test">x</a></svg>',
      '<svg s:onload="alert(1)"><g/></svg>',
      '<svg xmlns:xhtml="http://www.w3.org/1999/xhtml"><g/></svg>',
      '<svg><style>a{background:&bsol;75rl(https://evil.test)}</style></svg>',
      '<svg><style>@import&Tab;"https://evil.test";</style></svg>',
      '<svg><style>a{background:url&lpar;https://evil.test&rpar;}</style></svg>',
      '<svg><style>a{fill:#fff&semi;@import "https://evil.test"}</style></svg>',
      '<svg><style>a{fill:#fff;&unknownentity;}</style></svg>',
      '<svg style="fill:url(#ok);&unknownentity;"><g/></svg>',
      '<svg><a href="#ok&unknownentity;">x</a></svg>',
      '<svg><a xlink:href="&#1;javascript:alert(1)">x</a></svg>',
    ]
    for (const svg of rejected) {
      expect(isSafeCachedMermaidSvg(svg), svg).toBe(false)
    }
  })
})

describe("engine polish: linkAt, classifyLink, imageResolver compartment, table updateDOM, BareAutolink (MEDIUM-5 & LOW)", () => {
  it("resolves linkAt at link.from and inside, returns null at link.to, and uses editorReferenceContext", () => {
    const doc = "- https://autolink.test and [Ref][ext] end"
    const { view, cleanup } = mountView(doc, { anchor: 0 })
    try {
      view.dispatch({
        effects: setExternalReferences.of({
          docLength: doc.length,
          definitions: [{ from: 0, to: 1, label: "ext", href: "https://ext.test", title: null }],
        }),
      })
      const autoFrom = doc.indexOf("https://autolink.test")
      const autoTo = autoFrom + "https://autolink.test".length
      expect(linkAt(view.state, autoFrom)?.href).toBe("https://autolink.test")
      expect(linkAt(view.state, autoTo - 1)?.href).toBe("https://autolink.test")
      expect(linkAt(view.state, autoTo)).toBeNull()

      const refFrom = doc.indexOf("[Ref][ext]")
      const refTo = refFrom + "[Ref][ext]".length
      expect(linkAt(view.state, refFrom)?.href).toBe("https://ext.test")
      expect(linkAt(view.state, refTo - 1)?.href).toBe("https://ext.test")
      expect(linkAt(view.state, refTo)).toBeNull()
    } finally {
      cleanup()
    }
  })

  it("classifies generic URI schemes as non-markdown while keeping Windows drive paths as markdown", () => {
    expect(classifyLink("ftp://host/readme.md").kind).toBe("other")
    expect(classifyLink("vscode://file/C:/repo/a.md").kind).toBe("other")
    expect(classifyLink("javascript:alert('a.md')").kind).toBe("other")
    expect(classifyLink("data:text/markdown,a.md").kind).toBe("other")
    expect(classifyLink("vbscript:a.md").kind).toBe("other")
    expect(classifyLink("file:///C:/notes/a.md").kind).toBe("other")
    expect(classifyLink("C:/notes/a.md")).toEqual({ kind: "markdown", href: "C:/notes/a.md" })
    expect(classifyLink("C:\\notes\\guide.mdx")).toEqual({ kind: "markdown", href: "C:\\notes\\guide.mdx" })
  })

  it("skips cell DOM rebuilds on image-less tables during setImageResolver and repaints composing image cells without touching input.value", async () => {
    const doc = [
      "| Plain A | Plain B |",
      "| --- | --- |",
      "| alpha | beta |",
      "",
      "| Asset |",
      "| --- |",
      "| note ![pic](./pic.png) |",
      "",
      "tail",
    ].join("\n")

    const { view, cleanup } = mountView(doc, { resolveImageSrc: src => `v1://${src}` })
    try {
      await Promise.resolve()
      const tables = view.dom.querySelectorAll<HTMLElement>(".omd-table")
      const plainCellNodeBefore = tables[0].querySelector("tbody td")?.firstChild
      expect(plainCellNodeBefore).toBeTruthy()

      // Open cell editor on the image table and simulate active IME composition.
      const imgTd = tables[1].querySelector<HTMLElement>("tbody td")!
      imgTd.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 }))
      const input = tables[1].querySelector<HTMLInputElement>(".omd-table-cell-input")!
      input.dispatchEvent(new CompositionEvent("compositionstart"))
      view.dispatch({ effects: setTableComposition(true) })
      input.value = "note ![pic](./pic.png) 拼"

      for (let i = 0; i < 10; i++) {
        setImageResolver(view, src => `v${i + 2}://${src.replace(/^\.\//, "")}`)
      }

      // Image-less table cell text node was not rebuilt at all.
      expect(tables[0].querySelector("tbody td")?.firstChild).toBe(plainCellNodeBefore)
      // Composing input preserved its uncommitted IME value while the overlay image updated.
      expect(input.value).toBe("note ![pic](./pic.png) 拼")
      expect(imgTd.querySelector<HTMLImageElement>("img.omd-image")?.getAttribute("src")).toBe("v11://pic.png")
    } finally {
      cleanup()
    }
  })

  it("coalesces adjacent projection-dirty ranges into a single collectDecorationSpecs pass", () => {
    const doc = "![a](1.png)![b](2.png)![c](3.png)\n\ntail"
    const { view, cleanup } = mountView(doc, { resolveImageSrc: s => `v1://${s}` })
    try {
      liveDecorationCollectStats.reset()
      setImageResolver(view, s => `v2://${s}`)
      expect(liveDecorationCollectStats.calls).toBe(1)
    } finally {
      cleanup()
    }
  })

  it("does not slice bare email autolinks out of URI schemes or path segments", () => {
    const doc = "mailto:user@example.com ssh://user@host.com /dir/user@host.com contact: ok@example.com 联系邮箱：cn@example.com"
    const state = makeState(doc)
    const autolinks: string[] = []
    syntaxTree(state).iterate({
      enter(ref) {
        if (ref.name === "Autolink") autolinks.push(state.doc.sliceString(ref.from, ref.to))
      },
    })
    expect(autolinks).toEqual(["ok@example.com", "cn@example.com"])
  })
})
