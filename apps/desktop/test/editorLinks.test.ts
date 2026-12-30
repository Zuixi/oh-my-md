import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { describe, expect, it, vi } from "vitest"
import { EditorView } from "@codemirror/view"
import { createEditor } from "../src/Editor"
import { isMacOS } from "../src/platform"
import { initLocale, setLocale } from "../src/i18n"
import { createDocumentStore } from "../src/documentStore"
import { createEditorRegistry } from "../src/editorRegistry"
import { createDocumentScaleRegistry } from "../src/documentScaleRegistry"
import { createDocumentIndexClient } from "../src/documentIndexClient"
import { createInProcessIndexWorker } from "../src/documentIndexFallback"
import { createEditorStatusStore } from "../src/editorStatusStore"
import { createRecoveryWriter } from "../src/recoveryWriter"
import { createDocumentViews, type PendingJumpTarget } from "../src/documentViews"
import { createDocumentOpen } from "../src/documentOpen"
import { DEFAULT_SETTINGS } from "../src/settings"
import { createFileSession } from "../src/session"
import { createWorkspace, replaceActive } from "../src/workspace"
import type { DesktopServices } from "../src/desktopServices"

const openModifiers = (): MouseEventInit => (isMacOS() ? { metaKey: true } : { ctrlKey: true })
const openModifierKey = (): string => (isMacOS() ? "Meta" : "Control")

