// @vitest-environment happy-dom
import { EditorState } from "@codemirror/state"
import { EditorView } from "@codemirror/view"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const createHighlighterCore = vi.fn()
const createJavaScriptRegexEngine = vi.fn()

vi.mock("shiki/core", () => ({ createHighlighterCore }))
vi.mock("shiki/engine/javascript", () => ({ createJavaScriptRegexEngine }))
vi.mock("shiki/themes/github-light.mjs", () => ({ default: { name: "github-light" } }))
vi.mock("shiki/themes/github-dark.mjs", () => ({ default: { name: "github-dark" } }))

interface MockHighlighter {
  getLoadedLanguages: ReturnType<typeof vi.fn>
  loadLanguage: ReturnType<typeof vi.fn>
  codeToHtml: ReturnType<typeof vi.fn>
}

function makeMockHighlighter(
  onCodeToHtml?: (src: string, opts: { lang: string }) => string,
): MockHighlighter {
  const loaded = new Set<string>()
  return {
    getLoadedLanguages: vi.fn(() => [...loaded]),
    loadLanguage: vi.fn(async (grammar: { name?: string }) => {
      if (grammar?.name) loaded.add(grammar.name)
    }),
    codeToHtml: vi.fn((src: string, opts: { lang: string }) => {
      if (onCodeToHtml) return onCodeToHtml(src, opts)
      return `<pre class="shiki" style="--shiki-dark:#fff"><code><span class="line">${src}</span></code></pre>`
    }),
  }
}

