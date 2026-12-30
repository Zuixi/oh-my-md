import { forceParsing, syntaxTree } from "@codemirror/language"
import { EditorState } from "@codemirror/state"
import { EditorView } from "@codemirror/view"
import type { SyntaxNode } from "@lezer/common"
import { describe, expect, it } from "vitest"
import { collectDecorationSpecs } from "../src/decorations/build"
import { makeState } from "./helpers"
import { TableWidget, renderTableCellContent } from "../src/decorations/widgets/table"
import { imageResolver } from "../src/decorations/widgets/image"
import { tableDataFromNode } from "../src/tables/model"
import { editorExtensions } from "../src/index"
import { parseCell, type CellNode } from "../src/parse/cell"
import { stringReferenceContext } from "../src/semantic/references"

const doc = "| a | b |\n|---|---|\n| 1 | 2 |"

function tableData(source: string) {
  const state = makeState(source)
  let table: SyntaxNode | null = null
  const cursor = syntaxTree(state).cursor()
  do {
    if (cursor.name === "Table") {
      table = cursor.node
      break
    }
  } while (cursor.next())
  if (!table) throw new Error("expected a Table node")
  const data = tableDataFromNode(table, state)
  if (!data) throw new Error("expected table data")
  return data
}

describe("tables", () => {
  it("renders as a block widget when cursor is outside", () => {
    const state = makeState(`intro\n\n${doc}\n\ntail`)
    const s = state.update({ selection: { anchor: 0 } }).state
    const t = collectDecorationSpecs(s, 0, s.doc.length).map(d => `${d.tag}@${d.from}-${d.to}`)
    expect(t).toContain(`widget:block:table@7-${7 + doc.length}`)
  })

  it("keeps the block widget when the caret is inside the table", () => {
    const state = makeState(doc)
    const s = state.update({ selection: { anchor: 5 } }).state
    const t = collectDecorationSpecs(s, 0, s.doc.length).map(d => d.tag)
    expect(t).toContain("widget:block:table")
    expect(t).not.toContain("line:omd-table-src")
  })

  it("keeps the block widget when the caret rests on the table end", () => {
    const state = makeState(doc)
    const s = state.update({ selection: { anchor: doc.length } }).state
    const t = collectDecorationSpecs(s, 0, s.doc.length).map(d => d.tag)
    expect(t).toContain("widget:block:table")
    expect(t).not.toContain("line:omd-table-src")
  })

  it("inline marks inside cells do not emit decorations under the widget", () => {
    const s2 = makeState(`x\n\n| **a** |\n|---|\n| b |`)
    const s3 = s2.update({ selection: { anchor: 0 } }).state
    const t = collectDecorationSpecs(s3, 0, s3.doc.length).map(d => d.tag)
    expect(t).toContain("widget:block:table")
    expect(t).not.toContain("mark:omd-strong")
  })

  it("renders rich formatting and line breaks inside table cells", () => {
    const div = document.createElement("div")
    renderTableCellContent(div, "Item 1<br><br>_italic_ and **bold** with `code` and [link](https://example.com)")

    expect(div.querySelectorAll("br").length).toBe(2)
    expect(div.querySelector("em")?.textContent).toBe("italic")
    expect(div.querySelector("strong")?.textContent).toBe("bold")
    expect(div.querySelector("code")?.textContent).toBe("code")
    const link = div.querySelector("a")
    expect(link?.textContent).toBe("link")
    expect(link?.href).toBe("https://example.com/")
  })

  it("renders full inline markdown inside cells", () => {
    const div = document.createElement("div")
    renderTableCellContent(div, "==hi== <u>u</u> ~~no~~ $x$ :smile: &copy; https://example.com")

    expect(div.querySelector("mark")?.textContent).toBe("hi")
    expect(div.querySelector("u")?.textContent).toBe("u")
    expect(div.querySelector("del")?.textContent).toBe("no")
    expect(div.querySelector(".omd-cell-math")?.textContent).toBe("x")
    expect(div.textContent).toContain("😄")
    expect(div.textContent).toContain("©")
    const link = div.querySelector("a")
    expect(link?.textContent).toBe("https://example.com")
    expect(link?.href).toBe("https://example.com/")
  })

  it("keeps block-level prefixes literal inside GFM inline cells while rendering inline code and breaks", () => {
    const bullet = document.createElement("div")
    renderTableCellContent(bullet, "- one<br>- two")
    expect(bullet.querySelector("ul")).toBeNull()
    expect(bullet.querySelectorAll("br")).toHaveLength(1)
    expect(bullet.textContent).toBe("- one- two")

    const ordered = document.createElement("div")
    renderTableCellContent(ordered, "1. `first`<br>2. `second`")
    expect(ordered.querySelector("ol")).toBeNull()
    expect([...ordered.querySelectorAll("code")].map(el => el.textContent)).toEqual(["first", "second"])
    expect(ordered.textContent).toBe("1. first2. second")

    const quoteAndHeading = document.createElement("div")
    renderTableCellContent(quoteAndHeading, "> cited<br># heading<br>---")
    expect(quoteAndHeading.querySelector("blockquote")).toBeNull()
    expect(quoteAndHeading.querySelector("strong")).toBeNull()
    expect(quoteAndHeading.querySelector("hr")).toBeNull()
    expect(quoteAndHeading.textContent).toBe("> cited# heading---")
  })

  it("renders table widget DOM with parsed rich cells", async () => {
    const src = "| Item | Details |\n|---|---|\n| Func | Line 1<br>_note_ |"
    const widget = new TableWidget(src, 0, tableData(src))
    const dom = widget.toDOM({ requestMeasure: () => {}, state: { readOnly: false } } as never)
    await Promise.resolve()
    const td = dom.querySelectorAll("td")[1]
    expect(td.querySelector("br")).toBeTruthy()
    expect(td.querySelector("em")?.textContent).toBe("note")
  })

  it("renders <kbd> as a real element with recursive children", () => {
    const div = document.createElement("div")
    renderTableCellContent(div, "<kbd>**Ctrl** + *K*</kbd>")
    const kbd = div.querySelector("kbd")
    expect(kbd).toBeTruthy()
    expect(kbd!.querySelector("strong")?.textContent).toBe("Ctrl")
    expect(kbd!.querySelector("em")?.textContent).toBe("K")
    expect(div.textContent).toBe("Ctrl + K")
    expect(div.innerHTML).not.toContain("&lt;kbd")
  })

  it("keeps invalid <kbd> forms as literal text in a cell", () => {
    for (const source of ['<kbd class="x">Ctrl</kbd>', "<kbd>Ctrl"]) {
      const div = document.createElement("div")
      renderTableCellContent(div, source)
      expect(div.querySelector("kbd")).toBeNull()
      expect(div.textContent).toBe(source)
    }
  })

  it("keeps every CellNode kind of a mixed cell in the widget DOM", async () => {
    const src = "| cell |\n|------|\n| <kbd>Ctrl</kbd> H<sub>2</sub>O 2<sup>10</sup> [ref][id] ![pic][img] `a \\| b` |"
    const resolveReference = stringReferenceContext(
      `${src}\n\n[id]: https://r.example "RT"\n[img]: ./c.png "CT"`,
    ).resolveReference
    const widget = new TableWidget(src, 0, tableData(src), undefined, undefined, resolveReference)
    const dom = widget.toDOM({ requestMeasure: () => {}, state: { readOnly: false } } as never)
    await Promise.resolve()
    const td = dom.querySelectorAll("td")[0]
    expect(td.querySelector("kbd")?.textContent).toBe("Ctrl")
    expect(td.querySelector("sub")?.textContent).toBe("2")
    expect(td.querySelector("sup")?.textContent).toBe("10")
    expect(td.querySelector("a")?.getAttribute("href")).toBe("https://r.example")
    expect(td.querySelector("a")?.getAttribute("title")).toBe("RT")
    expect(td.querySelector("img")?.getAttribute("alt")).toBe("pic")
    expect(td.querySelector("img")?.getAttribute("title")).toBe("CT")
    expect(td.querySelector("code")?.textContent).toBe("a | b")

    const shorthandSrc = "| cell |\n|------|\n| H~2~O 2^10^ |"
    const shorthandWidget = new TableWidget(
      shorthandSrc,
      0,
      tableData(shorthandSrc),
      undefined,
      undefined,
      undefined,
      { subscript: true, superscript: true },
    )
    const shorthandDom = shorthandWidget.toDOM({ requestMeasure: () => {}, state: { readOnly: false } } as never)
    await Promise.resolve()
    expect(shorthandDom.querySelector("td sub")?.textContent).toBe("2")
    expect(shorthandDom.querySelector("td sup")?.textContent).toBe("10")
  })

  it("resolves cell images through the widget resolveSrc", async () => {
    const src = "| Pic |\n|---|\n| ![a](x.png) |"
    const widget = new TableWidget(src, 0, tableData(src), undefined, path => `/res/${path}`)
    const dom = widget.toDOM({ requestMeasure: () => {}, state: { readOnly: false } } as never)
    await Promise.resolve()
    expect((dom.querySelector("td img") as HTMLImageElement).src).toContain("/res/x.png")
  })

  it("threads the host image resolver facet into the table widget", async () => {
    const doc = "intro\n\n| Pic |\n|---|\n| ![a](x.png) |"
    const state = makeState(doc, [imageResolver.of((s: string) => `/facet/${s}`)])
    const s = state.update({ selection: { anchor: 0 } }).state
    const spec = collectDecorationSpecs(s, 0, s.doc.length).find(d => d.tag === "widget:block:table")
    expect(spec).toBeTruthy()
    const widget = (spec!.deco.spec as unknown as { widget: TableWidget }).widget
    const dom = widget.toDOM({ requestMeasure: () => {}, state: { readOnly: false } } as never)
    await Promise.resolve()
    expect((dom.querySelector("td img") as HTMLImageElement).src).toContain("/facet/x.png")
  })

  it("renders synthetic ragged cells disabled and input-less without any floating toolbar", async () => {
    const src = "| a | b |\n|---|---|\n| only |"
    const widget = new TableWidget(src, 0, tableData(src))
    const wrap = widget.toDOM({ requestMeasure: () => {}, state: { readOnly: false } } as never)
    await Promise.resolve()
    expect(wrap.querySelector(".omd-table-toolbar")).toBeNull()
    expect(wrap.querySelector(".omd-block-edit")).toBeNull()
    const missing = wrap.querySelectorAll("td")[1] as HTMLElement
    expect(missing.classList.contains("omd-table-cell-missing")).toBe(true)
    expect(missing.getAttribute("aria-disabled")).toBe("true")
    expect(missing.title).toBe("Missing source cell; add a column or edit Markdown source")
    expect(missing.querySelector("input")).toBeNull()
    expect((wrap.querySelectorAll("td")[0] as HTMLElement).classList.contains("omd-table-cell-missing")).toBe(false)
    wrap.remove()
  })
})

