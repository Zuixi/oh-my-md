import { describe, expect, it, vi, beforeEach } from "vitest"
import { EditorState } from "@codemirror/state"
import { EditorView } from "@codemirror/view"
import { makeState } from "./helpers"

const tick = (ms = 10) => new Promise(r => setTimeout(r, ms))

async function until(predicate: () => boolean, timeout = 3000) {
  const started = Date.now()
  while (Date.now() - started < timeout) {
    if (predicate()) return
    await tick()
  }
  throw new Error("condition not met in time")
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

describe("math/service height estimation & non-promoting cache", () => {
  beforeEach(() => {
    vi.resetModules()
  })

  it("scales cold estimates by visual rows (\\\\ and \\n) with a minimum of MATH_BLOCK_ESTIMATE_PX", async () => {
    const {
      MATH_BLOCK_ESTIMATE_PX,
      estimateMathBlockHeightPx,
    } = await import("../src/math/service")

    expect(estimateMathBlockHeightPx("")).toBe(MATH_BLOCK_ESTIMATE_PX)
    expect(estimateMathBlockHeightPx("E = mc^2")).toBe(MATH_BLOCK_ESTIMATE_PX)

    const twoRows = estimateMathBlockHeightPx("a = 1 \\\\ b = 2")
    const threeRows = estimateMathBlockHeightPx("a = 1 \\\\ b = 2 \\\\ c = 3")
    const fourLines = estimateMathBlockHeightPx("\\begin{aligned}\na &= 1 \\\\\nb &= 2\n\\end{aligned}")

    expect(twoRows).toBeGreaterThan(MATH_BLOCK_ESTIMATE_PX)
    expect(threeRows).toBeGreaterThan(twoRows)
    expect(fourLines).toBeGreaterThan(threeRows)
  })

  it("caches recorded heights and reads via non-promoting peek (never mutating LRU order)", async () => {
    const {
      MATH_BLOCK_ESTIMATE_PX,
      MATH_HEIGHT_CACHE_MAX_ENTRIES,
      estimateMathBlockHeightPx,
      recordMathBlockHeight,
    } = await import("../src/math/service")

    recordMathBlockHeight("bad-zero", 0)
    recordMathBlockHeight("bad-neg", -10)
    recordMathBlockHeight("bad-nan", Number.NaN)
    expect(estimateMathBlockHeightPx("bad-zero")).toBe(MATH_BLOCK_ESTIMATE_PX)
    expect(estimateMathBlockHeightPx("bad-neg")).toBe(MATH_BLOCK_ESTIMATE_PX)
    expect(estimateMathBlockHeightPx("bad-nan")).toBe(MATH_BLOCK_ESTIMATE_PX)

    for (let i = 0; i < MATH_HEIGHT_CACHE_MAX_ENTRIES; i++) {
      recordMathBlockHeight(`h_${i}`, 100 + i)
    }

    // Reading h_0 via estimateMathBlockHeightPx must peek without promoting h_0.
    expect(estimateMathBlockHeightPx("h_0")).toBe(100)
    expect(estimateMathBlockHeightPx("h_1")).toBe(101)

    // Inserting one more entry must evict h_0 (the untouched oldest), keeping h_1.
    recordMathBlockHeight("h_extra", 999)
    expect(estimateMathBlockHeightPx("h_0")).toBe(MATH_BLOCK_ESTIMATE_PX)
    expect(estimateMathBlockHeightPx("h_1")).toBe(101)
    expect(estimateMathBlockHeightPx("h_extra")).toBe(999)
  })
})

describe("math/service lazy KaTeX CSS & batched inline flush", () => {
  beforeEach(() => {
    vi.resetModules()
    vi.restoreAllMocks()
  })

  it("ensureKatexCss is single-flight and resets on failure for retry", async () => {
    let attempts = 0
    vi.doMock("katex/dist/katex.min.css", () => {
      attempts++
      return Promise.reject(new Error("css network fail"))
    })

    const { ensureKatexCss } = await import("../src/math/service")
    await expect(ensureKatexCss()).rejects.toThrow()
    expect(attempts).toBe(1)

    // Re-mock CSS import to succeed on retry (proving katexCssPromise was reset on failure).
    vi.doMock("katex/dist/katex.min.css", () => {
      attempts++
      return {}
    })
    await Promise.all([ensureKatexCss(), ensureKatexCss()])
    expect(attempts).toBe(2)
  })

  it("cold InlineMathWidget renders $tex$ pending placeholder, waits for loadKatexForDom (including CSS), and batches requestMeasure once per view", async () => {
    const cssGate = deferred<Record<string, never>>()
    vi.doMock("katex/dist/katex.min.css", () => cssGate.promise)

    await import("../src/index")
    const { InlineMathWidget } = await import("../src/decorations/widgets/math")

    let measuresViewA = 0
    let measuresViewB = 0
    const viewA = {
      state: EditorState.create({ doc: "$a$ $b$ $c$" }),
      requestMeasure: () => { measuresViewA++ },
    } as unknown as EditorView
    const viewB = {
      state: EditorState.create({ doc: "$d$" }),
      requestMeasure: () => { measuresViewB++ },
    } as unknown as EditorView

    const domA1 = new InlineMathWidget("a").toDOM(viewA)
    const domA2 = new InlineMathWidget("b").toDOM(viewA)
    const domA3 = new InlineMathWidget("\\badcmd{").toDOM(viewA)
    const domB1 = new InlineMathWidget("d").toDOM(viewB)
    document.body.append(domA1, domA2, domA3, domB1)

    try {
      // Before CSS resolves: non-empty $tex$ placeholders with pending marker, zero .katex DOM.
      expect(domA1.textContent).toBe("$a$")
      expect(domA1.dataset.omdMathState).toBe("pending")
      expect(domA1.querySelector(".katex")).toBeNull()
      expect(domA2.textContent).toBe("$b$")
      expect(domA3.textContent).toBe("$\\badcmd{$")
      expect(domB1.textContent).toBe("$d$")
      expect(measuresViewA).toBe(0)
      expect(measuresViewB).toBe(0)

      // Release CSS gate so loadKatexForDom resolves and flushes all pending widgets.
      cssGate.resolve({})
      await until(() =>
        domA1.dataset.omdMathState === "rendered"
        && domA2.dataset.omdMathState === "rendered"
        && domA3.dataset.omdMathState === "error"
        && domB1.dataset.omdMathState === "rendered",
      )

      expect(domA1.querySelector(".katex")).toBeTruthy()
      expect(domA2.querySelector(".katex")).toBeTruthy()
      expect(domA3.textContent).toBe("$\\badcmd{$")
      expect(domB1.querySelector(".katex")).toBeTruthy()
      // Batched: 3 widgets on viewA trigger exactly 1 requestMeasure!
      expect(measuresViewA).toBe(1)
      expect(measuresViewB).toBe(1)
    } finally {
      domA1.remove()
      domA2.remove()
      domA3.remove()
      domB1.remove()
      vi.doUnmock("katex/dist/katex.min.css")
    }
  })
})

describe("math/service shared cache & popup preview", () => {
  beforeEach(() => {
    vi.resetModules()
    vi.restoreAllMocks()
  })

  it("valid popup preview populates canonical cache hit synchronously by MathBlockWidget and exportRichHtml, while syntax errors stay uncached", async () => {
    vi.doMock("katex/dist/katex.min.css?raw", () => ({ default: "" }))
    const katex = (await import("katex")).default
    const { editorExtensions } = await import("../src/index")
    const { MathBlockWidget } = await import("../src/decorations/widgets/math")
    const { exportRichHtml } = await import("../src/export/html")
    const { loadKatexForDom } = await import("../src/math/service")

    await loadKatexForDom()
    const renderSpy = vi.spyOn(katex, "renderToString")

    const parent = document.createElement("div")
    document.body.appendChild(parent)
    const doc = "$$\nx_0\n$$\n\ntail"
    const view = new EditorView({
      state: EditorState.create({
        doc,
        selection: { anchor: doc.length },
        extensions: [editorExtensions()],
      }),
      parent,
    })

    try {
      const wrap = view.dom.querySelector(".omd-math") as HTMLElement
      expect(wrap).toBeTruthy()
      wrap.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 }))
      const innerContent = view.dom.querySelector(".omd-math-popup .cm-content") as HTMLElement
      const inner = EditorView.findFromDOM(innerContent)!
      expect(inner).toBeTruthy()

      // Valid edit in popup -> updates outer doc -> schedulePreview renders and caches "B:alpha_popup + beta".
      renderSpy.mockClear()
      inner.dispatch({ changes: { from: 0, to: inner.state.doc.length, insert: "\\alpha_{popup} + \\beta" } })
      await until(() =>
        (wrap.querySelector(".omd-block-body") as HTMLElement)?.textContent?.includes("α") === true
        || renderSpy.mock.calls.length > 0,
      )
      await tick(50)

      // Remounting a MathBlockWidget with the same formula hits the cache synchronously (0 renderToString calls).
      renderSpy.mockClear()
      const remounted = new MathBlockWidget("$$\n\\alpha_{popup} + \\beta\n$$", 0).toDOM({ requestMeasure() {} } as unknown as EditorView)
      expect((remounted.querySelector(".omd-block-body") as HTMLElement).dataset.omdRender).toBe("katex")
      expect(renderSpy).not.toHaveBeenCalled()
      remounted.remove()

      // exportRichHtml also hits the same canonical cache at 0 ms (0 renderToString calls).
      const exported = await exportRichHtml(makeState("$$\n\\alpha_{popup} + \\beta\n$$"))
      expect(exported).toMatch(/katex/)
      expect(renderSpy).not.toHaveBeenCalled()

      // Invalid edit in popup falls back to throwOnError: false UNCACHED.
      renderSpy.mockClear()
      inner.dispatch({ changes: { from: 0, to: inner.state.doc.length, insert: "\\badcmd{" } })
      await until(() => renderSpy.mock.calls.some(call => call[0] === "\\badcmd{" && call[1]?.throwOnError === false))

      // Subsequent export of that invalid formula must NOT reuse the popup's error HTML.
      renderSpy.mockClear()
      const exportedInvalid = await exportRichHtml(makeState("$$\n\\badcmd{\n$$"))
      expect(exportedInvalid).toContain("<code>$$\\badcmd{$$</code>")
      expect(renderSpy).toHaveBeenCalledWith("\\badcmd{", expect.objectContaining({ throwOnError: true }))
    } finally {
      view.destroy()
      parent.remove()
    }
  })

  it("popup EditorView mounts and focuses synchronously before lazy stex resolves, then reconfigures cleanly (and skips if closed early)", async () => {
    const stexGate = deferred<{ stex: unknown }>()
    vi.doMock("@codemirror/legacy-modes/mode/stex", () => stexGate.promise)

    const { language } = await import("@codemirror/language")
    const { editorExtensions } = await import("../src/index")
    const doc = "$$\nx+y\n$$\n\ntail"
    const parent = document.createElement("div")
    document.body.appendChild(parent)
    const view = new EditorView({
      state: EditorState.create({
        doc,
        selection: { anchor: doc.length },
        extensions: [editorExtensions()],
      }),
      parent,
    })

    try {
      // 1. Open popup while stex import is still pending: inner EditorView mounts & focuses synchronously.
      const wrap = view.dom.querySelector(".omd-math") as HTMLElement
      wrap.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 }))
      const popup = view.dom.querySelector(".omd-math-popup") as HTMLElement
      expect(popup).toBeTruthy()
      const innerContent = popup.querySelector(".cm-content") as HTMLElement
      const inner = EditorView.findFromDOM(innerContent)!
      expect(inner).toBeTruthy()
      expect(inner.hasFocus).toBe(true)
      expect(inner.state.facet(language)).toBeNull()

      // Immediate edit works before stex resolves.
      inner.dispatch({ changes: { from: inner.state.doc.length, insert: "+z" } })
      expect(view.state.doc.toString()).toContain("x+y+z")

      // Close popup BEFORE stex resolves.
      innerContent.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))
      expect(view.dom.querySelector(".omd-math-popup")).toBeNull()
      const dispatchSpy = vi.spyOn(inner, "dispatch")

      // Resolve stex AFTER close: must NOT dispatch onto the closed inner view.
      const realStex = await vi.importActual<typeof import("@codemirror/legacy-modes/mode/stex")>(
        "@codemirror/legacy-modes/mode/stex",
      )
      stexGate.resolve({ stex: realStex.stex })
      await tick(20)
      expect(dispatchSpy).not.toHaveBeenCalled()

      // 2. Open a new popup now that stex is resolved -> reconfigures Compartment with StreamLanguage(stex).
      const wrap2 = view.dom.querySelector(".omd-math") as HTMLElement
      wrap2.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 }))
      const inner2Content = view.dom.querySelector(".omd-math-popup .cm-content") as HTMLElement
      const inner2 = EditorView.findFromDOM(inner2Content)!
      expect(inner2.hasFocus).toBe(true)
      await until(() => inner2.state.facet(language) !== null)
      // Verify stex tokenization actually applies after compartment reconfiguration.
      inner2.dispatch({ changes: { from: 0, to: inner2.state.doc.length, insert: "\\frac{a}{b}" } })
      await until(() => inner2Content.querySelector("span") !== null)
    } finally {
      view.destroy()
      parent.remove()
      vi.doUnmock("@codemirror/legacy-modes/mode/stex")
    }
  })

  it("MathBlockWidget records measured height and updates estimatedHeight for remounts", async () => {
    await import("../src/index")
    const { MathBlockWidget } = await import("../src/decorations/widgets/math")
    const { estimateMathBlockHeightPx, loadKatexForDom } = await import("../src/math/service")
    await loadKatexForDom()

    const src = "$$\n\\begin{aligned}\na &= 1 \\\\\nb &= 2\n\\end{aligned}\n$$"
    const tex = "\\begin{aligned}\na &= 1 \\\\\nb &= 2\n\\end{aligned}"
    const widget = new MathBlockWidget(src, 0)
    const coldEstimate = widget.estimatedHeight
    expect(coldEstimate).toBe(estimateMathBlockHeightPx(tex))

    // Render and simulate layout height on the mounted wrap.
    const view = { requestMeasure() {} } as unknown as EditorView
    const dom = widget.toDOM(view)
    document.body.appendChild(dom)
    try {
      vi.spyOn(dom, "getBoundingClientRect").mockReturnValue({
        height: 164,
        width: 400,
        top: 0,
        left: 0,
        right: 400,
        bottom: 164,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      } as DOMRect)

      // Trigger updateDOM / schedulePreview so layout capture runs after render.
      widget.updateDOM(dom, view, widget)
      await until(() => new MathBlockWidget(src, 0).estimatedHeight === 164)
      expect(new MathBlockWidget(src, 0).estimatedHeight).toBe(164)
    } finally {
      widget.destroy(dom)
      dom.remove()
    }
  })
})
