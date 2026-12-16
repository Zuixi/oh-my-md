import {
  type EditorState,
  type Extension,
  StateEffect,
  StateField,
  type Transaction,
} from "@codemirror/state"
import { syntaxTree, syntaxTreeAvailable } from "@codemirror/language"
import type { Tree } from "@lezer/common"
import { markdownStructureParser } from "../parse/markdownStructure"
import { destinationOf, titleOf } from "./inlineText"

import {
  buildReferenceTargets,
  createReferenceContextFromDefinitions,
  makeReferenceResolver,
  normalizeReferenceLabel,
  sameReferenceTargets,
  type MarkdownReferenceContext,
  type MarkdownSlice,
  type ReferenceDefinition,
  type ReferenceResolver,
  type ReferenceTarget,
  type SliceFn,
} from "./referenceModel"

export {
  createReferenceContextFromDefinitions,
  normalizeReferenceLabel,
  type MarkdownReferenceContext,
  type MarkdownSlice,
  type ReferenceDefinition,
  type ReferenceTarget,
}

interface Range {
  readonly from: number
  readonly to: number
}

type DefinitionFact = ReferenceDefinition

export interface ExternalReferencesPayload {
  readonly docLength: number
  readonly definitions: readonly ReferenceDefinition[]
}

export const setExternalReferences = StateEffect.define<ExternalReferencesPayload>()

interface ReferenceIndex {
  readonly defs: readonly DefinitionFact[]
  /** Document intervals already scanned for definitions; sorted, disjoint. */
  readonly scanned: readonly Range[]
  readonly targets: ReadonlyMap<string, ReferenceTarget>
  readonly resolve: ReferenceResolver
}

/**
 * Test/diagnostic counter: how many top-level blocks the index has scanned.
 * A concrete change/edit must not rescan the whole document, and a tree that
 * merely advances must only add the newly covered blocks.
 */
export const referenceIndexScanStats = {
  scannedBlocks: 0,
  reset() {
    this.scannedBlocks = 0
  },
}

/**
 * The extent we may read without forcing the parser: the committed tree is a
 * prefix of the document, and pulling the parser forward here would make every
 * keystroke pay for the rest of the document.
 */
function treeExtent(state: EditorState): number {
  return Math.min(syntaxTree(state).length, state.doc.length)
}

/**
 * Expand a missing interval to the top-level blocks that overlap it, so a
 * rescan always re-reads whole definition blocks instead of half of one.
 */
function blockRange(tree: Tree, gap: Range): Range | null {
  const cursor = tree.cursor()
  if (!cursor.childAfter(gap.from)) return null
  const from = cursor.from
  let to = cursor.to
  while (to < gap.to && cursor.nextSibling()) to = cursor.to
  return { from, to }
}

function collectDefinitions(tree: Tree, range: Range, slice: SliceFn): DefinitionFact[] {
  const out: DefinitionFact[] = []
  if (range.to <= range.from) return out
  tree.iterate({
    from: range.from,
    to: range.to,
    enter(node) {
      if (node.node.parent?.name === "Document") referenceIndexScanStats.scannedBlocks++
      if (node.name !== "LinkReference") return
      const label = node.node.getChild("LinkLabel")
      const url = node.node.getChild("URL")
      if (!label || !url) return false
      const key = normalizeReferenceLabel(slice(label.from, label.to))
      if (!key) return false
      out.push({
        from: node.from,
        to: node.to,
        label: key,
        href: destinationOf(slice(url.from, url.to)),
        title: titleOf(node.node.getChild("LinkTitle"), { sliceString: slice }),
      })
      return false
    },
  })
  return out
}

/** Sorted, merged, clamped to `[0, extent)`. */
function normalizeRanges(ranges: readonly Range[], extent: number): Range[] {
  const clamped = ranges
    .map(range => ({ from: Math.max(0, Math.min(range.from, extent)), to: Math.min(range.to, extent) }))
    .filter(range => range.to > range.from)
    .sort((a, b) => a.from - b.from)
  const merged: Range[] = []
  for (const range of clamped) {
    const last = merged[merged.length - 1]
    if (last && range.from <= last.to) merged[merged.length - 1] = { from: last.from, to: Math.max(last.to, range.to) }
    else merged.push(range)
  }
  return merged
}