describe("editorLinks mousedown -> mouseup -> click lifecycle", () => {
  it("prevents caret placement and raw markdown unfold on open-intent mousedown, navigating once on mouseup", () => {
    const editorHost = document.createElement("div")
    editorHost.className = "editor-host"
    document.body.appendChild(editorHost)
    const onOpenMarkdownHref = vi.fn()

    const doc = "Intro\n\n[本书目录](../README.md)\n"
    const view = createEditor(editorHost, {
      doc,
      tabId: 1,
      documentId: 1,
      getDocPath: () => "\\\\?\\C:\\project\\docs\\chapter1.md",
      getDocumentId: () => 1,
      onDocumentUpdate: vi.fn(),
      onError: vi.fn(),
      onOpenMarkdownHref,
    })

    try {
      view.dispatch({ selection: { anchor: 0 } })
      const link = view.dom.querySelector<HTMLElement>(".omd-link")!
      expect(link).toBeTruthy()
      expect(link.textContent).toBe("本书目录")

      vi.spyOn(view, "posAtCoords").mockReturnValue(doc.indexOf("本书目录"))

      const down = new MouseEvent("mousedown", {
        bubbles: true,
        cancelable: true,
        button: 0,
        clientX: 40,
        clientY: 60,
        ...openModifiers(),
      })
      link.dispatchEvent(down)

      expect(down.defaultPrevented).toBe(true)
      expect(view.state.selection.main.head).toBe(0)
      expect(view.state.selection.ranges).toHaveLength(1)
      expect(view.dom.querySelector(".omd-link")?.textContent).toBe("本书目录")
      expect(onOpenMarkdownHref).not.toHaveBeenCalled()

      const up = new MouseEvent("mouseup", {
        bubbles: true,
        cancelable: true,
        button: 0,
        clientX: 42,
        clientY: 61,
        ...openModifiers(),
      })
      link.dispatchEvent(up)

      expect(onOpenMarkdownHref).toHaveBeenCalledTimes(1)
      expect(onOpenMarkdownHref).toHaveBeenCalledWith("../README.md")

      // Browser-synthesized trailing click must be suppressed synchronously without setTimeout timers.
      const click = new MouseEvent("click", {
        bubbles: true,
        cancelable: true,
        button: 0,
        clientX: 42,
        clientY: 61,
        ...openModifiers(),
      })
      link.dispatchEvent(click)

      expect(onOpenMarkdownHref).toHaveBeenCalledTimes(1)
      expect(click.defaultPrevented).toBe(true)
      expect(view.state.selection.main.head).toBe(0)
      expect(view.dom.querySelector(".omd-link")?.textContent).toBe("本书目录")
    } finally {
      view.destroy()
      editorHost.remove()
    }
  })

  it("intercepts table <a.omd-link> in capture phase without unfolding .omd-block and prevents plain-click WebView navigation", () => {
    const editorHost = document.createElement("div")
    editorHost.className = "editor-host"
    document.body.appendChild(editorHost)
    const onOpenMarkdownHref = vi.fn()

    const doc = "Top\n\n| Name | Link |\n| --- | --- |\n| Guide | [Table Ref](../README.md#intro) |\n"
    const view = createEditor(editorHost, {
      doc,
      tabId: 1,
      documentId: 1,
      getDocPath: () => "/docs/chapter1.md",
      getDocumentId: () => 1,
      onDocumentUpdate: vi.fn(),
      onError: vi.fn(),
      onOpenMarkdownHref,
    })

    try {
      view.dispatch({ selection: { anchor: 0 } })
      const tableLink = view.dom.querySelector<HTMLAnchorElement>(".omd-block a.omd-link")!
      expect(tableLink).toBeTruthy()
      const block = tableLink.closest<HTMLElement>(".omd-block")!
      const blockBubbleDown = vi.fn()
      block.addEventListener("mousedown", blockBubbleDown)

      // Plain unmodified click on `<a class="omd-link">` MUST preventDefault so WebView never navigates.
      const plainClick = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 })
      tableLink.dispatchEvent(plainClick)
      expect(plainClick.defaultPrevented).toBe(true)
      expect(onOpenMarkdownHref).not.toHaveBeenCalled()

      // Shift+Ctrl+Click and Alt+Ctrl+Click must NOT hijack selection gestures.
      const shiftModDown = new MouseEvent("mousedown", {
        bubbles: true,
        cancelable: true,
        button: 0,
        shiftKey: true,
        ...openModifiers(),
      })
      tableLink.dispatchEvent(shiftModDown)
      expect(blockBubbleDown).toHaveBeenCalledTimes(1)
      expect(onOpenMarkdownHref).not.toHaveBeenCalled()
      blockBubbleDown.mockClear()

      // Exact primary modifier mousedown in capture phase prevents default and stops propagation before .omd-block unfolds.
      const modDown = new MouseEvent("mousedown", {
        bubbles: true,
        cancelable: true,
        button: 0,
        clientX: 30,
        clientY: 30,
        ...openModifiers(),
      })
      tableLink.dispatchEvent(modDown)
      expect(modDown.defaultPrevented).toBe(true)
      expect(blockBubbleDown).not.toHaveBeenCalled()
      expect(view.dom.querySelector(".omd-block a.omd-link")).toBeTruthy()

      // Cancel on contextmenu before mouseup must abort activation cleanly.
      window.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }))
      window.dispatchEvent(new MouseEvent("mouseup", {
        bubbles: true,
        button: 0,
        clientX: 30,
        clientY: 30,
        ...openModifiers(),
      }))
      expect(onOpenMarkdownHref).not.toHaveBeenCalled()

      // Clean modifier click completes navigation without unfolding the table.
      tableLink.dispatchEvent(new MouseEvent("mousedown", {
        bubbles: true,
        cancelable: true,
        button: 0,
        clientX: 30,
        clientY: 30,
        ...openModifiers(),
      }))
      window.dispatchEvent(new MouseEvent("mouseup", {
        bubbles: true,
        button: 0,
        clientX: 31,
        clientY: 31,
        ...openModifiers(),
      }))
      expect(onOpenMarkdownHref).toHaveBeenCalledTimes(1)
      expect(onOpenMarkdownHref).toHaveBeenCalledWith("../README.md#intro")
      expect(view.dom.querySelector(".omd-block a.omd-link")).toBeTruthy()
    } finally {
      view.destroy()
      editorHost.remove()
    }
  })

  it("cancels link navigation when pointer drags beyond 4px threshold or fires pointercancel", () => {
    const host = document.createElement("div")
    document.body.appendChild(host)
    const onOpenMarkdownHref = vi.fn()
    const doc = "Intro\n\n[本书目录](../README.md)\n"
    const view = createEditor(host, {
      doc,
      tabId: 1,
      documentId: 1,
      getDocPath: () => "/docs/chapter1.md",
      getDocumentId: () => 1,
      onDocumentUpdate: vi.fn(),
      onError: vi.fn(),
      onOpenMarkdownHref,
    })

    try {
      const link = view.dom.querySelector<HTMLElement>(".omd-link")!
      vi.spyOn(view, "posAtCoords").mockReturnValue(doc.indexOf("本书目录"))

      link.dispatchEvent(new MouseEvent("mousedown", {
        bubbles: true,
        cancelable: true,
        button: 0,
        clientX: 10,
        clientY: 10,
        ...openModifiers(),
      }))
      window.dispatchEvent(new Event("pointercancel"))
      link.dispatchEvent(new MouseEvent("mouseup", {
        bubbles: true,
        cancelable: true,
        button: 0,
        clientX: 10,
        clientY: 10,
        ...openModifiers(),
      }))
      expect(onOpenMarkdownHref).not.toHaveBeenCalled()

      link.dispatchEvent(new MouseEvent("mousedown", {
        bubbles: true,
        cancelable: true,
        button: 0,
        clientX: 10,
        clientY: 10,
        ...openModifiers(),
      }))
      link.dispatchEvent(new MouseEvent("mouseup", {
        bubbles: true,
        cancelable: true,
        button: 0,
        clientX: 18,
        clientY: 10,
        ...openModifiers(),
      }))
      link.dispatchEvent(new MouseEvent("click", {
        bubbles: true,
        cancelable: true,
        button: 0,
        clientX: 18,
        clientY: 10,
        ...openModifiers(),
      }))
      expect(onOpenMarkdownHref).not.toHaveBeenCalled()
    } finally {
      view.destroy()
      host.remove()
    }
  })

  it("tracks modifier state on ONLY the single hovered host with zero window listeners while unhovered and zero background-view churn", async () => {
    await initLocale("en")
    const addSpy = vi.spyOn(window, "addEventListener")
    const removeSpy = vi.spyOn(window, "removeEventListener")

    const hosts = Array.from({ length: 4 }, (_, idx) => {
      const el = document.createElement("div")
      el.className = "editor-host"
      if (idx > 0) el.hidden = true
      document.body.appendChild(el)
      return el
    })
    const views = hosts.map((editorHost, idx) =>
      createEditor(editorHost, {
        doc: "Head\n\n[Guide](../README.md)",
        tabId: idx + 1,
        documentId: idx + 1,
        getDocPath: () => `/docs/${idx + 1}.md`,
        getDocumentId: () => idx + 1,
        onDocumentUpdate: vi.fn(),
        onError: vi.fn(),
      }),
    )

    try {
      for (const v of views) v.dispatch({ selection: { anchor: 0 } })
      const link0 = views[0]!.dom.querySelector<HTMLElement>(".omd-link")!
      expect(link0).toBeTruthy()

      // Before hovering any editor, pressing Ctrl+S touches ZERO hosts and attaches ZERO keydown listeners.
      const keydownAddsBeforeHover = addSpy.mock.calls.filter(([ev]) => ev === "keydown").length
      expect(keydownAddsBeforeHover).toBe(0)
      window.dispatchEvent(new KeyboardEvent("keydown", {
        key: openModifierKey(),
        ...openModifiers(),
      }))
      for (const h of hosts) {
        expect(h.getAttribute("data-omd-link-mod")).toBeNull()
      }

      // Hovering visible host 0 attaches ONE global listener triple and sets localized tooltip on outer host.
      link0.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }))
      expect(link0.getAttribute("title")).toBeNull()
      expect(hosts[0]!.getAttribute("title")).toContain("Click to open link")
      expect(addSpy.mock.calls.filter(([ev]) => ev === "keydown")).toHaveLength(1)

      window.dispatchEvent(new KeyboardEvent("keydown", {
        key: openModifierKey(),
        ...openModifiers(),
      }))
      expect(hosts[0]!.getAttribute("data-omd-link-mod")).toBe("true")
      for (const bg of hosts.slice(1)) {
        expect(bg.getAttribute("data-omd-link-mod")).toBeNull()
      }

      // Window blur clears stuck modifier state.
      window.dispatchEvent(new Event("blur"))
      expect(hosts[0]!.getAttribute("data-omd-link-mod")).toBeNull()

      // Missed keyup self-heals on mousemove.
      window.dispatchEvent(new KeyboardEvent("keydown", {
        key: openModifierKey(),
        ...openModifiers(),
      }))
      expect(hosts[0]!.getAttribute("data-omd-link-mod")).toBe("true")
      link0.dispatchEvent(new MouseEvent("mousemove", {
        bubbles: true,
        ctrlKey: false,
        metaKey: false,
      }))
      expect(hosts[0]!.getAttribute("data-omd-link-mod")).toBeNull()

      await setLocale("zh")
      link0.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }))
      expect(hosts[0]!.getAttribute("title")).toContain("打开链接")

      views[0]!.dom.dispatchEvent(new MouseEvent("mouseleave"))
      expect(hosts[0]!.getAttribute("title")).toBeNull()
    } finally {
      for (const v of views) v.destroy()
      for (const h of hosts) h.remove()
      await initLocale("en")
    }

    expect(removeSpy.mock.calls.length).toBeGreaterThanOrEqual(addSpy.mock.calls.length)
    addSpy.mockRestore()
    removeSpy.mockRestore()
  })

  it("declares text cursor by default on .omd-link and pointer + underline when modifier is active", () => {
    const css = readFileSync(resolve(process.cwd(), "src/styles.css"), "utf8")
    expect(css).toMatch(/\.editor-host\s+\.omd-link\s*\{[^}]*cursor:\s*text;/)
    expect(css).toContain('.editor-host[data-omd-link-mod="true"] .omd-link')
    expect(css).toContain('.cm-editor[data-omd-link-mod="true"] .omd-link')
    expect(css).toContain('.editor-host[data-omd-link-mod="true"][data-omd-link-hover="true"] .cm-content')
  })
})

