import { forceParsing, syntaxTree } from "@codemirror/language"
import { EditorState } from "@codemirror/state"
import { EditorView } from "@codemirror/view"
import { describe, expect, it, vi } from "vitest"
import { drainPendingLiveBuild } from "../src/decorations/build"
import { HtmlImageBlockWidget } from "../src/decorations/widgets/htmlImageBlock"
import {
  clearImageDimensionsCacheForTest,
  imageElement,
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
import {
  MAX_HTML_IMG_BLOCK_CHARS,
  MAX_HTML_IMG_BLOCK_ITEMS,
  parseSafeHtmlImageBlock,
} from "../src/semantic/htmlImg"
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
  it("parses safe quoted, unquoted, self-closing, multi-line, and immediate-closing <img> tags with attribute spans", () => {
    const raw1 = '<img src="./images/OTA升级.png" width="400">'
    const parsed1 = parseSafeHtmlImgTag(raw1)
    expect(parsed1).toEqual({
      src: "./images/OTA升级.png",
      alt: "",
      title: null,
      size: { width: 400 },
      align: null,
      loading: null,
      decoding: null,
      attrs: [
        { name: "src", from: 5, to: 29, value: "./images/OTA升级.png" },
        { name: "width", from: 30, to: 41, value: "400" },
      ],
    })
    expect(parsed1?.attrs.map(a => raw1.slice(a.from, a.to))).toEqual([
      'src="./images/OTA升级.png"',
      'width="400"',
    ])

    const raw2 = '  <img src="images/dd.png" alt="demo &amp; &#x41;" width="50%" />  '
    const parsed2 = parseSafeHtmlImgTag(raw2)
    expect(parsed2).toEqual({
      src: "images/dd.png",
      alt: "demo & A",
      title: null,
      size: { width: "50%" },
      align: null,
      loading: null,
      decoding: null,
      attrs: [
        { name: "src", from: 7, to: 26, value: "images/dd.png" },
        { name: "alt", from: 27, to: 50, value: "demo & A" },
        { name: "width", from: 51, to: 62, value: "50%" },
      ],
    })
    expect(parsed2?.attrs.map(a => raw2.slice(a.from, a.to))).toEqual([
      'src="images/dd.png"',
      'alt="demo &amp; &#x41;"',
      'width="50%"',
    ])

    const raw3 = "<IMG\n  SRC='a.png?x=1&amp;y=2'\n  ALT='pic'\n  TITLE='Tip &quot;1&quot;'\n  WIDTH='640px'\n  HEIGHT='360px'\n  LOADING='EAGER'\n  DECODING='SYNC'></IMG>\n"
    const parsed3 = parseSafeHtmlImgTag(raw3)
    expect(parsed3).toMatchObject({
      src: "a.png?x=1&y=2",
      alt: "pic",
      title: 'Tip "1"',
      size: { width: 640, height: 360 },
      align: null,
      loading: "eager",
      decoding: "sync",
    })
    expect(parsed3?.attrs.map(a => raw3.slice(a.from, a.to))).toEqual([
      "SRC='a.png?x=1&amp;y=2'",
      "ALT='pic'",
      "TITLE='Tip &quot;1&quot;'",
      "WIDTH='640px'",
      "HEIGHT='360px'",
      "LOADING='EAGER'",
      "DECODING='SYNC'",
    ])

    const raw4 = "<img src=images/dd.png width=320 height=240 loading=lazy decoding=async>"
    const parsed4 = parseSafeHtmlImgTag(raw4)
    expect(parsed4).toMatchObject({
      src: "images/dd.png",
      alt: "",
      title: null,
      size: { width: 320, height: 240 },
      align: null,
      loading: "lazy",
      decoding: "async",
    })
    expect(parsed4?.attrs.map(a => raw4.slice(a.from, a.to))).toEqual([
      "src=images/dd.png",
      "width=320",
      "height=240",
      "loading=lazy",
      "decoding=async",
    ])

    expect(
      parseSafeHtmlImgTag('<img src="data:image/png;base64,iVBORw0KGgo=" alt="dot" width="1" height="10000">'),
    ).toMatchObject({
      src: "data:image/png;base64,iVBORw0KGgo=",
      alt: "dot",
      size: { width: 1, height: 10_000 },
      align: null,
    })
  })

  it("parses align and closed-whitelist style declarations with precedence", () => {
    expect(parseSafeHtmlImgTag('<img src="a.png" align="left">')).toMatchObject({ align: "left", size: null })
    expect(parseSafeHtmlImgTag('<img src="a.png" align="CENTER">')).toMatchObject({ align: "center", size: null })
    expect(parseSafeHtmlImgTag('<img src="a.png" align=" right ">')).toMatchObject({ align: "right", size: null })

    expect(parseSafeHtmlImgTag('<img src="a.png" style="width:400px">')).toMatchObject({
      size: { width: 400 },
    })
    expect(parseSafeHtmlImgTag('<img src="a.png" style="width: 50%; height: 240px;">')).toMatchObject({
      size: { width: "50%", height: 240 },
    })
    expect(parseSafeHtmlImgTag('<img src="a.png" style="WIDTH: 320; HEIGHT: 180;">')).toMatchObject({
      size: { width: 320, height: 180 },
    })
    expect(parseSafeHtmlImgTag('<img src="a.png" style="zoom: 50%">')).toMatchObject({
      size: { width: "50%" },
    })
    expect(parseSafeHtmlImgTag('<img src="a.png" style="zoom: 1%">')).toMatchObject({
      size: { width: "1%" },
    })
    expect(parseSafeHtmlImgTag('<img src="a.png" style="zoom: 100%">')).toMatchObject({
      size: { width: "100%" },
    })
    expect(parseSafeHtmlImgTag('<img src="a.png" style="zoom: 0.5">')).toMatchObject({
      size: { width: "50%" },
    })
    expect(parseSafeHtmlImgTag('<img src="a.png" style="zoom: .33">')).toMatchObject({
      size: { width: "33%" },
    })
    expect(parseSafeHtmlImgTag('<img src="a.png" style="zoom: 0.01">')).toMatchObject({
      size: { width: "1%" },
    })
    expect(parseSafeHtmlImgTag('<img src="a.png" style="zoom: 1">')).toMatchObject({
      size: { width: "100%" },
    })
    expect(parseSafeHtmlImgTag('<img src="a.png" style="zoom: 1.0">')).toMatchObject({
      size: { width: "100%" },
    })

    expect(parseSafeHtmlImgTag('<img src="a.png" width="200" style="width: 400px">')).toMatchObject({
      size: { width: 400 },
    })
    expect(parseSafeHtmlImgTag('<img src="a.png" style="width: 400px" width="200">')).toMatchObject({
      size: { width: 400 },
    })
    expect(parseSafeHtmlImgTag('<img src="a.png" width="200" style="width: auto">')).toMatchObject({
      size: null,
    })
    expect(parseSafeHtmlImgTag('<img src="a.png" width="200" height="100" style="height: AUTO">')).toMatchObject({
      size: { width: 200 },
    })
    expect(parseSafeHtmlImgTag('<img src="a.png" width="200" style="zoom: 50%">')).toMatchObject({
      size: { width: 200 },
    })
    expect(parseSafeHtmlImgTag('<img src="a.png" style="width: 400px; zoom: 50%">')).toMatchObject({
      size: { width: 400 },
    })
    expect(parseSafeHtmlImgTag('<img src="a.png" height="120" style="zoom: 60%">')).toMatchObject({
      size: { width: "60%", height: 120 },
    })
    expect(parseSafeHtmlImgTag('<img src="a.png" width="200" style="width: auto; zoom: 50%">')).toMatchObject({
      size: null,
    })
  })

  it("rejects unknown/duplicate attributes, unsafe URLs, invalid align/style/dimensions, extra tags, and oversized input", () => {
    const rejected = [
      "<img>",
      '<img alt="no-src">',
      '<img src="">',
      '<img src="   ">',
      '<img src="a.png" src="b.png">',
      '<img src="a.png" width="100" WIDTH="200">',
      '<img src="a.png" align="center" ALIGN="left">',
      '<img src="a.png" align="middle">',
      '<img src="a.png" align="top">',
      '<img src="a.png" align="bottom">',
      '<img src="a.png" align="">',
      '<img src="a.png" onerror="alert(1)">',
      '<img src="a.png" onload="alert(1)">',
      '<img src="a.png" onclick="alert(1)">',
      '<img src="a.png" style="color:red">',
      '<img src="a.png" style="width:400px; color:red">',
      '<img src="a.png" style="background:url(x)">',
      '<img src="a.png" style="width:calc(50%)">',
      '<img src="a.png" style="width:expression(alert(1))">',
      '<img src="a.png" style="width:400px !important">',
      '<img src="a.png" style="width:400px /* comment */">',
      '<img src="a.png" style="width:400px; width:500px">',
      '<img src="a.png" style="width">',
      '<img src="a.png" style="width:">',
      '<img src="a.png" style=":400px">',
      '<img src="a.png" style="zoom:0%">',
      '<img src="a.png" style="zoom:101%">',
      '<img src="a.png" style="zoom:0">',
      '<img src="a.png" style="zoom:0.0">',
      '<img src="a.png" style="zoom:0.004">',
      '<img src="a.png" style="zoom:1.5">',
      '<img src="a.png" style="zoom:-0.5">',
      '<img src="a.png" style="zoom:50px">',
      '<img src="a.png" style="width:50vw">',
      '<img src="a.png" style="height:50%">',
      '<img src="a.png" style="width:400px&#0;">',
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

describe("parseSafeHtmlImageBlock", () => {
  it("parses bare <img> blocks with exact trimmed spans and item-relative attr offsets", () => {
    const raw = '  <img src="a.png" align="center" width="300" />  '
    const block = parseSafeHtmlImageBlock(raw)
    expect(block).not.toBeNull()
    expect(block?.tag).toBeNull()
    expect(block?.align).toBe("center")
    expect(block?.open).toBeNull()
    expect(block?.close).toBeNull()
    expect(block?.items).toHaveLength(1)
    const item = block!.items[0]!
    expect(item.breakBefore).toBe(false)
    expect(raw.slice(item.from, item.to)).toBe('<img src="a.png" align="center" width="300" />')
    expect(
      item.parts.attrs.map(a => raw.slice(item.from + a.from, item.from + a.to)),
    ).toEqual(['src="a.png"', 'align="center"', 'width="300"'])
  })

  it("parses <center>, <p>, and <div> wrappers with 1..16 images, <br> breaks, and exact spans", () => {
    const centerRaw = '  <center>\n  <img src="a.png" width="400">\n</CENTER>  '
    const centerBlock = parseSafeHtmlImageBlock(centerRaw)
    expect(centerBlock).not.toBeNull()
    expect(centerBlock?.tag).toBe("center")
    expect(centerBlock?.align).toBe("center")
    expect(centerRaw.slice(centerBlock!.open!.from, centerBlock!.open!.to)).toBe("<center>")
    expect(centerRaw.slice(centerBlock!.close!.from, centerBlock!.close!.to)).toBe("</CENTER>")
    expect(centerBlock?.items).toHaveLength(1)
    expect(centerRaw.slice(centerBlock!.items[0]!.from, centerBlock!.items[0]!.to)).toBe(
      '<img src="a.png" width="400">',
    )

    const pRaw = [
      '<p align="center">',
      '  <img src="a.png" alt="a > b" width="45%" />',
      '  <img src="b.png" width="45%"></img>',
      '  <br />',
      '  <img src="c.png" style="zoom: 50%">',
      "</p>",
    ].join("\n")
    const pBlock = parseSafeHtmlImageBlock(pRaw)
    expect(pBlock).not.toBeNull()
    expect(pBlock?.tag).toBe("p")
    expect(pBlock?.align).toBe("center")
    expect(pRaw.slice(pBlock!.open!.from, pBlock!.open!.to)).toBe('<p align="center">')
    expect(pRaw.slice(pBlock!.close!.from, pBlock!.close!.to)).toBe("</p>")
    expect(pBlock?.items).toHaveLength(3)
    expect(pBlock!.items.map(it => pRaw.slice(it.from, it.to))).toEqual([
      '<img src="a.png" alt="a > b" width="45%" />',
      '<img src="b.png" width="45%"></img>',
      '<img src="c.png" style="zoom: 50%">',
    ])
    expect(pBlock!.items.map(it => it.breakBefore)).toEqual([false, false, true])
    expect(pBlock!.items[0]!.parts.alt).toBe("a > b")
    expect(pBlock!.items[2]!.parts.size).toEqual({ width: "50%" })
    for (const item of pBlock!.items) {
      for (const attr of item.parts.attrs) {
        expect(pRaw.slice(item.from + attr.from, item.from + attr.to)).toMatch(/^[a-zA-Z]+=/)
      }
    }

    expect(parseSafeHtmlImageBlock('<p align="left"><img src="a.png"></p>')).toMatchObject({
      tag: "p",
      align: "left",
    })
    expect(parseSafeHtmlImageBlock("<div align=RIGHT><img src='a.png'><br><img src='b.png'></div>")).toMatchObject({
      tag: "div",
      align: "right",
    })
    expect(parseSafeHtmlImageBlock('<div><img src="a.png"></div>')).toMatchObject({
      tag: "div",
      align: null,
    })

    const maxItemsRaw = `<div>${Array.from({ length: MAX_HTML_IMG_BLOCK_ITEMS }, (_, idx) => `<img src="${idx}.png">`).join("<br/>")}</div>`
    const maxItemsBlock = parseSafeHtmlImageBlock(maxItemsRaw)
    expect(maxItemsBlock?.items).toHaveLength(MAX_HTML_IMG_BLOCK_ITEMS)
    expect(maxItemsBlock?.items[0]?.breakBefore).toBe(false)
    expect(maxItemsBlock?.items[1]?.breakBefore).toBe(true)
  })

  it("rejects unsafe wrappers, inner text/comments/tags, mismatched closes, invalid children, and limit breaches", () => {
    const tooManyItems = `<div>${Array.from({ length: MAX_HTML_IMG_BLOCK_ITEMS + 1 }, (_, idx) => `<img src="${idx}.png">`).join("")}</div>`
    const oversizedBlock = `<p>${`<img src="a.png" alt="${"x".repeat(1200)}">`.repeat(14)}</p>`
    expect(oversizedBlock.length).toBeGreaterThan(MAX_HTML_IMG_BLOCK_CHARS)
    const oversizedChild = `<p><img src="a.png" alt="${"x".repeat(MAX_HTML_IMG_TAG_CHARS)}"></p>`

    const rejected = [
      "",
      "<p>no image here</p>",
      '<p><img src="a.png">\0</p>',
      '<center align="center"><img src="a.png"></center>',
      '<p style="text-align:center"><img src="a.png"></p>',
      '<div class="center"><img src="a.png"></div>',
      '<div id="gallery"><img src="a.png"></div>',
      '<p onclick="alert(1)"><img src="a.png"></p>',
      '<p align="center" align="left"><img src="a.png"></p>',
      '<p align="middle"><img src="a.png"></p>',
      '<p align="center"><img src="a.png"></div>',
      '<p align="center"><img src="a.png">',
      '<p align="center"><img src="a.png"></p> trailing',
      '<p align="center"><img src="a.png"></p><p align="center"><img src="b.png"></p>',
      '<p align="center">caption <img src="a.png"></p>',
      '<p align="center"><img src="a.png"> caption</p>',
      '<p align="center"><img src="a.png"><!-- comment --></p>',
      '<p align="center"><a href="x"><img src="a.png"></a></p>',
      '<p align="center"><span><img src="a.png"></span></p>',
      '<p align="center"><br class="x"><img src="a.png"></p>',
      "<center></center>",
      '<p align="center"><br></p>',
      '<p align="center"><img src="a.png" onerror="alert(1)"></p>',
      '<p align="center"><img src="a.png" style="color:red"></p>',
      '<p align="center"><img src="a.png"/></img></p>',
      '<img src="a.png"><img src="b.png">',
      tooManyItems,
      oversizedBlock,
      oversizedChild,
    ]
    for (const raw of rejected) {
      expect(parseSafeHtmlImageBlock(raw), raw.slice(0, 80)).toBeNull()
    }
  })
})

describe("explicit HTML <img> sizing in imageElement and ImageWidget", () => {
  it("preserves explicit pixel and percentage dimensions across img.onload while still caching natural dimensions", () => {
    clearImageDimensionsCacheForTest()

    const pxImg = imageElement(
      { src: "OTA.png", alt: "", title: null, size: { width: 400 }, align: null },
      { resolvedSrc: "omdasset://localhost/t/OTA.png", cached: true },
    )
    Object.defineProperty(pxImg, "naturalWidth", { value: 1920, configurable: true })
    Object.defineProperty(pxImg, "naturalHeight", { value: 1080, configurable: true })
    expect(pxImg.width).toBe(400)
    expect(pxImg.style.width).toBe("400px")
    expect(pxImg.style.height).toBe("auto")

    pxImg.onload?.(new Event("load"))
    expect(pxImg.width).toBe(400)
    expect(pxImg.style.width).toBe("400px")
    expect(pxImg.style.height).toBe("auto")
    expect(peekCachedImageDimensions("omdasset://localhost/t/OTA.png")).toEqual({ width: 1920, height: 1080 })

    const warmPxImg = imageElement(
      { src: "OTA.png", alt: "", title: null, size: { width: 400 }, align: null },
      { resolvedSrc: "omdasset://localhost/t/OTA.png", cached: true },
    )
    expect(warmPxImg.width).toBe(400)
    expect(warmPxImg.height).not.toBe(1080)

    const pctImg = imageElement(
      { src: "pct.png", alt: "", title: null, size: { width: "50%" }, align: null },
      { resolvedSrc: "omdasset://localhost/t/pct.png", cached: true },
    )
    Object.defineProperty(pctImg, "naturalWidth", { value: 1200, configurable: true })
    Object.defineProperty(pctImg, "naturalHeight", { value: 800, configurable: true })
    expect(pctImg.style.width).toBe("50%")
    expect(pctImg.style.height).toBe("auto")
    pctImg.onload?.(new Event("load"))
    expect(pctImg.style.width).toBe("50%")
    expect(pctImg.width).not.toBe(1200)

    const fixedImg = imageElement(
      { src: "box.png", alt: "", title: null, size: { width: 320, height: 200 }, align: null },
      { resolvedSrc: "omdasset://localhost/t/box.png", cached: true },
    )
    expect(fixedImg.width).toBe(320)
    expect(fixedImg.height).toBe(200)
    expect(fixedImg.style.width).toBe("320px")
    expect(fixedImg.style.aspectRatio).toBe("320 / 200")
    expect(fixedImg.style.height).toBe("auto")
  })

  it("includes size equality in ImageWidget.eq", () => {
    const mk = (size: { width?: number | `${number}%`; height?: number } | null) =>
      new ImageWidget({ src: "a.png", alt: "alt", title: null, size, align: null }, "/a.png")
    const a = mk({ width: 400 })
    expect(a.eq(mk({ width: 400 }))).toBe(true)
    expect(a.eq(mk({ width: "50%" }))).toBe(false)
    expect(a.eq(mk({ width: 400, height: 300 }))).toBe(false)
    expect(a.eq(mk(null))).toBe(false)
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
      { type: "image", src: "cat.png", alt: "cat", title: null, size: { width: 80 }, align: null },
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
    expect(syncHtml).toContain(
      '<img src="./cx.png" alt="cx" width="200" height="100" style="width: 200px; aspect-ratio: 200 / 100; height: auto">',
    )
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
      `<img src="data:image/png;base64,${encodeURIComponent("./cx.png")}" alt="cx" width="200" height="100" style="width: 200px; aspect-ratio: 200 / 100; height: auto">`,
    )
    expect(richHtml).not.toContain('onerror="alert(1)"')
    expect(richHtml).not.toContain('src="javascript:')
  })

  it("renders multi-image HtmlImageBlockWidget with breakBefore, data-omd-image-offset, effectiveAlign classes, eq invalidation, and table cell markdown image size", () => {
    const raw = '<p align="center"><img src="a.png" width="200"><br><img src="b.png" width="50%"></p>'
    const block = parseSafeHtmlImageBlock(raw)!
    const wCenter = new HtmlImageBlockWidget(raw, 0, block, ["v1/a.png", "v1/b.png"], "center")
    const wRight = new HtmlImageBlockWidget(raw, 0, block, ["v1/a.png", "v1/b.png"], "right")
    const wLeft = new HtmlImageBlockWidget(raw, 0, block, ["v1/a.png", "v1/b.png"], "left")
    const wResolved = new HtmlImageBlockWidget(raw, 0, block, ["v1/a.png", "v2/b.png"], "center")

    expect(wCenter.eq(new HtmlImageBlockWidget(raw, 10, block, ["v1/a.png", "v1/b.png"], "center"))).toBe(true)
    expect(wCenter.eq(wRight)).toBe(false)
    expect(wCenter.eq(wResolved)).toBe(false)

    const fakeView = { state: { facet: () => null } } as unknown as EditorView
    const centerDom = wCenter.toDOM(fakeView)
    expect(centerDom.classList.contains("omd-html-image")).toBe(true)
    expect(centerDom.classList.contains("omd-image-line--center")).toBe(true)
    const body = centerDom.querySelector(".omd-block-body")!
    expect(body.querySelectorAll("br")).toHaveLength(1)
    const imgs = Array.from(body.querySelectorAll<HTMLImageElement>("img.omd-image"))
    expect(imgs).toHaveLength(2)
    expect(imgs[0]?.dataset.omdImageOffset).toBe(String(block.items[0]?.from))
    expect(imgs[1]?.dataset.omdImageOffset).toBe(String(block.items[1]?.from))
    expect(imgs[0]?.width).toBe(200)
    expect(imgs[1]?.style.width).toBe("50%")

    const leftDom = wLeft.toDOM(fakeView)
    expect(leftDom.classList.contains("omd-html-image")).toBe(true)
    expect(leftDom.classList.contains("omd-image-line--left")).toBe(false)
    expect(leftDom.classList.contains("omd-image-line--center")).toBe(false)

    const host = document.createElement("div")
    renderEditableCell(host, "See ![chip\\|320x200](chip.png)", 0, {
      pipeEscapes: "gfm-table",
      resolveSrc: s => `asset://${s}`,
    })
    const cellImg = host.querySelector<HTMLImageElement>("img.omd-image")
    expect(cellImg?.getAttribute("src")).toBe("asset://chip.png")
    expect(cellImg?.width).toBe(320)
    expect(cellImg?.height).toBe(200)
    expect(cellImg?.style.aspectRatio).toBe("320 / 200")
    expect(cellImg?.style.height).toBe("auto")
  })

  it("renders wrapped HTML image blocks with leading <br> or >128-char leading whitespace in preview", () => {
    const doc = [
      '<center><br><img src="a.png"></center>',
      "",
      `<div align="center">${" ".repeat(115)}<img src="b.png"></div>`,
      "",
      "tail",
    ].join("\n")
    const { view, errors, cleanup } = mountEditor(doc)
    try {
      expect(errors).toEqual([])
      const blocks = Array.from(view.dom.querySelectorAll<HTMLElement>(".omd-html-image"))
      expect(blocks).toHaveLength(2)
      const srcs = blocks.map(el => el.querySelector<HTMLImageElement>("img.omd-image")?.dataset.omdSrc)
      expect(srcs).toEqual(["a.png", "b.png"])
    } finally {
      cleanup()
    }
  })
})
