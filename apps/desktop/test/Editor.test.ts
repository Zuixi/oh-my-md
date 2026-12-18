import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { describe, expect, it, vi } from "vitest"
import { undo } from "@codemirror/commands"
import { EditorView, RectangleMarker } from "@codemirror/view"
import {
  acceptOrderedListNormalization,
  editorPerformancePolicy,
  getPendingOrderedListNormalization,
  isLivePreview,
  rejectOrderedListNormalization,
} from "@omd/engine"
import {
  createEditor,
  editorStatus,
  activateLink,
  makeImageResolver,
  resetEditorDocument,
  setEditorAutoPair,
  type CreateEditorOptions,
  type EditorDocumentUpdate,
} from "../src/Editor"
import { sanitizeSettings } from "../src/settings"
import { NUB_PX, tightSelectionMarkers } from "../src/tightSelection"
import { pastePlainText } from "../src/pastePlainText"
import { isMacOS } from "../src/platform"

/** 打开链接的意图修饰键：macOS ⌘，其它 Ctrl（macOS 的 Ctrl+Click 是右键）。 */
const openClickModifiers = (): MouseEventInit => (isMacOS() ? { metaKey: true } : { ctrlKey: true })

const TAB_ID = 7
const DOCUMENT_ID = 11

function editorOptions(
  onDocumentUpdate: (update: EditorDocumentUpdate) => void,
  doc = "alpha",
): CreateEditorOptions {
  return {
    doc,
    tabId: TAB_ID,
    documentId: DOCUMENT_ID,
    getDocPath: () => null,
    getDocumentId: () => DOCUMENT_ID,
    onDocumentUpdate,
    onError: vi.fn(),
  }
}

/** Lets the engine's queued preview-entry normalization reach the update listener. */
function tick(): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, 0))
}

/**
 * Drives the input handlers the way CodeMirror's DOM pipeline does: the first
 * handler returning true claims the keystroke and prevents the default insert.
 * Mirrors the engine's own `autoPairView.test.ts` adapter probe.
 */
function typeChar(view: EditorView, text: string): boolean {
  const main = view.state.selection.main
  const insert = () => { throw new Error("the default insert callback must not run") }
  return view.state.facet(EditorView.inputHandler).some(h => h(view, main.from, main.to, text, insert))
}

