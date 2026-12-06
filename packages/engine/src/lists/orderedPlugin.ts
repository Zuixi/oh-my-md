import type { ChangeDesc, EditorState } from "@codemirror/state"
import { syntaxTree } from "@codemirror/language"
import { EditorView, ViewPlugin, type ViewUpdate } from "@codemirror/view"
import { safeModeRenderingEnabled } from "../safeModeRendering"
import { editorPerformancePolicy } from "../performancePolicy"
import { suppressOrderedRenumberForTableEdit, isTableSessionRestore } from "../tables/directEdit"
import { mergeRanges } from "../decorations/ranges"
import {
  RENUMBER_SCAN_MARGIN_CHARS,
  STEADY_EDIT_SCAN_MARGIN_CHARS,
  buildOrderedNormalizationTransaction,
  dedupeMarkChanges,
  normalizationTrigger,
  orderedNormalizationState,
  orderedRenumberAnn,
  orderedRenumberChanges,
  type OrderedRenumberRange,
} from "./ordered"

// A user edit at a marker boundary belongs to the surrounding text, never to the marker range.
const MAP_FROM_ASSOC = 1
const MAP_TO_ASSOC = -1

// Visible anchors: CM's half-open [from, to) endpoints participate as positions unchanged (unlike
// buildDriver.visibleRegions, which closes them to [from, to-1]); an empty viewport falls back to
// the caret, because the type contract does not promise a non-empty list.
function visibleScanAnchors(view: EditorView): OrderedRenumberRange[] {
  const ranges = view.visibleRanges
  if (ranges.length > 0) return ranges.map(range => ({ from: range.from, to: range.to }))
  const head = view.state.selection.main.head
  return [{ from: head, to: head }]
}

// Scan ranges map through document changes: updates arriving before the microtask `apply` must map
// the previous ranges to the newest coordinates. The margin (100k entry/safe mode, 2k steady)
// absorbs the ±1 assoc difference at an adjacent insertion.
function mapRenumberRange(range: OrderedRenumberRange, changes: ChangeDesc): OrderedRenumberRange {
  return {
    from: changes.mapPos(range.from, MAP_FROM_ASSOC),
    to: changes.mapPos(range.to, MAP_TO_ASSOC),
  }
}

// Plan for the next scan, consumed by the microtask `apply`: `changed` holds the docChanged
// ranges (already mapped to the newest state); `visible` marks a preview-entry or tree-growth
// pass, which scans the visible window (windowed) or the whole tree. Updates arriving before the
// microtask accumulate into one plan (changed ranges mapped and merged, `visible` only latched).
interface RenumberScanPlan {
  changed: OrderedRenumberRange[]
  visible: boolean
}

const EMPTY_SCAN_PLAN: RenumberScanPlan = { changed: [], visible: false }

