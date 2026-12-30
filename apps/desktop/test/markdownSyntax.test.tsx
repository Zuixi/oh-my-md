import { fireEvent, render, screen } from "@testing-library/react"
import type { EditorView } from "@codemirror/view"
import { markdownSyntaxFacet, type MarkdownSyntaxOptions } from "@omd/engine"
import { afterEach, describe, expect, it, vi } from "vitest"
import { loadInitialSettings } from "../src/appSessionInit"
import { createDocumentIndexClient } from "../src/documentIndexClient"
import { createDocumentScaleRegistry } from "../src/documentScaleRegistry"
import { createDocumentStore } from "../src/documentStore"
import { createDocumentViews } from "../src/documentViews"
import { createEditor, setEditorMarkdownSyntax } from "../src/Editor"
import { createEditorRegistry } from "../src/editorRegistry"
import { createEditorScalePolicyApplier } from "../src/editorScalePolicy"
import { createEditorStatusStore } from "../src/editorStatusStore"
import { initLocale } from "../src/i18n"
import { createRecoveryWriter } from "../src/recoveryWriter"
import { DEFAULT_SETTINGS, type UserSettings } from "../src/settings"
import { SettingsModal } from "../src/SettingsModal"
import { createWorkspace } from "../src/workspace"
import type { DesktopServices } from "../src/desktopServices"
import type { DocumentIndexWorkerLike } from "../src/documentIndexFallback"

const REPRO_LINE = "**合计：基础方案约 4~6 人日；含弱网缓存优化约 4~7 人日（1人约 1 周，多人并行可压缩）。**"
const ALL_RISE: MarkdownSyntaxOptions = { subscript: true, superscript: true }

const viewsToDestroy: EditorView[] = []

afterEach(() => {
  initLocale("en")
  vi.useRealTimers()
  for (const view of viewsToDestroy.splice(0)) {
    view.dom.parentElement?.remove()
    view.destroy()
  }
})

function mountEditor(doc: string, markdownSyntax?: MarkdownSyntaxOptions): EditorView {
  const host = document.createElement("div")
  document.body.appendChild(host)
  const view = createEditor(host, {
    doc,
    tabId: 1,
    documentId: 1,
    getDocPath: () => "/tmp/doc.md",
    getDocumentId: () => 1,
    onDocumentUpdate: () => {},
    onError: () => {},
    markdownSyntax,
  })
  viewsToDestroy.push(view)
  return view
}

function copySelection(view: EditorView): Record<string, string> {
  view.dispatch({ selection: { anchor: 0, head: view.state.doc.length } })
  const data: Record<string, string> = {}
  const event = new Event("copy", { bubbles: true, cancelable: true })
  Object.defineProperty(event, "clipboardData", {
    value: {
      getData: (kind: string) => data[kind] ?? "",
      setData: (kind: string, value: string) => { data[kind] = value },
    },
  })
  view.contentDOM.dispatchEvent(event)
  return data
}

describe("SettingsModal Markdown Extensions section", () => {
  it("renders subscript and superscript switches unchecked by default and toggles each independently", () => {
    const onSave = vi.fn()
    render(
      <SettingsModal
        isOpen={true}
        settings={DEFAULT_SETTINGS}
        onSave={onSave}
        onClose={vi.fn()}
      />,
    )
    fireEvent.click(screen.getByRole("tab", { name: "Editor" }))

    expect(screen.getByText("Markdown Extensions")).toBeTruthy()
    const sub = screen.getByLabelText("Subscript (~text~)") as HTMLInputElement
    const sup = screen.getByLabelText("Superscript (^text^)") as HTMLInputElement
    expect(sub.id).toBe("setting-syntax-subscript")
    expect(sup.id).toBe("setting-syntax-superscript")
    expect(sub.checked).toBe(false)
    expect(sup.checked).toBe(false)

    fireEvent.click(sub)
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({
      markdownSyntax: { subscript: true, superscript: false },
    }))

    fireEvent.click(sup)
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({
      markdownSyntax: { subscript: false, superscript: true },
    }))
  })

  it("renders Chinese copy for Markdown Extensions when locale is zh", async () => {
    await initLocale("zh")
    render(
      <SettingsModal
        isOpen={true}
        settings={DEFAULT_SETTINGS}
        onSave={vi.fn()}
        onClose={vi.fn()}
      />,
    )
    fireEvent.click(screen.getByRole("tab", { name: "编辑器" }))
    expect(screen.getByText("Markdown 扩展语法")).toBeTruthy()
    expect(screen.getByLabelText("下标（~text~）")).toBeTruthy()
    expect(screen.getByLabelText("上标（^text^）")).toBeTruthy()
  })
})

