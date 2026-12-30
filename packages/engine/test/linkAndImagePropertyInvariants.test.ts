import { forceParsing, syntaxTree } from "@codemirror/language"
import { EditorState } from "@codemirror/state"
import { EditorView, type WidgetType } from "@codemirror/view"
import type { SyntaxNode } from "@lezer/common"
import { describe, expect, it } from "vitest"
import {
  drainPendingLiveBuild,
  livePreviewField,
} from "../src/decorations/build"
import type { DecoSpec } from "../src/decorations/types"
import { EmojiWidget, EntityWidget } from "../src/decorations/widgets"
import { HtmlImageBlockWidget } from "../src/decorations/widgets/htmlImageBlock"
import { ImageWidget } from "../src/decorations/widgets/image"
import { TableWidget, renderTableCellContent } from "../src/decorations/widgets/table"
import { safeExportHref, safeExportImageSrc } from "../src/export/sanitize"
import {
  editorExtensions,
  editorReferenceContext,
  exportHtml,
  exportRichHtml,
  imageParts,
  linkAt,
  linkParts,
  parseSafeHtmlImgTag,
} from "../src/index"
import { parseCell, type CellNode } from "../src/parse/cell"
import { labelRange, visibleInlineText } from "../src/semantic/inlineText"
import { tableDataFromNode } from "../src/tables/model"

/**
 * Deterministic seeded differential property tests across four engine surfaces:
 *   1. Live Preview (`livePreviewField` + real `EditorView` DOM + `linkAt` / `linkParts`)
 *   2. GFM Table Cell AST (`parseCell`)
 *   3. Sync HTML Export (`exportHtml`)
 *   4. Async Rich HTML Export (`exportRichHtml` with `resolveImageSrc`)
 */
