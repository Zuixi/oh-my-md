import { describe, expect, it } from "vitest"
import { EditorState, Text } from "@codemirror/state"
import {
  PREVIOUS_SEARCH_INITIAL_WINDOW_CHARS,
  buildReplaceAll,
  collectViewportMatches,
  createMatchCursor,
  findNextMatch,
  findPreviousMatch,
  matchStillValid,
  replaceCurrentSpec,
  type SearchMatch,
  type SearchRequest,
} from "../src/currentDocumentSearch"
import {
  MAX_TRAILING_MARKS,
  foldSearchText,
  isTrailingMark,
  queryStartsWithMark,
} from "../src/searchFold"

function request(query: string, options: Partial<SearchRequest> = {}): SearchRequest {
  return {
    query,
    caseSensitive: false,
    regexp: false,
    wholeWord: false,
    revision: 0,
    ...options,
  }
}

function collectAll(doc: Text, req: SearchRequest): readonly { readonly from: number; readonly to: number }[] {
  const cursor = createMatchCursor(doc, req, 0, doc.length)
  const matches: { from: number; to: number }[] = []
  for (;;) {
    const match = cursor.next()
    if (!match) return matches
    matches.push({ from: match.from, to: match.to })
  }
}

function normalizeChunk(text: string, caseSensitive: boolean): string {
  const nfkd = text.normalize("NFKD")
  return caseSensitive ? nfkd : nfkd.toLowerCase()
}

function referenceMatches(
  text: string,
  query: string,
  caseSensitive: boolean,
): readonly { readonly from: number; readonly to: number }[] {
  if (query.length === 0) return []
  const normQuery = normalizeChunk(query, caseSensitive)
  if (normQuery.length === 0) return []
  const foldedQuery = foldSearchText(query, caseSensitive)
  const results: { from: number; to: number }[] = []
  let pos = 0
  while (pos < text.length) {
    if (isTrailingMark(text.charCodeAt(pos))) {
      pos += 1
      continue
    }
    let norm = ""
    let rawTo = pos
    let matched = false
    while (rawTo < text.length) {
      const cp = text.codePointAt(rawTo) ?? 0
      const step = cp > 0xffff ? 2 : 1
      norm += normalizeChunk(text.slice(rawTo, rawTo + step), caseSensitive)
      rawTo += step
      if (norm.length >= normQuery.length) {
        matched = norm.startsWith(normQuery)
        break
      }
    }
    if (!matched) {
      pos += 1
      continue
    }
    let end = rawTo
    let extended = 0
    while (
      end < text.length
      && extended < MAX_TRAILING_MARKS
      && isTrailingMark(text.charCodeAt(end))
    ) {
      end += 1
      extended += 1
    }
    const slice = text.slice(pos, end)
    if (slice === query || foldSearchText(slice, caseSensitive) === foldedQuery) {
      results.push({ from: pos, to: end })
      pos = end
      continue
    }
    pos += 1
  }
  return results
}

