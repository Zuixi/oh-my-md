import { describe, expect, it, vi } from "vitest"
import { EditorState } from "@codemirror/state"
import { EditorView } from "@codemirror/view"
// Enter via helpers -> decorations/build first to respect the existing decoration ESM cycle.
import { makeState } from "./helpers"
import { editorExtensions, setBlockRenderBudget } from "../src/index"
import { measureBlockWidget } from "../src/decorations/widgetMeasure"
import { TableWidget } from "../src/decorations/widgets/table"
import { renderTableCellContent, tableCellAt } from "../src/decorations/widgets/tableCell"
import { cellLanguage, MAX_CACHED_CELL_CHARS, parseCell } from "../src/parse/cell"
import {
  MAX_CACHED_COMPLEX_TABLE_CHARS,
  MAX_CACHED_COMPLEX_TABLE_REJECT_CHARS,
  parseComplexTableBlock,
} from "../src/parse/complexTable"
import { tableDataFromNode } from "../src/tables/model"
import { syntaxTree } from "@codemirror/language"

function tableData(source: string) {
  const state = makeState(source)
  const cursor = syntaxTree(state).cursor()
  do {
    if (cursor.name === "Table") {
      const data = tableDataFromNode(cursor.node, state)
      if (!data) throw new Error("expected table data")
      return data
    }
  } while (cursor.next())
  throw new Error("expected a Table node")
}

describe("parseCell bounded LRU cache", () => {
  it("handles empty string in O(1) without invoking the Lezer parser", () => {
    const parseSpy = vi.spyOn(cellLanguage().parser, "parse")
    try {
      expect(parseCell("")).toEqual([])
      expect(parseCell("", { pipeEscapes: "gfm-table" })).toEqual([])
      expect(parseSpy).not.toHaveBeenCalled()
    } finally {
      parseSpy.mockRestore()
    }
  })

  it("caches parsed ASTs and separates markdown vs gfm-table pipeEscapes keys", () => {
    const parseSpy = vi.spyOn(cellLanguage().parser, "parse")
    const src = "`cache_probe_pipe \\| x`"
    try {
      const mdFirst = parseCell(src)
      expect(parseSpy).toHaveBeenCalledTimes(1)
      expect(mdFirst).toEqual([{ type: "code", text: "cache_probe_pipe \\| x" }])

      const mdSecond = parseCell(src, { pipeEscapes: "markdown" })
      expect(parseSpy).toHaveBeenCalledTimes(1)
      expect(mdSecond).toBe(mdFirst)

      const gfmFirst = parseCell(src, { pipeEscapes: "gfm-table" })
      expect(parseSpy).toHaveBeenCalledTimes(2)
      expect(gfmFirst).toEqual([{ type: "code", text: "cache_probe_pipe | x" }])

      const gfmSecond = parseCell(src, { pipeEscapes: "gfm-table" })
      expect(parseSpy).toHaveBeenCalledTimes(2)
      expect(gfmSecond).toBe(gfmFirst)
    } finally {
      parseSpy.mockRestore()
    }
  })

  it("scopes cache per ResolveReference identity", () => {
    const parseSpy = vi.spyOn(cellLanguage().parser, "parse")
    const resolverA = () => null
    const resolverB = (label: string) =>
      label.toLowerCase() === "[id]" ? { href: "https://b.example", title: null } : null
    const src = "[ref_scope_probe][id]"
    try {
      const a1 = parseCell(src, { resolveReference: resolverA })
      expect(a1).toEqual([{ type: "text", text: "[ref_scope_probe][id]" }])
      expect(parseSpy).toHaveBeenCalledTimes(1)

      const b1 = parseCell(src, { resolveReference: resolverB })
      expect(b1).toEqual([
        { type: "link", href: "https://b.example", title: null, children: [{ type: "text", text: "ref_scope_probe" }] },
      ])
      expect(parseSpy).toHaveBeenCalledTimes(2)

      // Repeating with resolverA hits resolverA's own WeakMap-scoped LRU.
      const a2 = parseCell(src, { resolveReference: resolverA })
      expect(a2).toBe(a1)
      expect(parseSpy).toHaveBeenCalledTimes(2)
    } finally {
      parseSpy.mockRestore()
    }
  })

  it("skips caching oversized cells without evicting normal cached cells and bounds retained chars", () => {
    const parseSpy = vi.spyOn(cellLanguage().parser, "parse")
    const resolver = () => null
    const small = "**small_cache_survivor**"
    const oversized = "x".repeat(MAX_CACHED_CELL_CHARS + 1)
    try {
      const smallFirst = parseCell(small, { resolveReference: resolver })
      expect(parseSpy).toHaveBeenCalledTimes(1)

      // Oversized cell parses on demand both times and never evicts `small`.
      const big1 = parseCell(oversized, { resolveReference: resolver })
      const big2 = parseCell(oversized, { resolveReference: resolver })
      expect(big2).not.toBe(big1)
      expect(parseSpy).toHaveBeenCalledTimes(3)

      const smallSecond = parseCell(small, { resolveReference: resolver })
      expect(smallSecond).toBe(smallFirst)
      expect(parseSpy).toHaveBeenCalledTimes(3)

      // Character-weighted budget evicts early large-but-cacheable cells well before 1024 entries.
      const chunkLen = MAX_CACHED_CELL_CHARS - 20
      const firstLarge = `first_${"a".repeat(chunkLen)}`
      parseCell(firstLarge, { resolveReference: resolver })
      const callsAfterFirstLarge = parseSpy.mock.calls.length
      for (let i = 0; i < 80; i++) {
        parseCell(`bulk_${i}_${"b".repeat(chunkLen)}`, { resolveReference: resolver })
      }
      const callsBeforeProbe = parseSpy.mock.calls.length
      parseCell(firstLarge, { resolveReference: resolver })
      expect(parseSpy.mock.calls.length).toBe(callsBeforeProbe + 1)
      expect(callsBeforeProbe - callsAfterFirstLarge).toBe(80)
    } finally {
      parseSpy.mockRestore()
    }
  })
})

