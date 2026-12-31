import { act, renderHook } from "@testing-library/react"
import { EditorView } from "@codemirror/view"
import { afterEach, describe, expect, it, vi } from "vitest"
import { collectSessionPositions, installSessionFlush } from "../src/appSessionFlush"
import { restoreSavedSession, type AppSessionInitHost } from "../src/appSessionInit"
import { createTabLifecycle } from "../src/appTabs"
import type { DesktopServices, RecoveredDraft, RecoveryRecord } from "../src/desktopServices"
import { createDocumentIndexClient } from "../src/documentIndexClient"
import { createDocumentOpen } from "../src/documentOpen"
import { createDocumentScaleRegistry } from "../src/documentScaleRegistry"
import { createDocumentStore } from "../src/documentStore"
import { createDocumentViews, type PendingJumpTarget } from "../src/documentViews"
import { createEditorRegistry } from "../src/editorRegistry"
import { createEditorScalePolicyApplier } from "../src/editorScalePolicy"
import { createEditorStatusStore } from "../src/editorStatusStore"
import { createReadingPositionStore } from "../src/readingPosition"
import { createRecoveryWriter } from "../src/recoveryWriter"
import { openSession, sessionContentLoaded, sessionPath } from "../src/session"
import { parseSessionState, type SavedSessionState } from "../src/sessionRestore"
import { DEFAULT_SETTINGS, type UserSettings } from "../src/settings"
import { useAppLifecycleEffects } from "../src/useAppLifecycleEffects"
import { useShellEffects } from "../src/useShellEffects"
import { createWorkspace } from "../src/workspace"
import { makeFakeDisk } from "./fakeDisk"

interface SharedSessionPersistence {
  savedStateJson: string | null
  readonly files: Record<string, string>
  readonly recoveries: Map<string, RecoveredDraft>
}

function makeLongDoc(label: string, lineCount = 80): string {
  return Array.from({ length: lineCount }, (_, index) => `${label} line ${index + 1} content segment`).join("\n")
}

