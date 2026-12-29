import { Compartment, type Extension, type StateEffect } from "@codemirror/state"
import { markdown } from "@codemirror/lang-markdown"
import type { LanguageSupport } from "@codemirror/language"
import { markdownCodeLanguages } from "./codeLanguages"
import { markdownSyntaxExtensions } from "./markdownStructure"
import {
  markdownSyntaxFacet,
  markdownSyntaxKey,
  normalizeMarkdownSyntax,
  type MarkdownSyntaxOptions,
} from "./syntaxOptions"

export {
  CORE_MARKDOWN_SYNTAX_EXTENSIONS,
  MARKDOWN_SYNTAX_EXTENSIONS,
  OPTIONAL_MARKDOWN_SYNTAX_EXTENSIONS,
  markdownStructureParser,
  markdownSyntaxExtensions,
} from "./markdownStructure"

const cachedLanguageSupports: Array<LanguageSupport | undefined> = []

export const markdownSyntaxCompartment = new Compartment()

export function markdownLanguageSupport(
  options?: Partial<MarkdownSyntaxOptions>,
): LanguageSupport {
  const key = markdownSyntaxKey(options)
  const existing = cachedLanguageSupports[key]
  if (existing) return existing
  const support = markdown({
    codeLanguages: markdownCodeLanguages(),
    extensions: [...markdownSyntaxExtensions(options)],
  })
  cachedLanguageSupports[key] = support
  return support
}

export function markdownSyntaxExtension(
  options?: Partial<MarkdownSyntaxOptions>,
): Extension {
  const syntax = normalizeMarkdownSyntax(options)
  return [
    markdownLanguageSupport(syntax),
    markdownSyntaxFacet.of(syntax),
  ]
}

export function setMarkdownSyntax(
  options?: Partial<MarkdownSyntaxOptions>,
): StateEffect<unknown> {
  return markdownSyntaxCompartment.reconfigure(markdownSyntaxExtension(options))
}
