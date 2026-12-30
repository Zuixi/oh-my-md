import { history, undo, undoDepth } from "@codemirror/commands"
import { forceParsing, syntaxTree } from "@codemirror/language"
import { EditorState } from "@codemirror/state"
import { EditorView } from "@codemirror/view"
import { NodeSet, NodeType, Tree, type SyntaxNode } from "@lezer/common"
import { describe, expect, it } from "vitest"
import { makeState } from "./helpers"
import { collectDecorationSpecs, drainPendingLiveBuild, livePreviewField } from "../src/decorations/build"
import { inlineRules } from "../src/decorations/inline"
import type { DecoSpec } from "../src/decorations/types"
import { ComplexTableWidget } from "../src/decorations/widgets/complexTable"
import { ImageWidget } from "../src/decorations/widgets/image"
import { renderEditableCell } from "../src/decorations/widgets/tableCellProjection"
import {
  editorExtensions,
  exportHtml,
  exportRichHtml,
  linkAt,
  setImageResolver,
} from "../src/index"
import { parseCell } from "../src/parse/cell"
import { parseComplexTableBlock } from "../src/parse/complexTable"
import { destinationUrl, labelRange, referenceTarget, visibleInlineText } from "../src/semantic/inlineText"
import { stringReferenceContext } from "../src/semantic/references"