function gapsBetween(scanned: readonly Range[], extent: number): Range[] {
  const gaps: Range[] = []
  let pos = 0
  for (const range of scanned) {
    if (range.from > pos) gaps.push({ from: pos, to: range.from })
    pos = Math.max(pos, range.to)
    if (pos >= extent) return gaps
  }
  if (pos < extent) gaps.push({ from: pos, to: extent })
  return gaps
}

function subtractRanges(ranges: readonly Range[], holes: readonly Range[]): Range[] {
  let out = [...ranges]
  for (const hole of holes) {
    const next: Range[] = []
    for (const range of out) {
      if (hole.to <= range.from || hole.from >= range.to) next.push(range)
      else {
        if (hole.from > range.from) next.push({ from: range.from, to: hole.from })
        if (hole.to < range.to) next.push({ from: hole.to, to: range.to })
      }
    }
    out = next
  }
  return out
}

function finishIndex(
  defs: readonly DefinitionFact[],
  scanned: readonly Range[],
  previous: ReferenceIndex | null,
  unchanged = false,
): ReferenceIndex {
  if (unchanged && previous) {
    return { defs, scanned, targets: previous.targets, resolve: previous.resolve }
  }
  const targets = buildReferenceTargets(defs)
  const resolve =
    previous && sameReferenceTargets(previous.targets, targets)
      ? previous.resolve
      : makeReferenceResolver(targets)
  return { defs, scanned, targets, resolve }
}

function scanGaps(
  state: EditorState,
  defs: readonly DefinitionFact[],
  scanned: readonly Range[],
  gaps: readonly Range[],
  previous: ReferenceIndex | null,
  droppedInMap = 0,
  forceRebuild = false,
): ReferenceIndex {
  const tree = syntaxTree(state)
  const slice: SliceFn = (from, to) => state.doc.sliceString(from, to)
  const nextDefs = [...defs]
  const covered = [...scanned]
  let droppedCount = droppedInMap
  let addedCount = 0
  for (const gap of gaps) {
    const block = blockRange(tree, gap)
    if (block) {
      // A rescan owns its blocks: drop stale facts inside them before re-reading.
      for (let i = nextDefs.length - 1; i >= 0; i--) {
        const fact = nextDefs[i]
        if (fact.from < block.to && fact.to > block.from) {
          nextDefs.splice(i, 1)
          droppedCount++
        }
      }
      const found = collectDefinitions(tree, block, slice)
      if (found.length > 0) {
        nextDefs.push(...found)
        addedCount += found.length
      }
      covered.push(block)
    }
    // The whole gap counts as scanned, including blank lines and trailing
    // newlines no node covers — otherwise every later update rescans them.
    covered.push(gap)
  }
  const unchanged = previous !== null && !forceRebuild && droppedCount === 0 && addedCount === 0
  if (!unchanged) nextDefs.sort((a, b) => a.from - b.from)
  return finishIndex(
    unchanged && defs === previous.defs ? defs : nextDefs,
    normalizeRanges(covered, treeExtent(state)),
    previous,
    unchanged,
  )
}

function createIndex(state: EditorState): ReferenceIndex {
  return scanGaps(state, [], [], gapsBetween([], treeExtent(state)), null)
}

function growIndex(tr: Transaction, value: ReferenceIndex): ReferenceIndex {
  // No language, or nothing committed yet — the tree cannot have grown.
  if (!syntaxTreeAvailable(tr.state, 0)) return value
  const extent = treeExtent(tr.state)
  const scanned = normalizeRanges(value.scanned, extent)
  const gaps = gapsBetween(scanned, extent)
  if (!gaps.length) return value
  return scanGaps(tr.state, value.defs, scanned, gaps, value)
}

