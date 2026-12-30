import { describe, expect, it, vi } from "vitest"
import { EditorState } from "@codemirror/state"
import { EditorView } from "@codemirror/view"
import katex from "katex"
import { editorExtensions, setBlockRenderBudget } from "../src/index"
import { liveDecorationCollectStats, livePreviewField } from "../src/decorations/build"
import { measureBlockWidget } from "../src/decorations/widgetMeasure"
import { CodeWidget } from "../src/decorations/widgets/code"
import { MathBlockWidget, InlineMathWidget } from "../src/decorations/widgets/math"
import { ImageWidget } from "../src/decorations/widgets/image"

const tick = (ms = 10) => new Promise(r => setTimeout(r, ms))

async function until(predicate: () => boolean, timeout = 3000) {
  const started = Date.now()
  while (Date.now() - started < timeout) {
    if (predicate()) return
    await tick()
  }
  throw new Error("condition not met in time")
}

// A detached widget gets no real layout: `requestMeasure` is the only view member the
// happy path touches (the block render budget resolves to "unlimited" without state).
const detachedView = () => ({ requestMeasure() {} }) as unknown as EditorView

const bodyOf = (dom: HTMLElement) => dom.querySelector<HTMLElement>(".omd-block-body")!

/**
 * KaTeX is one lazy module per module graph and the cache/singleton live in module state:
 * warm them through the async path so every sync-projection assertion below is
 * deterministic instead of depending on test declaration order.
 */
async function warmKatex() {
  const dom = new MathBlockWidget("$$\nwarmup\n$$", 0).toDOM(detachedView())
  await until(() => bodyOf(dom).dataset.omdRender === "katex")
  dom.remove()
}

