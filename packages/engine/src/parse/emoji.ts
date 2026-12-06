import type { MarkdownConfig } from "@lezer/markdown"
import { isEscaped } from "./scan"
import {
  CHAR_COLON,
  CHAR_MINUS,
  CHAR_NINE,
  CHAR_PLUS,
  CHAR_UNDERSCORE,
  CHAR_ZERO,
  CHAR_LOWER_A,
  CHAR_LOWER_Z,
} from "./chars"
import emojiByAlias from "./emoji.json"

const EMOJI = emojiByAlias as Record<string, string>

export interface EmojiEntry {
  readonly alias: string
  readonly ch: string
}

const EMOJI_ENTRIES: readonly EmojiEntry[] = Object.entries(EMOJI)
  .map(([alias, ch]) => ({ alias, ch }))
  .sort((a, b) => (a.alias < b.alias ? -1 : a.alias > b.alias ? 1 : 0))

export function resolveEmoji(alias: string): string | null {
  return EMOJI[alias] ?? null
}

export function suggestEmoji(query: string, limit = Infinity): EmojiEntry[] {
  if (limit <= 0) return []
  const q = query.toLowerCase()
  if (!q) return Number.isFinite(limit) ? EMOJI_ENTRIES.slice(0, limit) : [...EMOJI_ENTRIES]
  const prefix: EmojiEntry[] = []
  const rest: EmojiEntry[] = []
  for (const entry of EMOJI_ENTRIES) {
    if (entry.alias.startsWith(q)) {
      prefix.push(entry)
      if (prefix.length >= limit) return prefix
      continue
    }
    // Sorted entries: once past the prefix block, stop scanning if we already filled `limit`.
    if (prefix.length > 0 && prefix.length + rest.length >= limit) break
    if (rest.length < limit && entry.alias.includes(q)) rest.push(entry)
  }
  const remaining = limit - prefix.length
  return remaining >= rest.length ? prefix.concat(rest) : prefix.concat(rest.slice(0, remaining))
}

function isAliasChar(code: number): boolean {
  if (code >= CHAR_LOWER_A && code <= CHAR_LOWER_Z) return true
  if (code >= CHAR_ZERO && code <= CHAR_NINE) return true
  return code === CHAR_UNDERSCORE || code === CHAR_PLUS || code === CHAR_MINUS
}

export const Emoji: MarkdownConfig = {
  defineNodes: ["Emoji"],
  parseInline: [{
    name: "Emoji",
    after: "InlineCode",
    parse(cx, next, pos) {
      if (next != CHAR_COLON || isEscaped(cx, pos)) return -1
      let i = pos + 1
      while (i < cx.end && isAliasChar(cx.char(i))) i++
      if (i === pos + 1 || i >= cx.end || cx.char(i) != CHAR_COLON) return -1
      if (!resolveEmoji(cx.slice(pos + 1, i))) return -1
      return cx.addElement(cx.elt("Emoji", pos, i + 1))
    },
  }],
}