describe("rich copy dialect parity", () => {
  it("matches the active editor markdownSyntax and preserves the Chinese tilde-range repro", () => {
    const reproView = mountEditor(REPRO_LINE)
    const defaultCopy = copySelection(reproView)
    expect(defaultCopy["text/plain"]).toBe(REPRO_LINE)
    expect(defaultCopy["text/html"]).toContain("4~6 人日；含弱网缓存优化约 4~7 人日")
    expect(defaultCopy["text/html"]).not.toContain("<sub>")

    setEditorMarkdownSyntax(reproView, ALL_RISE)
    const enabledReproCopy = copySelection(reproView)
    expect(enabledReproCopy["text/html"]).toContain("4~6 人日；含弱网缓存优化约 4~7 人日")
    expect(enabledReproCopy["text/html"]).not.toContain("<sub>")

    const formulaView = mountEditor("H~2~O and 2^10^ and H<sub>2</sub>O")
    const offFormulaCopy = copySelection(formulaView)
    expect(offFormulaCopy["text/html"]).toContain("H~2~O and 2^10^ and H<sub>2</sub>O")

    setEditorMarkdownSyntax(formulaView, ALL_RISE)
    const onFormulaCopy = copySelection(formulaView)
    expect(onFormulaCopy["text/html"]).toContain("H<sub>2</sub>O and 2<sup>10</sup> and H<sub>2</sub>O")
  })
})

describe("DocumentIndexClient markdownSyntax propagation", () => {
  it("re-indexes open headings when setMarkdownSyntax changes and preserves syntax on worker restart", () => {
    vi.useFakeTimers()
    const client = createDocumentIndexClient({ coalesceMs: 0 })
    const doc = "## 估算 4~6 人日与 4~7 人日\n\n## 公式 H~2~O 与 2^10^"
    client.openDocument({
      tabId: 1,
      documentId: 1,
      version: 0,
      doc,
      active: true,
      readDoc: () => doc,
    })
    vi.advanceTimersByTime(20)
    expect(client.getSnapshot(1)?.snapshot.headings.map(h => h.text)).toEqual([
      "估算 4~6 人日与 4~7 人日",
      "公式 H~2~O 与 2^10^",
    ])

    client.setMarkdownSyntax(ALL_RISE)
    vi.advanceTimersByTime(20)
    expect(client.getSnapshot(1)?.snapshot.headings.map(h => h.text)).toEqual([
      "估算 4~6 人日与 4~7 人日",
      "公式 H2O 与 210",
    ])
    client.dispose()

    const sentByWorker: Array<Array<{ type: string }>> = []
    const workers: DocumentIndexWorkerLike[] = []
    const restartClient = createDocumentIndexClient({
      coalesceMs: 0,
      markdownSyntax: ALL_RISE,
      createWorker: () => {
        const log: Array<{ type: string }> = []
        sentByWorker.push(log)
        const fake: DocumentIndexWorkerLike = {
          onmessage: null,
          onerror: null,
          postMessage: msg => { log.push(msg) },
          terminate: () => {},
        }
        workers.push(fake)
        return fake
      },
    })
    restartClient.openDocument({
      tabId: 1,
      documentId: 1,
      version: 0,
      doc,
      active: true,
      readDoc: () => doc,
    })
    expect(sentByWorker[0]?.[0]).toEqual({ type: "setMarkdownSyntax", markdownSyntax: ALL_RISE })

    workers[0]?.onerror?.(new Event("error"))
    expect(sentByWorker).toHaveLength(2)
    expect(sentByWorker[1]?.[0]).toEqual({ type: "setMarkdownSyntax", markdownSyntax: ALL_RISE })
    restartClient.dispose()
  })
})

