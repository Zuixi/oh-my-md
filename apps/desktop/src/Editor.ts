import { EditorView, ViewPlugin, keymap, dropCursor, highlightActiveLine, type ViewUpdate } from "@codemirror/view"
import { Compartment, EditorState, Prec, StateEffect, StateField, Text, type ChangeDesc, type ChangeSet } from "@codemirror/state"
import { history, defaultKeymap, historyKeymap } from "@codemirror/commands"
import {
  editorExtensions,
  homeToContentStart,
  getPendingOrderedListNormalization,
  isLivePreview,
  markdownSyntaxFacet,
  sameMarkdownSyntax,
  setAutoPair,
  setImageAlignDefault,
  setImageResolver,
  setMarkdownSyntax,
  type AutoPairOptions,
  type DocumentIndexSnapshot,
  type EditorPerformancePolicy,
  type ImageAlignDefault,
  type MarkdownSyntaxOptions,
  type MediaInspectHandler,
  type OrderedListNormalizationNotice,
} from "@omd/engine"
import { activateLink, clearEditorLinkState, editorLinksExtension } from "./editorLinks"
import { imagePasteHandler } from "./imagePaste"
import { clipboardPasteExtension } from "./clipboardPaste"
import { clipboardCopyExtension } from "./clipboardCopy"
import { pasteBookmarkExtension } from "./pasteBookmark"
import { searchHighlightExtension } from "./searchHighlight"
import { pastePlainText } from "./pastePlainText"
import { typewriterExtension } from "./typewriter"
import { tightSelection } from "./tightSelection"
import { isMacOS } from "./platform"
import { CONTENT_MEASURE } from "./constants"
import { sameEditorStatus, type EditorStatus } from "./editorStatus"
import { cancelEditorReadingScroll, resolveReadingScrollAnchorPos, resolveReadingSelection, scheduleEditorReadingScroll, type ReadingPosition } from "./readingPosition"
import { comparablePath, formatOmdAssetQuery, isPassthroughAssetUrl } from "./workspace"
import { t } from "./i18n"
import { convertFileSrc } from "@tauri-apps/api/core"

export interface EditorDocumentUpdate {
  readonly tabId: number
  readonly documentId: number
  readonly docChanged: boolean
  readonly changes?: ChangeDesc
  readonly changeSet?: ChangeSet
  readonly pendingNormalization: OrderedListNormalizationNotice | null
}

export interface CreateEditorOptions {
  doc: string | Text
  tabId: number
  documentId: number
  getDocPath: () => string | null
  getAssetToken?: () => string | null
  onAssetImageError?: (failedSrc?: string | null) => void
  getDocumentId: () => number
  getTabId?: () => number
  onDocumentUpdate: (update: EditorDocumentUpdate) => void
  onError: (message: string) => void
  onNotice?: (message: string) => void
  onConvertingChange?: (active: boolean) => void
  onOpenMarkdownHref?: (href: string) => void
  onOpenExternalHref?: (href: string) => void
  tabSize?: number
  spellcheck?: boolean
  autoPair?: AutoPairOptions
  markdownSyntax?: MarkdownSyntaxOptions
  imageAlign?: ImageAlignDefault
  readOnly?: boolean
  defaultLivePreview?: boolean
  initialPosition?: ReadingPosition | null
  onModeChange?: (isLive: boolean) => void
  onStatusChange?: (status: EditorStatus) => void
  performancePolicy?: EditorPerformancePolicy | null
  onInspectMedia?: MediaInspectHandler
  getDocumentIndexSnapshot?: () => DocumentIndexSnapshot | null
  mapDocumentIndexPosition?: (pos: number) => number | null
}

interface DocumentImageContext {
  readonly comparablePath: string | null
  readonly assetToken: string | null
}

function toDocumentImageContext(
  documentPath: string | null,
  assetToken?: string | null,
): DocumentImageContext {
  return {
    comparablePath: documentPath ? comparablePath(documentPath) : null,
    assetToken: typeof assetToken === "string" && assetToken.length > 0 ? assetToken : null,
  }
}

