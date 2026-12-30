import { history, isolateHistory, undo } from "@codemirror/commands"
import { syntaxTreeAvailable } from "@codemirror/language"
import { EditorState, Transaction } from "@codemirror/state"
import { EditorView } from "@codemirror/view"
import { describe, expect, it } from "vitest"
import { inspectImageTarget, planImageEdit, type ImageEdit } from "../src/format/imageEdit"
import { markdownLanguageSupport } from "../src/parse/markdown"
import { referenceIndexExtension } from "../src/semantic/references"
import { makeState } from "./helpers"

function applyEdit(doc: string, pos: number, edit: ImageEdit): string | null {
  const state = makeState(doc, [referenceIndexExtension])
  const spec = planImageEdit(state, pos, edit)
  if (!spec) return null
  return state.update(spec).state.doc.toString()
}

describe("planImageEdit — Markdown size edits", () => {
  it("sets px, percent, and WxH sizes and drops previous height on width resize", () => {
    expect(applyEdit("![chip](a.png)", 0, { size: { width: 400 } })).toBe("![chip|400](a.png)")
    expect(applyEdit("![chip](a.png)", 0, { size: { width: "50%" } })).toBe("![chip|50%](a.png)")
    expect(applyEdit("![chip](a.png)", 0, { size: { width: 400, height: 300 } })).toBe(
      "![chip|400x300](a.png)",
    )
    expect(applyEdit("![chip|400x300](a.png)", 0, { size: { width: 500 } })).toBe(
      "![chip|500](a.png)",
    )
  })

  it("clears size to null and preserves alignment and prose pipes", () => {
    expect(applyEdit("![chip|400](a.png)", 0, { size: null })).toBe("![chip](a.png)")
    expect(applyEdit("![chip|center|400](a.png)", 0, { size: { width: 600 } })).toBe(
      "![chip|center|600](a.png)",
    )
    expect(applyEdit("![chip|center|400](a.png)", 0, { size: null })).toBe("![chip|center](a.png)")
    expect(applyEdit("![chip|400|center](a.png)", 0, { size: { width: 500 } })).toBe(
      "![chip|center|500](a.png)",
    )
    expect(applyEdit("![A|B|400](a.png)", 0, { size: { width: 500 } })).toBe("![A|B|500](a.png)")
    expect(applyEdit("![A|B|400](a.png)", 0, { size: null })).toBe("![A|B](a.png)")
    expect(applyEdit("![foo\\\\|200](a.png)", 0, { size: { width: 400 } })).toBe("![foo\\\\|400](a.png)")
    expect(applyEdit("![foo\\\\|200](a.png)", 0, { size: null })).toBe("![foo\\\\](a.png)")
  })

  it("handles empty alt text, titles, and full reference images", () => {
    expect(applyEdit("![](a.png)", 0, { size: { width: "50%" } })).toBe("![|50%](a.png)")
    expect(applyEdit("![|50%](a.png)", 0, { size: null })).toBe("![](a.png)")
    expect(applyEdit('![chip|400](a.png "fig 1")', 0, { size: { width: 600 } })).toBe(
      '![chip|600](a.png "fig 1")',
    )

    const fullRef = "![alt|400][id]\n\n[id]: a.png"
    expect(applyEdit(fullRef, 0, { size: { width: 600 } })).toBe("![alt|600][id]\n\n[id]: a.png")
    expect(applyEdit(fullRef, 0, { size: null })).toBe("![alt][id]\n\n[id]: a.png")
  })

  it("rejects shortcut, collapsed, and unresolved reference images", () => {
    expect(applyEdit("![id]\n\n[id]: a.png", 0, { size: { width: 400 } })).toBeNull()
    expect(applyEdit("![id][]\n\n[id]: a.png", 0, { size: { width: 400 } })).toBeNull()
    expect(applyEdit("![alt][missing]", 0, { size: { width: 400 } })).toBeNull()
  })

  it("rejects images inside GFM tables", () => {
    const mdTable = "| col |\n| --- |\n| ![a](x.png) |"
    expect(applyEdit(mdTable, mdTable.indexOf("!["), { size: { width: 200 } })).toBeNull()

    const htmlTable = '| col |\n| --- |\n| <img src="x.png"> |'
    expect(applyEdit(htmlTable, htmlTable.indexOf("<img"), { size: { width: 200 } })).toBeNull()
  })

  it("returns null for no-op size edits and out-of-range sizes", () => {
    expect(applyEdit("![chip|400](a.png)", 0, { size: { width: 400 } })).toBeNull()
    expect(applyEdit("![chip](a.png)", 0, { size: null })).toBeNull()
    expect(applyEdit("![chip](a.png)", 0, { size: { width: 0 } })).toBeNull()
    expect(applyEdit("![chip](a.png)", 0, { size: { width: 10_001 } })).toBeNull()
    expect(applyEdit("![chip](a.png)", 0, { size: { width: "101%" as `${number}%` } })).toBeNull()
    expect(applyEdit("![chip|400](a.png)", 0, { size: { height: 300 } })).toBeNull()
    expect(applyEdit("![chip|400](a.png)", 0, { size: { width: "50%", height: 300 } })).toBeNull()
    expect(applyEdit("![chip|400](a.png)", 0, { size: {} })).toBeNull()
    expect(applyEdit('<img src="a.png" width="400">', 0, { size: {} })).toBeNull()
    expect(applyEdit('<img src="a.png">', 0, { size: { height: 300 } })).toBe(
      '<img src="a.png" height="300">',
    )
    expect(applyEdit('<img src="a.png">', 0, { size: { width: "50%", height: 300 } })).toBe(
      '<img src="a.png" width="50%" height="300">',
    )
  })
})

