import { Compartment, Facet } from "@codemirror/state"
import { EditorView } from "@codemirror/view"
import {
  markdownSyntaxCompartment,
  markdownSyntaxExtension,
} from "./parse/markdown"
import type { MarkdownSyntaxOptions } from "./parse/syntaxOptions"
import { emojiCompletion } from "./parse/emojiComplete"
import { livePreviewCompartment, livePreviewExt, isLivePreview, toggleKeymap } from "./modes/livePreview"
import { codeSyntaxHighlighting } from "./highlight/codeHighlight"
import {
  defaultBroken,
  imageAlignDefault,
  imageBrokenLabel,
  imageResolver,
  imageResolverReconfigure,
} from "./decorations/widgets/image"
import { imageControls } from "./decorations/imageControls"
import {
  imageMenuLabels,
  resolveImageMenuLabels,
  type ImageMenuLabelsInput,
} from "./decorations/imageContextMenu"
import type { ImageAlignDefault } from "./semantic/imageLayout"
import {
  mermaidLabels,
  resolveMermaidLabels,
  type MermaidLabelsInput,
} from "./decorations/widgets/mermaid"
import {
  mediaInspectHandler,
  type MediaInspectHandler,
} from "./decorations/mediaInspect"
import { tableCaretFollower } from "./decorations/widgets/tableCaretFollower"
import {
  resolveTableLabels,
  tableContextMenu,
  tableLabels,
  type TableLabelsInput,
} from "./decorations/widgets/tableContextMenu"
import { renderBudgetFlush } from "./decorations/renderBudget"
import { performancePolicyExtension, type EditorPerformancePolicy } from "./performancePolicy"
import { orderedNormalizationState } from "./lists/ordered"
import { inlinePlanState } from "./format/inlineCommands"
import { markdownKeymap } from "./format/commands"
import { quoteKeymap } from "./format/quotes"
import { listKeymap } from "./format/lists"
import { fenceKeymap } from "./format/fences"
import { codeIndentKeymap, codeLineKeymap } from "./format/codeLines"
import { tableKeymap } from "./format/tableKeymap"
import { tableDirectEdit } from "./tables/directEdit"
import { tableSelectionGuard } from "./tables/selectionGuard"
import { pendingAuthoredTable, tableSourceRevealed } from "./tables/sourceReveal"
import { caretClampHandlers, caretClampKeymap } from "./navigation/caretClamp"
import { referenceIndexExtension } from "./semantic/references"
import {
  autoPairCompartment,
  autoPairExtension,
  DEFAULT_AUTO_PAIR,
  type AutoPairOptions,
} from "./format/autoPair"

export const LARGE_DOC_LINES = 30000
export const SAFE_MODE_LINES = 50000

