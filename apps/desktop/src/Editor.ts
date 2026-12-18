import { EditorView, ViewPlugin, keymap, dropCursor, highlightActiveLine, type ViewUpdate } from "@codemirror/view"
import { Compartment, EditorState, Facet, Prec, StateEffect, StateField, type ChangeDesc, type ChangeSet, type Text } from "@codemirror/state"
import { history, defaultKeymap, historyKeymap } from "@codemirror/commands"
import {
  classifyLink,
  editorExtensions,
  findAnchorPosition,
  findFootnoteDefinitionPosition,
  footnoteAt,
  footnoteDefinitionPosition,
  headingPositionForAnchor,
  homeToContentStart,
  getPendingOrderedListNormalization,
  isLivePreview,
  linkAt,
  setAutoPair,
  setImageResolver,
  type AutoPairOptions,
  type DocumentIndexSnapshot,
  type EditorPerformancePolicy,
  type MediaInspectHandler,
  type OrderedListNormalizationNotice,
} from "@omd/engine"
import { imagePasteHandler } from "./imagePaste"
import { clipboardPasteExtension } from "./clipboardPaste"
import { clipboardCopyExtension } from "./clipboardCopy"
import { pasteBookmarkExtension } from "./pasteBookmark"
import { searchHighlightExtension } from "./searchHighlight"
import { pastePlainText } from "./pastePlainText"
import { typewriterExtension } from "./typewriter"
import { tightSelection } from "./tightSelection"
import { isMacOS } from "./platform"
import { CONTENT_MAX_WIDTH } from "./constants"
import { sameEditorStatus, type EditorStatus } from "./editorStatus"
import { comparablePath, formatOmdAssetQuery, isPassthroughAssetUrl } from "./workspace"
import { t } from "./i18n"
import { convertFileSrc } from "@tauri-apps/api/core"

/**
 * One editor update reported to the host, stamped with the identity the editor was built for.
 * A reset or a reopen creates a new binding, so a stale callback can be recognized instead of
 * writing into whatever document happens to be active when it arrives.
 */
export interface EditorDocumentUpdate {
  readonly tabId: number
  readonly documentId: number
  // Spec 05a: omit full `doc` string — flattening the rope per keystroke is
  // O(doc); App pulls `view.state.doc` on the materializer cadence instead.
  readonly docChanged: boolean
  /** `changes` (ChangeDesc) maps outline offsets in O(1); `changeSet` (ChangeSet) serializes JSON deltas to the index Worker. */
  readonly changes?: ChangeDesc
  readonly changeSet?: ChangeSet
  readonly pendingNormalization: OrderedListNormalizationNotice | null
}