const setDocumentImageContextEffect = StateEffect.define<DocumentImageContext>()
const documentImageContextField = StateField.define<DocumentImageContext>({
  create: () => ({ comparablePath: null, assetToken: null }),
  update(value, tr) {
    for (const effect of tr.effects) {
      if (effect.is(setDocumentImageContextEffect)) return effect.value
    }
    return value
  },
})

export function makeImageResolver(
  getDocPath: () => string | null,
  convert: (path: string, protocol?: string) => string = convertFileSrc,
  getAssetToken?: () => string | null,
  onMissingToken?: () => void,
) {
  return (src: string) => {
    if (isPassthroughAssetUrl(src)) return src
    const encodedSrc = formatOmdAssetQuery(src)
    if (!encodedSrc) return ""
    const docPath = getDocPath()
    if (!docPath) return src
    const token = getAssetToken?.()
    if (typeof token !== "string" || token.length === 0) {
      onMissingToken?.()
      return src
    }
    return `${convert(token, "omdasset")}?src=${encodedSrc}`
  }
}

function isOmdAssetUrl(src: string | null): boolean {
  if (!src) return false
  return (
    src.startsWith("omdasset:")
    || src.startsWith("http://omdasset.localhost/")
    || src.startsWith("https://omdasset.localhost/")
    || src.includes("/__omd_e2e_protocol__/omdasset/")
  )
}

function assetImageErrorExtension(
  getDocPath: () => string | null,
  onAssetImageError?: (failedSrc?: string | null) => void,
) {
  if (!onAssetImageError) return []
  const notifyError = onAssetImageError
  return ViewPlugin.fromClass(class {
    private readonly onErrorCapture: (event: Event) => void
    constructor(private readonly view: EditorView) {
      this.onErrorCapture = event => {
        const target = event.target
        if (
          target instanceof Element
          && target.tagName === "IMG"
          && target.classList.contains("omd-image")
          && getDocPath() !== null
        ) {
          const failedSrc = target.getAttribute("src")
          if (isOmdAssetUrl(failedSrc)) {
            notifyError(failedSrc)
          }
        }
      }
      view.dom.addEventListener("error", this.onErrorCapture, true)
    }
    destroy(): void {
      this.view.dom.removeEventListener("error", this.onErrorCapture, true)
    }
  })
}

export { activateLink }

export function setEditorDocumentContext(
  view: EditorView,
  documentPath: string | null,
  assetToken?: string | null,
  convert: (path: string, protocol?: string) => string = convertFileSrc,
): boolean {
  if (!(view.state instanceof EditorState)) return false
  const next = toDocumentImageContext(documentPath, assetToken)
  const current = view.state.field(documentImageContextField, false)
  if (
    current !== undefined
    && current.comparablePath === next.comparablePath
    && current.assetToken === next.assetToken
  ) {
    return false
  }
  setImageResolver(
    view,
    makeImageResolver(() => documentPath, convert, () => next.assetToken),
  )
  if (current !== undefined) {
    view.dispatch({ effects: setDocumentImageContextEffect.of(next) })
  }
  return true
}

export function refreshEditorImageResolver(
  view: EditorView,
  getDocPath: () => string | null,
  getAssetToken?: () => string | null,
  convert: (path: string, protocol?: string) => string = convertFileSrc,
): void {
  setEditorDocumentContext(view, getDocPath(), getAssetToken?.() ?? null, convert)
}

function samePending(
  a: OrderedListNormalizationNotice | null,
  b: OrderedListNormalizationNotice | null,
): boolean {
  if (!a || !b) return a === b
  return a.id === b.id && a.markerCount === b.markerCount
}

