import { syntaxTree } from "@codemirror/language"
import type { EditorState } from "@codemirror/state"
import type { SyntaxNode } from "@lezer/common"
import {
  FOOTNOTE_DEF_SUFFIX_LEN,
  FOOTNOTE_PREFIX_LEN,
  FOOTNOTE_REF_SUFFIX_LEN,
} from "./documentIndex/extract"

export interface FootnoteTarget {
  readonly id: string
  readonly kind: "reference" | "definition"
  readonly from: number
  readonly to: number
}

function footnoteId(state: EditorState, node: SyntaxNode, kind: FootnoteTarget["kind"]): string {
  if (kind === "definition") {
    const mark = node.getChild("FootnoteMark")
    if (mark) return state.doc.sliceString(mark.from + FOOTNOTE_PREFIX_LEN, mark.to - FOOTNOTE_DEF_SUFFIX_LEN)
  }
  return state.doc.sliceString(node.from + FOOTNOTE_PREFIX_LEN, node.to - FOOTNOTE_REF_SUFFIX_LEN)
}

function covers(pos: number, from: number, to: number): boolean {
  return pos >= from && pos < to
}

function targetFromNode(state: EditorState, node: SyntaxNode, pos: number): FootnoteTarget | null {
  if (node.name === "FootnoteReference") {
    if (!covers(pos, node.from, node.to) && pos !== node.to) return null
    return { id: footnoteId(state, node, "reference"), kind: "reference", from: node.from, to: node.to }
  }
  const mark = node.name === "FootnoteMark" ? node
    : node.name === "FootnoteDefinition" ? node.getChild("FootnoteMark")
    : null
  const def = node.name === "FootnoteDefinition" ? node : node.parent
  if (!mark || def?.name !== "FootnoteDefinition" || !covers(pos, mark.from, mark.to)) return null
  return { id: footnoteId(state, def, "definition"), kind: "definition", from: mark.from, to: mark.to }
}

export function footnoteAt(state: EditorState, pos: number): FootnoteTarget | null {
  const tree = syntaxTree(state)
  for (const side of [1, -1] as const) {
    let node: SyntaxNode | null = tree.resolveInner(pos, side)
    while (node) {
      const target = targetFromNode(state, node, pos)
      if (target) return target
      node = node.parent
    }
  }
  return null
}

function footnotePosition(
  state: EditorState,
  id: string,
  name: "FootnoteReference" | "FootnoteDefinition",
): number | null {
  const key = id.toLowerCase()
  let found: number | null = null
  syntaxTree(state).iterate({
    enter(node) {
      if (found !== null || node.name !== name) return
      const kind = name === "FootnoteReference" ? "reference" : "definition"
      if (footnoteId(state, node.node, kind).toLowerCase() === key) found = node.from
    },
  })
  return found
}

export function footnoteDefinitionPosition(state: EditorState, id: string): number | null {
  return footnotePosition(state, id, "FootnoteDefinition")
}

export function footnoteReferencePosition(state: EditorState, id: string): number | null {
  return footnotePosition(state, id, "FootnoteReference")
}