describe("planImageEdit — paragraph alignment edits", () => {
  it("aligns a single image paragraph and preserves existing size", () => {
    expect(applyEdit("![a](1.png)", 0, { align: "center" })).toBe("![a|center](1.png)")
    expect(applyEdit("![a|400](1.png)", 0, { align: "right" })).toBe("![a|right|400](1.png)")
    expect(applyEdit("![a|center|400](1.png)", 0, { align: null })).toBe("![a|400](1.png)")
    expect(applyEdit("![a|center](1.png)", 0, { align: "center" })).toBeNull()
  })

  it("fans out alignment across multi-image paragraphs", () => {
    const doc = "![a|left](1.png) ![b](2.png)"
    expect(applyEdit(doc, 0, { align: "center" })).toBe("![a|center](1.png) ![b|center](2.png)")
    expect(applyEdit(doc, doc.indexOf("![b"), { align: null })).toBe("![a](1.png) ![b](2.png)")
  })

  it("fans out alignment across mixed Markdown and HTML img paragraphs", () => {
    const doc = "![a|left|300](1.png) <img src='2.png' alt='two' loading=\"lazy\" />"
    expect(applyEdit(doc, 0, { align: "center" })).toBe(
      "![a|center|300](1.png) <img src='2.png' alt='two' loading=\"lazy\" align=\"center\" />",
    )
    const centered = "![a|center](1.png) <img align=\"center\" src='2.png' alt='two'>"
    expect(applyEdit(centered, centered.indexOf("<img"), { align: null })).toBe(
      "![a](1.png) <img src='2.png' alt='two'>",
    )
  })

  it("fails closed when any image in a paragraph is a shortcut reference", () => {
    const doc = "![a](1.png) ![ref]\n\n[ref]: 2.png"
    expect(applyEdit(doc, 0, { align: "center" })).toBeNull()
  })

  it("allows list continuation paragraphs and blockquotes, rejects list-mark lines and prose", () => {
    const continuation = "- item\n\n  ![](a.png)"
    expect(applyEdit(continuation, continuation.indexOf("!["), { align: "center" })).toBe(
      "- item\n\n  ![|center](a.png)",
    )

    const quoted = "> ![a](1.png)\n> ![b](2.png)"
    expect(applyEdit(quoted, quoted.indexOf("![a"), { align: "right" })).toBe(
      "> ![a|right](1.png)\n> ![b|right](2.png)",
    )

    const listFirstLine = "- ![](a.png)"
    expect(applyEdit(listFirstLine, listFirstLine.indexOf("!["), { align: "center" })).toBeNull()

    const withProse = "hello ![](a.png)"
    expect(applyEdit(withProse, withProse.indexOf("!["), { align: "center" })).toBeNull()
    expect(applyEdit(withProse, withProse.indexOf("!["), { size: { width: 200 } })).toBe(
      "hello ![|200](a.png)",
    )

    const proseHtml = 'hello <img src="a.png">'
    expect(applyEdit(proseHtml, proseHtml.indexOf("<img"), { align: "center" })).toBeNull()
    expect(applyEdit(proseHtml, proseHtml.indexOf("<img"), { size: { width: 200 } })).toBe(
      'hello <img src="a.png" width="200">',
    )

    const twoInlineImgs = '<img src="a.png"> <img src="b.png">'
    expect(applyEdit(twoInlineImgs, twoInlineImgs.indexOf('<img src="b'), { align: "right" })).toBe(
      '<img src="a.png" align="right"> <img src="b.png" align="right">',
    )
    expect(applyEdit(twoInlineImgs, twoInlineImgs.indexOf('<img src="b'), { size: { width: 180 } })).toBe(
      '<img src="a.png"> <img src="b.png" width="180">',
    )

    const inHeading = "# ![](a.png)"
    expect(applyEdit(inHeading, inHeading.indexOf("!["), { align: "center" })).toBeNull()

    const inLink = "[![](a.png)](https://example.com)"
    expect(applyEdit(inLink, inLink.indexOf("!["), { align: "center" })).toBeNull()
  })
})