describe("parseComplexTableBlock char-weighted cache and prototype safety", () => {
  it("caches normal valid tables, skips caching oversized rejections, and rejects prototype tags", () => {
    const parseSpy = vi.spyOn(DOMParser.prototype, "parseFromString")
    const valid = "<table>\n<tbody>\n<tr><td>cache_valid_probe</td></tr>\n</tbody>\n</table>"
    const oversizedReject = `<table>\n<tbody>\n<tr><td onclick="x">${"r".repeat(MAX_CACHED_COMPLEX_TABLE_REJECT_CHARS + 1)}</td></tr>\n</tbody>\n</table>`
    const oversizedValid = `<table>\n<tbody>\n<tr><td>${"v".repeat(MAX_CACHED_COMPLEX_TABLE_CHARS + 1)}</td></tr>\n</tbody>\n</table>`
    const protoTag = "<table>\n<tbody>\n<tr><td><constructor>x</constructor></td></tr>\n</tbody>\n</table>"
    try {
      const m1 = parseComplexTableBlock(valid)
      const m2 = parseComplexTableBlock(valid)
      expect(m1).not.toBeNull()
      expect(m2).toBe(m1)
      expect(parseSpy).toHaveBeenCalledTimes(1)

      // Oversized rejected table is never cached and does not evict `valid`.
      expect(parseComplexTableBlock(oversizedReject)).toBeNull()
      expect(parseComplexTableBlock(oversizedReject)).toBeNull()
      expect(parseSpy).toHaveBeenCalledTimes(3)

      // Oversized valid table is parsed on demand without being cached.
      const big1 = parseComplexTableBlock(oversizedValid)
      const big2 = parseComplexTableBlock(oversizedValid)
      expect(big1).not.toBeNull()
      expect(big2).not.toBe(big1)
      expect(parseSpy).toHaveBeenCalledTimes(5)

      // `valid` is still cached.
      expect(parseComplexTableBlock(valid)).toBe(m1)
      expect(parseSpy).toHaveBeenCalledTimes(5)

      // Prototype property name tags fail closed.
      expect(parseComplexTableBlock(protoTag)).toBeNull()
    } finally {
      parseSpy.mockRestore()
    }
  })
})

describe("TableWidget synchronous mount and Safe Mode budget", () => {
  it("renders <table> synchronously inside toDOM() with zero measureBlockWidget dispatches when within budget", async () => {
    const src = "| A | B |\n|---|---|\n| 1 | 2 |"
    const dispatches: unknown[] = []
    const view = {
      requestMeasure: () => {},
      state: { readOnly: false },
      dispatch: (spec: unknown) => dispatches.push(spec),
    } as unknown as EditorView
    const widget = new TableWidget(src, 0, tableData(src))
    const dom = widget.toDOM(view)
    try {
      // Table must already exist synchronously on frame 1 (no empty 0px placeholder frame).
      expect(dom.querySelector("table")).toBeTruthy()
      expect(dom.querySelectorAll("tbody td")).toHaveLength(2)
      await Promise.resolve()
      await Promise.resolve()
      const measureCalls = dispatches.filter(spec => {
        const effects = (spec as { effects?: unknown })?.effects
        const list = Array.isArray(effects) ? effects : effects ? [effects] : []
        return list.some(e => typeof (e as { is?: unknown }).is === "function"
          && (e as { is: (t: unknown) => boolean }).is(measureBlockWidget))
      })
      expect(measureCalls).toHaveLength(0)
    } finally {
      widget.destroy(dom)
    }
  })

  it("defers offscreen TableWidget rendering when Safe Mode block render budget is exceeded", async () => {
    const prefix = "line\n".repeat(120)
    const tableSrc = "| A | B |\n|---|---|\n| 1 | 2 |"
    const doc = `${prefix}${tableSrc}\n\ntail`
    const tablePos = doc.indexOf(tableSrc)
    const parent = document.createElement("div")
    document.body.appendChild(parent)
    setBlockRenderBudget(5)
    const view = new EditorView({
      state: EditorState.create({ doc, selection: { anchor: 0 }, extensions: [editorExtensions()] }),
      parent,
    })
    try {
      const widget = new TableWidget(tableSrc, tablePos, tableData(tableSrc))
      const dom = widget.toDOM(view)
      expect(dom.querySelector("table")).toBeNull()

      view.dispatch({ selection: { anchor: tablePos } })
      await Promise.resolve()
      await Promise.resolve()
      expect(dom.querySelector("table")).toBeTruthy()
      widget.destroy(dom)
    } finally {
      setBlockRenderBudget(Infinity)
      view.destroy()
      parent.remove()
    }
  })
})

