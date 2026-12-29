import { createElement } from "react"
import { describe, expect, it, vi } from "vitest"
import { act, render } from "@testing-library/react"
import {
  createDocumentStore,
  useActiveTabDoc,
  useDirtyTabIds,
  useNormalizationByTab,
  useSaveStateByTab,
  useStatsEpoch,
  useWorkspace,
  type DocumentStore,
} from "../src/documentStore"
import { createDocumentIndexClient, INDEX_EAGER_MAX_CHARS } from "../src/documentIndexClient"
import { useDocumentStats } from "../src/useDocumentStats"
import { createFileSession, createSession, openSession } from "../src/session"
import { addTab, createWorkspace, focusTab, replaceTabSession, replaceTabs } from "../src/workspace"
import { applyDivergence, initialSaveState } from "../src/documentSaveState"
import { versionFor } from "./fakeDisk"

function seededStore() {
  const workspace = replaceTabs(createWorkspace(), [
    createFileSession(1, "/a.md", "disk a", versionFor("/a.md", "disk a")),
    createFileSession(2, "/b.md", "disk b", versionFor("/b.md", "disk b")),
  ])
  return createDocumentStore(workspace)
}

describe("document store dirty projection", () => {
  it("keeps the very same dirtyTabIds array while a dirty tab keeps changing", () => {
    const store = seededStore()
    store.setTabDoc(1, "edited a")
    const dirty = store.getDirtyTabIds()
    expect(dirty).toEqual([1])

    for (let index = 0; index < 20; index++) {
      store.setTabDoc(1, `edited a ${index}`)
      expect(store.getDirtyTabIds()).toBe(dirty)
    }
    expect(store.getWorkspace()).toBeDefined()
  })

  it("rebuilds the array exactly once when a tab's dirty boolean flips", () => {
    const store = seededStore()
    const clean = store.getDirtyTabIds()
    expect(clean).toEqual([])

    store.setTabDoc(1, "edited a")
    const afterEdit = store.getDirtyTabIds()
    expect(afterEdit).not.toBe(clean)
    expect(afterEdit).toEqual([1])

    store.setTabDoc(1, "disk a")
    expect(store.getDirtyTabIds()).toEqual([])
  })

  it("drops a closed tab from the projection and keeps the survivors stable", () => {
    const store = seededStore()
    store.setTabDoc(1, "edited a")
    store.setTabDoc(2, "edited b")
    expect(store.getDirtyTabIds()).toEqual([1, 2])
    const survivor = store.getDirtyTabIds()

    store.setWorkspace(replaceTabs(store.getWorkspace(), [
      createSession(3),
    ]))
    expect(store.getDirtyTabIds()).toEqual([])
    expect(store.getDirtyTabIds()).not.toBe(survivor)

    store.setWorkspace(addTab(store.getWorkspace(), createSession(4)))
    expect(store.getDirtyTabIds()).toEqual([])
  })

  it("recomputes when a save moves the disk baseline", () => {
    const store = seededStore()
    store.setTabDoc(1, "edited a")
    expect(store.isTabDirty(1)).toBe(true)

    const tab = store.getWorkspace().tabs.find(item => item.id === 1)!
    store.setWorkspace({
      ...store.getWorkspace(),
      tabs: store.getWorkspace().tabs.map(item => item.id === tab.id
        ? createFileSession(1, "/a.md", "edited a", versionFor("/a.md", "edited a"))
        : item),
    })
    expect(store.isTabDirty(1)).toBe(false)
    expect(store.isTabDirty(2)).toBe(false)
  })

  it("notifies on every mutation but never for a no-op write", () => {
    const store = seededStore()
    const listener = vi.fn()
    const unsubscribe = store.subscribe(listener)

    store.setTabDoc(1, "edited a")
    expect(listener).toHaveBeenCalledTimes(1)
    store.setTabDoc(1, "edited a")
    expect(listener).toHaveBeenCalledTimes(1)

    store.bumpDocVersion(1)
    expect(store.getDocVersion(1)).toBe(1)
    expect(listener).toHaveBeenCalledTimes(2)

    unsubscribe()
    store.setTabDoc(1, "later")
    expect(listener).toHaveBeenCalledTimes(2)
  })

  it("tracks save states and normalization by reference", () => {
    const store = seededStore()
    const listener = vi.fn()
    store.subscribe(listener)

    const saveStates = { 1: initialSaveState() }
    store.setSaveStateByTab(saveStates)
    expect(store.getSaveStateByTab()).toBe(saveStates)
    store.setSaveStateByTab(saveStates)
    expect(listener).toHaveBeenCalledTimes(1)

    store.setNormalizationByTab({ 2: { notice: { id: 1, markerCount: 2 } as never, action: "idle" } })
    expect(store.getNormalizationByTab()[2]).toBeDefined()
    expect(listener).toHaveBeenCalledTimes(2)
  })

  it("exposes the active session and per-tab text through getters", () => {
    const store = seededStore()
    store.setTabDoc(2, "typed into 2")
    expect(store.getTabDoc(2)).toBe("typed into 2")
    expect(store.getTabDoc(999)).toBe("")
    expect(store.getActiveSession().id).toBe(store.getWorkspace().activeId)
    expect(store.docs().get(2)).toBe("typed into 2")

    store.deleteTabDoc(2)
    expect(store.getTabDoc(2)).toBe("")
    expect(store.getDocVersion(2)).toBe(0)
  })

  it("never wakes React selector hooks on bumpDocVersion while still notifying store.subscribe", () => {
    const store = seededStore()
    const subscribeSpy = vi.fn()
    store.subscribe(subscribeSpy)
    const subscribeStateSpy = vi.fn()
    const onRender = vi.fn()

    function Probe({ s }: { s: DocumentStore }) {
      onRender()
      useWorkspace(s)
      useDirtyTabIds(s)
      useActiveTabDoc(s)
      useSaveStateByTab(s)
      useNormalizationByTab(s)
      useStatsEpoch(s)
      return null
    }

    const { unmount } = render(createElement(Probe, { s: store }))
    const unsubState = store.subscribeState(subscribeStateSpy)
    const rendersAfterMount = onRender.mock.calls.length

    act(() => {
      store.bumpDocVersion(1)
      store.bumpDocVersion(1)
      store.setDocVersion(2, 5)
    })

    expect(subscribeSpy).toHaveBeenCalledTimes(3)
    expect(subscribeStateSpy).toHaveBeenCalledTimes(0)
    expect(onRender).toHaveBeenCalledTimes(rendersAfterMount)

    unsubState()
    unmount()
  })

  it("ignores setTabDoc for tabs not yet in workspace and preserves NO_TABS identity", () => {
    const store = seededStore()
    const initialEmpty = store.getDirtyTabIds()
    store.setTabDoc(999, "staged before workspace commit")
    expect(store.getDirtyTabIds()).toBe(initialEmpty)

    store.setTabDoc(1, "edited a")
    expect(store.getDirtyTabIds()).toEqual([1])
    store.setTabDoc(1, "disk a")
    expect(store.getDirtyTabIds()).toBe(initialEmpty)
  })
})

