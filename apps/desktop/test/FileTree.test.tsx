// @vitest-environment happy-dom
import { useRef } from "react"
import { act, fireEvent, render } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"
import { AppCanvas } from "../src/AppCanvas"
import { defaultServices } from "../src/desktopServices"
import { createDocumentScaleRegistry } from "../src/documentScaleRegistry"
import { initialSaveState } from "../src/documentSaveState"
import { createDocumentStore } from "../src/documentStore"
import type { DocumentViews } from "../src/documentViews"
import { createEditorRegistry } from "../src/editorRegistry"
import { emptyFileTree, type VisibleRow } from "../src/fileTreeState"
import type { RecoveryWriter } from "../src/recoveryWriter"
import { createSession, type EditorSession } from "../src/session"
import { DEFAULT_SETTINGS } from "../src/settings"
import type { TabLifecycle } from "../src/appTabs"
import { useDocumentCoordinators, type DocumentCoordinators, type DocumentCoordinatorsHost } from "../src/useDocumentCoordinators"
import type { FindReplaceHandle } from "../src/useFindReplace"
import { useFileTreeScroll, type RevealRequest } from "../src/useFileTreeScroll"
import type { UpdateActions } from "../src/useAppLifecycleEffects"

function makeRows(count: number): VisibleRow[] {
  return Array.from({ length: count }, (_, i) => ({
    entry: { name: `doc-${i}.md`, path: `/notes/doc-${i}.md`, is_dir: false },
    depth: 0,
    expanded: false,
  }))
}