function reportEditorUpdate(options: CreateEditorOptions, update: ViewUpdate): void {
  const pending = getPendingOrderedListNormalization(update.state)
  const before = getPendingOrderedListNormalization(update.startState)
  if (!update.docChanged && samePending(before, pending)) return
  options.onDocumentUpdate({
    tabId: options.tabId,
    documentId: options.documentId,
    docChanged: update.docChanged,
    ...(update.docChanged ? { changes: update.changes, changeSet: update.changes } : {}),
    pendingNormalization: pending,
  })
}

function reportModeChange(options: CreateEditorOptions, update: ViewUpdate): boolean {
  const before = update.startState.field(isLivePreview)
  const after = update.state.field(isLivePreview)
  if (before === after) return false
  options.onModeChange?.(after)
  return true
}

function createStatusReporter(options: CreateEditorOptions) {
  let previous: EditorStatus | null = null
  return (view: EditorView) => {
    if (!options.onStatusChange) return
    const next = editorStatus(view)
    if (previous && sameEditorStatus(previous, next)) return
    previous = next
    options.onStatusChange(next)
  }
}

const spellcheckCompartment = new Compartment()
const tabSizeCompartment = new Compartment()

function spellcheckAttr(on: boolean) {
  return EditorView.contentAttributes.of({ spellcheck: on ? "true" : "false" })
}

export function setEditorSpellcheck(view: EditorView, on: boolean): void {
  view.dispatch({ effects: spellcheckCompartment.reconfigure(spellcheckAttr(on)) })
}

export function setEditorTabSize(view: EditorView, tabSize: number): void {
  view.dispatch({ effects: tabSizeCompartment.reconfigure(EditorState.tabSize.of(tabSize)) })
}

export function setEditorAutoPair(view: EditorView, options: AutoPairOptions): void {
  view.dispatch({ effects: setAutoPair(options) })
}

export function setEditorMarkdownSyntax(view: EditorView, options: MarkdownSyntaxOptions): void {
  if (sameMarkdownSyntax(view.state.facet(markdownSyntaxFacet), options)) return
  view.dispatch({ effects: setMarkdownSyntax(options) })
}

export function setEditorImageAlign(view: EditorView, align: ImageAlignDefault): void {
  if (view.state instanceof EditorState) setImageAlignDefault(view, align)
}

export interface EditorSettingsUpdate {
  readonly spellcheck?: boolean
  readonly autoPair?: AutoPairOptions
  readonly markdownSyntax?: MarkdownSyntaxOptions
  readonly tabSize?: number
  readonly imageAlign?: ImageAlignDefault
}

export function applyEditorSettings(
  view: EditorView,
  update: EditorSettingsUpdate,
): void {
  const effects: StateEffect<unknown>[] = []
  if (update.spellcheck !== undefined) {
    effects.push(spellcheckCompartment.reconfigure(spellcheckAttr(update.spellcheck)))
  }
  if (update.autoPair !== undefined) {
    effects.push(setAutoPair(update.autoPair))
  }
  if (
    update.markdownSyntax !== undefined
    && !sameMarkdownSyntax(view.state.facet(markdownSyntaxFacet), update.markdownSyntax)
  ) {
    effects.push(setMarkdownSyntax(update.markdownSyntax))
  }
  if (update.tabSize !== undefined) {
    effects.push(tabSizeCompartment.reconfigure(EditorState.tabSize.of(update.tabSize)))
  }
  if (effects.length > 0) view.dispatch({ effects })
  if (update.imageAlign !== undefined) {
    setEditorImageAlign(view, update.imageAlign)
  }
}

const CONTENT_INLINE_PAD_PX = 24

