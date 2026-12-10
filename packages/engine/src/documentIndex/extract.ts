import type { Text } from "@codemirror/state"
import type { SyntaxNode, Tree } from "@lezer/common"
import { headingPlainText, headingSlug, isEffectiveHeading } from "../semantic/heading"
import { destinationOf, titleOf } from "../semantic/inlineText"
import {
  createReferenceContextFromDefinitions,
  normalizeReferenceLabel,
  type ReferenceDefinition,
} from "../semantic/referenceModel"
import { documentStatsForText, type DocumentStats } from "../stats"
import {
  EMPTY_DOCUMENT_INDEX_SNAPSHOT,
  type DocumentIndexSnapshot,
  type FootnoteEntry,
  type HtmlAnchor,
  type OutlineHeading,
} from "./types"

export const HEADING_LEVEL: Readonly<Record<string, number>> = {
  ATXHeading1: 1,
  ATXHeading2: 2,
  ATXHeading3: 3,
  ATXHeading4: 4,
  ATXHeading5: 5,
  ATXHeading6: 6,
  SetextHeading1: 1,
  SetextHeading2: 2,
}

export const HTML_ANCHOR_ID_RE = /^<a\b[^>]*\bid\s*=\s*(['"])([^'"]+)\1[^>]*>$/i
export const FOOTNOTE_PREFIX_LEN = 2
export const FOOTNOTE_REF_SUFFIX_LEN = 1
export const FOOTNOTE_DEF_SUFFIX_LEN = 2

const SKIP_SUBTREE_NODES: ReadonlySet<string> = new Set([
  "FencedCode",
  "CodeBlock",
  "HorizontalRule",
  "MathBlock",
  "CommentBlock",
  "HTMLBlock",
])

interface RawHeading {
  readonly level: number
  readonly node: SyntaxNode
}

export function extractDocumentIndexSnapshot(
  tree: Tree,
  doc: Text,
  options?: {
    readonly includeStats?: boolean
    readonly computeStats?: (bodyStart: number) => DocumentStats
  },
): DocumentIndexSnapshot {
  const includeStats = options?.includeStats !== false
  const slice = (from: number, to: number) => doc.sliceString(from, to)
  const references: ReferenceDefinition[] = []
  const htmlAnchors: HtmlAnchor[] = []
  const footnoteDefs: FootnoteEntry[] = []
  const footnoteRefs: FootnoteEntry[] = []
  const rawHeadings: RawHeading[] = []
  let frontMatterEnd = 0

  tree.iterate({
    enter(node) {
      const name = node.name
      if (SKIP_SUBTREE_NODES.has(name)) return false
      if (name === "FrontMatter" && node.from === 0) {
        frontMatterEnd = node.to
        return false
      }
      if (name === "LinkReference") {
        const ref = readReferenceDefinition(node.node, slice)
        if (ref) references.push(ref)
        return false
      }
      if (name === "HTMLTag") {
        const match = HTML_ANCHOR_ID_RE.exec(slice(node.from, node.to))
        if (match?.[2]) {
          htmlAnchors.push({ id: match[2].toLowerCase(), from: node.from })
        }
        return false
      }
      if (name === "FootnoteDefinition") {
        const mark = node.node.getChild("FootnoteMark")
        if (mark) {
          const id = slice(mark.from + FOOTNOTE_PREFIX_LEN, mark.to - FOOTNOTE_DEF_SUFFIX_LEN).toLowerCase()
          if (id) footnoteDefs.push({ id, from: node.from })
        }
        return
      }
      if (name === "FootnoteReference") {
        const id = slice(node.from + FOOTNOTE_PREFIX_LEN, node.to - FOOTNOTE_REF_SUFFIX_LEN).toLowerCase()
        if (id) footnoteRefs.push({ id, from: node.from })
        return false
      }
      const level = HEADING_LEVEL[name]
      if (level && isEffectiveHeading(node.node)) {
        rawHeadings.push({ level, node: node.node })
      }
      return
    },
  })

  const refsContext = createReferenceContextFromDefinitions(references, slice)
  const headings: OutlineHeading[] = rawHeadings.map(({ level, node }) => {
    const text = headingPlainText(node, refsContext)
    return {
      level,
      text,
      from: node.from,
      to: node.to,
      slug: headingSlug(text),
    }
  })

  const stats = includeStats
    ? (options?.computeStats ? options.computeStats(frontMatterEnd) : documentStatsForText(doc, frontMatterEnd))
    : EMPTY_DOCUMENT_INDEX_SNAPSHOT.stats
  return {
    docLength: doc.length,
    headings,
    references,
    htmlAnchors,
    footnoteDefs,
    footnoteRefs,
    stats,
  }
}

function readReferenceDefinition(
  node: SyntaxNode,
  slice: (from: number, to: number) => string,
): ReferenceDefinition | null {
  const label = node.getChild("LinkLabel")
  const url = node.getChild("URL")
  if (!label || !url) return null
  const key = normalizeReferenceLabel(slice(label.from, label.to))
  if (!key) return null
  return {
    from: node.from,
    to: node.to,
    label: key,
    href: destinationOf(slice(url.from, url.to)),
    title: titleOf(node.getChild("LinkTitle"), { sliceString: slice }),
  }
}