describe("math widget sync projection", () => {
  it("InlineMathWidget calls requestMeasure after cold render/catch and reactivates after destroy", async () => {
    vi.resetModules()
    await import("../src/index")
    const freshMath = await import("../src/decorations/widgets/math")
    let measures = 0
    const view = {
      state: EditorState.create({ doc: "$c_0$" }),
      requestMeasure: () => { measures++ },
    } as unknown as EditorView

    // Destroy tile #1 before remounting tile #2 on the same instance (cold KaTeX).
    const okWidget = new freshMath.InlineMathWidget("c_0")
    const dom1 = okWidget.toDOM(view)
    okWidget.destroy(dom1)
    const dom2 = okWidget.toDOM(view)
    document.body.appendChild(dom2)
    await until(() => dom2.querySelector(".katex") !== null)
    expect(measures).toBeGreaterThanOrEqual(1)
    okWidget.destroy(dom2)
    dom2.remove()

    // Cold error path on fresh module calls requestMeasure too.
    vi.resetModules()
    await import("../src/index")
    const freshMath2 = await import("../src/decorations/widgets/math")
    let errMeasures = 0
    const errView = {
      state: EditorState.create({ doc: "$\\badcmd{$" }),
      requestMeasure: () => { errMeasures++ },
    } as unknown as EditorView
    const badWidget = new freshMath2.InlineMathWidget("\\badcmd{")
    const badDom = badWidget.toDOM(errView)
    document.body.appendChild(badDom)
    await until(() => badDom.dataset.omdMathState === "error" && badDom.textContent === "$\\badcmd{$")
    expect(errMeasures).toBe(1)
    badWidget.destroy(badDom)
    badDom.remove()
  })

  it("commits KaTeX HTML during toDOM once the module is warm (no placeholder flash)", async () => {
    await warmKatex()
    const dom = new MathBlockWidget("$$\nx^2\n$$", 0).toDOM(detachedView())
    const body = bodyOf(dom)
    // No await between toDOM and these assertions: the markup must already be there.
    expect(body.dataset.omdRender).toBe("katex")
    expect(body.querySelector(".katex")).toBeTruthy()
    expect(body.querySelector("pre.omd-block-placeholder")).toBeNull()
    dom.remove()
  })

  it("serves repeated tex from the bounded cache instead of re-rendering", async () => {
    await warmKatex()
    const render = vi.spyOn(katex, "renderToString")
    try {
      const first = new MathBlockWidget("$$\ncached^2\n$$", 0).toDOM(detachedView())
      expect(render).toHaveBeenCalledTimes(1)
      const second = new MathBlockWidget("$$\ncached^2\n$$", 0).toDOM(detachedView())
      // A hit in mathHtmlCache short-circuits KaTeX (display and inline keys never collide).
      expect(render).toHaveBeenCalledTimes(1)
      expect(bodyOf(second).querySelector(".katex")).toBeTruthy()
      first.remove()
      second.remove()
    } finally {
      render.mockRestore()
    }
  })

  it("keeps the source placeholder and reports invalid TeX through the error fallback", async () => {
    await warmKatex()
    const src = "$$\\notacommand{$$"
    const dom = new MathBlockWidget(src, 0).toDOM(detachedView())
    const body = bodyOf(dom)
    // A throwing render is never cached: the synchronous attempt falls back to the <pre>.
    expect(body.dataset.omdRender).toBe("placeholder")
    expect(body.querySelector("pre.omd-block-placeholder")?.textContent).toBe(src)

    await until(() => body.classList.contains("omd-block-error"))
    expect(body.dataset.omdRender).toBe("error")
    expect(body.textContent).toContain("\\notacommand")
    expect(body.textContent).toContain(src)              // raw source survives the failure
    expect(body.querySelector("svg.omd-icon")).toBeTruthy()   // triangle-alert icon
    dom.remove()
  })

  it("projects inline math synchronously and degrades invalid tex to $tex$", async () => {
    await warmKatex()
    const ok = new InlineMathWidget("a^2").toDOM(detachedView())
    expect(ok.querySelector(".katex")).toBeTruthy()

    const bad = new InlineMathWidget("\\notacommand{").toDOM(detachedView())
    expect(bad.textContent).toBe("$\\notacommand{$")
    expect(bad.querySelector(".katex")).toBeNull()
  })

  it("InlineMathWidget reactivates on remount and ignores Shift-click / readOnly in ignoreEvent", () => {
    const widget = new InlineMathWidget("x+1")
    const editableView = {
      state: EditorState.create({ doc: "$x+1$" }),
      requestMeasure: () => {},
    } as unknown as EditorView
    const dom1 = widget.toDOM(editableView)
    widget.destroy(dom1)
    const dom2 = widget.toDOM(editableView)
    expect(dom2).not.toBe(dom1)
    // Shift-click must fall through to CM for selection extension.
    expect(widget.ignoreEvent(new MouseEvent("mousedown", { button: 0, shiftKey: true }))).toBe(false)
    expect(widget.ignoreEvent(new MouseEvent("mousedown", { button: 0 }))).toBe(true)
    widget.destroy(dom2)

    const roView = {
      state: EditorState.create({ doc: "$x+1$", extensions: [EditorState.readOnly.of(true)] }),
      requestMeasure: () => {},
    } as unknown as EditorView
    const roDom = widget.toDOM(roView)
    expect(widget.ignoreEvent(new MouseEvent("mousedown", { button: 0 }))).toBe(false)
    widget.destroy(roDom)
  })

  it("completes warm-cache MathBlockWidget and CodeWidget synchronously with zero measureBlockWidget dispatches", async () => {
    await warmKatex()
    const mathDispatches: unknown[] = []
    const mathView = {
      requestMeasure: () => {},
      dispatch: (spec: unknown) => mathDispatches.push(spec),
    } as unknown as EditorView
    // Warm the math cache once, then mount a second instance and verify zero async dispatches.
    const mWarm = new MathBlockWidget("$$\nsync_fast_1\n$$", 0)
    const mWarmDom = mWarm.toDOM(mathView)
    mWarm.destroy(mWarmDom)
    mathDispatches.length = 0

    const mCached = new MathBlockWidget("$$\nsync_fast_1\n$$", 0)
    const mCachedDom = mCached.toDOM(mathView)
    expect(bodyOf(mCachedDom).dataset.omdRender).toBe("katex")
    await tick(30)
    expect(mathDispatches).toHaveLength(0)
    mCached.destroy(mCachedDom)

    // Warm the code cache once, then mount a second instance and verify sync Shiki + zero dispatches.
    const codeSrc = "const syncFastCode = 42"
    const codeDispatches: unknown[] = []
    const codeParent = document.createElement("div")
    document.body.appendChild(codeParent)
    const realView = new EditorView({
      state: EditorState.create({ doc: `\`\`\`js\n${codeSrc}\n\`\`\`` }),
      parent: codeParent,
    })
    const origDispatch = realView.dispatch.bind(realView)
    vi.spyOn(realView, "dispatch").mockImplementation((...args) => {
      codeDispatches.push(...args)
      origDispatch(...args)
    })
    try {
      const cWarm = new CodeWidget({ src: codeSrc, pos: 0, lang: "js", title: "" })
      const cWarmDom = cWarm.toDOM(realView)
      await until(() => (cWarmDom.querySelector(".omd-code-body") as HTMLElement)?.dataset.omdHighlight === "shiki")
      cWarm.destroy(cWarmDom)
      codeDispatches.length = 0

      const cCached = new CodeWidget({ src: codeSrc, pos: 0, lang: "js", title: "" })
      const cCachedDom = cCached.toDOM(realView)
      const cBody = cCachedDom.querySelector(".omd-code-body") as HTMLElement
      expect(cBody.dataset.omdHighlight).toBe("shiki")
      await tick(30)
      const measureCalls = codeDispatches.filter(spec => {
        const effects = (spec as { effects?: unknown })?.effects
        const list = Array.isArray(effects) ? effects : effects ? [effects] : []
        return list.some(e => typeof (e as { is?: unknown }).is === "function"
          && (e as { is: (t: unknown) => boolean }).is(measureBlockWidget))
      })
      expect(measureCalls).toHaveLength(0)
      cCached.destroy(cCachedDom)
    } finally {
      realView.destroy()
      codeParent.remove()
    }
  })

  it("defers uncached MathBlockWidget outside render budget even after KaTeX is loaded", async () => {
    await warmKatex()
    const doc = `${"line\n".repeat(120)}$$\nuncached_far_budget_test\n$$`
    const mathPos = doc.indexOf("$$")
    const parent = document.createElement("div")
    document.body.appendChild(parent)
    setBlockRenderBudget(5)
    const view = new EditorView({
      state: EditorState.create({ doc, selection: { anchor: 0 } }),
      parent,
    })
    const renderSpy = vi.spyOn(katex, "renderToString")
    try {
      const widget = new MathBlockWidget("$$\nuncached_far_budget_test\n$$", mathPos)
      const dom = widget.toDOM(view)
      expect(bodyOf(dom).dataset.omdRender).toBe("placeholder")
      expect(renderSpy).not.toHaveBeenCalled()
      widget.destroy(dom)
    } finally {
      setBlockRenderBudget(Infinity)
      renderSpy.mockRestore()
      view.destroy()
      parent.remove()
    }
  })
})