describe("desktop editor lifecycle", () => {
  it("reports bound identity and document changes", () => {
    const onDocumentUpdate = vi.fn()
    const view = createEditor(document.createElement("div"), {
      doc: "alpha", tabId: 7, documentId: 11,
      getDocPath: () => null, getDocumentId: () => 11,
      onDocumentUpdate, onError: vi.fn(),
    })
    view.dispatch({ changes: { from: 5, insert: "!" } })
    expect(onDocumentUpdate).toHaveBeenLastCalledWith(expect.objectContaining({
      tabId: 7, documentId: 11, docChanged: true,
    }))
    // Spec 05a：载荷不携带整文档字符串（每键 rope 展平是 O(doc) 应用层工作）。
    expect("doc" in onDocumentUpdate.mock.calls[0][0]).toBe(false)
    expect(view.state.doc.toString()).toBe("alpha!")
    view.destroy()
  })

  it("ignores selection-only updates when pending is unchanged", () => {
    const onDocumentUpdate = vi.fn()
    const view = createEditor(document.createElement("div"), editorOptions(onDocumentUpdate))
    view.dispatch({ selection: { anchor: 1 } })
    expect(onDocumentUpdate).not.toHaveBeenCalled()
    view.destroy()
  })

  it("reports pending-only state changes without docChanged", async () => {
    const onDocumentUpdate = vi.fn()
    const view = createEditor(
      document.createElement("div"),
      editorOptions(onDocumentUpdate, "1. a\n3. b"),
    )
    await tick()
    const notice = getPendingOrderedListNormalization(view.state)!
    const accepted = acceptOrderedListNormalization(view.state, notice.id)
    if (accepted.kind === "accepted") view.dispatch(accepted.transaction)
    expect(onDocumentUpdate).toHaveBeenLastCalledWith(expect.objectContaining({
      docChanged: false,
      pendingNormalization: null,
    }))
    view.destroy()
  })

  it("keeps reject out of history and preserves user undo", async () => {
    const view = createEditor(document.createElement("div"), editorOptions(vi.fn(), "1. a\n3. b"))
    await tick()
    const notice = getPendingOrderedListNormalization(view.state)!
    const result = rejectOrderedListNormalization(view.state, notice.id)
    if (result.kind === "reverted") view.dispatch(result.transaction)
    view.dispatch({ changes: { from: view.state.doc.length, insert: "\nbody" } })
    expect(undo(view)).toBe(true)
    expect(view.state.doc.toString()).toBe("1. a\n3. b")
    expect(undo(view)).toBe(false)
    view.destroy()
  })

  it("mounts with an initial per-editor performancePolicy when provided", () => {
    const view = createEditor(document.createElement("div"), {
      ...editorOptions(vi.fn(), "alpha"),
      performancePolicy: { windowLiveDecorations: true, blockRenderBudgetLines: 42 },
    })
    expect(editorPerformancePolicy(view.state)).toEqual({
      windowLiveDecorations: true,
      blockRenderBudgetLines: 42,
    })
    view.destroy()
  })

  it("creates a fresh history when a different document is loaded", () => {
    const view = createEditor(document.createElement("div"), {
      doc: "first",
      tabId: 1,
      documentId: 1,
      getDocPath: () => "/tmp/first.md",
      getDocumentId: () => 1,
      onDocumentUpdate: vi.fn(),
      onError: vi.fn(),
    })
    view.dispatch({ changes: { from: 5, insert: " changed" } })

    resetEditorDocument(view, {
      doc: "second",
      tabId: 1,
      documentId: 2,
      getDocPath: () => "/tmp/second.md",
      getDocumentId: () => 2,
      onDocumentUpdate: vi.fn(),
      onError: vi.fn(),
    })

    expect(view.state.doc.toString()).toBe("second")
    expect(undo(view)).toBe(false)
    expect(view.state.doc.toString()).toBe("second")
    view.destroy()
  })

  it("creates a source-mode view when defaultLivePreview is false", () => {
    const view = createEditor(
      document.createElement("div"),
      { ...editorOptions(vi.fn(), "# Title"), defaultLivePreview: false },
    )
    expect(editorStatus(view).mode).toBe("source")
    view.destroy()
  })

  it("reads cursor position and mode from a view", () => {
    const view = createEditor(
      document.createElement("div"),
      editorOptions(vi.fn(), "# Title\nbeta"),
    )
    view.dispatch({ selection: { anchor: 10 } })

    expect(editorStatus(view)).toEqual({ cursor: "2:3", head: 10, mode: "live" })
    view.destroy()
  })

  it("plain left-click on a link falls through to caret placement (no navigation)", () => {
    const onOpenMarkdownHref = vi.fn()
    const onOpenExternalHref = vi.fn()
    const view = createEditor(
      document.createElement("div"),
      { ...editorOptions(vi.fn(), "[n](https://example.com)"), onOpenMarkdownHref, onOpenExternalHref },
    )
    const link = view.dom.querySelector(".omd-link")
    expect(link).not.toBeNull()
    vi.spyOn(view, "posAtCoords").mockReturnValue(1)
    const event = new MouseEvent("click", { bubbles: true, button: 0 })
    Object.defineProperty(event, "target", { value: link })

    // Typora 语义：普通左键=编辑（光标落点由 CM 原生 mousedown 完成，引擎
    // cursorInside 展开被点击的链接）；只有 ⌘/Ctrl+左键才导航。
    expect(activateLink(view, event)).toBe(false)
    expect(onOpenExternalHref).not.toHaveBeenCalled()
    expect(onOpenMarkdownHref).not.toHaveBeenCalled()
    view.destroy()
  })

  it("follows same-document anchor links on an open-intent click", () => {
    const view = createEditor(
      document.createElement("div"),
      editorOptions(vi.fn(), "# Guide\n\n[Back](#guide)"),
    )
    const link = view.dom.querySelector(".omd-link")
    expect(link).not.toBeNull()
    vi.spyOn(view, "posAtCoords").mockReturnValue(10)
    const event = new MouseEvent("click", { bubbles: true, button: 0, ...openClickModifiers() })
    Object.defineProperty(event, "target", { value: link })

    expect(activateLink(view, event)).toBe(true)
    expect(view.state.selection.main.head).toBe(0)
    view.destroy()
  })

  it("opens local markdown hrefs through the host callback", () => {
    const onOpenMarkdownHref = vi.fn()
    const open = vi.spyOn(window, "open").mockReturnValue(null)
    const view = createEditor(
      document.createElement("div"),
      { ...editorOptions(vi.fn(), "[n](a.md)"), onOpenMarkdownHref },
    )
    const link = view.dom.querySelector(".omd-link")
    expect(link).not.toBeNull()
    vi.spyOn(view, "posAtCoords").mockReturnValue(1)
    const event = new MouseEvent("click", { bubbles: true, button: 0, ...openClickModifiers() })
    Object.defineProperty(event, "target", { value: link })

    expect(activateLink(view, event)).toBe(true)
    expect(onOpenMarkdownHref).toHaveBeenCalledWith("a.md")
    expect(open).not.toHaveBeenCalled()
    open.mockRestore()
    view.destroy()
  })

  it("opens an open-intent-clicked https link through the desktop host", () => {
    const onOpenMarkdownHref = vi.fn()
    const onOpenExternalHref = vi.fn()
    const open = vi.spyOn(window, "open").mockReturnValue(null)
    const options: CreateEditorOptions = {
      ...editorOptions(vi.fn(), "[n](https://example.com)"),
      onOpenMarkdownHref,
      onOpenExternalHref,
    }
    const view = createEditor(document.createElement("div"), options)
    const link = view.dom.querySelector(".omd-link")
    expect(link).not.toBeNull()
    vi.spyOn(view, "posAtCoords").mockReturnValue(1)
    const event = new MouseEvent("click", { bubbles: true, button: 0, ...openClickModifiers() })
    Object.defineProperty(event, "target", { value: link })

    expect(activateLink(view, event)).toBe(true)
    expect(onOpenExternalHref).toHaveBeenCalledWith("https://example.com")
    expect(onOpenMarkdownHref).not.toHaveBeenCalled()
    expect(open).not.toHaveBeenCalled()
    open.mockRestore()
    view.destroy()
  })

  it("routes an open-intent-clicked table-cell link through the desktop host", () => {
    const onOpenExternalHref = vi.fn()
    const view = createEditor(
      document.createElement("div"),
      { ...editorOptions(vi.fn()), onOpenExternalHref },
    )
    const link = document.createElement("a")
    link.className = "omd-link"
    link.href = "https://example.com"
    view.dom.appendChild(link)
    vi.spyOn(view, "posAtCoords").mockReturnValue(0)
    const event = new MouseEvent("click", { bubbles: true, button: 0, ...openClickModifiers() })
    Object.defineProperty(event, "target", { value: link })

    expect(activateLink(view, event)).toBe(true)
    expect(onOpenExternalHref).toHaveBeenCalledWith("https://example.com")
    view.destroy()
  })

  it("jumps from a footnote reference to its definition and back", () => {
    const doc = "Hi[^a]\n\n[^a]: note"
    const view = createEditor(document.createElement("div"), editorOptions(vi.fn(), doc))
    const mark = view.dom.querySelector(".omd-footnote") ?? document.createElement("span")
    mark.classList.add("omd-footnote")
    const clickAt = (pos: number) => {
      vi.spyOn(view, "posAtCoords").mockReturnValue(pos)
      const event = new MouseEvent("click", { bubbles: true, button: 0 })
      Object.defineProperty(event, "target", { value: mark })
      return activateLink(view, event)
    }

    expect(clickAt(doc.indexOf("[^a]"))).toBe(true)
    expect(view.state.selection.main.head).toBe(doc.indexOf("[^a]:"))
    expect(clickAt(doc.indexOf("[^a]:"))).toBe(true)
    expect(view.state.selection.main.head).toBe(doc.indexOf("[^a]"))
    view.destroy()
  })

  it("forgets the footnote jump after the document is reset", () => {
    const docA = "Hi[^a]\n\n[^a]: note"
    const docB = "Longer intro[^a]\n\n[^a]: other"
    const view = createEditor(document.createElement("div"), editorOptions(vi.fn(), docA))
    const mark = document.createElement("span")
    mark.classList.add("omd-footnote")
    const clickAt = (pos: number) => {
      vi.spyOn(view, "posAtCoords").mockReturnValue(pos)
      const event = new MouseEvent("click", { bubbles: true, button: 0 })
      Object.defineProperty(event, "target", { value: mark })
      return activateLink(view, event)
    }

    expect(clickAt(docA.indexOf("[^a]"))).toBe(true)
    resetEditorDocument(view, editorOptions(vi.fn(), docB))
    const before = view.state.selection.main.head
    expect(clickAt(docB.indexOf("[^a]:"))).toBe(true)
    expect(view.state.doc.toString()).toBe(docB)
    expect(view.state.selection.main.head).toBe(before)
    expect(view.state.selection.main.head).not.toBe(docA.indexOf("[^a]"))
    view.destroy()
  })

  it("binds markdown formatting shortcuts from the engine keymap", () => {
    const view = createEditor(
      document.createElement("div"),
      editorOptions(vi.fn(), "hello world"),
    )
    view.dispatch({ selection: { anchor: 6 } })
    // happy-dom reports a non-mac platform, so CodeMirror maps "Mod" to Ctrl
    // (on a real macOS webview the same bindings fire on ⌘).
    const bold = new KeyboardEvent("keydown", {
      key: "b", ctrlKey: true, bubbles: true, cancelable: true,
    })
    view.contentDOM.dispatchEvent(bold)
    expect(view.state.doc.toString()).toBe("hello **world**")

    const heading = new KeyboardEvent("keydown", {
      key: "2", ctrlKey: true, bubbles: true, cancelable: true,
    })
    view.contentDOM.dispatchEvent(heading)
    expect(view.state.doc.toString()).toBe("## hello **world**")
    view.destroy()
  })

  it("falls back to a neutral status without a view", () => {
    expect(editorStatus(null)).toEqual({ cursor: "1:1", head: 0, mode: "live" })
  })

  it("resolves a relative image via omdasset token and leaves untokenized paths unresolved", () => {
    const convert = vi.fn((path: string, protocol = "asset") => `${protocol}://${path}`)
    const resolveWithToken = makeImageResolver(() => "/notes/opened/document.md", convert, () => "0123456789abcdef0123456789abcdef")
    expect(resolveWithToken("assets/photo.png")).toBe("omdasset://0123456789abcdef0123456789abcdef?src=assets%2Fphoto.png")
    convert.mockClear()
    const resolveWithoutToken = makeImageResolver(() => "/notes/opened/document.md", convert, () => null)
    expect(resolveWithoutToken("assets/photo.png")).toBe("assets/photo.png")
    expect(convert).not.toHaveBeenCalled()
  })

  it("sets spellcheck on the content element", () => {
    const view = createEditor(
      document.createElement("div"),
      { ...editorOptions(vi.fn()), spellcheck: true },
    )
    expect(view.contentDOM.getAttribute("spellcheck")).toBe("true")
    view.destroy()
  })

  it("pairs through the engine handler and honors the autoPair option", () => {
    const view = createEditor(document.createElement("div"), {
      ...editorOptions(vi.fn(), ""),
      autoPair: { brackets: true, quotes: false, markdownSyntax: true },
    })

    expect(typeChar(view, "(")).toBe(true)
    expect(view.state.doc.toString()).toBe("()")
    // quotes off: the engine handler declines, so this probe would fall back to
    // CodeMirror's bare insert (the stub throws instead of writing the char).
    expect(typeChar(view, '"')).toBe(false)
    expect(view.state.doc.toString()).toBe("()")
    view.destroy()
  })

  it("reconfigures auto pair on a mounted view without a reopen", () => {
    const view = createEditor(document.createElement("div"), {
      ...editorOptions(vi.fn(), ""),
      autoPair: { brackets: true, quotes: false, markdownSyntax: true },
    })
    expect(typeChar(view, '"')).toBe(false)

    setEditorAutoPair(view, { brackets: true, quotes: true, markdownSyntax: true })

    expect(typeChar(view, '"')).toBe(true)
    expect(view.state.doc.toString()).toBe('""')
    view.destroy()
  })

  it("honors a changed autoPair when the document is reset", () => {
    const view = createEditor(document.createElement("div"), {
      ...editorOptions(vi.fn(), ""),
      autoPair: { brackets: true, quotes: false, markdownSyntax: true },
    })
    expect(typeChar(view, '"')).toBe(false)

    resetEditorDocument(view, {
      ...editorOptions(vi.fn(), "second"),
      autoPair: { brackets: false, quotes: true, markdownSyntax: true },
    })

    expect(view.state.doc.toString()).toBe("second")
    view.dispatch({ selection: { anchor: view.state.doc.length } })
    expect(typeChar(view, '"')).toBe(true)
    expect(view.state.doc.toString()).toBe('second""')
    expect(typeChar(view, "(")).toBe(false)
    view.destroy()
  })

  it("defaults the auto pair toggles on for settings saved before they existed", () => {
    expect(sanitizeSettings({}).autoPair).toEqual({
      brackets: true,
      quotes: true,
      markdownSyntax: true,
    })
  })

  it("configures line wrapping on the editor view", () => {
    const view = createEditor(
      document.createElement("div"),
      editorOptions(vi.fn(), "sample text"),
    )
    expect(view.lineWrapping).toBe(true)
    view.destroy()
  })

  it("sizes and pads .cm-content adaptively from content measure and inline padding", () => {
    const view = createEditor(document.createElement("div"), editorOptions(vi.fn(), "sample"))
    try {
      const css = [...document.head.querySelectorAll("style")].map(el => el.textContent ?? "").join("\n")
      const rule = css.match(/[^{}]*\.cm-scroller > \.cm-content\s*\{[^}]*\}/)?.[0] ?? ""
      expect(rule).toContain("padding: 16px 24px max(16px, 50vh)")
      expect(rule).toContain("margin: 0 auto")
      expect(rule).toContain("max-width: min(100%, calc(var(--omd-content-width, clamp(54em, 76%, 76em)) + 48px))")
    } finally { view.destroy() }
  })

  it("uses the selected editor font for inline and source-style code", () => {
    const styles = readFileSync(resolve(process.cwd(), "src/styles.css"), "utf8")
    for (const selector of [".omd-inline-code", ".omd-codeblock"]) {
      const escaped = selector.replace(".", "\\.")
      expect(styles).toMatch(new RegExp(
        `${escaped}[^}]*font-family\\s*:\\s*var\\(--omd-font-family,\\s*ui-monospace,\\s*monospace\\)`,
      ))
    }
  })

  it("keeps the active-line decoration for focus mode while painting no background of its own", () => {
    // Focus mode dims every line *except* `.cm-activeLine`, so the decoration
    // has to stay mounted even though nothing paints it. Deleting
    // highlightActiveLine() as dead weight would dim the whole document.
    const host = document.createElement("div")
    document.body.appendChild(host)
    const view = createEditor(host, editorOptions(vi.fn(), "alpha\nbeta"))
    expect(view.contentDOM.querySelector(".cm-activeLine")).not.toBeNull()
    view.destroy()
    host.remove()

    const styles = readFileSync(resolve(process.cwd(), "src/styles.css"), "utf8")
    expect(styles).toMatch(/html\[data-focus="on"\][^{]*:not\(\.cm-activeLine\)/)
    // CodeMirror's base theme ships `.cm-activeLine { background: #cceeff44 }`,
    // a blue that belongs to no palette here. The override has to out-specify
    // it (base theme is two classes deep and is injected after this sheet).
    const [, override] =
      /\.editor-host\s+\.cm-content\s+\.cm-activeLine\s*\{([^}]*)\}/.exec(styles) ?? []
    expect(override).toBeDefined()
    expect(override).toMatch(/background\s*:\s*(?:transparent|none)\s*;/)
  })

  it("draws selection through the vendored tight-selection extension, not stock drawSelection", async () => {
    // Stock drawSelection's marker entry point: it fires for every cursor
    // and selection draw, while the vendored layer never calls it.
    const forRange = vi.spyOn(RectangleMarker, "forRange")
    const view = createEditor(
      document.createElement("div"),
      editorOptions(vi.fn(), "alpha\nbeta"),
    )
    // The vendored extension mounts exactly one selection and one cursor
    // layer; re-adding stock drawSelection alongside would mount a second pair.
    expect(view.dom.querySelectorAll(".cm-layer.cm-selectionLayer")).toHaveLength(1)
    expect(view.dom.querySelectorAll(".cm-layer.cm-cursorLayer")).toHaveLength(1)

    // happy-dom has no layout engine, so the geometry path reads a stubbed
    // character grid (8px cells) instead of real coordinates.
    const CHAR_W = 8
    const LINE_H = 20
    const CONTENT_LEFT = 100
    const doc = view.state.doc
    vi.spyOn(view, "coordsAtPos").mockImplementation((pos, side = 1) => {
      const line = doc.lineAt(pos)
      const col = Math.min(pos - line.from, line.length)
      const top = (line.number - 1) * LINE_H
      const row = { top, bottom: top + LINE_H }
      if (side < 0 && col > 0) {
        const left = CONTENT_LEFT + (col - 1) * CHAR_W
        return { left, right: left + CHAR_W, ...row }
      }
      const left = CONTENT_LEFT + col * CHAR_W
      return { left, right: col < line.length ? left + CHAR_W : left, ...row }
    })
    // Wrapped-line resolution is not under test; null keeps whole-line blocks.
    vi.spyOn(view, "posAtCoords").mockReturnValue(null)
    const contentRect = () => new DOMRect(CONTENT_LEFT, 0, 600, 300)
    view.contentDOM.getBoundingClientRect = contentRect
    view.scrollDOM.getBoundingClientRect = contentRect
    // happy-dom reports "" for padding/text-indent styles, which parseInt
    // turns into NaN inside the geometry path; feed it parseable zeros.
    const realComputedStyle = window.getComputedStyle.bind(window)
    const computedStyle = vi.spyOn(window, "getComputedStyle").mockImplementation((elt, pseudo) => {
      const style = realComputedStyle(elt, pseudo)
      if (elt instanceof Element && elt.classList.contains("cm-line")) {
        return new Proxy(style, {
          get(target, prop) {
            return prop === "paddingLeft" || prop === "paddingRight" || prop === "textIndent"
              ? "0px"
              : Reflect.get(target, prop)
          },
        })
      }
      return style
    })

    view.dispatch({ selection: { anchor: 1, head: 10 } })

    const markers = tightSelectionMarkers(view)
    expect(markers).toHaveLength(2)
    // First line "lpha": the highlight stops at the line's text end plus
    // the nub, not at the content right edge (stock drawSelection would
    // run an open line end to the ~600px-wide content box edge).
    expect(markers[0].width).toBe(4 * CHAR_W + NUB_PX)
    // Last line "beta": from the content left edge to the selection end.
    expect(markers[1].width).toBe(4 * CHAR_W)

    // After the layers' measure pass runs, stock drawSelection's marker
    // entry point has still never fired — the assembled editor contains
    // only the vendored selection drawing.
    await new Promise(resolve => setTimeout(resolve, 100))
    expect(forRange).not.toHaveBeenCalled()
    forRange.mockRestore()
    computedStyle.mockRestore()
    view.destroy()
  })

  it("notifies the host when the live/source mode flips via the keymap", () => {
    const onModeChange = vi.fn()
    const view = createEditor(
      document.createElement("div"),
      { ...editorOptions(vi.fn()), onModeChange },
    )
    expect(view.state.field(isLivePreview)).toBe(true)
    view.dispatch({ changes: { from: 4, insert: "!" } })
    // Doc edits must not be reported as a mode flip.
    expect(onModeChange).not.toHaveBeenCalled()

    // happy-dom reports a non-mac platform, so "Mod-e" maps to Ctrl-E
    // (on a real macOS webview the same binding fires on ⌘E).
    const toggle = new KeyboardEvent("keydown", {
      key: "e", ctrlKey: true, bubbles: true, cancelable: true,
    })
    view.contentDOM.dispatchEvent(toggle)
    expect(onModeChange).toHaveBeenCalledWith(false)
    expect(editorStatus(view).mode).toBe("source")

    const toggleBack = new KeyboardEvent("keydown", {
      key: "e", ctrlKey: true, bubbles: true, cancelable: true,
    })
    view.contentDOM.dispatchEvent(toggleBack)
    expect(onModeChange).toHaveBeenCalledWith(true)
    expect(editorStatus(view).mode).toBe("live")
    view.destroy()
  })

  it("inserts the literal clipboard text, replacing the selection", async () => {
    const readText = vi.fn(() => Promise.resolve("**bold**"))
    Object.defineProperty(window.navigator, "clipboard", {
      value: { readText }, configurable: true,
    })
    const view = createEditor(
      document.createElement("div"),
      editorOptions(vi.fn(), "hello"),
    )
    view.dispatch({ selection: { anchor: 5 } })
    await pastePlainText(view, { getTabId: () => 1, getDocumentId: () => 1, getDocPath: () => "/tmp/test.md", onError: vi.fn() })
    expect(view.state.doc.toString()).toBe("hello**bold**")
    view.destroy()
  })

  it("reports cursor and mode without adding document text to update payloads", () => {
    const onDocumentUpdate = vi.fn()
    const onStatusChange = vi.fn()
    const view = createEditor(document.createElement("div"), {
      ...editorOptions(onDocumentUpdate, "# Title\nbody"),
      onStatusChange,
    })

    onStatusChange.mockClear()
    view.dispatch({ selection: { anchor: 9 } })

    expect(onDocumentUpdate).not.toHaveBeenCalled()
    expect(onStatusChange).toHaveBeenLastCalledWith({ cursor: "2:2", head: 9, mode: "live" })
    view.destroy()
  })

  it("deduplicates unchanged status snapshots", () => {
    const onStatusChange = vi.fn()
    const view = createEditor(document.createElement("div"), {
      ...editorOptions(vi.fn(), "body"),
      onStatusChange,
    })

    onStatusChange.mockClear()
    view.dispatch({ annotations: [] })
    expect(onStatusChange).not.toHaveBeenCalled()
    view.destroy()
  })

  it("does nothing when the clipboard is empty", async () => {
    const readText = vi.fn(() => Promise.resolve(""))
    Object.defineProperty(window.navigator, "clipboard", {
      value: { readText }, configurable: true,
    })
    const view = createEditor(
      document.createElement("div"),
      editorOptions(vi.fn(), "hello"),
    )
    await pastePlainText(view, { getTabId: () => 1, getDocumentId: () => 1, getDocPath: () => "/tmp/test.md", onError: vi.fn() })
    expect(view.state.doc.toString()).toBe("hello")
    expect(readText).toHaveBeenCalled()
    view.destroy()
  })
})

