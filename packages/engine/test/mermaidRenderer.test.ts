// @vitest-environment happy-dom
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const mockInitialize = vi.fn()
const mockParse = vi.fn()
const mockRender = vi.fn()

vi.mock("mermaid", () => ({
  default: {
    initialize: mockInitialize,
    parse: mockParse,
    render: mockRender,
  },
}))

const {
  MERMAID_MAX_CACHED_SVG_BYTES,
  MERMAID_RUNTIME_VERSION,
  clearMermaidSvgCache,
  hydrateMermaidDimensions,
  isMermaidAbortError,
  mermaidDiskKeyFor,
  normalizeMermaidError,
  peekMermaidDimensions,
  peekMermaidSvg,
  renderMermaidSvg,
  setMermaidFontKey,
  setMermaidPersistentCache,
  subscribeDocumentMermaidTheme,
  subscribeMermaidFontKey,
  warmupMermaid,
} = await import("../src/mermaid/renderer")
const { sha256Hex } = await import("../src/mermaid/sha256")
const { isSafeCachedMermaidSvg } = await import("../src/mermaid/cache")
const {
  MERMAID_BLOCK_CHROME_PX,
  MERMAID_ESTIMATE_PX,
  estimateMermaidHeightPx,
} = await import("../src/decorations/widgetHeights")