describe("planImageEdit — HTML img tags and blocks", () => {
  it("preserves untouched attributes byte-identically and strips width, height, and style", () => {
    const inlineDoc =
      "text <img width=\"200\" src='a.png' height=\"100\" alt='A > B' title=\"t\" style=\"zoom: 50%\" loading='lazy' decoding=\"async\" />"
    const pos = inlineDoc.indexOf("<img")
    expect(applyEdit(inlineDoc, pos, { size: { width: 400 } })).toBe(
      "text <img src='a.png' alt='A > B' title=\"t\" loading='lazy' decoding=\"async\" width=\"400\" />",
    )
    expect(applyEdit(inlineDoc, pos, { size: null })).toBe(
      "text <img src='a.png' alt='A > B' title=\"t\" loading='lazy' decoding=\"async\" />",
    )
  })

  it("handles self-closing, void, and explicit close tags cleanly", () => {
    expect(applyEdit('<img src="a.png"/>', 0, { size: { width: "75%" } })).toBe(
      '<img src="a.png" width="75%"/>',
    )
    expect(applyEdit('<img src="a.png" />', 0, { size: { width: 320, height: 240 } })).toBe(
      '<img src="a.png" width="320" height="240" />',
    )
    expect(applyEdit('<img src="a.png">', 0, { size: { width: 320 } })).toBe(
      '<img src="a.png" width="320">',
    )
    const explicitClose = '<p><img src="a.png" width="100"></img></p>'
    expect(applyEdit(explicitClose, explicitClose.indexOf("<img"), { size: { width: 320 } })).toBe(
      '<p><img src="a.png" width="320"></img></p>',
    )
    expect(applyEdit(explicitClose, explicitClose.indexOf("<img"), { size: null })).toBe(
      '<p><img src="a.png"></img></p>',
    )
  })

  it("edits bare img HTMLBlock size and alignment", () => {
    expect(applyEdit('<img src="a.png" alt="pic">', 0, { align: "center" })).toBe(
      '<img src="a.png" alt="pic" align="center">',
    )
    expect(applyEdit('<img align="left" src="a.png" width="200">', 0, { align: "right" })).toBe(
      '<img align="right" src="a.png" width="200">',
    )
    expect(applyEdit('<img align="left" src="a.png" width="200">', 0, { align: null })).toBe(
      '<img src="a.png" width="200">',
    )
    expect(applyEdit('<img src="a.png">', 0, { align: null })).toBeNull()
  })

  it("resizes only the targeted img inside a multi-image wrapped HTMLBlock", () => {
    const doc =
      '<p align="center"><img src="a.png" width="200" style="width: 50%"> <img src=\'b.png\' alt=\'second\' loading="lazy"></p>'
    const firstPos = doc.indexOf('<img src="a.png"')
    const secondPos = doc.indexOf("<img src='b.png'")

    expect(applyEdit(doc, firstPos, { size: { width: 360 } })).toBe(
      '<p align="center"><img src="a.png" width="360"> <img src=\'b.png\' alt=\'second\' loading="lazy"></p>',
    )
    expect(applyEdit(doc, secondPos, { size: { width: "40%" } })).toBe(
      '<p align="center"><img src="a.png" width="200" style="width: 50%"> <img src=\'b.png\' alt=\'second\' loading="lazy" width="40%"></p>',
    )
    expect(applyEdit(doc, 0, { size: { width: 360 } })).toBeNull()
  })

  it("rewrites only wrapper open/close tags for alignment on p, div, and center blocks", () => {
    const pBlock = '<p align="center"><img src="a.png"> <img src="b.png"></p>'
    expect(applyEdit(pBlock, pBlock.indexOf("<img"), { align: "right" })).toBe(
      '<p align="right"><img src="a.png"> <img src="b.png"></p>',
    )
    expect(applyEdit(pBlock, pBlock.indexOf("<img"), { align: null })).toBe(
      '<p><img src="a.png"> <img src="b.png"></p>',
    )
    expect(applyEdit(pBlock, pBlock.indexOf("<img"), { align: "center" })).toBeNull()

    const divBlock = '<div align="left">\n  <img src="a.png">\n  <br>\n  <img src="b.png">\n</div>'
    expect(applyEdit(divBlock, divBlock.indexOf("<img"), { align: "center" })).toBe(
      '<div align="center">\n  <img src="a.png">\n  <br>\n  <img src="b.png">\n</div>',
    )
    expect(applyEdit(divBlock, divBlock.indexOf("<img"), { align: null })).toBe(
      '<div>\n  <img src="a.png">\n  <br>\n  <img src="b.png">\n</div>',
    )

    const centerBlock = '<center>\n  <img src="a.png" width="200">\n</center>'
    expect(applyEdit(centerBlock, centerBlock.indexOf("<img"), { align: "center" })).toBeNull()
    expect(applyEdit(centerBlock, centerBlock.indexOf("<img"), { align: "left" })).toBe(
      '<p align="left">\n  <img src="a.png" width="200">\n</p>',
    )
    expect(applyEdit(centerBlock, centerBlock.indexOf("<img"), { align: "right" })).toBe(
      '<p align="right">\n  <img src="a.png" width="200">\n</p>',
    )
    expect(applyEdit(centerBlock, centerBlock.indexOf("<img"), { align: null })).toBe(
      '<p>\n  <img src="a.png" width="200">\n</p>',
    )
  })
})