describe("useFileTreeScroll windowing", () => {
  const OriginalResizeObserver = globalThis.ResizeObserver

  afterEach(() => {
    globalThis.ResizeObserver = OriginalResizeObserver
  })

  it("does not re-render when scrollTop changes within the same row window", () => {
    let observerCallback: ResizeObserverCallback | null = null
    globalThis.ResizeObserver = class {
      constructor(cb: ResizeObserverCallback) {
        observerCallback = cb
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver

    const rows = makeRows(100)
    let renders = 0
    let latestWindow = { start: -1, end: -1 }

    function Harness() {
      renders += 1
      const revealRef = useRef<RevealRequest | null>(null)
      const scroll = useFileTreeScroll({
        rows,
        activePath: null,
        draftIndex: -1,
        editToken: null,
        revealRef,
      })
      latestWindow = { start: scroll.windowStart, end: scroll.windowEnd }
      return (
        <div
          ref={scroll.scrollRef}
          data-testid="tree-scroller"
          onScroll={scroll.handleScroll}
        />
      )
    }

    const { getByTestId } = render(<Harness />)
    const scroller = getByTestId("tree-scroller")
    Object.defineProperty(scroller, "clientHeight", { value: 260, configurable: true })

    act(() => {
      observerCallback?.([], {} as ResizeObserver)
    })

    expect(latestWindow).toEqual({ start: 0, end: 20 })

    // Enter [0, 21) window (scrollTop=4 moves row 10 into view), then micro-scroll within it.
    act(() => {
      Object.defineProperty(scroller, "scrollTop", { value: 4, configurable: true })
      fireEvent.scroll(scroller)
    })
    expect(latestWindow).toEqual({ start: 0, end: 21 })
    const settledRenders = renders

    // Scrolling within the same [0, 21) window must not trigger any React re-render.
    for (const scrollTop of [8, 16, 20, 25]) {
      act(() => {
        Object.defineProperty(scroller, "scrollTop", { value: scrollTop, configurable: true })
        fireEvent.scroll(scroller)
      })
      expect(renders, `scrollTop=${scrollTop}, window=${JSON.stringify(latestWindow)}`).toBe(settledRenders)
    }
    expect(latestWindow).toEqual({ start: 0, end: 21 })

    // Crossing into a new window updates state once.
    act(() => {
      Object.defineProperty(scroller, "scrollTop", { value: 394, configurable: true })
      fireEvent.scroll(scroller)
    })
    expect(renders).toBe(settledRenders + 1)
    expect(latestWindow).toEqual({ start: 5, end: 36 })

    // Additional micro-scrolls inside [5, 36) again cause zero re-renders.
    for (const scrollTop of [398, 404, 412]) {
      act(() => {
        Object.defineProperty(scroller, "scrollTop", { value: scrollTop, configurable: true })
        fireEvent.scroll(scroller)
      })
    }
    expect(renders).toBe(settledRenders + 1)
  })
})

function stubFind(): FindReplaceHandle {
  return {
    open: false,
    query: "",
    replacement: "",
    caseSensitive: false,
    regexMode: false,
    wholeWord: false,
    replaceOpen: false,
    index: -1,
    activeMatch: null,
    workerError: null,
    openRef: { current: false },
    goRef: { current: () => {} },
    closeRef: { current: () => {} },
    setOpen: () => {},
    setReplaceOpen: () => {},
    close: () => {},
    clearActiveMatch: () => {},
    go: () => {},
    replaceCurrent: () => {},
    replaceEvery: () => {},
    onQuery: () => {},
    onReplacement: () => {},
    onCaseSensitive: () => {},
    onRegex: () => {},
    onWholeWord: () => {},
  }
}

const stubUpdateActions: UpdateActions = {
  check: () => {},
  download: () => {},
  cancelDownload: () => {},
  hideBanner: () => {},
  revealBanner: () => {},
  dismiss: () => {},
  retry: () => {},
  requestInstall: () => {},
  saveAllAndInstall: () => {},
  relaunch: () => {},
}

describe("AppCanvas bindHost ref stability", () => {
  it("passes referentially stable ref callbacks per tab across re-renders and prunes closed tabs", () => {
    const store = createDocumentStore()
    const baseRegistry = createEditorRegistry()
    const bindHostSpy = vi.fn(baseRegistry.bindHost)
    const registry = { ...baseRegistry, bindHost: bindHostSpy }
    const tab1 = createSession(1)
    const tab2 = createSession(2)

    const makeProps = (tabs: EditorSession[], activeTabId: number, status: string | null) => ({
      services: defaultServices,
      store,
      registry,
      find: stubFind(),
      isSafeMode: () => false,
      tabs,
      activeTabId,
      activeView: null,
      bannerKind: null,
      activeSaveState: initialSaveState(),
      activeNormalization: undefined,
      normalizationBusy: false,
      skippedMarkersMessage: null,
      transientStatus: status,
      largeDocNotice: null,
      updateState: { kind: "idle" as const },
      updateBannerHidden: false,
      updateActions: stubUpdateActions,
      conflict: {
        diffOpenTabId: null,
        diffRefreshed: false,
        conflictFocusToken: 0,
        onConflictAction: () => {},
        onDiffClose: () => {},
        onDiskFingerprintChange: () => {},
      },
      onAcceptNormalization: () => {},
      onKeepOriginalNumbers: () => {},
      onDismissLargeDoc: () => {},
      onFocusBlockedTab: () => {},
      getLocalContents: () => "",
    })

    const { rerender } = render(<AppCanvas {...makeProps([tab1, tab2], 1, null)} />)
    expect(bindHostSpy).toHaveBeenCalledTimes(2)
    expect(bindHostSpy.mock.calls[0]?.[0]).toBe(1)
    expect(bindHostSpy.mock.calls[0]?.[1]).toBeInstanceOf(HTMLDivElement)
    expect(bindHostSpy.mock.calls[1]?.[0]).toBe(2)
    expect(bindHostSpy.mock.calls[1]?.[1]).toBeInstanceOf(HTMLDivElement)

    bindHostSpy.mockClear()
    rerender(<AppCanvas {...makeProps([tab1, tab2], 2, "Saved")} />)
    expect(bindHostSpy).not.toHaveBeenCalled()

    rerender(<AppCanvas {...makeProps([tab2], 2, "Saved")} />)
    expect(bindHostSpy).toHaveBeenCalledTimes(1)
    expect(bindHostSpy).toHaveBeenCalledWith(1, null)
  })
})

describe("useDocumentCoordinators memoization", () => {
  it("preserves coordinator and saveFile references across unrelated parent re-renders", () => {
    const store = createDocumentStore()
    const registry = createEditorRegistry()
    const documentScaleRegistry = createDocumentScaleRegistry({
      safeModeLines: 50_000,
      safeModeBytes: 5 * 1024 * 1024,
    })
    const views = {
      materializer: {
        hasPending: () => false,
        flush: () => {},
        flushTab: () => {},
        schedule: () => {},
        discard: () => {},
        dispose: () => {},
      },
      syncDoc: () => {},
      saveRecovery: () => {},
      pasteOptions: () => ({} as ReturnType<DocumentViews["pasteOptions"]>),
      imageInsertOptions: () => ({} as ReturnType<DocumentViews["imageInsertOptions"]>),
    } as unknown as DocumentViews
    const tabs = {
      newTab: () => {},
      activateTab: () => {},
      requestCloseTab: () => {},
      closeTabInternal: () => true,
    } as unknown as TabLifecycle
    const recoveryWriter = {
      forget: async () => {},
      clearDedup: () => {},
    } as unknown as RecoveryWriter

    const session = store.getActiveSession()
    const updateCoordinatorRef = { current: null }
    const openCoordinatorRef = { current: null }
    const saveFileRef = { current: async () => {} }
    const saveCopyRef = { current: async () => {} }
    const requestCloseTabRef = { current: () => {} }
    const resetTabDocumentRef = { current: () => false }
    const activateTabRef = { current: () => {} }
    const expandToPathRef = { current: async () => {} }
    const sessionRef = { current: session }
    const openingRef = { current: false }
    const mountedRef = { current: true }
    const tabSaveQueues = new Map()
    const operationSeq = { current: 0 }
    const pollReadFailures = new Map<number, string>()
    const treeModelRef = { current: emptyFileTree() }
    const treeErrorSignatures = new Map<string, string>()
    const treePollInFlight = { current: false }
    const pendingListDirs = new Set<string>()
    const pendingFocusRef = { current: false }

    let captured: DocumentCoordinators | null = null
    const baseT = (key: string) => key

    function Harness(props: {
      theme: "light" | "dark"
      customCss: string
      t: (key: string) => string
    }) {
      const host: DocumentCoordinatorsHost = {
        services: defaultServices,
        store,
        registry,
        views,
        tabs,
        documentScaleRegistry,
        recoveryWriter,
        autosaveCancel: () => {},
        settings: { ...DEFAULT_SETTINGS },
        theme: props.theme,
        customCss: props.customCss,
        t: props.t,
        isActiveSafeMode: () => false,
        folder: "/notes",
        updateCoordinatorRef,
        openCoordinatorRef,
        saveFileRef,
        saveCopyRef,
        requestCloseTabRef,
        resetTabDocumentRef,
        activateTabRef,
        expandToPathRef,
        sessionRef,
        openingRef,
        mountedRef,
        tabSaveQueues,
        operationSeq,
        pollReadFailures,
        treeModelRef,
        commitTree: () => {},
        treeErrorSignatures,
        treePollInFlight,
        pendingListDirs,
        pendingFocusRef,
        tabById: id => store.getWorkspace().tabs.find(t => t.id === id),
        commitWorkspace: () => {},
        commitNormalization: () => {},
        commitSaveState: () => {},
        revealFolder: () => {},
        rememberRecent: () => {},
        reportUserError: () => {},
        showTransientStatus: () => {},
        setConflictFocusToken: () => {},
        onSkippedMarkers: () => {},
        setTheme: () => {},
        setCustomCss: () => {},
        setFocusMode: () => {},
        setSettingsOpen: () => {},
        setSidebarOpen: () => {},
        setOutlineOpen: () => {},
        setTypewriter: () => {},
        setAboutOpen: () => {},
        setOpeningLabel: () => {},
        setOpeningProgress: () => {},
        setQuickOpenState: () => {},
        clearRecents: () => {},
      }
      captured = useDocumentCoordinators(host)
      return null
    }

    const { rerender } = render(<Harness theme="light" customCss="" t={baseT} />)
    const first = captured!

    rerender(<Harness theme="dark" customCss="" t={baseT} />)
    const second = captured!

    expect(second.saveFile).toBe(first.saveFile)
    expect(second.saveCopy).toBe(first.saveCopy)
    expect(second.pollFileTabs).toBe(first.pollFileTabs)
    expect(second.treeActions).toBe(first.treeActions)
    expect(second.acceptNormalization).toBe(first.acceptNormalization)
    expect(second.keepOriginalNumbers).toBe(first.keepOriginalNumbers)
    expect(second.openRecent).toBe(first.openRecent)
    expect(second.openFile).toBe(first.openFile)
    expect(second.chooseFolder).toBe(first.chooseFolder)
    expect(second.commands).toBe(first.commands)

    // Changing customCss or t updates commands while keeping save/tree/normalization handlers cached.
    rerender(<Harness theme="dark" customCss="body {}" t={key => `fr:${key}`} />)
    const third = captured!
    expect(third.saveFile).toBe(first.saveFile)
    expect(third.treeActions).toBe(first.treeActions)
    expect(third.commands).not.toBe(first.commands)
    expect(third.commands[0]?.label).toMatch(/^fr:/)
  })
})