function createEditorState(options: CreateEditorOptions, reportStatus: (view: EditorView) => void): EditorState {
  const docText = typeof options.doc === "string" ? Text.of(options.doc.split(/\r\n?|\n/)) : options.doc
  return EditorState.create({
    doc: docText,
    ...(options.initialPosition ? { selection: resolveReadingSelection(docText, options.initialPosition) } : {}),
    extensions: [
      documentImageContextField.init(() =>
        toDocumentImageContext(options.getDocPath(), options.getAssetToken?.()),
      ),
      EditorView.lineWrapping,
      spellcheckCompartment.of(spellcheckAttr(options.spellcheck === true)),
      tabSizeCompartment.of(options.tabSize ? EditorState.tabSize.of(options.tabSize) : []),
      options.readOnly ? EditorState.readOnly.of(true) : [],
      history(),
      tightSelection(),
      dropCursor(),
      highlightActiveLine(),
      keymap.of([...defaultKeymap, ...historyKeymap]),
      ...(isMacOS()
        ? [Prec.high(keymap.of([
            { key: "Mod-ArrowLeft", run: homeToContentStart(false) },
            { key: "Shift-Mod-ArrowLeft", run: homeToContentStart(true) },
          ]))]
        : []),
      pasteBookmarkExtension,
      searchHighlightExtension,
      clipboardCopyExtension(),
      clipboardPasteExtension({
        getTabId: options.getTabId ?? (() => options.tabId),
        getDocPath: options.getDocPath,
        getDocumentId: options.getDocumentId,
        onError: options.onError,
        onNotice: options.onNotice ?? options.onError,
        onConvertingChange: options.onConvertingChange ?? (() => {}),
      }),
      keymap.of([{
        key: "Mod-Shift-v",
        run: view => {
          void pastePlainText(view, {
            getTabId: options.getTabId ?? (() => options.tabId),
            getDocumentId: options.getDocumentId,
            getDocPath: options.getDocPath,
            onError: options.onError,
          })
          return true
        },
      }]),
      imagePasteHandler({
        getTabId: options.getTabId ?? (() => options.tabId),
        getDocPath: options.getDocPath,
        getDocumentId: options.getDocumentId,
        onError: options.onError,
      }),
      editorExtensions({
        resolveImageSrc: makeImageResolver(
          options.getDocPath,
          convertFileSrc,
          options.getAssetToken,
          options.onAssetImageError ? () => options.onAssetImageError?.(null) : undefined,
        ),
        imageBrokenLabel: (src: string) => t("image.broken", { src }),
        imageAlignDefault: options.imageAlign ?? "left",
        imageMenuLabels: () => ({
          ariaLabel: t("imageMenu.aria"),
          width25: "25%",
          width50: "50%",
          width75: "75%",
          width100: "100%",
          originalSize: t("imageMenu.originalSize"),
          alignLeft: t("imageMenu.alignLeft"),
          alignCenter: t("imageMenu.alignCenter"),
          alignRight: t("imageMenu.alignRight"),
          viewSource: t("imageMenu.viewSource"),
        }),
        mermaidLabels: () => ({
          empty: t("mermaid.empty"),
          loading: t("mermaid.loading"),
          errorTitle: t("mermaid.errorTitle"),
          errorDetails: t("mermaid.errorDetails"),
          editSource: t("mermaid.editSource"),
          expand: t("mermaid.expand"),
          copySource: t("mermaid.copySource"),
          copiedSource: t("mermaid.copiedSource"),
          viewSource: t("mermaid.viewSource"),
          errorLine: (line: number, column?: number) => (
            column !== undefined
              ? t("mermaid.errorLineColumn", { line, column })
              : t("mermaid.errorLine", { line })
          ),
        }),
        tableLabels: () => ({
          ariaLabel: t("table.menu.aria"),
          insertRowAbove: t("table.menu.insertRowAbove"),
          insertRowBelow: t("table.menu.insertRowBelow"),
          insertColumnLeft: t("table.menu.insertColumnLeft"),
          insertColumnRight: t("table.menu.insertColumnRight"),
          alignment: t("table.menu.alignment"),
          alignLeft: t("table.menu.alignLeft"),
          alignCenter: t("table.menu.alignCenter"),
          alignRight: t("table.menu.alignRight"),
          deleteRow: t("table.menu.deleteRow"),
          deleteColumn: t("table.menu.deleteColumn"),
          deleteTable: t("table.menu.deleteTable"),
          clearCell: t("table.menu.clearCell"),
          viewSource: t("table.menu.viewSource"),
          exitSource: t("table.menu.exitSource"),
        }),
        defaultLivePreview: options.defaultLivePreview,
        autoPair: options.autoPair,
        markdownSyntax: options.markdownSyntax,
        performancePolicy: options.performancePolicy,
        onInspectMedia: options.onInspectMedia,
      }),
      assetImageErrorExtension(options.getDocPath, options.onAssetImageError),
      editorLinksExtension({
        onOpenMarkdownHref: options.onOpenMarkdownHref,
        onOpenExternalHref: options.onOpenExternalHref,
        getDocumentIndexSnapshot: options.getDocumentIndexSnapshot,
        mapDocumentIndexPosition: options.mapDocumentIndexPosition,
      }),
      typewriterExtension(),
      ViewPlugin.define(view => ({
        destroy() {
          cancelEditorReadingScroll(view)
        },
      })),
      EditorView.updateListener.of((update) => {
        if (update.docChanged || update.selectionSet || update.transactions.some(tr => tr.scrollIntoView)) {
          cancelEditorReadingScroll(update.view)
        }
        reportEditorUpdate(options, update)
        const modeChanged = reportModeChange(options, update)
        if (update.docChanged || update.selectionSet || modeChanged) {
          reportStatus(update.view)
        }
      }),
      EditorView.theme({
        "&": { height: "100%", fontSize: "15px" },
        "& > .cm-scroller": { overflow: "auto", lineHeight: "1.7" },
        "& > .cm-scroller > .cm-content": {
          padding: `16px ${CONTENT_INLINE_PAD_PX}px max(16px, 50vh)`,
          maxWidth: `min(100%, calc(var(--omd-content-width, ${CONTENT_MEASURE}) + ${CONTENT_INLINE_PAD_PX * 2}px))`,
          margin: "0 auto",
        },
      }),
    ],
  })
}

