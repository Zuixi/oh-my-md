import { describe, expect, it } from "vitest"
import type { SyntaxNode } from "@lezer/common"
import { markdownLanguageSupport } from "../src/parse/markdown"
import { headingPlainText } from "../src/semantic/heading"
import {
  imageParagraph,
  imageParts,
} from "../src/semantic/image"
import { isValidSafeHtmlImgSize, splitImageLabel } from "../src/semantic/imageLayout"
import {
  imageLabelSupportsModifiers,
  labelRange,
  visibleInlineText,
} from "../src/semantic/inlineText"
import { stringReferenceContext, type MarkdownReferenceContext } from "../src/semantic/references"

const parser = markdownLanguageSupport().language.parser

function requireNode(source: string, name: string, index = 0): SyntaxNode {
  const nodes: SyntaxNode[] = []
  parser.parse(source).iterate({
    enter(ref) {
      if (ref.name === name) nodes.push(ref.node)
    },
  })
  const node = nodes[index]
  if (!node) throw new Error(`no ${name} #${index} in ${JSON.stringify(source)}`)
  return node
}

function parts(source: string, name = "Image", index = 0) {
  return imageParts(requireNode(source, name, index), stringReferenceContext(source))
}

function paragraph(source: string, index = 0) {
  return imageParagraph(requireNode(source, "Paragraph", index), stringReferenceContext(source))
}

function boundedContext(source: string, node: SyntaxNode): MarkdownReferenceContext {
  const context = stringReferenceContext(source)
  return {
    sliceString(from, to) {
      if (from < node.from || to > node.to) {
        throw new Error(`read [${from},${to}) outside node [${node.from},${node.to})`)
      }
      return source.slice(from, to)
    },
    resolveReference: label => context.resolveReference(label),
  }
}