describe("renderMermaidSvg deep module", () => {
  beforeEach(() => {
    setMermaidPersistentCache(null)
    setMermaidFontKey("")
    clearMermaidSvgCache()
    mockInitialize.mockReset()
    mockParse.mockReset().mockResolvedValue(true)
    mockRender.mockReset()
    document.documentElement.removeAttribute("data-theme")
  })

  afterEach(() => {
    setMermaidPersistentCache(null)
    setMermaidFontKey("")
  })

  it("serializes concurrent renders, skips redundant mermaid.parse(), and re-initializes only on theme changes", async () => {
    let active = 0
    let maxConcurrent = 0
    mockRender.mockImplementation(async (id: string, src: string) => {
      active += 1
      maxConcurrent = Math.max(maxConcurrent, active)
      await new Promise(resolve => setTimeout(resolve, 15))
      active -= 1
      return { svg: `<svg id="${id}" width="100%" style="max-width: 500px;" viewBox="0 0 500 220">${src}</svg>` }
    })

    const [a, b, c] = await Promise.all([
      renderMermaidSvg("graph TD; A-->B", { theme: "light", useCache: false }),
      renderMermaidSvg("graph TD; C-->D", { theme: "dark", useCache: false }),
      renderMermaidSvg("graph TD; E-->F", { theme: "dark", useCache: false }),
    ])

    expect(maxConcurrent).toBe(1)
    expect(mockParse).not.toHaveBeenCalled()
    expect(a.svg).toContain('width="500"')
    expect(a.svg).toContain('height="220"')
    expect(a.svg).not.toContain("max-width")
    expect(a.dimensions).toEqual({ width: 500, height: 220 })
    expect(b.svg).toContain("C-->D")
    expect(c.svg).toContain("E-->F")
    expect(mockInitialize).toHaveBeenCalledTimes(2)
    expect(mockInitialize).toHaveBeenNthCalledWith(1, expect.objectContaining({
      startOnLoad: false,
      securityLevel: "strict",
      suppressErrorRendering: true,
      theme: "base",
      fontFamily: "inherit",
      themeVariables: expect.objectContaining({ darkMode: false, edgeLabelBackground: "#ffffff" }),
      themeCSS: expect.stringContaining(".labelBkg"),
    }))
    expect(mockInitialize).toHaveBeenNthCalledWith(2, expect.objectContaining({
      theme: "base",
      themeVariables: expect.objectContaining({ darkMode: true, edgeLabelBackground: "#1e1e1e" }),
      themeCSS: expect.stringContaining("#1e1e1e"),
    }))
  })

  it("isolates cache entries by theme and fontKey while rewriting unique SVG ids safely", async () => {
    mockRender.mockImplementation(async (id: string) => ({
      svg: `<svg id="${id}" viewBox="0 0 640 310" data-call="${mockRender.mock.calls.length}"><style>#${id} .node{}</style></svg>`,
    }))

    const light1 = await renderMermaidSvg("graph LR; X-->Y", { theme: "light" })
    const light2 = await renderMermaidSvg("graph LR; X-->Y", { theme: "light", id: "omd-$&-$1-$$" })
    const dark1 = await renderMermaidSvg("graph LR; X-->Y", { theme: "dark" })
    setMermaidFontKey("JetBrains Mono|18")
    const fontChanged = await renderMermaidSvg("graph LR; X-->Y", { theme: "light" })

    expect(mockRender).toHaveBeenCalledTimes(3)
    expect(light1.id).not.toBe(light2.id)
    expect(light2.svg).toContain('id="omd-$&-$1-$$"')
    expect(light2.svg).toContain("#omd-$&-$1-$$ .node")
    expect(light2.svg).toContain('data-call="1"')
    expect(dark1.svg).toContain('data-call="2"')
    expect(fontChanged.svg).toContain('data-call="3"')

    expect(peekMermaidDimensions("graph LR; X-->Y", "light")).toEqual({ width: 640, height: 310 })
    const peeked = peekMermaidSvg("graph LR; X-->Y", { theme: "light", idPrefix: "omd-export-mmd" })
    expect(peeked?.id).toMatch(/^omd-export-mmd-/)
    expect(estimateMermaidHeightPx(peekMermaidDimensions("graph LR; Uncached-->Node", "light")?.height))
      .toBe(MERMAID_ESTIMATE_PX)
    expect(estimateMermaidHeightPx(peekMermaidDimensions("graph LR; X-->Y", "light")?.height))
      .toBe(310 + MERMAID_BLOCK_CHROME_PX)
  })

  it("batches synchronous schedules in a microtask so interactive/visible jobs beat background callers", async () => {
    const executed: string[] = []
    mockRender.mockImplementation(async (id: string, src: string) => {
      executed.push(src)
      return { svg: `<svg id="${id}" viewBox="0 0 200 100">${src}</svg>` }
    })

    const pBg = renderMermaidSvg("BG", { useCache: false, priority: "background" })
    const pVis = renderMermaidSvg("VIS", { useCache: false, priority: "visible" })
    const pInt = renderMermaidSvg("INT", { useCache: false, priority: "interactive" })
    await Promise.all([pBg, pVis, pInt])
    expect(executed).toEqual(["INT", "VIS", "BG"])
  })

  it("evicts aborted queued renders and synchronous aborts before Mermaid executes them", async () => {
    const syncAbort = new AbortController()
    const aborted = renderMermaidSvg("SyncAbort", { useCache: false, signal: syncAbort.signal })
    syncAbort.abort()
    await expect(aborted).rejects.toSatisfy(isMermaidAbortError)
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(mockRender).not.toHaveBeenCalled()

    let releaseFirst!: () => void
    const firstRunning = new Promise<void>(resolve => {
      mockRender.mockImplementation(async (id: string, src: string) => {
        if (src === "D1") {
          resolve()
          await new Promise<void>(r => { releaseFirst = r })
        }
        return { svg: `<svg id="${id}">${src}</svg>` }
      })
    })

    const abort2 = new AbortController()
    const p1 = renderMermaidSvg("D1", { useCache: false })
    await firstRunning
    const p2 = renderMermaidSvg("D2", { useCache: false, signal: abort2.signal })
    const p3 = renderMermaidSvg("D3", { useCache: false })
    abort2.abort()
    await expect(p2).rejects.toSatisfy(isMermaidAbortError)
    releaseFirst()
    await Promise.all([p1, p3])
    expect(mockRender.mock.calls.map(call => call[1])).toEqual(["D1", "D3"])
  })

  it("coalesces concurrent identical requests and survives partial waiter cancellation", async () => {
    let releaseRender!: () => void
    const started = new Promise<void>(resolve => {
      mockRender.mockImplementation(async (id: string) => {
        resolve()
        await new Promise<void>(r => { releaseRender = r })
        return {
          svg: `<svg id="${id}" width="100%" viewBox="0 0 700 250"><style>#${id} .label{}</style></svg>`,
        }
      })
    })

    const abortFirst = new AbortController()
    const tile1 = renderMermaidSvg("graph TD; Shared-->Flight", { id: "omd-tile-1", signal: abortFirst.signal })
    await started
    const lightbox = renderMermaidSvg("graph TD; Shared-->Flight", { id: "omd-lb-zoom", priority: "interactive" })
    abortFirst.abort()
    await expect(tile1).rejects.toSatisfy(isMermaidAbortError)

    releaseRender()
    const result = await lightbox
    expect(mockRender).toHaveBeenCalledTimes(1)
    expect(result.id).toBe("omd-lb-zoom")
    expect(result.svg).toContain('id="omd-lb-zoom"')
    expect(result.dimensions).toEqual({ width: 700, height: 250 })
  })

  it("renders inside an isolated off-screen scratch host, cleans up strays, and normalizes errors", async () => {
    let seenHost: Element | undefined
    mockRender.mockImplementationOnce(async (id: string, _src: string, container?: Element) => {
      seenHost = container
      container?.appendChild(document.createElement("div"))
      return { svg: `<svg id="${id}" viewBox="0 0 300 150"></svg>` }
    })

    await renderMermaidSvg("ScratchOk", { useCache: false })
    expect(seenHost?.getAttribute("data-omd-mermaid-scratch")).toBe("true")
    expect(seenHost?.getAttribute("aria-hidden")).toBe("true")
    expect((seenHost as HTMLElement).style.visibility).toBe("hidden")
    expect((seenHost as HTMLElement).style.contain).toContain("layout")
    expect(seenHost?.childElementCount).toBe(0)

    const stray = document.createElement("div")
    stray.id = "domd-stray-1"
    document.body.appendChild(stray)
    mockRender.mockRejectedValueOnce({ str: "Parse error on line 2" })
    await expect(renderMermaidSvg("bad", { id: "omd-stray-1", useCache: false })).rejects.toThrow("Parse error on line 2")
    expect(document.getElementById("domd-stray-1")).toBeNull()
    expect(normalizeMermaidError({ message: "Boom" }).message).toBe("Boom")
    expect(normalizeMermaidError("raw").message).toBe("raw")
  })

  it("keeps peekMermaidDimensions non-promoting, survives SVG LRU eviction, and respects clear epoch", async () => {
    mockRender.mockImplementation(async (id: string, src: string) => ({
      svg: `<svg id="${id}" viewBox="0 0 500 ${100 + Number(src.split("-")[1])}">${src}</svg>`,
    }))

    await renderMermaidSvg("D-0", { theme: "light" })
    for (let i = 1; i <= 64; i++) {
      expect(peekMermaidDimensions("D-0", "light")).toEqual({ width: 500, height: 100 })
      await renderMermaidSvg(`D-${i}`, { theme: "light" })
    }
    expect(peekMermaidSvg("D-0", { theme: "light" })).toBeNull()
    expect(peekMermaidDimensions("D-0", "light")).toEqual({ width: 500, height: 100 })

    let release!: () => void
    const started = new Promise<void>(resolve => {
      mockRender.mockImplementationOnce(async (id: string) => {
        resolve()
        await new Promise<void>(r => { release = r })
        return { svg: `<svg id="${id}" viewBox="0 0 320 180"></svg>` }
      })
    })
    const inFlight = renderMermaidSvg("StaleEpoch", { theme: "light" })
    await started
    clearMermaidSvgCache()
    release()
    await inFlight
    expect(peekMermaidSvg("StaleEpoch", { theme: "light" })).toBeNull()
  })

  it("computes standard SHA-256 hex digests, pins MERMAID_RUNTIME_VERSION, and enforces structural SVG safety", () => {
    expect(sha256Hex("")).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855")
    expect(sha256Hex("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad")
    expect(sha256Hex("流程图")).toMatch(/^[0-9a-f]{64}$/)

    const pkgPath = resolve(process.cwd(), "node_modules/mermaid/package.json")
    const installedVersion = (JSON.parse(readFileSync(pkgPath, "utf8")) as { version: string }).version
    expect(MERMAID_RUNTIME_VERSION).toBe(installedVersion)

    // Legitimate SVGs including text labels mentioning event/scheme words and #fragment refs.
    expect(isSafeCachedMermaidSvg('<svg id="m1"><g><text>onload = 1; javascript: foo</text></g></svg>')).toBe(true)
    expect(isSafeCachedMermaidSvg(
      '<svg id="m2"><style>#m2 .edge > path { fill: #fff; marker-end: url(#arr); }</style><path marker-end="url(#arr)"/></svg>',
    )).toBe(true)

    // Adversarial bypass vectors must all fail closed.
    const unsafePayloads = [
      '<svg><script>alert(1)</script></svg>',
      '<svg onload="alert(1)"></svg>',
      '<svg/onload=alert(1)></svg>',
      '<svg width="1"onload="alert(1)"></svg>',
      '<svg><image/onerror=alert(1)></image></svg>',
      '<svg><a href="javascript:alert(1)">x</a></svg>',
      '<svg><a href="java&#115;cript:alert(1)">x</a></svg>',
      '<svg><a href="java&#00000000115;cript:alert(1)">x</a></svg>',
      '<svg><a href="javascript&colon;alert(1)">x</a></svg>',
      '<svg><a href="https://evil.example">x</a></svg>',
      '<svg><animate attributeName="href" values="javascript&colon;alert(1)"/></svg>',
      '<svg><set attributeName="href" to="javascript:alert(1)"/></svg>',
      '<svg><use href="data:image/svg+xml,%3Csvg%20onload%3Dalert(1)%3E"/></svg>',
      '<svg><image href="https://evil.example/pixel.png"/></svg>',
      '<svg><foreignObject><iframe src="https://evil.example/"></iframe></foreignObject></svg>',
      '<svg><foreignObject><img srcset="https://evil.example/x 1x"></foreignObject></svg>',
      '<svg><foreignObject><img srcset="#a 1x, https://evil.example/x 2x"></foreignObject></svg>',
      '<svg xml:base="https://evil.example/"><g/></svg>',
      '<svg><rect width="10" height="10" cursor="url(https://evil.example/x.cur)"/></svg>',
      '<svg><style>body{background:url(https://evil.example/x)}</style></svg>',
      '<svg><style>body{background:url(https://evil.example/x}</style></svg>',
      '<svg style="filter:url(#a)url(https://evil.example/x)"></svg>',
      '<svg><style>a{background:url(#a)url(https://evil.example/x)}</style></svg>',
      '<svg style="background:url(https://evil.example/x"></svg>',
      '<svg><style>a{background:\\75\r\nrl(https://evil.example/x)}</style></svg>',
      '<svg><foreignObject><div style="background:-webkit-image-set(\'https://evil.example/x\' 1x)">x</div></foreignObject></svg>',
      '<svg><style>@import url("https://evil.example/a.css");</style></svg>',
      '<svg><style>body{background:image-set("https://evil.example/x" 1x)}</style></svg>',
      '<svg><style>s</style/><script>alert(1)</script></style></svg>',
      '<svg><style>s</style x><image href="x" onerror="alert(1)"></style></svg>',
      '<svg><style><script>alert(1)</script></style></svg>',
      '<svg><style><image href="x" onerror="alert(1)"></style></svg>',
      '<svg><!--><image href="x" onerror="alert(1)">--></svg>',
      '<svg><!---><script>alert(1)</script>--></svg>',
      '<svg><!-- --!><image href="x" onerror="alert(1)"> --></svg>',
      '<svgx></svg>',
      '<!DOCTYPE svg><svg></svg>',
      '<div>not svg</div>',
    ]
    for (const payload of unsafePayloads) {
      expect(isSafeCachedMermaidSvg(payload), payload).toBe(false)
    }

    // Non-DOM environments fail closed instead of falling back to partial regexes.
    const savedDoc = globalThis.document
    vi.stubGlobal("document", undefined)
    try {
      expect(isSafeCachedMermaidSvg('<svg id="m1"><g/></svg>')).toBe(false)
    } finally {
      vi.stubGlobal("document", savedDoc)
    }

    // Multibyte UTF-8 SVGs whose JS UTF-16 `.length` is below 1 MiB but UTF-8 byte length exceeds 1 MiB.
    const cjkChars = Math.floor(MERMAID_MAX_CACHED_SVG_BYTES / 3) + 10
    const oversizedUtf8 = `<svg><text>${"图".repeat(cjkChars)}</text></svg>`
    expect(oversizedUtf8.length).toBeLessThan(MERMAID_MAX_CACHED_SVG_BYTES)
    expect(isSafeCachedMermaidSvg(oversizedUtf8)).toBe(false)
  })

  it("returns bindFunctions only for the live primary waiter and omits it on coalesced or cached hits", async () => {
    const bindFn = vi.fn()
    let release!: () => void
    const started = new Promise<void>(resolve => {
      mockRender.mockImplementationOnce(async (id: string) => {
        resolve()
        await new Promise<void>(r => { release = r })
        return {
          svg: `<svg id="${id}" viewBox="0 0 300 150"><g/></svg>`,
          bindFunctions: bindFn,
        }
      })
    })

    const primary = renderMermaidSvg("graph TD; Bind-->Strict", { id: "omd-primary", theme: "light" })
    await started
    const coalesced = renderMermaidSvg("graph TD; Bind-->Strict", { id: "omd-secondary", theme: "light" })
    release()

    const [pRes, cRes] = await Promise.all([primary, coalesced])
    const cachedRes = await renderMermaidSvg("graph TD; Bind-->Strict", { id: "omd-cached", theme: "light" })

    expect(pRes.bindFunctions).toBe(bindFn)
    expect(cRes.bindFunctions).toBeUndefined()
    expect(cachedRes.bindFunctions).toBeUndefined()
  })

  it("recovers cleanly when mermaid.initialize throws without hanging or poisoning in-flight keys", async () => {
    mockInitialize.mockImplementationOnce(() => {
      throw new Error("init boom")
    })
    mockRender.mockResolvedValueOnce({
      svg: '<svg id="omd-recover" viewBox="0 0 240 120"><g/></svg>',
    })

    const src = "graph TD; Init-->Recover"
    await expect(renderMermaidSvg(src, { theme: "light" })).rejects.toThrow("init boom")

    // Second render for the exact same key must execute rather than coalesce onto an orphan job.
    const recovered = await renderMermaidSvg(src, { id: "omd-recover", theme: "light" })
    expect(recovered.dimensions).toEqual({ width: 240, height: 120 })
    expect(mockRender).toHaveBeenCalledTimes(1)
  })

  it("applies editor typography variables to the scratch host and notifies font-key subscribers", async () => {
    let hostFont = ""
    let hostSize = ""
    let hostLineHeight = ""
    mockRender.mockImplementationOnce(async (id: string, _src: string, container?: Element) => {
      const el = container as HTMLElement
      hostFont = el.style.fontFamily
      hostSize = el.style.fontSize
      hostLineHeight = el.style.lineHeight
      return { svg: `<svg id="${id}" viewBox="0 0 200 100"></svg>` }
    })

    const seenKeys: string[] = []
    const unsub = subscribeMermaidFontKey(key => seenKeys.push(key))
    setMermaidFontKey("Inter|16|1.7")
    setMermaidFontKey("Inter|16|1.7")
    unsub()
    setMermaidFontKey("Fira Code|18|1.5")

    await renderMermaidSvg("graph TD; Font-->Host", { useCache: false })
    expect(seenKeys).toEqual(["Inter|16|1.7"])
    expect(hostFont).toContain("--omd-font-family")
    expect(hostSize).toContain("--omd-font-size")
    expect(hostLineHeight).toContain("--omd-line-height")
  })

  it("hardens persistent lookups against bad ids, tampered dimensions, and mid-lookup cache clears", async () => {
    const src = "graph TD; Hardened-->Disk"
    // 1. Invalid entry id rejects persisted record and falls back to mermaid.render.
    setMermaidPersistentCache({
      get: vi.fn(async () => ({
        id: "bad id with spaces",
        svg: '<svg id="bad"><g/></svg>',
        dimensions: { width: 100, height: 100 },
      })),
      set: vi.fn(async () => {}),
    })
    mockRender.mockResolvedValueOnce({
      svg: '<svg id="omd-valid" viewBox="0 0 360 180"><g/></svg>',
    })
    const healed = await renderMermaidSvg(src, { id: "omd-valid", theme: "light" })
    expect(mockRender).toHaveBeenCalledTimes(1)
    expect(healed.dimensions).toEqual({ width: 360, height: 180 })

    // 2. Normalized SVG dimensions override tampered metadata dimensions.
    clearMermaidSvgCache()
    setMermaidPersistentCache({
      get: vi.fn(async () => ({
        id: "omd-norm-1",
        svg: '<svg id="omd-norm-1" width="320" height="160" viewBox="0 0 320 160"><g/></svg>',
        dimensions: { width: 99999, height: 99999 },
      })),
      set: vi.fn(async () => {}),
    })
    const normalizedHit = await renderMermaidSvg(src, { id: "omd-caller", theme: "light" })
    expect(mockRender).toHaveBeenCalledTimes(1)
    expect(normalizedHit.dimensions).toEqual({ width: 320, height: 160 })

    // 3. Clearing cache mid-lookup invalidates the in-flight persistent hit.
    clearMermaidSvgCache()
    let releaseGet!: () => void
    const getStarted = new Promise<void>(resolve => {
      setMermaidPersistentCache({
        get: vi.fn(async () => {
          resolve()
          await new Promise<void>(r => { releaseGet = r })
          return {
            id: "omd-stale-1",
            svg: '<svg id="omd-stale-1" width="200" height="100" viewBox="0 0 200 100"><g/></svg>',
            dimensions: { width: 200, height: 100 },
          }
        }),
        set: vi.fn(async () => {}),
      })
    })
    mockRender.mockResolvedValueOnce({
      svg: '<svg id="omd-after-clear" viewBox="0 0 410 205"><g/></svg>',
    })
    const pending = renderMermaidSvg(src, { id: "omd-after-clear", theme: "light" })
    await getStarted
    clearMermaidSvgCache()
    releaseGet()
    const fresh = await pending
    expect(mockRender).toHaveBeenCalledTimes(2)
    expect(fresh.dimensions).toEqual({ width: 410, height: 205 })
  })

  it("serves warm persistent cache hits without invoking mermaid.render, coalesces lookups, and hydrates dimensions", async () => {
    const src = "graph TD; Disk-->Warm"
    const key = mermaidDiskKeyFor(src, "light")
    const get = vi.fn(async (k: string) => k === key
      ? { id: "omd-disk-1", svg: '<svg id="omd-disk-1" width="600" height="240" viewBox="0 0 600 240"><g/></svg>', dimensions: { width: 600, height: 240 } }
      : null)
    const set = vi.fn(async () => {})
    const loadDimensions = vi.fn(async () => ({ [key]: { width: 600, height: 240 } }))

    setMermaidPersistentCache({ get, set, loadDimensions })
    expect(await hydrateMermaidDimensions()).toBe(1)
    expect(peekMermaidDimensions(src, "light")).toEqual({ width: 600, height: 240 })

    // Two concurrent callers share one persistent cache lookup and never call mermaid.render.
    const [a, b] = await Promise.all([
      renderMermaidSvg(src, { id: "omd-a", theme: "light" }),
      renderMermaidSvg(src, { id: "omd-b", theme: "light" }),
    ])
    expect(get).toHaveBeenCalledTimes(1)
    expect(mockRender).not.toHaveBeenCalled()
    expect(a.svg).toContain('id="omd-a"')
    expect(b.svg).toContain('id="omd-b"')
    expect(a.dimensions).toEqual({ width: 600, height: 240 })
  })

  it("self-heals unsafe persisted SVGs by falling back to mermaid.render and overwriting disk", async () => {
    const src = "graph LR; Heal-->Me"
    const get = vi.fn(async () => ({
      id: "omd-evil",
      svg: '<svg id="omd-evil"><script>evil()</script></svg>',
      dimensions: null,
    }))
    const set = vi.fn(async () => {})
    setMermaidPersistentCache({ get, set })

    mockRender.mockResolvedValueOnce({
      svg: '<svg id="omd-fresh-1" width="100%" viewBox="0 0 420 180"><g/></svg>',
    })

    const result = await renderMermaidSvg(src, { id: "omd-fresh-1", theme: "light" })
    expect(mockRender).toHaveBeenCalledTimes(1)
    expect(result.svg).toContain('width="420"')
    expect(set).toHaveBeenCalledTimes(1)
    expect(set).toHaveBeenCalledWith(
      mermaidDiskKeyFor(src, "light"),
      expect.objectContaining({ id: "omd-fresh-1", dimensions: { width: 420, height: 180 } }),
    )
  })

  it("warms up idempotently and tracks data-theme transitions", async () => {
    expect(() => {
      warmupMermaid()
      warmupMermaid({ immediate: true })
    }).not.toThrow()

    const flush = () => new Promise(resolve => setTimeout(resolve, 0))
    document.documentElement.dataset.theme = "light"
    const seen: string[] = []
    const unsub = subscribeDocumentMermaidTheme(theme => seen.push(theme))
    document.documentElement.dataset.theme = "dark"
    await flush()
    document.documentElement.dataset.theme = "light"
    await flush()
    unsub()
    document.documentElement.dataset.theme = "dark"
    await flush()
    expect(seen).toEqual(["dark", "light"])
  })

  it("isolates the left:0 scratch host without mutating Element.prototype.getBoundingClientRect and pins the mermaid addHtmlSpan patch", async () => {
    const origGetBcr = Element.prototype.getBoundingClientRect
    let seenHost: HTMLElement | undefined
    let getBcrDuringRender: (() => DOMRect) | undefined

    mockRender.mockImplementationOnce(async (id: string, _src: string, container?: Element) => {
      seenHost = container as HTMLElement
      getBcrDuringRender = Element.prototype.getBoundingClientRect
      return { svg: `<svg id="${id}" viewBox="0 0 260 320"><g/></svg>` }
    })

    await renderMermaidSvg("flowchart TD; Fractional-->Wrap", { useCache: false, theme: "light" })

    expect(getBcrDuringRender).toBe(origGetBcr)
    expect(Element.prototype.getBoundingClientRect).toBe(origGetBcr)
    expect(seenHost?.style.left).toBe("0px")
    expect(seenHost?.style.top).toBe("0px")
    expect(seenHost?.style.zIndex).toBe("-1")
    expect(seenHost?.style.opacity).toBe("0")
    expect(seenHost?.style.wordBreak).toBe("normal")
    expect(seenHost?.style.overflowWrap).toBe("normal")
    expect(seenHost?.inert).toBe(true)

    const legacyV1Key = sha256Hex("omd-mmd-cache-v1\0" + MERMAID_RUNTIME_VERSION + "\0omd-mmd-v2\0light\0\0flowchart TD; A-->B")
    const legacyV2PaletteKey = sha256Hex("omd-mmd-cache-v2\0" + MERMAID_RUNTIME_VERSION + "\0omd-mmd-v2\0light\0\0flowchart TD; A-->B")
    const currentKey = mermaidDiskKeyFor("flowchart TD; A-->B", "light")
    expect(currentKey).not.toBe(legacyV1Key)
    expect(currentKey).not.toBe(legacyV2PaletteKey)

    for (const relChunk of [
      "node_modules/mermaid/dist/chunks/mermaid.core/chunk-GMAD6QVW.mjs",
      "node_modules/mermaid/dist/chunks/mermaid.esm/chunk-LBQO3HYP.mjs",
    ]) {
      const chunkSrc = readFileSync(resolve(process.cwd(), relChunk), "utf8")
      expect(chunkSrc, relChunk).not.toContain("if (bbox.width === width)")
      expect(chunkSrc, relChunk).toContain("bbox.width >= width - 0.5 || bbox.scrollWidth > width + 0.5")
    }
  })
})
