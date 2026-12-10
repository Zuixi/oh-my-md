import type { Parser } from "@lezer/common"
import { GFM, parser as baseMarkdownParser, type MarkdownExtension } from "@lezer/markdown"
import { BareAutolink } from "./autolink"
import { CjkUnderscore } from "./cjkUnderscore"
import { Emoji } from "./emoji"
import { EmptyBulletItem } from "./emptyBulletItem"
import { Footnotes } from "./footnotes"
import { FrontMatter } from "./frontMatter"
import { Highlight } from "./highlight"
import { Math } from "./math"
import { Rise } from "./rise"

export const MARKDOWN_SYNTAX_EXTENSIONS: readonly MarkdownExtension[] = [
  { parseInline: [BareAutolink] },
  GFM,
  FrontMatter,
  EmptyBulletItem,
  Footnotes,
  Math,
  Rise,
  Highlight,
  CjkUnderscore,
  Emoji,
]

let cachedStructureParser: Parser | null = null

export function markdownStructureParser(): Parser {
  cachedStructureParser ??= baseMarkdownParser.configure([...MARKDOWN_SYNTAX_EXTENSIONS])
  return cachedStructureParser
}
