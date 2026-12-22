import { syntaxTreeAvailable } from "@codemirror/language"
import { StateEffect, StateField, type EditorState, type Transaction } from "@codemirror/state"
import { blockSelected } from "../decorations/blockSelection"
import { getTableEditSession } from "./directEdit"
import { tableNodeAt } from "./navigate"

/**
 * The single table currently projected as Markdown source. `null` means no table is revealed.
 * The range lives in the field value: `revealTableSource` carries no position, its position
 * comes from the selection head of the same transaction.
 */
interface RevealedTable {
  readonly from: number
  readonly to: number
}

export const revealTableSource = StateEffect.define<null>()

export const tableSourceRevealed: StateField<RevealedTable | null> = StateField.define<RevealedTable | null>({
  create() {
    return null
  },
  update(value, tr) {
    if (tr.effects.some(effect => effect.is(revealTableSource))) {
      return revealedTableAtHead(tr.state)
    }
    const authored = authoredTableRange(tr)
    if (authored) return authored
    if (!value) return null
    const mapped = mapRevealedTable(value, tr)
    if (!mapped) return null
    const selection = tr.newSelection.main
    if (!selectionIntersects(selection.from, selection.to, mapped)) return null
    // Re-anchor to the live `Table` node every update: parser growth (a new row or column)
    // otherwise leaves the stale range behind and remounts the widget mid-edit.
    const anchored = currentTableRange(tr.state, mapped, selection.head)
    if (!anchored) return null
    if (!selectionIntersects(selection.from, selection.to, anchored)) return null
    if (anchored.from === value.from && anchored.to === value.to) return value
    return anchored
  },
})

export function isTableSourceRevealed(state: EditorState): boolean {
  return state.field(tableSourceRevealed, false) != null
}

/** Only the recorded table can enter source lines. Ranges compare by node start/end. */
export function isRevealedTableRange(state: EditorState, from: number, to: number): boolean {
  const range = state.field(tableSourceRevealed, false)
  return range != null && range.from === from && range.to === to
}

/**
 * True while the table at `from..to` is projected as Markdown source in Live Preview: it is
 * the revealed table and the selection still reaches into it (partly selected, or anchored
 * inside). A selection that covers the whole table from outside renders the widget again even
 * though the reveal is kept. `blocks.ts` (source lines vs `TableWidget`) and the floating
 * source toolbar both decide with this, so the toolbar never floats over a mounted widget.
 * Global Source mode has no widget; callers check it before asking.
 */
export function isTableShownAsSource(state: EditorState, from: number, to: number): boolean {
  if (!isRevealedTableRange(state, from, to)) return false
  const { anchor } = state.selection.main
  return blockSelected(state, from, to) || (anchor >= from && anchor <= to)
}

function revealedTableAtHead(state: EditorState): RevealedTable | null {
  const head = state.selection.main.head
  const node = tableNodeAt(state, head)
  if (!node || head < node.from || head > node.to) return null
  return { from: node.from, to: node.to }
}

/**
 * A user typing/deleting transaction that creates a new `Table` node under the caret marks
 * that table revealed: the user is authoring raw Markdown rows, so Live Preview must keep the
 * lines as source instead of swapping in the rendered widget mid-typing. A table that already
 * existed at that position (including documents opened with a table) is left untouched.
 */
function authoredTableRange(tr: Transaction): RevealedTable | null {
  if (!tr.docChanged) return null
  if (!tr.isUserEvent("input") && !tr.isUserEvent("delete")) return null
  if (getTableEditSession(tr.startState) || getTableEditSession(tr.state)) return null
  const head = tr.newSelection.main.head
  const state = tr.state
  const probe = Math.min(Math.max(head, 0), state.doc.length)
  if (!syntaxTreeAvailable(state, Math.min(probe + 1, state.doc.length))) return null
  const node = tableNodeAt(state, probe)
  if (!node || probe < node.from || probe > node.to) return null
  const oldHead = mapNewToOld(tr, head)
  const oldState = tr.startState
  const oldLength = oldState.doc.length
  if (syntaxTreeAvailable(oldState, Math.min(oldHead + 1, oldLength))) {
    const oldNode = tableNodeAt(oldState, Math.min(Math.max(oldHead, 0), oldLength))
    if (oldNode && oldHead >= oldNode.from && oldHead <= oldNode.to) return null
  }
  return { from: node.from, to: node.to }
}

/** Map a position in the transaction's new document back to `tr.startState`'s document. */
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
  state: EditorState,
  mapped: RevealedTable,
  selectionHead: number,
): RevealedTable | null {
  const length = state.doc.length
  const clamp = (pos: number) => Math.min(Math.max(pos, 0), length)
  const probes = [
    clamp(selectionHead),
    clamp(mapped.from),
    clamp(mapped.to),
  ]
  for (const probe of probes) {
    if (!syntaxTreeAvailable(state, Math.min(probe + 1, length))) continue
    const node = tableNodeAt(state, probe)
    if (!node) continue
    if (probe < node.from || probe > node.to) continue
    if (node.from > mapped.to || node.to < mapped.from) continue
    return { from: node.from, to: node.to }
  }
  return null
}

function mapRevealedTable(range: RevealedTable, tr: Transaction): RevealedTable | null {
  if (!tr.docChanged) return range
  const from = tr.changes.mapPos(range.from, -1)
  const to = tr.changes.mapPos(range.to, 1)
  return from <= to ? { from, to } : null
}

function selectionIntersects(from: number, to: number, range: RevealedTable): boolean {
  return from <= range.to && to >= range.from
}
