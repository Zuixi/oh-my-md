import { syntaxTreeAvailable } from "@codemirror/language"
import { StateEffect, StateField, type EditorState, type Transaction } from "@codemirror/state"
import type { SyntaxNode } from "@lezer/common"
import { blockSelected } from "../decorations/blockSelection"
import { getTableEditSession } from "./directEdit"
import { tableNodeAt } from "./navigate"

interface RevealedTable {
  readonly from: number
  readonly to: number
  readonly reason: "explicit" | "authored"
}

export const revealTableSource = StateEffect.define<null>()
export const hideTableSource = StateEffect.define<null>()

export const pendingAuthoredTable: StateField<number | null> = StateField.define<number | null>({
  create: () => null,
  update(value, tr) {
    if (tr.effects.some(effect => effect.is(revealTableSource) || effect.is(hideTableSource))) {
      return null
    }
    if (tr.docChanged) {
      if (!isUserAuthoredEdit(tr)) return null
      if (getTableEditSession(tr.startState) || getTableEditSession(tr.state)) return null
      const head = clampPos(tr.newSelection.main.head, tr.state.doc.length)
      if (oldHeadInsideTable(tr, head)) return null
      if (syntaxTreeAvailable(tr.state, Math.min(head + 1, tr.state.doc.length))) return null
      return head
    }
    if (value == null) return null
    return syntaxTreeAvailable(tr.state, Math.min(value + 1, tr.state.doc.length)) ? null : value
  },
})

export const tableSourceRevealed: StateField<RevealedTable | null> = StateField.define<RevealedTable | null>({
  create() {
    return null
  },
  update(value, tr) {
    if (tr.effects.some(effect => effect.is(hideTableSource))) {
      return null
    }
    if (tr.effects.some(effect => effect.is(revealTableSource))) {
      return revealedTableAtHead(tr.state)
    }
    const authored = authoredTableRange(tr)
    if (authored) return authored
    const parsed = pendingTableRange(tr)
    if (parsed) return parsed
    if (!value) return null
    const mapped = mapRevealedTable(value, tr)
    if (!mapped) return null
    const selection = tr.newSelection.main
    if (!selectionIntersects(selection.from, selection.to, mapped)) return null
    const anchored = currentTableRange(tr.state, mapped, selection.head)
    if (!anchored) return null
    if (!selectionIntersects(selection.from, selection.to, anchored)) return null
    if (
      anchored.from === value.from
      && anchored.to === value.to
      && anchored.reason === value.reason
    ) return value
    return anchored
  },
})

export function isTableSourceRevealed(s: EditorState): boolean {
  return s.field(tableSourceRevealed, false) != null
}

export function isRevealedTableRange(s: EditorState, from: number, to: number): boolean {
  const range = s.field(tableSourceRevealed, false)
  return range != null && range.from === from && range.to === to
}

export function isTableShownAsSource(s: EditorState, from: number, to: number): boolean {
  const range = s.field(tableSourceRevealed, false)
  if (!range || range.from !== from || range.to !== to) return false
  const { anchor } = s.selection.main
  return blockSelected(s, from, to) || (anchor >= from && anchor <= to)
}

export function isTableAuthoredAsSource(s: EditorState, from: number, to: number): boolean {
  return s.field(tableSourceRevealed, false)?.reason === "authored"
    && isTableShownAsSource(s, from, to)
}

function revealedTableAtHead(s: EditorState): RevealedTable | null {
  const head = s.selection.main.head
  const node = tableNodeAt(s, head)
  if (!node || head < node.from || head > node.to) return null
  return { from: node.from, to: node.to, reason: "explicit" }
}

function authoredTableRange(tr: Transaction): RevealedTable | null {
  if (!tr.docChanged) return null
  if (!isUserAuthoredEdit(tr)) return null
  if (getTableEditSession(tr.startState) || getTableEditSession(tr.state)) return null
  const head = clampPos(tr.newSelection.main.head, tr.state.doc.length)
  const node = tableNodeAtAvailable(tr.state, head)
  if (!node) return null
  if (oldHeadInsideTable(tr, head) || oldTableExistedAtNode(tr, node)) return null
  return { from: node.from, to: node.to, reason: "authored" }
}