describe("imageParts", () => {
  const cases = [
    { source: "![plain](a.png)", alt: "plain", src: "a.png", title: null },
    { source: "![a *b* &amp; c](a.png \"caption\")", alt: "a b & c", src: "a.png", title: "caption" },
    { source: "![ref][id]\n\n[id]: img.png \"title\"", alt: "ref", src: "img.png", title: "title" },
    { source: "![](empty.png)", alt: "", src: "empty.png", title: null },
  ]

  for (const { source, alt, src, title } of cases) {
    it(`reads ${JSON.stringify(source)}`, () => {
      expect(imageParts(requireNode(source, "Image"), stringReferenceContext(source))).toEqual({
        alt,
        src,
        title,
        size: null,
        align: null,
      })
    })
  }

  it("resolves a collapsed reference image by its own alt text", () => {
    const source = "![ref][]\n\n[ref]: c.png"
    expect(imageParts(requireNode(source, "Image"), stringReferenceContext(source))).toEqual({
      alt: "ref",
      src: "c.png",
      title: null,
      size: null,
      align: null,
    })
  })

  it("resolves a shortcut reference image", () => {
    const source = "![ref]\n\n[ref]: s.png"
    expect(imageParts(requireNode(source, "Image"), stringReferenceContext(source))).toEqual({
      alt: "ref",
      src: "s.png",
      title: null,
      size: null,
      align: null,
    })
  })

  it("matches reference labels case-insensitively", () => {
    const source = "![Ref][ID]\n\n[id]: ci.png"
    expect(imageParts(requireNode(source, "Image"), stringReferenceContext(source))).toEqual({
      alt: "Ref",
      src: "ci.png",
      title: null,
      size: null,
      align: null,
    })
  })

  it("keeps an empty alt empty", () => {
    expect(parts("![](empty.png)")?.alt).toBe("")
  })

  it("returns null for an unresolved reference image", () => {
    expect(parts("![x][missing]")).toBeNull()
  })

  it("returns null for a shortcut reference image without a definition", () => {
    expect(parts("![x]")).toBeNull()
  })

  it("returns null for a node that is not an image", () => {
    const source = "[a](u)"
    expect(imageParts(requireNode(source, "Link"), stringReferenceContext(source))).toBeNull()
  })

  it("never reads outside the supplied bounded context", () => {
    const source = "![x|center|400][missing]\n\n[missing]: https://elsewhere.example"
    const node = requireNode(source, "Image")
    expect(imageParts(node, boundedContext(source, node))).toEqual({
      alt: "x",
      src: "https://elsewhere.example",
      title: null,
      size: { width: 400 },
      align: "center",
    })

    const inline = "![a *b*|50%](a.png)"
    const inlineNode = requireNode(inline, "Image")
    expect(imageParts(inlineNode, boundedContext(inline, inlineNode))).toEqual({
      alt: "a b",
      src: "a.png",
      title: null,
      size: { width: "50%" },
      align: null,
    })
  })

  it("drops hard-break markers and resolves emoji inside image alt text", () => {
    expect(parts("![a\\\nb :smile:](a.png)")?.alt).toBe("a\nb 😄")
  })

  it("keeps a URL-shaped alt text intact and resolves the real image src", () => {
    expect(parts("![https://alt.example](photo.png)")).toEqual({
      alt: "https://alt.example",
      src: "photo.png",
      title: null,
      size: null,
      align: null,
    })
  })

  it("parses all size and alignment modifier token forms and orders", () => {
    expect(parts("![chip|400](a.png)")).toEqual({
      src: "a.png",
      alt: "chip",
      title: null,
      size: { width: 400 },
      align: null,
    })
    expect(parts("![chip|400px](a.png)")).toEqual({
      src: "a.png",
      alt: "chip",
      title: null,
      size: { width: 400 },
      align: null,
    })
    expect(parts("![chip|50%](a.png)")).toEqual({
      src: "a.png",
      alt: "chip",
      title: null,
      size: { width: "50%" },
      align: null,
    })
    expect(parts("![chip|400x300](a.png)")).toEqual({
      src: "a.png",
      alt: "chip",
      title: null,
      size: { width: 400, height: 300 },
      align: null,
    })
    expect(parts("![chip|400X300](a.png)")?.size).toEqual({ width: 400, height: 300 })
    expect(parts("![chip|left](a.png)")?.align).toBe("left")
    expect(parts("![chip|CENTER](a.png)")?.align).toBe("center")
    expect(parts("![chip|Right](a.png)")?.align).toBe("right")
    expect(parts("![chip|center|400](a.png)")).toEqual({
      src: "a.png",
      alt: "chip",
      title: null,
      size: { width: 400 },
      align: "center",
    })
    expect(parts("![chip|400|center](a.png)")).toEqual({
      src: "a.png",
      alt: "chip",
      title: null,
      size: { width: 400 },
      align: "center",
    })
    expect(parts("![|400x300](a.png)")).toEqual({
      src: "a.png",
      alt: "",
      title: null,
      size: { width: 400, height: 300 },
      align: null,
    })
    expect(parts("![|center|50%](a.png)")).toEqual({
      src: "a.png",
      alt: "",
      title: null,
      size: { width: "50%" },
      align: "center",
    })
  })

  it("preserves prose pipes and stops at non-token or duplicate modifiers", () => {
    expect(parts("![A|B sample|center|50%](a.png)")).toEqual({
      src: "a.png",
      alt: "A|B sample",
      title: null,
      size: { width: "50%" },
      align: "center",
    })
    expect(parts("![figure|wide](a.png)")).toEqual({
      src: "a.png",
      alt: "figure|wide",
      title: null,
      size: null,
      align: null,
    })
    expect(parts("![figure|wide|400](a.png)")).toEqual({
      src: "a.png",
      alt: "figure|wide",
      title: null,
      size: { width: 400 },
      align: null,
    })
    expect(parts("![figure|200|400](a.png)")).toEqual({
      src: "a.png",
      alt: "figure|200",
      title: null,
      size: { width: 400 },
      align: null,
    })
    expect(parts("![figure|left|center](a.png)")).toEqual({
      src: "a.png",
      alt: "figure|left",
      title: null,
      size: null,
      align: "center",
    })
  })

  it("supports escaped pipe separators for GFM table cells", () => {
    expect(parts("![a\\|50%](x)")).toEqual({
      src: "x",
      alt: "a",
      title: null,
      size: { width: "50%" },
      align: null,
    })
    expect(parts("![a\\|center\\|400](x)")).toEqual({
      src: "x",
      alt: "a",
      title: null,
      size: { width: 400 },
      align: "center",
    })
    expect(parts("![a\\|b|50%](x)")).toEqual({
      src: "x",
      alt: "a|b",
      title: null,
      size: { width: "50%" },
      align: null,
    })
    expect(parts("![\\|400](x)")).toEqual({
      src: "x",
      alt: "",
      title: null,
      size: { width: 400 },
      align: null,
    })
  })

  it("consumes a backslash before | only when the preceding backslash run is odd", () => {
    expect(splitImageLabel("foo\\\\|200")).toEqual({
      altEnd: 5,
      size: { width: 200 },
      align: null,
    })
    expect(splitImageLabel("foo\\\\\\|200")).toEqual({
      altEnd: 5,
      size: { width: 200 },
      align: null,
    })
    expect(parts("![foo\\\\|200](a.png)")).toEqual({
      src: "a.png",
      alt: "foo\\",
      title: null,
      size: { width: 200 },
      align: null,
    })
    expect(parts("![foo\\\\\\|200](a.png)")).toEqual({
      src: "a.png",
      alt: "foo\\",
      title: null,
      size: { width: 200 },
      align: null,
    })
  })

  it("validates SafeHtmlImgSize bounds and rejects empty sizes", () => {
    expect(isValidSafeHtmlImgSize({ width: 400 })).toBe(true)
    expect(isValidSafeHtmlImgSize({ width: "50%" })).toBe(true)
    expect(isValidSafeHtmlImgSize({ height: 300 })).toBe(true)
    expect(isValidSafeHtmlImgSize({ width: 400, height: 300 })).toBe(true)
    expect(isValidSafeHtmlImgSize({})).toBe(false)
    expect(isValidSafeHtmlImgSize({ width: 0 })).toBe(false)
    expect(isValidSafeHtmlImgSize({ width: 10_001 })).toBe(false)
    expect(isValidSafeHtmlImgSize({ width: "101%" as `${number}%` })).toBe(false)
    expect(isValidSafeHtmlImgSize({ height: 0 })).toBe(false)
    expect(isValidSafeHtmlImgSize({ height: 10_001 })).toBe(false)
  })

  it("applies modifiers to full references but not shortcut or collapsed references", () => {
    const full = "![alt|center|400][id]\n\n[id]: a.png"
    expect(parts(full)).toEqual({
      src: "a.png",
      alt: "alt",
      title: null,
      size: { width: 400 },
      align: "center",
    })

    const shortcut = "![id|400]\n\n[id|400]: a.png"
    expect(parts(shortcut)).toEqual({
      src: "a.png",
      alt: "id|400",
      title: null,
      size: null,
      align: null,
    })

    const collapsed = "![id|400][]\n\n[id|400]: a.png"
    expect(parts(collapsed)).toEqual({
      src: "a.png",
      alt: "id|400",
      title: null,
      size: null,
      align: null,
    })

    const fullNode = requireNode(full, "Image")
    const fullCtx = stringReferenceContext(full)
    expect(imageLabelSupportsModifiers(fullNode, fullCtx, labelRange(fullNode, fullCtx)!)).toBe(true)

    const shortcutNode = requireNode(shortcut, "Image")
    const shortcutCtx = stringReferenceContext(shortcut)
    expect(imageLabelSupportsModifiers(shortcutNode, shortcutCtx, labelRange(shortcutNode, shortcutCtx)!)).toBe(false)

    const collapsedNode = requireNode(collapsed, "Image")
    const collapsedCtx = stringReferenceContext(collapsed)
    expect(imageLabelSupportsModifiers(collapsedNode, collapsedCtx, labelRange(collapsedNode, collapsedCtx)!)).toBe(false)

    const linkSource = "[a|400](u)"
    const linkNode = requireNode(linkSource, "Link")
    const linkCtx = stringReferenceContext(linkSource)
    expect(imageLabelSupportsModifiers(linkNode, linkCtx, labelRange(linkNode, linkCtx)!)).toBe(false)
  })
})