describe("planImageEdit — annotations, history isolation, and fail-closed guards", () => {
  it("annotates transactions with isolateHistory full and input.image and undoes in one step", () => {
    const initial = "![a](1.png) ![b](2.png)"
    const parent = document.createElement("div")
    document.body.appendChild(parent)
    const state = makeState(initial, [history(), referenceIndexExtension])
    const view = new EditorView({ state, parent })

    view.dispatch({
      changes: { from: initial.length, insert: "\n" },
      userEvent: "input.type",
    })
    const spec = planImageEdit(view.state, 0, { align: "center" })
    expect(spec).not.toBeNull()
    const tr = view.state.update(spec!)
    expect(tr.isUserEvent("input.image")).toBe(true)
    expect(tr.annotation(Transaction.userEvent)).toBe("input.image")
    expect(tr.annotation(isolateHistory)).toBe("full")
    view.dispatch(tr)

    expect(view.state.doc.toString()).toBe("![a|center](1.png) ![b|center](2.png)\n")
    expect(undo(view)).toBe(true)
    expect(view.state.doc.toString()).toBe("![a](1.png) ![b](2.png)\n")
    expect(undo(view)).toBe(true)
    expect(view.state.doc.toString()).toBe(initial)

    view.destroy()
    parent.remove()
  })

  it("fails closed when the syntax tree has not reached the target", () => {
    const prefix = "lorem ipsum dolor sit amet\n\n".repeat(400)
    const doc = `${prefix}![tail](a.png)`
    const pos = doc.lastIndexOf("![tail]")
    const state = EditorState.create({
      doc,
      extensions: [markdownLanguageSupport()],
    })
    expect(syntaxTreeAvailable(state, pos)).toBe(false)
    expect(planImageEdit(state, pos, { size: { width: 300 } })).toBeNull()
    expect(planImageEdit(state, pos, { align: "center" })).toBeNull()
  })

  it("fails closed on out-of-range offsets, unsafe HTML, non-image nodes, and fenced code", () => {
    const doc = "plain text\n\n```md\n![code](a.png)\n```"
    const state = makeState(doc, [referenceIndexExtension])
    expect(planImageEdit(state, -1, { size: { width: 200 } })).toBeNull()
    expect(planImageEdit(state, doc.length, { size: { width: 200 } })).toBeNull()
    expect(planImageEdit(state, 1.5, { size: { width: 200 } })).toBeNull()
    expect(planImageEdit(state, 0, { size: { width: 200 } })).toBeNull()
    expect(planImageEdit(state, doc.indexOf("![code]"), { size: { width: 200 } })).toBeNull()

    expect(applyEdit('<img src="javascript:alert(1)">', 0, { size: { width: 200 } })).toBeNull()
    expect(applyEdit('<img src="a.png" onclick="x()">', 0, { align: "center" })).toBeNull()
    expect(applyEdit('<div style="text-align:center"><img src="a.png"></div>', 31, { align: "left" })).toBeNull()
    expect(applyEdit('<p>text <img src="a.png"></p>', 8, { size: { width: 200 } })).toBeNull()
  })
})