function pendingTableRange(tr: Transaction): RevealedTable | null {
  if (tr.docChanged) return null
  const pendingHead = tr.startState.field(pendingAuthoredTable, false) ?? null
  if (pendingHead == null) return null
  const node = tableNodeAtAvailable(tr.state, pendingHead)
  if (!node) return null
  const range: RevealedTable = { from: node.from, to: node.to, reason: "authored" }
  const selection = tr.newSelection.main
  return selectionIntersects(selection.from, selection.to, range) ? range : null
}

function isUserAuthoredEdit(tr: Transaction): boolean {
  if (tr.isUserEvent("input.paste") || tr.isUserEvent("input.drop")) return false
  return tr.isUserEvent("input") || tr.isUserEvent("delete")
}

function oldTableExistedAtNode(tr: Transaction, node: SyntaxNode): boolean {
  const oldState = tr.startState
  const oldLength = oldState.doc.length
  const probe = mapNewToOld(tr, Math.min(node.from + 1, node.to))
  if (!syntaxTreeAvailable(oldState, Math.min(probe + 1, oldLength))) return false
  const oldNode = tableNodeAt(oldState, clampPos(probe, oldLength))
  return Boolean(oldNode && probe >= oldNode.from && probe <= oldNode.to)
}

function oldHeadInsideTable(tr: Transaction, head: number): boolean {
  const oldState = tr.startState
  const oldLength = oldState.doc.length
  const oldHead = mapNewToOld(tr, head)
  if (!syntaxTreeAvailable(oldState, Math.min(oldHead + 1, oldLength))) return false
  const oldNode = tableNodeAt(oldState, clampPos(oldHead, oldLength))
  return Boolean(oldNode && oldHead >= oldNode.from && oldHead <= oldNode.to)
}

function tableNodeAtAvailable(s: EditorState, pos: number): SyntaxNode | null {
  const probe = clampPos(pos, s.doc.length)
  if (!syntaxTreeAvailable(s, Math.min(probe + 1, s.doc.length))) return null
  const node = tableNodeAt(s, probe)
  if (!node || probe < node.from || probe > node.to) return null
  return node
}

function clampPos(pos: number, length: number): number {
  return Math.min(Math.max(pos, 0), length)
}

function mapNewToOld(tr: Transaction, newPos: number): number {
  let oldPos = newPos
  tr.changes.iterChangedRanges((fromA, toA, fromB, toB) => {
    if (fromB !== toB) {
      if (newPos >= toB) {
        oldPos += (toA - fromA) - (toB - fromB)
      } else if (newPos > fromB) {
        oldPos = fromA + Math.min(newPos - fromB, toA - fromA)
      }
    } else if (newPos > toB) {
      oldPos += toA - fromA
    } else if (newPos === toB) {
      oldPos = fromA
    }
  })
  return Math.max(0, Math.min(oldPos, tr.startState.doc.length))
}

function currentTableRange(
  s: EditorState,
  mapped: RevealedTable,
  selectionHead: number,
): RevealedTable | null {
  const length = s.doc.length
  const clamp = (pos: number) => Math.min(Math.max(pos, 0), length)
  const probes = [
    clamp(selectionHead),
    clamp(mapped.from),
    clamp(mapped.to),
  ]
  for (const probe of probes) {
    if (!syntaxTreeAvailable(s, Math.min(probe + 1, length))) continue
    const node = tableNodeAt(s, probe)
    if (!node) continue
    if (probe < node.from || probe > node.to) continue
    if (node.from >= mapped.to || node.to <= mapped.from) continue
    return { from: node.from, to: node.to, reason: mapped.reason }
  }
  return null
}

function mapRevealedTable(range: RevealedTable, tr: Transaction): RevealedTable | null {
  if (!tr.docChanged) return range
  const from = tr.changes.mapPos(range.from, -1)
  const to = tr.changes.mapPos(range.to, 1)
  if (from > to || (from === to && range.from < range.to)) return null
  return { from, to, reason: range.reason }
}

function selectionIntersects(
  from: number,
  to: number,
  range: RevealedTable,
): boolean {
  return from <= range.to && to >= range.from
}
