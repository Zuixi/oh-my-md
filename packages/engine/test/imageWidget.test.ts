import { describe, expect, it, vi } from "vitest"
import { Compartment, EditorState, type Extension } from "@codemirror/state"
import { EditorView } from "@codemirror/view"
import { collectDecorationSpecs, livePreviewField } from "../src/decorations/build"
import { makeState } from "./helpers"
import { editorExtensions, imageBrokenLabel } from "../src/index"
import { referenceIndexScanStats } from "../src/semantic/references"
import {
  clearImageDimensionsCacheForTest,
  imageAlignDefault,
  imageElement,
  imageResolverReconfigure,
  ImageWidget,
  MAX_IMAGE_CACHE_KEY_CHARS,
  peekCachedImageDimensions,
} from "../src/decorations/widgets/image"
import type { ImageParts } from "../src/semantic/imageLayout"

function imgParts(
  src: string,
  alt = "alt",
  title: string | null = null,
  size: ImageParts["size"] = null,
  align: ImageParts["align"] = null,
): ImageParts {
  return { src, alt, title, size, align }
}

it("wires injected imageBrokenLabel into the facet", () => {
  const state = EditorState.create({
    doc: "",
    extensions: [editorExtensions({ imageBrokenLabel: src => `broken:${src}` })],
  })
  expect(state.facet(imageBrokenLabel)("foo.png")).toBe("broken:foo.png")
})

it("falls back to default label when no option is given", () => {
  const state = EditorState.create({
    doc: "",
    extensions: [editorExtensions({})],
  })
  const label = state.facet(imageBrokenLabel)("bar.png")
  expect(label).toContain("bar.png")
  expect(label).toContain("加载失败")
})

it("toDOM uses the facet label on image error", () => {
  const labelFn = (src: string) => `[zh] ${src} 失败`
  const fakeView = {
    state: { facet: (f: unknown) => (f === imageBrokenLabel ? labelFn : null) },
  } as unknown as EditorView
  const widget = new ImageWidget(imgParts("missing.png"), "missing.png")
  const wrap = widget.toDOM(fakeView)
  expect(wrap.className).toBe("omd-image-wrap")
  const img = wrap.querySelector("img.omd-image") as HTMLImageElement
  expect(img).toBeTruthy()
  expect(img.alt).toBe("alt")

  document.body.appendChild(wrap)
  try {
    ;(img.onerror as ((e: Event) => void) | null)?.(new Event("error"))
    expect(wrap.isConnected).toBe(true)
    const span = wrap.querySelector(".omd-image-broken") as HTMLElement
    expect(span).toBeTruthy()
    expect(span.className).toBe("omd-image-broken")
    expect(span.textContent).toBe("[zh] missing.png 失败")
  } finally {
    wrap.remove()
  }
})

// —— 语义图片投影（inline / reference 共用 imageParts）——

/** 光标停在文末的 'x' 行，图片所在行处于渲染态。 */
function imageWidget(doc: string, extra: Extension[] = []) {
  const state = makeState(`${doc}\n\nx`, extra)
  const final = state.update({ selection: { anchor: state.doc.length } }).state
  const spec = collectDecorationSpecs(final, 0, final.doc.length)
    .find(item => item.tag === "widget:image")
  return spec?.deco.spec.widget as ImageWidget | undefined
}

function imageSpecs(doc: string, extra: Extension[] = []) {
  const state = makeState(`${doc}\n\nx`, extra)
  const final = state.update({ selection: { anchor: state.doc.length } }).state
  return collectDecorationSpecs(final, 0, final.doc.length)
    .filter(item => item.tag === "widget:image")
}