const DOC_A = "| a | b |\n|---|---|\n| 1 | 2 |\n\ntail"
const DOC_B = "| x | y |\n|---|---|\n| 3 | 4 |\n\ntail"

function mountLive(source: string) {
  const parent = document.createElement("div")
  document.body.appendChild(parent)
  const errors: unknown[] = []
  const view = new EditorView({
    state: EditorState.create({
      doc: source,
      selection: { anchor: source.length },
      extensions: [editorExtensions(), EditorView.exceptionSink.of(e => { errors.push(e) })],
    }),
    parent,
  })
  forceParsing(view, view.state.doc.length, 10_000)
  return { view, errors, cleanup: () => { view.destroy(); parent.remove() } }
}

const tick = (ms = 20) => new Promise(resolve => setTimeout(resolve, ms))

async function waitTable(view: EditorView, timeout = 3000): Promise<HTMLElement | null> {
  const started = Date.now()
  while (Date.now() - started < timeout) {
    const match = view.dom.querySelector<HTMLElement>(".omd-table")
    if (match) return match
    await tick()
  }
  return null
}

describe("table context menu targets stay isolated per view", () => {
  it("edits only the view whose table cell opened the context menu", async () => {
    const a = mountLive(DOC_A)
    const b = mountLive(DOC_B)
    try {
      const wrapA = await waitTable(a.view)
      const wrapB = await waitTable(b.view)
      expect(wrapA).toBeTruthy()
      expect(wrapB).toBeTruthy()

      wrapA!.querySelector("tbody td")!.dispatchEvent(
        new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
      )
      expect(b.view.dom.querySelector(".omd-table-menu")).toBeNull()
      const btn = a.view.dom.querySelector<HTMLButtonElement>(".omd-table-menu [data-act='insert-row']")!
      expect(btn).toBeTruthy()
      expect(btn.disabled).toBe(false)
      btn.click()

      expect(a.view.state.doc.toString()).toBe("| a | b |\n|---|---|\n| 1 | 2 |\n|  |  |\n\ntail")
      expect(b.view.state.doc.toString()).toBe(DOC_B)
      expect(a.errors.map(String)).toEqual([])
      expect(b.errors.map(String)).toEqual([])
    } finally {
      a.cleanup()
      b.cleanup()
    }
  })
})

