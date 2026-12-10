import { afterEach, describe, expect, it, vi } from "vitest"
import { act, renderHook } from "@testing-library/react"
import { EditorView } from "@codemirror/view"
import { createEditor, setEditorTabSize } from "../src/Editor"
import { createEditorRegistry } from "../src/editorRegistry"
import { createDocumentStore } from "../src/documentStore"
import { createDocumentIndexClient } from "../src/documentIndexClient"
import { createDocumentScaleRegistry } from "../src/documentScaleRegistry"
import { createEditorScalePolicyApplier } from "../src/editorScalePolicy"
import { createEditorStatusStore } from "../src/editorStatusStore"
import { createDocumentViews } from "../src/documentViews"
import { createRecoveryWriter } from "../src/recoveryWriter"
import { createWorkspace } from "../src/workspace"
import { DEFAULT_SETTINGS, type UserSettings } from "../src/settings"
import { loadInitialSettings, type AppSessionInitHost } from "../src/appSessionInit"
import { useAppChrome } from "../src/useAppChrome"
import type { DesktopServices } from "../src/desktopServices"

const views: EditorView[] = []
afterEach(() => {
  for (const view of views.splice(0)) {
    view.dom.parentElement?.remove()
    view.destroy()
  }
})

function mountEditor(tabSize?: number): EditorView {
  const host = document.createElement("div")
  document.body.appendChild(host)
  const view = createEditor(host, {
    doc: "\thello",
    tabId: 1,
    documentId: 1,
    getDocPath: () => null,
    getDocumentId: () => 1,
    onDocumentUpdate: () => {},
    onError: () => {},
    ...(tabSize !== undefined ? { tabSize } : {}),
  })
  views.push(view)
  return view
}

describe("editor tabSize hot-swap", () => {
  it("reconfigures tabSize dynamically even when tabSize was omitted at creation", () => {
    const view = mountEditor()
    expect(view.state.tabSize).toBe(4)

    setEditorTabSize(view, 2)
    expect(view.state.tabSize).toBe(2)

    setEditorTabSize(view, 4)
    expect(view.state.tabSize).toBe(4)
  })

  it("pushes persisted tabSize during loadInitialSettings", async () => {
    const applyTabSize = vi.fn()
    const saved: UserSettings = { ...DEFAULT_SETTINGS, tabSize: 4 }
    const host: AppSessionInitHost = {
      services: {
        getSettings: async () => saved,
        reportError: () => {},
      } as unknown as DesktopServices,
      documentScaleRegistry: createDocumentScaleRegistry({ safeModeLines: 50_000, safeModeBytes: 8_000_000 }),
      isMounted: () => true,
      applySpellcheck: vi.fn(),
      applyAutoPair: vi.fn(),
      applyTabSize,
      getSettingsState: () => DEFAULT_SETTINGS,
      commitSettings: vi.fn(),
      commitTheme: vi.fn(),
      getWorkspace: () => createWorkspace(),
      commitWorkspace: vi.fn(),
      getContents: () => "",
      setContents: vi.fn(),
      resetTabDocument: () => false,
      ensureDraftTarget: async () => {},
      adoptRecovery: () => null,
      syncDoc: vi.fn(),
    }

    await loadInitialSettings(host)
    expect(applyTabSize).toHaveBeenCalledWith(4)
  })

  it("hot-applies tabSize to live views when settings are saved via useAppChrome", () => {
    const registry = createEditorRegistry()
    const view = mountEditor(2)
    registry.add(1, view)
    const services = {
      saveSettings: vi.fn(async () => undefined),
      reportError: vi.fn(),
    } as unknown as DesktopServices

    const { result } = renderHook(() => useAppChrome({ services, registry }))
    expect(view.state.tabSize).toBe(2)

    act(() => {
      result.current.handleSaveSettings({ ...DEFAULT_SETTINGS, tabSize: 4 })
    })
    expect(view.state.tabSize).toBe(4)
  })

  it("applies current tabSize when syncEditorSettings catches up a revived view", () => {
    const workspace = createWorkspace()
    const store = createDocumentStore(workspace)
    const registry = createEditorRegistry()
    const scaleRegistry = createDocumentScaleRegistry({ safeModeLines: 50_000, safeModeBytes: 8_000_000 })
    let currentSettings: UserSettings = { ...DEFAULT_SETTINGS, tabSize: 4 }
    const docViews = createDocumentViews({
      services: { reportError: () => {} } as unknown as DesktopServices,
      store,
      registry,
      documentScaleRegistry: scaleRegistry,
      documentIndex: createDocumentIndexClient({ coalesceMs: 0 }),
      editorStatusStore: createEditorStatusStore(),
      recoveryWriter: createRecoveryWriter(),
      getSettings: () => currentSettings,
      getOpenCoordinator: () => ({ openPath: async () => undefined }) as never,
      applyScalePolicy: createEditorScalePolicyApplier({
        registry: scaleRegistry,
        setNotice: () => {},
        requestStats: () => {},
      }),
      setNotice: () => {},
      setSourceMode: () => {},
      setTransientStatus: () => {},
      reportError: () => {},
      scheduleAutosave: () => {},
      commitWorkspace: next => store.setWorkspace(next),
      commitNormalization: next => store.setNormalizationByTab(next),
      invalidateOutline: () => {},
      pendingJump: { current: null },
      pendingFocus: { current: false },
      materializeDelayMs: 0,
    })

    const view = mountEditor(2)
    expect(view.state.tabSize).toBe(2)
    docViews.syncEditorSettings?.(view)
    expect(view.state.tabSize).toBe(4)

    currentSettings = { ...DEFAULT_SETTINGS, tabSize: 2 }
    docViews.syncEditorSettings?.(view)
    expect(view.state.tabSize).toBe(2)
  })
})
