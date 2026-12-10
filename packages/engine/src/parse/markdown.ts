import { markdown } from "@codemirror/lang-markdown"
import { markdownCodeLanguages } from "./codeLanguages"
import { MARKDOWN_SYNTAX_EXTENSIONS } from "./markdownStructure"

export { MARKDOWN_SYNTAX_EXTENSIONS, markdownStructureParser } from "./markdownStructure"

export function markdownLanguageSupport() {
  return markdown({
    codeLanguages: markdownCodeLanguages(),
    extensions: [...MARKDOWN_SYNTAX_EXTENSIONS],
  })
}