describe("table cell link and image semantics", () => {
  const text = (nodes: readonly CellNode[]): string =>
    nodes.map(node => {
      switch (node.type) {
        case "text": case "code": case "math": return node.text
        case "image": return node.alt
        default: return "children" in node ? text(node.children) : ""
      }
    }).join("")

  it("reads an inline link's label, destination and title", () => {
    expect(parseCell('[text](https://x.example "t")')).toEqual([{
      type: "link",
      href: "https://x.example",
      title: "t",
      children: [{ type: "text", text: "text" }],
    }])
  })

  it("keeps a titleless inline link's title null", () => {
    expect(parseCell("[text](https://x.example)")).toEqual([{
      type: "link",
      href: "https://x.example",
      title: null,
      children: [{ type: "text", text: "text" }],
    }])
  })

  it("decodes entities and keeps formatting inside a link label", () => {
    const nodes = parseCell("[a *b* &amp; c](u \"t\")")
    expect(nodes[0]).toMatchObject({ type: "link", href: "u", title: "t" })
    expect(text(nodes)).toBe("a b & c")
    expect(nodes.some(node => node.type === "link" && node.children[1]?.type === "em")).toBe(true)
  })

  it("resolves a reference link through the supplied resolver", () => {
    const resolveReference = (label: string) =>
      label.replace(/^\[|\]$/g, "").toLowerCase() === "id"
        ? { href: "https://r.example", title: "RT" }
        : null
    const nodes = parseCell("[ref][id]", { resolveReference })
    expect(nodes).toEqual([{
      type: "link",
      href: "https://r.example",
      title: "RT",
      children: [{ type: "text", text: "ref" }],
    }])
  })

  it("keeps an unresolved reference link as visible literal text", () => {
    expect(parseCell("[ref][missing]")).toEqual([{ type: "text", text: "[ref][missing]" }])
    expect(parseCell("[ref]")).toEqual([{ type: "text", text: "[ref]" }])
  })

  it("reads an inline image's formatted, entity-decoded alt and title", () => {
    expect(parseCell('![a *b* &amp; c](a.png "caption")')).toEqual([{
      type: "image", src: "a.png", alt: "a b & c", title: "caption", size: null, align: null,
    }])
    expect(parseCell("![](empty.png)")).toEqual([
      { type: "image", src: "empty.png", alt: "", title: null, size: null, align: null },
    ])
  })

  it("resolves a reference image through the supplied resolver", () => {
    const resolveReference = (label: string) =>
      label.replace(/^\[|\]$/g, "").toLowerCase() === "id"
        ? { href: "img.png", title: "title" }
        : null
    expect(parseCell("![ref][id]", { resolveReference })).toEqual([
      { type: "image", src: "img.png", alt: "ref", title: "title", size: null, align: null },
    ])
  })

  it("keeps an unresolved reference image as visible literal text", () => {
    expect(parseCell("![ref][missing]")).toEqual([{ type: "text", text: "![ref][missing]" }])
  })

  it("normalizes bare and email autolinks while keeping their visible text", () => {
    expect(parseCell("https://x.example/a")).toEqual([{
      type: "link", href: "https://x.example/a", title: null,
      children: [{ type: "text", text: "https://x.example/a" }],
    }])
    expect(parseCell("www.x.example")).toEqual([{
      type: "link", href: "https://www.x.example", title: null,
      children: [{ type: "text", text: "www.x.example" }],
    }])
    expect(parseCell("a@b.example")).toEqual([{
      type: "link", href: "mailto:a@b.example", title: null,
      children: [{ type: "text", text: "a@b.example" }],
    }])
  })

  it("renders a reference link as its label, never its reference id", () => {
    const div = document.createElement("div")
    renderTableCellContent(div, "[ref][missing]")
    expect(div.textContent).toBe("[ref][missing]")
    expect(div.querySelector("a")).toBeNull()
  })
})
