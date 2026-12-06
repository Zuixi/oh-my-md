import { describe, expect, it, vi } from "vitest"
import { EditorState } from "@codemirror/state"
import { EditorView } from "@codemirror/view"
import { MathBlockWidget, mathEditorTexOf, mathTexOf, rebuildMathSrc } from "../src/decorations/widgets/math"
import { applyBlockEmbed } from "../src/decorations/blockWidget"
import { mountedBlockWidgets } from "../src/decorations/blockSelectionOverlay"

// MathBlockWidget's base imports the live decoration field, which is irrelevant to these tests.
vi.mock("../src/decorations/build", () => ({
  livePreviewField: {},
}))

const tick = (ms = 150) => new Promise(r => setTimeout(r, ms))

describe("math source helpers", () => {
  it("extracts tex from single-line and multi-line blocks", () => {
    expect(mathTexOf("$$x+y$$")).toBe("x+y")
    expect(mathTexOf("$$\na = b\n$$")).toBe("a = b")
    expect(mathTexOf("$$ x $$")).toBe("x")
  })

  it("rebuilds preserving the original delimiter shape", () => {
    expect(rebuildMathSrc("$$a$$", "b+c")).toBe("$$b+c$$")
    expect(rebuildMathSrc("$$\na\n$$", "b\nc")).toBe("$$\nb\nc\n$$")
    // 单行形态收到多行草稿时保留单行包裹（Lezer 仍解析为 MathBlock）
    expect(rebuildMathSrc("$$a$$", "b\nc")).toBe("$$b\nc$$")
  })

  it("mathEditorTexOf is the exact inverse of rebuildMathSrc (editor round-trip)", () => {
    // Tab/缩进产生的前后空白必须往返一致：mathTexOf 的 trim 会吞掉它们，
    // 同步路径用它会把内层刚输入的内容回滚（Tab 插入首例）。
    for (const tex of ["x+y", "  x+y", "x+y  ", "\\frac{a}{b} % c", "a\n b"]) {
      expect(mathEditorTexOf(rebuildMathSrc("$$\nx\n$$", tex))).toBe(tex)
      expect(mathEditorTexOf(rebuildMathSrc("$$x$$", tex))).toBe(tex)
      expect(mathEditorTexOf(rebuildMathSrc("$$\n> x\n> $$", tex))).toBe(tex)
      expect(mathEditorTexOf(rebuildMathSrc("> $$\n> x\n> $$", tex))).toBe(tex)
      expect(mathEditorTexOf(rebuildMathSrc("> > $$\n> > x\n> > $$", tex))).toBe(tex)
    }
    expect(mathEditorTexOf("$$ x $$")).toBe(" x ")   // 单行围栏内空白原样保留
  })

  it("strips and restores blockquote prefixes for multi-line math in quotes", () => {
    const quoted = "> $$\n> \\int_0^1 x dx\n> = \\frac{1}{2}\n> $$"
    expect(mathTexOf(quoted)).toBe("\\int_0^1 x dx\n= \\frac{1}{2}")
    expect(mathEditorTexOf(quoted)).toBe("\\int_0^1 x dx\n= \\frac{1}{2}")
    expect(rebuildMathSrc(quoted, "a + b\nc + d")).toBe("> $$\n> a + b\n> c + d\n> $$")
  })
})