describe("ImageWidget DOM", () => {
  it("sets img.title for a non-empty title and leaves it empty otherwise", () => {
    const fakeView = { state: { facet: () => null } } as unknown as EditorView
    const imgOf = (title: string | null) =>
      new ImageWidget(imgParts("a.png", "alt", title), "a.png").toDOM(fakeView).querySelector("img")!
    expect(imgOf("caption").title).toBe("caption")
    expect(imgOf(null).title).toBe("")
    expect(imgOf("").title).toBe("")
  })

  it("configures decoding, loading, cached dimensions, and handlers before assigning img.src", () => {
    clearImageDimensionsCacheForTest()
    const onSeedLoad = vi.fn()
    const seedImg = imageElement(imgParts("order.png"), {
      resolvedSrc: "resolved://order.png",
      cached: true,
      onLoad: onSeedLoad,
    })
    Object.defineProperty(seedImg, "naturalWidth", { value: 640, configurable: true })
    Object.defineProperty(seedImg, "naturalHeight", { value: 360, configurable: true })
    seedImg.onload?.(new Event("load"))
    expect(onSeedLoad).toHaveBeenCalledTimes(1)
    expect(peekCachedImageDimensions("resolved://order.png")).toEqual({ width: 640, height: 360 })

    const img = document.createElement("img")
    const order: string[] = []
    let decodingVal = ""
    let loadingVal = ""
    let widthVal = 0
    let heightVal = 0
    let srcVal = ""
    let onloadVal: ((e: Event) => void) | null = null
    let onerrorVal: ((e: Event) => void) | null = null

    Object.defineProperties(img, {
      decoding: {
        get: () => decodingVal,
        set: (v: string) => { order.push("decoding"); decodingVal = v },
        configurable: true,
      },
      loading: {
        get: () => loadingVal,
        set: (v: string) => { order.push("loading"); loadingVal = v },
        configurable: true,
      },
      width: {
        get: () => widthVal,
        set: (v: number) => { order.push("width"); widthVal = v },
        configurable: true,
      },
      height: {
        get: () => heightVal,
        set: (v: number) => { order.push("height"); heightVal = v },
        configurable: true,
      },
      onload: {
        get: () => onloadVal,
        set: (v: ((e: Event) => void) | null) => { order.push("onload"); onloadVal = v },
        configurable: true,
      },
      onerror: {
        get: () => onerrorVal,
        set: (v: ((e: Event) => void) | null) => { order.push("onerror"); onerrorVal = v },
        configurable: true,
      },
      src: {
        get: () => srcVal,
        set: (v: string) => {
          expect(decodingVal).toBe("async")
          expect(loadingVal).toBe("lazy")
          expect(widthVal).toBe(640)
          expect(heightVal).toBe(360)
          expect(typeof onloadVal).toBe("function")
          expect(typeof onerrorVal).toBe("function")
          order.push("src")
          srcVal = v
        },
        configurable: true,
      },
    })

    const onLoad = vi.fn()
    const onError = vi.fn()
    const createSpy = vi.spyOn(document, "createElement").mockReturnValueOnce(img)
    try {
      imageElement(imgParts("order.png"), {
        resolvedSrc: "resolved://order.png",
        cached: true,
        onLoad,
        onError,
      })
    } finally {
      createSpy.mockRestore()
    }

    expect(order[order.length - 1]).toBe("src")
    expect(order.slice(0, -1)).toEqual(
      expect.arrayContaining(["decoding", "loading", "width", "height", "onload", "onerror"]),
    )
    expect(srcVal).toBe("resolved://order.png")

    img.onerror?.(new Event("error"))
    expect(onError).toHaveBeenCalledTimes(1)
  })

  it("ignores non-positive natural dimensions and applies lazy loading in ImageWidget.toDOM", () => {
    clearImageDimensionsCacheForTest()
    const blankImg = imageElement(imgParts("empty.png"), {
      resolvedSrc: "resolved://empty.png",
      cached: true,
    })
    Object.defineProperty(blankImg, "naturalWidth", { value: 0, configurable: true })
    Object.defineProperty(blankImg, "naturalHeight", { value: 0, configurable: true })
    blankImg.onload?.(new Event("load"))
    expect(peekCachedImageDimensions("resolved://empty.png")).toBeUndefined()

    const fakeView = { state: { facet: () => null } } as unknown as EditorView
    const wrap = new ImageWidget(imgParts("pic.png"), "resolved://pic.png").toDOM(fakeView)
    const img = wrap.querySelector("img.omd-image") as HTMLImageElement
    expect(wrap.className).toBe("omd-image-wrap")
    expect(img.decoding).toBe("async")
    expect(img.loading).toBe("lazy")
  })

  it("never caches data: URIs or oversized keys in imageDimensionsCache", () => {
    clearImageDimensionsCacheForTest()
    const dataUri = `data:image/png;base64,${"A".repeat(256)}`
    const longKey = `asset://local/${"x".repeat(MAX_IMAGE_CACHE_KEY_CHARS + 10)}`

    for (const src of [dataUri, longKey]) {
      const img = imageElement(imgParts("pic.png"), { resolvedSrc: src, cached: true })
      Object.defineProperty(img, "naturalWidth", { value: 320, configurable: true })
      Object.defineProperty(img, "naturalHeight", { value: 180, configurable: true })
      img.onload?.(new Event("load"))
      expect(peekCachedImageDimensions(src)).toBeUndefined()
      expect(img.width).toBe(320)
      expect(img.height).toBe(180)
    }
  })

  it("updates live img width/height and cache when an overwritten image changes dimensions", () => {
    clearImageDimensionsCacheForTest()
    const src = "resolved://overwritten.png"

    const first = imageElement(imgParts("overwritten.png"), { resolvedSrc: src, cached: true })
    Object.defineProperty(first, "naturalWidth", { value: 640, configurable: true })
    Object.defineProperty(first, "naturalHeight", { value: 360, configurable: true })
    first.onload?.(new Event("load"))
    expect(peekCachedImageDimensions(src)).toEqual({ width: 640, height: 360 })

    const second = imageElement(imgParts("overwritten.png"), { resolvedSrc: src, cached: true })
    Object.defineProperty(second, "naturalWidth", { value: 1024, configurable: true })
    Object.defineProperty(second, "naturalHeight", { value: 768, configurable: true })
    expect(second.width).toBe(640)
    expect(second.height).toBe(360)

    second.onload?.(new Event("load"))
    expect(second.width).toBe(1024)
    expect(second.height).toBe(768)
    expect(peekCachedImageDimensions(src)).toEqual({ width: 1024, height: 768 })
  })
})