describe("document store merge reviews", () => {
  const merged = { before: "a", after: "b", kind: "merged" as const }
  const restored = { before: "b", after: "c", kind: "restored" as const }

  it("sets, overwrites and clears a tab's review", () => {
    const store = seededStore()
    const listener = vi.fn()
    store.subscribeState(listener)
    expect(store.getMergeReview(1)).toBeNull()

    store.setMergeReview(1, merged)
    expect(store.getMergeReview(1)).toBe(merged)
    expect(listener).toHaveBeenCalledTimes(1)

    store.setMergeReview(1, restored)
    expect(store.getMergeReview(1)).toBe(restored)
    expect(listener).toHaveBeenCalledTimes(2)

    store.clearMergeReview(1)
    expect(store.getMergeReview(1)).toBeNull()
    expect(listener).toHaveBeenCalledTimes(3)
  })

  it("never notifies for a clear that changes nothing", () => {
    const store = seededStore()
    const listener = vi.fn()
    store.subscribeState(listener)

    store.clearMergeReview(1)
    expect(listener).not.toHaveBeenCalled()

    store.setMergeReview(1, merged)
    store.setMergeReview(1, merged)
    store.clearMergeReview(1)
    store.clearMergeReview(1)
    expect(listener).toHaveBeenCalledTimes(2)
  })

  it("drops the review with the tab doc, even without one", () => {
    const store = seededStore()
    store.setMergeReview(1, merged)
    store.deleteTabDoc(1)
    expect(store.getMergeReview(1)).toBeNull()

    store.setMergeReview(3, merged)
    store.deleteTabDoc(3)
    expect(store.getMergeReview(3)).toBeNull()
    expect(store.getTabDoc(3)).toBe("")
  })

  it("drops the review when the tab loads another document or enters a conflict", () => {
    const store = seededStore()
    store.setMergeReview(1, merged)
    expect(store.getMergeReview(1)).toBe(merged)

    const current = store.getWorkspace()
    const reloaded = openSession(current.tabs[0]!, {
      requestedPath: "/other.md",
      contents: "other",
      version: versionFor("/other.md", "other"),
    })
    store.setWorkspace(replaceTabSession(current, reloaded))
    expect(store.getMergeReview(1)).toBeNull()

    store.setMergeReview(1, restored)
    expect(store.getMergeReview(1)).toBe(restored)
    store.setSaveStateByTab({
      1: applyDivergence(initialSaveState(), {
        kind: "deletedExternally",
        localSnapshot: "other",
      }),
    })
    expect(store.getMergeReview(1)).toBeNull()
  })
})

