// Shiki helpers for the rich-HTML exporter. Shares the single HighlighterCore,
// single-flight grammar loader, and bounded HTML cache via `shiki/service.ts`.
import type { HighlighterCore } from "shiki/core"
import { resolveCodeLanguage } from "../shiki/languages"
import { getHighlighterForLanguage, highlightCodeForExport } from "../shiki/service"

export { highlightCodeForExport, resolveCodeLanguage }

export function getHighlighterForExport(lang: string): Promise<HighlighterCore> {
  return getHighlighterForLanguage(lang)
}