describe("ImageWidget eq", () => {
  const base = () => new ImageWidget(imgParts("a.png", "alt", "cap"), "/a.png")

  it("compares every field it renders", () => {
    expect(base().eq(new ImageWidget(imgParts("a.png", "alt", "cap"), "/a.png"))).toBe(true)
    expect(base().eq(new ImageWidget(imgParts("b.png", "alt", "cap"), "/a.png"))).toBe(false)
    expect(base().eq(new ImageWidget(imgParts("a.png", "other", "cap"), "/a.png"))).toBe(false)
    expect(base().eq(new ImageWidget(imgParts("a.png", "alt", "cap"), "/b.png"))).toBe(false)
    expect(base().eq(new ImageWidget(imgParts("a.png", "alt", "other"), "/a.png"))).toBe(false)
    expect(base().eq(new ImageWidget(imgParts("a.png", "alt", null), "/a.png"))).toBe(false)
    expect(base().eq(new ImageWidget(imgParts("a.png", "alt", "cap", { width: 200 }), "/a.png"))).toBe(false)
    expect(base().eq(new ImageWidget(imgParts("a.png", "alt", "cap", null, "center"), "/a.png"))).toBe(false)
    expect(base().eq(new ImageWidget(imgParts("a.png", "alt", "cap"), "/a.png", "eager"))).toBe(false)
    expect(base().eq(new ImageWidget(imgParts("a.png", "alt", "cap"), "/a.png", null, "sync"))).toBe(false)
  })
})

