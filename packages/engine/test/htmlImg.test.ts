import { forceParsing, syntaxTree } from "@codemirror/language"
import { EditorState } from "@codemirror/state"
import { EditorView } from "@codemirror/view"
import { describe, expect, it, vi } from "vitest"
import { drainPendingLiveBuild } from "../src/decorations/build"
import {
  applyCachedImageAttributes,
  clearImageDimensionsCacheForTest,
  ImageWidget,
  peekCachedImageDimensions,
} from "../src/decorations/widgets/image"
import { renderEditableCell } from "../src/decorations/widgets/tableCellProjection"
import { cellVisibleSourceOffset } from "../src/decorations/widgets/tableSelection"
import {
  collectOutline,
  editorExtensions,
  exportHtml,
  exportRichHtml,
  extractDocumentIndexSnapshot,
  MAX_HTML_IMG_TAG_CHARS,
  parseSafeHtmlImgTag,
  setImageResolver,
  type MediaInspectTarget,
} from "../src/index"
import { parseCell } from "../src/parse/cell"
import { parseComplexTableBlock } from "../src/parse/complexTable"
import { makeState } from "./helpers"

function mountEditor(
  doc: string,
  options: {
    anchor?: number
    resolveImageSrc?: (src: string) => string
    imageBrokenLabel?: (src: string) => string
    onInspectMedia?: (target: MediaInspectTarget) => void
  } = {},
) {
  const parent = document.createElement("div")
  document.body.appendChild(parent)
  const errors: unknown[] = []
  const view = new EditorView({
    state: EditorState.create({
      doc,
      selection: { anchor: options.anchor ?? doc.length },
      extensions: [
        editorExtensions({
          resolveImageSrc: options.resolveImageSrc,
          imageBrokenLabel: options.imageBrokenLabel,
          onInspectMedia: options.onInspectMedia,
        }),
        EditorView.exceptionSink.of(err => errors.push(err)),
      ],
    }),
    parent,
  })
  forceParsing(view, view.state.doc.length, 10_000)
  drainPendingLiveBuild(view)
  return {
    view,
    errors,
    cleanup: () => {
      view.destroy()
      parent.remove()
    },
  }
}

