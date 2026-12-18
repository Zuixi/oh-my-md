import { EditorView, ViewPlugin } from "@codemirror/view"
import { Facet, type Extension } from "@codemirror/state"
import {
  classifyLink,
  findAnchorPosition,
  findFootnoteDefinitionPosition,
  footnoteAt,
  footnoteDefinitionPosition,
  headingPositionForAnchor,
  headingSlug,
  linkAt,
  type DocumentIndexSnapshot,
} from "@omd/engine"
import { isMacOS } from "./platform"
import { t } from "./i18n"

/** Maximum pointer movement between mousedown and mouseup that still counts as a link click. */
export const LINK_CLICK_DRAG_THRESHOLD_PX = 4

/** Bounded window during which the browser-synthesized `click` trailing a `mousedown -> mouseup` gesture is suppressed. */
const CLICK_SUPPRESSION_WINDOW_MS = 50

export interface EditorLinksOptions {
  readonly onOpenMarkdownHref?: (href: string) => void
  readonly onOpenExternalHref?: (href: string) => void
  readonly getDocumentIndexSnapshot?: () => DocumentIndexSnapshot | null
  readonly mapDocumentIndexPosition?: (pos: number) => number | null
}

const markdownHrefHandler = Facet.define<(href: string) => void>()
const externalHrefHandler = Facet.define<(href: string) => void>()
const documentIndexSnapshotProvider = Facet.define<() => DocumentIndexSnapshot | null>()
const documentIndexPositionMapper = Facet.define<(pos: number) => number | null>()

const lastFootnoteJump = new WeakMap<EditorView, { id: string; from: number }>()
const activePressCleanups = new WeakMap<EditorView, () => void>()
const suppressedClicksUntil = new WeakMap<EditorView, number>()

interface ResolvedIndexLookup {
  readonly snapshot: DocumentIndexSnapshot
  readonly mapPos: (pos: number) => number | null
}

type ResolvedLinkTarget =
  | { readonly kind: "footnote"; readonly pos: number; readonly insideBlock: boolean }
  | { readonly kind: "href"; readonly href: string; readonly insideBlock: boolean }

function isExactOpenLinkModifier(event: {
  readonly metaKey: boolean
  readonly ctrlKey: boolean
  readonly shiftKey: boolean
  readonly altKey: boolean
}): boolean {
  if (event.shiftKey || event.altKey) return false
  return isMacOS() ? (event.metaKey && !event.ctrlKey) : (event.ctrlKey && !event.metaKey)
}

function isNoModifier(event: {
  readonly metaKey: boolean
  readonly ctrlKey: boolean
  readonly shiftKey: boolean
  readonly altKey: boolean
}): boolean {
  return !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey
}

function eventTargetElement(target: EventTarget | null): Element | null {
  if (target instanceof Element) return target
  if (target instanceof Node) return target.parentElement
  return null
}

function resolveEventPos(view: EditorView, event: MouseEvent, fallbackEl: Element): number | null {
  const atCoords = view.posAtCoords({ x: event.clientX, y: event.clientY }, false)
  if (atCoords !== null) return atCoords
  if (!view.contentDOM.contains(fallbackEl)) return null
  try {
    return view.posAtDOM(fallbackEl)
  } catch {
    return null
  }
}

function resolveAstPosAtCoords(
  view: EditorView,
  x: number,
  y: number,
  targetEl: Element | null,
): number | null {
  if (targetEl && (!view.contentDOM.contains(targetEl) || targetEl.closest(".omd-block"))) {
    return null
  }
  const rawPos = view.posAtCoords({ x, y }, false)
  if (rawPos === null) return null
  const doc = view.state.doc
  if (rawPos < 0 || rawPos > doc.length) return null
  const line = doc.lineAt(rawPos)
  if (line.from === line.to) return null

  const candidates: number[] = []
  if (rawPos < line.to) candidates.push(rawPos)
  if (rawPos > line.from) candidates.push(rawPos - 1)

  let sawMeasuredRect = false
  for (const candidate of candidates) {
    const rect = view.coordsForChar(candidate)
    if (!rect || (rect.right <= rect.left && rect.bottom <= rect.top)) continue
    sawMeasuredRect = true
    if (
      x >= rect.left - 1
      && x <= rect.right + 1
      && y >= rect.top - 1
      && y <= rect.bottom + 1
    ) {
      return candidate
    }
  }
  if (sawMeasuredRect) return null
  const contentRect = view.contentDOM.getBoundingClientRect()
  if (contentRect.width > 0 && contentRect.height > 0) return null
  return rawPos < line.to ? rawPos : null
}