function createHarness(options: {
  readonly session?: SharedSessionPersistence
  readonly initialSettings?: Partial<UserSettings>
  readonly pendingOpenFiles?: readonly string[]
  readonly sessionLoadGate?: Promise<void>
} = {}) {
  const disk = makeFakeDisk()
  for (const [path, contents] of Object.entries(options.session?.files ?? {})) {
    disk.seed(path, contents)
  }
  const recoveries = options.session?.recoveries ?? new Map<string, RecoveredDraft>()
  let savedStateJson = options.session?.savedStateJson ?? null
  let flushHandler: (() => void | Promise<void>) | null = null
  let settings: UserSettings = { ...DEFAULT_SETTINGS, ...options.initialSettings }
  let pendingFiles = [...(options.pendingOpenFiles ?? [])]

  const store = createDocumentStore(createWorkspace())
  const registry = createEditorRegistry()
  const documentScaleRegistry = createDocumentScaleRegistry({ safeModeLines: 50_000, safeModeBytes: 10_000_000 })
  const documentIndex = createDocumentIndexClient({ coalesceMs: 0 })
  const editorStatusStore = createEditorStatusStore()
  const recoveryWriter = createRecoveryWriter()
  const pendingJump: { current: PendingJumpTarget | null } = { current: null }
  const pendingFocus = { current: false }
  const hostRoot = document.createElement("div")
  document.body.appendChild(hostRoot)
  const hostEls = new Map<number, HTMLDivElement>()

  const syncHosts = () => {
    const activeId = store.getWorkspace().activeId
    const aliveIds = new Set<number>()
    for (const tab of store.getWorkspace().tabs) {
      aliveIds.add(tab.id)
      let el = hostEls.get(tab.id)
      if (!el) {
        el = document.createElement("div")
        el.className = "editor-host"
        hostRoot.appendChild(el)
        hostEls.set(tab.id, el)
        registry.bindHost(tab.id, el)
      }
      el.hidden = tab.id !== activeId
    }
    for (const [tabId, el] of [...hostEls.entries()]) {
      if (aliveIds.has(tabId)) continue
      registry.bindHost(tabId, null)
      el.remove()
      hostEls.delete(tabId)
    }
  }

  const commitWorkspace = (next: ReturnType<typeof store.getWorkspace>) => {
    const prevActive = store.getWorkspace().activeId
    if (next.activeId !== prevActive) registry.saveScrollTop(prevActive)
    store.setWorkspace(next)
    syncHosts()
  }

  const services: DesktopServices = {
    pickOpenPath: async () => null,
    pickSavePath: async () => null,
    allowDocumentAssets: async () => "token",
    allowWorkspaceDir: async folder => ({ kind: "granted", folder }),
    listDir: async () => [],
    readDocument: async path => disk.readDocument(path),
    readDocumentVersion: async path => disk.readDocumentVersion(path),
    saveDocument: async (path, contents, expected) => disk.saveDocument(path, contents, expected),
    writeRecovery: async (key, path, contents, baseFingerprint) => {
      recoveries.set(key, { path, contents, baseFingerprint: baseFingerprint ?? null })
    },
    readRecovery: async key => {
      const entry = recoveries.get(key)
      if (!entry) throw new Error(`missing recovery ${key}`)
      return entry
    },
    listRecoveries: async (): Promise<RecoveryRecord[]> =>
      [...recoveries.entries()].map(([key, value]) => ({ key, label: key, path: value.path })),
    clearRecovery: async key => { recoveries.delete(key) },
    confirmDiscard: () => true,
    confirmClose: () => true,
    getSettings: async () => settings,
    saveSettings: async next => {
      settings = next
      return true
    },
    getSessionState: async () => {
      if (options.sessionLoadGate) await options.sessionLoadGate
      return savedStateJson ? parseSessionState(savedStateJson) : null
    },
    saveSessionState: async (state: SavedSessionState) => {
      savedStateJson = JSON.stringify(state)
      if (options.session) options.session.savedStateJson = savedStateJson
    },
    listenSessionFlush: handler => {
      flushHandler = handler
      return () => { flushHandler = null }
    },
    sessionFlushAck: async () => undefined,
    takePendingOpenFiles: async () => pendingFiles.splice(0),
    reportError: vi.fn(),
  }

  const applyScalePolicy = createEditorScalePolicyApplier({
    registry: documentScaleRegistry,
    setNotice: () => undefined,
    requestStats: () => undefined,
  })

  let openCoordinator!: ReturnType<typeof createDocumentOpen>
  const views = createDocumentViews({
    services,
    store,
    registry,
    documentScaleRegistry,
    documentIndex,
    editorStatusStore,
    recoveryWriter,
    getSettings: () => settings,
    getOpenCoordinator: () => openCoordinator,
    applyScalePolicy,
    setNotice: () => undefined,
    setSourceMode: () => undefined,
    setTransientStatus: () => undefined,
    reportError: vi.fn(),
    scheduleAutosave: () => undefined,
    commitWorkspace,
    commitNormalization: next => store.setNormalizationByTab(next),
    invalidateOutline: () => undefined,
    pendingJump,
    pendingFocus,
    materializeDelayMs: 0,
  })

  const tabs = createTabLifecycle({
    services,
    store,
    registry,
    views,
    documentScaleRegistry,
    documentIndex,
    recoveryWriter,
    tabSaveQueues: new Map(),
    getOpenCoordinator: () => openCoordinator,
    commitWorkspace,
    commitNormalization: next => store.setNormalizationByTab(next),
    commitSaveState: next => store.setSaveStateByTab(next),
    invalidateOutline: () => undefined,
    applyScalePolicy,
    reportError: vi.fn(),
    setOpeningLabel: () => undefined,
    setOpeningProgress: () => undefined,
    revealFolder: () => undefined,
    rememberRecent: () => undefined,
    cancelAutosave: () => undefined,
  })

  openCoordinator = createDocumentOpen({
    services,
    documentScaleRegistry,
    tabSaveQueues: new Map(),
    getWorkspace: () => store.getWorkspace(),
    commitWorkspace,
    getActiveSession: () => store.getActiveSession(),
    getDoc: () => store.getTabDoc(store.getWorkspace().activeId),
    getContents: tabId => store.getTabDoc(tabId),
    setContents: (tabId, contents) => store.setTabDoc(tabId, contents),
    getSaveStates: () => store.getSaveStateByTab(),
    commitSaveState: next => store.setSaveStateByTab(next),
    activateTab: tabs.activateTab,
    resetTabDocument: views.resetTabDocument,
    flushMaterializer: () => views.materializer.flush(),
    syncDoc: views.syncDoc,
    revealFolder: () => undefined,
    rememberRecent: () => undefined,
    expandToPath: async () => undefined,
    reportStatus: () => undefined,
    reportUserError: () => undefined,
    setOpening: () => undefined,
    setOpeningLabel: () => undefined,
    setOpeningProgress: () => undefined,
    setQuickOpenState: () => undefined,
    isMounted: () => true,
  })

  const sessionInitHost: AppSessionInitHost = {
    services,
    documentScaleRegistry,
    registry,
    isMounted: () => true,
    applySpellcheck: () => undefined,
    applyAutoPair: () => undefined,
    getSettingsState: () => settings,
    commitSettings: next => { settings = next },
    commitTheme: () => undefined,
    getWorkspace: () => store.getWorkspace(),
    commitWorkspace,
    getContents: tabId => store.getTabDoc(tabId),
    setContents: (tabId, contents) => store.setTabDoc(tabId, contents),
    resetTabDocument: (session, contents) => views.resetTabDocument(session, contents),
    ensureDraftTarget: tabs.loadDraftTarget,
    adoptRecovery: () => null,
    syncDoc: views.syncDoc,
  }

  const unlistenFlush = installSessionFlush({
    services,
    getWorkspace: () => store.getWorkspace(),
    getContents: tabId => store.getTabDoc(tabId),
    getSessionSaveTimer: () => null,
    clearSessionSaveTimer: () => undefined,
    getSessionSaveInFlight: () => null,
    getRecoveryWriter: () => recoveryWriter,
    flushMaterializer: () => views.materializer.flush(),
    flushLogs: async () => undefined,
    collectPositions: () => collectSessionPositions(store.getWorkspace(), registry, settings.restoreReadingPosition),
  })

  syncHosts()
  views.ensureViews()

  return {
    disk,
    store,
    registry,
    views,
    tabs,
    openCoordinator,
    services,
    sessionInitHost,
    pendingJump,
    documentIndex,
    recoveryWriter,
    mountViews: () => {
      syncHosts()
      views.ensureViews()
    },
    setSettings: (patch: Partial<UserSettings>) => {
      settings = { ...settings, ...patch }
      if (!settings.restoreReadingPosition) registry.clearReadingPositions()
    },
    getSettings: () => settings,
    getSavedSessionJson: () => savedStateJson,
    flushQuit: async () => { await flushHandler?.() },
    dispose: () => {
      unlistenFlush()
      views.materializer.destroy()
      registry.destroyAll()
      documentIndex.dispose()
      hostRoot.remove()
    },
  }
}