export const orderedRenumber = ViewPlugin.fromClass(class {
  private isDestroyed = false
  // Latched by the user's first document change: from then on, a pass over a complete syntax tree
  // is a follow-up to that edit rather than part of entering live preview.
  private hasUserDocChange = false
  // One queued apply per tick: a burst of keystrokes between two microtask checkpoints records
  // into the same scan plan and must not queue one full pass each.
  private microtaskScheduled = false
  // The constructor queues the preview-entry pass as a visible-window scan (safe mode); with the
  // switch off, `apply` ignores the plan and scans the whole tree. The plan is always complete
  // anyway, so flipping the switch mid-session (desktop tab switch) cannot drop pending ranges.
  private scanPlan: RenumberScanPlan = { changed: [], visible: true }

  constructor(readonly view: EditorView) {
    this.scheduleApply()
  }

  update(update: ViewUpdate) {
    if (this.isDestroyed) return
    if (update.transactions.some(tr => tr.annotation(orderedRenumberAnn))) return
    // A direct table edit (and its undo/redo replay) must not trigger renumbering: the replay
    // transaction only carries history effects, the suppression annotation stays on the input.
    if (update.transactions.some(tr => tr.docChanged && (
      tr.annotation(suppressOrderedRenumberForTableEdit)
      || tr.effects.some(isTableSessionRestore)
    ))) return
    // A doc change usually rebuilds the syntax tree, so `treeChanged` alone says nothing about
    // whether the renumberer has to look beyond the edit (see `recordScan`).
    const treeChanged = syntaxTree(update.state) !== syntaxTree(update.startState)
    if (!update.docChanged && !treeChanged) return
    if (update.docChanged) this.hasUserDocChange = true
    this.recordScan(update, treeChanged)
    this.scheduleApply()
  }

  destroy() {
    this.isDestroyed = true
  }

  /** Queues one apply per tick (see `microtaskScheduled`); a destroyed plugin stops scheduling. */
  private scheduleApply() {
    if (this.microtaskScheduled || this.isDestroyed) return
    this.microtaskScheduled = true
    queueMicrotask(() => {
      this.microtaskScheduled = false
      this.apply()
    })
  }

  // Records this pass's scan plan: a docChanged update contributes its changed ranges (mapped
  // from the previous plan, then merged); a latched `visible` means preview entry (constructor),
  // or background parse progress. Progress is a shrinking unparsed tail — only text the previous
  // pass never saw can hold newly numbered lists, while a user edit usually truncates the tree at
  // the change and grows that tail. Counting the latter as growth would make every keystroke an
  // entry-wide scan.
  private recordScan(update: ViewUpdate, treeChanged: boolean) {
    const unparsed = (state: EditorState) => state.doc.length - syntaxTree(state).length
    const grew = treeChanged && unparsed(update.startState) > unparsed(update.state)
    const captured: OrderedRenumberRange[] = []
    update.changes.iterChangedRanges((_fromA, _toA, fromB, toB) => {
      captured.push({ from: fromB, to: toB })
    })
    this.scanPlan = {
      changed: mergeRanges([
        ...this.scanPlan.changed.map(range => mapRenumberRange(range, update.changes)),
        ...captured,
      ]),
      visible: this.scanPlan.visible || grew,
    }
  }

  private apply() {
    // Composing input is transient: skip the pass but keep the plan, so the next update after
    // composition ends re-queues and still consumes the ranges accumulated meanwhile.
    if (this.isDestroyed || this.view.composing) return
    const state = this.view.state
    // A read-only document (HUGE-tier live preview) must not be rewritten programmatically: stale
    // markers stay as typed, with no normalization transaction and no pending notice.
    if (state.readOnly) return
    const scanRanges = this.consumeScanRanges()
    // Suppression after a reject has no release path; the plan was already discarded above, so the
    // changed ranges cannot accumulate through coordinate mapping on every later edit.
    if (state.field(orderedNormalizationState, false)?.suppressed) return
    const changes = scanRanges === null
      ? orderedRenumberChanges(state)
      : dedupeMarkChanges(scanRanges.flatMap(range => orderedRenumberChanges(state, range)))
    if (changes.length === 0) return
    const trigger = normalizationTrigger(
      this.hasUserDocChange,
      syntaxTree(state).length,
      state.doc.length,
    )
    this.view.dispatch(buildOrderedNormalizationTransaction(state, trigger, changes))
  }

  // Takes and clears this pass's scan ranges. Preview entry and parse progress (`visible`) return
  // null without windowing (whole-tree scan, unchanged behavior) and otherwise use the visible
  // anchors plus the changed ranges widened by RENUMBER_SCAN_MARGIN_CHARS. A steady-state edit
  // only widens its own changed ranges by `steadyScanMarginChars` (2_048 chars, so deleting prose
  // between two ordered lists still renumbers the merged list).
  private consumeScanRanges(): OrderedRenumberRange[] | null {
    const plan = this.scanPlan
    this.scanPlan = EMPTY_SCAN_PLAN
    const state = this.view.state
    if (plan.visible) {
      if (!this.windowed(state)) return null
      return this.expandScanRanges(
        [...visibleScanAnchors(this.view), ...plan.changed],
        RENUMBER_SCAN_MARGIN_CHARS,
      )
    }
    if (plan.changed.length === 0) return []
    return this.expandScanRanges(plan.changed, this.steadyScanMarginChars(state))
  }

  private expandScanRanges(
    ranges: readonly OrderedRenumberRange[],
    margin: number,
  ): OrderedRenumberRange[] {
    const length = this.view.state.doc.length
    return mergeRanges(ranges.map(range => ({
      from: Math.max(0, range.from - margin),
      to: Math.min(length, range.to + margin),
    })))
  }

  // The legacy global safe mode (no per-view policy) keeps the 100k safety margin; every other
  // steady path narrows to the edit neighborhood. orderedRenumberSafeMode.test.ts pins the former.
  private steadyScanMarginChars(state: EditorState): number {
    const policy = editorPerformancePolicy(state)
    return this.windowed(state) && policy?.liveWindowChars === undefined
      ? RENUMBER_SCAN_MARGIN_CHARS
      : STEADY_EDIT_SCAN_MARGIN_CHARS
  }

  private windowed(state: EditorState = this.view.state): boolean {
    const policy = editorPerformancePolicy(state)
    return policy ? policy.windowLiveDecorations : safeModeRenderingEnabled()
  }
})
