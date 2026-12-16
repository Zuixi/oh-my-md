// @vitest-environment happy-dom
import { EditorState, Text } from "@codemirror/state"
import { EditorView } from "@codemirror/view"
import { beforeEach, describe, expect, it, vi } from "vitest"

const mockInitialize = vi.fn()
const mockRender = vi.fn()

vi.mock("mermaid", () => ({
  default: {
    initialize: mockInitialize,
    render: mockRender,
  },
}))

// Prime decorations/build before widgets/* to respect blockWidget <-> blockSelectionOverlay load order.
await import("../src/decorations/build")
const { editorExtensions } = await import("../src/index")
const { createMermaidWarmupPlugin } = await import("../src/decorations/mermaidWarmup")
const { clearMermaidSvgCacheForTest, MermaidWidget } = await import("../src/decorations/widgets/mermaid")
const { setBlockRenderBudget } = await import("../src/decorations/renderBudget")
const { setMermaidFontKey, setMermaidPersistentCache } = await import("../src/mermaid/renderer")

describe("MermaidWidget scheduling, priority, and budget isolation", () => {
  beforeEach(() => {
    setMermaidPersistentCache(null)
    setMermaidFontKey("")
    clearMermaidSvgCacheForTest()
    mockInitialize.mockReset()
    mockRender.mockReset().mockImplementation(async (id: string, src: string) => ({
      svg: `<svg id="${id}" class="omd-mermaid-svg" viewBox="0 0 400 200"><text>${src}</text></svg>`,
    }))
    document.documentElement.removeAttribute("data-theme")
    setBlockRenderBudget(Infinity)
  })

  it("isolates mermaidWarmupPlugin when replacing a non-Mermaid fence with a Mermaid fence (same block count)", () => {
    const onWarmup = vi.fn()
    const parent = document.createElement("div")
    document.body.appendChild(parent)
    const doc = "intro\n\n```js\ngraph TD; A-->B\n```\n"
    const view = new EditorView({
      parent,
      state: EditorState.create({
        doc,
        selection: { anchor: 0 },
        extensions: [...editorExtensions(), createMermaidWarmupPlugin(onWarmup)],
      }),
    })
    try {
      expect(onWarmup).not.toHaveBeenCalled()
      // Plain paragraph edit keeps block count unchanged and does not touch any Mermaid block.
      view.dispatch({ changes: { from: 5, insert: "!" } })
      expect(onWarmup).not.toHaveBeenCalled()

      // Replacing `js` -> `mermaid` keeps block count identical (1) and triggers warmup once.
      const jsStart = view.state.doc.toString().indexOf("js")
      view.dispatch({ changes: { from: jsStart, to: jsStart + 2, insert: "mermaid" } })
      expect(onWarmup).toHaveBeenCalledTimes(1)

      // Subsequent edits do not re-trigger warmup.
      view.dispatch({ changes: { from: 0, insert: "x" } })
      expect(onWarmup).toHaveBeenCalledTimes(1)
    } finally {
      view.destroy()
      parent.remove()
    }
  })

  it("evicts queued MermaidWidget renders when unmounted before reaching the front of the queue", async () => {
    let releaseFirst!: () => void
    const firstRunning = new Promise<void>(resolve => {
      mockRender.mockImplementation(async (id: string, src: string) => {
        if (src === "graph TD; First-->Run") {
          resolve()
          await new Promise<void>(r => { releaseFirst = r })
        }
        return { svg: `<svg id="${id}" class="omd-mermaid-svg"><text>${src}</text></svg>` }
      })
    })

    const view = { requestMeasure: () => {}, posAtDOM: () => 0, dispatch: () => {}, focus: () => {} } as never
    const w1 = new MermaidWidget("graph TD; First-->Run", 0)
    const w2 = new MermaidWidget("graph TD; Scrolled-->Past", 10)
    const w3 = new MermaidWidget("graph TD; Visible-->Target", 20)

    const d1 = w1.toDOM(view)
    const d2 = w2.toDOM(view)
    const d3 = w3.toDOM(view)

    await firstRunning
    await new Promise(resolve => setTimeout(resolve, 60))
    w2.destroy(d2)
    releaseFirst()

    await vi.waitFor(() => {
      expect(d1.querySelector<HTMLElement>(".omd-block-body")?.dataset.omdRender).toBe("svg")
      expect(d3.querySelector<HTMLElement>(".omd-block-body")?.dataset.omdRender).toBe("svg")
    })

    expect(mockRender.mock.calls.map(call => call[1])).toEqual([
      "graph TD; First-->Run",
      "graph TD; Visible-->Target",
    ])
    w1.destroy(d1)
    w3.destroy(d3)
  })

  it("deprioritizes hidden-tab Mermaid widgets ahead of active tabs without calling getBoundingClientRect()", async () => {
    const renderedOrder: string[] = []
    mockRender.mockImplementation(async (id: string, src: string) => {
      renderedOrder.push(src)
      return { svg: `<svg id="${id}" class="omd-mermaid-svg" viewBox="0 0 300 150"><text>${src}</text></svg>` }
    })

    const hiddenTab = document.createElement("div")
    hiddenTab.hidden = true
    const hiddenScroller = document.createElement("div")
    hiddenTab.appendChild(hiddenScroller)

    const activeTab = document.createElement("div")
    const activeScroller = document.createElement("div")
    activeTab.appendChild(activeScroller)

    document.body.append(hiddenTab, activeTab)
    const rectSpy = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect")
    try {
      const hiddenView = {
        scrollDOM: hiddenScroller,
        dom: hiddenScroller,
        visibleRanges: [{ from: 0, to: 100 }],
        requestMeasure: () => {},
        posAtDOM: () => 0,
        dispatch: () => {},
        focus: () => {},
      } as never
      const activeView = {
        scrollDOM: activeScroller,
        dom: activeScroller,
        visibleRanges: [{ from: 0, to: 100 }],
        requestMeasure: () => {},
        posAtDOM: () => 0,
        dispatch: () => {},
        focus: () => {},
      } as never

      const wHidden = new MermaidWidget("graph TD; Hidden-->Tab", 0)
      const wActive = new MermaidWidget("graph TD; Active-->Tab", 0)

      const dHidden = wHidden.toDOM(hiddenView)
      const dActive = wActive.toDOM(activeView)
      hiddenScroller.appendChild(dHidden)
      activeScroller.appendChild(dActive)

      await vi.waitFor(() => {
        expect(dActive.querySelector<HTMLElement>(".omd-block-body")?.dataset.omdRender).toBe("svg")
        expect(dHidden.querySelector<HTMLElement>(".omd-block-body")?.dataset.omdRender).toBe("svg")
      })

      expect(renderedOrder).toEqual([
        "graph TD; Active-->Tab",
        "graph TD; Hidden-->Tab",
      ])
      expect(rectSpy).not.toHaveBeenCalled()

      wHidden.destroy(dHidden)
      wActive.destroy(dActive)
    } finally {
      rectSpy.mockRestore()
      hiddenTab.remove()
      activeTab.remove()
    }
  })

  it("does not bypass Safe Mode renderBudget when theme flips on a deferred Mermaid widget", async () => {
    document.documentElement.dataset.theme = "light"
    const doc = Text.of(Array.from({ length: 200 }, (_, i) => `line ${i}`))
    const view = {
      dom: document.createElement("div"),
      state: {
        doc,
        selection: { main: { head: 0 } },
        facet: () => null,
      },
      visibleRanges: [],
      requestMeasure: () => {},
      posAtDOM: () => doc.line(180).from,
      dispatch: () => {},
      focus: () => {},
    } as never

    setBlockRenderBudget(10)
    const widget = new MermaidWidget("graph TD; Deferred-->Budget", doc.line(180).from)
    const dom = widget.toDOM(view)
    document.body.appendChild(dom)
    try {
      document.documentElement.dataset.theme = "dark"
      await new Promise(resolve => setTimeout(resolve, 60))
      expect(mockRender).not.toHaveBeenCalled()
      expect(dom.querySelector<HTMLElement>(".omd-block-body")?.dataset.omdRender).toBe("loading")
    } finally {
      setBlockRenderBudget(Infinity)
      widget.destroy(dom)
      dom.remove()
      document.documentElement.dataset.theme = "light"
    }
  })

  it("skips redundant measureBlockWidget dispatch when Mermaid renderInto is aborted", async () => {
    let dispatches = 0
    const view = {
      requestMeasure: () => {},
      posAtDOM: () => 0,
      dispatch: () => { dispatches += 1 },
      focus: () => {},
    } as never

    const widget = new MermaidWidget("graph TD; Abort-->NoMeasure", 0)
    const dom = widget.toDOM(view)
    await new Promise(resolve => setTimeout(resolve, 5))
    widget.destroy(dom)
    await new Promise(resolve => setTimeout(resolve, 60))
    expect(dispatches).toBe(0)
  })

  it("re-renders mounted MermaidWidget and requests measure on font-key changes", async () => {
    let measureCalls = 0
    const view = {
      requestMeasure: () => { measureCalls += 1 },
      posAtDOM: () => 0,
      dispatch: () => {},
      focus: () => {},
    } as never

    const widget = new MermaidWidget("graph TD; Font-->Rerender", 0)
    const dom = widget.toDOM(view)
    document.body.appendChild(dom)
    try {
      await vi.waitFor(() => {
        expect(dom.querySelector<HTMLElement>(".omd-block-body")?.dataset.omdRender).toBe("svg")
      })
      expect(mockRender).toHaveBeenCalledTimes(1)
      const beforeMeasure = measureCalls

      setMermaidFontKey("JetBrains Mono|18|1.6")
      await vi.waitFor(() => {
        expect(mockRender).toHaveBeenCalledTimes(2)
      })
      expect(measureCalls).toBeGreaterThan(beforeMeasure)
    } finally {
      widget.destroy(dom)
      dom.remove()
    }
  })

  it("does not bypass Safe Mode renderBudget when font-key changes on a deferred Mermaid widget", async () => {
    const doc = Text.of(Array.from({ length: 200 }, (_, i) => `line ${i}`))
    const view = {
      dom: document.createElement("div"),
      state: {
        doc,
        selection: { main: { head: 0 } },
        facet: () => null,
      },
      visibleRanges: [],
      requestMeasure: () => {},
      posAtDOM: () => doc.line(180).from,
      dispatch: () => {},
      focus: () => {},
    } as never

    setBlockRenderBudget(10)
    const widget = new MermaidWidget("graph TD; Deferred-->FontBudget", doc.line(180).from)
    const dom = widget.toDOM(view)
    document.body.appendChild(dom)
    try {
      setMermaidFontKey("Fira Code|19|1.8")
      await new Promise(resolve => setTimeout(resolve, 60))
      expect(mockRender).not.toHaveBeenCalled()
      expect(dom.querySelector<HTMLElement>(".omd-block-body")?.dataset.omdRender).toBe("loading")
    } finally {
      setBlockRenderBudget(Infinity)
      widget.destroy(dom)
      dom.remove()
    }
  })

  it("cancels stale copy-button reset timers when a widget tile is replaced or destroyed", async () => {
    const writeText = vi.fn(async () => {})
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    })

    const view = {
      requestMeasure: () => {},
      posAtDOM: () => 0,
      dispatch: () => {},
      focus: () => {},
    } as never
    const widget = new MermaidWidget("graph TD; Copy-->Timer", 0)
    const dom1 = widget.toDOM(view)
    document.body.appendChild(dom1)
    try {
      const btn1 = dom1.querySelector<HTMLButtonElement>(".omd-mermaid-copy")!
      btn1.click()
      await vi.waitFor(() => expect(btn1.classList.contains("is-copied")).toBe(true))

      // Creating a second tile clears the previous timer cleanly.
      const dom2 = widget.toDOM(view)
      widget.destroy(dom2)
      expect(writeText).toHaveBeenCalledTimes(1)
    } finally {
      widget.destroy(dom1)
      dom1.remove()
    }
  })
})