function mountEditor(
  doc: string,
  anchor: number,
  resolveImageSrc?: (src: string) => string,
) {
  const parent = document.createElement("div")
  document.body.appendChild(parent)
  const view = new EditorView({
    state: EditorState.create({
      doc,
      selection: { anchor },
      extensions: [history(), editorExtensions({ resolveImageSrc })],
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

describe("URL-labeled links and images (Issue #114)", () => {
  it("keeps URL link labels visible in paragraphs, nested task lists, and GFM tables when cursor is outside", async () => {
    const doc = [
      "[https://roadmap.sh/full-stack](https://roadmap.sh/full-stack)",
      "",
      "[https://display.example](https://target.example)",
      "",
      "- [ ] A",
      "  - 链接：[https://roadmap.sh/full-stack](https://roadmap.sh/full-stack)",
      "  - 别名：[https://display.example](https://target.example)",
      "",
      "| Col |",
      "| --- |",
      "| [https://display.example](https://target.example) |",
      "",
      "tail",
    ].join("\n")

    const { view, cleanup } = mountEditor(doc, doc.length)
    try {
      await Promise.resolve()

      // Verify no Link node anywhere in the tree has a URL child inside its label range.
      syntaxTree(view.state).iterate({
        enter(ref) {
          if (ref.name !== "Link") return
          const label = labelRange(ref.node, view.state.doc)
          expect(label).not.toBeNull()
          for (let child = ref.node.firstChild; child; child = child.nextSibling) {
            if (child.from < label!.to) expect(child.name).not.toBe("URL")
          }
        },
      })

      const links = Array.from(view.dom.querySelectorAll(".omd-link"))
      const texts = links.map(el => el.textContent)
      expect(texts).toContain("https://roadmap.sh/full-stack")
      expect(texts.filter(t => t === "https://roadmap.sh/full-stack").length).toBeGreaterThanOrEqual(2)
      expect(texts.filter(t => t === "https://display.example").length).toBeGreaterThanOrEqual(3)

      // linkAt resolves the destination URL, never the URL-shaped label.
      const paraDisplayPos = doc.indexOf("[https://display.example]") + 3
      expect(linkAt(view.state, paraDisplayPos)?.href).toBe("https://target.example")
      const nestedDisplayPos = doc.indexOf("别名：[https://display.example]") + 6
      expect(linkAt(view.state, nestedDisplayPos)?.href).toBe("https://target.example")

      // GFM table cell anchor points to target.example while displaying display.example.
      const tableAnchor = view.dom.querySelector<HTMLAnchorElement>(".omd-table td a.omd-link")
      expect(tableAnchor?.textContent).toBe("https://display.example")
      expect(tableAnchor?.getAttribute("href")).toBe("https://target.example")
    } finally {
      cleanup()
    }
  })

  it("projects URL-labeled links cleanly in parseCell, editable cell projection, exportHtml, and exportRichHtml", async () => {
    expect(parseCell("[https://display.example](https://target.example)")).toEqual([
      {
        type: "link",
        href: "https://target.example",
        title: null,
        children: [{ type: "text", text: "https://display.example" }],
      },
    ])

    const editableHost = document.createElement("div")
    renderEditableCell(editableHost, "[https://display.example](https://target.example) end", 52)
    const editableAnchor = editableHost.querySelector<HTMLAnchorElement>("a.omd-link")
    expect(editableAnchor?.textContent).toBe("https://display.example")
    expect(editableAnchor?.getAttribute("href")).toBe("https://target.example")

    const doc = [
      "[https://roadmap.sh/full-stack](https://roadmap.sh/full-stack)",
      "",
      "- [ ] A",
      "  - 链接：[https://display.example](https://target.example)",
      "",
      "| Link |",
      "| --- |",
      "| [https://display.example](https://target.example) |",
      "",
      "![https://alt.example](photo.png)",
    ].join("\n")
    const state = makeState(doc)
    const syncHtml = exportHtml(state)
    const richHtml = await exportRichHtml(state, { includeReadyScript: false })

    for (const html of [syncHtml, richHtml]) {
      expect(html).toContain(
        '<a href="https://roadmap.sh/full-stack">https://roadmap.sh/full-stack</a>',
      )
      expect(html).toContain('<a href="https://target.example">https://display.example</a>')
      expect(html).toContain('<td><a href="https://target.example">https://display.example</a></td>')
      expect(html).toContain('<img src="photo.png" alt="https://alt.example">')
    }
  })

  it("defends destinationUrl, referenceTarget, visibleInlineText, and foldLink against a synthetic URL child inside a Link label", () => {
    // Construct a synthetic Lezer tree: Link -> [LinkMark("["), URL(label), LinkMark("]"), LinkMark("("), URL(dest), LinkMark(")")]
    const raw = "[https://display.example](https://target.example)"
    const closeBracket = raw.indexOf("]")
    const openParen = closeBracket + 1
    const closeParen = raw.length - 1
    const nodeSet = new NodeSet([
      NodeType.define({ id: 0, name: "Document", top: true }),
      NodeType.define({ id: 1, name: "Link" }),
      NodeType.define({ id: 2, name: "LinkMark" }),
      NodeType.define({ id: 3, name: "URL" }),
    ])
    const linkTree = new Tree(
      nodeSet.types[1],
      [
        new Tree(nodeSet.types[2], [], [], 1),
        new Tree(nodeSet.types[3], [], [], closeBracket - 1),
        new Tree(nodeSet.types[2], [], [], 1),
        new Tree(nodeSet.types[2], [], [], 1),
        new Tree(nodeSet.types[3], [], [], closeParen - openParen - 1),
        new Tree(nodeSet.types[2], [], [], 1),
      ],
      [0, 1, closeBracket, openParen, openParen + 1, closeParen],
      raw.length,
    )
    const docTree = new Tree(nodeSet.types[0], [linkTree], [0], raw.length)
    const linkNode: SyntaxNode = docTree.topNode.firstChild!

    const ctx = stringReferenceContext(raw)
    const label = labelRange(linkNode, ctx)!
    expect(label).toEqual({ from: 1, to: closeBracket })

    const dest = destinationUrl(linkNode, label.to)
    expect(dest?.from).toBe(openParen + 1)
    expect(dest?.to).toBe(closeParen)
    expect(referenceTarget(linkNode, ctx, label)).toEqual({
      href: "https://target.example",
      title: null,
    })
    expect(visibleInlineText(ctx, linkNode, label.from, label.to)).toBe("https://display.example")

    // Also verify foldLink folds only the destination URL (>= label.to), never the synthetic label URL.
    const state = makeState(`${raw}\ntail`).update({ selection: { anchor: raw.length + 2 } }).state
    const out: DecoSpec[] = []
    inlineRules(linkNode, state, out)
    const urlFolds = out.filter(s => s.tag === "replace:URL")
    expect(urlFolds).toHaveLength(1)
    expect(urlFolds[0].from).toBe(openParen + 1)
    expect(urlFolds[0].to).toBe(closeParen)
  })
})

describe("setImageResolver live invalidation (Issue #118)", () => {
  it("distinguishes resolveSrc in ComplexTableWidget.eq", () => {
    const src = '<table>\n<tbody>\n<tr>\n<td><img src="./a.png" alt="a"></td>\n</tr>\n</tbody>\n</table>'
    const model = parseComplexTableBlock(src)!
    const resolveA = (s: string) => `asset://a/${s}`
    const resolveB = (s: string) => `asset://b/${s}`
    const w1 = new ComplexTableWidget(src, 0, model, undefined, resolveA)
    const w2 = new ComplexTableWidget(src, 0, model, undefined, resolveA)
    const w3 = new ComplexTableWidget(src, 0, model, undefined, resolveB)
    expect(w1.eq(w2)).toBe(true)
    expect(w1.eq(w3)).toBe(false)
  })

  it("hot-updates mounted ImageWidget, TableWidget, and ComplexTableWidget images (including past seed radius) while preserving selection and undo history", async () => {
    const filler = Array.from({ length: 340 }, (_, i) => `filler line ${i}`).join("\n")
    const complexTable = [
      "<table>",
      "<tbody>",
      "<tr>",
      '<td><img src="./complex.png" alt="complex"></td>',
      "</tr>",
      "</tbody>",
      "</table>",
    ].join("\n")
    const doc = [
      "edit target",
      "",
      "![inline](./inline.png)",
      "",
      "| Asset |",
      "| --- |",
      "| ![cell](./cell.png) |",
      "",
      complexTable,
      "",
      filler,
      "",
      "![far](./far.png)",
      "",
      "end",
    ].join("\n")

    const { view, cleanup } = mountEditor(doc, 0, src => `untitled://${src}`)
    try {
      await Promise.resolve()

      // Perform a real document edit so undo history has depth 1 and selection sits at offset 1.
      view.dispatch({
        changes: { from: 0, to: 0, insert: "X" },
        selection: { anchor: 1 },
      })
      expect(undoDepth(view.state)).toBe(1)
      expect(view.state.selection.main.head).toBe(1)

      const tableBefore = view.dom.querySelector(".omd-table:not(.omd-complex-table) table")
      const imgsBefore = Array.from(view.dom.querySelectorAll<HTMLImageElement>("img.omd-image"))
      expect(imgsBefore.map(img => img.getAttribute("src"))).toEqual([
        "untitled://./inline.png",
        "untitled://./cell.png",
        "untitled://./complex.png",
      ])

      const farImageBefore = view.state
        .field(livePreviewField)
        .specs.filter(s => s.tag === "widget:image")
        .map(s => s.deco.spec.widget as ImageWidget)
        .find(w => w.parts.src === "./far.png")
      expect(farImageBefore?.resolvedSrc).toBe("untitled://./far.png")

      setImageResolver(view, src => `asset://saved/${src.replace(/^\.\//, "")}`)
      await Promise.resolve()

      const imgsAfter = Array.from(view.dom.querySelectorAll<HTMLImageElement>("img.omd-image"))
      expect(imgsAfter.map(img => img.getAttribute("src"))).toEqual([
        "asset://saved/inline.png",
        "asset://saved/cell.png",
        "asset://saved/complex.png",
      ])
      // TableWidget patches in place via updateDOM without tearing down its <table> element.
      expect(view.dom.querySelector(".omd-table:not(.omd-complex-table) table")).toBe(tableBefore)

      // Far image spec beyond LIVE_SEED_RADIUS_LINES updates in place without resetting pending.
      expect(view.state.field(livePreviewField).pending).toEqual([])
      const farImageAfter = view.state
        .field(livePreviewField)
        .specs.filter(s => s.tag === "widget:image")
        .map(s => s.deco.spec.widget as ImageWidget)
        .find(w => w.parts.src === "./far.png")
      expect(farImageAfter?.resolvedSrc).toBe("asset://saved/far.png")

      // Selection and undo history remain completely intact.
      expect(view.state.selection.main.head).toBe(1)
      expect(undoDepth(view.state)).toBe(1)
      expect(undo(view)).toBe(true)
      expect(view.state.doc.sliceString(0, 11)).toBe("edit target")
    } finally {
      cleanup()
    }
  })

  it("repaints an actively edited table cell's image preview when setImageResolver runs", async () => {
    const doc = "| Asset |\n| --- |\n| caption ![cell](./cell.png) |\n\ntail"
    const { view, cleanup } = mountEditor(doc, doc.length, src => `v1://${src}`)
    try {
      await Promise.resolve()
      const td = view.dom.querySelector<HTMLElement>(".omd-table tbody td")!
      td.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 }))
      const input = view.dom.querySelector<HTMLInputElement>(".omd-table-cell-input")!
      expect(input).toBeTruthy()
      expect(td.querySelector<HTMLImageElement>("img.omd-image")?.getAttribute("src")).toBe(
        "v1://./cell.png",
      )

      setImageResolver(view, src => `v2://${src.replace(/^\.\//, "")}`)
      expect(view.dom.querySelector(".omd-table-cell-input")).toBe(input)
      expect(td.querySelector<HTMLImageElement>("img.omd-image")?.getAttribute("src")).toBe(
        "v2://cell.png",
      )
    } finally {
      cleanup()
    }
  })
})
