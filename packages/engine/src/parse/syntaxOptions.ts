import { Facet } from "@codemirror/state"

export interface MarkdownSyntaxOptions {
  readonly subscript: boolean
  readonly superscript: boolean
}

export const DEFAULT_MARKDOWN_SYNTAX: MarkdownSyntaxOptions = {
  subscript: false,
  superscript: false,
}

export function normalizeMarkdownSyntax(
  options?: Partial<MarkdownSyntaxOptions>,
): MarkdownSyntaxOptions {
  if (!options) return DEFAULT_MARKDOWN_SYNTAX
  const subscript = options.subscript === true
  const superscript = options.superscript === true
  if (
    subscript === DEFAULT_MARKDOWN_SYNTAX.subscript
    && superscript === DEFAULT_MARKDOWN_SYNTAX.superscript
  ) {
    return DEFAULT_MARKDOWN_SYNTAX
  }
  return { subscript, superscript }
}

export function sameMarkdownSyntax(
  a: MarkdownSyntaxOptions,
  b: MarkdownSyntaxOptions,
): boolean {
  return a.subscript === b.subscript && a.superscript === b.superscript
}

export function markdownSyntaxKey(options?: Partial<MarkdownSyntaxOptions>): number {
  const normalized = normalizeMarkdownSyntax(options)
  return (normalized.subscript ? 1 : 0) | (normalized.superscript ? 2 : 0)
}

export const markdownSyntaxFacet = Facet.define<MarkdownSyntaxOptions, MarkdownSyntaxOptions>({
  combine: values =>
    values.length > 0
      ? normalizeMarkdownSyntax(values[values.length - 1])
      : DEFAULT_MARKDOWN_SYNTAX,
})