function mulberry32(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

interface MatrixCase {
  readonly label: string
  readonly doc: string
  readonly query: string
  readonly caseSensitive?: boolean
  readonly expected: readonly (readonly [number, number])[]
}

const HAND_MATRIX: readonly MatrixCase[] = [
  { label: "hiragana voiced query vs unvoiced doc", doc: "か", query: "が", expected: [] },
  { label: "hiragana unvoiced query vs voiced doc", doc: "が", query: "か", expected: [] },
  { label: "hiragana voiced exact", doc: "が", query: "が", expected: [[0, 1]] },
  { label: "hiragana unvoiced exact", doc: "か", query: "か", expected: [[0, 1]] },
  { label: "hiragana voiced query vs NFD voiced doc", doc: "か\u3099", query: "が", expected: [[0, 2]] },
  { label: "hiragana NFD voiced query vs NFC voiced doc", doc: "が", query: "か\u3099", expected: [[0, 1]] },
  { label: "hiragana unvoiced query vs NFD voiced doc", doc: "か\u3099", query: "か", expected: [] },
  { label: "hiragana NFD voiced query vs unvoiced doc", doc: "か", query: "か\u3099", expected: [] },
  { label: "hiragana semi-voiced vs unvoiced", doc: "は", query: "ぱ", expected: [] },
  { label: "hiragana unvoiced vs semi-voiced", doc: "ぱ", query: "は", expected: [] },
  { label: "hiragana voiced vs semi-voiced", doc: "ぱ", query: "ば", expected: [] },
  { label: "hiragana semi-voiced vs voiced", doc: "ば", query: "ぱ", expected: [] },
  { label: "hiragana unvoiced vs voiced ha", doc: "ば", query: "は", expected: [] },
  { label: "hiragana semi-voiced vs NFD", doc: "は\u309a", query: "ぱ", expected: [[0, 2]] },
  { label: "hiragana NFD semi-voiced vs NFC", doc: "ぱ", query: "は\u309a", expected: [[0, 1]] },
  { label: "hiragana unvoiced vs NFD semi-voiced", doc: "は\u309a", query: "は", expected: [] },
  { label: "hiragana voiced ba vs NFD ba", doc: "は\u3099", query: "ば", expected: [[0, 2]] },
  { label: "hiragana voiced ba vs NFD pa", doc: "は\u309a", query: "ば", expected: [] },
  { label: "hiragana word voiced vs unvoiced", doc: "かきく", query: "がきぐ", expected: [] },
  { label: "hiragana word unvoiced vs voiced", doc: "がきぐ", query: "かきく", expected: [] },
  { label: "hiragana word NFC vs NFD", doc: "か\u3099き\u3099く\u3099", query: "がぎぐ", expected: [[0, 6]] },
  { label: "hiragana word partial voicing mismatch", doc: "か\u3099き\u3099く\u3099", query: "がきぐ", expected: [] },
  { label: "katakana voiced vs unvoiced", doc: "カ", query: "ガ", expected: [] },
  { label: "katakana unvoiced vs voiced", doc: "ガ", query: "カ", expected: [] },
  { label: "katakana voiced exact", doc: "ガ", query: "ガ", expected: [[0, 1]] },
  { label: "katakana unvoiced exact", doc: "カ", query: "カ", expected: [[0, 1]] },
  { label: "katakana voiced vs NFD", doc: "カ\u3099", query: "ガ", expected: [[0, 2]] },
  { label: "katakana NFD vs NFC", doc: "ガ", query: "カ\u3099", expected: [[0, 1]] },
  { label: "katakana unvoiced vs NFD voiced", doc: "カ\u3099", query: "カ", expected: [] },
  { label: "katakana semi-voiced vs unvoiced", doc: "ハ", query: "パ", expected: [] },
  { label: "katakana unvoiced vs semi-voiced", doc: "パ", query: "ハ", expected: [] },
  { label: "katakana voiced vs semi-voiced", doc: "パ", query: "バ", expected: [] },
  { label: "katakana semi-voiced vs NFD", doc: "ハ\u309a", query: "パ", expected: [[0, 2]] },
  { label: "katakana unvoiced vs NFD semi-voiced", doc: "ハ\u309a", query: "ハ", expected: [] },
  { label: "halfwidth ga query vs fullwidth ga", doc: "ガ", query: "ｶﾞ", expected: [[0, 1]] },
  { label: "fullwidth ga query vs halfwidth ga", doc: "ｶﾞ", query: "ガ", expected: [[0, 2]] },
  { label: "halfwidth pa query vs fullwidth pa", doc: "パ", query: "ﾊﾟ", expected: [[0, 1]] },
  { label: "fullwidth pa query vs halfwidth pa", doc: "ﾊﾟ", query: "パ", expected: [[0, 2]] },
  { label: "halfwidth ga query vs fullwidth ka", doc: "カ", query: "ｶﾞ", expected: [] },
  { label: "fullwidth ka query vs halfwidth ga", doc: "ｶﾞ", query: "カ", expected: [] },
  { label: "halfwidth pa query vs fullwidth ha", doc: "ハ", query: "ﾊﾟ", expected: [] },
  { label: "fullwidth ha query vs halfwidth pa", doc: "ﾊﾟ", query: "ハ", expected: [] },
  { label: "halfwidth ba vs fullwidth ba", doc: "バ", query: "ﾊﾞ", expected: [[0, 1]] },
  { label: "fullwidth ba vs halfwidth ba", doc: "ﾊﾞ", query: "バ", expected: [[0, 2]] },
  { label: "halfwidth ba vs halfwidth pa", doc: "ﾊﾟ", query: "ﾊﾞ", expected: [] },
  { label: "halfwidth ka vs halfwidth ga", doc: "ｶﾞ", query: "ｶ", expected: [] },
  { label: "halfwidth ka vs fullwidth ka", doc: "カ", query: "ｶ", expected: [[0, 1]] },
  { label: "fullwidth ka vs halfwidth ka", doc: "ｶ", query: "カ", expected: [[0, 1]] },
  { label: "halfwidth ga vs NFD katakana ga", doc: "カ\u3099", query: "ｶﾞ", expected: [[0, 2]] },
  { label: "NFD katakana ga vs halfwidth ga", doc: "ｶﾞ", query: "カ\u3099", expected: [[0, 2]] },
  { label: "Hangul NFC vs NFC", doc: "한", query: "한", expected: [[0, 1]] },
  { label: "Hangul NFC query vs NFD doc", doc: "\u1112\u1161\u11ab", query: "한", expected: [[0, 3]] },
  { label: "Hangul NFD query vs NFC doc", doc: "한", query: "\u1112\u1161\u11ab", expected: [[0, 1]] },
  { label: "Hangul NFD vs NFD", doc: "\u1112\u1161\u11ab", query: "\u1112\u1161\u11ab", expected: [[0, 3]] },
  { label: "Hangul han vs ha", doc: "하", query: "한", expected: [] },
  { label: "Hangul ha vs han", doc: "한", query: "하", expected: [] },
  { label: "Hangul ha vs NFD han", doc: "\u1112\u1161\u11ab", query: "하", expected: [] },
  { label: "Hangul NFD ha vs NFC han", doc: "한", query: "\u1112\u1161", expected: [] },
  { label: "Hangul ha vs NFD ha", doc: "\u1112\u1161", query: "하", expected: [[0, 2]] },
  { label: "Hangul multi-syllable NFC vs NFD", doc: "한국어".normalize("NFD"), query: "한국어", expected: [[0, 8]] },
  { label: "Hangul lone trailing jamo nieun vs han", doc: "한", query: "\u11ab", expected: [] },
  { label: "Hangul lone trailing jamo nieun vs guk", doc: "국", query: "\u11ab", expected: [] },
  { label: "Hangul lone trailing jamo kiyeok vs guk", doc: "국", query: "\u11a8", expected: [] },
  { label: "Hangul lone trailing jamo kiyeok vs NFD guk", doc: "\u1100\u116e\u11a8", query: "\u11a8", expected: [] },
  { label: "Hangul lone medial jamo a vs ga", doc: "가", query: "\u1161", expected: [] },
  { label: "Hangul lone medial jamo a vs NFD ga", doc: "\u1100\u1161", query: "\u1161", expected: [] },
  { label: "Hangul lone leading jamo vs ga", doc: "가", query: "\u1100", expected: [] },
  { label: "Hangul lone leading jamo vs NFD ga", doc: "\u1100\u1161", query: "\u1100", expected: [] },
  { label: "Hangul compat jamo giyeok exact", doc: "ㄱ", query: "ㄱ", expected: [[0, 1]] },
  { label: "Hangul compat jamo giyeok vs ga", doc: "가", query: "ㄱ", expected: [] },
  { label: "Hangul compat jamo giyeok vs NFD ga", doc: "\u1100\u1161", query: "ㄱ", expected: [] },
  { label: "Hangul compat jamo hieuh exact", doc: "ㅎ", query: "ㅎ", expected: [[0, 1]] },
  { label: "Hangul compat jamo hieuh vs han", doc: "한", query: "ㅎ", expected: [] },
  { label: "Hangul compat jamo a exact", doc: "ㅏ", query: "ㅏ", expected: [[0, 1]] },
  { label: "Hangul compat jamo a vs ga", doc: "가", query: "ㅏ", expected: [] },
  { label: "Hangul compat jamo a vs NFD ga", doc: "\u1100\u1161", query: "ㅏ", expected: [] },
  { label: "Hangul compat jamo kkk", doc: "ㅋㅋㅋ", query: "ㅋㅋㅋ", expected: [[0, 3]] },
  { label: "Hangul compat jamo hh", doc: "ㅎㅎ", query: "ㅎㅎ", expected: [[0, 2]] },
  { label: "Hangul compat jamo hh vs syllables", doc: "한하", query: "ㅎㅎ", expected: [] },
  { label: "Latin base e matches precomposed e-acute", doc: "é", query: "e", expected: [[0, 1]] },
  { label: "Latin base e matches decomposed e-acute", doc: "e\u0301", query: "e", expected: [[0, 2]] },
  { label: "Latin precomposed e-acute does not match plain e", doc: "e", query: "é", expected: [] },
  { label: "Latin decomposed e-acute does not match plain e", doc: "e", query: "e\u0301", expected: [] },
  { label: "Latin precomposed e-acute matches decomposed", doc: "e\u0301", query: "é", expected: [[0, 2]] },
  { label: "Latin decomposed e-acute matches precomposed", doc: "é", query: "e\u0301", expected: [[0, 1]] },
  { label: "Latin case-insensitive E matches e-acute", doc: "é", query: "E", expected: [[0, 1]] },
  { label: "Latin case-insensitive E-acute matches decomposed", doc: "e\u0301", query: "É", expected: [[0, 2]] },
  { label: "Latin case-sensitive E rejects lowercase e-acute", doc: "é", query: "E", caseSensitive: true, expected: [] },
  { label: "Latin case-sensitive e rejects uppercase E-acute", doc: "E\u0301", query: "e", caseSensitive: true, expected: [] },
  { label: "Latin case-sensitive E matches uppercase decomposed", doc: "E\u0301", query: "E", caseSensitive: true, expected: [[0, 2]] },
  { label: "lone combining acute rejected in decomposed text", doc: "e\u0301", query: "\u0301", expected: [] },
  { label: "lone combining acute rejected in precomposed text", doc: "é", query: "\u0301", expected: [] },
  { label: "lone combining acute rejected on itself", doc: "\u0301", query: "\u0301", expected: [] },
  { label: "lone combining voiced mark rejected in NFD kana", doc: "か\u3099", query: "\u3099", expected: [] },
  { label: "lone combining voiced mark rejected in NFC kana", doc: "が", query: "\u3099", expected: [] },
  { label: "lone halfwidth voiced mark rejected in halfwidth kana", doc: "ｶﾞ", query: "\uff9e", expected: [] },
  { label: "lone halfwidth semi-voiced mark rejected", doc: "ﾊﾟ", query: "\uff9f", expected: [] },
  { label: "lone combining extended mark rejected", doc: "a\u1ab0", query: "\u1ab0", expected: [] },
  { label: "lone combining supplement mark rejected", doc: "a\u1dc0", query: "\u1dc0", expected: [] },
  { label: "lone combining symbol mark rejected", doc: "a\u20d0", query: "\u20d0", expected: [] },
  { label: "lone combining half mark rejected", doc: "a\ufe20", query: "\ufe20", expected: [] },
]

describe("searchFold primitives", () => {
  it("matches the exact 484 trailing mark code points and excludes Hangul L-jamo", () => {
    let total = 0
    for (let code = 0; code <= 0xffff; code += 1) {
      if (isTrailingMark(code)) total += 1
    }
    expect(total).toBe(484)
    for (let code = 0x1100; code <= 0x115f; code += 1) {
      expect(isTrailingMark(code)).toBe(false)
    }
    expect(isTrailingMark(0x1160)).toBe(true)
    expect(isTrailingMark(0x11ff)).toBe(true)
    expect(isTrailingMark(0x3099)).toBe(true)
    expect(isTrailingMark(0x309a)).toBe(true)
    expect(isTrailingMark(0xff9e)).toBe(true)
    expect(isTrailingMark(0xff9f)).toBe(true)
    expect(isTrailingMark("ㄱ".charCodeAt(0))).toBe(false)
    expect(isTrailingMark("ㅏ".charCodeAt(0))).toBe(false)
  })

  it("folds accents while preserving kana voicing and Hangul syllables", () => {
    expect(foldSearchText("é", false)).toBe("e")
    expect(foldSearchText("É", true)).toBe("E")
    expect(foldSearchText("が", false)).toBe("が")
    expect(foldSearchText("か\u3099", false)).toBe("が")
    expect(foldSearchText("ｶﾞ", false)).toBe("ガ")
    expect(foldSearchText("\u1112\u1161\u11ab", false)).toBe("한")
    expect(queryStartsWithMark("\u0301")).toBe(true)
    expect(queryStartsWithMark("ㅏ")).toBe(true)
    expect(queryStartsWithMark("한")).toBe(false)
    expect(queryStartsWithMark("")).toBe(false)
  })

  it("caps trailing mark extension at MAX_TRAILING_MARKS", () => {
    expect(MAX_TRAILING_MARKS).toBe(8)
    const doc = Text.of(["e" + "\u0301".repeat(MAX_TRAILING_MARKS + 3)])
    const match = findNextMatch(doc, request("e"), 0)
    expect(match).toMatchObject({ from: 0, to: 1 + MAX_TRAILING_MARKS })
  })
})

describe("hand matrix", () => {
  it("covers at least 58 cases and matches every expectation", () => {
    expect(HAND_MATRIX.length).toBeGreaterThanOrEqual(58)
    for (const entry of HAND_MATRIX) {
      const doc = Text.of([entry.doc])
      const req = request(entry.query, { caseSensitive: entry.caseSensitive ?? false })
      const actual = collectAll(doc, req).map((m) => [m.from, m.to])
      expect(actual, entry.label).toEqual(entry.expected)
    }
  })
})

describe("seeded differential against reference matcher", () => {
  it("agrees on next, previous, count, validity, and self-relocation across randomized documents", () => {
    const tokens = [
      "a", "e", "E", "é", "É", "e\u0301", "E\u0301", "è", "\u0301", "x", " ",
      "か", "が", "か\u3099", "は", "ば", "ぱ", "は\u309a", "\u3099",
      "カ", "ガ", "カ\u3099", "ハ", "パ", "ｶ", "ｶﾞ", "ﾊ", "ﾊﾟ", "\uff9e",
      "한", "하", "가", "국", "\u1112\u1161\u11ab", "\u1112\u1161", "ㄱ", "ㅎ", "ㅏ", "\u11ab", "\u1161",
    ]
    const rng = mulberry32(20261229)
    let matchedCases = 0
    for (let trial = 0; trial < 2000; trial += 1) {
      const docLen = 2 + Math.floor(rng() * 14)
      let raw = ""
      for (let i = 0; i < docLen; i += 1) {
        raw += tokens[Math.floor(rng() * tokens.length)]
      }
      const queryLen = 1 + Math.floor(rng() * 3)
      let query = ""
      for (let i = 0; i < queryLen; i += 1) {
        query += tokens[Math.floor(rng() * tokens.length)]
      }
      const caseSensitive = rng() < 0.5
      const doc = Text.of([raw])
      const req = request(query, { caseSensitive })
      const expected = referenceMatches(raw, query, caseSensitive)
      const cursorMatches = collectAll(doc, req)
      expect(cursorMatches).toEqual(expected)

      if (expected.length === 0) {
        expect(findNextMatch(doc, req, 0)).toBeNull()
        expect(findPreviousMatch(doc, req, doc.length)).toBeNull()
        continue
      }

      matchedCases += 1
      const forward: { from: number; to: number }[] = []
      let nextAnchor = 0
      for (let i = 0; i < expected.length; i += 1) {
        const hit = findNextMatch(doc, req, nextAnchor) as SearchMatch
        expect(hit).not.toBeNull()
        forward.push({ from: hit.from, to: hit.to })
        expect(matchStillValid(doc, req, hit)).toBe(true)
        const relocated = createMatchCursor(doc, req, hit.from, hit.to).next()
        expect(relocated).toMatchObject({ from: hit.from, to: hit.to })
        nextAnchor = hit.to
      }
      expect(forward).toEqual(expected)
      expect(findNextMatch(doc, req, nextAnchor)).toMatchObject(expected[0])

      const backward: { from: number; to: number }[] = []
      let prevAnchor = doc.length
      for (let i = 0; i < expected.length; i += 1) {
        const hit = findPreviousMatch(doc, req, prevAnchor) as SearchMatch
        expect(hit).not.toBeNull()
        backward.unshift({ from: hit.from, to: hit.to })
        prevAnchor = hit.from
      }
      expect(backward).toEqual(expected)
      expect(findPreviousMatch(doc, req, prevAnchor)).toMatchObject(expected[expected.length - 1])
    }
    expect(matchedCases).toBeGreaterThan(100)
  })
})

describe("previous-match window boundaries", () => {
  interface BoundaryCase {
    readonly label: string
    readonly cluster: string
    readonly leftSpan: number
    readonly query: string
    readonly caseSensitive?: boolean
    readonly matches: boolean
  }

  const BOUNDARY_CASES: readonly BoundaryCase[] = [
    { label: "decomposed Latin e-acute with precomposed query", cluster: "e\u0301", leftSpan: 1, query: "é", caseSensitive: true, matches: true },
    { label: "decomposed Latin e-acute with base query", cluster: "e\u0301", leftSpan: 1, query: "e", matches: true },
    { label: "NFD Hangul han split 1+2 with han query", cluster: "\u1112\u1161\u11ab", leftSpan: 1, query: "한", matches: true },
    { label: "NFD Hangul han split 2+1 with han query", cluster: "\u1112\u1161\u11ab", leftSpan: 2, query: "한", matches: true },
    { label: "NFD Hangul han split 2+1 with ha query", cluster: "\u1112\u1161\u11ab", leftSpan: 2, query: "하", matches: false },
    { label: "NFD Hangul han split 1+2 with ha query", cluster: "\u1112\u1161\u11ab", leftSpan: 1, query: "하", matches: false },
    { label: "NFD hiragana ga with ga query", cluster: "か\u3099", leftSpan: 1, query: "が", matches: true },
    { label: "NFD hiragana ga with ka query", cluster: "か\u3099", leftSpan: 1, query: "か", matches: false },
    { label: "NFD katakana ga with ga query", cluster: "カ\u3099", leftSpan: 1, query: "ガ", matches: true },
    { label: "NFD katakana ga with ka query", cluster: "カ\u3099", leftSpan: 1, query: "カ", matches: false },
    { label: "halfwidth katakana ga with fullwidth ga query", cluster: "ｶﾞ", leftSpan: 1, query: "ガ", matches: true },
    { label: "halfwidth katakana ga with fullwidth ka query", cluster: "ｶﾞ", leftSpan: 1, query: "カ", matches: false },
  ]

  it("handles all window-straddling clusters consistently", () => {
    const boundary = PREVIOUS_SEARCH_INITIAL_WINDOW_CHARS
    const length = 2 * boundary
    for (const entry of BOUNDARY_CASES) {
      const start = boundary - entry.leftSpan
      const end = start + entry.cluster.length
      const doc = Text.of([
        "x".repeat(start) + entry.cluster + "x".repeat(length - end),
      ])
      const req = request(entry.query, { caseSensitive: entry.caseSensitive ?? false })
      const hit = findPreviousMatch(doc, req, length)
      if (entry.matches) {
        expect(hit, entry.label).toMatchObject({ from: start, to: end, revision: 0 })
      } else {
        expect(hit, entry.label).toBeNull()
      }
    }
  })
})

describe("whole-word, replace, viewport, and regex consistency", () => {
  it("agrees on whole-word boundaries for decomposed and precomposed text", () => {
    const q = request("e", { wholeWord: true })
    expect(findNextMatch(Text.of(["e\u0301x"]), q, 0)).toBeNull()
    expect(findNextMatch(Text.of(["éx"]), q, 0)).toBeNull()
    expect(findNextMatch(Text.of(["e\u0301 x"]), q, 0)).toMatchObject({ from: 0, to: 2 })
    expect(findNextMatch(Text.of(["é x"]), q, 0)).toMatchObject({ from: 0, to: 1 })

    const wordQ = request("cafe", { wholeWord: true })
    expect(findNextMatch(Text.of(["cafe\u0301s"]), wordQ, 0)).toBeNull()
    expect(findNextMatch(Text.of(["cafés"]), wordQ, 0)).toBeNull()
    expect(findNextMatch(Text.of(["cafe\u0301 "]), wordQ, 0)).toMatchObject({ from: 0, to: 5 })
    expect(findNextMatch(Text.of(["café "]), wordQ, 0)).toMatchObject({ from: 0, to: 4 })
  })

  it("replaces full extended clusters without leaving stray combining marks", () => {
    const state = EditorState.create({ doc: "e\u0301 y e\u0301", selection: { anchor: 0 } })
    const spec = replaceCurrentSpec(state, request("e"), null, "X")
    expect(spec).not.toBeNull()
    const afterOne = state.update(spec!).state
    expect(afterOne.doc.toString()).toBe("X y e\u0301")

    const all = buildReplaceAll(state.doc, request("e"), "X")
    expect(all).not.toBeNull()
    expect(all!.replacements).toBe(2)
    expect(state.update({ changes: all!.changes }).state.doc.toString()).toBe("X y X")
  })

  it("routes viewport collection, replace current, and replace all through the same filter", () => {
    const doc = Text.of(["が か か\u3099"])
    const req = request("か")
    expect(collectViewportMatches(doc, req, [{ from: 0, to: doc.length }])).toMatchObject([
      { from: 2, to: 3, revision: 0 },
    ])
    const all = buildReplaceAll(doc, req, "X")
    expect(all).not.toBeNull()
    expect(all!.replacements).toBe(1)
    expect(EditorState.create({ doc }).update({ changes: all!.changes }).state.doc.toString()).toBe("が X か\u3099")
  })

  it("skips literal folding for regex searches", () => {
    const doc = Text.of(["か\u3099"])
    const matches = collectAll(doc, request("か", { regexp: true }))
    expect(matches).toEqual([{ from: 0, to: 1 }])
  })
})