describe("shiki service & code widget pipeline", () => {
  beforeEach(() => {
    vi.resetModules()
    createHighlighterCore.mockReset()
    createJavaScriptRegexEngine.mockReset().mockReturnValue({ kind: "js-engine" })
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it("loads a language grammar exactly once across 20 concurrent blocks (single-flight)", async () => {
    const hl = makeMockHighlighter()
    createHighlighterCore.mockResolvedValue(hl)

    const languages = await import("../src/shiki/languages")
    const loaderSpy = vi.spyOn(languages.LANGUAGE_LOADERS, "typescript")
      .mockImplementation(async () => {
        await new Promise(resolve => setTimeout(resolve, 10))
        return { default: { name: "typescript" } }
      })

    const { renderCodeHtml, clearCodeHtmlCache } = await import("../src/shiki/service")
    const { getHighlighterForExport } = await import("../src/export/shikiExport")
    clearCodeHtmlCache()

    const renders = Array.from({ length: 20 }, (_, i) =>
      renderCodeHtml("ts", `const v${i}: number = ${i}`),
    )
    const exportHl = getHighlighterForExport("typescript")
    const results = await Promise.all([...renders, exportHl])

    expect(results).toHaveLength(21)
    expect(loaderSpy).toHaveBeenCalledTimes(1)
    expect(hl.loadLanguage).toHaveBeenCalledTimes(1)
    expect(hl.codeToHtml).toHaveBeenCalledTimes(20)
  })

  it("coalesces identical (lang, src) requests in flight and survives partial abort", async () => {
    let releaseGrammar!: () => void
    const hl = makeMockHighlighter()
    createHighlighterCore.mockResolvedValue(hl)

    const languages = await import("../src/shiki/languages")
    vi.spyOn(languages.LANGUAGE_LOADERS, "javascript").mockImplementation(
      () => new Promise(resolve => {
        releaseGrammar = () => resolve({ default: { name: "javascript" } })
      }),
    )

    const { renderCodeHtml, clearCodeHtmlCache } = await import("../src/shiki/service")
    const { isAbortError } = await import("../src/shared/renderScheduler")
    clearCodeHtmlCache()

    const c1 = new AbortController()
    const p1 = renderCodeHtml("js", "const shared = 1", { signal: c1.signal })
    const p2 = renderCodeHtml("javascript", "const shared = 1", { priority: "interactive" })

    await vi.waitFor(() => expect(releaseGrammar).toBeTypeOf("function"))
    c1.abort()
    await expect(p1).rejects.toSatisfy(isAbortError)

    releaseGrammar()
    const html = await p2
    expect(html).toContain("const shared = 1")
    expect(hl.codeToHtml).toHaveBeenCalledTimes(1)
  })

  it("skips codeToHtml when aborted synchronously or while queued behind another job", async () => {
    const hl = makeMockHighlighter()
    createHighlighterCore.mockResolvedValue(hl)
    const languages = await import("../src/shiki/languages")

    let releaseFirstGrammar!: () => void
    vi.spyOn(languages.LANGUAGE_LOADERS, "javascript").mockImplementation(
      () => new Promise(resolve => {
        releaseFirstGrammar = () => resolve({ default: { name: "javascript" } })
      }),
    )
    vi.spyOn(languages.LANGUAGE_LOADERS, "python").mockResolvedValue({
      default: { name: "python" },
    })

    const { renderCodeHtml, clearCodeHtmlCache } = await import("../src/shiki/service")
    const { isAbortError } = await import("../src/shared/renderScheduler")
    clearCodeHtmlCache()

    const syncAbort = new AbortController()
    const pSync = renderCodeHtml("python", "sync_abort = 1", { signal: syncAbort.signal })
    syncAbort.abort()
    await expect(pSync).rejects.toSatisfy(isAbortError)

    const queuedAbort = new AbortController()
    const pFirst = renderCodeHtml("js", "const first = 1")
    const pQueued = renderCodeHtml("python", "queued_abort = 2", { signal: queuedAbort.signal })

    await vi.waitFor(() => expect(releaseFirstGrammar).toBeTypeOf("function"))
    queuedAbort.abort()
    await expect(pQueued).rejects.toSatisfy(isAbortError)

    releaseFirstGrammar()
    await pFirst
    expect(hl.codeToHtml).toHaveBeenCalledTimes(1)
    expect(hl.codeToHtml.mock.calls[0]?.[0]).toBe("const first = 1")
  })

  it("schedules visible priority ahead of background priority", async () => {
    const executed: string[] = []
    const hl = makeMockHighlighter((src) => {
      executed.push(src)
      return `<pre class="shiki"><code><span class="line">${src}</span></code></pre>`
    })
    createHighlighterCore.mockResolvedValue(hl)
    const languages = await import("../src/shiki/languages")
    vi.spyOn(languages.LANGUAGE_LOADERS, "javascript").mockResolvedValue({
      default: { name: "javascript" },
    })

    const { renderCodeHtml, clearCodeHtmlCache } = await import("../src/shiki/service")
    clearCodeHtmlCache()

    const pBg = renderCodeHtml("js", "bg", { priority: "background" })
    const pVis = renderCodeHtml("js", "vis", { priority: "visible" })
    const pInt = renderCodeHtml("js", "int", { priority: "interactive" })
    await Promise.all([pBg, pVis, pInt])

    expect(executed).toEqual(["int", "vis", "bg"])
  })

  it("shares cache hits between CodeWidget and highlightCodeForExport in both directions", async () => {
    const hl = makeMockHighlighter()
    createHighlighterCore.mockResolvedValue(hl)
    const languages = await import("../src/shiki/languages")
    vi.spyOn(languages.LANGUAGE_LOADERS, "javascript").mockResolvedValue({
      default: { name: "javascript" },
    })

    await import("../src/decorations/build")
    const { CodeWidget } = await import("../src/decorations/widgets/code")
    const { clearCodeHtmlCache } = await import("../src/shiki/service")
    const { highlightCodeForExport } = await import("../src/export/shikiExport")
    clearCodeHtmlCache()

    const view = { requestMeasure: () => {} } as unknown as EditorView

    // 1. CodeWidget warms the shared cache -> highlightCodeForExport reuses it.
    const w1 = new CodeWidget({ src: "const fromWidget = 1", pos: 0, lang: "js", title: "" })
    const dom1 = w1.toDOM(view)
    await vi.waitFor(() => {
      expect(dom1.querySelector<HTMLElement>(".omd-code-body")?.dataset.omdHighlight).toBe("shiki")
    })
    expect(hl.codeToHtml).toHaveBeenCalledTimes(1)

    const exported = await highlightCodeForExport("const fromWidget = 1", "javascript")
    expect(exported).toContain("const fromWidget = 1")
    expect(hl.codeToHtml).toHaveBeenCalledTimes(1)
    w1.destroy(dom1)

    // 2. highlightCodeForExport warms the shared cache -> CodeWidget hits synchronously in toDOM.
    const exported2 = await highlightCodeForExport("const fromExport = 2", "javascript")
    expect(exported2).toContain("const fromExport = 2")
    expect(hl.codeToHtml).toHaveBeenCalledTimes(2)

    const w2 = new CodeWidget({ src: "const fromExport = 2", pos: 0, lang: "js", title: "" })
    const dom2 = w2.toDOM(view)
    const body2 = dom2.querySelector<HTMLElement>(".omd-code-body")!
    expect(body2.dataset.omdHighlight).toBe("shiki")
    expect(body2.innerHTML).toContain("const fromExport = 2")
    expect(hl.codeToHtml).toHaveBeenCalledTimes(2)
    w2.destroy(dom2)
  })

  it("resets cached promises after transient highlighter or grammar load failures so retries succeed", async () => {
    const hl = makeMockHighlighter()
    createHighlighterCore
      .mockRejectedValueOnce(new Error("transient core error"))
      .mockResolvedValue(hl)

    const languages = await import("../src/shiki/languages")
    const grammarSpy = vi.spyOn(languages.LANGUAGE_LOADERS, "python")
      .mockRejectedValueOnce(new Error("transient grammar error"))
      .mockResolvedValue({ default: { name: "python" } })

    const { renderCodeHtml, clearCodeHtmlCache } = await import("../src/shiki/service")
    clearCodeHtmlCache()

    // Core load fails once, then recovers on retry.
    await expect(renderCodeHtml("python", "x = 1")).rejects.toThrow("transient core error")
    // Grammar load fails once, then recovers on retry.
    await expect(renderCodeHtml("python", "x = 1")).rejects.toThrow("transient grammar error")

    const ok = await renderCodeHtml("python", "x = 1")
    expect(ok).toContain("x = 1")
    expect(createHighlighterCore).toHaveBeenCalledTimes(2)
    expect(grammarSpy).toHaveBeenCalledTimes(2)
  })

  it("does not abort active CodeWidget work on stale tile destroy(dom1) when this.isActive() is true", async () => {
    const hl = makeMockHighlighter()
    createHighlighterCore.mockResolvedValue(hl)
    const languages = await import("../src/shiki/languages")

    let resolveGrammar!: () => void
    vi.spyOn(languages.LANGUAGE_LOADERS, "javascript").mockImplementation(
      () => new Promise(resolve => {
        resolveGrammar = () => resolve({ default: { name: "javascript" } })
      }),
    )

    await import("../src/decorations/build")
    const { CodeWidget } = await import("../src/decorations/widgets/code")
    const { clearCodeHtmlCache } = await import("../src/shiki/service")
    clearCodeHtmlCache()

    const view = { requestMeasure: () => {} } as unknown as EditorView
    const widget = new CodeWidget({ src: "const recycled = true", pos: 0, lang: "js", title: "" })

    const dom1 = widget.toDOM(view)
    const dom2 = widget.toDOM(view)
    // Out-of-order destroy for stale tile #1 must NOT abort tile #2's active render.
    widget.destroy(dom1)
    expect(widget.isActive()).toBe(true)

    await vi.waitFor(() => expect(resolveGrammar).toBeTypeOf("function"))
    resolveGrammar()

    await vi.waitFor(() => {
      expect(dom2.querySelector<HTMLElement>(".omd-code-body")?.dataset.omdHighlight).toBe("shiki")
    })
    expect(dom1.querySelector<HTMLElement>(".omd-code-body")?.dataset.omdHighlight).toBe("placeholder")

    // Destroying the active tile DOES retire the widget and abort any in-flight work.
    widget.destroy(dom2)
    expect(widget.isActive()).toBe(false)
  })

  it("caches SUPPORTED_LANGUAGES and warms Shiki lazily via codeWarmupPlugin", async () => {
    const { SUPPORTED_LANGUAGES, supportedLanguages } = await import("../src/shiki/languages")
    expect(supportedLanguages()).toBe(SUPPORTED_LANGUAGES)
    expect(Object.isFrozen(SUPPORTED_LANGUAGES)).toBe(true)

    const { editorExtensions } = await import("../src/index")
    const { createCodeWarmupPlugin } = await import("../src/decorations/codeWarmup")
    const onWarmup = vi.fn()
    const parent = document.createElement("div")
    document.body.appendChild(parent)
    const view = new EditorView({
      parent,
      state: EditorState.create({
        doc: "intro\n\n```mermaid\ngraph TD; A-->B\n```\n",
        selection: { anchor: 0 },
        extensions: [...editorExtensions(), createCodeWarmupPlugin(onWarmup)],
      }),
    })
    try {
      expect(onWarmup).not.toHaveBeenCalled()
      view.dispatch({ changes: { from: 5, insert: "!" } })
      expect(onWarmup).not.toHaveBeenCalled()

      const mStart = view.state.doc.toString().indexOf("mermaid")
      view.dispatch({ changes: { from: mStart, to: mStart + "mermaid".length, insert: "ts" } })
      expect(onWarmup).toHaveBeenCalledTimes(1)
    } finally {
      view.destroy()
      parent.remove()
    }
  })

  it("rejects Object.prototype property names safely without invoking prototype methods", async () => {
    const hl = makeMockHighlighter()
    createHighlighterCore.mockResolvedValue(hl)

    const { resolveCodeLanguage, getLanguageLoader } = await import("../src/shiki/languages")
    const {
      getHighlighterForLanguage,
      peekCodeHtml,
      renderCodeHtml,
    } = await import("../src/shiki/service")

    for (const protoKey of ["constructor", "toString", "__proto__", "valueOf", "hasOwnProperty"]) {
      expect(resolveCodeLanguage(protoKey)).toBeNull()
      expect(getLanguageLoader(protoKey)).toBeUndefined()
      expect(peekCodeHtml(protoKey, "x = 1")).toBeUndefined()
      await expect(renderCodeHtml(protoKey, "x = 1")).rejects.toThrow(/Unsupported code language/)
      const returned = await getHighlighterForLanguage(protoKey)
      expect(returned).toBe(hl)
    }
    expect(hl.loadLanguage).not.toHaveBeenCalled()
    expect(hl.codeToHtml).not.toHaveBeenCalled()
  })

  it("runs highlightCodeForExport at visible priority and enforces a hard yield ceiling for interactive bursts", async () => {
    const executed: string[] = []
    const hl = makeMockHighlighter(src => {
      executed.push(src)
      return `<pre class="shiki"><code><span class="line">${src}</span></code></pre>`
    })
    createHighlighterCore.mockResolvedValue(hl)
    const languages = await import("../src/shiki/languages")
    vi.spyOn(languages.LANGUAGE_LOADERS, "javascript").mockResolvedValue({
      default: { name: "javascript" },
    })

    const { clearCodeHtmlCache, highlightCodeForExport, renderCodeHtml } = await import("../src/shiki/service")
    clearCodeHtmlCache()

    // Export tasks (visible) must yield to interactive editor renders rather than preempting them.
    const pExport = highlightCodeForExport("export-job", "javascript")
    const pInteractive = renderCodeHtml("javascript", "interactive-job", { priority: "interactive" })
    await Promise.all([pExport, pInteractive])
    expect(executed).toEqual(["interactive-job", "export-job"])

    // Even a burst of interactive jobs must yield once cumulative work crosses the hard ceiling.
    const { createRenderScheduler } = await import("../src/shared/renderScheduler")
    let yields = 0
    const origScheduler = (globalThis as { scheduler?: unknown }).scheduler
    Object.defineProperty(globalThis, "scheduler", {
      configurable: true,
      value: {
        yield: async () => {
          yields++
          await Promise.resolve()
        },
      },
    })
    try {
      const sched = createRenderScheduler<number, number>(async job => {
        for (const w of sched.takeWaiters(job)) w.resolve(job.payload)
        return { didRender: true, renderMs: 30 }
      })
      await Promise.all([
        sched.schedule({ key: "a", coalesce: false, payload: 1, targetId: "1", priority: "interactive" }),
        sched.schedule({ key: "b", coalesce: false, payload: 2, targetId: "2", priority: "interactive" }),
        sched.schedule({ key: "c", coalesce: false, payload: 3, targetId: "3", priority: "interactive" }),
      ])
      expect(yields).toBeGreaterThanOrEqual(1)
    } finally {
      Object.defineProperty(globalThis, "scheduler", {
        configurable: true,
        value: origScheduler,
      })
    }
  })

  it("skips visibility observer for unknown languages, disconnects after Shiki completes, and guards copy() after destroy", async () => {
    const hl = makeMockHighlighter()
    createHighlighterCore.mockResolvedValue(hl)
    const languages = await import("../src/shiki/languages")
    vi.spyOn(languages.LANGUAGE_LOADERS, "javascript").mockResolvedValue({
      default: { name: "javascript" },
    })

    let observeCount = 0
    let unobserveCount = 0
    let disconnectCount = 0
    class MockIntersectionObserver {
      observe() { observeCount++ }
      unobserve() { unobserveCount++ }
      disconnect() { disconnectCount++ }
    }
    vi.stubGlobal("IntersectionObserver", MockIntersectionObserver)

    await import("../src/decorations/build")
    const { CodeWidget } = await import("../src/decorations/widgets/code")
    const { clearCodeHtmlCache } = await import("../src/shiki/service")
    clearCodeHtmlCache()

    const scroller = document.createElement("div")
    document.body.appendChild(scroller)
    const view = { scrollDOM: scroller, requestMeasure: () => {} } as unknown as EditorView

    try {
      // 1. Unknown/prototype language must NOT attach an IntersectionObserver.
      const unknownWidget = new CodeWidget({ src: "plain", pos: 0, lang: "constructor", title: "" })
      const unknownDom = unknownWidget.toDOM(view)
      expect(observeCount).toBe(0)
      await vi.waitFor(() => {
        expect(unknownDom.querySelector<HTMLElement>(".omd-code-body")?.dataset.omdHighlight).toBe("unknown-lang")
      })
      expect(observeCount).toBe(0)
      unknownWidget.destroy(unknownDom)

      // 2. Known language attaches once and unobserves/disconnects as soon as one-shot Shiki completes.
      const jsWidget = new CodeWidget({ src: "const once = 1", pos: 0, lang: "js", title: "" })
      const jsDom = jsWidget.toDOM(view)
      scroller.appendChild(jsDom)
      expect(observeCount).toBe(1)
      await vi.waitFor(() => {
        expect(jsDom.querySelector<HTMLElement>(".omd-code-body")?.dataset.omdHighlight).toBe("shiki")
      })
      expect(unobserveCount).toBe(1)
      expect(disconnectCount).toBe(1)

      // 3. copy() resolving after destroy must NOT mutate the detached copy button or arm a timer.
      let resolveCopy!: () => void
      const origClipboard = navigator.clipboard
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: { writeText: () => new Promise<void>(r => { resolveCopy = r }) },
      })
      try {
        const copyBtn = jsDom.querySelector<HTMLButtonElement>(".omd-code-copy")!
        copyBtn.click()
        jsWidget.destroy(jsDom)
        jsDom.remove()
        resolveCopy()
        await new Promise(resolve => setTimeout(resolve, 10))
        expect(copyBtn.classList.contains("omd-code-copied")).toBe(false)
      } finally {
        Object.defineProperty(navigator, "clipboard", {
          configurable: true,
          value: origClipboard,
        })
      }
    } finally {
      scroller.remove()
      vi.unstubAllGlobals()
    }
  })
})
