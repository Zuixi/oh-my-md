import { Compartment, Facet } from "@codemirror/state"
import { EditorView } from "@codemirror/view"
import { markdownLanguageSupport } from "./parse/markdown"
import { emojiCompletion } from "./parse/emojiComplete"
import { livePreviewCompartment, livePreviewExt, isLivePreview, toggleKeymap } from "./modes/livePreview"
import { codeSyntaxHighlighting } from "./highlight/codeHighlight"
import {
  defaultBroken,
  imageBrokenLabel,
  imageResolver,
  imageResolverReconfigure,
} from "./decorations/widgets/image"
import {
  mermaidLabels,
  resolveMermaidLabels,
  type MermaidLabelsInput,
} from "./decorations/widgets/mermaid"
import {
  mediaInspectHandler,
  type MediaInspectHandler,
} from "./decorations/mediaInspect"
import { tableDirectEditEnabled } from "./decorations/widgets/table"
import { tableCaretFollower } from "./decorations/widgets/tableCellEdit"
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
import { experimentalTableDirectEdit } from "./tables/directEdit"
import { tableSelectionGuard } from "./tables/selectionGuard"
import { pendingAuthoredTable, tableSourceRevealed } from "./tables/sourceReveal"
import { tableSourceToolbar } from "./tables/sourceToolbar"
import { caretClampHandlers, caretClampKeymap } from "./navigation/caretClamp"
import { referenceIndexExtension } from "./semantic/references"
import {
  autoPairCompartment,
  autoPairExtension,
  DEFAULT_AUTO_PAIR,
  type AutoPairOptions,
} from "./format/autoPair"

// Spec 05：>30k 行提示大文档；>50k 行进入安全模式（desktop 镜像于 constants.ts，
// crossLayerConstants.test.ts 漂移守护）。归 engine 所有：装饰/渲染档位由语义方定义。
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
export { exportHtml, exportRichHtml, type ExportRichHtmlOptions } from "./export/html"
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
export { defaultBroken, imageBrokenLabel, imageResolver } from "./decorations/widgets/image"
export {
  DEFAULT_MERMAID_LABELS,
  mermaidLabels,
  resolveMermaidLabels,
  type MermaidLabelsInput,
  type MermaidWidgetLabels,
} from "./decorations/widgets/mermaid"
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
export { imageParts, type ImageParts } from "./semantic/image"
export {
  MAX_HTML_IMG_DIMENSION_PX,
  MAX_HTML_IMG_TAG_CHARS,
  MAX_HTML_IMG_WIDTH_PERCENT,
  parseSafeHtmlImgHeight,
  parseSafeHtmlImgTag,
  parseSafeHtmlImgWidth,
  sameSafeHtmlImgSize,
  type SafeHtmlImg,
  type SafeHtmlImgDecoding,
  type SafeHtmlImgLoading,
  type SafeHtmlImgSize,
  type SafeHtmlImgWidth,
} from "./semantic/htmlImg"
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
// 语义粘贴（plan 02 Task 4）：prepare / plan 的纯函数面 + 模型类型。
// 验证器、serializer、normalizer 的内部入口不经 barrel 导出。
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
// 自动配对对 desktop 只暴露这三个（Task 2 从此处导入）；Compartment 与 extension（装配细节）
// 留在 format/autoPair.ts，不经 barrel 导出。DEFAULT_AUTO_PAIR 是引擎默认值的单一来源，
// desktop 的 DEFAULT_SETTINGS/sanitizeSettings 从它派生（禁止在 desktop 侧再写一份字面量）。
export { DEFAULT_AUTO_PAIR, setAutoPair, type AutoPairOptions } from "./format/autoPair"
export { inVerbatim } from "./parse/verbatim"

export interface EngineOptions {
  // 宿主把 markdown 里的图片 src 解析成可加载的 URL（desktop: 相对路径 → convertFileSrc）
  resolveImageSrc?: (src: string) => string
  imageBrokenLabel?: (src: string) => string
  /** Host-injected localized labels (static or lazy provider) for Mermaid empty, loading, and syntax-error states. */
  mermaidLabels?: MermaidLabelsInput
  /** When false, construct the editor already in Source (no live decorations). */
  defaultLivePreview?: boolean
  /** Markdown-aware auto pairing toggles (three independent switches per §4.1). */
  autoPair?: AutoPairOptions
  /** Per-editor performance policy (`null` or omitted falls back to legacy module globals). */
  performancePolicy?: EditorPerformancePolicy | null
  /** Cell sessions. Omitted turns them on; pass false to keep source-only table clicks. */
  experimentalTableDirectEdit?: boolean
  /** Host callback invoked when clicking a rendered image or Mermaid diagram to inspect/zoom. */
  onInspectMedia?: MediaInspectHandler
}