describe("parseSafeHtmlImgTag closed whitelist", () => {
  it("parses safe quoted, unquoted, self-closing, multi-line, and immediate-closing <img> tags", () => {
    expect(parseSafeHtmlImgTag('<img src="./images/OTA升级.png" width="400">')).toEqual({
      src: "./images/OTA升级.png",
      alt: "",
      title: null,
      size: { width: 400 },
      loading: null,
      decoding: null,
    })

    expect(parseSafeHtmlImgTag('  <img src="images/dd.png" alt="demo &amp; &#x41;" width="50%" />  ')).toEqual({
      src: "images/dd.png",
      alt: "demo & A",
      title: null,
      size: { width: "50%" },
      loading: null,
      decoding: null,
    })

    expect(
      parseSafeHtmlImgTag(
        "<IMG\n  SRC='a.png?x=1&amp;y=2'\n  ALT='pic'\n  TITLE='Tip &quot;1&quot;'\n  WIDTH='640px'\n  HEIGHT='360px'\n  LOADING='EAGER'\n  DECODING='SYNC'></IMG>\n",
      ),
    ).toEqual({
      src: "a.png?x=1&y=2",
      alt: "pic",
      title: 'Tip "1"',
      size: { width: 640, height: 360 },
      loading: "eager",
      decoding: "sync",
    })

    expect(parseSafeHtmlImgTag("<img src=images/dd.png width=320 height=240 loading=lazy decoding=async>")).toEqual({
      src: "images/dd.png",
      alt: "",
      title: null,
      size: { width: 320, height: 240 },
      loading: "lazy",
      decoding: "async",
    })

    expect(
      parseSafeHtmlImgTag('<img src="data:image/png;base64,iVBORw0KGgo=" alt="dot" width="1" height="10000">'),
    ).toMatchObject({
      src: "data:image/png;base64,iVBORw0KGgo=",
      alt: "dot",
      size: { width: 1, height: 10_000 },
    })
  })

  it("rejects unknown/duplicate attributes, unsafe URLs, invalid dimensions, extra tags, and oversized input", () => {
    const rejected = [
      "<img>",
      '<img alt="no-src">',
      '<img src="">',
      '<img src="   ">',
      '<img src="a.png" src="b.png">',
      '<img src="a.png" width="100" WIDTH="200">',
      '<img src="a.png" onerror="alert(1)">',
      '<img src="a.png" onload="alert(1)">',
      '<img src="a.png" onclick="alert(1)">',
      '<img src="a.png" style="width:400px">',
      '<img src="a.png" srcset="b.png 2x">',
      '<img src="a.png" usemap="#m">',
      '<img src="a.png" ismap="ismap">',
      '<img src="a.png" dynsrc="b.avi">',
      '<img src="a.png" lowsrc="b.png">',
      '<img src="a.png" longdesc="b.html">',
      '<img src="a.png" formaction="https://evil.test">',
      '<img src="a.png" class="hero">',
      '<img src="a.png" id="hero">',
      '<img src="a.png" data-src="b.png">',
      '<img src="javascript:alert(1)">',
      '<img src="JaVaScRiPt:alert(1)">',
      '<img src="&#x6a;avascript:alert(1)">',
      '<img src="&amp;#x6a;avascript:alert(1)">',
      '<img src="&#106&#97&#118&#97&#115&#99&#114&#105&#112&#116&#58alert(1)">',
      '<img src="javascript&colon;alert(1)">',
      '<img src="java&#9;script:alert(1)">',
      '<img src="%6aavascript:alert(1)">',
      '<img src="vbscript:msgbox(1)">',
      '<img src="file:///etc/passwd">',
      '<img src="data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=">',
      '<img src="data:text/html,<script>alert(1)</script>">',
      '<img src="//evil.example/a.png">',
      '<img src="#fragment">',
      '<img src="foo&#0;.png">',
      '<img src="a.png" width="0">',
      '<img src="a.png" width="-5">',
      '<img src="a.png" width="10001">',
      '<img src="a.png" width="0%">',
      '<img src="a.png" width="101%">',
      '<img src="a.png" width="auto">',
      '<img src="a.png" width="50vw">',
      '<img src="a.png" width="expression(alert(1))">',
      '<img src="a.png" height="0">',
      '<img src="a.png" height="-1">',
      '<img src="a.png" height="10001">',
      '<img src="a.png" height="50%">',
      '<img src="a.png" loading="auto">',
      '<img src="a.png" decoding="invalid">',
      '<img src="a.png"/></img>',
      '<img src="a.png">text</img>',
      '<img src="a.png"> trailing',
      '<img src="a.png"><!-- comment -->',
      '<img src="a.png"><img src="b.png">',
      `<img src="a.png" alt="${"a".repeat(MAX_HTML_IMG_TAG_CHARS)}">`,
    ]
    for (const raw of rejected) {
      expect(parseSafeHtmlImgTag(raw), raw).toBeNull()
    }
  })
})