function isAstInteractiveAtCoords(
  view: EditorView,
  x: number,
  y: number,
  targetEl: Element | null,
): boolean {
  const pos = resolveAstPosAtCoords(view, x, y, targetEl)
  if (pos === null) return false
  return Boolean(linkAt(view.state, pos) || footnoteAt(view.state, pos))
}

export function anchorHrefCandidates(rawAnchor: string): string[] {
  const base = rawAnchor.startsWith("#") ? rawAnchor : `#${rawAnchor}`
  if (base.length <= 1) return []
  const candidates = [base]
  if (base.includes("%")) {
    let decoded = base.slice(1)
    try {
      decoded = decodeURIComponent(decoded)
    } catch {
      decoded = decoded.replace(/%(?:[0-9A-Fa-f]{2})+/g, match => {
        try {
          return decodeURIComponent(match)
        } catch {
          return match
        }
      })
    }
    const decodedHref = `#${decoded}`
    if (!candidates.includes(decodedHref)) candidates.push(decodedHref)
    const slug = headingSlug(decoded)
    if (slug && !candidates.includes(`#${slug}`)) candidates.push(`#${slug}`)
  }
  return candidates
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

const WINDOWS_DRIVE_HREF_RE = /^[a-zA-Z]:[\\/]/
const NON_FILE_SCHEME_OR_PROTO_REL_RE = /^(?:[a-zA-Z][a-zA-Z0-9+.-]*:|\/\/)/

function resolveFootnotePos(view: EditorView, pos: number | null): number | null {
  if (pos === null) return null
  if (footnoteAt(view.state, pos)) return pos
  if (pos > 0 && footnoteAt(view.state, pos - 1)) return pos - 1
  return null
}

function resolveLinkTarget(view: EditorView, event: MouseEvent): ResolvedLinkTarget | null {
  if (event.button !== 0) return null
  const el = eventTargetElement(event.target)
  const insideBlock = Boolean(el?.closest(".omd-block"))
  const onFootnote = el?.closest(".omd-footnote, .omd-footnote-def") ?? null
  const onLink = el?.closest(".omd-link") ?? null

  if (onFootnote && isNoModifier(event)) {
    const fnPos = resolveFootnotePos(view, resolveEventPos(view, event, onFootnote))
    if (fnPos !== null) {
      return {
        kind: "footnote",
        pos: fnPos,
        insideBlock,
      }
    }
  }
  if (!isExactOpenLinkModifier(event)) return null

  const attrHref = onLink?.getAttribute("href")
  if (attrHref) {
    return {
      kind: "href",
      href: attrHref,
      insideBlock,
    }
  }
  if (onLink) {
    const pos = resolveEventPos(view, event, onLink)
    const hit = pos !== null
      ? (linkAt(view.state, pos) ?? (pos > 0 ? linkAt(view.state, pos - 1) : null))
      : null
    if (hit) {
      return {
        kind: "href",
        href: hit.href,
        insideBlock,
      }
    }
  }
  if (onFootnote) {
    const fnPos = resolveFootnotePos(view, resolveEventPos(view, event, onFootnote))
    if (fnPos !== null) {
      return {
        kind: "footnote",
        pos: fnPos,
        insideBlock,
      }
    }
  }
  if (insideBlock) return null

  const astPos = resolveAstPosAtCoords(view, event.clientX, event.clientY, el)
  if (astPos === null) return null
  const astLink = linkAt(view.state, astPos)
  if (astLink) {
    return {
      kind: "href",
      href: astLink.href,
      insideBlock: false,
    }
  }
  if (footnoteAt(view.state, astPos)) {
    return {
      kind: "footnote",
      pos: astPos,
      insideBlock: false,
    }
  }
  return null
}

function executeLinkTarget(view: EditorView, target: ResolvedLinkTarget): boolean {
  if (target.kind === "footnote") {
    return activateFootnote(view, target.pos)
  }
  const trimmed = target.href.trim()
  if (!trimmed) return true
  if (trimmed.startsWith("#")) {
    const candidates = anchorHrefCandidates(trimmed)
    const lookup = currentIndexLookup(view)
    let heading: number | null = null
    if (lookup) {
      for (const candidate of candidates) {
        const rawHeading = findAnchorPosition(lookup.snapshot, candidate)
        const mappedHeading = rawHeading !== null ? lookup.mapPos(rawHeading) : null
        if (mappedHeading !== null) {
          heading = mappedHeading
          break
        }
      }
    }
    if (heading === null) {
      for (const candidate of candidates) {
        heading = headingPositionForAnchor(view.state, candidate)
        if (heading !== null) break
      }
    }
    if (heading !== null) view.dispatch({ selection: { anchor: heading }, scrollIntoView: true })
    return true
  }
  const classified = classifyLink(trimmed)
  if (classified.kind === "external") {
    view.state.facet(externalHrefHandler)[0]?.(trimmed)
    return true
  }
  if (!WINDOWS_DRIVE_HREF_RE.test(trimmed) && NON_FILE_SCHEME_OR_PROTO_REL_RE.test(trimmed)) {
    return true
  }
  view.state.facet(markdownHrefHandler)[0]?.(trimmed)
  return true
}

function clearClickSuppression(view: EditorView): void {
  suppressedClicksUntil.delete(view)
}

function armClickSuppression(view: EditorView): void {
  suppressedClicksUntil.set(view, performance.now() + CLICK_SUPPRESSION_WINDOW_MS)
}

function consumeClickSuppression(view: EditorView): boolean {
  const until = suppressedClicksUntil.get(view)
  if (until === undefined) return false
  suppressedClicksUntil.delete(view)
  return performance.now() <= until
}

function handleLinkMouseDown(view: EditorView, event: MouseEvent): boolean {
  clearClickSuppression(view)
  const resolved = resolveLinkTarget(view, event)
  if (!resolved) return false

  // Prevent CodeMirror's mousedown selection handler (and BlockWidget table
  // cell activation when inside `.omd-block`) from placing a caret or unfolding
  // raw Markdown syntax before `mouseup` completes navigation.
  event.preventDefault()
  if (resolved.insideBlock) event.stopPropagation()
  activePressCleanups.get(view)?.()

  const startX = event.clientX
  const startY = event.clientY
  const attachLocalRoot = !view.dom.isConnected
  let finished = false

  const cleanup = () => {
    if (finished) return
    finished = true
    window.removeEventListener("mouseup", onMouseUp, true)
    window.removeEventListener("blur", onCancel)
    window.removeEventListener("contextmenu", onCancel, true)
    window.removeEventListener("pointercancel", onCancel, true)
    if (attachLocalRoot) {
      view.dom.removeEventListener("mouseup", onMouseUp, true)
      view.dom.removeEventListener("contextmenu", onCancel, true)
      view.dom.removeEventListener("pointercancel", onCancel, true)
    }
    if (activePressCleanups.get(view) === cleanup) {
      activePressCleanups.delete(view)
    }
  }

  const onCancel = () => {
    cleanup()
  }

  const onMouseUp = (upEvent: MouseEvent) => {
    if (upEvent.button !== 0) return
    cleanup()
    armClickSuppression(view)
    const dx = upEvent.clientX - startX
    const dy = upEvent.clientY - startY
    if (dx * dx + dy * dy <= LINK_CLICK_DRAG_THRESHOLD_PX * LINK_CLICK_DRAG_THRESHOLD_PX) {
      executeLinkTarget(view, resolved)
    }
  }

  activePressCleanups.set(view, cleanup)
  window.addEventListener("mouseup", onMouseUp, true)
  window.addEventListener("blur", onCancel)
  window.addEventListener("contextmenu", onCancel, true)
  window.addEventListener("pointercancel", onCancel, true)
  if (attachLocalRoot) {
    view.dom.addEventListener("mouseup", onMouseUp, true)
    view.dom.addEventListener("contextmenu", onCancel, true)
    view.dom.addEventListener("pointercancel", onCancel, true)
  }
  return true
}

/**
 * Direct click activation entry point (preserved for programmatic/unit-test
 * `click` callers; clicks already handled by a `mousedown -> mouseup` gesture
 * are consumed without double-firing).
 */
export function activateLink(view: EditorView, event: MouseEvent): boolean {
  if (consumeClickSuppression(view)) {
    event.preventDefault()
    return true
  }
  const resolved = resolveLinkTarget(view, event)
  if (!resolved) return false
  event.preventDefault()
  return executeLinkTarget(view, resolved)
}

export function clearEditorLinkState(view: EditorView): void {
  lastFootnoteJump.delete(view)
  activePressCleanups.get(view)?.()
  clearClickSuppression(view)
}

interface HoveredLinkHost {
  readonly isHidden: () => boolean
  readonly setModActive: (next: boolean) => void
  readonly clearHover: () => void
}

let hoveredHost: HoveredLinkHost | null = null
let windowListenersAttached = false

function onGlobalKeyDown(event: KeyboardEvent): void {
  if (!hoveredHost || hoveredHost.isHidden()) return
  const expectedKey = isMacOS() ? "Meta" : "Control"
  const singleModifierKey =
    event.key === expectedKey
    && !event.shiftKey
    && !event.altKey
    && (isMacOS() ? !event.ctrlKey : !event.metaKey)
  hoveredHost.setModActive(isExactOpenLinkModifier(event) || singleModifierKey)
}

function onGlobalKeyUp(event: KeyboardEvent): void {
  if (!hoveredHost) return
  const expectedKey = isMacOS() ? "Meta" : "Control"
  const next = event.key === expectedKey ? false : isExactOpenLinkModifier(event)
  hoveredHost.setModActive(next)
}

function onGlobalWindowBlur(): void {
  if (!hoveredHost) return
  hoveredHost.setModActive(false)
  hoveredHost.clearHover()
}

function setHoveredLinkHost(next: HoveredLinkHost | null): void {
  if (hoveredHost === next) return
  if (hoveredHost) {
    hoveredHost.setModActive(false)
    hoveredHost.clearHover()
  }
  hoveredHost = next
  if (hoveredHost && !windowListenersAttached) {
    windowListenersAttached = true
    window.addEventListener("keydown", onGlobalKeyDown)
    window.addEventListener("keyup", onGlobalKeyUp)
    window.addEventListener("blur", onGlobalWindowBlur)
  } else if (!hoveredHost && windowListenersAttached) {
    windowListenersAttached = false
    window.removeEventListener("keydown", onGlobalKeyDown)
    window.removeEventListener("keyup", onGlobalKeyUp)
    window.removeEventListener("blur", onGlobalWindowBlur)
  }
}

const linkModifierPlugin = ViewPlugin.fromClass(class implements HoveredLinkHost {
  private modActive = false
  private hintShown = false
  private linkHover = false
  private lastPointer: {
    readonly x: number
    readonly y: number
    readonly target: Element | null
  } | null = null
  private readonly view: EditorView
  private readonly onMouseDownCapture: (event: MouseEvent) => void
  private readonly onClickCapture: (event: MouseEvent) => void
  private readonly onMouseMove: (event: MouseEvent) => void
  private readonly onMouseOver: (event: MouseEvent) => void
  private readonly onMouseLeave: () => void

  constructor(view: EditorView) {
    this.view = view

    this.onMouseDownCapture = event => {
      handleLinkMouseDown(this.view, event)
    }
    this.onClickCapture = event => {
      if (consumeClickSuppression(this.view)) {
        event.preventDefault()
        event.stopPropagation()
        return
      }
      const el = eventTargetElement(event.target)
      if (activateLink(this.view, event)) {
        if (el?.closest(".omd-block")) event.stopPropagation()
        return
      }
      // Prevent native `<a class="omd-link">` inside TableWidget, ComplexTableWidget,
      // or read-only HUGE documents from ever navigating the Tauri WebView on plain clicks.
      if (el?.closest("a.omd-link")) {
        event.preventDefault()
      }
    }
    this.onMouseMove = event => {
      if (this.isHidden()) return
      setHoveredLinkHost(this)
      this.lastPointer = {
        x: event.clientX,
        y: event.clientY,
        target: eventTargetElement(event.target),
      }
      const next = isExactOpenLinkModifier(event)
      if (next !== this.modActive) {
        this.setModActive(next)
        return
      }
      this.updateHoverFromPointer()
    }
    this.onMouseOver = event => {
      if (this.isHidden()) return
      setHoveredLinkHost(this)
      this.lastPointer = {
        x: event.clientX,
        y: event.clientY,
        target: eventTargetElement(event.target),
      }
      const next = isExactOpenLinkModifier(event)
      if (next !== this.modActive) {
        this.setModActive(next)
        return
      }
      this.updateHoverFromPointer()
    }
    this.onMouseLeave = () => {
      this.lastPointer = null
      if (hoveredHost === this) setHoveredLinkHost(null)
      else {
        this.setModActive(false)
        this.clearHover()
      }
    }

    view.dom.addEventListener("mousedown", this.onMouseDownCapture, true)
    view.dom.addEventListener("click", this.onClickCapture, true)
    view.dom.addEventListener("mousemove", this.onMouseMove)
    view.dom.addEventListener("mouseover", this.onMouseOver)
    view.dom.addEventListener("mouseleave", this.onMouseLeave)
  }

  isHidden(): boolean {
    const host = this.view.dom.closest(".editor-host")
    return host instanceof HTMLElement ? host.hidden : false
  }

  private hostElement(): HTMLElement {
    const host = this.view.dom.closest(".editor-host")
    return host instanceof HTMLElement ? host : this.view.dom
  }

  private setLinkHover(next: boolean): void {
    if (this.linkHover === next) return
    this.linkHover = next
    const host = this.view.dom.closest(".editor-host")
    if (next) {
      ;(host ?? this.view.dom).setAttribute("data-omd-link-hover", "true")
      return
    }
    this.view.dom.removeAttribute("data-omd-link-hover")
    host?.removeAttribute("data-omd-link-hover")
  }

  private updateHoverFromPointer(): void {
    const pointer = this.lastPointer
    if (!pointer) {
      this.setLinkHover(false)
      this.syncHoverHint(false)
      return
    }
    const onDomLink = Boolean(pointer.target?.closest(".omd-link"))
    const onAstTarget = !onDomLink && this.modActive
      && isAstInteractiveAtCoords(this.view, pointer.x, pointer.y, pointer.target)
    const hovering = onDomLink || onAstTarget
    this.setLinkHover(hovering)
    this.syncHoverHint(hovering)
  }

  clearHover(): void {
    this.lastPointer = null
    this.setLinkHover(false)
    this.syncHoverHint(false)
  }

  /**
   * Place the open-link `title` tooltip on the outer host (`view.dom` /
   * `.editor-host`) rather than mutating `.omd-link` spans inside
   * `view.contentDOM`, so hovering links never triggers CodeMirror's
   * `DOMObserver` attribute mutation records.
   */
  syncHoverHint(onLink: boolean): void {
    const target = this.hostElement()
    if (!onLink) {
      if (!this.hintShown) return
      this.hintShown = false
      if (target.getAttribute("data-omd-link-hint") === "true") {
        target.removeAttribute("title")
        target.removeAttribute("data-omd-link-hint")
      }
      return
    }
    if (!target.getAttribute("title") || target.getAttribute("data-omd-link-hint") === "true") {
      const shortcut = isMacOS() ? "⌘" : "Ctrl"
      target.setAttribute("title", t("editor.link.openHint", { shortcut }))
      target.setAttribute("data-omd-link-hint", "true")
      this.hintShown = true
    }
  }

  setModActive(next: boolean): void {
    if (this.modActive === next) return
    this.modActive = next
    const host = this.view.dom.closest(".editor-host")
    if (next) {
      ;(host ?? this.view.dom).setAttribute("data-omd-link-mod", "true")
    } else {
      this.view.dom.removeAttribute("data-omd-link-mod")
      host?.removeAttribute("data-omd-link-mod")
    }
    this.updateHoverFromPointer()
  }

  destroy(): void {
    clearEditorLinkState(this.view)
    this.lastPointer = null
    if (hoveredHost === this) setHoveredLinkHost(null)
    else {
      this.setModActive(false)
      this.clearHover()
    }
    this.view.dom.removeEventListener("mousedown", this.onMouseDownCapture, true)
    this.view.dom.removeEventListener("click", this.onClickCapture, true)
    this.view.dom.removeEventListener("mousemove", this.onMouseMove)
    this.view.dom.removeEventListener("mouseover", this.onMouseOver)
    this.view.dom.removeEventListener("mouseleave", this.onMouseLeave)
  }
})

export function editorLinksExtension(options: EditorLinksOptions): Extension {
  return [
    options.onOpenMarkdownHref ? markdownHrefHandler.of(options.onOpenMarkdownHref) : [],
    options.onOpenExternalHref ? externalHrefHandler.of(options.onOpenExternalHref) : [],
    options.getDocumentIndexSnapshot
      ? documentIndexSnapshotProvider.of(options.getDocumentIndexSnapshot)
      : [],
    options.mapDocumentIndexPosition
      ? documentIndexPositionMapper.of(options.mapDocumentIndexPosition)
      : [],
    linkModifierPlugin,
  ]
}