export interface CreateEditorOptions {
  /**
   * Task 10：doc 直接收 Text（LARGE 档流式打开的 chunk 组装产物）时，
   * EditorState.create 跳过对整串的 regex 切行；字符串路径（常规读盘、会话恢复
   * 等无 docText 的调用方）行为不变。
   */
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
  /** Markdown-aware auto pairing toggles (engine-owned; hot-swapped per view). */
  autoPair?: AutoPairOptions
  /** Spec 05b HUGE 档：只读（仍挂 Markdown 语言与实时预览，渐进渲染兜底大文档）。 */
  readOnly?: boolean
  /** Construct already in Source (no live decorations at create time). */
  defaultLivePreview?: boolean
  /** Notified when the live/source mode flips, so the host can mirror it. */
  onModeChange?: (isLive: boolean) => void
  /** Notified on every update with a lightweight cursor/mode snapshot. */
  onStatusChange?: (status: EditorStatus) => void
  /** Per-editor performance policy (`null` or omitted falls back to legacy globals). */
  performancePolicy?: EditorPerformancePolicy | null
  experimentalTableDirectEdit?: boolean
  /** Invoked when the user clicks a rendered image or Mermaid diagram to inspect/zoom. */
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

const markdownHrefHandler = Facet.define<(href: string) => void>()
const externalHrefHandler = Facet.define<(href: string) => void>()
const documentIndexSnapshotProvider = Facet.define<() => DocumentIndexSnapshot | null>()
const documentIndexPositionMapper = Facet.define<(pos: number) => number | null>()
const lastFootnoteJump = new WeakMap<EditorView, { id: string; from: number }>()

interface ResolvedIndexLookup {
  readonly snapshot: DocumentIndexSnapshot
  readonly mapPos: (pos: number) => number | null
}

function currentIndexLookup(view: EditorView): ResolvedIndexLookup | null {
  const provider = view.state.facet(documentIndexSnapshotProvider)[0]
  const snapshot = provider ? provider() : null
  if (!snapshot) return null
  if (snapshot.docLength === view.state.doc.length) {
    return { snapshot, mapPos: pos => pos }
  }
  const mapper = view.state.facet(documentIndexPositionMapper)[0]
  if (!mapper) return null
  return {
    snapshot,
    mapPos: pos => {
      const mapped = mapper(pos)
      if (mapped === null) return null
      return Math.max(0, Math.min(mapped, view.state.doc.length))
    },
  }
}

function activateFootnote(view: EditorView, pos: number): boolean {
  const fn = footnoteAt(view.state, pos)
  if (!fn) return false
  if (fn.kind === "reference") {
    const lookup = currentIndexLookup(view)
    const rawDest = lookup ? findFootnoteDefinitionPosition(lookup.snapshot, fn.id) : null
    const mappedDest = lookup && rawDest !== null ? lookup.mapPos(rawDest) : null
    const dest = mappedDest ?? footnoteDefinitionPosition(view.state, fn.id)
    if (dest === null) return true
    lastFootnoteJump.set(view, { id: fn.id, from: fn.from })
    view.dispatch({ selection: { anchor: dest }, scrollIntoView: true })
    return true
  }
  const last = lastFootnoteJump.get(view)
  if (last && last.id.toLowerCase() === fn.id.toLowerCase()) {
    view.dispatch({ selection: { anchor: last.from }, scrollIntoView: true })
    lastFootnoteJump.delete(view)
  }
  return true
}

export function activateLink(view: EditorView, event: MouseEvent): boolean {
  if (event.button !== 0) return false
  const el = event.target instanceof Element ? event.target : null
  const onFootnote = el?.closest(".omd-footnote, .omd-footnote-def")
  const onLink = el?.closest(".omd-link")
  if (!onFootnote && !onLink) return false
  // Typora 语义（support.typora.io/Links）：普通左键=编辑（光标由 CM 原生
  // mousedown 放置，引擎 cursorInside 展开被点击的链接）；只有打开意图的
  // 修饰键点击才导航。macOS 的 Ctrl+Click 是右键（合成上下文菜单），打开
  // 意图在 darwin 上只认 ⌘；Windows/Linux 认 Ctrl。
  const openIntent = isMacOS() ? event.metaKey : event.ctrlKey
  const pos = view.posAtCoords({ x: event.clientX, y: event.clientY })
  if (pos === null) return false

  if (onFootnote && activateFootnote(view, pos)) {
    event.preventDefault()
    return true
  }
  if (!onLink || !openIntent) return false

  const href = linkAt(view.state, pos)?.href ?? onLink.getAttribute("href")
  if (!href) return false

  event.preventDefault()
  if (href.startsWith("#")) {
    const lookup = currentIndexLookup(view)
    const rawHeading = lookup ? findAnchorPosition(lookup.snapshot, href) : null
    const mappedHeading = lookup && rawHeading !== null ? lookup.mapPos(rawHeading) : null
    const heading = lookup
      ? (mappedHeading ?? headingPositionForAnchor(view.state, href))
      : headingPositionForAnchor(view.state, href)
    if (heading !== null) view.dispatch({ selection: { anchor: heading }, scrollIntoView: true })
    return true
  }
  const classified = classifyLink(href)
  if (classified.kind === "external") {
    view.state.facet(externalHrefHandler)[0]?.(classified.href)
  } else if (classified.kind === "markdown") {
    view.state.facet(markdownHrefHandler)[0]?.(classified.href)
  }
  return true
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

/** Hot-applies the engine's auto pair toggles to a mounted view (settings modal). */
export function setEditorAutoPair(view: EditorView, options: AutoPairOptions): void {
  view.dispatch({ effects: setAutoPair(options) })
}

export interface EditorSettingsUpdate {
  readonly spellcheck?: boolean
  readonly autoPair?: AutoPairOptions
  readonly tabSize?: number
}

/**
 * Coalesces changed editor settings (`spellcheck`, `autoPair`, `tabSize`)
 * into a single CodeMirror reconfiguration transaction (`0` dispatches when empty).
 */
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
  if (update.tabSize !== undefined) {
    effects.push(tabSizeCompartment.reconfigure(EditorState.tabSize.of(update.tabSize)))
  }
  if (effects.length > 0) view.dispatch({ effects })
}

function createEditorState(
  options: CreateEditorOptions,
  reportStatus: (view: EditorView) => void,
): EditorState {
  return EditorState.create({
    doc: options.doc,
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
        defaultLivePreview: options.defaultLivePreview,
        autoPair: options.autoPair,
        performancePolicy: options.performancePolicy,
        experimentalTableDirectEdit: options.experimentalTableDirectEdit,
        onInspectMedia: options.onInspectMedia,
      }),
      options.onOpenMarkdownHref ? markdownHrefHandler.of(options.onOpenMarkdownHref) : [],
      options.onOpenExternalHref ? externalHrefHandler.of(options.onOpenExternalHref) : [],
      options.getDocumentIndexSnapshot
        ? documentIndexSnapshotProvider.of(options.getDocumentIndexSnapshot)
        : [],
      options.mapDocumentIndexPosition
        ? documentIndexPositionMapper.of(options.mapDocumentIndexPosition)
        : [],
      assetImageErrorExtension(options.getDocPath, options.onAssetImageError),
      typewriterExtension(),
      EditorView.domEventHandlers({
        click: (event, view) => activateLink(view, event),
      }),
      EditorView.updateListener.of((update) => {
        // Order matters: `reportEditorUpdate` forwards `update.changes` to debounced
        // consumers (outline) before `reportStatus` publishes the new `head`, so
        // current-section lookup compares against offsets in the same coordinate space.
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
          padding: "16px 24px max(16px, 50vh)",
          maxWidth: `var(--omd-content-width, ${CONTENT_MAX_WIDTH}px)`,
          margin: "0 auto",
        },
      }),
    ],
  })
}

export function createEditor(
  parent: HTMLElement,
  options: CreateEditorOptions,
): EditorView {
  const reportStatus = createStatusReporter(options)
  const view = new EditorView({
    state: createEditorState(options, reportStatus),
    parent,
  })
  reportStatus(view)
  return view
}

/** The status snapshot type lives in `editorStatus.ts` with its equality; re-exported
 * here because the editor is where hosts pick it up (`CreateEditorOptions.onStatusChange`). */
export type { EditorStatus }

const NO_STATUS: EditorStatus = { cursor: "1:1", head: 0, mode: "live" }

/** Chrome values read back from a view; test doubles are tolerated as "no status yet". */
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

export function resetEditorDocument(
  view: EditorView,
  options: CreateEditorOptions,
): void {
  lastFootnoteJump.delete(view)
  const reportStatus = createStatusReporter(options)
  view.setState(createEditorState(options, reportStatus))
  reportStatus(view)
}