describe("visibleInlineText and headingPlainText with image modifiers", () => {
  it("strips modifiers from resolved inline and full-reference images in headings", () => {
    const emptyAlt = "# ![|24](a.png) Overview"
    expect(headingPlainText(requireNode(emptyAlt, "ATXHeading1"), stringReferenceContext(emptyAlt)))
      .toBe("Overview")

    const namedAlt = "# ![logo|24](a.png) Overview"
    expect(headingPlainText(requireNode(namedAlt, "ATXHeading1"), stringReferenceContext(namedAlt)))
      .toBe("logo Overview")

    const formattedAlt = "# ![*logo* &amp; mark|center|400](a.png) Overview"
    expect(headingPlainText(requireNode(formattedAlt, "ATXHeading1"), stringReferenceContext(formattedAlt)))
      .toBe("logo & mark Overview")

    const fullRef = "# ![badge|right|50%][id] Overview\n\n[id]: badge.png"
    expect(headingPlainText(requireNode(fullRef, "ATXHeading1"), stringReferenceContext(fullRef)))
      .toBe("badge Overview")
  })

  it("keeps shortcut, collapsed, unresolved images and links unchanged in visibleInlineText", () => {
    const shortcut = "# ![badge|24] Overview\n\n[badge|24]: badge.png"
    expect(headingPlainText(requireNode(shortcut, "ATXHeading1"), stringReferenceContext(shortcut)))
      .toBe("badge|24 Overview")

    const collapsed = "# ![badge|24][] Overview\n\n[badge|24]: badge.png"
    expect(headingPlainText(requireNode(collapsed, "ATXHeading1"), stringReferenceContext(collapsed)))
      .toBe("badge|24 Overview")

    const unresolved = "# ![badge|24][missing] Overview"
    expect(headingPlainText(requireNode(unresolved, "ATXHeading1"), stringReferenceContext(unresolved)))
      .toBe("![badge|24][missing] Overview")

    const link = "[docs|400](https://example.com)"
    const linkPara = requireNode(link, "Paragraph")
    expect(visibleInlineText(stringReferenceContext(link), linkPara, linkPara.from, linkPara.to))
      .toBe("docs|400")
  })
})