export { collectOutline, outlineCurrentIndex, type OutlineItem } from "./outline"
export {
  DEFAULT_MAX_INDEXED_CHARS,
  DEFAULT_MAX_INDEXED_DOCS,
  DEFAULT_PARSE_SLICE_MS,
  EMPTY_DOCUMENT_INDEX_SNAPSHOT,
  createDocumentIndexEngine,
  extractDocumentIndexSnapshot,
  findAnchorPosition,
  findFootnoteDefinitionPosition,
  findFootnoteReferencePosition,
  sameDocumentStats,
  sameOutlineHeadings,
  type DocumentIndexEngine,
  type DocumentIndexSnapshot,
  type DocumentIndexStepResult,
  type FootnoteEntry,
  type HtmlAnchor,
  type OutlineHeading,
} from "./documentIndex/index"
export { codeHighlightStyle } from "./highlight/codeHighlight"
export {
  exportHtml,
  exportRichHtml,
  type ExportHtmlOptions,
  type ExportRichHtmlOptions,
} from "./export/html"
export {
  DEFAULT_PRINT_SETUP,
  MARGIN_MAX_MM,
  MARGIN_MIN_MM,
  renderPrintCss,
  sanitizePrintSetup,
  type HeadingPageBreak,
  type PageOrientation,
  type PaperName,
  type PrintSetup,
} from "./export/printSetup"
export { EXPORT_BODY_CSS } from "./export/styles"
export {
  EXPORT_NATIVE_CSP_META,
  EXPORT_READY_SCRIPT,
  EXPORT_READY_SCRIPT_SHA256,
} from "./export/readyScript"
export {
  defaultBroken,
  imageAlignDefault,
  imageBrokenLabel,
  imageElement,
  imageResolver,
  type ImageElementOptions,
} from "./decorations/widgets/image"
export { imageControls } from "./decorations/imageControls"
export {
  DEFAULT_IMAGE_MENU_LABELS,
  imageMenuLabels,
  resolveImageMenuLabels,
  type ImageMenuLabels,
  type ImageMenuLabelsInput,
} from "./decorations/imageContextMenu"
export {
  DEFAULT_MERMAID_LABELS,
  mermaidLabels,
  resolveMermaidLabels,
  type MermaidLabelsInput,
  type MermaidWidgetLabels,
} from "./decorations/widgets/mermaid"
export {
  DEFAULT_TABLE_MENU_LABELS,
  resolveTableLabels,
  tableLabels,
  type TableLabelsInput,
  type TableMenuLabels,
} from "./decorations/widgets/tableContextMenu"
export { pasteTextIntoActiveTableCell } from "./decorations/widgets/tableInputController"
export type { ExportMermaidLabels } from "./export/richRenderers"
export {
  normalizeMermaidSvgElement,
  type SvgDimensions,
} from "./mermaid/svgSize"
export {
  mediaInspectHandler,
  type MediaInspectHandler,
  type MediaInspectTarget,
} from "./decorations/mediaInspect"
export {
  MERMAID_DIMENSION_CACHE_MAX_ENTRIES,
  MERMAID_MAX_CACHED_SVG_BYTES,
  MERMAID_MAX_DIMENSION_PX,
  MERMAID_MAX_ID_BYTES,
  MERMAID_RUNTIME_VERSION,
  hydrateMermaidDimensions,
  isMermaidAbortError,
  isValidMermaidDiskKey,
  mermaidDiskKeyFor,
  peekMermaidDimensions,
  peekMermaidSvg,
  renderMermaidSvg,
  resolveDocumentMermaidTheme,
  setMermaidFontKey,
  setMermaidPersistentCache,
  subscribeDocumentMermaidTheme,
  subscribeMermaidFontKey,
  utf8ByteLength,
  warmupMermaid,
  type MermaidPersistentCache,
  type MermaidPersistentEntry,
  type MermaidRenderPriority,
  type MermaidTheme,
  type RenderMermaidOptions,
  type RenderedMermaid,
  type WarmupMermaidOptions,
} from "./mermaid/renderer"
export {
  classifyLink,
  headingPositionForAnchor,
  headingSlug,
  linkAt,
  linkHref,
  type LinkTarget,
  type ResolvedLink,
} from "./links"
export {
  footnoteAt,
  footnoteDefinitionPosition,
  footnoteReferencePosition,
  type FootnoteTarget,
} from "./footnotesNav"
export { applyToggle, isLivePreview, setLivePreview } from "./modes/livePreview"
export {
  editorReferenceContext,
  referenceIndexExtension,
  setExternalReferences,
  snapshotReferenceContext,
  stringReferenceContext,
  type ExternalReferencesPayload,
  type MarkdownReferenceContext,
  type MarkdownSlice,
  type ReferenceDefinition,
  type ReferenceTarget,
} from "./semantic/references"
export { linkParts, type LinkParts } from "./semantic/link"
export {
  MAX_HTML_IMG_DIMENSION_PX,
  MAX_HTML_IMG_WIDTH_PERCENT,
  formatImageModifiers,
  parseSafeHtmlImgHeight,
  parseSafeHtmlImgWidth,
  sameImageParts,
  sameSafeHtmlImgSize,
  splitImageLabel,
  type ImageAlign,
  type ImageAlignDefault,
  type ImageParts,
  type SafeHtmlImgSize,
  type SafeHtmlImgWidth,
} from "./semantic/imageLayout"
export {
  imageParagraph,
  imageParts,
  type ImageParagraphInfo,
  type ImageParagraphItem,
} from "./semantic/image"
export {
  MAX_HTML_IMG_BLOCK_CHARS,
  MAX_HTML_IMG_BLOCK_ITEMS,
  MAX_HTML_IMG_TAG_CHARS,
  parseSafeHtmlImageBlock,
  parseSafeHtmlImgTag,
  type SafeHtmlImg,
  type SafeHtmlImgAttr,
  type SafeHtmlImgBlock,
  type SafeHtmlImgBlockItem,
  type SafeHtmlImgDecoding,
  type SafeHtmlImgLoading,
  type SafeHtmlImgWrapperTag,
} from "./semantic/htmlImg"
export {
  inspectImageTarget,
  planImageEdit,
  type ImageEdit,
  type InspectedImageTarget,
} from "./format/imageEdit"
export { toggleKeyBindings, toggleShortcutBindings, toggleShortcutLabels } from "./modes/livePreview"
export { markdownKeyBindings, markdownKeymap, markdownShortcutBindings, markdownShortcutLabels } from "./format/commands"
export { continueList, indentList, listKeymap, outdentList } from "./format/lists"
export { blockPrefixOf, continuePrefixText, markRemovalRange } from "./format/blockPrefix"
export { continueQuote, continueQuoteSpec, quoteKeymap } from "./format/quotes"
export { caretClampHandlers, caretClampKeymap, homeToContentStart } from "./navigation/caretClamp"
export {
  codeContentLine,
  continueCodeLine,
  continueCodeLineSpec,
  indentCodeLine,
  indentCodeLineSpec,
  outdentCodeLine,
  outdentCodeLineSpec,
  codeIndentKeymap,
  codeLineKeymap,
} from "./format/codeLines"
export { continueFence, continueFenceSpec, fenceKeymap, isUnclosedFenceLine } from "./format/fences"
export { tableKeymap } from "./format/tableKeymap"
export { documentStats, documentStatsForText, type DocumentStats } from "./stats"
export { buildTextFromChunks, createTextAssembler, type ChunkedTextAssembler } from "./docText"
export {
  insertLink,
  toggleBlockquote,
  toggleBold,
  toggleCodeBlock,
  toggleHeading,
  toggleInlineCode,
  toggleItalic,
  toggleOrderedList,
  toggleStrikethrough,
  toggleUnderline,
  toggleUnorderedList,
} from "./format/commands"
export {
  acceptOrderedListNormalization,
  getPendingOrderedListNormalization,
  rejectOrderedListNormalization,
  type NormalizationId,
  type OrderedListNormalizationAcceptResult,
  type OrderedListNormalizationNotice,
  type OrderedListNormalizationRejectResult,
} from "./lists/ordered"
export {
  deleteTableColumn,
  deleteTableRow,
  escapeTableCellValue,
  insertTableColumn,
  insertTableRow,
  replaceTableCell,
  setTableColumnAlignment,
  type TableSourceChange,
} from "./tables/edit"
export {
  normalizeBlockPaste,
  type NormalizedPaste,
} from "./paste/blockBoundaries"
export {
  planSmartPaste,
  preparePlainTextFallback,
  prepareSmartPaste,
  type PasteAssetResolution,
  type PasteRange,
} from "./paste/smartPaste"
export type {
  PasteAsset,
  PasteBlock,
  PasteBoundary,
  PasteDiagnostic,
  PasteDocument,
  PasteImageSource,
  PasteInline,
  PasteListItem,
  PasteTable,
  PasteTableCell,
  PasteTableRow,
  PreparedSmartPaste,
  SerializedPaste,
  SmartPasteInput,
  SmartPastePlan,
} from "./paste/model"
export {
  blockRenderBudget,
  renderBudgetFlush,
  setBlockRenderBudget,
  withinRenderBudget,
} from "./decorations/renderBudget"
export {
  SAFE_MODE_RENDER_BUDGET_LINES,
  SAFE_PERFORMANCE_POLICY,
  STANDARD_PERFORMANCE_POLICY,
  WINDOWED_LIVE_MIN_BYTES,
  WINDOWED_LIVE_MIN_LINES,
  WINDOWED_LIVE_PRUNE_MARGIN_CHARS,
  WINDOWED_LIVE_WINDOW_CHARS,
  WINDOWED_PERFORMANCE_POLICY,
  editorPerformancePolicy,
  performancePolicyExtension,
  performancePruneMarginChars,
  performanceWindowChars,
  samePerformancePolicy,
  setEditorPerformancePolicy,
  type EditorPerformancePolicy,
} from "./performancePolicy"
export {
  getPerformancePolicyDiagnostics,
  type PerformancePolicyDiagnostics,
} from "./performancePolicyDiagnostics"
export {
  LIVE_PRUNE_MARGIN_CHARS,
  LIVE_WINDOW_CHARS,
  safeModeRenderingEnabled,
  setSafeModeRendering,
} from "./safeModeRendering"
export { DEFAULT_AUTO_PAIR, setAutoPair, type AutoPairOptions } from "./format/autoPair"
export {
  DEFAULT_MARKDOWN_SYNTAX,
  markdownSyntaxFacet,
  sameMarkdownSyntax,
  type MarkdownSyntaxOptions,
} from "./parse/syntaxOptions"
export { setMarkdownSyntax } from "./parse/markdown"
export { inVerbatim } from "./parse/verbatim"

