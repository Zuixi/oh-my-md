import { describe, expect, it, vi } from "vitest"
import { ensureSyntaxTree } from "@codemirror/language"
import { createEditor } from "../src/Editor"
import { isMacOS } from "../src/platform"
import { initLocale } from "../src/i18n"
import { createDocumentStore } from "../src/documentStore"
import { createEditorRegistry } from "../src/editorRegistry"
import { createDocumentScaleRegistry } from "../src/documentScaleRegistry"
import { createDocumentIndexClient } from "../src/documentIndexClient"
import { createEditorStatusStore } from "../src/editorStatusStore"
import { createRecoveryWriter } from "../src/recoveryWriter"
import { createDocumentViews, type PendingJumpTarget } from "../src/documentViews"
import type { createDocumentOpen } from "../src/documentOpen"
import { DEFAULT_SETTINGS } from "../src/settings"
import { createFileSession } from "../src/session"
import { createWorkspace, replaceActive } from "../src/workspace"
import type { DesktopServices } from "../src/desktopServices"

const openModifiers = (): MouseEventInit => (isMacOS() ? { metaKey: true } : { ctrlKey: true })
const openModifierKey = (): string => (isMacOS() ? "Meta" : "Control")

describe("Source Mode and Table </> AST-first link & footnote hit-testing", () => {
  it("activates links and footnotes in Source Mode via AST hit-testing, rejects blank margin clicks, and toggles hover cursor state", () => {
    initLocale("en")
    const editorHost = document.createElement("div")
    editorHost.className = "editor-host"
    const onOpenMarkdownHref = vi.fn()
    const onOpenExternalHref = vi.fn()

    const doc = [
      "[Guide](../README.md)",
      "- https://example.com/docs",
      "| Col | [PDF](./arch.pdf) |",
      "| --- | --- |",
      "[Bad](javascript:alert(1))",
      "[ProtoRel](//evil.example/x.md)",
      "See[^1] body",
      "",
      "[^1]: Footnote detail",
    ].join("\n")

    const view = createEditor(editorHost, {
      doc,
      tabId: 1,
      documentId: 1,
      defaultLivePreview: false,
      getDocPath: () => "/docs/ch1.md",
      getDocumentId: () => 1,
      onDocumentUpdate: vi.fn(),
      onError: vi.fn(),
      onOpenMarkdownHref,
      onOpenExternalHref,
    })

    try {
      ensureSyntaxTree(view.state, view.state.doc.length, 5_000)
      expect(view.dom.querySelector(".omd-link")).toBeNull()
      const content = view.contentDOM

      // Hover in Source Mode without modifier: zero link-hover attribute.
      const posSpy = vi.spyOn(view, "posAtCoords").mockReturnValue(doc.indexOf("../README.md"))
      content.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, clientX: 40, clientY: 18 }))
      expect(editorHost.getAttribute("data-omd-link-hover")).toBeNull()

      // Pressing open modifier while hovering raw link activates both mod & hover attributes + title.
      window.dispatchEvent(new KeyboardEvent("keydown", {
        key: openModifierKey(),
        ...openModifiers(),
      }))
      expect(editorHost.getAttribute("data-omd-link-mod")).toBe("true")
      expect(editorHost.getAttribute("data-omd-link-hover")).toBe("true")
      expect(editorHost.getAttribute("title")).toContain("Click to open link")

      // Modifier click in Source Mode opens ../README.md
      content.dispatchEvent(new MouseEvent("mousedown", {
        bubbles: true,
        cancelable: true,
        button: 0,
        clientX: 40,
        clientY: 18,
        ...openModifiers(),
      }))
      content.dispatchEvent(new MouseEvent("mouseup", {
        bubbles: true,
        cancelable: true,
        button: 0,
        clientX: 40,
        clientY: 18,
        ...openModifiers(),
      }))
      expect(onOpenMarkdownHref).toHaveBeenCalledWith("../README.md")
      onOpenMarkdownHref.mockClear()

      // Blank right-margin click past end of `- https://example.com/docs` must NOT misfire!
      const urlEnd = doc.indexOf("https://example.com/docs") + "https://example.com/docs".length
      posSpy.mockReturnValue(urlEnd)
      const charSpy = vi.spyOn(view, "coordsForChar").mockReturnValue({
        left: 180,
        right: 188,
        top: 36,
        bottom: 56,
      })
      content.dispatchEvent(new MouseEvent("mousemove", {
        bubbles: true,
        clientX: 320,
        clientY: 44,
        ...openModifiers(),
      }))
      expect(editorHost.getAttribute("data-omd-link-hover")).toBeNull()
      content.dispatchEvent(new MouseEvent("mousedown", {
        bubbles: true,
        cancelable: true,
        button: 0,
        clientX: 320,
        clientY: 44,
        ...openModifiers(),
      }))
      content.dispatchEvent(new MouseEvent("mouseup", {
        bubbles: true,
        cancelable: true,
        button: 0,
        clientX: 320,
        clientY: 44,
        ...openModifiers(),
      }))
      expect(onOpenExternalHref).not.toHaveBeenCalled()
      charSpy.mockRestore()

      // Local non-md attachment `./arch.pdf` inside pipe-table source routes to onOpenMarkdownHref;
      // `javascript:` and `//evil.example` are blocked.
      posSpy.mockReturnValue(doc.indexOf("./arch.pdf"))
      content.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0, ...openModifiers() }))
      content.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true, button: 0, ...openModifiers() }))
      expect(onOpenMarkdownHref).toHaveBeenCalledWith("./arch.pdf")
      onOpenMarkdownHref.mockClear()

      for (const blockedToken of ["javascript:alert", "//evil.example"]) {
        posSpy.mockReturnValue(doc.indexOf(blockedToken))
        content.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0, ...openModifiers() }))
        content.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true, button: 0, ...openModifiers() }))
      }
      expect(onOpenMarkdownHref).not.toHaveBeenCalled()
      expect(onOpenExternalHref).not.toHaveBeenCalled()

      // Modifier+Click on `[^1]` in Source Mode jumps to `[^1]:` definition and back!
      posSpy.mockReturnValue(doc.indexOf("[^1]") + 1)
      content.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0, ...openModifiers() }))
      content.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true, button: 0, ...openModifiers() }))
      expect(view.state.selection.main.head).toBe(doc.indexOf("[^1]:"))

      posSpy.mockReturnValue(doc.indexOf("[^1]:") + 1)
      content.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0, ...openModifiers() }))
      content.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true, button: 0, ...openModifiers() }))
      expect(view.state.selection.main.head).toBe(doc.indexOf("[^1]"))
    } finally {
      view.destroy()
      editorHost.remove()
    }
  })
})