describe("imageElement size and caching contracts", () => {
  it("applies all five size variants including aspect-ratio lock for WxH", () => {
    const wxh = imageElement(imgParts("a.png", "a", null, { width: 400, height: 300 }), {
      resolvedSrc: "resolved://a.png",
    })
    expect(wxh.width).toBe(400)
    expect(wxh.height).toBe(300)
    expect(wxh.style.width).toBe("400px")
    expect(wxh.style.aspectRatio).toBe("400 / 300")
    expect(wxh.style.height).toBe("auto")

    const px = imageElement(imgParts("b.png", "b", null, { width: 250 }), {
      resolvedSrc: "resolved://b.png",
    })
    expect(px.width).toBe(250)
    expect(px.style.width).toBe("250px")
    expect(px.style.height).toBe("auto")

    const pct = imageElement(imgParts("c.png", "c", null, { width: "60%" }), {
      resolvedSrc: "resolved://c.png",
    })
    expect(pct.style.width).toBe("60%")
    expect(pct.style.height).toBe("auto")

    const pctH = imageElement(imgParts("d.png", "d", null, { width: "50%", height: 180 }), {
      resolvedSrc: "resolved://d.png",
    })
    expect(pctH.style.width).toBe("50%")
    expect(pctH.height).toBe(180)
    expect(pctH.style.height).toBe("180px")

    const hOnly = imageElement(imgParts("e.png", "e", null, { height: 120 }), {
      resolvedSrc: "resolved://e.png",
    })
    expect(hOnly.height).toBe(120)
    expect(hOnly.style.height).toBe("120px")
  })

  it("honors explicit loading/decoding hints when cached and preserves size past onload", () => {
    clearImageDimensionsCacheForTest()
    const img = imageElement(imgParts("x.png", "x", "T", { width: 300 }), {
      resolvedSrc: "resolved://hint.png",
      cached: true,
      loading: "eager",
      decoding: "sync",
    })
    expect(img.loading).toBe("eager")
    expect(img.decoding).toBe("sync")
    expect(img.title).toBe("T")
    Object.defineProperty(img, "naturalWidth", { value: 1600, configurable: true })
    Object.defineProperty(img, "naturalHeight", { value: 900, configurable: true })
    img.onload?.(new Event("load"))
    expect(img.width).toBe(300)
    expect(img.style.width).toBe("300px")
    expect(peekCachedImageDimensions("resolved://hint.png")).toEqual({ width: 1600, height: 900 })
  })
})