export interface EngineOptions {
  resolveImageSrc?: (src: string) => string
  imageBrokenLabel?: (src: string) => string
  imageAlignDefault?: ImageAlignDefault
  imageMenuLabels?: ImageMenuLabelsInput
  mermaidLabels?: MermaidLabelsInput
  tableLabels?: TableLabelsInput
  defaultLivePreview?: boolean
  autoPair?: AutoPairOptions
  markdownSyntax?: MarkdownSyntaxOptions
  performancePolicy?: EditorPerformancePolicy | null
  onInspectMedia?: MediaInspectHandler
}

const IDENTITY_IMAGE_RESOLVER = (src: string) => src
const imageResolverCompartmentFacet = Facet.define<Compartment, Compartment | null>({
  combine: values => values[values.length - 1] ?? null,
})
const imageAlignDefaultCompartmentFacet = Facet.define<Compartment, Compartment | null>({
  combine: values => values[values.length - 1] ?? null,
})

export function setImageResolver(view: EditorView, resolveImageSrc: (src: string) => string): void {
  const compartment = view.state.facet(imageResolverCompartmentFacet)
  if (!compartment) return
  view.dispatch({
    effects: compartment.reconfigure(imageResolver.of(resolveImageSrc)),
    annotations: imageResolverReconfigure.of(true),
  })
}