// —— popup ResizeObserver ownership ——

type PopupHost = HTMLElement & { __omdMathResizeObs?: ResizeObserver }

const DOC = "$$\nx+y\n$$\n\ntail"

function mountLive(doc: string = DOC) {
  const parent = document.createElement("div")
  document.body.appendChild(parent)
  const view = new EditorView({
    state: EditorState.create({
      doc,
      selection: { anchor: doc.length },   // caret outside the block → block is rendered
      extensions: [editorExtensions()],
    }),
    parent,
  })
  return { view, parent }
}

function openPopup(view: EditorView): PopupHost {
  const block = view.dom.querySelector(".omd-math") as HTMLElement
  block.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 }))
  const popup = view.dom.querySelector<PopupHost>(".omd-math-popup")
  expect(popup).toBeTruthy()
  return popup!
}

function mathWidgetOf(view: EditorView) {
  return view.state.field(livePreviewField).specs
    .find(spec => spec.tag === "widget:block:math")?.deco.spec.widget as MathBlockWidget | undefined
}

describe("math popup ResizeObserver lifecycle", () => {
  it("stores the observer on the popup DOM, never on the widget instance", () => {
    const { view, parent } = mountLive()
    const popup = openPopup(view)
    expect(typeof popup.__omdMathResizeObs?.disconnect).toBe("function")
    // The leak came from a widget field retaining the view after a pass-1 DOM swap.
    expect("resizeObs" in (mathWidgetOf(view) as object)).toBe(false)
    view.destroy()
    parent.remove()
  })

  it("disconnects and forgets the observer when the popup closes", () => {
    const { view, parent } = mountLive()
    const popup = openPopup(view)
    const disconnect = vi.spyOn(popup.__omdMathResizeObs!, "disconnect")
    const content = view.dom.querySelector(".omd-math-popup .cm-content") as HTMLElement
    content.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))

    expect(disconnect).toHaveBeenCalledTimes(1)
    expect(popup.__omdMathResizeObs).toBeUndefined()
    expect(view.dom.querySelector(".omd-math-popup")).toBeNull()
    view.destroy()
    parent.remove()
  })

  it("releases the observer when CodeMirror discards the widget DOM", async () => {
    const { view, parent } = mountLive()
    const popup = openPopup(view)
    const disconnect = vi.spyOn(popup.__omdMathResizeObs!, "disconnect")
    view.dispatch({ selection: { anchor: 2 } })   // caret enters the block → widget unloads
    await until(() => disconnect.mock.calls.length > 0)

    expect(popup.__omdMathResizeObs).toBeUndefined()
    expect(popup.isConnected).toBe(false)
    view.destroy()
    parent.remove()
  })

  it("still opens the popup where ResizeObserver is unavailable", () => {
    vi.stubGlobal("ResizeObserver", undefined)
    try {
      const { view, parent } = mountLive()
      const popup = openPopup(view)
      expect(popup.__omdMathResizeObs).toBeUndefined()
      expect(popup.querySelector(".omd-math-editor")).toBeTruthy()
      view.destroy()
      parent.remove()
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

// —— image decode / height-map feedback ——

describe("ImageWidget measure feedback", () => {
  const fakeView = (requestMeasure: () => void) => ({
    state: { facet: () => (src: string) => `broken:${src}` },
    requestMeasure,
  }) as unknown as EditorView

  it("decodes asynchronously and re-measures only for connected images", () => {
    let measures = 0
    const wrap = new ImageWidget({ src: "a.png", alt: "alt", title: null, size: null, align: null }, "/a.png")
      .toDOM(fakeView(() => { measures++ }))
    const img = wrap.querySelector("img.omd-image") as HTMLImageElement
    expect(img.decoding).toBe("async")

    // Detached nodes must not poke a layout they are not part of.
    ;(img.onload as ((e: Event) => void) | null)?.(new Event("load"))
    expect(measures).toBe(0)

    document.body.appendChild(wrap)
    ;(img.onload as ((e: Event) => void) | null)?.(new Event("load"))
    expect(measures).toBe(1)
    wrap.remove()
  })

  it("replaces a broken image inside its stable wrapper and re-measures at the swap site", () => {
    let measures = 0
    const parent = document.createElement("div")
    document.body.appendChild(parent)
    const detached = new ImageWidget({ src: "missing.png", alt: "alt", title: null, size: null, align: null }, "/missing.png")
      .toDOM(fakeView(() => { measures++ }))
    const detachedImg = detached.querySelector("img.omd-image") as HTMLImageElement

    // Detached error: ignored without mutating or requesting a measure.
    ;(detachedImg.onerror as ((e: Event) => void) | null)?.(new Event("error"))
    expect(measures).toBe(0)

    const attached = new ImageWidget({ src: "missing.png", alt: "alt", title: null, size: null, align: null }, "/missing.png")
      .toDOM(fakeView(() => { measures++ }))
    const attachedImg = attached.querySelector("img.omd-image") as HTMLImageElement
    parent.appendChild(attached)
    ;(attachedImg.onerror as ((e: Event) => void) | null)?.(new Event("error"))

    expect(attached.isConnected).toBe(true)
    const span = attached.querySelector(".omd-image-broken") as HTMLElement
    expect(span).toBeTruthy()
    expect(span.textContent).toBe("broken:missing.png")
    expect(measures).toBe(1)
    parent.remove()
  })
})

describe("BlockWidget async measure lifecycle", () => {
  it("calls requestMeasure on cold async MathBlockWidget completion with zero dispatches or spec rebuilds", async () => {
    vi.resetModules()
    await import("../src/index")
    const freshBuild = await import("../src/decorations/build")
    const freshMath = await import("../src/decorations/widgets/math")

    const parent = document.createElement("div")
    document.body.appendChild(parent)
    const view = new EditorView({
      state: EditorState.create({
        doc: "$$\nx+1\n$$\n\ntail",
        selection: { anchor: 15 },
      }),
      parent,
    })
    const measureSpy = vi.spyOn(view, "requestMeasure")
    const dispatchSpy = vi.spyOn(view, "dispatch")
    freshBuild.liveDecorationCollectStats.reset()
    try {
      const widget = new freshMath.MathBlockWidget("$$\ncold_async_check\n$$", 0)
      const dom = widget.toDOM(view)
      parent.appendChild(dom)
      await until(() => bodyOf(dom).dataset.omdRender === "katex")
      expect(measureSpy).toHaveBeenCalled()
      expect(dispatchSpy).not.toHaveBeenCalled()
      expect(freshBuild.liveDecorationCollectStats.calls).toBe(0)
      widget.destroy(dom)
      dom.remove()
    } finally {
      view.destroy()
      parent.remove()
    }
  })

  it("calls requestMeasure on async MermaidWidget completion and theme re-render with zero dispatches or spec rebuilds", async () => {
    vi.resetModules()
    const mockRender = vi.fn(async (id: string, src: string) => ({
      svg: `<svg id="${id}" class="omd-mermaid-svg" viewBox="0 0 200 100"><text>${src}</text></svg>`,
    }))
    vi.doMock("mermaid", () => ({
      default: { initialize: vi.fn(), render: mockRender },
    }))
    await import("../src/index")
    const freshBuild = await import("../src/decorations/build")
    const freshMermaid = await import("../src/decorations/widgets/mermaid")

    const parent = document.createElement("div")
    document.body.appendChild(parent)
    const view = new EditorView({
      state: EditorState.create({
        doc: "```mermaid\ngraph TD; A-->B\n```\n\ntail",
        selection: { anchor: 34 },
      }),
      parent,
    })
    const measureSpy = vi.spyOn(view, "requestMeasure")
    const dispatchSpy = vi.spyOn(view, "dispatch")
    freshBuild.liveDecorationCollectStats.reset()
    try {
      const widget = new freshMermaid.MermaidWidget("graph TD; A-->B", 0)
      const dom = widget.toDOM(view)
      parent.appendChild(dom)
      await until(() => bodyOf(dom).dataset.omdRender === "svg")
      const measuresAfterInitial = measureSpy.mock.calls.length
      expect(measuresAfterInitial).toBeGreaterThanOrEqual(1)
      expect(dispatchSpy).not.toHaveBeenCalled()
      expect(freshBuild.liveDecorationCollectStats.calls).toBe(0)

      document.documentElement.dataset.theme = "dark"
      await until(() => mockRender.mock.calls.length >= 2)
      await tick(20)
      expect(measureSpy.mock.calls.length).toBeGreaterThan(measuresAfterInitial)
      expect(dispatchSpy).not.toHaveBeenCalled()
      expect(freshBuild.liveDecorationCollectStats.calls).toBe(0)

      widget.destroy(dom)
      dom.remove()
    } finally {
      document.documentElement.removeAttribute("data-theme")
      vi.doUnmock("mermaid")
      view.destroy()
      parent.remove()
    }
  })

  it("never stamps data-omd-render or poisons mathHeightCache when a cold MathBlockWidget tile is retired before KaTeX settles", async () => {
    vi.resetModules()
    let releaseCss!: () => void
    const cssGate = new Promise<Record<string, never>>(resolve => {
      releaseCss = () => resolve({})
    })
    vi.doMock("katex/dist/katex.min.css", () => cssGate)
    await import("../src/index")
    const freshMath = await import("../src/decorations/widgets/math")
    const freshService = await import("../src/math/service")

    const pendingReads: Array<() => void> = []
    const view = {
      requestMeasure(req?: { read?: () => void }) {
        if (req?.read) pendingReads.push(req.read)
      },
    } as unknown as EditorView

    const tex = "stale_tile_poison_guard"
    const coldEstimate = freshService.estimateMathBlockHeightPx(tex)
    const widget = new freshMath.MathBlockWidget(`$$\n${tex}\n$$`, 0)
    const dom1 = widget.toDOM(view)
    document.body.appendChild(dom1)
    vi.spyOn(dom1, "getBoundingClientRect").mockReturnValue({
      height: 222, width: 400, top: 0, left: 0, right: 400, bottom: 222, x: 0, y: 0, toJSON: () => ({}),
    } as DOMRect)

    // Let renderInto() enter loadKatexForDom() before retiring tile #1.
    await Promise.resolve()
    await Promise.resolve()
    widget.destroy(dom1)
    releaseCss()
    try {
      await tick(40)
      for (const read of pendingReads.splice(0)) read()
      expect(bodyOf(dom1).dataset.omdRender).toBe("placeholder")
      expect(bodyOf(dom1).querySelector(".katex")).toBeNull()
      expect(freshService.estimateMathBlockHeightPx(tex)).toBe(coldEstimate)
    } finally {
      dom1.remove()
      vi.doUnmock("katex/dist/katex.min.css")
    }
  })

  it("routes popup edits and edit-button clicks through the live MathBlockWidget owner after pass-1 updateDOM reuse", async () => {
    const parent = document.createElement("div")
    document.body.appendChild(parent)
    const initialDoc = "$$\na+b\n$$\n\ntail"
    const view = new EditorView({
      state: EditorState.create({
        doc: initialDoc,
        selection: { anchor: initialDoc.length },
        extensions: [editorExtensions()],
      }),
      parent,
    })
    try {
      const wrap = view.dom.querySelector(".omd-math") as HTMLElement
      expect(wrap).toBeTruthy()
      const firstWidget = mathWidgetOf(view)
      expect(firstWidget).toBeTruthy()

      // External doc edit triggers pass-1 updateDOM reuse with a brand-new MathBlockWidget instance.
      view.dispatch({ changes: { from: 3, to: 6, insert: "c+d" } })
      const secondWidget = mathWidgetOf(view)
      expect(secondWidget).toBeTruthy()
      expect(secondWidget).not.toBe(firstWidget)
      expect(view.dom.querySelector(".omd-math")).toBe(wrap)

      // Clicking the reused wrap opens the popup using the live widget's doc content ("c+d").
      wrap.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 }))
      const innerContent = view.dom.querySelector(".omd-math-popup .cm-content") as HTMLElement
      const inner = EditorView.findFromDOM(innerContent)!
      expect(inner.state.doc.toString()).toBe("c+d")

      // Typing rotates widget instances again; subsequent edits must keep writing cleanly via live owner.
      inner.dispatch({ changes: { from: 0, to: inner.state.doc.length, insert: "e+f" } })
      inner.dispatch({ changes: { from: 0, to: inner.state.doc.length, insert: "g+h" } })
      expect(view.state.doc.toString()).toBe("$$\ng+h\n$$\n\ntail")

      // Closing popup and clicking the edit button (`</>`) on the reused wrap enters source at block start.
      innerContent.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))
      const editBtn = wrap.querySelector(".omd-block-edit") as HTMLButtonElement
      editBtn.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 }))
      expect(view.state.selection.main.anchor).toBe(0)
    } finally {
      view.destroy()
      parent.remove()
    }
  })
})