describe("startup settings diff and evicted-view sync for markdownSyntax", () => {
  it("applies saved markdownSyntax in a single coalesced editor transaction and skips no-op syntax updates", async () => {
    const saved: UserSettings = {
      ...DEFAULT_SETTINGS,
      markdownSyntax: { subscript: true, superscript: false },
    }
    const view = mountEditor("H~2~O")
    const dispatchSpy = vi.spyOn(view, "dispatch")
    setEditorMarkdownSyntax(view, DEFAULT_SETTINGS.markdownSyntax)
    expect(dispatchSpy).not.toHaveBeenCalled()

    const applyEditorSettings = vi.fn(update => {
      if (update.markdownSyntax) setEditorMarkdownSyntax(view, update.markdownSyntax)
    })

    await loadInitialSettings({
      services: {
        getSettings: vi.fn(async () => saved),
        reportError: vi.fn(),
      } as unknown as DesktopServices,
      documentScaleRegistry: createDocumentScaleRegistry({ safeModeLines: 50_000, safeModeBytes: 8_000_000 }),
      isMounted: () => true,
      applySpellcheck: vi.fn(),
      applyAutoPair: vi.fn(),
      applyEditorSettings,
      getSettingsState: () => DEFAULT_SETTINGS,
      commitSettings: vi.fn(),
      commitTheme: vi.fn(),
      getWorkspace: () => createWorkspace(),
      commitWorkspace: vi.fn(),
      getContents: () => "",
      setContents: vi.fn(),
      resetTabDocument: () => true,
      ensureDraftTarget: async () => undefined,
      adoptRecovery: () => null,
      syncDoc: vi.fn(),
    })

    expect(applyEditorSettings).toHaveBeenCalledWith({
      markdownSyntax: { subscript: true, superscript: false },
    })
    expect(dispatchSpy).toHaveBeenCalledTimes(1)
    expect(view.state.facet(markdownSyntaxFacet)).toEqual({ subscript: true, superscript: false })
  })

  it("syncs markdownSyntax in one combined transaction on syncEditorSettings", () => {
    let settings: UserSettings = { ...DEFAULT_SETTINGS }
    const store = createDocumentStore(createWorkspace())
    const registry = createEditorRegistry()
    const scaleRegistry = createDocumentScaleRegistry({ safeModeLines: 50_000, safeModeBytes: 8_000_000 })
    const docViews = createDocumentViews({
      services: { reportError: vi.fn() } as unknown as DesktopServices,
      store,
      registry,
      documentScaleRegistry: scaleRegistry,
      documentIndex: createDocumentIndexClient({ coalesceMs: 0 }),
      editorStatusStore: createEditorStatusStore(),
      recoveryWriter: createRecoveryWriter(),
      getSettings: () => settings,
      getOpenCoordinator: () => ({ openPath: async () => undefined }) as never,
      applyScalePolicy: createEditorScalePolicyApplier({
        registry: scaleRegistry,
        setNotice: () => undefined,
        requestStats: () => undefined,
      }),
      setNotice: () => undefined,
      setSourceMode: () => undefined,
      setTransientStatus: () => undefined,
      reportError: () => undefined,
      scheduleAutosave: () => undefined,
      commitWorkspace: next => store.setWorkspace(next),
      commitNormalization: next => store.setNormalizationByTab(next),
      invalidateOutline: () => undefined,
      pendingJump: { current: null },
      pendingFocus: { current: false },
      materializeDelayMs: 0,
    })

    const view = mountEditor("H~2~O 2^10^", settings.markdownSyntax)
    settings = {
      ...DEFAULT_SETTINGS,
      spellcheck: true,
      markdownSyntax: ALL_RISE,
      tabSize: 4,
    }
    const dispatchSpy = vi.spyOn(view, "dispatch")
    docViews.syncEditorSettings?.(view)

    expect(dispatchSpy).toHaveBeenCalledTimes(1)
    expect(view.state.facet(markdownSyntaxFacet)).toEqual(ALL_RISE)
  })
})