describe("cross-document #anchor navigation, untitled notice, and >100 KB DocumentIndex coordination", () => {
  it("reports a clear save-first message when clicking a relative link in an untitled tab", () => {
    initLocale("en")
    const store = createDocumentStore(createWorkspace())
    const registry = createEditorRegistry()
    const scaleRegistry = createDocumentScaleRegistry({ safeModeLines: 50_000, safeModeBytes: 1_000_000 })
    const indexClient = createDocumentIndexClient({ coalesceMs: 0 })
    const reportError = vi.fn()

    const docViews = createDocumentViews({
      services: { allowDocumentAssets: vi.fn(), reportError } as unknown as DesktopServices,
      store,
      registry,
      documentScaleRegistry: scaleRegistry,
      documentIndex: indexClient,
      editorStatusStore: createEditorStatusStore(),
      recoveryWriter: createRecoveryWriter(),
      getSettings: () => DEFAULT_SETTINGS,
      getOpenCoordinator: () => { throw new Error("must not open") },
      applyScalePolicy: Object.assign(vi.fn(), { refresh: vi.fn() }),
      setNotice: vi.fn(),
      setSourceMode: vi.fn(),
      setTransientStatus: vi.fn(),
      reportError,
      scheduleAutosave: vi.fn(),
      commitWorkspace: next => store.setWorkspace(next),
      commitNormalization: next => store.setNormalizationByTab(next),
      invalidateOutline: vi.fn(),
      pendingJump: { current: null },
      pendingFocus: { current: false },
      materializeDelayMs: 0,
    })

    const host = document.createElement("div")
    document.body.appendChild(host)
    store.setTabDoc(1, "Head\n\n[Relative](./other.md)\n")
    registry.bindHost(1, host)
    docViews.ensureViews()

    try {
      const view = registry.getView(1)!
      view.dispatch({ selection: { anchor: 0 } })
      const link = view.dom.querySelector<HTMLElement>(".omd-link")!
      vi.spyOn(view, "posAtCoords").mockReturnValue(view.state.doc.toString().indexOf("Relative"))
      link.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0, ...openModifiers() }))
      link.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true, button: 0, ...openModifiers() }))

      expect(reportError).toHaveBeenCalledWith("Save the document before following relative links")
    } finally {
      registry.destroyAll()
      indexClient.dispose()
      host.remove()
    }
  })

  it("defers jump and focus until hidden host unhides and resolves >100 KB anchors via DocumentIndex", async () => {
    const chapterPath = "\\\\?\\C:\\project\\docs\\chapter1.md"
    const filler = `${"Paragraph line with filler content for large document.\n".repeat(2400)}\n`
    const largeReadme = `# Overview\n\n${filler}## Deep Section\n\nTarget body.\n`
    expect(largeReadme.length).toBeGreaterThan(120_000)

    const initial = replaceActive(
      createWorkspace(),
      createFileSession(1, chapterPath, "Top\n\n[Deep](../README.md#deep-section)\n", {
        resolvedPath: chapterPath,
        fingerprint: "v1",
      }, "0123456789abcdef0123456789abcdef"),
    )
    const store = createDocumentStore(initial)
    const registry = createEditorRegistry()
    const scaleRegistry = createDocumentScaleRegistry({ safeModeLines: 50_000, safeModeBytes: 1_000_000 })
    const indexClient = createDocumentIndexClient({
      createWorker: createInProcessIndexWorker,
      coalesceMs: 0,
    })
    const pendingJump: { current: PendingJumpTarget | null } = { current: null }
    const pendingFocus = { current: false }

    const services = {
      statDocument: async (path: string) => ({ kind: "existing", requestedPath: path, sizeBytes: largeReadme.length }),
      readDocument: vi.fn(async (path: string) => ({
        kind: "existing" as const,
        requestedPath: path,
        contents: largeReadme,
        version: { resolvedPath: path, fingerprint: "v1-readme" },
        assetToken: "fedcba9876543210fedcba9876543210",
      })),
      allowDocumentAssets: vi.fn(),
      reportError: vi.fn(),
    } as unknown as DesktopServices

    let openCoordinator!: ReturnType<typeof createDocumentOpen>
    const docViews = createDocumentViews({
      services,
      store,
      registry,
      documentScaleRegistry: scaleRegistry,
      documentIndex: indexClient,
      editorStatusStore: createEditorStatusStore(),
      recoveryWriter: createRecoveryWriter(),
      getSettings: () => DEFAULT_SETTINGS,
      getOpenCoordinator: () => openCoordinator,
      applyScalePolicy: Object.assign(vi.fn(), { refresh: vi.fn() }),
      setNotice: vi.fn(),
      setSourceMode: vi.fn(),
      setTransientStatus: vi.fn(),
      reportError: vi.fn(),
      scheduleAutosave: vi.fn(),
      commitWorkspace: next => store.setWorkspace(next),
      commitNormalization: next => store.setNormalizationByTab(next),
      invalidateOutline: vi.fn(),
      pendingJump,
      pendingFocus,
      materializeDelayMs: 0,
    })

    openCoordinator = createDocumentOpen({
      services,
      documentScaleRegistry: scaleRegistry,
      tabSaveQueues: new Map(),
      getWorkspace: () => store.getWorkspace(),
      commitWorkspace: next => store.setWorkspace(next),
      getActiveSession: () => store.getActiveSession(),
      getDoc: () => store.getTabDoc(store.getWorkspace().activeId),
      getContents: id => store.getTabDoc(id),
      setContents: (id, text) => store.setTabDoc(id, text),
      getSaveStates: () => store.getSaveStateByTab(),
      commitSaveState: next => store.setSaveStateByTab(next),
      activateTab: id => {
        store.setWorkspace({ ...store.getWorkspace(), activeId: id })
        registry.setActiveView(id)
        docViews.jumpPending()
        docViews.focusPendingEditor()
      },
      resetTabDocument: docViews.resetTabDocument,
      flushMaterializer: () => docViews.materializer.flush(),
      syncDoc: docViews.syncDoc,
      revealFolder: vi.fn(),
      rememberRecent: vi.fn(),
      expandToPath: async () => {},
      reportStatus: vi.fn(),
      reportUserError: vi.fn(),
      setOpening: vi.fn(),
      setOpeningLabel: vi.fn(),
      setOpeningProgress: vi.fn(),
      setQuickOpenState: vi.fn(),
      isMounted: () => true,
    })

    const host1 = document.createElement("div")
    const host2 = document.createElement("div")
    host1.className = "editor-host"
    host2.className = "editor-host"
    host2.hidden = true
    document.body.append(host1, host2)
    registry.bindHost(1, host1)
    registry.bindHost(2, host2)
    docViews.ensureViews()

    try {
      const view1 = registry.getView(1)!
      view1.dispatch({ selection: { anchor: 0 } })
      const link = view1.dom.querySelector<HTMLElement>(".omd-link")!
      vi.spyOn(view1, "posAtCoords").mockReturnValue(view1.state.doc.toString().indexOf("Deep"))

      link.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0, ...openModifiers() }))
      link.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true, button: 0, ...openModifiers() }))

      await vi.waitFor(() => {
        expect(services.readDocument).toHaveBeenCalledWith("C:/project/README.md")
        expect(store.getWorkspace().activeId).toBe(2)
      })
      expect(services.allowDocumentAssets).not.toHaveBeenCalled()

      // Before host2 unhides, pendingFocus and pendingJump MUST remain queued!
      expect(pendingFocus.current).toBe(true)
      expect(pendingJump.current).not.toBeNull()

      // Simulate React commit unhiding host2 and running ensureViews + shell layout effect:
      const focusSpy = vi.spyOn(EditorView.prototype, "focus")
      try {
        host1.hidden = true
        host2.hidden = false
        docViews.ensureViews()

        const view2 = registry.getView(2)!
        await vi.waitFor(() => {
          expect(view2.state.selection.main.head).toBe(largeReadme.indexOf("## Deep Section"))
        })
        expect(pendingFocus.current).toBe(false)
        expect(focusSpy).toHaveBeenCalled()
      } finally {
        focusSpy.mockRestore()
      }
    } finally {
      registry.destroyAll()
      indexClient.dispose()
      host1.remove()
      host2.remove()
    }
  })

  it("jumps footnotes only on unmodified click and ignores modifier+click on footnotes", () => {
    const host = document.createElement("div")
    const doc = "Lead\n\nSee[^a]\n\n[^a]: Footnote body\n"
    const view = createEditor(host, {
      doc,
      tabId: 1,
      documentId: 1,
      getDocPath: () => "/docs/a.md",
      getDocumentId: () => 1,
      onDocumentUpdate: vi.fn(),
      onError: vi.fn(),
    })

    try {
      view.dispatch({ selection: { anchor: 0 } })
      const fnRef = view.dom.querySelector<HTMLElement>(".omd-footnote")!
      vi.spyOn(view, "posAtCoords").mockReturnValue(doc.indexOf("[^a]"))

      // Modifier+click on footnote must NOT trigger footnote jump
      const modDown = new MouseEvent("mousedown", {
        bubbles: true,
        cancelable: true,
        button: 0,
        ...openModifiers(),
      })
      fnRef.dispatchEvent(modDown)
      expect(view.state.selection.main.head).not.toBe(doc.indexOf("[^a]:"))

      // Plain click intercepts mousedown and jumps cleanly on mouseup
      const plainDown = new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 })
      fnRef.dispatchEvent(plainDown)
      expect(plainDown.defaultPrevented).toBe(true)
      fnRef.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true, button: 0 }))
      expect(view.state.selection.main.head).toBe(doc.indexOf("[^a]:"))
    } finally {
      view.destroy()
    }
  })
})
