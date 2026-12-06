import { syntaxTree, syntaxTreeAvailable } from "@codemirror/language"
import type { EditorState } from "@codemirror/state"
import type { SyntaxNode } from "@lezer/common"

export const CODE_NODES = new Set(["InlineCode", "FencedCode", "CodeBlock"])

export const VERBATIM_NODES = new Set([
  ...CODE_NODES,
  "InlineMath",
  "MathBlock",
  "FrontMatter",
])

const INLINE_VERBATIM_NODES = new Set(["InlineCode", "InlineMath"])

function inNodes(state: EditorState, pos: number, names: ReadonlySet<string>): boolean {
  for (let node: SyntaxNode | null = syntaxTree(state).resolveInner(pos, -1); node; node = node.parent) {
    if (!names.has(node.name)) continue
    // Inline verbatim spans are closed by their delimiters, so a caret on either
    // outer edge sits in surrounding prose unless an outer verbatim ancestor
    // encloses it.
    if (INLINE_VERBATIM_NODES.has(node.name) && !(pos > node.from && pos < node.to)) {
      continue
    }
    return true
  }
  return false
}

export function inCode(state: EditorState, pos: number): boolean {
  return inNodes(state, pos, CODE_NODES)
}

export function inVerbatim(state: EditorState, pos: number): boolean {
  if (!syntaxTreeAvailable(state, pos + 1)) return true
  return inNodes(state, pos, VERBATIM_NODES)
}

function endpointOverlapsVerbatim(
  state: EditorState,
  pos: number,
  side: -1 | 1,
  start: number,
  end: number,
): boolean {
  for (let node: SyntaxNode | null = syntaxTree(state).resolveInner(pos, side); node; node = node.parent) {
    if (VERBATIM_NODES.has(node.name) && node.from < end && node.to > start) return true
  }
  return false
}

export function inVerbatimRange(state: EditorState, from: number, to: number): boolean {
  if (from === to) return inVerbatim(state, from)
  const start = Math.min(from, to)
  const end = Math.max(from, to)
  if (!syntaxTreeAvailable(state, Math.min(end, state.doc.length))) return true
  if (endpointOverlapsVerbatim(state, start, 1, start, end)) return true
  if (endpointOverlapsVerbatim(state, end, -1, start, end)) return true
  let found = false
  syntaxTree(state).iterate({
    from: start,
    to: end,
    enter(node) {
      if (node.from >= end || node.to <= start) return
      if (VERBATIM_NODES.has(node.name)) {
        found = true
        return false
      }
    },
  })
  return found
}
