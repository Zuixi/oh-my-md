import { syntaxTree } from "@codemirror/language"
import type { EditorState } from "@codemirror/state"
import type { SyntaxNode } from "@lezer/common"
import { HTML_ANCHOR_ID_RE } from "./documentIndex/extract"
import { collectOutline } from "./outline"
import {
  headingSlug,
  matchesAnchorSlug,
  matchesHtmlAnchor,
  parseAnchorHref,
} from "./semantic/heading"
import { linkParts } from "./semantic/link"
import { editorReferenceContext } from "./semantic/references"

export { headingSlug }

export interface LinkTarget {
  readonly href: string
  readonly from: number
  readonly to: number
}

export function linkHref(state: EditorState, node: SyntaxNode): string | null {
  return linkParts(node, editorReferenceContext(state))?.href ?? null
}

export function linkAt(state: EditorState, pos: number): LinkTarget | null {
  const tree = syntaxTree(state)
  for (const side of [1, -1] as const) {
    for (let node: SyntaxNode | null = tree.resolveInner(pos, side); node; node = node.parent) {
      if (node.name !== "Link" && node.name !== "Autolink") continue
      if (pos < node.from || pos >= node.to) break
      const href = linkHref(state, node)
      return href ? { href, from: node.from, to: node.to } : null
    }
  }
  return null
}

export type ResolvedLink =
  | { readonly kind: "heading"; readonly pos: number }
  | { readonly kind: "external"; readonly href: string }
  | { readonly kind: "markdown"; readonly href: string }
  | { readonly kind: "other"; readonly href: string }

const EXTERNAL_SCHEME_RE = /^(?:https?:|mailto:)/i
const WINDOWS_DRIVE_PATH_RE = /^[a-zA-Z]:[\\/]/
const URI_SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:/

export function classifyLink(href: string): Exclude<ResolvedLink, { kind: "heading" }> {
  const trimmed = href.trim()
  if (EXTERNAL_SCHEME_RE.test(trimmed)) return { kind: "external", href }
  if (!WINDOWS_DRIVE_PATH_RE.test(trimmed) && URI_SCHEME_RE.test(trimmed)) {
    return { kind: "other", href }
  }
  const path = trimmed.split(/[?#]/, 1)[0] ?? trimmed
  if (/\.(md|markdown|mdx)$/i.test(path)) return { kind: "markdown", href }
  return { kind: "other", href }
}

export function headingPositionForAnchor(state: EditorState, href: string): number | null {
  const lookup = parseAnchorHref(href)
  if (!lookup) return null
  const heading = collectOutline(state).find(item => matchesAnchorSlug(headingSlug(item.text), lookup))
  if (heading) return heading.from

  let target: number | null = null
  syntaxTree(state).iterate({
    enter(node) {
      if (target !== null || node.name !== "HTMLTag") return
      const raw = state.doc.sliceString(node.from, node.to)
      const match = HTML_ANCHOR_ID_RE.exec(raw)
      if (match?.[2] && matchesHtmlAnchor(match[2].toLowerCase(), lookup)) {
        target = node.from
      }
    },
  })
  return target
}
