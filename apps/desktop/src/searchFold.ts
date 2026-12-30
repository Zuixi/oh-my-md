import type { Text } from "@codemirror/state"

export const MAX_TRAILING_MARKS = 8

export interface AcceptedRange {
  readonly from: number
  readonly to: number
}

export function isTrailingMark(code: number): boolean {
  return (
    (code >= 0x0300 && code <= 0x036f)
    || (code >= 0x1ab0 && code <= 0x1aff)
    || (code >= 0x1dc0 && code <= 0x1dff)
    || (code >= 0x20d0 && code <= 0x20ff)
    || (code >= 0xfe20 && code <= 0xfe2f)
    || (code >= 0x3099 && code <= 0x309a)
    || (code >= 0xff9e && code <= 0xff9f)
    || (code >= 0x1160 && code <= 0x11ff)
  )
}

export function queryStartsWithMark(query: string): boolean {
  if (query.length === 0) return false
  return isTrailingMark(query.normalize("NFKD").charCodeAt(0))
}

export function foldSearchText(text: string, caseSensitive: boolean): string {
  const folded = text.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").normalize("NFC")
  return caseSensitive ? folded : folded.toLowerCase()
}

export type LiteralMatcher = (
  doc: Text,
  from: number,
  to: number,
  precise: boolean,
) => AcceptedRange | null

export function createLiteralMatcher(query: string, caseSensitive: boolean): LiteralMatcher {
  const foldedQuery = foldSearchText(query, caseSensitive)
  const startsWithMark = queryStartsWithMark(query)
  return (doc, from, to, precise) => {
    if (precise && !startsWithMark) {
      if (to >= doc.length || !isTrailingMark(doc.sliceString(to, to + 1).charCodeAt(0))) {
        return { from, to }
      }
    }
    if (from < doc.length && isTrailingMark(doc.sliceString(from, from + 1).charCodeAt(0))) {
      return null
    }
    let end = to
    let extended = 0
    while (
      end < doc.length
      && extended < MAX_TRAILING_MARKS
      && isTrailingMark(doc.sliceString(end, end + 1).charCodeAt(0))
    ) {
      end += 1
      extended += 1
    }
    const slice = doc.sliceString(from, end)
    if (slice === query || foldSearchText(slice, caseSensitive) === foldedQuery) {
      return { from, to: end }
    }
    return null
  }
}
