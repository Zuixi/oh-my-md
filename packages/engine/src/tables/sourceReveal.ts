import { syntaxTreeAvailable } from "@codemirror/language"
import { StateEffect, StateField, type EditorState, type Transaction } from "@codemirror/state"
import type { SyntaxNode } from "@lezer/common"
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
  readonly reason: "explicit" | "authored"
}

export const revealTableSource = StateEffect.define<null>()

/**
 * Caret head of a user input/delete transaction that may be creating a table while the
 * incremental parser has not yet covered the edited region. CodeMirror parses asynchronously
 * in the background; when the edit transaction cannot synchronously parse the new text, the
 * `Table` node only appears in a later parse-completion transaction. Remembering the authored
 * caret lets `tableSourceRevealed` resolve the reveal when that tree arrives, without treating
 * a table that was merely opened from disk as authored.
 */
export const pendingAuthoredTable: StateField<number | null> = StateField.define<number | null>({
  create: () => null,
  update(value, tr) {
    if (tr.effects.some(effect => effect.is(revealTableSource))) return null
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
    if (!selectionIntersects(tr.state, selection.from, selection.to, mapped)) return null
    // Re-anchor to the live `Table` node every update: parser growth (a new row or column)
    // otherwise leaves the stale range behind and remounts the widget mid-edit.
    const anchored = currentTableRange(tr.state, mapped, selection.head)
    if (!anchored) return null
    if (!selectionIntersects(tr.state, selection.from, selection.to, anchored)) return null
    if (
      anchored.from === value.from
      && anchored.to === value.to
      && anchored.reason === value.reason
    ) return value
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
  const range = state.field(tableSourceRevealed, false)
  if (!range || range.from !== from || range.to !== to) return false
  const { anchor } = state.selection.main
  return blockSelected(state, from, to) || (anchor >= from && anchor <= reachEnd(state, range))
}

/**
 * Shown as source because the user is typing it: `Enter` is then a plain newline so data
 * rows can be written below a header-only table, instead of the rendered "exit" contract.
 */
export function isTableAuthoredAsSource(state: EditorState, from: number, to: number): boolean {
  return state.field(tableSourceRevealed, false)?.reason === "authored"
    && isTableShownAsSource(state, from, to)
}

function revealedTableAtHead(state: EditorState): RevealedTable | null {
  const head = state.selection.main.head
  const node = tableNodeAt(state, head)
  if (!node || head < node.from || head > node.to) return null
  return { from: node.from, to: node.to, reason: "explicit" }
}

/**
 * A user typing/deleting transaction that creates a new `Table` node under the caret marks
 * that table revealed: the user is authoring raw Markdown rows, so Live Preview must keep the
 * lines as source instead of swapping in the rendered widget mid-typing. A table that already
 * existed at that position (including documents opened with a table) is left untouched.
 */
function authoredTableRange(tr: Transaction): RevealedTable | null {
  if (!tr.docChanged) return null
  if (!isUserAuthoredEdit(tr)) return null
  if (getTableEditSession(tr.startState) || getTableEditSession(tr.state)) return null
  const head = clampPos(tr.newSelection.main.head, tr.state.doc.length)
  const node = tableNodeAtAvailable(tr.state, head)
  if (!node) return null
  if (oldHeadInsideTable(tr, head)) return null
  return { from: node.from, to: node.to, reason: "authored" }
}

/** Resolve a pending authored caret once the asynchronous parser produces the table. */
function pendingTableRange(tr: Transaction): RevealedTable | null {
  if (tr.docChanged) return null
  const pendingHead = tr.startState.field(pendingAuthoredTable, false) ?? null
  if (pendingHead == null) return null
  const node = tableNodeAtAvailable(tr.state, pendingHead)
  if (!node) return null
  const range: RevealedTable = { from: node.from, to: node.to, reason: "authored" }
  const selection = tr.newSelection.main
  return selectionIntersects(tr.state, selection.from, selection.to, range) ? range : null
}

function isUserAuthoredEdit(tr: Transaction): boolean {
  if (tr.isUserEvent("input.paste") || tr.isUserEvent("input.drop")) return false
  return tr.isUserEvent("input") || tr.isUserEvent("delete")
}

/** Whether the mapped old caret already lived inside a parsed table (an existing table edit). */
function oldHeadInsideTable(tr: Transaction, head: number): boolean {
  const oldState = tr.startState
  const oldLength = oldState.doc.length
  const oldHead = mapNewToOld(tr, head)
  if (!syntaxTreeAvailable(oldState, Math.min(oldHead + 1, oldLength))) return false
  const oldNode = tableNodeAt(oldState, clampPos(oldHead, oldLength))
  return Boolean(oldNode && oldHead >= oldNode.from && oldHead <= oldNode.to)
}

/** The live `Table` node at `pos`, or `null` when the parser has not reached `pos` yet. */
function tableNodeAtAvailable(state: EditorState, pos: number): SyntaxNode | null {
  const probe = clampPos(pos, state.doc.length)
  if (!syntaxTreeAvailable(state, Math.min(probe + 1, state.doc.length))) return null
  const node = tableNodeAt(state, probe)
  if (!node || probe < node.from || probe > node.to) return null
  return node
}

function clampPos(pos: number, length: number): number {
  return Math.min(Math.max(pos, 0), length)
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
    return { from: node.from, to: node.to, reason: mapped.reason }
  }
  return null
}

/**
 * Last position the caret may occupy while the table stays source. An authored table also
 * keeps the blank line right below it, where `Enter` puts the caret to type the next row.
 */
function reachEnd(state: EditorState, range: RevealedTable): number {
  if (range.reason !== "authored" || range.to > state.doc.length) return range.to
  const line = state.doc.lineAt(range.to)
  if (line.number >= state.doc.lines) return range.to
  const next = state.doc.line(line.number + 1)
  return next.text.trim().length === 0 ? next.to : range.to
}

function mapRevealedTable(range: RevealedTable, tr: Transaction): RevealedTable | null {
  if (!tr.docChanged) return range
  const from = tr.changes.mapPos(range.from, -1)
  const to = tr.changes.mapPos(range.to, 1)
  return from <= to ? { from, to, reason: range.reason } : null
}

function selectionIntersects(
  state: EditorState,
  from: number,
  to: number,
  range: RevealedTable,
): boolean {
  return from <= reachEnd(state, range) && to >= range.from
}
