import { act, renderHook } from "@testing-library/react"
import { EditorView } from "@codemirror/view"
import { afterEach, describe, expect, it, vi } from "vitest"
import { createDocumentIndexClient } from "../src/documentIndexClient"
import { createDocumentScaleRegistry } from "../src/documentScaleRegistry"
import { createDocumentStore } from "../src/documentStore"
import { createDocumentViews } from "../src/documentViews"
import { createEditor, type CreateEditorOptions } from "../src/Editor"
import { createEditorRegistry } from "../src/editorRegistry"
import { createEditorScalePolicyApplier } from "../src/editorScalePolicy"
import { createEditorStatusStore } from "../src/editorStatusStore"
import { createRecoveryWriter } from "../src/recoveryWriter"
import { DEFAULT_SETTINGS, type UserSettings } from "../src/settings"
import { createTabLifecycle } from "../src/appTabs"
import { createSession } from "../src/session"
import { createWorkspace } from "../src/workspace"
import { useShellEffects } from "../src/useShellEffects"
import type { DesktopServices } from "../src/desktopServices"

const viewsToDestroy: EditorView[] = []

afterEach(() => {
  for (const view of viewsToDestroy.splice(0)) {
    view.dom.parentElement?.remove()
    view.destroy()
  }
})

function makeDocViews(options: {
  getSettings: () => UserSettings
  store?: ReturnType<typeof createDocumentStore>
  registry?: ReturnType<typeof createEditorRegistry>
}) {
  const store = options.store ?? createDocumentStore(createWorkspace())
  const registry = options.registry ?? createEditorRegistry()
  const scaleRegistry = createDocumentScaleRegistry({ safeModeLines: 50_000, safeModeBytes: 8_000_000 })
  const pendingJump = { current: null as { line: number; tabId?: number; path?: string } | null }
  const pendingFocus = { current: false }
  const docViews = createDocumentViews({
    services: { reportError: vi.fn() } as unknown as DesktopServices,
    store,
    registry,
    documentScaleRegistry: scaleRegistry,
    documentIndex: createDocumentIndexClient({ coalesceMs: 0 }),
    editorStatusStore: createEditorStatusStore(),
    recoveryWriter: createRecoveryWriter(),
    getSettings: options.getSettings,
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
    pendingJump,
    pendingFocus,
    materializeDelayMs: 0,
  })
  return { store, registry, scaleRegistry, docViews, pendingJump, pendingFocus }
}

describe("syncEditorSettings coalescing", () => {
  it("dispatches at most one combined transaction when catching up a view", () => {
    let settings: UserSettings = { ...DEFAULT_SETTINGS }
    const { docViews } = makeDocViews({ getSettings: () => settings })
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
      spellcheck: settings.spellcheck,
      autoPair: settings.autoPair,
      tabSize: settings.tabSize,
    } satisfies CreateEditorOptions)
    viewsToDestroy.push(view)

    settings = {
      ...DEFAULT_SETTINGS,
      spellcheck: !DEFAULT_SETTINGS.spellcheck,
      autoPair: { ...DEFAULT_SETTINGS.autoPair, brackets: !DEFAULT_SETTINGS.autoPair.brackets },
      tabSize: DEFAULT_SETTINGS.tabSize === 4 ? 2 : 4,
    }
    const dispatchSpy = vi.spyOn(view, "dispatch")

    docViews.syncEditorSettings?.(view)

    expect(dispatchSpy).toHaveBeenCalledTimes(1)
    expect(view.contentDOM.getAttribute("spellcheck")).toBe(settings.spellcheck ? "true" : "false")
    expect(view.state.tabSize).toBe(settings.tabSize)
  })
})

