import { matchesAnchorSlug, matchesHtmlAnchor, parseAnchorHref } from "../semantic/heading"
import type { ReferenceDefinition } from "../semantic/referenceModel"
import type { DocumentStats } from "../stats"

export interface OutlineHeading {
  readonly level: number
  readonly text: string
  readonly from: number
  readonly to: number
  readonly slug: string
}

export interface HtmlAnchor {
  readonly id: string
  readonly from: number
}

export interface FootnoteEntry {
  readonly id: string
  readonly from: number
}

export interface DocumentIndexSnapshot {
  readonly docLength: number
  readonly headings: readonly OutlineHeading[]
  readonly references: readonly ReferenceDefinition[]
  readonly htmlAnchors: readonly HtmlAnchor[]
  readonly footnoteDefs: readonly FootnoteEntry[]
  readonly footnoteRefs: readonly FootnoteEntry[]
  readonly stats: DocumentStats
}

export const EMPTY_DOCUMENT_INDEX_SNAPSHOT: DocumentIndexSnapshot = {
  docLength: 0,
  headings: [],
  references: [],
  htmlAnchors: [],
  footnoteDefs: [],
  footnoteRefs: [],
  stats: { words: 0, chars: 0 },
}

export function sameOutlineHeadings(
  a: readonly OutlineHeading[],
  b: readonly OutlineHeading[],
): boolean {
  if (a === b) return true
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i += 1) {
    const left = a[i]
    const right = b[i]
    if (
      left.level !== right.level
      || left.text !== right.text
      || left.from !== right.from
      || left.to !== right.to
      || left.slug !== right.slug
    ) {
      return false
    }
  }
  return true
}

export function sameDocumentStats(a: DocumentStats, b: DocumentStats): boolean {
  return a.words === b.words && a.chars === b.chars
}

export function findAnchorPosition(
  snapshot: DocumentIndexSnapshot,
  href: string,
): number | null {
  const lookup = parseAnchorHref(href)
  if (!lookup) return null
  const heading = snapshot.headings.find(item => matchesAnchorSlug(item.slug, lookup))
  if (heading) return heading.from
  const anchor = snapshot.htmlAnchors.find(item => matchesHtmlAnchor(item.id, lookup))
  return anchor ? anchor.from : null
}

export function findFootnoteDefinitionPosition(
  snapshot: DocumentIndexSnapshot,
  id: string,
): number | null {
  const key = id.toLowerCase()
  const def = snapshot.footnoteDefs.find(item => item.id === key)
  return def ? def.from : null
}

export function findFootnoteReferencePosition(
  snapshot: DocumentIndexSnapshot,
  id: string,
): number | null {
  const key = id.toLowerCase()
  const ref = snapshot.footnoteRefs.find(item => item.id === key)
  return ref ? ref.from : null
}