describe("TableWidget delegated hover, tableCellAt, and image attribute order", () => {
  it("attaches one delegated mouseover listener on <table> and ignores ragged missing cells", () => {
    const src = "| a | b |\n|---|---|\n| **only** |"
    const widget = new TableWidget(src, 0, tableData(src))
    const origAdd = Element.prototype.addEventListener
    const hoverListeners: Element[] = []
    Element.prototype.addEventListener = function (
      this: Element,
      type: string,
      listener: EventListenerOrEventListenerObject,
      options?: boolean | AddEventListenerOptions,
    ) {
      if (type === "mouseover") hoverListeners.push(this)
      return origAdd.call(this, type, listener, options)
    }
    let dom: HTMLElement
    try {
      dom = widget.toDOM({ requestMeasure: () => {}, state: { readOnly: false } } as never)
    } finally {
      Element.prototype.addEventListener = origAdd
    }

    try {
      expect(hoverListeners).toHaveLength(1)
      expect(hoverListeners[0].tagName).toBe("TABLE")

      const tds = dom.querySelectorAll("td")
      const missingTd = tds[1] as HTMLElement
      expect(missingTd.classList.contains("omd-table-cell-missing")).toBe(true)

      // Hovering missing ragged cell does not set target.
      missingTd.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }))
      expect(widget.hasRowCol()).toBe(false)

      // Even without the CSS class, owner.cellDataAt(row, col) === null still blocks targeting.
      missingTd.classList.remove("omd-table-cell-missing")
      missingTd.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }))
      expect(widget.hasRowCol()).toBe(false)

      // Hovering a nested element inside a real cell bubbles to <table> and targets that cell.
      const strong = tds[0].querySelector("strong")!
      strong.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }))
      expect(widget.hasRowCol()).toBe(true)
      expect(widget.targetRow).toBe(1)
      expect(widget.targetCol).toBe(0)

      // Hovering a header cell updates target to row 0.
      const th1 = dom.querySelectorAll("thead th")[1]
      th1.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }))
      expect(widget.targetRow).toBe(0)
      expect(widget.targetCol).toBe(1)
    } finally {
      widget.destroy(dom)
    }
  })

  it("looks up cells in O(1) via tableCellAt including ragged missing slots", () => {
    const data = tableData("| a | b |\n|---|---|\n| 1 |")
    expect(tableCellAt(data, 0, 0)?.source).toBe("a")
    expect(tableCellAt(data, 0, 1)?.source).toBe("b")
    expect(tableCellAt(data, 1, 0)?.source).toBe("1")
    expect(tableCellAt(data, 1, 1)).toBeNull()
    expect(tableCellAt(data, -1, 0)).toBeNull()
    expect(tableCellAt(data, 5, 0)).toBeNull()
    expect(tableCellAt(data, 0, 5)).toBeNull()
  })

  it("configures decoding, loading, and onerror before assigning img.src in table cells", () => {
    const proto = HTMLImageElement.prototype
    const desc = Object.getOwnPropertyDescriptor(proto, "src")!
    let decodingAtSrcSet = ""
    let loadingAtSrcSet = ""
    let hasOnErrorAtSrcSet = false
    Object.defineProperty(proto, "src", {
      configurable: true,
      get() { return desc.get!.call(this) },
      set(val: string) {
        decodingAtSrcSet = this.decoding
        loadingAtSrcSet = this.loading
        hasOnErrorAtSrcSet = typeof this.onerror === "function"
        desc.set!.call(this, val)
      },
    })
    try {
      const host = document.createElement("div")
      renderTableCellContent(host, "![alt](pic.png)")
      expect(decodingAtSrcSet).toBe("async")
      expect(loadingAtSrcSet).toBe("lazy")
      expect(hasOnErrorAtSrcSet).toBe(true)
    } finally {
      Object.defineProperty(proto, "src", desc)
    }
  })
})
