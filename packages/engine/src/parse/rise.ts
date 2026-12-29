import type { InlineContext, MarkdownConfig } from "@lezer/markdown"
import { isEscaped, parseHtmlPair, skipInlineCode } from "./scan"
import {
  CHAR_CARET,
  CHAR_CARRIAGE_RETURN,
  CHAR_IDEOGRAPHIC_SPACE,
  CHAR_LT,
  CHAR_NBSP,
  CHAR_NEWLINE,
  CHAR_SPACE,
  CHAR_TAB,
  CHAR_TILDE,
} from "./chars"

const UNICODE_WHITESPACE_RE = /\s/

const RISE_HTML_PAIRS = [
  { tag: "sub", node: "Subscript", mark: "RiseMark" },
  { tag: "sup", node: "Superscript", mark: "RiseMark" },
] as const

function isUnescapedRiseWhitespace(ch: number): boolean {
  if (
    ch == CHAR_SPACE
    || ch == CHAR_TAB
    || ch == CHAR_NEWLINE
    || ch == CHAR_CARRIAGE_RETURN
    || ch == CHAR_NBSP
    || ch == CHAR_IDEOGRAPHIC_SPACE
  ) {
    return true
  }
  return ch > 127 && UNICODE_WHITESPACE_RE.test(String.fromCharCode(ch))
}

export function hasUnescapedRiseWhitespace(chars: readonly string[] | string): boolean {
  let backslashes = 0
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i]
    if (ch === "\\") {
      backslashes++
      continue
    }
    const escaped = backslashes % 2 === 1
    backslashes = 0
    if (!escaped && isUnescapedRiseWhitespace(ch.charCodeAt(0))) return true
  }
  return false
}

export function canUseRiseShorthand(inner: string, marker: "~" | "^"): boolean {
  if (inner.length === 0) return false
  let backslashes = 0
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i]
    if (ch === "\\") {
      backslashes++
      continue
    }
    const escaped = backslashes % 2 === 1
    backslashes = 0
    if (!escaped && (ch === marker || isUnescapedRiseWhitespace(ch.charCodeAt(0)))) return false
  }
  return backslashes % 2 === 0
}

function findClose(cx: InlineContext, open: number, close: number): number {
  let i = open + 1
  while (i < cx.end) {
    if (isEscaped(cx, i)) { i++; continue }
    const skipped = skipInlineCode(cx, i)
    if (skipped != i) {
      for (let k = i; k < skipped; k++) {
        if (cx.char(k) == CHAR_NEWLINE) return -1
      }
      i = skipped
      continue
    }
    const c = cx.char(i)
    if (isUnescapedRiseWhitespace(c)) return -1
    if (c == close) {
      if (close == CHAR_TILDE && cx.char(i + 1) == CHAR_TILDE) {
        while (i < cx.end && cx.char(i) == CHAR_TILDE) i++
        continue
      }
      return i
    }
    i++
  }
  return -1
}

function riseParser(open: number, close: number, node: string) {
  return (cx: InlineContext, next: number, pos: number): number => {
    if (next != open) return -1
    if (isEscaped(cx, pos)) return -1
    if (pos > cx.offset && cx.char(pos - 1) == open) return -1
    if (cx.char(pos + 1) == open) return -1
    if (isUnescapedRiseWhitespace(cx.char(pos + 1))) return -1
    const closePos = findClose(cx, pos, close)
    if (closePos < 0 || closePos == pos + 1) return -1
    const inner = cx.parser.parseInline(cx.slice(pos + 1, closePos), pos + 1)
    return cx.addElement(cx.elt(node, pos, closePos + 1, [
      cx.elt("RiseMark", pos, pos + 1),
      ...inner,
      cx.elt("RiseMark", closePos, closePos + 1),
    ]))
  }
}

export const RiseHtml: MarkdownConfig = {
  defineNodes: ["Subscript", "Superscript", "RiseMark"],
  parseInline: [{
    name: "RiseHtml",
    after: "InlineCode",
    before: "HTMLTag",
    parse(cx, next, pos) {
      if (next != CHAR_LT) return -1
      for (const spec of RISE_HTML_PAIRS) {
        const end = parseHtmlPair(cx, pos, spec.tag, spec.node, spec.mark)
        if (end >= 0) return end
      }
      return -1
    },
  }],
}

export const SubscriptTilde: MarkdownConfig = {
  parseInline: [
    { name: "Subscript", before: "Emphasis", parse: riseParser(CHAR_TILDE, CHAR_TILDE, "Subscript") },
  ],
}

export const SuperscriptCaret: MarkdownConfig = {
  parseInline: [
    { name: "Superscript", before: "Emphasis", parse: riseParser(CHAR_CARET, CHAR_CARET, "Superscript") },
  ],
}
