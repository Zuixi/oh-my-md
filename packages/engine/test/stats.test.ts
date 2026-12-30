import { ChangeSet, Text, type TextIterator } from "@codemirror/state"
import { describe, expect, it } from "vitest"
import { resolveIncrementalStats, updateIncrementalStats } from "../src/documentIndex/incrementalStats"
import { markdownLanguageSupport } from "../src/parse/markdown"
import { countWordsInTextRange, documentStats, documentStatsForText } from "../src/stats"

describe("documentStats", () => {
  it("counts latin words and trimmed chars", () => {
    expect(documentStats("  hello world  ")).toEqual({ words: 2, chars: 11 })
  })
  it("counts each CJK character as a word", () => {
    expect(documentStats("中文测试")).toEqual({ words: 4, chars: 4 })
  })
  it("counts a supplementary-plane Han code point as a word", () => {
    expect(documentStats("𠀀")).toEqual({ words: 1, chars: 2 })
  })
  it("mixes CJK and latin", () => {
    expect(documentStats("写 hello 文档")).toEqual({ words: 4, chars: 10 })
  })
  it("counts Latin and Hangul runs alongside per-character Han and Kana", () => {
    expect(documentStats("abc123 中文 한글 カナ")).toEqual({ words: 6, chars: 15 })
  })
  it.each([
    ["안녕하세요", 1],
    ["한국어 문장입니다", 2],
    ["한글 테스트 123", 3],
    ["React로 3개 작성", 3],
    ["ㅎㅏㄴㄱㅡㄹ", 1],
    ["abc123 中文 한글 カナ", 6],
    ["こんにちは 世界", 7],
  ] as const)("counts Korean and Japanese word-count table case %s as %i words", (text, expectedWords) => {
    expect(documentStats(text)).toEqual({ words: expectedWords, chars: text.length })
  })
  it("splits words on an em dash without counting it", () => {
    expect(documentStats("hello—world")).toEqual({ words: 2, chars: 11 })
  })
  it("excludes front matter from words and chars", () => {
    const body = "正文 test"
    expect(documentStats("---\ntitle: ignored words\n---\n正文 test")).toEqual({
      words: 3,
      chars: body.length,
    })
  })
  it("excludes front matter without a trailing newline", () => {
    expect(documentStats("---\ntitle: x\n---")).toEqual({ words: 0, chars: 0 })
  })
  it("does not close on a line that merely starts with ---", () => {
    // The parser only closes on `trimEnd() === "---"`, so this whole document
    // is front matter; a `\n---` prefix match counted its body as prose.
    expect(documentStats("---\ntitle: x\n----\nbody")).toEqual({ words: 0, chars: 0 })
    expect(documentStats("---\ntitle: x\n---extra\nbody")).toEqual({ words: 0, chars: 0 })
  })
  it("excludes an unclosed front-matter block (the parser swallows to EOF)", () => {
    expect(documentStats("---\ntitle: unclosed\nbody text")).toEqual({ words: 0, chars: 0 })
  })
  it("accepts trailing whitespace after a fence line", () => {
    expect(documentStats("---   \ntitle: x\n---  \nbody")).toEqual({ words: 1, chars: 4 })
  })
  it("empty is zero", () => {
    expect(documentStats("   ")).toEqual({ words: 0, chars: 0 })
  })
})

// The bounds-based implementation must stay equivalent to a line-oriented
// reference that mirrors `parse/frontMatter.ts`: open/close on a line whose
// trimmed end is exactly `---`, and an unclosed block swallows the document.
// (The old `\n---` prefix regex closed on `----`, which the parser does not.)
const LEGACY_WORD =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]|[\p{Script=Hangul}A-Za-z0-9]+/gu

function stripFrontMatter(text: string): string {
  const lines = text.split("\n")
  if ((lines[0] ?? "").trimEnd() !== "---") return text
  for (let index = 1; index < lines.length; index++) {
    if (lines[index].trimEnd() === "---") return lines.slice(index + 1).join("\n")
  }
  return ""
}

function legacyDocumentStats(text: string): { words: number; chars: number } {
  const trimmed = stripFrontMatter(text).trim()
  if (!trimmed) return { words: 0, chars: 0 }
  LEGACY_WORD.lastIndex = 0
  let words = 0
  while (LEGACY_WORD.exec(trimmed)) words += 1
  return { words, chars: trimmed.length }
}