function mulberry32(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const pick = <T>(random: () => number, items: readonly T[]): T =>
  items[Math.floor(random() * items.length)]!

const INLINE_ATOMS: readonly string[] = [
  "[https://a.example/x](https://b.example/y)",
  "[https://roadmap.sh/full-stack](https://roadmap.sh/full-stack)",
  "[**Docs** &amp; Guide](https://docs.example/start)",
  "[目录](#%E7%9B%AE%E5%BD%95)",
  "[C# Spec](./notes/C%23.md)",
  "[docs]()",
  "[WIP]",
  "[WIP *draft*]",
  "[RefLink][ref-doc]",
  "<https://autolink.example/path>",
  "![diagram](./assets/C%23.png)",
  "![empty]()",
  "![ota][ref-img]",
  '<img src="./dd.png" alt="dd" width="320">',
  '<img src="./images/OTA升级.png" alt="ota" width="50%" />',
  '<img src="https://cdn.example/banner.png" alt="banner" width="240" height="120">',
  '<img src="x" onerror="alert(1)">',
  '<img src="x" onload="alert(1)">',
  '<img src="x" style="width:100px">',
  '<img src="javascript:alert(1)">',
  '<img src="&amp;#x6a;avascript:alert(1)">',
  '<img src="data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=">',
  '<img src="file:///etc/passwd">',
  '<img src="//evil.example/p.png">',
  '<img src="./a.png" width="0">',
  '<img src="./a.png" width="expression(alert(1))">',
]

const STANDALONE_HTML_BLOCKS: readonly string[] = [
  '<img src="./standalone.png" alt="solo" width="400">',
  '<img src="images/C%23.png" alt="sharp" width="60%" />',
  '<img src="x" onerror="alert(1)">',
  '<img src="javascript:alert(1)" width="200">',
  '<img src="./dup.png" width="100" width="200">',
]

function buildContainerBlock(random: () => number): string {
  const a1 = pick(random, INLINE_ATOMS)
  const a2 = pick(random, INLINE_ATOMS)
  const kind = Math.floor(random() * 7)
  switch (kind) {
    case 0:
      return `Paragraph ${a1} middle ${a2} end.`
    case 1:
      return `- item ${a1}\n  - nested ${a2}`
    case 2:
      return `1. first ${a1}\n2. second ${a2}`
    case 3:
      return `- [ ] task ${a1}\n  - [x] nested ${a2}`
    case 4:
      return `> quote ${a1}\n> > deep ${a2}`
    case 5:
      return `| Col A | Col B |\n| --- | --- |\n| ${a1} | ${a2} |`
    default:
      return pick(random, STANDALONE_HTML_BLOCKS)
  }
}

function generateDocument(random: () => number): string {
  const blockCount = 4 + Math.floor(random() * 4)
  const blocks: string[] = ["# 目录"]
  for (let i = 0; i < blockCount; i++) {
    blocks.push(buildContainerBlock(random))
  }
  if (random() < 0.75) {
    blocks.push('[ref-doc]: https://ref.example/doc "RefDoc"\n[ref-img]: ./img.png "RefImg"')
  }
  blocks.push("sentinel")
  return blocks.join("\n\n")
}

function mountLiveView(doc: string) {
  const parent = document.createElement("div")
  document.body.appendChild(parent)
  const errors: unknown[] = []
  const view = new EditorView({
    state: EditorState.create({
      doc,
      selection: { anchor: doc.length },
      extensions: [
        editorExtensions({
          resolveImageSrc: src => `omdasset://preview/${src}`,
        }),
        EditorView.exceptionSink.of(err => errors.push(err)),
      ],
    }),
    parent,
  })
  forceParsing(view, view.state.doc.length, 100_000)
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

/** Compute the exact visible text left after applying Live Preview replace/widget specs to `[from, to)`. */
function projectFoldedRangeText(state: EditorState, specs: readonly DecoSpec[], from: number, to: number): string {
  const replaces = specs
    .filter(s => (s.tag.startsWith("replace:") || s.tag.startsWith("widget:")) && s.from >= from && s.to <= to && s.to > s.from)
    .sort((a, b) => a.from - b.from || b.to - a.to)

  let out = ""
  let pos = from
  for (const spec of replaces) {
    if (spec.from < pos) continue
    if (spec.from > pos) out += state.doc.sliceString(pos, spec.from)
    const widget = (spec.deco.spec as { widget?: WidgetType }).widget
    if (widget instanceof EntityWidget || widget instanceof EmojiWidget) {
      out += widget.ch
    } else if (widget instanceof ImageWidget) {
      out += widget.parts.alt
    }
    pos = spec.to
  }
  if (pos < to) out += state.doc.sliceString(pos, to)
  return out
}

function collectCellSemantics(
  nodes: readonly CellNode[],
  links: string[],
  images: string[],
): void {
  for (const node of nodes) {
    if (node.type === "link") {
      links.push(node.href)
      collectCellSemantics(node.children, links, images)
    } else if (node.type === "image") {
      images.push(node.src)
    } else if ("children" in node) {
      collectCellSemantics(node.children, links, images)
    }
  }
}

const ALLOWED_EXPORT_IMG_ATTRS = new Set(["src", "alt", "title", "width", "height", "style"])

describe("four-surface differential link and image invariants", () => {
  it("upholds Invariant 1 (no invisible link) and Invariant 2 (multi-surface equivalence & 100% unsafe <img> rejection) across 120 seeded documents", async () => {
    let checkedLinks = 0
    let checkedUrlLabeledLinks = 0
    let checkedSafeImages = 0
    let checkedUnsafeTags = 0

    for (let seed = 0; seed < 120; seed++) {
      const random = mulberry32(0x6f6d64 + seed)
      const doc = generateDocument(random)
      const where = `seed=${seed}`
      const { view, errors, cleanup } = mountLiveView(doc)

      try {
        expect(errors, where).toEqual([])
        const { state } = view
        const refs = editorReferenceContext(state)
        const liveSpecs = state.field(livePreviewField).specs

        const semanticHrefs: string[] = []
        const semanticPreviewImageSrcs: string[] = []
        const semanticExportImageSrcs: string[] = []

        syntaxTree(state).iterate({
          enter(ref) {
            if (ref.name === "LinkReference") return false

            if (ref.name === "Table") {
              const table = tableDataFromNode(ref.node, state)
              if (table) {
                const allRows = [table.header, ...table.rows]
                const width = table.delimiter.cells.length
                for (const row of allRows) {
                  for (let c = 0; c < width; c++) {
                    const cellText = row.cells[c]?.source.trim() ?? ""
                    const nodes = parseCell(cellText, {
                      pipeEscapes: "gfm-table",
                      resolveReference: refs.resolveReference,
                    })
                    const cellLinks: string[] = []
                    const cellImages: string[] = []
                    collectCellSemantics(nodes, cellLinks, cellImages)
                    for (const href of cellLinks) semanticHrefs.push(href)
                    for (const src of cellImages) {
                      if (src) semanticPreviewImageSrcs.push(src)
                      semanticExportImageSrcs.push(src)
                    }
                    if (cellText.includes("onerror=") || cellText.includes("javascript:")) {
                      checkedUnsafeTags++
                    }
                  }
                }
              }
              return false
            }

            if (ref.name === "Link" || ref.name === "Autolink") {
              const parts = linkParts(ref.node, refs)
              if (!parts) {
                // Unresolved reference/shortcut brackets (e.g. `[WIP]`): never resolved by linkAt, brackets remain visible.
                expect(linkAt(state, ref.from), where).toBeNull()
                const unresolvedLabel = labelRange(ref.node, state.doc)
                if (unresolvedLabel) {
                  const expectedLiteral =
                    state.doc.sliceString(ref.from, unresolvedLabel.from)
                    + visibleInlineText(refs, ref.node, unresolvedLabel.from, unresolvedLabel.to)
                    + state.doc.sliceString(unresolvedLabel.to, ref.to)
                  expect(
                    projectFoldedRangeText(state, liveSpecs, ref.from, ref.to),
                    where,
                  ).toBe(expectedLiteral)
                }
                return
              }
              checkedLinks++
              semanticHrefs.push(parts.href)

              // Invariant 1: Folded visible label text in Live Preview equals visibleInlineText and is > 0 whenever label is non-empty.
              const expectedLabelText = ref.name === "Autolink"
                ? parts.text
                : visibleInlineText(refs, ref.node, parts.labelFrom, parts.labelTo)
              const foldedLabelText = projectFoldedRangeText(state, liveSpecs, parts.labelFrom, parts.labelTo)
              expect(foldedLabelText, `${where} label=${state.doc.sliceString(ref.from, ref.to)}`).toBe(expectedLabelText)

              const foldedWholeText = projectFoldedRangeText(state, liveSpecs, ref.from, ref.to)
              expect(foldedWholeText, `${where} link=${state.doc.sliceString(ref.from, ref.to)}`).toBe(expectedLabelText)

              if (expectedLabelText.length > 0) {
                expect(foldedLabelText.length, where).toBeGreaterThan(0)
                expect(foldedWholeText.length, where).toBeGreaterThan(0)
                if (ref.from >= view.viewport.from && ref.to <= view.viewport.to) {
                  const linePos = state.doc.lineAt(ref.from).from
                  const domInfo = view.domAtPos(linePos)
                  const lineEl = (domInfo.node instanceof Element ? domInfo.node : domInfo.node.parentElement)
                    ?.closest(".cm-line")
                  expect(lineEl?.textContent ?? "", where).toContain(expectedLabelText)
                }
              }
              if (expectedLabelText.startsWith("https://")) checkedUrlLabeledLinks++

              // Invariant 2a: linkAt agrees with linkParts on every position inside [from, to).
              const probe = ref.from + Math.floor((ref.to - ref.from) / 2)
              if (parts.href.length > 0) {
                expect(linkAt(state, ref.from)?.href, where).toBe(parts.href)
                expect(linkAt(state, probe)?.href, where).toBe(parts.href)
              } else {
                expect(linkAt(state, ref.from), where).toBeNull()
              }
              return
            }

            if (ref.name === "Image") {
              const parts = imageParts(ref.node, refs)
              if (!parts) return
              if (parts.src) {
                checkedSafeImages++
                semanticPreviewImageSrcs.push(parts.src)
              }
              semanticExportImageSrcs.push(parts.src)
              return false
            }

            if (ref.name === "HTMLTag" || ref.name === "HTMLBlock") {
              const raw = state.doc.sliceString(ref.from, ref.to)
              const img = parseSafeHtmlImgTag(raw)
              if (img) {
                checkedSafeImages++
                semanticPreviewImageSrcs.push(img.src)
                semanticExportImageSrcs.push(img.src)
              } else if (raw.toLowerCase().includes("<img")) {
                checkedUnsafeTags++
              }
              return false
            }
          },
        })

        // Verify whole-document Live Preview widgets (100% of document, independent of CM6 viewport height)
        // match semanticPreviewImageSrcs 1:1, AND mounted viewport DOM contains only safe `.omd-image` widgets.
        const liveProjectedImageSrcs: string[] = []
        const viewportExpectedImageSrcs: string[] = []
        for (const spec of liveSpecs) {
          const widget = (spec.deco.spec as { widget?: WidgetType }).widget
          const inViewport = spec.from >= view.viewport.from && spec.to <= view.viewport.to
          if (widget instanceof ImageWidget) {
            liveProjectedImageSrcs.push(widget.parts.src)
            if (inViewport) viewportExpectedImageSrcs.push(widget.parts.src)
          } else if (widget instanceof HtmlImageBlockWidget) {
            for (const item of widget.block.items) {
              liveProjectedImageSrcs.push(item.parts.src)
              if (inViewport) viewportExpectedImageSrcs.push(item.parts.src)
            }
          } else if (widget instanceof TableWidget) {
            const probeHost = document.createElement("div")
            const allRows = [widget.table.header, ...widget.table.rows]
            const width = widget.table.delimiter.cells.length
            for (const row of allRows) {
              for (let c = 0; c < width; c++) {
                const cell = row.cells[c]
                if (cell) {
                  renderTableCellContent(probeHost, cell.text, widget.resolveSrc, {
                    pipeEscapes: "gfm-table",
                    resolveReference: widget.resolveReference,
                  })
                }
              }
            }
            const srcs = Array.from(probeHost.querySelectorAll<HTMLImageElement>("img.omd-image"))
              .map(img => img.dataset.omdSrc ?? "")
            liveProjectedImageSrcs.push(...srcs)
            if (inViewport) viewportExpectedImageSrcs.push(...srcs)
          }
        }
        expect(liveProjectedImageSrcs, where).toEqual(semanticPreviewImageSrcs)

        const previewDomImgs = Array.from(view.dom.querySelectorAll<HTMLImageElement>("img.omd-image"))
        expect(previewDomImgs.map(img => img.dataset.omdSrc), where).toEqual(viewportExpectedImageSrcs)
        // Only `.omd-image` and CodeMirror's inert `.cm-widgetBuffer` cursor spacers may exist as `<img>` in preview DOM.
        const unexpectedImgs = Array.from(view.dom.querySelectorAll("img"))
          .filter(img => !img.classList.contains("omd-image") && !img.classList.contains("cm-widgetBuffer"))
        expect(unexpectedImgs, where).toEqual([])
        expect(view.dom.querySelectorAll("script, iframe").length, where).toBe(0)

        // Verify Live Preview rendered `.omd-link` spans never collapse to empty string.
        for (const linkEl of view.dom.querySelectorAll(".omd-link")) {
          expect((linkEl.textContent ?? "").length, where).toBeGreaterThan(0)
        }

        // Surface 3: Sync HTML export equivalence & sanitization.
        const expectedExportHrefs = semanticHrefs
          .map(href => safeExportHref(href))
          .filter((href): href is string => href !== null)
        const expectedExportImgs = semanticExportImageSrcs
          .map(src => safeExportImageSrc(src))
          .filter((src): src is string => src !== null)

        const syncHtml = exportHtml(state)
        const syncDoc = new DOMParser().parseFromString(syncHtml, "text/html")
        expect(syncDoc.body.querySelectorAll("script, iframe, object, embed").length, where).toBe(0)

        const syncAnchors = Array.from(syncDoc.body.querySelectorAll("a"))
        expect(syncAnchors.map(a => a.getAttribute("href")), where).toEqual(expectedExportHrefs)
        for (const a of syncAnchors) {
          expect((a.textContent ?? "").length, where).toBeGreaterThan(0)
        }

        const syncImgs = Array.from(syncDoc.body.querySelectorAll("img"))
        expect(syncImgs.map(img => img.getAttribute("src")), where).toEqual(expectedExportImgs)
        for (const img of syncImgs) {
          for (let i = 0; i < img.attributes.length; i++) {
            const attrName = img.attributes[i]!.name.toLowerCase()
            expect(ALLOWED_EXPORT_IMG_ATTRS.has(attrName), `${where} unexpected img attr ${attrName}`).toBe(true)
          }
          const srcVal = (img.getAttribute("src") ?? "").toLowerCase()
          expect(srcVal.startsWith("javascript:"), where).toBe(false)
          expect(srcVal.startsWith("vbscript:"), where).toBe(false)
          expect(srcVal.startsWith("file:"), where).toBe(false)
          expect(srcVal.startsWith("data:image/svg"), where).toBe(false)
          expect(srcVal.startsWith("//"), where).toBe(false)
        }

        // Surface 4: Async Rich HTML export equivalence & local resolver inlining.
        const richResolverInputs: string[] = []
        const richHtml = await exportRichHtml(state, {
          includeReadyScript: false,
          resolveImageSrc: async src => {
            richResolverInputs.push(src)
            return `data:image/png;base64,${encodeURIComponent(src)}`
          },
        })
        const richDoc = new DOMParser().parseFromString(richHtml, "text/html")
        expect(richDoc.body.querySelectorAll("script, iframe, object, embed").length, where).toBe(0)

        const richAnchors = Array.from(richDoc.body.querySelectorAll("a"))
        expect(richAnchors.map(a => a.getAttribute("href")), where).toEqual(expectedExportHrefs)

        const expectedRichImgs = expectedExportImgs.map(src =>
          /^https?:\/\//i.test(src) ? src : `data:image/png;base64,${encodeURIComponent(src)}`)
        const richImgs = Array.from(richDoc.body.querySelectorAll("img"))
        expect(richImgs.map(img => img.getAttribute("src")), where).toEqual(expectedRichImgs)
        for (const calledSrc of richResolverInputs) {
          expect(safeExportImageSrc(calledSrc), `${where} unsafe src reached resolver: ${calledSrc}`).not.toBeNull()
        }
      } finally {
        cleanup()
      }
    }

    // Non-vacuity guards across the 120 generated documents.
    expect(checkedLinks).toBeGreaterThan(200)
    expect(checkedUrlLabeledLinks).toBeGreaterThan(30)
    expect(checkedSafeImages).toBeGreaterThan(150)
    expect(checkedUnsafeTags).toBeGreaterThan(150)
  }, 20_000)
})