describe("image paragraph alignment and staleProjectionRanges invalidation", () => {
  it("applies center/right line classes, emits nothing for left, and keeps list-marker lines left while aligning continuation paragraphs", () => {
    const doc = [
      "![a|center](a.png)",
      "",
      "![b|right](b.png)",
      "",
      "![c|left](c.png)",
      "",
      "- ![in-item|center](d.png)",
      "",
      "  ![continuation|center](e.png)",
      "",
      "tail",
    ].join("\n")
    const state = makeState(doc)
    const final = state.update({ selection: { anchor: doc.length } }).state
    const specs = collectDecorationSpecs(final, 0, final.doc.length)
    const alignLines = specs
      .filter(s => s.tag.startsWith("line:omd-image-line--"))
      .map(s => ({ line: final.doc.lineAt(s.from).number, tag: s.tag }))
    expect(alignLines).toEqual([
      { line: 1, tag: "line:omd-image-line--center" },
      { line: 3, tag: "line:omd-image-line--right" },
      { line: 9, tag: "line:omd-image-line--center" },
    ])
  })

  it("keeps alignment class when caret enters an image and refreshes quoted, caret-revealed, and HtmlImageBlockWidget images in place on imageAlignDefault change", () => {
    const alignCompartment = new Compartment()
    const doc = [
      "> ![](quoted.png)",
      "",
      "![](caret.png)",
      "",
      '<img src="block.png" width="200">',
      "",
      "tail",
    ].join("\n")
    const caretPos = doc.indexOf("caret.png")
    const parent = document.createElement("div")
    document.body.appendChild(parent)
    const view = new EditorView({
      state: EditorState.create({
        doc,
        selection: { anchor: caretPos },
        extensions: [
          alignCompartment.of(imageAlignDefault.of("left")),
          editorExtensions({}),
        ],
      }),
      parent,
    })
    try {
      expect(view.state.field(livePreviewField).pending).toEqual([])
      expect(view.dom.querySelectorAll(".omd-image-line--center")).toHaveLength(0)

      view.dispatch({
        effects: alignCompartment.reconfigure(imageAlignDefault.of("center")),
        annotations: imageResolverReconfigure.of(true),
      })

      expect(view.state.field(livePreviewField).pending).toEqual([])
      const centerLines = view.state.field(livePreviewField).specs
        .filter(s => s.tag === "line:omd-image-line--center")
        .map(s => view.state.doc.lineAt(s.from).number)
      expect(centerLines).toEqual([1, 3])
      expect(view.dom.querySelector(".omd-html-image.omd-image-line--center")).toBeTruthy()
      expect(view.state.selection.main.head).toBe(caretPos)

      view.dispatch({
        effects: alignCompartment.reconfigure(imageAlignDefault.of("left")),
        annotations: imageResolverReconfigure.of(true),
      })

      expect(view.state.field(livePreviewField).pending).toEqual([])
      expect(
        view.state.field(livePreviewField).specs.filter(s => s.tag.startsWith("line:omd-image-line--")),
      ).toEqual([])
      expect(view.dom.querySelector(".omd-html-image.omd-image-line--center")).toBeNull()
      expect(view.dom.querySelector(".omd-html-image")).toBeTruthy()
    } finally {
      view.destroy()
      parent.remove()
    }
  })

  it("widens staleProjectionRanges across hard-break lines inside a multi-line image paragraph", () => {
    const alignCompartment = new Compartment()
    const doc = "![](a.png)\n\\\n![](b.png)\n\ntail"
    const parent = document.createElement("div")
    document.body.appendChild(parent)
    const view = new EditorView({
      state: EditorState.create({
        doc,
        selection: { anchor: doc.length },
        extensions: [
          alignCompartment.of(imageAlignDefault.of("left")),
          editorExtensions({}),
        ],
      }),
      parent,
    })
    try {
      view.dispatch({
        effects: alignCompartment.reconfigure(imageAlignDefault.of("center")),
        annotations: imageResolverReconfigure.of(true),
      })
      const centerLines = view.state.field(livePreviewField).specs
        .filter(s => s.tag === "line:omd-image-line--center")
        .map(s => view.state.doc.lineAt(s.from).number)
      expect(centerLines).toEqual([1, 2, 3])
    } finally {
      view.destroy()
      parent.remove()
    }
  })

  it("widens staleProjectionRanges across sibling lines when a reference definition resolves a multi-line image paragraph", () => {
    const doc = "![a][r]\n![b][r]\n\n[other]: x.png"
    const line2Pos = doc.indexOf("![b][r]") + 2
    const parent = document.createElement("div")
    document.body.appendChild(parent)
    const view = new EditorView({
      state: EditorState.create({
        doc,
        selection: { anchor: line2Pos },
        extensions: [
          imageAlignDefault.of("center"),
          editorExtensions({}),
        ],
      }),
      parent,
    })
    try {
      expect(
        view.state.field(livePreviewField).specs.filter(s => s.tag === "line:omd-image-line--center"),
      ).toEqual([])
      const otherFrom = doc.indexOf("other")
      view.dispatch({
        changes: { from: otherFrom, to: otherFrom + "other".length, insert: "r" },
      })
      const centerLines = view.state.field(livePreviewField).specs
        .filter(s => s.tag === "line:omd-image-line--center")
        .map(s => view.state.doc.lineAt(s.from).number)
      expect(centerLines).toEqual([1, 2])
    } finally {
      view.destroy()
      parent.remove()
    }
  })
})