const MACOS_WEBKIT_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)"
const DEFAULT_USER_AGENT = window.navigator.userAgent

function setUserAgent(userAgent: string): void {
  Object.defineProperty(window.navigator, "userAgent", { value: userAgent, configurable: true })
}

interface PasteFlavors {
  readonly html?: string
  readonly text?: string
  readonly items?: readonly DataTransferItem[]
}

/** Dispatches a cancelable, bubbling `paste` with the given clipboard flavors. */
function firePaste(view: EditorView, flavors: PasteFlavors = {}): Event {
  const data: Record<string, string> = {
    "text/html": flavors.html ?? "",
    "text/plain": flavors.text ?? "",
  }
  const event = new Event("paste", { bubbles: true, cancelable: true })
  Object.defineProperty(event, "clipboardData", {
    value: { getData: (type: string) => data[type] ?? "", items: flavors.items ?? [] },
  })
  view.contentDOM.dispatchEvent(event)
  return event
}

/** Mounts the real assembled editor with the desktop-owned paste controller. */
function mountEditor(options: Partial<CreateEditorOptions> = {}) {
  const host = document.createElement("div")
  document.body.appendChild(host)
  const view = createEditor(host, { ...editorOptions(vi.fn(), "alpha"), ...options })
  const teardown = () => {
    view.destroy()
    host.remove()
  }
  return { view, host, teardown }
}