describe("useDocumentStats safe-mode subscription and tab reset", () => {
  it("attaches zero doc/version listeners during safe-mode edits and resets statsRequested on tab switch", () => {
    vi.useFakeTimers()
    try {
      const store = seededStore()
      const subscribeSpy = vi.spyOn(store, "subscribe")
      const renders = vi.fn()
      let latest: ReturnType<typeof useDocumentStats> | null = null

      function StatsProbe({ s }: { s: DocumentStore }) {
        renders()
        latest = useDocumentStats({ store: s, isSafeMode: () => true })
        return null
      }

      const { unmount } = render(createElement(StatsProbe, { s: store }))
      expect(latest!.stats).toBeNull()
      expect(subscribeSpy).not.toHaveBeenCalled()
      const rendersAfterMount = renders.mock.calls.length

      act(() => {
        store.bumpDocVersion(1)
        store.setTabDoc(1, "one two three")
      })
      act(() => { vi.advanceTimersByTime(500) })
      expect(renders).toHaveBeenCalledTimes(rendersAfterMount)
      expect(latest!.stats).toBeNull()

      act(() => { latest!.requestStats() })
      expect(latest!.stats).toEqual({ words: 3, chars: 13 })

      act(() => { store.setWorkspace(focusTab(store.getWorkspace(), 2)) })
      expect(latest!.stats).toBeNull()

      act(() => { store.setWorkspace(focusTab(store.getWorkspace(), 1)) })
      expect(latest!.stats).toBeNull()

      unmount()
    } finally {
      vi.useRealTimers()
    }
  })

  it("returns null for deferred non-safe-mode documents until stats are requested and triggers ensureIndexed", () => {
    vi.useFakeTimers()
    try {
      const store = seededStore()
      const huge = `${"word ".repeat(500)}\n`.repeat(Math.ceil((INDEX_EAGER_MAX_CHARS + 1_000) / 2_501))
      store.setTabDoc(1, huge)
      const documentIndex = createDocumentIndexClient({ coalesceMs: 0 })
      const ensureSpy = vi.spyOn(documentIndex, "ensureIndexed")
      const active = store.getActiveSession()
      documentIndex.openDocument({
        tabId: active.id,
        documentId: active.documentId,
        version: 0,
        doc: huge,
        active: true,
        readDoc: () => store.getTabDoc(active.id),
      })

      let latest: ReturnType<typeof useDocumentStats> | null = null
      function StatsProbe() {
        latest = useDocumentStats({
          store,
          documentIndex,
          isSafeMode: () => false,
        })
        return null
      }

      const { unmount } = render(createElement(StatsProbe))
      expect(latest!.stats).toBeNull()
      expect(latest!.canRequestStats).toBe(true)

      act(() => { latest!.requestStats() })
      expect(ensureSpy).toHaveBeenCalledWith(active.id)
      expect(latest!.stats).not.toBeNull()
      expect(latest!.stats!.words).toBeGreaterThan(100_000)

      store.setTabDoc(1, "# Normal\n\nhello world")
      documentIndex.openDocument({
        tabId: active.id,
        documentId: active.documentId + 1,
        version: 0,
        doc: "# Normal\n\nhello world",
        active: true,
        readDoc: () => store.getTabDoc(active.id),
      })
      act(() => {
        store.setWorkspace({
          ...store.getWorkspace(),
          tabs: store.getWorkspace().tabs.map(tab => (
            tab.id === active.id ? { ...tab, documentId: active.documentId + 1 } : tab
          )),
        })
      })
      expect(latest!.stats).toBeNull()
      expect(latest!.canRequestStats).toBe(false)

      unmount()
      documentIndex.dispose()
    } finally {
      vi.useRealTimers()
    }
  })
})
