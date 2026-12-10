import { Text } from "@codemirror/state"
import { EditorView } from "@codemirror/view"
import { describe, expect, it, vi } from "vitest"
import { createDocumentIndexClient } from "../src/documentIndexClient"
import { createDocumentScaleRegistry } from "../src/documentScaleRegistry"
import { createDocumentStore } from "../src/documentStore"
import { createDocumentViews, type PendingJumpTarget } from "../src/documentViews"
import { createEditorRegistry } from "../src/editorRegistry"
import { createEditorScalePolicyApplier } from "../src/editorScalePolicy"
import { createEditorStatusStore } from "../src/editorStatusStore"
import { DEFAULT_SETTINGS } from "../src/settings"
import { createRecoveryWriter } from "../src/recoveryWriter"
import { createFileSession } from "../src/session"
import { addTab, createWorkspace, focusTab } from "../src/workspace"
import type { DesktopServices } from "../src/desktopServices"

describe("documentViews resetTabDocument safe-mode latch", () => {
  it("exits safe mode on reload/restore after a large paste latched liveBytesByTab", () => {
    const workspace = createWorkspace()
    const tab = workspace.tabs[0]
    const store = createDocumentStore(workspace)
    const registry = createEditorRegistry()
    const scaleRegistry = createDocumentScaleRegistry({ safeModeLines: 50_000, safeModeBytes: 1_000 })
    const statusStore = createEditorStatusStore()
    const services = {
      writeRecovery: async () => undefined,
      clearRecovery: async () => undefined,
      reportError: () => undefined,
      openExternal: async () => undefined,
    } as unknown as DesktopServices
    const applyScalePolicy = createEditorScalePolicyApplier({
      registry: scaleRegistry,
      setNotice: () => undefined,
      requestStats: () => undefined,
    })

    const host = document.createElement("div")
    document.body.appendChild(host)
    registry.bindHost(tab.id, host)

    const views = createDocumentViews({
      services,
      store,
      registry,
      documentScaleRegistry: scaleRegistry,
      documentIndex: createDocumentIndexClient({ coalesceMs: 0 }),
      editorStatusStore: statusStore,
      recoveryWriter: createRecoveryWriter(),
      getSettings: () => DEFAULT_SETTINGS,
      getOpenCoordinator: () => ({ openPath: async () => undefined }) as never,
      applyScalePolicy,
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

    try {
      views.ensureViews()
      const view = registry.getView(tab.id) as EditorView
      expect(view).toBeTruthy()

      // Simulate a large paste latching liveBytesByTab above safeModeBytes.
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: "x".repeat(2_000) } })
      applyScalePolicy(view, tab.id)
      expect(scaleRegistry.isSafeMode(tab.id)).toBe(true)

      // Reload disk / draft adoption / snapshot restore via resetTabDocument without setBytes.
      const reloaded = {
        ...tab,
        documentId: tab.documentId + 1,
        persistence: { kind: "untitled" as const, savedContents: "small" },
      }
      expect(views.resetTabDocument(reloaded, "small")).toBe(true)
      expect(scaleRegistry.isSafeMode(tab.id)).toBe(false)
    } finally {
      registry.destroyAll()
      host.remove()
    }
  })

  it("commits full state and returns true when resetting an evicted tab, but returns false on pre-mount tabs", () => {
    const base = createWorkspace()
    const tab2 = createFileSession(base.nextId, "/notes/b.md", "old", { resolvedPath: "/notes/b.md", fingerprint: "fp-b" })
    const workspace = addTab(base, tab2)
    const store = createDocumentStore(workspace)
    store.setTabDoc(tab2.id, "old")
    const registry = createEditorRegistry()
    const scaleRegistry = createDocumentScaleRegistry({ safeModeLines: 50_000, safeModeBytes: 1_000 })
    const invalidateOutline = vi.fn()
    const services = {
      writeRecovery: async () => undefined,
      clearRecovery: async () => undefined,
      reportError: () => undefined,
      openExternal: async () => undefined,
    } as unknown as DesktopServices
    const applyScalePolicy = createEditorScalePolicyApplier({
      registry: scaleRegistry,
      setNotice: () => undefined,
      requestStats: () => undefined,
    })

    const host1 = document.createElement("div")
    const host2 = document.createElement("div")
    document.body.append(host1, host2)

    const views = createDocumentViews({
      services,
      store,
      registry,
      documentScaleRegistry: scaleRegistry,
      documentIndex: createDocumentIndexClient({ coalesceMs: 0 }),
      editorStatusStore: createEditorStatusStore(),
      recoveryWriter: createRecoveryWriter(),
      getSettings: () => DEFAULT_SETTINGS,
      getOpenCoordinator: () => ({ openPath: async () => undefined }) as never,
      applyScalePolicy,
      setNotice: () => undefined,
      setSourceMode: () => undefined,
      setTransientStatus: () => undefined,
      reportError: () => undefined,
      scheduleAutosave: () => undefined,
      commitWorkspace: next => store.setWorkspace(next),
      commitNormalization: next => store.setNormalizationByTab(next),
      invalidateOutline,
      pendingJump: { current: null },
      pendingFocus: { current: false },
      materializeDelayMs: 0,
    })

    try {
      // Pre-mount startup tab (neither live view nor evicted): returns false without committing.
      expect(views.resetTabDocument(tab2, "pre-mount")).toBe(false)
      expect(store.getTabDoc(tab2.id)).toBe("old")

      // Mount both tabs, latch safe mode on tab2, then evict tab2.
      registry.bindHost(base.tabs[0].id, host1)
      registry.bindHost(tab2.id, host2)
      views.ensureViews()
      scaleRegistry.classify(tab2.id, 1, 2_000)
      expect(scaleRegistry.isSafeMode(tab2.id)).toBe(true)

      registry.evictOverBudget({
        activeTabId: base.tabs[0].id,
        isEvictable: () => true,
        flush: () => undefined,
        maxLiveViews: 1,
      })
      expect(registry.isEvicted(tab2.id)).toBe(true)

      // Reset evicted tab (with same documentId as Version History restore does + a staged docText).
      const replacementText = Text.of(["fresh line 1", "fresh line 2"])
      expect(views.resetTabDocument(tab2, "fresh line 1\nfresh line 2", replacementText)).toBe(true)

      const updatedTab2 = store.getWorkspace().tabs.find(item => item.id === tab2.id)!
      expect(updatedTab2.documentId).toBeGreaterThan(tab2.documentId)
      expect(store.getTabDoc(tab2.id)).toBe("fresh line 1\nfresh line 2")
      expect(invalidateOutline).toHaveBeenCalledWith(tab2.id)
      expect(scaleRegistry.evaluate(tab2.id, 2).safeMode).toBe(false)
      expect(scaleRegistry.takeText(tab2.id)).toBe(replacementText)
      expect(registry.isEvicted(tab2.id)).toBe(true)
    } finally {
      registry.destroyAll()
      host1.remove()
      host2.remove()
    }
  })

  it("jumpPending targets the matching tab/path, clamps line numbers, and scrolls into view", () => {
    const base = createWorkspace()
    const tabA = createFileSession(base.tabs[0].id, "/notes/a.md", "a1\na2", { resolvedPath: "/notes/a.md", fingerprint: "fp-a" })
    const tabB = createFileSession(base.nextId, "/notes/b.md", "b1\nb2\nb3", { resolvedPath: "/notes/b.md", fingerprint: "fp-b" })
    const workspace = focusTab(addTab({ ...base, tabs: [tabA] }, tabB), tabA.id)
    const store = createDocumentStore(workspace)
    store.setTabDoc(tabA.id, "a1\na2")
    store.setTabDoc(tabB.id, "b1\nb2\nb3")
    const registry = createEditorRegistry()
    const scaleRegistry = createDocumentScaleRegistry({ safeModeLines: 50_000, safeModeBytes: 8_000_000 })
    const pendingJump: { current: PendingJumpTarget | null } = {
      current: { line: 99, path: "/notes/b.md" },
    }
    const hostA = document.createElement("div")
    const hostB = document.createElement("div")
    document.body.append(hostA, hostB)
    registry.bindHost(tabA.id, hostA)
    registry.bindHost(tabB.id, hostB)

    const views = createDocumentViews({
      services: { reportError: () => undefined } as unknown as DesktopServices,
      store,
      registry,
      documentScaleRegistry: scaleRegistry,
      documentIndex: createDocumentIndexClient({ coalesceMs: 0 }),
      editorStatusStore: createEditorStatusStore(),
      recoveryWriter: createRecoveryWriter(),
      getSettings: () => DEFAULT_SETTINGS,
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
      pendingFocus: { current: false },
      materializeDelayMs: 0,
    })

    try {
      views.ensureViews()
      const viewA = registry.getView(tabA.id)!
      const viewB = registry.getView(tabB.id)!
      // Active tab is /notes/a.md: jump for /notes/b.md must wait and leave tabA at 0.
      expect(viewA.state.selection.main.head).toBe(0)
      expect(pendingJump.current).toEqual({ line: 99, path: "/notes/b.md" })

      // Switch to /notes/b.md and invoke jumpPending: clamps line 99 -> line 3 with scrollIntoView: true.
      const dispatchSpy = vi.spyOn(viewB, "dispatch")
      store.setWorkspace(focusTab(store.getWorkspace(), tabB.id))
      registry.setActiveView(tabB.id)
      views.jumpPending()
      expect(pendingJump.current).toBeNull()
      expect(dispatchSpy).toHaveBeenCalledWith(expect.objectContaining({
        selection: { anchor: viewB.state.doc.line(3).from },
        scrollIntoView: true,
      }))
    } finally {
      registry.destroyAll()
      hostA.remove()
      hostB.remove()
    }
  })
})