function readingScrollEffect(doc: Text, position: ReadingPosition | null | undefined) {
  if (!position || (position.topLine <= 1 && position.topOffsetPx <= 0)) return undefined
  return EditorView.scrollIntoView(resolveReadingScrollAnchorPos(doc, position), { y: "start", yMargin: 0 })
}

export function createEditor(parent: HTMLElement, options: CreateEditorOptions): EditorView {
  const reportStatus = createStatusReporter(options)
  const state = createEditorState(options, reportStatus)
  const scrollTo = readingScrollEffect(state.doc, options.initialPosition)
  const view = new EditorView({ state, parent, ...(scrollTo ? { scrollTo } : {}) })
  if (options.initialPosition) scheduleEditorReadingScroll(view, options.initialPosition)
  reportStatus(view)
  return view
}

export type { EditorStatus }

const NO_STATUS: EditorStatus = { cursor: "1:1", head: 0, mode: "live" }

export function editorStatus(view: EditorView | null): EditorStatus {
  if (!view) return NO_STATUS
  try {
    const head = view.state.selection.main.head
    const line = view.state.doc.lineAt(head)
    return {
      cursor: `${line.number}:${head - line.from + 1}`,
      head,
      mode: view.state.field(isLivePreview) ? "live" : "source",
    }
  } catch {
    return NO_STATUS
  }
}

export function resetEditorDocument(view: EditorView, options: CreateEditorOptions): void {
  clearEditorLinkState(view)
  const reportStatus = createStatusReporter(options)
  const state = createEditorState(options, reportStatus)
  view.setState(state)
  reportStatus(view)
  if (options.initialPosition) {
    const scrollEffect = readingScrollEffect(state.doc, options.initialPosition)
    if (scrollEffect) view.dispatch({ effects: scrollEffect })
    scheduleEditorReadingScroll(view, options.initialPosition)
    return
  }
  cancelEditorReadingScroll(view)
  if (view.scrollDOM) view.scrollDOM.scrollTop = 0
}
