import type { Text } from "@codemirror/state"

const WORD =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]|[A-Za-z0-9]+/gu

const CODE_DIGIT_0 = 0x30
const CODE_DIGIT_9 = 0x39
const CODE_UPPER_A = 0x41
const CODE_UPPER_Z = 0x5a
const CODE_LOWER_A = 0x61
const CODE_LOWER_Z = 0x7a

function isAsciiAlnum(code: number): boolean {
  return (
    (code >= CODE_DIGIT_0 && code <= CODE_DIGIT_9)
    || (code >= CODE_UPPER_A && code <= CODE_UPPER_Z)
    || (code >= CODE_LOWER_A && code <= CODE_LOWER_Z)
  )
}

function isFrontMatterFence(text: string, from: number, to: number): boolean {
  let end = to
  while (end > from && TRIM_WHITESPACE_CODES.has(text.charCodeAt(end - 1))) end -= 1
  return end - from === 3 && text.startsWith("---", from)
}

const TRIM_WHITESPACE_CODES: ReadonlySet<number> = new Set([
  0x0009, 0x000a, 0x000b, 0x000c, 0x000d, 0x0020, 0x00a0, 0x1680,
  ...Array.from({ length: 11 }, (_, index) => 0x2000 + index),
  0x2028, 0x2029, 0x202f, 0x205f, 0x3000, 0xfeff,
])

export interface DocumentStats {
  readonly words: number
  readonly chars: number
}

function frontMatterEnd(text: string): number {
  let lineStart = 0
  let first = true
  for (;;) {
    const newline = text.indexOf("\n", lineStart)
    const lineEnd = newline < 0 ? text.length : newline
    const fence = isFrontMatterFence(text, lineStart, lineEnd)
    if (first) {
      if (!fence) return 0
      first = false
    } else if (fence) {
      return newline < 0 ? text.length : newline + 1
    }
    if (newline < 0) return text.length
    lineStart = newline + 1
  }
}

function countWordsIn(text: string, start: number, end: number): number {
  WORD.lastIndex = start
  let words = 0
  let match = WORD.exec(text)
  while (match !== null && match.index < end) {
    words += 1
    match = WORD.exec(text)
  }
  return words
}

export function documentStats(text: string): DocumentStats {
  let start = frontMatterEnd(text)
  let end = text.length
  while (start < end && TRIM_WHITESPACE_CODES.has(text.charCodeAt(start))) start += 1
  while (end > start && TRIM_WHITESPACE_CODES.has(text.charCodeAt(end - 1))) end -= 1
  if (start >= end) return { words: 0, chars: 0 }
  return { words: countWordsIn(text, start, end), chars: end - start }
}

export function countWordsInTextRange(doc: Text, from: number, to: number): number {
  const start = Math.max(0, Math.min(from, doc.length))
  const end = Math.max(start, Math.min(to, doc.length))
  if (start >= end) return 0

  let words = 0
  let prevEndedAlnum = false
  const cursor = doc.iterRange(start, end)
  while (!cursor.next().done) {
    const chunk = cursor.value
    const len = chunk.length
    if (len === 0) continue
    const startsAlnum = isAsciiAlnum(chunk.charCodeAt(0))
    const chunkWords = countWordsIn(chunk, 0, len)
    words += chunkWords
    if (prevEndedAlnum && startsAlnum && chunkWords > 0) words -= 1
    prevEndedAlnum = isAsciiAlnum(chunk.charCodeAt(len - 1))
  }
  return words
}

export function trimmedBodyChars(doc: Text, bodyStart: number): number {
  const startOffset = Math.max(0, Math.min(bodyStart, doc.length))
  if (startOffset >= doc.length) return 0

  let firstNonWs = -1
  let offset = startOffset
  const forward = doc.iterRange(startOffset, doc.length)
  while (!forward.next().done) {
    const chunk = forward.value
    const len = chunk.length
    if (len === 0) continue
    let idx = 0
    while (idx < len && TRIM_WHITESPACE_CODES.has(chunk.charCodeAt(idx))) idx += 1
    if (idx < len) {
      firstNonWs = offset + idx
      break
    }
    offset += len
  }
  if (firstNonWs < 0) return 0

  let lastNonWsEnd = firstNonWs
  let endOffset = doc.length
  const backward = doc.iterRange(doc.length, firstNonWs)
  while (!backward.next().done) {
    const chunk = backward.value
    const len = chunk.length
    if (len === 0) continue
    const chunkStart = endOffset - len
    let tail = len
    while (tail > 0 && TRIM_WHITESPACE_CODES.has(chunk.charCodeAt(tail - 1))) tail -= 1
    if (tail > 0) {
      lastNonWsEnd = chunkStart + tail
      break
    }
    endOffset = chunkStart
  }
  return lastNonWsEnd <= firstNonWs ? 0 : lastNonWsEnd - firstNonWs
}

export function documentStatsForText(doc: Text, bodyStart: number): DocumentStats {
  const chars = trimmedBodyChars(doc, bodyStart)
  if (chars === 0) return { words: 0, chars: 0 }
  return { words: countWordsInTextRange(doc, bodyStart, doc.length), chars }
}