function mapChangedIndex(
  tr: Transaction,
  value: ReferenceIndex,
  forceRebuild = false,
): ReferenceIndex {
  const previous: Range[] = []
  const holes: Range[] = []
  tr.changes.iterChangedRanges((fromA, toA, fromB, toB) => {
    previous.push({ from: fromA, to: toA })
    // A pure deletion joins its neighbours, so the join point itself needs a
    // rescan (deleting a newline can turn two lines into one definition).
    holes.push(
      toB > fromB
        ? { from: fromB, to: toB }
        : {
            from: Math.max(0, fromB - 1),
            to: Math.min(tr.state.doc.length, fromB + 1),
          },
    )
  })
  let droppedCount = 0
  const defs: DefinitionFact[] = []
  for (const fact of value.defs) {
    if (previous.some(range => range.from <= fact.to && range.to >= fact.from)) {
      droppedCount++
      continue
    }
    defs.push({
      from: tr.changes.mapPos(fact.from, -1),
      to: tr.changes.mapPos(fact.to, 1),
      label: fact.label,
      href: fact.href,
      title: fact.title,
    })
  }
  const extent = treeExtent(tr.state)
  const scanned = normalizeRanges(
    subtractRanges(
      value.scanned.map(range => ({
        from: tr.changes.mapPos(range.from, -1),
        to: tr.changes.mapPos(range.to, 1),
      })),
      holes,
    ),
    extent,
  )
  return scanGaps(tr.state, defs, scanned, gapsBetween(scanned, extent), value, droppedCount, forceRebuild)
}

function applyExternalReferences(
  tr: Transaction,
  current: ReferenceIndex,
  payload: ExternalReferencesPayload,
): ReferenceIndex {
  if (payload.docLength !== tr.startState.doc.length) return current
  const sorted = [...payload.definitions].sort((a, b) => a.from - b.from)
  const startLength = tr.startState.doc.length
  const seeded: ReferenceIndex = {
    defs: sorted,
    scanned: startLength > 0 ? [{ from: 0, to: startLength }] : [],
    targets: current.targets,
    resolve: current.resolve,
  }
  if (tr.docChanged) return mapChangedIndex(tr, seeded, true)
  return finishIndex(sorted, seeded.scanned, current)
}

const referenceIndexField = StateField.define<ReferenceIndex>({
  create: createIndex,
  update(value, tr) {
    let next = tr.docChanged ? mapChangedIndex(tr, value) : growIndex(tr, value)
    for (const effect of tr.effects) {
      if (!effect.is(setExternalReferences)) continue
      next = applyExternalReferences(tr, next, effect.value)
    }
    return next
  },
})

/**
 * Live-Preview reference index: one immutable definition index seeded from the
 * available tree, grown and patched incrementally. Mount it outside the
 * live/source compartment so toggling modes never re-seeds it.
 */
export const referenceIndexExtension: Extension = referenceIndexField

function contextFor(state: EditorState, resolve: ReferenceResolver): MarkdownReferenceContext {
  return {
    sliceString: (from, to) => state.doc.sliceString(from, to),
    resolveReference: resolve,
  }
}

/**
 * Live-Preview context. Uses the incremental index when the extension is
 * installed; standalone callers without it get a read-only snapshot instead.
 */
export function editorReferenceContext(state: EditorState): MarkdownReferenceContext {
  const index = state.field(referenceIndexField, false)
  return index ? contextFor(state, index.resolve) : snapshotReferenceContext(state)
}

const snapshotResolvers = new WeakMap<Tree, ReferenceResolver>()

/**
 * Read-only snapshot context for export and one-off queries. Definitions are
 * collected once per tree and reused, but slices always read the given state.
 */
export function snapshotReferenceContext(state: EditorState): MarkdownReferenceContext {
  const tree = syntaxTree(state)
  let resolve = snapshotResolvers.get(tree)
  if (!resolve) {
    const slice: SliceFn = (from, to) => state.doc.sliceString(from, to)
    const defs = collectDefinitions(tree, { from: 0, to: treeExtent(state) }, slice)
    resolve = makeReferenceResolver(buildReferenceTargets(defs))
    snapshotResolvers.set(tree, resolve)
  }
  return contextFor(state, resolve)
}

export function referenceContextForTree(
  tree: Tree,
  extent: number,
  slice: SliceFn,
): MarkdownReferenceContext {
  const defs = collectDefinitions(tree, { from: 0, to: extent }, slice)
  return createReferenceContextFromDefinitions(defs, slice)
}

export function stringReferenceContext(source: string): MarkdownReferenceContext {
  const tree = markdownStructureParser().parse(source)
  return referenceContextForTree(tree, source.length, (from, to) => source.slice(from, to))
}
