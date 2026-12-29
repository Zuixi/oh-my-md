import { ChangeSet, type Text } from "@codemirror/state"
import { TreeFragment, type ChangedRange, type PartialParse, type Tree } from "@lezer/common"
import { markdownStructureParser } from "../parse/markdownStructure"
import {
  normalizeMarkdownSyntax,
  sameMarkdownSyntax,
  type MarkdownSyntaxOptions,
} from "../parse/syntaxOptions"
import { extractDocumentIndexSnapshot } from "./extract"
import {
  resolveIncrementalStats,
  updateIncrementalStats,
  type IncrementalStatsState,
} from "./incrementalStats"
import { TextInput } from "./textInput"
import type { DocumentIndexSnapshot } from "./types"

export const DEFAULT_MAX_INDEXED_DOCS = 8
export const DEFAULT_MAX_INDEXED_CHARS = 8 * 1024 * 1024
export const DEFAULT_PARSE_SLICE_MS = 12
const ADVANCE_CHECK_INTERVAL = 16

interface IndexedEntry {
  doc: Text
  includeStats: boolean
  fragments: readonly TreeFragment[]
  pendingParse: PartialParse | null
  snapshot: DocumentIndexSnapshot | null
  statsCache: IncrementalStatsState | null
  lastTouched: number
}

export type DocumentIndexStepResult =
  | { readonly kind: "missing" }
  | { readonly kind: "progress"; readonly parsedPos: number; readonly docLength: number }
  | { readonly kind: "ready"; readonly snapshot: DocumentIndexSnapshot }

export interface DocumentIndexEngine {
  readonly open: (key: string, doc: Text, options?: { readonly includeStats?: boolean }) => void
  readonly applyChanges: (
    key: string,
    changesJson: unknown,
    options?: { readonly includeStats?: boolean },
  ) => boolean
  readonly setIncludeStats: (key: string, includeStats: boolean) => boolean
  readonly setMarkdownSyntax: (options: Partial<MarkdownSyntaxOptions>) => boolean
  readonly step: (key: string, budgetMs?: number) => DocumentIndexStepResult
  readonly computeSync: (key: string) => DocumentIndexSnapshot | null
  readonly has: (key: string) => boolean
  readonly remove: (key: string) => void
  readonly clear: () => void
  readonly size: () => number
}

