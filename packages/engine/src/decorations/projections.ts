import { syntaxTree } from "@codemirror/language"
import type { EditorState, Transaction } from "@codemirror/state"
import type { SyntaxNode } from "@lezer/common"
import { editorReferenceContext } from "../semantic/references"
import type { RebuildRange } from "./ranges"
import type { DecoSpec } from "./types"
import { imageAlignDefault, imageResolver } from "./widgets/image"

export const semanticProjections: readonly {
  readonly tag: string
  readonly identity: (state: EditorState) => unknown
}[] = [
  { tag: "mark:omd-link", identity: state => editorReferenceContext(state).resolveReference },
  { tag: "mark:omd-unresolved-ref", identity: state => editorReferenceContext(state).resolveReference },
  { tag: "widget:image", identity: state => editorReferenceContext(state).resolveReference },
  { tag: "widget:image", identity: state => state.facet(imageResolver) },
  { tag: "widget:image", identity: state => state.facet(imageAlignDefault) },
  { tag: "widget:block:html-image", identity: state => state.facet(imageResolver) },
  { tag: "widget:block:html-image", identity: state => state.facet(imageAlignDefault) },
  { tag: "line:omd-image-line--center", identity: state => state.facet(imageAlignDefault) },
  { tag: "line:omd-image-line--right", identity: state => state.facet(imageAlignDefault) },
  { tag: "line:omd-image-line--center", identity: state => editorReferenceContext(state).resolveReference },
  { tag: "line:omd-image-line--right", identity: state => editorReferenceContext(state).resolveReference },
  { tag: "widget:block:table", identity: state => editorReferenceContext(state).resolveReference },
  { tag: "widget:block:table", identity: state => state.facet(imageResolver) },
  { tag: "widget:block:complex-table", identity: state => state.facet(imageResolver) },
]

const PARAGRAPH_PROJECTION_TAGS: ReadonlySet<string> = new Set([
  "widget:image",
  "mark:omd-unresolved-ref",
  "line:omd-image-line--center",
  "line:omd-image-line--right",
])

export function staleProjectionRanges(
  tr: Transaction,
  specs: readonly DecoSpec[],
): RebuildRange[] {
  const alignChanged = tr.startState.facet(imageAlignDefault) !== tr.state.facet(imageAlignDefault)
  const stale = new Set(
    semanticProjections
      .filter(projection => projection.identity(tr.startState) !== projection.identity(tr.state))
      .map(projection => projection.tag),
  )
  if (stale.size === 0) return []
  const doc = tr.state.doc
  const ranges: RebuildRange[] = []
  for (const spec of specs) {
    if (!stale.has(spec.tag)) continue
    const mappedFrom = tr.changes.mapPos(spec.from, -1)
    const mappedTo = tr.changes.mapPos(spec.to, 1)
    if (mappedFrom > mappedTo) continue
    if (PARAGRAPH_PROJECTION_TAGS.has(spec.tag)) {
      const para = enclosingParagraphRange(tr.state, mappedFrom, mappedTo)
      if (para) {
        ranges.push(para)
        continue
      }
    }
    ranges.push({
      from: doc.lineAt(mappedFrom).from,
      to: doc.lineAt(mappedTo).to,
    })
  }
  if (alignChanged) {
    const sel = tr.state.selection.main
    const endpoints = sel.from === sel.to ? [sel.from] : [sel.from, sel.to]
    for (const pos of endpoints) {
      const para = enclosingParagraphRange(tr.state, pos, pos)
      if (para) ranges.push(para)
    }
  }
  return ranges
}

function enclosingParagraphRange(
  state: EditorState,
  from: number,
  to: number,
): RebuildRange | null {
  const direct = paragraphAt(state, from, to)
  if (direct) return direct
  if (from !== to) return null
  const line = state.doc.lineAt(from)
  return line.to > from ? paragraphAt(state, line.to, line.to) : null
}

function paragraphAt(state: EditorState, pos: number, minTo: number): RebuildRange | null {
  const tree = syntaxTree(state)
  if (tree.length < Math.max(pos, minTo)) return null
  for (const side of [1, -1] as const) {
    for (let node: SyntaxNode | null = tree.resolve(pos, side); node; node = node.parent) {
      if (node.name === "Paragraph" && node.to >= minTo) {
        return {
          from: state.doc.lineAt(node.from).from,
          to: state.doc.lineAt(node.to).to,
        }
      }
    }
  }
  return null
}
