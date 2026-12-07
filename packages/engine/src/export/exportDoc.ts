import { syntaxTree } from "@codemirror/language"
import type { EditorState } from "@codemirror/state"
import type { Parser, SyntaxNode } from "@lezer/common"
import { headingSlug } from "../links"
import { markdownLanguageSupport } from "../parse/markdown"
import {
  referenceContextForTree,
  snapshotReferenceContext,
  type MarkdownReferenceContext,
} from "../semantic/references"

export interface ExportContext {
  readonly topNode: SyntaxNode
  readonly refs: MarkdownReferenceContext
  readonly nextHeadingId: (plainText: string) => string
}

let detachedParser: Parser | null = null

export function prepareExportDocument(state: EditorState): ExportContext {
  const liveTree = syntaxTree(state)
  const nextHeadingId = createHeadingIdGenerator()
  if (liveTree.length >= state.doc.length) {
    return {
      topNode: liveTree.topNode,
      refs: snapshotReferenceContext(state),
      nextHeadingId,
    }
  }
  detachedParser ??= markdownLanguageSupport().language.parser
  const source = state.doc.toString()
  const fullTree = detachedParser.parse(source)
  return {
    topNode: fullTree.topNode,
    refs: referenceContextForTree(fullTree, source.length, (from, to) => state.doc.sliceString(from, to)),
    nextHeadingId,
  }
}

function createHeadingIdGenerator(): (plainText: string) => string {
  const seen = new Map<string, number>()
  return (plainText: string): string => {
    const base = headingSlug(plainText)
    if (!base) return ""
    const count = seen.get(base) ?? 0
    seen.set(base, count + 1)
    return count === 0 ? base : `${base}-${count}`
  }
}

export function taskCheckboxHtml(raw: string): string {
  const checked = /^\[[xX]\]$/.test(raw.trim())
  return checked
    ? '<input type="checkbox" class="omd-task-checkbox" disabled checked> '
    : '<input type="checkbox" class="omd-task-checkbox" disabled> '
}

export function footnoteIdFromRef(raw: string): string {
  return raw.slice(2, -1).trim()
}

export function footnoteIdFromDef(node: SyntaxNode, state: EditorState): string {
  const mark = node.getChild("FootnoteMark")
  if (!mark) return ""
  const raw = state.doc.sliceString(mark.from, mark.to).trim()
  const match = /^\[\^([^\]]+)\]:?$/.exec(raw)
  return match?.[1]?.trim() ?? ""
}

export function footnoteSlug(id: string): string {
  return encodeURIComponent(id.toLowerCase())
}