export function createDocumentIndexEngine(options?: {
  readonly maxDocs?: number
  readonly maxTotalChars?: number
  readonly now?: () => number
  readonly markdownSyntax?: Partial<MarkdownSyntaxOptions>
}): DocumentIndexEngine {
  const maxDocs = Math.max(1, options?.maxDocs ?? DEFAULT_MAX_INDEXED_DOCS)
  const maxTotalChars = Math.max(1, options?.maxTotalChars ?? DEFAULT_MAX_INDEXED_CHARS)
  const now = options?.now ?? (() => performance.now())
  const entries = new Map<string, IndexedEntry>()
  let markdownSyntax = normalizeMarkdownSyntax(options?.markdownSyntax)
  let totalChars = 0
  let touchClock = 0

  function touch(entry: IndexedEntry): void {
    entry.lastTouched = ++touchClock
  }

  function deleteEntry(key: string): void {
    const existing = entries.get(key)
    if (!existing) return
    totalChars -= existing.doc.length
    entries.delete(key)
  }

  function evictIfNeeded(protectedKey: string): void {
    while (entries.size > maxDocs || (entries.size > 1 && totalChars > maxTotalChars)) {
      let oldestKey: string | null = null
      let oldestTouch = Number.POSITIVE_INFINITY
      for (const [key, entry] of entries) {
        if (key === protectedKey) continue
        if (entry.lastTouched < oldestTouch) {
          oldestTouch = entry.lastTouched
          oldestKey = key
        }
      }
      if (oldestKey === null) return
      deleteEntry(oldestKey)
    }
  }

  function ensurePendingParse(entry: IndexedEntry): PartialParse {
    if (entry.pendingParse) return entry.pendingParse
    const parser = markdownStructureParser(markdownSyntax)
    const parse = parser.startParse(new TextInput(entry.doc), entry.fragments)
    entry.pendingParse = parse
    return parse
  }

  function setMarkdownSyntax(nextOptions: Partial<MarkdownSyntaxOptions>): boolean {
    const next = normalizeMarkdownSyntax(nextOptions)
    if (sameMarkdownSyntax(markdownSyntax, next)) return false
    markdownSyntax = next
    for (const entry of entries.values()) {
      entry.fragments = []
      entry.pendingParse = null
      entry.snapshot = null
    }
    return true
  }

  function finalizeTree(entry: IndexedEntry, tree: Tree): DocumentIndexSnapshot {
    entry.fragments = TreeFragment.addTree(tree)
    entry.pendingParse = null
    entry.snapshot = extractDocumentIndexSnapshot(tree, entry.doc, {
      includeStats: entry.includeStats,
      computeStats: bodyStart => {
        const resolved = resolveIncrementalStats(entry.statsCache, entry.doc, bodyStart)
        entry.statsCache = resolved.state
        return resolved.stats
      },
    })
    return entry.snapshot
  }

  function open(
    key: string,
    doc: Text,
    openOptions?: { readonly includeStats?: boolean },
  ): void {
    deleteEntry(key)
    const entry: IndexedEntry = {
      doc,
      includeStats: openOptions?.includeStats !== false,
      fragments: [],
      pendingParse: null,
      snapshot: null,
      statsCache: null,
      lastTouched: ++touchClock,
    }
    entries.set(key, entry)
    totalChars += doc.length
    evictIfNeeded(key)
  }

  function applyChanges(
    key: string,
    changesJson: unknown,
    changeOptions?: { readonly includeStats?: boolean },
  ): boolean {
    const entry = entries.get(key)
    if (!entry) return false
    const changes = ChangeSet.fromJSON(changesJson)
    if (changes.length !== entry.doc.length) return false
    touch(entry)
    const statsToggled = changeOptions?.includeStats !== undefined
      && changeOptions.includeStats !== entry.includeStats
    if (statsToggled) {
      entry.includeStats = changeOptions.includeStats!
      entry.snapshot = null
      if (!entry.includeStats) entry.statsCache = null
    }
    if (changes.empty) return true
    const changedRanges: ChangedRange[] = []
    changes.iterChangedRanges((fromA, toA, fromB, toB) => {
      changedRanges.push({ fromA, toA, fromB, toB })
    })
    const oldDoc = entry.doc
    const nextDoc = changes.apply(oldDoc)
    totalChars -= oldDoc.length
    entry.doc = nextDoc
    totalChars += nextDoc.length
    entry.statsCache = entry.includeStats && entry.statsCache
      ? updateIncrementalStats(entry.statsCache, oldDoc, nextDoc, changes)
      : null
    entry.fragments = entry.fragments.length > 0
      ? TreeFragment.applyChanges(entry.fragments, changedRanges)
      : []
    entry.pendingParse = null
    entry.snapshot = null
    evictIfNeeded(key)
    return true
  }

  function setIncludeStats(key: string, includeStats: boolean): boolean {
    const entry = entries.get(key)
    if (!entry) return false
    touch(entry)
    if (entry.includeStats === includeStats) return false
    entry.includeStats = includeStats
    if (!includeStats) entry.statsCache = null
    entry.snapshot = null
    return true
  }

  function step(key: string, budgetMs = DEFAULT_PARSE_SLICE_MS): DocumentIndexStepResult {
    const entry = entries.get(key)
    if (!entry) return { kind: "missing" }
    touch(entry)
    if (entry.snapshot) return { kind: "ready", snapshot: entry.snapshot }

    const parse = ensurePendingParse(entry)
    const deadline = now() + Math.max(0, budgetMs)
    let iterations = 0
    for (;;) {
      const tree = parse.advance()
      if (tree) return { kind: "ready", snapshot: finalizeTree(entry, tree) }
      iterations += 1
      if (iterations % ADVANCE_CHECK_INTERVAL === 0 && now() >= deadline) {
        return {
          kind: "progress",
          parsedPos: parse.parsedPos,
          docLength: entry.doc.length,
        }
      }
    }
  }

  function computeSync(key: string): DocumentIndexSnapshot | null {
    const entry = entries.get(key)
    if (!entry) return null
    touch(entry)
    if (entry.snapshot) return entry.snapshot
    const parse = ensurePendingParse(entry)
    for (;;) {
      const tree = parse.advance()
      if (tree) return finalizeTree(entry, tree)
    }
  }

  return {
    open,
    applyChanges,
    setIncludeStats,
    setMarkdownSyntax,
    step,
    computeSync,
    has: key => entries.has(key),
    remove: deleteEntry,
    clear: () => {
      entries.clear()
      totalChars = 0
    },
    size: () => entries.size,
  }
}