describe("MathBlockWidget widget-reuse contract", () => {
  // CM findWidget pass 0 reuses tiles whose compare/eq succeeds WITHOUT calling
  // updateDOM; updateDOM only runs in pass 1 for widgets whose eq FAILED. So eq
  // must return false whenever src changed, otherwise the KaTeX preview would
  // never re-render during per-keystroke write-back.
  it("eq compares src and embed", () => {
    const a = new MathBlockWidget("$$a$$", 0)
    expect(a.eq(new MathBlockWidget("$$a$$", 7))).toBe(true)   // pos 不参与
    expect(a.eq(new MathBlockWidget("$$totally different$$", 0))).toBe(false)
    const nested = new MathBlockWidget("$$a$$", 0, { quoteDepth: 1, listDepth: 0, quoteInList: false })
    expect(a.eq(nested)).toBe(false)
  })

  it("eq never matches across widget types", () => {
    const a = new MathBlockWidget("$$a$$", 0)
    const duck = { src: "$$a$$", embed: a.embed } as unknown as MathBlockWidget
    expect(a.eq(duck)).toBe(false)
  })

  it("updateDOM syncs the inner editor even while focused and re-renders the preview", async () => {
    const w = new MathBlockWidget("$$\nnew\n$$", 0)
    const wrap = document.createElement("div")
    wrap.className = "omd-block omd-math"
    const body = document.createElement("div")
    body.className = "omd-block-body"
    const popup = document.createElement("div")
    popup.className = "omd-math-popup"
    const host = document.createElement("div")
    host.className = "omd-math-editor"
    popup.appendChild(host)
    wrap.appendChild(body)
    wrap.appendChild(popup)
    document.body.appendChild(wrap)
    const inner = new EditorView({ parent: host, state: EditorState.create({ doc: "stale" }) })
    ;(popup as typeof popup & { __omdMathPopupView?: EditorView }).__omdMathPopupView = inner
    inner.focus()   // 焦点在编辑器内也必须同步（Undo/Redo、外部编辑场景）

    const view = { requestMeasure: () => {} } as unknown as EditorView
    expect(w.updateDOM(wrap, view, w)).toBe(true)
    expect(inner.state.doc.toString()).toBe("new")

    await tick()   // rAF + async KaTeX render
    expect(body.querySelector("annotation")?.textContent).toBe("new")
    wrap.remove()
    inner.destroy()
  })

  // 旧实例建的 DOM 被 pass-1 复用：src 相同但嵌入位置变了（深度/在不在列表里），
  // eq 失败进入 updateDOM —— 嵌入类与 --omd-list-depth 必须跟着新实例走。
  it("re-synchronizes embed state when updateDOM reuses the DOM", async () => {
    const wrap = document.createElement("div")
    wrap.className = "omd-block omd-math"
    applyBlockEmbed(wrap, { quoteDepth: 1, listDepth: 1, quoteInList: false })
    const body = document.createElement("div")
    body.className = "omd-block-body"
    wrap.appendChild(body)
    document.body.appendChild(wrap)
    const view = { requestMeasure: () => {} } as unknown as EditorView

    const deeper = new MathBlockWidget("$$a$$", 0, { quoteDepth: 0, listDepth: 5, quoteInList: false })
    expect(deeper.updateDOM(wrap, view, deeper)).toBe(true)
    expect(wrap.classList.contains("omd-li")).toBe(true)
    expect(wrap.classList.contains("omd-blockquote")).toBe(false)
    expect(wrap.classList.contains("omd-blockquote-1")).toBe(false)
    expect(wrap.style.getPropertyValue("--omd-list-depth")).toBe("5")
    expect(wrap.querySelector(".omd-block-body")).toBe(body)   // DOM 仍复用

    const quoteInList = new MathBlockWidget("$$a$$", 0, { quoteDepth: 1, listDepth: 2, quoteInList: true })
    expect(quoteInList.updateDOM(wrap, view, deeper)).toBe(true)
    expect(wrap.classList.contains("omd-li")).toBe(false)
    expect(wrap.classList.contains("omd-quote-in-li")).toBe(true)
    expect(wrap.classList.contains("omd-blockquote-1")).toBe(true)

    const outside = new MathBlockWidget("$$a$$", 0, { quoteDepth: 0, listDepth: 0, quoteInList: false })
    expect(outside.updateDOM(wrap, view, quoteInList)).toBe(true)
    expect(wrap.classList.contains("omd-quote-in-li")).toBe(false)
    expect(wrap.classList.contains("omd-blockquote-1")).toBe(false)
    expect(wrap.style.getPropertyValue("--omd-list-depth")).toBe("")

    await tick()
    wrap.remove()
  })

  it("rotates liveWraps and currentDom in updateDOM and cancels pending rAF on destroy", () => {
    const cancelSpy = vi.spyOn(globalThis, "cancelAnimationFrame")
    const fakeView = { requestMeasure: () => {} } as unknown as EditorView
    const w1 = new MathBlockWidget("$$a$$", 0)
    const dom = w1.toDOM(fakeView)
    document.body.appendChild(dom)
    try {
      const w2 = new MathBlockWidget("$$b$$", 0)
      expect(w2.updateDOM(dom, fakeView, w1)).toBe(true)
      expect(w2.isActive(dom)).toBe(true)

      // Mounted widget lookup for w2 must resolve dom (not only w1).
      const lookupView = {
        state: {
          field: () => ({
            specs: [{ from: 0, to: 5, tag: "widget:block:math", deco: { spec: { widget: w2 } } }],
          }),
        },
      } as unknown as EditorView
      expect(mountedBlockWidgets(lookupView).map(m => m.dom)).toEqual([dom])

      // Also verify w1 is no longer registered in liveWraps.
      const staleLookup = {
        state: {
          field: () => ({
            specs: [{ from: 0, to: 5, tag: "widget:block:math", deco: { spec: { widget: w1 } } }],
          }),
        },
      } as unknown as EditorView
      expect(mountedBlockWidgets(staleLookup)).toEqual([])

      w2.destroy(dom)
      expect(cancelSpy).toHaveBeenCalled()
    } finally {
      dom.remove()
      cancelSpy.mockRestore()
    }
  })
})