describe("assembled editor paste ownership", () => {
  it("keeps mixed rich HTML in the semantic importer without guessing File identity", async () => {
    const onError = vi.fn()
    const onDocumentUpdate = vi.fn()
    const { view, teardown } = mountEditor({ onError, onDocumentUpdate })
    try {
      const file = new File([new Uint8Array([1, 2, 3])], "clip.png", { type: "image/png" })
      const items = [
        { kind: "file", type: "image/png", getAsFile: () => file },
      ] as unknown as DataTransferItem[]

      const event = firePaste(view, {
        html: "<p><b>screenshot</b></p>",
        text: "screenshot",
        items,
      })

      expect(event.defaultPrevented).toBe(true)
      await vi.waitFor(() => expect(view.state.doc.toString()).toBe("**screenshot**alpha"))
      expect(onError).not.toHaveBeenCalled()
      expect(onDocumentUpdate).toHaveBeenCalled()
    } finally {
      teardown()
    }
  })

  it("converts keyboard HTML paste to Markdown at the selection", async () => {
    const { view, teardown } = mountEditor({ doc: "body" })
    try {
      view.dispatch({ selection: { anchor: 0 } })

      const event = firePaste(view, { html: "<h2>Title</h2>", text: "Title" })

      expect(event.defaultPrevented).toBe(true)
      await vi.waitFor(() => {
        expect(view.state.doc.toString()).toBe("## Title\n\nbody")
      })
    } finally {
      teardown()
    }
  })

  it("imports rich HTML at the saved right-click target on macOS", async () => {
    setUserAgent(MACOS_WEBKIT_UA)
    const onError = vi.fn()
    const { view, teardown } = mountEditor({ doc: "hello world", onError })
    try {
      view.dispatch({ selection: { anchor: 0 } })
      vi.spyOn(view, "posAtCoords").mockReturnValue(6)

      view.contentDOM.dispatchEvent(
        new MouseEvent("contextmenu", { clientX: 100, clientY: 200, bubbles: true }),
      )
      // macOS workaround moves the caret to the right-click target.
      expect(view.state.selection.main.head).toBe(6)

      const event = firePaste(view, { html: "<p><b>XY</b></p>", text: "XY" })

      expect(event.defaultPrevented).toBe(true)
      await vi.waitFor(() => {
        expect(view.state.doc.toString()).toBe("hello **XY**world")
      })
      expect(view.state.selection.main.head).toBe(12)
      expect(onError).not.toHaveBeenCalled()
    } finally {
      teardown()
      setUserAgent(DEFAULT_USER_AGENT)
    }
  })

  it("consumes HTML paste on a read-only editor and keeps the document", async () => {
    const onDocumentUpdate = vi.fn()
    const { view, teardown } = mountEditor({
      doc: "locked",
      readOnly: true,
      onDocumentUpdate,
    })
    try {
      const event = firePaste(view, { html: "<h1>Title</h1>", text: "Title" })

      expect(event.defaultPrevented).toBe(true)
      await tick()
      expect(view.state.doc.toString()).toBe("locked")
      expect(onDocumentUpdate).not.toHaveBeenCalled()
    } finally {
      teardown()
    }
  })

  it("consumes context-menu paste on a read-only editor and keeps the document", async () => {
    setUserAgent(MACOS_WEBKIT_UA)
    const onDocumentUpdate = vi.fn()
    const { view, teardown } = mountEditor({
      doc: "locked",
      readOnly: true,
      onDocumentUpdate,
    })
    try {
      vi.spyOn(view, "posAtCoords").mockReturnValue(3)
      view.contentDOM.dispatchEvent(
        new MouseEvent("contextmenu", { clientX: 100, clientY: 200, bubbles: true }),
      )

      const event = firePaste(view, { html: "<b>XY</b>", text: "XY" })

      expect(event.defaultPrevented).toBe(true)
      await tick()
      expect(view.state.doc.toString()).toBe("locked")
      expect(onDocumentUpdate).not.toHaveBeenCalled()
    } finally {
      teardown()
      setUserAgent(DEFAULT_USER_AGENT)
    }
  })
})