describe("explicit HTML <img> sizing in applyCachedImageAttributes and ImageWidget", () => {
  it("preserves explicit pixel and percentage dimensions across img.onload while still caching natural dimensions", () => {
    clearImageDimensionsCacheForTest()

    const pxImg = document.createElement("img")
    Object.defineProperty(pxImg, "naturalWidth", { value: 1920, configurable: true })
    Object.defineProperty(pxImg, "naturalHeight", { value: 1080, configurable: true })
    applyCachedImageAttributes(pxImg, "omdasset://localhost/t/OTA.png", undefined, undefined, { width: 400 })
    expect(pxImg.width).toBe(400)
    expect(pxImg.style.width).toBe("400px")
    expect(pxImg.style.height).toBe("auto")

    pxImg.onload?.(new Event("load"))
    expect(pxImg.width).toBe(400)
    expect(pxImg.style.width).toBe("400px")
    expect(pxImg.style.height).toBe("auto")
    expect(peekCachedImageDimensions("omdasset://localhost/t/OTA.png")).toEqual({ width: 1920, height: 1080 })

    // A second explicit-size mount against a warm cache must also keep width=400 instead of seeding 1920x1080.
    const warmPxImg = document.createElement("img")
    applyCachedImageAttributes(warmPxImg, "omdasset://localhost/t/OTA.png", undefined, undefined, { width: 400 })
    expect(warmPxImg.width).toBe(400)
    expect(warmPxImg.height).not.toBe(1080)

    const pctImg = document.createElement("img")
    Object.defineProperty(pctImg, "naturalWidth", { value: 1200, configurable: true })
    Object.defineProperty(pctImg, "naturalHeight", { value: 800, configurable: true })
    applyCachedImageAttributes(pctImg, "omdasset://localhost/t/pct.png", undefined, undefined, { width: "50%" })
    expect(pctImg.style.width).toBe("50%")
    expect(pctImg.style.height).toBe("auto")
    pctImg.onload?.(new Event("load"))
    expect(pctImg.style.width).toBe("50%")
    expect(pctImg.width).not.toBe(1200)

    const fixedImg = document.createElement("img")
    applyCachedImageAttributes(fixedImg, "omdasset://localhost/t/box.png", undefined, undefined, {
      width: 320,
      height: 200,
    })
    expect(fixedImg.width).toBe(320)
    expect(fixedImg.height).toBe(200)
    expect(fixedImg.style.width).toBe("320px")
    expect(fixedImg.style.height).toBe("200px")
  })

  it("includes size equality in ImageWidget.eq", () => {
    const a = new ImageWidget("a.png", "alt", "/a.png", null, { width: 400 })
    expect(a.eq(new ImageWidget("a.png", "alt", "/a.png", null, { width: 400 }))).toBe(true)
    expect(a.eq(new ImageWidget("a.png", "alt", "/a.png", null, { width: "50%" }))).toBe(false)
    expect(a.eq(new ImageWidget("a.png", "alt", "/a.png", null, { width: 400, height: 300 }))).toBe(false)
    expect(a.eq(new ImageWidget("a.png", "alt", "/a.png", null, null))).toBe(false)
  })
})

