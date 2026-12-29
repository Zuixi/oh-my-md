import type { Parser } from "@lezer/common"
import {
  Strikethrough,
  Table,
  TaskList,
  parser as baseMarkdownParser,
  type MarkdownExtension,
} from "@lezer/markdown"
import { BareAutolink } from "./autolink"
import { CjkUnderscore } from "./cjkUnderscore"
import { Emoji } from "./emoji"
import { EmptyBulletItem } from "./emptyBulletItem"
import { Footnotes } from "./footnotes"
import { FrontMatter } from "./frontMatter"
import { Highlight } from "./highlight"
import { Math } from "./math"
import { RiseHtml, SubscriptTilde, SuperscriptCaret } from "./rise"
import {
  markdownSyntaxKey,
  normalizeMarkdownSyntax,
  type MarkdownSyntaxOptions,
} from "./syntaxOptions"

export const CORE_MARKDOWN_SYNTAX_EXTENSIONS: readonly MarkdownExtension[] = [
  { parseInline: [BareAutolink] },
  Table,
  TaskList,
  Strikethrough,
  FrontMatter,
  EmptyBulletItem,
  Footnotes,
  Math,
  RiseHtml,
  Highlight,
  CjkUnderscore,
  Emoji,
]

export const OPTIONAL_MARKDOWN_SYNTAX_EXTENSIONS = {
  subscript: SubscriptTilde,
  superscript: SuperscriptCaret,
} as const

export const MARKDOWN_SYNTAX_EXTENSIONS: readonly MarkdownExtension[] = CORE_MARKDOWN_SYNTAX_EXTENSIONS

const cachedExtensions: Array<readonly MarkdownExtension[] | undefined> = []
const cachedStructureParsers: Array<Parser | undefined> = []

export function markdownSyntaxExtensions(
  options?: Partial<MarkdownSyntaxOptions>,
): readonly MarkdownExtension[] {
  const key = markdownSyntaxKey(options)
  const existing = cachedExtensions[key]
  if (existing) return existing
  const syntax = normalizeMarkdownSyntax(options)
  const extensions: MarkdownExtension[] = [...CORE_MARKDOWN_SYNTAX_EXTENSIONS]
  if (syntax.subscript) extensions.push(OPTIONAL_MARKDOWN_SYNTAX_EXTENSIONS.subscript)
  if (syntax.superscript) extensions.push(OPTIONAL_MARKDOWN_SYNTAX_EXTENSIONS.superscript)
  cachedExtensions[key] = extensions
  return extensions
}

export function markdownStructureParser(options?: Partial<MarkdownSyntaxOptions>): Parser {
  const key = markdownSyntaxKey(options)
  const existing = cachedStructureParsers[key]
  if (existing) return existing
  const parser = baseMarkdownParser.configure([...markdownSyntaxExtensions(options)])
  cachedStructureParsers[key] = parser
  return parser
}