describe("deferred reviveEvicted ordering", () => {
  it("skips syncEditorSettings on fresh createEditor revive and defers construction until host is unhidden in useLayoutEffect", () => {
    const tab1 = createSession(1)
    const tab2 = createSession(2)
    const workspace = {
      tabs: [tab1, tab2],
      activeId: tab1.id,
      nextId: 3,
      folder: null,
    }
    const store = createDocumentStore(workspace)
    store.setTabDoc(tab1.id, "one")
    store.setTabDoc(tab2.id, "line 1\nline 2\nline 3")
    let settings: UserSettings = { ...DEFAULT_SETTINGS }
    const { registry, scaleRegistry, docViews, pendingJump, pendingFocus } = makeDocViews({
      getSettings: () => settings,
      store,
    })

    const host1 = document.createElement("div")
    const host2 = document.createElement("div")
    host1.hidden = false
    host2.hidden = true
    document.body.append(host1, host2)
    registry.bindHost(tab1.id, host1)
    registry.bindHost(tab2.id, host2)

    const view1 = createEditor(host1, docViews.editorOptions("one", tab1.id, tab1.documentId))
    const view2 = createEditor(host2, docViews.editorOptions("line 1\nline 2\nline 3", tab2.id, tab2.documentId))
    viewsToDestroy.push(view1, view2)
    registry.add(tab1.id, view1)
    registry.add(tab2.id, view2)
    registry.setActiveView(tab1.id)

    // Evict tab 2 while hidden, then drop detachedState so revive takes the fresh createEditor path.
    view2.scrollDOM.scrollTop = 180
    registry.saveScrollTop(tab2.id)
    registry.evictOverBudget({
      activeTabId: tab1.id,
      isEvictable: () => true,
      flush: () => undefined,
      maxLiveViews: 1,
    })
    registry.discardDetachedState(tab2.id)
    // Put a non-zero scrollTop back for tab2 via a second eviction or spy on restoreScrollTop.
    const restoreScrollSpy = vi.spyOn(registry, "restoreScrollTop")
    const syncSettingsSpy = vi.spyOn(docViews, "syncEditorSettings")

    const lifecycle = createTabLifecycle({
      services: { reportError: vi.fn() } as unknown as DesktopServices,
      store,
      registry,
      views: docViews,
      documentScaleRegistry: scaleRegistry,
      documentIndex: createDocumentIndexClient({ coalesceMs: 0 }),
      recoveryWriter: createRecoveryWriter(),
      tabSaveQueues: new Map(),
      getOpenCoordinator: () => ({ openPath: async () => undefined }) as never,
      commitWorkspace: next => store.setWorkspace(next),
      commitNormalization: next => store.setNormalizationByTab(next),
      commitSaveState: next => store.setSaveStateByTab(next),
      invalidateOutline: () => undefined,
      applyScalePolicy: () => undefined,
      reportError: () => undefined,
      setOpeningLabel: () => undefined,
      setOpeningProgress: () => undefined,
      revealFolder: () => undefined,
      rememberRecent: () => undefined,
      cancelAutosave: () => undefined,
    })

    const statusStore = createEditorStatusStore()
    const { rerender } = renderHook(
      ({ activeTabId }: { activeTabId: number }) => useShellEffects({
        services: {} as DesktopServices,
        registry,
        statusStore,
        typewriter: false,
        focusMode: false,
        sourceMode: false,
        sidebarOpen: true,
        outlineOpen: false,
        activeTabId,
        recentsRef: { current: [] },
        setSidebarWidth: () => undefined,
        setSourceMode: () => undefined,
      }),
      { initialProps: { activeTabId: tab1.id } },
    )

    const events: string[] = []
    restoreScrollSpy.mockImplementation(tabId => {
      events.push(`restoreScrollTop:${tabId}:hidden=${host2.hidden}`)
    })
    const jumpSpy = vi.spyOn(docViews, "jumpPending").mockImplementation(() => {
      events.push(`jumpPending:hasView=${Boolean(registry.getView(tab2.id))}`)
    })
    const focusSpy = vi.spyOn(docViews, "focusPendingEditor").mockImplementation(() => {
      events.push(`focusPendingEditor:hasView=${Boolean(registry.getView(tab2.id))}`)
    })

    settings = { ...DEFAULT_SETTINGS, tabSize: 2 }
    pendingJump.current = { line: 2, tabId: tab2.id }
    pendingFocus.current = true

    // While host2 is still hidden, activateTab defers view construction.
    act(() => {
      lifecycle.activateTab(tab2.id)
    })
    expect(registry.getView(tab2.id)).toBeUndefined()
    expect(events).toEqual([])

    // Simulate React un-hiding host2 and re-running useShellEffects for activeTabId=2.
    host1.hidden = true
    host2.hidden = false
    act(() => {
      rerender({ activeTabId: tab2.id })
    })

    const revived = registry.getView(tab2.id)
    expect(revived).toBeDefined()
    viewsToDestroy.push(revived!)
    expect(revived!.state.tabSize).toBe(2)
    // Fresh createEditor already constructed with current settings: 0 syncEditorSettings calls.
    expect(syncSettingsSpy).not.toHaveBeenCalled()
    expect(events).toEqual([
      `restoreScrollTop:${tab2.id}:hidden=false`,
      "jumpPending:hasView=true",
      "focusPendingEditor:hasView=true",
    ])

    jumpSpy.mockRestore()
    focusSpy.mockRestore()
  })
})