describe("safe HTML <img> across all 5 engine surfaces", () => {
  it("projects inline HTMLTag, standalone HTMLBlock, GFM table cells, Complex Tables, outline headings, MediaLightbox, and setImageResolver", () => {
    const inspected: MediaInspectTarget[] = []
    const doc = [
      '## Release <img src="./badge.png" alt="OTA" width="24"> Notes',
      "",
      'Inline <img src="./images/OTA升级.png" alt="inline-ota" width="400"> text.',
      "",
      '<img src="images/dd.png" alt="standalone" title="Standalone" width="50%">',
      "",
      '<img src="images/self.png" alt="self" width="60%" />',
      "",
      "| Preview | Unsafe |",
      "| --- | --- |",
      '| See <img src="cat.png" alt="cat" width="120"> cat | <img src="x" onerror="alert(1)"> |',
      "",
      [
        "<table>",
        "<tbody>",
        "<tr>",
        '<td><img src="./complex.png" alt="cx" width="180" height="90"></td>',
        "</tr>",
        "</tbody>",
        "</table>",
      ].join("\n"),
      "",
      "tail",
    ].join("\n")

    const { view, errors, cleanup } = mountEditor(doc, {
      resolveImageSrc: src => `omdasset://v1/${src}`,
      imageBrokenLabel: src => `broken:${src}`,
      onInspectMedia: target => inspected.push(target),
    })

    try {
      expect(errors).toEqual([])
      expect(collectOutline(view.state)[0]?.text).toBe("Release OTA Notes")
      const indexSnap = extractDocumentIndexSnapshot(syntaxTree(view.state), view.state.doc)
      expect(indexSnap.headings[0]?.text).toBe("Release OTA Notes")

      const imgs = Array.from(view.dom.querySelectorAll<HTMLImageElement>("img.omd-image"))
      expect(imgs.map(img => img.dataset.omdSrc)).toEqual([
        "./badge.png",
        "./images/OTA升级.png",
        "images/dd.png",
        "images/self.png",
        "cat.png",
        "./complex.png",
      ])
      expect(imgs[1]?.width).toBe(400)
      expect(imgs[1]?.style.width).toBe("400px")
      expect(imgs[2]?.closest(".omd-html-image")).toBeTruthy()
      expect(imgs[2]?.style.width).toBe("50%")
      expect(imgs[3]?.closest(".omd-image-wrap")).toBeTruthy()
      expect(imgs[3]?.style.width).toBe("60%")
      expect(imgs[4]?.width).toBe(120)
      expect(imgs[5]?.width).toBe(180)
      expect(imgs[5]?.height).toBe(90)

      // Unsafe cell tag remains raw literal text, never an <img>.
      const unsafeTd = view.dom.querySelectorAll(".omd-table:not(.omd-complex-table) tbody td")[1]
      expect(unsafeTd?.querySelector("img")).toBeNull()
      expect(unsafeTd?.textContent).toBe('<img src="x" onerror="alert(1)">')

      // MediaLightbox inspection works on standalone HtmlImageBlockWidget and offers editSource.
      const blockImg = view.dom.querySelector<HTMLImageElement>(".omd-html-image img.omd-image")!
      blockImg.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0, clientX: 5, clientY: 5 }))
      window.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, button: 0, clientX: 5, clientY: 5 }))
      expect(inspected).toHaveLength(1)
      expect(inspected[0]).toMatchObject({
        kind: "image",
        src: "images/dd.png",
        alt: "standalone",
        title: "Standalone",
      })

      // Invoking editSource reveals the standalone `<img ...>` block source; leaving remounts it.
      inspected[0]?.editSource?.()
      expect(view.dom.querySelector(".omd-html-image")).toBeNull()
      expect(view.dom.textContent).toContain('<img src="images/dd.png"')
      view.dispatch({ selection: { anchor: doc.length } })
      expect(view.dom.querySelector(".omd-html-image img.omd-image")).toBeTruthy()

      // Hot-swapping imageResolver updates all 6 rendered images in place (including HtmlImageBlockWidget).
      setImageResolver(view, src => `omdasset://v2/${src}`)
      const updated = Array.from(view.dom.querySelectorAll<HTMLImageElement>("img.omd-image"))
      expect(updated.map(img => img.getAttribute("src"))).toEqual([
        "omdasset://v2/./badge.png",
        "omdasset://v2/./images/OTA升级.png",
        "omdasset://v2/images/dd.png",
        "omdasset://v2/images/self.png",
        "omdasset://v2/cat.png",
        "omdasset://v2/./complex.png",
      ])

      // Inline `<img ...>` also unfolds when caret enters its range and folds back when caret leaves.
      const inlinePos = doc.indexOf('<img src="./images/OTA升级.png"') + 4
      view.dispatch({ selection: { anchor: inlinePos } })
      expect(view.dom.textContent).toContain('<img src="./images/OTA升级.png" alt="inline-ota" width="400">')
      view.dispatch({ selection: { anchor: doc.length } })

      // Broken image fallback on HtmlImageBlockWidget uses imageBrokenLabel without detaching block tile.
      const remountedBlockImg = view.dom.querySelector<HTMLImageElement>(".omd-html-image img.omd-image")!
      remountedBlockImg.onerror?.(new Event("error"))
      expect(view.dom.querySelector(".omd-html-image .omd-image-broken")?.textContent).toBe("broken:images/dd.png")
      expect(errors).toEqual([])
    } finally {
      cleanup()
    }
  })

  it("handles in-cell editing projection, hidden-markup selection alignment, Complex Table validation, and sync/rich HTML export", async () => {
    const cellSrc = 'See <img src="cat.png" alt="cat" width="80"> cat'
    expect(parseCell(cellSrc)).toEqual([
      { type: "text", text: "See " },
      { type: "image", src: "cat.png", alt: "cat", title: null, size: { width: 80 } },
      { type: "text", text: " cat" },
    ])
    // Visible text is `"See  cat"` (boundary 5 is right before `'c'` of trailing `"cat"`, boundary 6 is right after `'c'`).
    expect(cellVisibleSourceOffset(cellSrc, "See  cat", 5)).toBe(cellSrc.lastIndexOf("cat"))
    expect(cellVisibleSourceOffset(cellSrc, "See  cat", 6)).toBe(cellSrc.lastIndexOf("cat") + 1)

    const host = document.createElement("div")
    renderEditableCell(host, cellSrc, 0, { resolveSrc: s => `asset://${s}` })
    const editImg = host.querySelector<HTMLImageElement>("img.omd-image")
    expect(editImg?.getAttribute("src")).toBe("asset://cat.png")
    expect(editImg?.width).toBe(80)
    // Caret inside `<img ...>` unfolds raw source in the editable cell overlay.
    renderEditableCell(host, cellSrc, 10, { resolveSrc: s => `asset://${s}` })
    expect(host.querySelector("img")).toBeNull()
    expect(host.textContent).toBe(cellSrc)

    // ComplexTable rejects invalid width/height while accepting valid ones.
    expect(
      parseComplexTableBlock('<table>\n<tr>\n<td><img src="./a.png" width="0"></td>\n</tr>\n</table>'),
    ).toBeNull()
    expect(
      parseComplexTableBlock('<table>\n<tr>\n<td><img src="./a.png" height="50%"></td>\n</tr>\n</table>'),
    ).toBeNull()

    // Export (sync & rich) renders all safe <img> tags with sizing, inlines local paths in rich export, and escapes unsafe tags.
    const exportDoc = [
      'Inline <img src="./images/OTA升级.png" alt="ota" width="400"> and <img src="x" onerror="alert(1)">.',
      "",
      '<img src="images/dd.png" alt="pct" width="50%" />',
      "",
      "| Safe | Bad |",
      "| --- | --- |",
      '| <img src="./cell.png" alt="c" height="120"> | <img src="javascript:alert(1)"> |',
      "",
      "<table>",
      "<tr>",
      '<td><img src="./cx.png" alt="cx" width="200" height="100"></td>',
      "</tr>",
      "</table>",
    ].join("\n")

    const state = makeState(exportDoc)
    const syncHtml = exportHtml(state)
    expect(syncHtml).toContain('<img src="./images/OTA升级.png" alt="ota" width="400">')
    expect(syncHtml).toContain('<img src="images/dd.png" alt="pct" style="width: 50%; height: auto">')
    expect(syncHtml).toContain('<img src="./cell.png" alt="c" height="120" style="height: 120px">')
    expect(syncHtml).toContain('<img src="./cx.png" alt="cx" width="200" height="100" style="height: 100px">')
    expect(syncHtml).not.toContain('onerror="alert(1)"')
    expect(syncHtml).not.toContain('src="javascript:')

    const resolvedCalls: string[] = []
    const richHtml = await exportRichHtml(state, {
      includeReadyScript: false,
      resolveImageSrc: async src => {
        resolvedCalls.push(src)
        return `data:image/png;base64,${encodeURIComponent(src)}`
      },
    })
    expect(resolvedCalls).toEqual([
      "./images/OTA升级.png",
      "images/dd.png",
      "./cell.png",
      "./cx.png",
    ])
    expect(richHtml).toContain(
      `<img src="data:image/png;base64,${encodeURIComponent("./images/OTA升级.png")}" alt="ota" width="400">`,
    )
    expect(richHtml).toContain(
      `<img src="data:image/png;base64,${encodeURIComponent("images/dd.png")}" alt="pct" style="width: 50%; height: auto">`,
    )
    expect(richHtml).toContain(
      `<img src="data:image/png;base64,${encodeURIComponent("./cell.png")}" alt="c" height="120" style="height: 120px">`,
    )
    expect(richHtml).toContain(
      `<img src="data:image/png;base64,${encodeURIComponent("./cx.png")}" alt="cx" width="200" height="100" style="height: 100px">`,
    )
    expect(richHtml).not.toContain('onerror="alert(1)"')
    expect(richHtml).not.toContain('src="javascript:')
  })
})