const IDENTITY_IMAGE_RESOLVER = (src: string) => src
const imageResolverCompartmentFacet = Facet.define<Compartment, Compartment | null>({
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

export function editorExtensions(options: EngineOptions = {}) {
  const live = options.defaultLivePreview !== false
  const directEdit = options.experimentalTableDirectEdit !== false
  const policy = options.performancePolicy ?? null
  const imageResolverCompartment = new Compartment()
  return [
    markdownLanguageSupport(),
    emojiCompletion,
    // 键位归属（顺序 + Prec 双重确定）。表格行（源码态）→ tableNextRowSpec /
    // tableNextCellSpec（tableKeymap，Prec.highest，本数组第一个键位）：它还独占
    // Tab / Shift-Tab / Shift-Enter / Mod-Enter，因此表内 Tab 不再缩进代码或列表。
    // 表格之外：围栏代码**内容行** → continueCodeLine
    // （复制行块前缀与代码缩进并把光标显式放到新行内容起点）→ 未闭合围栏行 →
    // continueFence（含引用内的围栏，按前缀补全闭合行）→ 带 QuoteMark 的行 →
    // continueQuote → 纯列表行 → continueList / 宿主上游命令。各命令只对自己
    // 那一类行成立，其余行一律返回 false。
    //
    // 必须 Prec.highest：@codemirror/lang-markdown 的 markdown() 内部会
    // `support.push(Prec.high(keymap.of(markdownKeymap)))`（Enter →
    // insertNewlineContinueMarkup），而 markdownLanguageSupport() 是本数组第一项 ——
    // 同优先级下先注册者胜，停在 Prec.high 会让上游抢走 Enter，引擎语义（空前缀行
    // 退层、`>x` 风格保真、围栏补全、代码行缩进）在真实编辑器里全部失效。
    tableKeymap,
    codeLineKeymap,
    codeIndentKeymap,
    fenceKeymap,
    quoteKeymap,
    listKeymap,
    // 点击/Home/↑↓ 的光标钳制：前缀是块结构，误入会让标记展开、字插到 `>` 左边。
    // 排在 livePreviewCompartment 之前，让块间 ↑/↓ 进入（blockEntry）优先命中。
    caretClampKeymap,
    caretClampHandlers,
    // 引擎自研的 Markdown 感知配对（禁止 stock closeBrackets）：inputHandler 覆盖全部
    // 选区（D10），Backspace 用 Prec.high 抢在 defaultKeymap 的 deleteCharBackward 之前。
    // 三个开关经 compartment 热切换（desktop: setAutoPair）。
    autoPairCompartment.of(autoPairExtension(options.autoPair ?? DEFAULT_AUTO_PAIR)),
    performancePolicyExtension(policy),
    renderBudgetFlush(),
    inlinePlanState,
    markdownKeymap,
    // Outside the compartment: a pending normalization must outlive Source/Live toggles.
    orderedNormalizationState,
    // 引用定义索引：同样在 compartment 之外，模式切换不得重新播种。
    referenceIndexExtension,
    // 哪张表被展开成源码。挂在 livePreviewCompartment 之外，切到全局源码模式
    // 不会丢掉；全局源码模式没有 live 装饰，字段空转。
    pendingAuthoredTable,
    tableSourceRevealed,
    tableSelectionGuard,
    ...(directEdit ? [experimentalTableDirectEdit, tableCaretFollower, tableDirectEditEnabled.of(true)] : []),
    livePreviewCompartment.of(live ? livePreviewExt() : []),
    // 源码态表格浮层工具栏：聚焦表格时整表以源码网格呈现、没有块 widget，
    // 渲染态工具栏（住在 widget 里）不可达，这里补回鼠标入口。
    tableSourceToolbar,
    codeSyntaxHighlighting(),
    // Replace the default field so create() starts false; keep the same
    // exported `isLivePreview` field for readers (setLivePreview / editorStatus).
    isLivePreview.init(() => live),
    toggleKeymap,
    imageResolverCompartmentFacet.of(imageResolverCompartment),
    imageResolverCompartment.of(imageResolver.of(options.resolveImageSrc ?? IDENTITY_IMAGE_RESOLVER)),
    imageBrokenLabel.of(options.imageBrokenLabel ?? defaultBroken),
    mermaidLabels.of(resolveMermaidLabels(options.mermaidLabels)),
    mediaInspectHandler.of(options.onInspectMedia ?? null),
    ...(options.onInspectMedia ? [EditorView.editorAttributes.of({ "data-omd-media-inspect": "true" })] : []),
  ]
}
