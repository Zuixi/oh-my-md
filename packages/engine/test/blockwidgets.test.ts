import { afterEach, describe, expect, it, vi } from "vitest"
import { Decoration } from "@codemirror/view"
import { collectDecorationSpecs } from "../src/decorations/build"
import { makeState } from "./helpers"
import { BlockWidget, applyBlockEmbed } from "../src/decorations/blockWidget"
import { CheckboxWidget } from "../src/decorations/widgets"
import { ImageWidget, imageResolver } from "../src/decorations/widgets/image"
import { CodeWidget, CodeChromeWidget } from "../src/decorations/widgets/code"
import { TableWidget } from "../src/decorations/widgets/table"
import type { TableData, TableRowData } from "../src/tables/model"
import { clearMermaidSvgCacheForTest, MermaidWidget } from "../src/decorations/widgets/mermaid"
import { MathBlockWidget } from "../src/decorations/widgets/math"

const defaultMermaidRender = async (_id: string, src: string) => ({
  svg: `<svg class="omd-mermaid-svg"><text>${src}</text></svg>`,
})

vi.mock("mermaid", () => ({
  default: {
    initialize: vi.fn(),
    render: vi.fn(async (_id: string, src: string) => ({
      svg: `<svg class="omd-mermaid-svg"><text>${src}</text></svg>`,
    })),
  },
}))

class ProbeWidget extends BlockWidget {
  protected get cssClass() { return "omd-probe" }
  protected renderInto(el: HTMLElement) { el.textContent = "probe" }
}

class RejectedWidget extends BlockWidget {
  protected get cssClass() { return "omd-rejected" }
  protected async renderInto() {
    await new Promise(resolve => setTimeout(resolve, 10))
    throw new Error("late failure")
  }
}

class ResolvedWidget extends BlockWidget {
  protected get cssClass() { return "omd-resolved" }
  protected async renderInto(el: HTMLElement) {
    await Promise.resolve()
    el.textContent = "done"
  }
}

const imageResolverTestFacet = imageResolver.of((s: string) => `/resolved/${s}`)