type Harness = ReturnType<typeof createHarness>
const activeHarnesses: Harness[] = []

function track(harness: Harness): Harness {
  activeHarnesses.push(harness)
  return harness
}

function setCaret(harness: Harness, tabId: number, line: number, col: number, scrollTop = 0): EditorView {
  const view = harness.registry.getView(tabId)
  if (!view) throw new Error(`missing view for tab ${tabId}`)
  const lineInfo = view.state.doc.line(line)
  view.dispatch({ selection: { anchor: Math.min(lineInfo.to, lineInfo.from + col) } })
  view.scrollDOM.scrollTop = scrollTop
  return view
}

afterEach(() => {
  while (activeHarnesses.length > 0) activeHarnesses.pop()?.dispose()
})

describe("reading position lifecycle integration", () => {
  it("persists open pathed, dirty untitled, and unvisited lazyFile positions across multiple restarts", async () => {
    const shared: SharedSessionPersistence = {
      savedStateJson: null,
      files: {
        "/notes/alpha.md": makeLongDoc("Alpha"),
        "/notes/beta.md": makeLongDoc("Beta"),
      },
      recoveries: new Map(),
    }

    const run1 = track(createHarness({ session: shared }))
    await run1.openCoordinator.openPath("/notes/alpha.md", false)
    run1.mountViews()
    setCaret(run1, run1.store.getWorkspace().activeId, 18, 5)

    await run1.openCoordinator.openPath("/notes/beta.md", true)
    run1.mountViews()
    setCaret(run1, run1.store.getWorkspace().activeId, 26, 7)

    run1.tabs.newTabWithContents(makeLongDoc("Scratch", 40))
    run1.mountViews()
    setCaret(run1, run1.store.getWorkspace().activeId, 12, 4)

    await run1.flushQuit()
    run1.dispose()

    const run2 = track(createHarness({ session: shared }))
    await restoreSavedSession(run2.sessionInitHost)
    run2.mountViews()

    const ws2 = run2.store.getWorkspace()
    expect(run2.registry.captureReadingPosition(ws2.activeId)).toMatchObject({ line: 12, col: 4 })
    const lazyAlpha = ws2.tabs.find(tab => sessionPath(tab) === "/notes/alpha.md")
    expect(lazyAlpha && sessionContentLoaded(lazyAlpha)).toBe(false)

    await run2.flushQuit()
    run2.dispose()

    const run3 = track(createHarness({ session: shared }))
    await restoreSavedSession(run3.sessionInitHost)
    run3.mountViews()
    const alphaTab3 = run3.store.getWorkspace().tabs.find(tab => sessionPath(tab) === "/notes/alpha.md")!
    await run3.tabs.loadLazyTab(alphaTab3)
    run3.tabs.activateTab(alphaTab3.id)
    run3.mountViews()

    expect(run3.registry.captureReadingPosition(alphaTab3.id)).toMatchObject({ line: 18, col: 5 })
  })

  it("remembers closed tab positions, clears origin resets, and preserves live position across same-path reset and evicted discard", async () => {
    const shared: SharedSessionPersistence = {
      savedStateJson: null,
      files: {
        "/notes/report.md": makeLongDoc("Report"),
        "/notes/other.md": makeLongDoc("Other"),
      },
      recoveries: new Map(),
    }
    const harness = track(createHarness({ session: shared }))
    await harness.openCoordinator.openPath("/notes/other.md", false)
    await harness.openCoordinator.openPath("/notes/report.md", true)
    harness.mountViews()
    const reportTabId = harness.store.getWorkspace().activeId
    setCaret(harness, reportTabId, 30, 6)

    const currentTab = harness.store.getActiveSession()
    const snapshot = harness.disk.readDocument("/notes/report.md")
    if (snapshot.kind !== "existing") throw new Error("missing snapshot")
    harness.views.resetTabDocument(openSession(currentTab, snapshot), snapshot.contents)
    expect(harness.registry.captureReadingPosition(reportTabId)).toMatchObject({ line: 30, col: 6 })

    harness.tabs.requestCloseTab(reportTabId)
    await harness.openCoordinator.openPath("/notes/report.md", true)
    harness.mountViews()
    const reopenedId = harness.store.getWorkspace().activeId
    expect(harness.registry.captureReadingPosition(reopenedId)).toMatchObject({ line: 30, col: 6 })

    harness.tabs.activateTab(harness.store.getWorkspace().tabs[0]!.id)
    harness.registry.evictOverBudget({
      activeTabId: harness.store.getWorkspace().activeId,
      isEvictable: () => true,
      flush: () => undefined,
      maxLiveViews: 1,
    })
    expect(harness.registry.isEvicted(reopenedId)).toBe(true)
    harness.registry.discardDetachedState(reopenedId)
    harness.tabs.activateTab(reopenedId)
    harness.mountViews()
    expect(harness.registry.captureReadingPosition(reopenedId)).toMatchObject({ line: 30, col: 6 })

    setCaret(harness, reopenedId, 1, 0, 0)
    harness.tabs.requestCloseTab(reopenedId)
    expect(harness.registry.readingPositions.lookup("/notes/report.md")).toBeUndefined()
  })

  it("respects pendingJump precedence and clears state when restoreReadingPosition is disabled", async () => {
    const shared: SharedSessionPersistence = {
      savedStateJson: null,
      files: { "/notes/jump.md": makeLongDoc("Jump") },
      recoveries: new Map(),
    }
    const harness = track(createHarness({ session: shared }))
    await harness.openCoordinator.openPath("/notes/jump.md", false)
    harness.mountViews()
    setCaret(harness, harness.store.getWorkspace().activeId, 42, 8)
    harness.tabs.requestCloseTab(harness.store.getWorkspace().activeId)

    harness.pendingJump.current = { path: "/notes/jump.md", line: 10 }
    await harness.openCoordinator.openPath("/notes/jump.md", true)
    harness.mountViews()
    harness.views.jumpPending()
    expect(harness.registry.captureReadingPosition(harness.store.getWorkspace().activeId)).toMatchObject({ line: 10, col: 0 })

    harness.setSettings({ restoreReadingPosition: false })
    expect(harness.registry.readingPositions.snapshot()).toEqual({})
    await harness.flushQuit()
    expect(parseSessionState(harness.getSavedSessionJson() ?? "{}")?.readingPositions).toBeUndefined()
  })

  it("gates debounced saveSessionState while slow startup session restore is in flight so readingPositions are never clobbered", async () => {
    vi.useFakeTimers()
    try {
      const priorStore = createReadingPositionStore()
      priorStore.remember("/notes/kept.md", { line: 24, col: 3, topLine: 20, topOffsetPx: 0 })
      const initialSaved = JSON.stringify({
        folder: null,
        openPaths: ["/notes/kept.md"],
        activePath: "/notes/kept.md",
        readingPositions: priorStore.snapshot(),
      } satisfies SavedSessionState)

      let releaseSessionLoad!: () => void
      const sessionLoadGate = new Promise<void>(resolve => { releaseSessionLoad = resolve })
      const shared: SharedSessionPersistence = {
        savedStateJson: initialSaved,
        files: { "/notes/kept.md": makeLongDoc("Kept") },
        recoveries: new Map(),
      }
      const harness = track(createHarness({
        session: shared,
        sessionLoadGate,
      }))
      const mountedRef = { current: false }
      const openExternalRef = { current: (path: string) => harness.openCoordinator.openExternal(path) }

      const { unmount } = renderHook(() => {
        useAppLifecycleEffects({
          services: harness.services, store: harness.store, registry: harness.registry,
          views: harness.views, tabs: harness.tabs, recoveryWriter: harness.recoveryWriter,
          documentScaleRegistry: createDocumentScaleRegistry({ safeModeLines: 50_000, safeModeBytes: 10_000_000 }),
          mountedRef, openExternalRef, updateCoordinatorRef: { current: null },
          updateAdapter: { check: async () => null, relaunch: async () => undefined },
          logUpdateFailure: () => undefined, setUpdateState: () => undefined, setUpdateStatus: () => undefined,
          commitWorkspace: harness.sessionInitHost.commitWorkspace,
          getSettings: harness.getSettings, commitSettings: next => harness.setSettings(next),
          commitTheme: () => undefined, setThemeSyncReady: () => undefined,
          applySpellcheck: () => undefined, applyAutoPair: () => undefined, adoptRecovery: () => null,
          isOpening: () => false, resetDisposed: () => undefined, dispose: () => undefined,
        })
        useShellEffects({
          services: harness.services, registry: harness.registry, views: harness.views,
          statusStore: createEditorStatusStore(), typewriter: false, focusMode: false, sourceMode: false,
          sidebarOpen: true, outlineOpen: false, activeTabId: harness.store.getWorkspace().activeId,
          recentsRef: { current: [] }, setSidebarWidth: () => undefined, setSourceMode: () => undefined,
        })
      })

      await act(async () => {
        await vi.advanceTimersByTimeAsync(1500)
      })
      expect(harness.getSavedSessionJson()).toBe(initialSaved)

      await act(async () => {
        releaseSessionLoad()
        await Promise.resolve()
        await Promise.resolve()
      })
      harness.mountViews()
      expect(harness.registry.captureReadingPosition(harness.store.getWorkspace().activeId)).toMatchObject({
        line: 24,
        col: 3,
      })

      await act(async () => {
        await vi.advanceTimersByTimeAsync(1200)
      })
      const savedAfter = parseSessionState(harness.getSavedSessionJson() ?? "{}")
      expect(savedAfter?.readingPositions).toBeDefined()
      expect(harness.registry.readingPositions.lookup("/notes/kept.md")).toMatchObject({ line: 24, col: 3 })
      unmount()
    } finally {
      vi.useRealTimers()
    }
  })
})