describe("inspectImageTarget", () => {
  it("reports capabilities for inline, full-ref, shortcut/collapsed, mixed-paragraph, and HTML targets", () => {
    const standalone = makeState("![chip|center|400](a.png)", [referenceIndexExtension])
    expect(inspectImageTarget(standalone, 0)).toEqual({
      pos: 0,
      currentSize: { width: 400 },
      explicitAlign: "center",
      canResize: true,
      canAlign: true,
    })

    const withProse = makeState("See ![chip|300](a.png) here", [referenceIndexExtension])
    const prosePos = withProse.doc.toString().indexOf("![")
    expect(inspectImageTarget(withProse, prosePos)).toEqual({
      pos: prosePos,
      currentSize: { width: 300 },
      explicitAlign: null,
      canResize: true,
      canAlign: false,
    })

    const shortcut = makeState("![id]\n\n[id]: a.png", [referenceIndexExtension])
    expect(inspectImageTarget(shortcut, 0)).toEqual({
      pos: 0,
      currentSize: null,
      explicitAlign: null,
      canResize: false,
      canAlign: false,
    })

    const collapsed = makeState("![id][]\n\n[id]: a.png", [referenceIndexExtension])
    expect(inspectImageTarget(collapsed, 0)).toEqual({
      pos: 0,
      currentSize: null,
      explicitAlign: null,
      canResize: false,
      canAlign: false,
    })

    const mixedWithShortcut = makeState("![a|center](1.png) ![ref]\n\n[ref]: 2.png", [referenceIndexExtension])
    expect(inspectImageTarget(mixedWithShortcut, 0)).toEqual({
      pos: 0,
      currentSize: null,
      explicitAlign: null,
      canResize: true,
      canAlign: false,
    })

    const htmlBlock = makeState(
      '<p align="right"><img src="a.png" width="200"> <img src="b.png" width="50%"></p>',
      [referenceIndexExtension],
    )
    const secondImgPos = htmlBlock.doc.toString().indexOf('<img src="b.png"')
    expect(inspectImageTarget(htmlBlock, secondImgPos)).toEqual({
      pos: secondImgPos,
      currentSize: { width: "50%" },
      explicitAlign: "right",
      canResize: true,
      canAlign: true,
    })
    expect(inspectImageTarget(htmlBlock, 0)).toBeNull()

    const htmlTagInProse = makeState('text <img src="a.png" width="240">', [referenceIndexExtension])
    const tagPos = htmlTagInProse.doc.toString().indexOf("<img")
    expect(inspectImageTarget(htmlTagInProse, tagPos)).toEqual({
      pos: tagPos,
      currentSize: { width: 240 },
      explicitAlign: null,
      canResize: true,
      canAlign: false,
    })

    const tableDoc = "| col |\n| --- |\n| ![a](x.png) |"
    const tableState = makeState(tableDoc, [referenceIndexExtension])
    expect(inspectImageTarget(tableState, tableDoc.indexOf("!["))).toBeNull()
  })
})