describe("inline image decoration", () => {
  it("renders a plain inline image (regression)", () => {
    const widget = imageWidget("![alt](pic.png)")
    expect(widget).toBeInstanceOf(ImageWidget)
    expect(widget!.parts.src).toBe("pic.png")
    expect(widget!.parts.alt).toBe("alt")
    expect(widget!.parts.title).toBeNull()
  })

  it("projects formatted and entity-decoded alt text with the title", () => {
    const widget = imageWidget('![a *b* &amp; c](a.png "caption")')
    expect(widget!.parts.alt).toBe("a b & c")
    expect(widget!.parts.src).toBe("a.png")
    expect(widget!.parts.title).toBe("caption")
  })

  it("resolves a reference image from the indexed context", () => {
    const widget = imageWidget('![ref][id]\n\n[id]: img.png "title"')
    expect(widget).toBeInstanceOf(ImageWidget)
    expect(widget!.parts.src).toBe("img.png")
    expect(widget!.parts.alt).toBe("ref")
    expect(widget!.parts.title).toBe("title")
  })

  it("keeps an unresolved reference image source-visible", () => {
    expect(imageSpecs("![x][missing]")).toEqual([])
    expect(imageSpecs("![x]")).toEqual([])
  })

  it("hands the semantic resolved src to the host image resolver", () => {
    const seen: string[] = []
    const widget = imageWidget('![r][id]\n\n[id]: ref.png', [
      editorExtensions({ resolveImageSrc: src => { seen.push(src); return `asset://${src}` } }),
    ])
    // 解析次数是实现细节（种子构建 / 收集 / 重配置都可能解析）—— 只关心拿到的是语义 src。
    expect(new Set(seen)).toEqual(new Set(["ref.png"]))
    expect(widget!.resolvedSrc).toBe("asset://ref.png")
  })
})

// —— 定义变更后重建已挂载的图片投影（字段级，不靠全量重建）——

function mountLive(doc: string) {
  const parent = document.createElement("div")
  document.body.appendChild(parent)
  const view = new EditorView({
    state: EditorState.create({
      doc,
      selection: { anchor: doc.length },
      extensions: [editorExtensions({})],
    }),
    parent,
  })
  return { view, parent }
}

function imageOf(view: EditorView) {
  return view.state.field(livePreviewField).specs
    .find(spec => spec.tag === "widget:image")?.deco.spec.widget as ImageWidget | undefined
}

function imgDom(view: EditorView) {
  return view.dom.querySelector("img.omd-image") as HTMLImageElement | null
}