export function setImageAlignDefault(view: EditorView, align: ImageAlignDefault): void {
  if (view.state.facet(imageAlignDefault) === align) return
  const compartment = view.state.facet(imageAlignDefaultCompartmentFacet)
  if (!compartment) return
  view.dispatch({
    effects: compartment.reconfigure(imageAlignDefault.of(align)),
    annotations: imageResolverReconfigure.of(true),
  })
}

export function editorExtensions(options: EngineOptions = {}) {
  const live = options.defaultLivePreview !== false
  const policy = options.performancePolicy ?? null
  const imageResolverCompartment = new Compartment()
  const imageAlignDefaultCompartment = new Compartment()
  return [
    markdownSyntaxCompartment.of(markdownSyntaxExtension(options.markdownSyntax)),
    emojiCompletion,
    tableKeymap,
    codeLineKeymap,
    codeIndentKeymap,
    fenceKeymap,
    quoteKeymap,
    listKeymap,
    caretClampKeymap,
    caretClampHandlers,
    autoPairCompartment.of(autoPairExtension(options.autoPair ?? DEFAULT_AUTO_PAIR)),
    performancePolicyExtension(policy),
    renderBudgetFlush(),
    inlinePlanState,
    markdownKeymap,
    orderedNormalizationState,
    referenceIndexExtension,
    pendingAuthoredTable,
    tableSourceRevealed,
    tableSelectionGuard,
    tableDirectEdit,
    tableCaretFollower,
    livePreviewCompartment.of(live ? livePreviewExt() : []),
    tableContextMenu,
    imageControls(),
    codeSyntaxHighlighting(),
    isLivePreview.init(() => live),
    toggleKeymap,
    imageResolverCompartmentFacet.of(imageResolverCompartment),
    imageResolverCompartment.of(imageResolver.of(options.resolveImageSrc ?? IDENTITY_IMAGE_RESOLVER)),
    imageAlignDefaultCompartmentFacet.of(imageAlignDefaultCompartment),
    imageAlignDefaultCompartment.of(
      options.imageAlignDefault !== undefined ? imageAlignDefault.of(options.imageAlignDefault) : [],
    ),
    imageBrokenLabel.of(options.imageBrokenLabel ?? defaultBroken),
    imageMenuLabels.of(resolveImageMenuLabels(options.imageMenuLabels)),
    mermaidLabels.of(resolveMermaidLabels(options.mermaidLabels)),
    tableLabels.of(resolveTableLabels(options.tableLabels)),
    mediaInspectHandler.of(options.onInspectMedia ?? null),
    ...(options.onInspectMedia ? [EditorView.editorAttributes.of({ "data-omd-media-inspect": "true" })] : []),
  ]
}