describe("documentStats bounds parity", () => {
  const cases: readonly string[] = [
    "",
    " ",
    "\n\t\n",
    "   hello world   ",
    "\u00a0hello\u3000world\ufeff",
    "---\n---\n",
    "---\n---",
    "---\ntitle: x\n---",
    "---\ntitle: x\n---\n",
    "---\ntitle: x\n---\nbody",
    "---\ntitle: x\n---\n\n\nbody text here\n\n",
    "---\r\ntitle: x\r\n---\r\nbody text",
    "---\r\ntitle: x\r\n---\r\n",
    "---\na\n----\nbody",
    "---\na\n---\rbody",
    "---\na\n---\n   \n",
    "---\ntitle: unclosed\nbody text",
    "\n---\ntitle: x\n---\nnot front matter",
    "  ---\ntitle: x\n---\nbody",
    "  ---\nhello",
    "正文 test",
    "中文测试",
    "𠀀",
    "写 hello 文档",
    "abc123 中文 한글 カナ",
    "안녕하세요",
    "한국어 문장입니다",
    "한글 테스트 123",
    "React로 3개 작성",
    "ㅎㅏㄴㄱㅡㄹ",
    "こんにちは 世界",
    "hello—world",
    "a@b.co and https://example.com",
    "trailing spaces   ",
    "\n\n# Heading\n\nbody with **bold** and `code`\n",
  ]

  const parser = markdownLanguageSupport().language.parser

  it.each(cases.map(text => [JSON.stringify(text), text] as const))(
    "matches both the legacy reference and Lezer FrontMatter AST span for %s",
    (_label, text) => {
      const actual = documentStats(text)
      expect(actual).toEqual(legacyDocumentStats(text))
      const top = parser.parse(text).topNode
      const fm = top.firstChild?.name === "FrontMatter" ? top.firstChild : null
      const bodyAfterParserFm = fm ? text.slice(fm.to) : text
      // Slicing past the parser's FrontMatter node cannot start a new front-matter block
      // unless `bodyAfterParserFm` itself begins with `\n---` (no, fm.to is at closing `---`,
      // followed by `\r?\n`), so strip its single trailing fence newline before counting.
      const afterNewline = fm
        ? bodyAfterParserFm.replace(/^\r?\n/, "")
        : text
      const trimmed = afterNewline.trim()
      LEGACY_WORD.lastIndex = 0
      let words = 0
      while (trimmed && LEGACY_WORD.exec(trimmed)) words += 1
      expect(actual).toEqual({ words, chars: trimmed.length })
    },
  )

  it("counts a large body without trimming a copy of it", () => {
    const body = "word ".repeat(20_000)
    expect(documentStats(`---\ntitle: x\n---\n${body}`)).toEqual({
      words: 20_000,
      chars: body.trimEnd().length,
    })
  })
})

function chunkedText(chunks: readonly string[]): Text {
  const full = chunks.join("")
  const textLike: Pick<Text, "length" | "iterRange"> = {
    length: full.length,
    iterRange(from: number, to = full.length): TextIterator {
      const slices: string[] = []
      let offset = 0
      for (const chunk of chunks) {
        const chunkEnd = offset + chunk.length
        const sliceStart = Math.max(from, offset)
        const sliceEnd = Math.min(to, chunkEnd)
        if (sliceStart < sliceEnd) {
          slices.push(chunk.slice(sliceStart - offset, sliceEnd - offset))
        }
        offset = chunkEnd
      }
      let index = -1
      const iterator: TextIterator = {
        value: "",
        done: false,
        lineBreak: false,
        next(): TextIterator {
          index += 1
          if (index >= slices.length) {
            iterator.value = ""
            iterator.done = true
            return iterator
          }
          iterator.value = slices[index]
          iterator.done = false
          return iterator
        },
        [Symbol.iterator](): Iterator<string> {
          return {
            next: () => {
              iterator.next()
              return iterator.done
                ? { value: undefined, done: true }
                : { value: iterator.value, done: false }
            },
          }
        },
      }
      return iterator
    },
  }
  return textLike as Text
}

describe("Hangul and ASCII Rope chunk boundary parity", () => {
  it("deduplicates Hangul and mixed React로 runs split across chunk boundaries", () => {
    const splitCases: ReadonlyArray<readonly string[]> = [
      ["한", "국", "어"],
      ["한국어", " 문장", "입니다"],
      ["React", "로 3", "개 작", "성"],
      ["React", "", "로"],
      ["ㅎㅏㄴ", "ㄱㅡㄹ"],
      ["中文", "한글"],
      ["한글", "中文"],
      ["こんにちは", "한국어", "世界"],
    ]

    for (const chunks of splitCases) {
      const full = chunks.join("")
      const doc = chunkedText(chunks)
      expect(countWordsInTextRange(doc, 0, doc.length)).toBe(documentStats(full).words)
    }
  })

  it("matches documentStats across Text.of ropes and incrementalStats edits", () => {
    const lines = [
      "안녕하세요",
      "한국어 문장입니다",
      "한글 테스트 123",
      "React로 3개 작성",
      "ㅎㅏㄴㄱㅡㄹ",
      "こんにちは 世界",
      ...Array.from({ length: 120 }, (_, i) => `문단${i} React로 ${i}개 작성`),
    ]
    let doc = Text.of(lines)
    expect(documentStatsForText(doc, 0)).toEqual(documentStats(doc.toString()))

    let resolved = resolveIncrementalStats(null, doc, 0)
    expect(resolved.stats).toEqual(documentStats(doc.toString()))

    const reactPos = doc.toString().indexOf("React로")
    const splitChange = ChangeSet.of({ from: reactPos + 5, insert: " " }, doc.length)
    const nextAfterSplit = splitChange.apply(doc)
    const splitState = updateIncrementalStats(resolved.state, doc, nextAfterSplit, splitChange)
    expect(splitState).not.toBeNull()
    doc = nextAfterSplit
    resolved = resolveIncrementalStats(splitState, doc, 0)
    expect(resolved.stats).toEqual(documentStats(doc.toString()))

    const mergeChange = ChangeSet.of({ from: reactPos + 5, to: reactPos + 6 }, doc.length)
    const nextAfterMerge = mergeChange.apply(doc)
    const mergeState = updateIncrementalStats(resolved.state, doc, nextAfterMerge, mergeChange)
    expect(mergeState).not.toBeNull()
    doc = nextAfterMerge
    resolved = resolveIncrementalStats(mergeState, doc, 0)
    expect(resolved.stats).toEqual(documentStats(doc.toString()))
  })
})