describe("reference definition edits", () => {
  // 引用定义自成块：编辑它时脏区只覆盖包含该定义的顶层块，不在同一块的图片不会被
  // 重建 —— 图片要跟着定义变，只能靠语义依赖触发重建（否则就是本文要修的陈旧投影）。
  const doc = '![ref][id]\n\nplain text\n\n[id]: a.png "one"\n# heading'
  const replace = (view: EditorView, needle: string, insert: string) => {
    const from = view.state.doc.toString().indexOf(needle)
    view.dispatch({ changes: { from, to: from + needle.length, insert } })
  }

  it("reprojects a mounted reference image when the definition target changes", () => {
    const { view, parent } = mountLive(doc)
    expect(imageOf(view)?.parts.src).toBe("a.png")
    expect(imageOf(view)?.parts.title).toBe("one")
    expect(imgDom(view)?.getAttribute("src")).toBe("a.png")
    expect(imgDom(view)?.getAttribute("title")).toBe("one")
    const before = imageOf(view)

    replace(view, "a.png", "b.png")

    expect(imageOf(view)?.parts.src).toBe("b.png")
    expect(imageOf(view)?.parts.title).toBe("one")
    expect(imageOf(view)).not.toBe(before)
    expect(imgDom(view)?.getAttribute("src")).toBe("b.png")

    replace(view, '"one"', '"two"')

    expect(imageOf(view)?.parts.title).toBe("two")
    expect(imgDom(view)?.getAttribute("title")).toBe("two")
    view.destroy()
    parent.remove()
  })

  it("unmounts the image when the definition is removed", () => {
    const { view, parent } = mountLive(doc)
    expect(imageOf(view)).toBeInstanceOf(ImageWidget)

    const def = '[id]: a.png "one"'
    const from = view.state.doc.toString().indexOf(def)
    view.dispatch({ changes: { from, to: from + def.length + 1 } })

    expect(imageOf(view)).toBeUndefined()
    expect(imgDom(view)).toBeNull()
    expect(view.state.field(livePreviewField).specs.some(spec => spec.tag === "widget:image"))
      .toBe(false)
    // 源码重新可见：装饰没把 `![ref][id]` 换成空白
    expect(view.dom.textContent).toContain("![ref][id]")
    view.destroy()
    parent.remove()
  })

  it("keeps resolver and widget identity on an unrelated text edit", () => {
    const paragraphs = Array.from({ length: 12 }, (_, i) => `paragraph ${i}`).join("\n\n")
    const text = `![ref][id]\n\n${paragraphs}\n\n[id]: a.png`
    const { view, parent } = mountLive(text)
    const before = imageOf(view)
    expect(before).toBeInstanceOf(ImageWidget)

    referenceIndexScanStats.reset()
    const pos = view.state.doc.toString().indexOf("paragraph 7") + 3
    view.dispatch({ changes: { from: pos, insert: "X" } })

    // widget 对象复用 = 引用定义未变，投影没有被无谓重组
    expect(imageOf(view)).toBe(before)
    // 只有被编辑的块被重新扫描（整篇 14 个顶层块），不是全文档扫描
    expect(referenceIndexScanStats.scannedBlocks).toBeLessThanOrEqual(2)
    view.destroy()
    parent.remove()
  })

  it("keeps the widget root DOM attached on image error, ignores retired tiles, and throws no CM exceptions", () => {
    const errors: unknown[] = []
    const parent = document.createElement("div")
    document.body.appendChild(parent)
    const view = new EditorView({
      state: EditorState.create({
        doc: "![alt](missing.png)\n\ntail",
        selection: { anchor: "![alt](missing.png)\n\ntail".length },
        extensions: [
          editorExtensions({ imageBrokenLabel: src => `broken:${src}` }),
          EditorView.exceptionSink.of(err => errors.push(err)),
        ],
      }),
      parent,
    })
    try {
      const img = view.dom.querySelector("img.omd-image") as HTMLImageElement | null
      expect(img).toBeTruthy()
      const tileRoot = img!.parentElement!
      expect(tileRoot.classList.contains("omd-image-wrap")).toBe(true)
      ;(img!.onerror as ((e: Event) => void) | null)?.(new Event("error"))
      expect(tileRoot.isConnected).toBe(true)
      expect(tileRoot.querySelector(".omd-image-broken")?.textContent).toBe("broken:missing.png")

      // Editing after an image error must not trigger CM tile-ownership errors.
      view.dispatch({ changes: { from: view.state.doc.length, insert: "!" } })
      expect(errors).toEqual([])
    } finally {
      view.destroy()
      parent.remove()
    }

    // Late error on a retired tile after destroy(dom) must be ignored.
    let measures = 0
    const fakeView = {
      state: { facet: () => (src: string) => `broken:${src}` },
      requestMeasure: () => { measures++ },
    } as unknown as EditorView
    const widget = new ImageWidget(imgParts("missing.png"), "missing.png")
    const wrap1 = widget.toDOM(fakeView)
    const img1 = wrap1.querySelector("img.omd-image") as HTMLImageElement
    const host = document.createElement("div")
    document.body.appendChild(host)
    host.appendChild(wrap1)
    widget.destroy(wrap1)
    ;(img1.onerror as ((e: Event) => void) | null)?.(new Event("error"))
    expect(wrap1.querySelector(".omd-image-broken")).toBeNull()
    expect(measures).toBe(0)
    host.remove()
  })
})