describe("imageParagraph", () => {
  it("recognizes single, multi-image, multi-line, and mixed HTML image paragraphs", () => {
    const single = "![chip|center|400](a.png)"
    const singleResult = paragraph(single)
    expect(singleResult).toEqual({
      items: [
        {
          kind: "markdown",
          from: 0,
          to: single.length,
          parts: {
            src: "a.png",
            alt: "chip",
            title: null,
            size: { width: 400 },
            align: "center",
          },
        },
      ],
      explicitAlign: "center",
    })

    const multi = "![a|400](a.png) ![b|right](b.png) ![c|left](c.png)"
    const multiResult = paragraph(multi)
    expect(multiResult?.items).toHaveLength(3)
    expect(multiResult?.explicitAlign).toBe("right")

    const softBreak = "![](a.png)\n![](b.png)"
    const softResult = paragraph(softBreak)
    expect(softResult?.items.map(item => item.parts.src)).toEqual(["a.png", "b.png"])
    expect(softResult?.explicitAlign).toBeNull()

    const hardBreak = "![](a.png)  \n![](b.png)\\\n![](c.png)"
    const hardResult = paragraph(hardBreak)
    expect(hardResult?.items.map(item => item.parts.src)).toEqual(["a.png", "b.png", "c.png"])

    const mixed = "![](a.png) <img src=\"b.png\" width=\"200\" align=\"center\">"
    const mixedResult = paragraph(mixed)
    expect(mixedResult?.items.map(item => [item.kind, item.parts.src, item.parts.size, item.parts.align])).toEqual([
      ["markdown", "a.png", null, null],
      ["html", "b.png", { width: 200 }, "center"],
    ])
    expect(mixedResult?.explicitAlign).toBe("center")

    const htmlPair = "<img src=\"a.png\"> <img src=\"b.png\">"
    const htmlPairResult = paragraph(htmlPair)
    expect(htmlPairResult?.items.map(item => [item.kind, item.parts.src])).toEqual([
      ["html", "a.png"],
      ["html", "b.png"],
    ])
  })

  it("recognizes image paragraphs inside blockquotes and list continuations", () => {
    const quoted = "> ![a|center](a.png)\n> ![](b.png)"
    const quotedResult = paragraph(quoted)
    expect(quotedResult?.items.map(item => item.parts.src)).toEqual(["a.png", "b.png"])
    expect(quotedResult?.explicitAlign).toBe("center")

    const nestedQuoted = "> > ![a|right](a.png)\n> > ![](b.png)"
    const nestedResult = paragraph(nestedQuoted)
    expect(nestedResult?.items.map(item => item.parts.src)).toEqual(["a.png", "b.png"])
    expect(nestedResult?.explicitAlign).toBe("right")

    const orderedContinuation = "1. item\n\n   ![a|center](a.png)"
    const orderedResult = paragraph(orderedContinuation, 1)
    expect(orderedResult?.items.map(item => item.parts.src)).toEqual(["a.png"])
    expect(orderedResult?.explicitAlign).toBe("center")

    const bulletContinuation = "- item\n\n  ![](a.png)"
    expect(paragraph(bulletContinuation, 1)?.items).toHaveLength(1)

    const nextLineAfterMarker = "-\n  ![](a.png)"
    expect(paragraph(nextLineAfterMarker)?.items).toHaveLength(1)

    const listQuotedContinuation = "- > text\n  >\n  > ![a|center](a.png)"
    expect(paragraph(listQuotedContinuation, 1)?.explicitAlign).toBe("center")
  })

  it("rejects list-marker-line paragraphs, prose, unresolved refs, empty src, and non-image nodes", () => {
    expect(paragraph("- ![](a.png)")).toBeNull()
    expect(paragraph("1. ![](a.png)")).toBeNull()
    expect(paragraph("- > ![](a.png)")).toBeNull()
    expect(paragraph("> - ![](a.png)")).toBeNull()
    expect(paragraph("text ![](a.png)")).toBeNull()
    expect(paragraph("![](a.png) caption")).toBeNull()
    expect(paragraph("![missing]")).toBeNull()
    expect(paragraph("![x][missing]")).toBeNull()
    expect(paragraph("![alt|400]()")).toBeNull()
    expect(paragraph("![](a.png) <span>note</span>")).toBeNull()
    expect(paragraph("![](a.png)<br>![](b.png)")).toBeNull()
    expect(paragraph("![](a.png) <img src=\"javascript:alert(1)\">")).toBeNull()
    expect(paragraph("plain text")).toBeNull()

    const heading = "# ![a](a.png)"
    expect(imageParagraph(requireNode(heading, "ATXHeading1"), stringReferenceContext(heading))).toBeNull()
  })
})
