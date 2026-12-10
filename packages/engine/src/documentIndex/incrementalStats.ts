import type { ChangeSet, Text } from "@codemirror/state"
import {
  countWordsInTextRange,
  documentStatsForText,
  trimmedBodyChars,
  type DocumentStats,
} from "../stats"

export interface IncrementalStatsState {
  readonly bodyStart: number
  readonly words: number
}

interface LineSpan {
  fromA: number
  toA: number
  fromB: number
  toB: number
}

export function updateIncrementalStats(
  previous: IncrementalStatsState,
  oldDoc: Text,
  nextDoc: Text,
  changes: ChangeSet,
): IncrementalStatsState | null {
  if (changes.empty) return previous
  const spans: LineSpan[] = []
  let touchesFrontMatter = false

  changes.iterChangedRanges((fromA, toA, fromB, toB) => {
    if (touchesFrontMatter) return
    const lineFromA = oldDoc.lineAt(fromA).from
    const lineToA = oldDoc.lineAt(toA).to
    const lineFromB = nextDoc.lineAt(fromB).from
    const lineToB = nextDoc.lineAt(toB).to
    if (lineFromA < previous.bodyStart || lineFromB < previous.bodyStart) {
      touchesFrontMatter = true
      return
    }
    const last = spans.length > 0 ? spans[spans.length - 1] : null
    if (last && (lineFromA <= last.toA || lineFromB <= last.toB)) {
      last.toA = Math.max(last.toA, lineToA)
      last.toB = Math.max(last.toB, lineToB)
    } else {
      spans.push({ fromA: lineFromA, toA: lineToA, fromB: lineFromB, toB: lineToB })
    }
  })

  if (touchesFrontMatter) return null

  let words = previous.words
  for (const span of spans) {
    words -= countWordsInTextRange(oldDoc, span.fromA, span.toA)
    words += countWordsInTextRange(nextDoc, span.fromB, span.toB)
  }
  return { bodyStart: previous.bodyStart, words }
}

export function resolveIncrementalStats(
  cached: IncrementalStatsState | null,
  doc: Text,
  bodyStart: number,
): { readonly state: IncrementalStatsState; readonly stats: DocumentStats } {
  if (cached && cached.bodyStart === bodyStart) {
    const chars = trimmedBodyChars(doc, bodyStart)
    return {
      state: cached,
      stats: chars === 0 ? { words: 0, chars: 0 } : { words: cached.words, chars },
    }
  }
  const stats = documentStatsForText(doc, bodyStart)
  return {
    state: { bodyStart, words: stats.words },
    stats,
  }
}