describe("block widget pipeline", () => {
  afterEach(async () => {
    const { default: mermaid } = await import("mermaid")
    vi.mocked(mermaid.render).mockReset()
    vi.mocked(mermaid.render).mockImplementation(defaultMermaidRender as never)
  })

  it("blockSelected strict-overlap logic", async () => {
    const { blockSelected } = await import("../src/decorations/blockWidget")
    const { makeState } = await import("./helpers")
    const state = makeState("before\n\n```\ncode\n```\n\nafter")
    // 光标在 before（pos 0）→ 代码块未选中
    expect(blockSelected(state, 7, 19)).toBe(false)
    const inside = state.update({ selection: { anchor: 10 } }).state
    expect(blockSelected(inside, 7, 19)).toBe(true)
    // 光标恰在块结束边界 → 仍算块内（打字到块尾不被 widget 吞掉；彻底离开才渲染）
    const atEnd = state.update({ selection: { anchor: 19 } }).state
    expect(blockSelected(atEnd, 7, 19)).toBe(true)
    // 光标越过边界 → 块恢复渲染态
    const past = state.update({ selection: { anchor: 21 } }).state
    expect(blockSelected(past, 7, 19)).toBe(false)
    // 完整包含（Cmd+A / 跨块拖选 / Shift+↓ 跨块）→ 保持渲染，不显源码
    const selectAll = state.update({ selection: { anchor: 0, head: 26 } }).state
    expect(blockSelected(selectAll, 7, 19)).toBe(false)
    const cover = state.update({ selection: { anchor: 0, head: 20 } }).state
    expect(blockSelected(cover, 7, 19)).toBe(false)
    const exactCover = state.update({ selection: { anchor: 7, head: 19 } }).state
    expect(blockSelected(exactCover, 7, 19)).toBe(false)
    // 部分重叠（选区一端扎进块内）→ 编辑意图，显源码
    const partial = state.update({ selection: { anchor: 7, head: 18 } }).state
    expect(blockSelected(partial, 7, 19)).toBe(true)
    const partialEnd = state.update({ selection: { anchor: 10, head: 25 } }).state
    expect(blockSelected(partialEnd, 7, 19)).toBe(true)
  })

  it("unmounts a code widget when the cursor is inside the block", () => {
    const doc = "intro\n\n```js\nconst x = 1\n```\n"
    const state = makeState(doc)
    const off = collectDecorationSpecs(state, 0, doc.length).map(d => d.tag)
    expect(off).toContain("widget:block:code")
    expect(off).not.toContain("line:omd-codeblock")

    const on = state.update({ selection: { anchor: 12 } }).state
    const t = collectDecorationSpecs(on, 0, doc.length).map(d => d.tag)
    expect(t).not.toContain("widget:block:code")
    expect(t).toContain("line:omd-codeblock")
  })

  it("mermaid fenced block becomes a mermaid widget, not code", () => {
    const doc = "intro\n\n```mermaid\ngraph TD; A-->B\n```\n"
    const t = collectDecorationSpecs(makeState(doc), 0, doc.length).map(d => d.tag)
    expect(t).toContain("widget:block:mermaid")
    expect(t).not.toContain("widget:block:code")
  })

  it("detects the mermaid fence case-insensitively, matching export", () => {
    const doc = "intro\n\n```Mermaid\ngraph TD; A-->B\n```\n"
    const t = collectDecorationSpecs(makeState(doc), 0, doc.length).map(d => d.tag)
    expect(t).toContain("widget:block:mermaid")
    expect(t).not.toContain("widget:block:code")
  })

  it("unmounts a mermaid widget when the cursor is inside the block", () => {
    const doc = "intro\n\n```mermaid\ngraph TD; A-->B\n```\n"
    const state = makeState(doc)
    // 光标落在 mermaid 内容行（"graph..." 从 18 起）
    const on = state.update({ selection: { anchor: 20 } }).state
    const t = collectDecorationSpecs(on, 0, doc.length).map(d => d.tag)
    expect(t).not.toContain("widget:block:mermaid")
    expect(t).toContain("line:omd-codeblock")
  })

  it("image becomes inline widget off-cursor, resolves src via facet", () => {
    const doc = "intro\n\n![alt](assets/pic.png)"
    const state = makeState(doc, [imageResolverTestFacet])
    const t = collectDecorationSpecs(state, 0, doc.length).map(d => d.tag)
    expect(t).toContain("widget:image")
  })

  it("widget decorations are atomic ranges spec-able (sanity: replace deco exists)", () => {
    const deco = Decoration.replace({ widget: new ProbeWidget("x", 0), block: true })
    expect(deco).toBeTruthy()
  })

  it("carries real list depth past 4 onto a block widget and its DOM", () => {
    const doc = "- L1\n  - L2\n    - L3\n      - L4\n        - L5\n\n          ```js\n          const x = 1\n          ```\n\ntail"
    const widget = collectDecorationSpecs(makeState(doc), 0, doc.length)
      .find(d => d.tag === "widget:block:code")?.deco.spec.widget as CodeWidget | undefined
    expect(widget?.embed.listDepth).toBe(5)
    const dom = widget!.toDOM({ requestMeasure: () => {} } as never)
    expect(dom.classList.contains("omd-li")).toBe(true)
    expect(dom.classList.contains("omd-li-5")).toBe(false)
    expect(dom.style.getPropertyValue("--omd-list-depth")).toBe("5")
    dom.remove()
  })

  it("puts the same list depth on rendered code headers and editing chrome", () => {
    const embed = { quoteDepth: 0, listDepth: 5, quoteInList: false }
    const view = { requestMeasure: () => {} } as never
    const rendered = new CodeWidget({ src: "x = 1", pos: 0, lang: "js", title: "", embed }).toDOM(view)
    const renderedHeader = rendered.querySelector(".omd-code-header") as HTMLElement
    expect(renderedHeader.classList.contains("omd-li")).toBe(true)
    expect(renderedHeader.style.getPropertyValue("--omd-list-depth")).toBe("5")

    const chrome = new CodeChromeWidget("js", "", embed).toDOM(view) as HTMLElement
    expect(chrome.classList.contains("omd-code-header")).toBe(true)
    expect(chrome.classList.contains("omd-li")).toBe(true)
    expect(chrome.style.getPropertyValue("--omd-list-depth")).toBe("5")
    rendered.remove()
    chrome.remove()
  })

  // updateDOM 复用的是旧实例建的 DOM（CM pass-1）：嵌入类/深度属性只写一次就会
  // 停留在旧值（深度停在 1、'omd-li' 与 'omd-quote-in-li' 并存）。
  describe("applyBlockEmbed synchronization", () => {
    it("drops embed state the new embed no longer carries", () => {
      const el = document.createElement("div")
      el.className = "omd-block omd-math"
      applyBlockEmbed(el, { quoteDepth: 2, listDepth: 1, quoteInList: false })
      expect(el.classList.contains("omd-blockquote")).toBe(true)
      expect(el.classList.contains("omd-blockquote-2")).toBe(true)

      applyBlockEmbed(el, { quoteDepth: 0, listDepth: 5, quoteInList: false })
      expect(el.classList.contains("omd-blockquote")).toBe(false)
      expect(el.classList.contains("omd-blockquote-2")).toBe(false)
      expect(el.classList.contains("omd-li")).toBe(true)
      expect(el.style.getPropertyValue("--omd-list-depth")).toBe("5")
    })

    it("switches between omd-li and omd-quote-in-li instead of keeping both", () => {
      const el = document.createElement("div")
      applyBlockEmbed(el, { quoteDepth: 0, listDepth: 2, quoteInList: false })
      applyBlockEmbed(el, { quoteDepth: 1, listDepth: 2, quoteInList: true })
      expect(el.classList.contains("omd-li")).toBe(false)
      expect(el.classList.contains("omd-quote-in-li")).toBe(true)
      expect(el.classList.contains("omd-blockquote-1")).toBe(true)

      applyBlockEmbed(el, { quoteDepth: 0, listDepth: 2, quoteInList: false })
      expect(el.classList.contains("omd-li")).toBe(true)
      expect(el.classList.contains("omd-quote-in-li")).toBe(false)
      expect(el.classList.contains("omd-blockquote-1")).toBe(false)
    })

    it("clears the list depth when the block leaves the list", () => {
      const el = document.createElement("div")
      applyBlockEmbed(el, { quoteDepth: 0, listDepth: 3, quoteInList: false })
      applyBlockEmbed(el, { quoteDepth: 0, listDepth: 0, quoteInList: false })
      expect(el.classList.contains("omd-li")).toBe(false)
      expect(el.style.getPropertyValue("--omd-list-depth")).toBe("")
    })

    it("never removes widget-owned classes", () => {
      const el = document.createElement("div")
      el.className = "omd-block omd-code omd-code-header omd-table omd-math"
      applyBlockEmbed(el, { quoteDepth: 1, listDepth: 1, quoteInList: false })
      applyBlockEmbed(el, { quoteDepth: 0, listDepth: 0, quoteInList: false })
      expect(el.className).toBe("omd-block omd-code omd-code-header omd-table omd-math")
    })
  })

  it("widget equality includes every DOM behavior input", () => {
    const row = (source: string): TableRowData => ({
      from: 0, to: source.length, lineFrom: 0, lineTo: source.length,
      prefix: "", leadingPipe: true, trailingPipe: true,
      cells: [{ source, text: source, from: 0, to: source.length }],
    })
    const table: TableData = { header: row("a"), delimiter: row("---"), rows: [row("1")], aligns: [""] }
    // pos 已从 BlockWidget.eq 移除：src 相同时 DOM 可复用，click handler 用 posAtCoords 实时定位
    expect(new ProbeWidget("same", 1).eq(new ProbeWidget("same", 2))).toBe(true)   // 新行为
    expect(new ProbeWidget("a", 0).eq(new ProbeWidget("b", 0))).toBe(false)        // src 不同则不相等
    // CheckboxWidget resolves its offset dynamically via view.posAtDOM on click, so pos is excluded from eq.
    expect(new CheckboxWidget(false, 1).eq(new CheckboxWidget(false, 2))).toBe(true)
    expect(new CheckboxWidget(false, 1).eq(new CheckboxWidget(true, 1))).toBe(false)
    expect(new ImageWidget("a.png", "first", "/a.png")
      .eq(new ImageWidget("a.png", "second", "/a.png"))).toBe(false)
    expect(new CodeWidget({ src: "x = 1", pos: 0, lang: "js", title: "" })
      .eq(new CodeWidget({ src: "x = 1", pos: 0, lang: "ts", title: "" }))).toBe(false)
    expect(new TableWidget("| a |\n|---|\n| 1 |", 0, table)
      .eq(new TableWidget("| a |\n|---|\n| 1 |", 0, { ...table, header: row("b") }))).toBe(false)
  })

  it("does not write an async fallback into detached DOM", async () => {
    const widget = new RejectedWidget("source", 0)
    const dom = widget.toDOM({} as never)
    document.body.appendChild(dom)
    widget.destroy(dom)
    dom.remove()
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(dom.querySelector(".omd-block-body")?.textContent).toBe("")
  })

  it("finishes rendering before an editor root is attached", async () => {
    const widget = new RejectedWidget("source", 0)
    const dom = widget.toDOM({ requestMeasure: () => {} } as never)
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(dom.querySelector(".omd-block-body")?.textContent).toContain("late failure")
  })

  it("requests a layout measure after async block rendering", async () => {
    let measures = 0
    const widget = new ResolvedWidget("source", 0)
    const dom = widget.toDOM({ requestMeasure: () => { measures++ } } as never)
    document.body.appendChild(dom)
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(measures).toBe(1)
    dom.remove()
  })

  it("installs the code placeholder before the first layout measure", () => {
    const widget = new CodeWidget({
      src: "line 1\nline 2", pos: 0, lang: "js", title: "",
    })
    const dom = widget.toDOM({ requestMeasure: () => {} } as never)
    expect(dom.querySelector(".omd-block-body pre")?.textContent).toBe("line 1\nline 2")
    expect(dom.querySelector(".omd-code-copy svg")).toBeTruthy()
    expect(dom.querySelector(".omd-code-copy")?.getAttribute("aria-label")).toBe("Copy")
    dom.remove()
  })

  it("renders the block source toggle as an svg code icon, not a text glyph", () => {
    const view = { requestMeasure: () => {} } as never
    const probe = new ProbeWidget("x", 0).toDOM(view)
    const editBtn = probe.querySelector(".omd-block-edit") as HTMLElement
    expect(editBtn.querySelector("svg.omd-icon")).toBeTruthy()
    expect(editBtn.textContent).toBe("")            // ✎ 文本字形退役
    expect(editBtn.getAttribute("aria-label")).toBe("View source")
    probe.remove()
  })

  it("renders the table toolbar with svg icons and semantic labels", async () => {
    const view = { requestMeasure: () => {} } as never
    const row = (source: string): TableRowData => ({
      from: 0, to: source.length, lineFrom: 0, lineTo: source.length,
      prefix: "", leadingPipe: true, trailingPipe: true,
      cells: [{ source, text: source, from: 0, to: source.length }],
    })
    const table: TableData = { header: row("a"), delimiter: row("---"), rows: [row("1")], aligns: [""] }
    const dom = new TableWidget("| a |\n|---|\n| 1 |", 0, table).toDOM(view)
    await new Promise(resolve => setTimeout(resolve, 0))   // renderInto 走微任务
    const buttons = [...dom.querySelectorAll(".omd-table-toolbar button")] as HTMLElement[]
    // 10 toolbar buttons: 3 alignments + 6 row/column operators + delete table
    expect(buttons).toHaveLength(10)
    for (const btn of buttons) {
      expect(btn.querySelector("svg.omd-icon")).toBeTruthy()
      expect(btn.textContent).toBe("")
    }
    expect(buttons.map(btn => btn.getAttribute("aria-label"))).toEqual([
      "Align column left", "Align column center", "Align column right",
      "Insert row above", "Insert row below",
      "Insert column left", "Insert column right",
      "Delete row", "Delete column", "Delete table",
    ])
    dom.remove()
  })

  it("installs async block placeholders before the first layout measure", () => {
    const view = { requestMeasure: () => {} } as never
    const mathWidget = new MathBlockWidget("$$\nx^2\n$$", 0)
    const math = mathWidget.toDOM(view)
    const mermaidWidget = new MermaidWidget("graph TD; A-->B", 0)
    const mermaid = mermaidWidget.toDOM(view)

    expect(math.querySelector(".omd-block-body pre")?.textContent).toBe("$$\nx^2\n$$")
    const mermaidBody = mermaid.querySelector<HTMLElement>(".omd-block-body")
    expect(mermaidBody?.dataset.omdRender).toBe("loading")
    expect(mermaidBody?.querySelector(".omd-mermaid-loading")?.textContent).toContain("Rendering diagram")
    expect(mermaidBody?.querySelector("pre")).toBeNull()
    mathWidget.destroy(math)
    mermaidWidget.destroy(mermaid)
    math.remove()
    mermaid.remove()
  })

  it("requests a layout measure after rendering an error fallback", async () => {
    let measures = 0
    const widget = new RejectedWidget("source", 0)
    const dom = widget.toDOM({ requestMeasure: () => { measures++ } } as never)
    document.body.appendChild(dom)
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(measures).toBe(1)
    dom.remove()
  })

  it("maps fenced-code language aliases and rejects unknown languages", async () => {
    const { resolveCodeLanguage } = await import("../src/shiki/languages")
    expect(resolveCodeLanguage("JS")).toBe("javascript")
    expect(resolveCodeLanguage("ts")).toBe("typescript")
    expect(resolveCodeLanguage("unknown-language")).toBe(null)
  })

  it("renders code with dual-theme dark CSS variables", async () => {
    const widget = new CodeWidget({
      src: "const x = 1", pos: 0, lang: "js", title: "",
    })
    const dom = widget.toDOM({ requestMeasure: () => {} } as never)
    document.body.appendChild(dom)
    try {
      await vi.waitFor(() => {
        expect(dom.querySelector(".omd-block-body")?.innerHTML).toContain("--shiki-dark")
      }, { timeout: 5000 })
    } finally {
      widget.destroy(dom)
      dom.remove()
    }
  })

  // 空行契约：Shiki 对空行输出 <span class="line"></span>（无任何子节点）。
  // display:block 的空元素高度为 0 —— 空行会整行消失（用户实测"渲染时空行被
  // 取消"）。CSS 侧必须给 .line:empty 提供行框（::after 零宽空格），桌面
  // blockWidgetLayout 漂移测试守护该规则。
  it("keeps blank lines as empty .line spans the CSS must prop open", async () => {
    const widget = new CodeWidget({
      src: "const a = 1\n\nconst b = 2", pos: 0, lang: "js", title: "",
    })
    const dom = widget.toDOM({ requestMeasure: () => {} } as never)
    document.body.appendChild(dom)
    try {
      await vi.waitFor(() => {
        expect(dom.querySelectorAll(".omd-code-lines .line").length).toBe(3)
      }, { timeout: 5000 })
      const lines = [...dom.querySelectorAll(".omd-code-lines .line")]
      expect(lines[1].childElementCount).toBe(0)
      expect(lines[1].textContent).toBe("")
    } finally {
      widget.destroy(dom)
      dom.remove()
    }
  })

  it("does not move the editor selection when clicking a rendered code row", () => {
    let anchor = -1
    const view = {
      requestMeasure: () => {},
      posAtCoords: () => 9999,
      dispatch: ({ selection }: { selection?: { anchor: number } }) => {
        if (selection) anchor = selection.anchor
      },
      focus: () => {},
    }
    const widget = new CodeWidget({
      src: "line 1\nline 2\nline 3", pos: 0, lang: "js", title: "",
    })
    const dom = widget.toDOM(view as never)
    const body = dom.querySelector(".omd-block-body") as HTMLElement
    body.innerHTML = "<pre><code><span class='line'>line 1</span><span class='line'>line 2</span><span class='line'>line 3</span></code></pre>"
    const firstLine = body.querySelector(".line") as HTMLElement
    firstLine.dispatchEvent(new MouseEvent("mousedown", {
      bubbles: true,
      button: 0,
      clientX: 20,
      clientY: 20,
    }))
    expect(anchor).toBe(-1)
  })

  it("does not dispatch selection when a code block moves under the pointer", () => {
    let anchor = -1
    const wrap = document.createElement("div")
    const view = {
      requestMeasure: () => {},
      posAtCoords: () => 9999,
      posAtDOM: () => 50,
      state: { doc: { length: 200, lineAt: (pos: number) => ({ to: pos + 9 }) } },
      dispatch: ({ selection }: { selection?: { anchor: number } }) => {
        if (selection) anchor = selection.anchor
      },
      focus: () => {},
    }
    const widget = new CodeWidget({
      src: "line 1\nline 2", pos: 0, lang: "js", title: "",
    })
    const dom = widget.toDOM(view as never)
    const body = dom.querySelector(".omd-block-body") as HTMLElement
    body.innerHTML = "<pre><code><span class='line'>line 1</span><span class='line'>line 2</span></code></pre>"
    wrap.appendChild(dom)
    ;(body.querySelectorAll(".line")[1] as HTMLElement).dispatchEvent(new MouseEvent("mousedown", {
      bubbles: true,
      button: 0,
    }))
    expect(anchor).toBe(-1)
  })

  it("writes mermaid SVG into the widget body", async () => {
    const widget = new MermaidWidget("graph TD; A-->B", 0)
    const dom = widget.toDOM({ requestMeasure: () => {} } as never)
    document.body.appendChild(dom)
    try {
      await vi.waitFor(() => {
        expect(dom.querySelector("svg.omd-mermaid-svg")).toBeTruthy()
        expect(dom.querySelector(".omd-block-body")?.textContent).toContain("graph TD; A-->B")
      }, { timeout: 2000 })
    } finally {
      widget.destroy(dom)
      dom.remove()
    }
  })

  it("keeps loading skeleton without writing Mermaid output after destroy", async () => {
    clearMermaidSvgCacheForTest()
    const widget = new MermaidWidget("graph TD; A-->B", 0)
    const dom = widget.toDOM({ requestMeasure: () => {} } as never)
    widget.destroy(dom)
    await new Promise(resolve => setTimeout(resolve, 600))
    // 编辑按钮自带 svg.omd-icon，这里只断言 mermaid 渲染输出未写入
    expect(dom.querySelector("svg.omd-mermaid-svg")).toBeNull()
    expect(dom.querySelector<HTMLElement>(".omd-block-body")?.dataset.omdRender).toBe("loading")
  }, 2000)

  it("renders a localized empty state synchronously without calling Mermaid", async () => {
    const { default: mermaid } = await import("mermaid")
    vi.mocked(mermaid.render).mockClear()
    let dispatchedAnchor = -1
    const view = {
      requestMeasure: () => {},
      posAtDOM: () => 12,
      dispatch: ({ selection }: { selection?: { anchor: number } }) => {
        if (selection) dispatchedAnchor = selection.anchor
      },
      focus: () => {},
      state: {
        readOnly: false,
        facet: () => ({
          empty: "空白 Mermaid 图表",
          loading: "正在渲染图表…",
          errorTitle: "Mermaid 语法错误",
          errorDetails: "错误详情",
          editSource: "编辑源码",
          errorLine: (line: number) => `第 ${line} 行`,
        }),
      },
    }
    const widget = new MermaidWidget("   \n  ", 12)
    const dom = widget.toDOM(view as never)
    const body = dom.querySelector<HTMLElement>(".omd-block-body")!
    expect(body.dataset.omdRender).toBe("empty")
    expect(body.dataset.omdErrorKind).toBe("empty")
    expect(body.textContent).toContain("空白 Mermaid 图表")
    const editBtn = body.querySelector<HTMLButtonElement>(".omd-mermaid-state-action")!
    expect(editBtn.textContent).toBe("编辑源码")
    editBtn.click()
    expect(dispatchedAnchor).toBe(12)
    await new Promise(resolve => setTimeout(resolve, 150))
    expect(mermaid.render).not.toHaveBeenCalled()
    dom.remove()
  })

  it("renders a structured localized error state with details, preserved source, and edit action", async () => {
    clearMermaidSvgCacheForTest()
    const { default: mermaid } = await import("mermaid")
    vi.mocked(mermaid.render).mockRejectedValueOnce({ str: "Parse error on line 3, column 7: unexpected token" })
    const widget = new MermaidWidget("flowchart LR\n  A -->\n  ???", 0)
    const dom = widget.toDOM({ requestMeasure: () => {}, posAtDOM: () => 0, dispatch: () => {}, focus: () => {} } as never)
    document.body.appendChild(dom)
    try {
      const body = dom.querySelector<HTMLElement>(".omd-block-body")!
      await vi.waitFor(() => {
        expect(body.dataset.omdRender).toBe("error")
      })
      expect(body.dataset.omdErrorKind).toBe("syntax")
      expect(body.querySelector(".omd-mermaid-error-title")?.textContent).toBe("Mermaid syntax error")
      expect(body.querySelector(".omd-mermaid-error-location")?.textContent).toBe("Line 3, column 7")
      expect(body.querySelector(".omd-mermaid-error-detail-text")?.textContent).toContain("Parse error on line 3")
      expect(body.querySelector(".omd-mermaid-error-source")?.textContent).toBe("flowchart LR\n  A -->\n  ???")
      expect(body.textContent).not.toContain("[object Object]")
      expect(body.querySelector("button.omd-mermaid-state-action")).toBeTruthy()
    } finally {
      widget.destroy(dom)
      dom.remove()
    }
  })

  it("surfaces an error card instead of hanging on loading when theme flips during an invalid render", async () => {
    clearMermaidSvgCacheForTest()
    document.documentElement.dataset.theme = "light"
    const { default: mermaid } = await import("mermaid")
    vi.mocked(mermaid.render).mockRejectedValueOnce({ str: "Parse error on line 2" })

    let measures = 0
    const widget = new MermaidWidget("flowchart LR\n  bad syntax", 0)
    const dom = widget.toDOM({
      requestMeasure: () => { measures += 1 },
      posAtDOM: () => 0,
      dispatch: () => {},
      focus: () => {},
    } as never)
    document.body.appendChild(dom)
    try {
      // Flip theme while initial renderInto is still inside its debounce window.
      document.documentElement.dataset.theme = "dark"
      const body = dom.querySelector<HTMLElement>(".omd-block-body")!
      await vi.waitFor(() => {
        expect(body.dataset.omdRender).toBe("error")
      })
      expect(body.dataset.omdErrorKind).toBe("syntax")
      expect(body.querySelector(".omd-mermaid-error-location")?.textContent).toBe("Line 2")
      expect(measures).toBeGreaterThanOrEqual(1)
    } finally {
      widget.destroy(dom)
      dom.remove()
      document.documentElement.dataset.theme = "light"
    }
  })

  it("does not let a stale renderInto error overwrite a newer theme-switch SVG", async () => {
    clearMermaidSvgCacheForTest()
    document.documentElement.dataset.theme = "light"
    const { default: mermaid } = await import("mermaid")

    let firstRenderStarted!: () => void
    const started = new Promise<void>(resolve => { firstRenderStarted = resolve })
    let rejectFirst!: (err: unknown) => void
    vi.mocked(mermaid.render)
      .mockImplementationOnce(() => new Promise((_res, rej) => {
        rejectFirst = rej
        firstRenderStarted()
      }))
      .mockResolvedValueOnce({ svg: '<svg class="omd-mermaid-svg"><text>dark-ok</text></svg>' } as never)

    let measureCalls = 0
    const widget = new MermaidWidget("graph TD; A-->B", 0)
    const dom = widget.toDOM({
      requestMeasure: () => { measureCalls += 1 },
      posAtDOM: () => 0,
      dispatch: () => {},
      focus: () => {},
    } as never)
    document.body.appendChild(dom)
    try {
      // Deterministically wait until the light render has started before switching themes.
      await started
      document.documentElement.dataset.theme = "dark"
      // Allow MutationObserver to deliver the dark transition and queue the dark render.
      await new Promise(resolve => setTimeout(resolve, 0))
      rejectFirst(new Error("stale light failure"))
      const body = dom.querySelector<HTMLElement>(".omd-block-body")!
      await vi.waitFor(() => {
        expect(body.dataset.omdRender).toBe("svg")
        expect(body.textContent).toContain("dark-ok")
      })
      expect(measureCalls).toBeGreaterThanOrEqual(1)
    } finally {
      widget.destroy(dom)
      dom.remove()
      document.documentElement.dataset.theme = "light"
    }
  })

  it("treats clicks on the horizontal scrollbar gutter of .omd-block-body as native pointer interaction", () => {
    clearMermaidSvgCacheForTest()
    let dispatched = false
    const view = {
      requestMeasure: () => {},
      posAtDOM: () => 0,
      dispatch: () => { dispatched = true },
      focus: () => {},
      state: { facet: () => null, readOnly: false },
    }
    const widget = new MermaidWidget("graph LR; A-->B", 0)
    const dom = widget.toDOM(view as never)
    const body = dom.querySelector<HTMLElement>(".omd-block-body")!
    Object.defineProperty(body, "scrollWidth", { value: 1600, configurable: true })
    Object.defineProperty(body, "clientWidth", { value: 800, configurable: true })
    Object.defineProperty(body, "clientHeight", { value: 200, configurable: true })
    Object.defineProperty(body, "clientTop", { value: 0, configurable: true })
    vi.spyOn(body, "getBoundingClientRect").mockReturnValue({
      x: 0, y: 100, left: 0, top: 100, right: 800, bottom: 315, width: 800, height: 215, toJSON: () => ({}),
    })

    // Mousedown inside horizontal scrollbar track (clientY = 308 >= 100 + 200) must not unfold source.
    body.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0, clientX: 200, clientY: 308 }))
    expect(dispatched).toBe(false)

    // Mousedown inside diagram content area (clientY = 180 < 300) still invokes onWrapClick.
    body.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0, clientX: 200, clientY: 180 }))
    expect(dispatched).toBe(true)
    widget.destroy(dom)
  })

  it("invalidates an in-flight render from an earlier tile when a revived tile hits the cache synchronously", async () => {
    clearMermaidSvgCacheForTest()
    const { default: mermaid } = await import("mermaid")
    let firstStarted!: () => void
    const started = new Promise<void>(resolve => { firstStarted = resolve })
    let resolveFirst!: (val: { svg: string }) => void
    vi.mocked(mermaid.render).mockImplementationOnce(() => new Promise(resolve => {
      resolveFirst = resolve as (val: { svg: string }) => void
      firstStarted()
    }))

    const src = "graph LR; TileA-->TileB"
    const view = { requestMeasure: () => {}, posAtDOM: () => 0, dispatch: () => {}, focus: () => {} } as never
    const widget = new MermaidWidget(src, 0)
    const dom1 = widget.toDOM(view)
    await started

    // Seed cache via another render call or pre-populate before reviving widget on tile #2.
    const { renderMermaidSvg } = await import("../src/mermaid/renderer")
    const cachedPromise = renderMermaidSvg(src, { useCache: true })
    resolveFirst({ svg: '<svg class="omd-mermaid-svg"><text>stale-tile-1</text></svg>' })
    await cachedPromise

    // Start a fresh uncached widget render on tile #1, then revive tile #2 synchronously via cache.
    const widget2 = new MermaidWidget(src, 0)
    const dom2 = widget2.toDOM(view)
    expect(dom2.querySelector<HTMLElement>(".omd-block-body")?.dataset.omdRender).toBe("svg")
    // Reviving the first widget onto a new tile bumps renderVersion so tile #1 stays clean.
    const dom1Revived = widget.toDOM(view)
    expect(dom1Revived.querySelector<HTMLElement>(".omd-block-body")?.dataset.omdRender).toBe("svg")
    widget.destroy(dom1Revived)
    widget2.destroy(dom2)
  })

  it("shares a single IntersectionObserver per scroll container across CodeWidget and MermaidWidget", () => {
    clearMermaidSvgCacheForTest()
    let observerCreations = 0
    let observedTargets = 0
    let disconnected = 0
    class SharedMockObserver {
      constructor() { observerCreations++ }
      observe() { observedTargets++ }
      unobserve() {}
      disconnect() { disconnected++ }
    }
    vi.stubGlobal("IntersectionObserver", SharedMockObserver)
    const scroller = document.createElement("div")
    document.body.appendChild(scroller)
    const view = { scrollDOM: scroller, requestMeasure: () => {} } as never
    try {
      const codeWidget = new CodeWidget({ src: "const sharedObs = 1", pos: 0, lang: "js", title: "" })
      const mermaidWidget = new MermaidWidget("graph TD; SharedA-->SharedB", 0)
      const codeDom = codeWidget.toDOM(view)
      const mermaidDom = mermaidWidget.toDOM(view)
      expect(observerCreations).toBe(1)
      expect(observedTargets).toBe(2)

      codeWidget.destroy(codeDom)
      expect(disconnected).toBe(0)
      mermaidWidget.destroy(mermaidDom)
      expect(disconnected).toBe(1)
    } finally {
      scroller.remove()
      vi.unstubAllGlobals()
    }
  })
})
