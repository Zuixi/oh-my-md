export { createTextAssembler } from "../docText"
export {
  DEFAULT_MAX_INDEXED_CHARS,
  DEFAULT_MAX_INDEXED_DOCS,
  DEFAULT_PARSE_SLICE_MS,
  createDocumentIndexEngine,
  type DocumentIndexEngine,
  type DocumentIndexStepResult,
} from "./engine"
export {
  FOOTNOTE_DEF_SUFFIX_LEN,
  FOOTNOTE_PREFIX_LEN,
  FOOTNOTE_REF_SUFFIX_LEN,
  HEADING_LEVEL,
  HTML_ANCHOR_ID_RE,
  extractDocumentIndexSnapshot,
} from "./extract"
export {
  EMPTY_DOCUMENT_INDEX_SNAPSHOT,
  findAnchorPosition,
  findFootnoteDefinitionPosition,
  findFootnoteReferencePosition,
  sameDocumentStats,
  sameOutlineHeadings,
  type DocumentIndexSnapshot,
  type FootnoteEntry,
  type HtmlAnchor,
  type OutlineHeading,
} from "./types"
export {
  DEFAULT_MARKDOWN_SYNTAX,
  sameMarkdownSyntax,
  type MarkdownSyntaxOptions,
} from "../parse/syntaxOptions"
export type { ReferenceDefinition, ReferenceTarget } from "../semantic/referenceModel"
export type { DocumentStats } from "../stats"