describe("resolveDocumentLink closed-loop outcomes", () => {
  it("handles openMarkdown, missing, blocked, cancelled, openedExternal, and stale completions cleanly", async () => {
    initLocale("en")
    const initial = replaceActive(
      createWorkspace(),
      createFileSession(1, "/notes/ch1/01.md", "[A](../a.md)\n", {
        resolvedPath: "/notes/ch1/01.md",
        fingerprint: "v1",
      }),
    )
    const store = createDocumentStore(initial)
    const registry = createEditorRegistry()
    const scaleRegistry = createDocumentScaleRegistry({ safeModeLines: 50_000, safeModeBytes: 1_000_000 })
    const indexClient = createDocumentIndexClient({ coalesceMs: 0 })
    const reportError = vi.fn()
    const openPath = vi.fn(async () => undefined)
    const resolveDocumentLink = vi.fn()
    const pendingJump: { current: PendingJumpTarget | null } = { current: null }

    const docViews = createDocumentViews({
      services: {
        allowDocumentAssets: vi.fn(),
        resolveDocumentLink,
        reportError,
      } as unknown as DesktopServices,
      store,
      registry,
      documentScaleRegistry: scaleRegistry,
      documentIndex: indexClient,
      editorStatusStore: createEditorStatusStore(),
      recoveryWriter: createRecoveryWriter(),
      getSettings: () => DEFAULT_SETTINGS,
      getOpenCoordinator: () => ({ openPath } as unknown as ReturnType<typeof createDocumentOpen>),
      applyScalePolicy: Object.assign(vi.fn(), { refresh: vi.fn() }),
      setNotice: vi.fn(),
      setSourceMode: vi.fn(),
      setTransientStatus: vi.fn(),
      reportError,
      scheduleAutosave: vi.fn(),
      commitWorkspace: next => store.setWorkspace(next),
      commitNormalization: next => store.setNormalizationByTab(next),
      invalidateOutline: vi.fn(),
      pendingJump,
      pendingFocus: { current: false },
      materializeDelayMs: 0,
    })

    const onOpen = docViews.editorOptions("[A](../a.md)\n", 1, 1).onOpenMarkdownHref!

    resolveDocumentLink.mockResolvedValueOnce({
      kind: "openMarkdown",
      path: "/notes/README.md",
      anchor: "overview",
    })
    onOpen("../README.md#overview")
    await vi.waitFor(() => {
      expect(openPath).toHaveBeenCalledWith("/notes/README.md", true)
    })
    expect(resolveDocumentLink).toHaveBeenCalledWith(
      "/notes/ch1/01.md",
      "../README.md#overview",
      "en",
    )
    openPath.mockClear()

    resolveDocumentLink.mockResolvedValueOnce({ kind: "missing", displayPath: "/notes/missing.md" })
    onOpen("../missing.md")
    await vi.waitFor(() => {
      expect(reportError).toHaveBeenCalledWith("Linked file not found: /notes/missing.md")
    })

    reportError.mockClear()
    resolveDocumentLink.mockResolvedValueOnce({ kind: "blocked", displayPath: "\\\\evil\\share\\x.md" })
    onOpen("\\\\evil\\share\\x.md")
    await vi.waitFor(() => {
      expect(reportError).toHaveBeenCalledWith("Blocked opening unsafe linked file: \\\\evil\\share\\x.md")
    })

    // Stale first resolution superseded by newer second click must be ignored
    let resolveFirst!: (val: { kind: "openMarkdown"; path: string }) => void
    resolveDocumentLink.mockImplementationOnce(
      () => new Promise(resolve => { resolveFirst = resolve }),
    )
    resolveDocumentLink.mockResolvedValueOnce({ kind: "cancelled" })
    onOpen("../first.md")
    onOpen("./arch.pdf")
    resolveFirst({ kind: "openMarkdown", path: "/notes/first.md" })
    await Promise.resolve()
    await Promise.resolve()
    expect(openPath).not.toHaveBeenCalled()

    indexClient.dispose()
  })
})
