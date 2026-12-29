import { Transaction, type ChangeDesc, type EditorState } from "@codemirror/state"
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

const MAP_FROM_ASSOC = 1
const MAP_TO_ASSOC = -1

function visibleScanAnchors(view: EditorView): OrderedRenumberRange[] {
  const ranges = view.visibleRanges
  if (ranges.length > 0) return ranges.map(range => ({ from: range.from, to: range.to }))
  const head = view.state.selection.main.head
  return [{ from: head, to: head }]
}

function mapRenumberRange(range: OrderedRenumberRange, changes: ChangeDesc): OrderedRenumberRange {
  return {
    from: changes.mapPos(range.from, MAP_FROM_ASSOC),
    to: changes.mapPos(range.to, MAP_TO_ASSOC),
  }
}

function subtractRanges(
  ranges: readonly OrderedRenumberRange[],
  removed: readonly OrderedRenumberRange[],
): OrderedRenumberRange[] {
  if (removed.length === 0) return [...ranges]
  return ranges.filter(range => !removed.some(cut => cut.from <= range.to && range.from <= cut.to))
}

interface RenumberScanPlan {
  changed: OrderedRenumberRange[]
  visible: boolean
}

const EMPTY_SCAN_PLAN: RenumberScanPlan = { changed: [], visible: false }

export const orderedRenumber = ViewPlugin.fromClass(class {
  private isDestroyed = false
  private hasUserDocChange = false
  private microtaskScheduled = false
  private scanPlan: RenumberScanPlan = { changed: [], visible: true }
  private remoteRanges: OrderedRenumberRange[] = []

  constructor(readonly view: EditorView) {
    this.scheduleApply()
  }

  update(update: ViewUpdate) {
    if (this.isDestroyed) return
    if (update.transactions.some(tr => tr.annotation(orderedRenumberAnn))) return
    if (update.transactions.some(tr => tr.annotation(Transaction.remote))) {
      if (update.docChanged) this.recordRemoteChanges(update)
      return
    }
    if (update.transactions.some(tr => tr.docChanged && (
      tr.annotation(suppressOrderedRenumberForTableEdit)
      || tr.effects.some(isTableSessionRestore)
    ))) {
      this.mapPendingRanges(update.changes)
      return
    }
    const treeChanged = syntaxTree(update.state) !== syntaxTree(update.startState)
    if (!update.docChanged && !treeChanged) return
    if (update.docChanged) this.hasUserDocChange = true
    this.recordScan(update, treeChanged)
    this.scheduleApply()
  }

  destroy() {
    this.isDestroyed = true
  }

  private scheduleApply() {
    if (this.microtaskScheduled || this.isDestroyed) return
    this.microtaskScheduled = true
    queueMicrotask(() => {
      this.microtaskScheduled = false
      this.apply()
    })
  }

  private mapPendingRanges(changes: ChangeDesc) {
    if (this.scanPlan.changed.length > 0) {
      this.scanPlan = {
        ...this.scanPlan,
        changed: mergeRanges(this.scanPlan.changed.map(range => mapRenumberRange(range, changes))),
      }
    }
    if (this.remoteRanges.length > 0) {
      this.remoteRanges = mergeRanges(this.remoteRanges.map(range => mapRenumberRange(range, changes)))
    }
  }

  private recordRemoteChanges(update: ViewUpdate) {
    this.mapPendingRanges(update.changes)
    if (syntaxTree(update.state).length >= update.state.doc.length) return
    const inserted: OrderedRenumberRange[] = []
    update.changes.iterChangedRanges((_fromA, _toA, fromB, toB) => {
      if (toB > fromB) inserted.push({ from: fromB, to: toB })
    })
    if (inserted.length > 0) {
      this.remoteRanges = mergeRanges([...this.remoteRanges, ...inserted])
    }
  }

  private recordScan(update: ViewUpdate, treeChanged: boolean) {
    const unparsed = (state: EditorState) => state.doc.length - syntaxTree(state).length
    const grew = treeChanged && unparsed(update.startState) > unparsed(update.state)
    const captured: OrderedRenumberRange[] = []
    update.changes.iterChangedRanges((_fromA, _toA, fromB, toB) => {
      captured.push({ from: fromB, to: toB })
    })
    if (this.remoteRanges.length > 0 && update.docChanged) {
      this.remoteRanges = subtractRanges(
        mergeRanges(this.remoteRanges.map(range => mapRenumberRange(range, update.changes))),
        captured,
      )
    }
    this.scanPlan = {
      changed: mergeRanges([
        ...this.scanPlan.changed.map(range => mapRenumberRange(range, update.changes)),
        ...captured,
      ]),
      visible: this.scanPlan.visible || grew,
    }
  }

  private apply() {
    if (this.isDestroyed || this.view.composing) return
    const state = this.view.state
    if (state.readOnly) return
    const scanRanges = this.consumeScanRanges()
    const treeLength = syntaxTree(state).length
    const excluded = this.remoteRanges
    if (treeLength >= state.doc.length) this.remoteRanges = []
    if (state.field(orderedNormalizationState, false)?.suppressed) return
    const rawChanges = scanRanges === null
      ? orderedRenumberChanges(state)
      : dedupeMarkChanges(scanRanges.flatMap(range => orderedRenumberChanges(state, range)))
    const changes = excluded.length === 0
      ? rawChanges
      : rawChanges.filter(change => !excluded.some(range => change.from >= range.from && change.to <= range.to))
    if (changes.length === 0) return
    const trigger = normalizationTrigger(
      this.hasUserDocChange,
      treeLength,
      state.doc.length,
    )
    this.view.dispatch(buildOrderedNormalizationTransaction(state, trigger, changes))
  }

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
