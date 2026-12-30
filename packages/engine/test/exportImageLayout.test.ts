import { describe, expect, it, vi } from "vitest"
import { imageAlignDefault } from "../src/decorations/widgets/image"
import { exportHtml, exportRichHtml } from "../src/export/html"
import { imageHtml } from "../src/export/primitives"
import { EXPORT_BODY_CSS } from "../src/export/styles"
import { makeState } from "./helpers"

describe("export image sizing and alignment", () => {
  it("emits alignment rules in EXPORT_BODY_CSS", () => {
    expect(EXPORT_BODY_CSS).toContain(".omd-image-line--center { text-align: center; }")
    expect(EXPORT_BODY_CSS).toContain(".omd-image-line--right { text-align: right; }")
  })

  it("emits exact size attributes for every SafeHtmlImgSize combination in imageHtml", () => {
    expect(
      imageHtml({ src: "a.png", alt: "plain", title: null, size: null, align: null }),
    ).toBe('<img src="a.png" alt="plain">')
    expect(
      imageHtml({ src: "a.png", alt: "px", title: "Tip", size: { width: 400 }, align: null }),
    ).toBe('<img src="a.png" alt="px" title="Tip" width="400">')
    expect(
      imageHtml({ src: "a.png", alt: "pct", title: null, size: { width: "50%" }, align: null }),
    ).toBe('<img src="a.png" alt="pct" style="width: 50%; height: auto">')
    expect(
      imageHtml({ src: "a.png", alt: "box", title: null, size: { width: 400, height: 300 }, align: null }),
    ).toBe('<img src="a.png" alt="box" width="400" height="300" style="width: 400px; aspect-ratio: 400 / 300; height: auto">')
    expect(
      imageHtml({ src: "a.png", alt: "mix", title: null, size: { width: "50%", height: 240 }, align: null }),
    ).toBe('<img src="a.png" alt="mix" height="240" style="width: 50%; height: 240px">')
    expect(
      imageHtml({ src: "a.png", alt: "tall", title: null, size: { height: 180 }, align: null }),
    ).toBe('<img src="a.png" alt="tall" height="180" style="height: 180px">')
    expect(
      imageHtml({ src: "javascript:alert(1)", alt: "a < b", title: null, size: { width: 400 }, align: null }),
    ).toBe("a &lt; b")
  })

  it("exports Markdown pipe sizes for px, percent, and aspect-locked WxH in sync and rich export", async () => {
    const doc = [
      "![chip|400](a.png)",
      "",
      "![wafer|50%](b.png)",
      "",
      "![die|400x300](c.png)",
    ].join("\n")
    const state = makeState(doc)
    const syncHtml = exportHtml(state)
    const richHtml = await exportRichHtml(state, { includeReadyScript: false })

    for (const html of [syncHtml, richHtml]) {
      expect(html).toContain('<p><img src="a.png" alt="chip" width="400"></p>')
      expect(html).toContain('<p><img src="b.png" alt="wafer" style="width: 50%; height: auto"></p>')
      expect(html).toContain(
        '<p><img src="c.png" alt="die" width="400" height="300" style="width: 400px; aspect-ratio: 400 / 300; height: auto"></p>',
      )
    }
  })

  it("exports Markdown image paragraph alignment classes and omits class for left", async () => {
    const doc = [
      "![a|left](a.png)",
      "",
      "![b|center|400](b.png)",
      "",
      "![c|right|50%](c.png)",
    ].join("\n")
    const state = makeState(doc)
    const syncHtml = exportHtml(state)
    const richHtml = await exportRichHtml(state, { includeReadyScript: false })

    for (const html of [syncHtml, richHtml]) {
      expect(html).toContain('<p><img src="a.png" alt="a"></p>')
      expect(html).not.toContain("omd-image-line--left")
      expect(html).toContain('<p class="omd-image-line--center"><img src="b.png" alt="b" width="400"></p>')
      expect(html).toContain('<p class="omd-image-line--right"><img src="c.png" alt="c" style="width: 50%; height: auto"></p>')
    }
  })

  it("applies imageAlignDefault facet to unmarked image paragraphs and bare <img> blocks while allowing explicit |left override", async () => {
    const doc = [
      "![plain](plain.png)",
      "",
      "![left|left](left.png)",
      "",
      "![right|right](right.png)",
      "",
      '<img src="bare.png" width="400">',
      "",
      '<img src="bare-left.png" align="left" width="400">',
    ].join("\n")
    const state = makeState(doc, [imageAlignDefault.of("center")])
    const syncHtml = exportHtml(state)
    const richHtml = await exportRichHtml(state, { includeReadyScript: false })

    for (const html of [syncHtml, richHtml]) {
      expect(html).toContain('<p class="omd-image-line--center"><img src="plain.png" alt="plain"></p>')
      expect(html).toContain('<p><img src="left.png" alt="left"></p>')
      expect(html).toContain('<p class="omd-image-line--right"><img src="right.png" alt="right"></p>')
      expect(html).toContain('<div class="omd-image-line--center"><img src="bare.png" alt="" width="400"></div>')
      expect(html).toContain('<img src="bare-left.png" alt="" width="400">')
      expect(html).not.toContain('<div><img src="bare-left.png"')
    }
  })

  it("keeps prose-plus-image and list-marker paragraphs bare while aligning list continuation and quoted image paragraphs", async () => {
    const doc = [
      "See ![inline|center|200](inline.png) here.",
      "",
      "- ![marker|center](marker.png)",
      "",
      "1. item",
      "",
      "   ![cont|center](cont.png)",
      "",
      "2. item",
      "",
      "   ![cont-default](cont-default.png)",
      "",
      "> ![quoted](quoted.png)",
    ].join("\n")
    const state = makeState(doc, [imageAlignDefault.of("center")])
    const syncHtml = exportHtml(state)
    const richHtml = await exportRichHtml(state, { includeReadyScript: false })

    for (const html of [syncHtml, richHtml]) {
      expect(html).toContain('<p>See <img src="inline.png" alt="inline" width="200"> here.</p>')
      expect(html).toContain('<li> <p><img src="marker.png" alt="marker"></p></li>')
      expect(html).toContain('<p class="omd-image-line--center"><img src="cont.png" alt="cont"></p>')
      expect(html).toContain('<p class="omd-image-line--center"><img src="cont-default.png" alt="cont-default"></p>')
      expect(html).toContain('<blockquote> <p class="omd-image-line--center"><img src="quoted.png" alt="quoted"></p></blockquote>')
    }
  })

  it("exports multi-image HTML blocks with <br> separators, runs resolveImageSrc on every child, and degrades unsafe URLs to escaped alt", async () => {
    const doc = [
      '<p align="center"><img src="a.png" alt="A" width="45%"> <img src="b.png" alt="B" width="45%"><br><img src="c.png" alt="C &amp; D" width="90%"></p>',
      "",
      '<center><img src="solo.png" alt="solo" width="320"></center>',
      "",
      '<p align="left"><img src="left.png" alt="L"></p>',
      "",
      '<div align="right"><img src="right.png" alt="R"></div>',
      "",
      '<p align="center"><img src="javascript:alert(1)" alt="bad"></p>',
    ].join("\n")
    const state = makeState(doc)
    const syncHtml = exportHtml(state)

    expect(syncHtml).toContain(
      '<div class="omd-image-line--center"><img src="a.png" alt="A" style="width: 45%; height: auto"><img src="b.png" alt="B" style="width: 45%; height: auto"><br><img src="c.png" alt="C &amp; D" style="width: 90%; height: auto"></div>',
    )
    expect(syncHtml).toContain('<div class="omd-image-line--center"><img src="solo.png" alt="solo" width="320"></div>')
    expect(syncHtml).toContain('<div><img src="left.png" alt="L"></div>')
    expect(syncHtml).toContain('<div class="omd-image-line--right"><img src="right.png" alt="R"></div>')
    expect(syncHtml).not.toContain('src="javascript:')
    expect(syncHtml).toContain("&lt;p align=&quot;center&quot;&gt;")

    const resolved: string[] = []
    const resolveImageSrc = vi.fn(async (src: string) => {
      resolved.push(src)
      if (src === "c.png") return "javascript:alert(1)"
      return `data:image/png;base64,${src}`
    })
    const richHtml = await exportRichHtml(state, {
      includeReadyScript: false,
      resolveImageSrc,
    })

    expect(resolved).toEqual(["a.png", "b.png", "c.png", "solo.png", "left.png", "right.png"])
    expect(richHtml).toContain(
      '<div class="omd-image-line--center"><img src="data:image/png;base64,a.png" alt="A" style="width: 45%; height: auto"><img src="data:image/png;base64,b.png" alt="B" style="width: 45%; height: auto"><br>C &amp; D</div>',
    )
    expect(richHtml).toContain(
      '<div class="omd-image-line--center"><img src="data:image/png;base64,solo.png" alt="solo" width="320"></div>',
    )
    expect(richHtml).toContain('<div><img src="data:image/png;base64,left.png" alt="L"></div>')
    expect(richHtml).toContain('<div class="omd-image-line--right"><img src="data:image/png;base64,right.png" alt="R"></div>')
    expect(richHtml).not.toContain('src="javascript:')
    expect(richHtml).toContain("&lt;p align=&quot;center&quot;&gt;")
  })

  it("keeps bare <img> under default left byte-identical without wrapper div", async () => {
    const doc = '<img src="a.png" width="400">'
    const state = makeState(doc)
    const syncHtml = exportHtml(state)
    const richHtml = await exportRichHtml(state, { includeReadyScript: false })

    expect(syncHtml).toContain('<body><img src="a.png" alt="" width="400"></body>')
    expect(richHtml).toContain('<body><img src="a.png" alt="" width="400"></body>')
  })

  it("exports pipe-sized images inside GFM table cells and WxH images inside Complex Tables", async () => {
    const doc = [
      "| Shot | Box |",
      "| --- | --- |",
      "| ![alt\\|50%](a.png) | ![box\\|400x300](b.png) |",
      "",
      "<table>",
      "<tr>",
      '<td><img src="cx.png" alt="cx" width="200" height="100"></td>',
      "</tr>",
      "</table>",
    ].join("\n")
    const state = makeState(doc)
    const syncHtml = exportHtml(state)
    const richHtml = await exportRichHtml(state, {
      includeReadyScript: false,
      resolveImageSrc: async src => `data:image/png;base64,${src}`,
    })

    expect(syncHtml).toContain('<td><img src="a.png" alt="alt" style="width: 50%; height: auto"></td>')
    expect(syncHtml).toContain(
      '<td><img src="b.png" alt="box" width="400" height="300" style="width: 400px; aspect-ratio: 400 / 300; height: auto"></td>',
    )
    expect(syncHtml).toContain(
      '<td><img src="cx.png" alt="cx" width="200" height="100" style="width: 200px; aspect-ratio: 200 / 100; height: auto"></td>',
    )

    expect(richHtml).toContain(
      '<td><img src="data:image/png;base64,a.png" alt="alt" style="width: 50%; height: auto"></td>',
    )
    expect(richHtml).toContain(
      '<td><img src="data:image/png;base64,b.png" alt="box" width="400" height="300" style="width: 400px; aspect-ratio: 400 / 300; height: auto"></td>',
    )
    expect(richHtml).toContain(
      '<td><img src="data:image/png;base64,cx.png" alt="cx" width="200" height="100" style="width: 200px; aspect-ratio: 200 / 100; height: auto"></td>',
    )
  })
})
