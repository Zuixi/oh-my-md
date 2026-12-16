import { describe, expect, it, vi } from "vitest"
import { EditorState, Text } from "@codemirror/state"
import { EditorView } from "@codemirror/view"
import { history, undo } from "@codemirror/commands"
import { editorExtensions, isLivePreview, setLivePreview } from "@omd/engine"
import {
  MAX_DETACHED_STATE_CHARS,
  MAX_LIVE_EDITOR_VIEWS,
  createEditorRegistry,
} from "../src/editorRegistry"

interface FakeView {
  readonly view: EditorView
  readonly destroyed: () => boolean
  readonly dispatch: ReturnType<typeof vi.fn>
}

function fakeView(text: string, anchor = 0, head = 0, scrollTop = 0): FakeView {
  let destroyed = false
  const dispatch = vi.fn()
  const view = {
    state: {
      doc: { length: text.length, toString: () => text },
      selection: { main: { anchor, head } },
    },
    dispatch,
    destroy: vi.fn(() => { destroyed = true }),
    scrollDOM: { scrollTop },
  } as unknown as EditorView
  return { view, destroyed: () => destroyed, dispatch }
}

function fakeHost(): HTMLDivElement {
  return document.createElement("div")
}

describe("editor registry live-view budget", () => {
  it("keeps every view while the tab count is within the budget", () => {
    const registry = createEditorRegistry()
    const flush = vi.fn()
    for (let tabId = 1; tabId <= MAX_LIVE_EDITOR_VIEWS; tabId++) {
      registry.bindHost(tabId, fakeHost())
      registry.add(tabId, fakeView(`tab ${tabId}`).view)
    }
    registry.evictOverBudget({ activeTabId: 1, isEvictable: () => true, flush })
    expect(registry.views().size).toBe(MAX_LIVE_EDITOR_VIEWS)
    expect(flush).not.toHaveBeenCalled()
  })

  it("evicts the least recently activated clean background tab", () => {
    const registry = createEditorRegistry()
    const flush = vi.fn()
    const views = new Map<number, FakeView>()
    const total = MAX_LIVE_EDITOR_VIEWS + 2
    for (let tabId = 1; tabId <= total; tabId++) {
      registry.bindHost(tabId, fakeHost())
      const entry = fakeView(`text of ${tabId}`, 3, 4, 120)
      views.set(tabId, entry)
      registry.add(tabId, entry.view)
    }
    // Reactivate 1 and 2 so 3 and 4 are the coldest.
    registry.setActiveView(1)
    registry.setActiveView(2)
    registry.evictOverBudget({ activeTabId: 2, isEvictable: () => true, flush })

    expect(registry.views().size).toBe(MAX_LIVE_EDITOR_VIEWS)
    expect(registry.isEvicted(3)).toBe(true)
    expect(registry.isEvicted(4)).toBe(true)
    expect(views.get(3)?.destroyed()).toBe(true)
    // The buffer was persisted before the view died.
    expect(flush).toHaveBeenCalledWith(3, "text of 3")
    // The active tab and other background tabs survived.
    expect(registry.isEvicted(2)).toBe(false)
    expect(registry.getView(2)).toBeDefined()
  })

  it("evicts nothing when every background tab is protected", () => {
    const registry = createEditorRegistry()
    const flush = vi.fn()
    const total = MAX_LIVE_EDITOR_VIEWS + 3
    for (let tabId = 1; tabId <= total; tabId++) {
      registry.bindHost(tabId, fakeHost())
      registry.add(tabId, fakeView(`text ${tabId}`).view)
    }
    // Every background tab is dirty (or inside a pending normalization): the
    // budget cannot be met, and nothing may be dropped.
    registry.evictOverBudget({
      activeTabId: 1,
      isEvictable: () => false,
      flush,
    })
    expect(registry.views().size).toBe(total)
    expect(flush).not.toHaveBeenCalled()
  })

  it("rebuilds an evicted tab from the store and restores caret + scroll", () => {
    const registry = createEditorRegistry()
    const flush = vi.fn()
    const total = MAX_LIVE_EDITOR_VIEWS + 1
    for (let tabId = 1; tabId <= total; tabId++) {
      registry.bindHost(tabId, fakeHost())
      registry.add(tabId, fakeView(`text of tab number ${tabId}`, 5, 7, 300).view)
    }
    registry.evictOverBudget({ activeTabId: 1, isEvictable: () => true, flush })
    // Activation order was 1..total, so the coldest background tab is 2.
    expect(registry.isEvicted(2)).toBe(true)
    const target = 2
    const revived = fakeView("restored text")
    const create = vi.fn(() => revived.view)
    const view = registry.revive(target, create)

    expect(create).toHaveBeenCalledTimes(1)
    expect(view).toBe(revived.view)
    expect(registry.isEvicted(target)).toBe(false)
    // Caret was clamped into the restored document and scroll restored verbatim.
    expect(revived.dispatch).toHaveBeenCalledWith({
      selection: { anchor: 5, head: 7 },
    })
    expect(revived.view.scrollDOM.scrollTop).toBe(300)
  })

  it("revive returns null when the host element is gone", () => {
    const registry = createEditorRegistry()
    expect(registry.revive(99, () => fakeView("x").view)).toBeNull()
  })

  it("destroyAll releases every live view and clears the active binding", () => {
    const registry = createEditorRegistry()
    const entry = fakeView("x")
    registry.bindHost(1, fakeHost())
    registry.add(1, entry.view)
    registry.setActiveView(1)
    registry.destroyAll()
    expect(entry.destroyed()).toBe(true)
    expect(registry.views().size).toBe(0)
    expect(registry.getActiveView()).toBeNull()
  })

  it("clearActiveView clears the active binding without destroying live views", () => {
    const registry = createEditorRegistry()
    const entry = fakeView("x")
    registry.bindHost(1, fakeHost())
    registry.add(1, entry.view)
    registry.setActiveView(1)
    expect(registry.getActiveView()).toBe(entry.view)

    registry.clearActiveView()

    expect(registry.getActiveView()).toBeNull()
    expect(registry.getView(1)).toBe(entry.view)
    expect(entry.destroyed()).toBe(false)

    registry.setActiveView(1)
    expect(registry.getActiveView()).toBe(entry.view)
  })
})

/**
 * A real CodeMirror view, mounted like `Editor.ts` mounts it. These tests cover
 * the production eviction path: the tab's `EditorState` is preserved (not
 * rebuilt), so the expensive things that are *not* decorations survive.
 */
function realView(host: HTMLDivElement, doc: string): EditorView {
  return new EditorView({
    state: EditorState.create({
      doc,
      extensions: [history(), editorExtensions({ performancePolicy: null })],
    }),
    parent: host,
  })
}

describe("editor registry state preservation across eviction", () => {
  it("keeps undo history, source mode and scroll position for a real view", () => {
    const registry = createEditorRegistry()
    const host = fakeHost()
    registry.bindHost(2, host)
    const view = realView(host, "beta")
    registry.add(2, view)
    registry.bindHost(1, fakeHost())
    registry.add(1, fakeView("active tab").view)
    // Typing, a Live -> Source toggle, and a scroll position the user chose.
    view.dispatch({ changes: { from: 0, insert: "alpha " } })
    view.dispatch(setLivePreview(false))
    expect(view.state.doc.toString()).toBe("alpha beta")
    view.scrollDOM.scrollTop = 240

    registry.evictOverBudget({
      activeTabId: 1,
      isEvictable: () => true,
      flush: vi.fn(),
      maxLiveViews: 1,
    })
    expect(registry.isEvicted(2)).toBe(true)
    expect(view.state.doc.toString()).toBe("alpha beta")

    const create = vi.fn(() => fakeView("rebuilt").view)
    const revived = registry.revive(2, create)

    // The preserved state is re-mounted directly: no fresh state, no lost history.
    expect(create).not.toHaveBeenCalled()
    expect(revived).toBe(registry.getView(2))
    expect(revived?.state.doc.toString()).toBe("alpha beta")
    expect(revived?.state.field(isLivePreview)).toBe(false)
    expect(revived?.scrollDOM.scrollTop).toBe(240)

    const undone: string[] = []
    const handled = undo({
      state: revived!.state,
      dispatch: transaction => { undone.push(transaction.state.doc.toString()) },
    })
    expect(handled).toBe(true)
    expect(undone).toEqual(["beta"])
  })

  it("restores Live mode after the decorations were stripped for eviction", () => {
    const registry = createEditorRegistry()
    const host = fakeHost()
    registry.bindHost(2, host)
    const view = realView(host, "live tab")
    registry.add(2, view)
    registry.bindHost(1, fakeHost())
    registry.add(1, fakeView("active tab").view)
    expect(view.state.field(isLivePreview)).toBe(true)

    registry.evictOverBudget({
      activeTabId: 1,
      isEvictable: () => true,
      flush: vi.fn(),
      maxLiveViews: 1,
    })
    const revived = registry.revive(2, () => fakeView("rebuilt").view)

    expect(revived?.state.field(isLivePreview)).toBe(true)
    expect(revived?.state.doc.toString()).toBe("live tab")
  })

  it("drops detachedState above MAX_DETACHED_STATE_CHARS while retaining detachedDoc, wasLive=false, selection, and scrollTop", () => {
    const registry = createEditorRegistry()
    const host = fakeHost()
    registry.bindHost(2, host)
    const largeLine = "a".repeat(1000)
    const lineCount = Math.ceil((MAX_DETACHED_STATE_CHARS + 2000) / (largeLine.length + 1))
    const largeDoc = Text.of(Array.from({ length: lineCount }, () => largeLine))
    expect(largeDoc.length).toBeGreaterThan(MAX_DETACHED_STATE_CHARS)

    const view = new EditorView({
      state: EditorState.create({
        doc: largeDoc,
        selection: { anchor: 120, head: 150 },
        extensions: [history(), editorExtensions({ performancePolicy: null })],
      }),
      parent: host,
    })
    // Switch to Source mode before eviction to verify `wasLive === false` survives without detachedState.
    view.dispatch(setLivePreview(false))
    view.scrollDOM.scrollTop = 420
    registry.add(2, view)

    registry.bindHost(1, fakeHost())
    registry.add(1, fakeView("active tab").view)

    const flush = vi.fn()
    registry.evictOverBudget({
      activeTabId: 1,
      isEvictable: () => true,
      needsFlush: () => false,
      flush,
      maxLiveViews: 1,
    })

    expect(registry.isEvicted(2)).toBe(true)
    // Clean already-stored tab skipped doc.toString() and flush.
    expect(flush).not.toHaveBeenCalled()

    let receivedDoc: Text | undefined
    const create = vi.fn((mountHost: HTMLDivElement, detachedDoc?: Text) => {
      receivedDoc = detachedDoc
      return new EditorView({
        state: EditorState.create({
          doc: detachedDoc ?? "",
          extensions: [history(), editorExtensions({ performancePolicy: null })],
        }),
        parent: mountHost,
      })
    })
    const revived = registry.revive(2, create)

    // Rebuilt through `create` (detachedState was dropped), receiving the original Text rope directly.
    expect(create).toHaveBeenCalledTimes(1)
    expect(receivedDoc).toBe(largeDoc)
    expect(revived?.state.doc).toBe(largeDoc)
    expect(revived?.state.field(isLivePreview)).toBe(false)
    expect(revived?.state.selection.main.anchor).toBe(120)
    expect(revived?.state.selection.main.head).toBe(150)
    expect(revived?.scrollDOM.scrollTop).toBe(420)
    revived?.destroy()
  }, 15_000)
})

/**
 * A document reload can reach an evicted tab: `resetTabDocument` has no view to
 * update, so the preserved state must be dropped while the tab stays evicted.
 */
describe("editor registry detached state discard", () => {
  function evictSecondTab(text: string) {
    const registry = createEditorRegistry()
    const host = fakeHost()
    registry.bindHost(2, host)
    const view = realView(host, text)
    registry.add(2, view)
    registry.bindHost(1, fakeHost())
    registry.add(1, fakeView("active tab").view)
    registry.evictOverBudget({
      activeTabId: 1,
      isEvictable: () => true,
      flush: vi.fn(),
      maxLiveViews: 1,
    })
    expect(registry.isEvicted(2)).toBe(true)
    expect(registry.getView(2)).toBeUndefined()
    return { registry }
  }

  it("keeps the tab evicted but rebuilds it through create", () => {
    const { registry } = evictSecondTab("reloaded text")

    registry.discardDetachedState(2)

    // Still evicted: activation rebuilds it, `ensureViews` must not do so eagerly.
    expect(registry.isEvicted(2)).toBe(true)
    const rebuilt = fakeView("reloaded text", 40, 40, 500)
    const create = vi.fn(() => rebuilt.view)
    const revived = registry.revive(2, create)

    // The preserved state is gone, so the reloaded document wins over the old
    // text and the caret/scroll restart from the beginning of the new document.
    expect(create).toHaveBeenCalledTimes(1)
    expect(revived).toBe(rebuilt.view)
    expect(rebuilt.dispatch).toHaveBeenCalledWith({ selection: { anchor: 0, head: 0 } })
    expect(rebuilt.view.scrollDOM.scrollTop).toBe(0)
    expect(registry.isEvicted(2)).toBe(false)
    expect(registry.getView(2)).toBe(rebuilt.view)
  })

  it("ignores a tab that is not evicted", () => {
    const registry = createEditorRegistry()
    const host = fakeHost()
    registry.bindHost(1, host)
    const view = realView(host, "still live")
    registry.add(1, view)

    registry.discardDetachedState(1)

    expect(registry.isEvicted(1)).toBe(false)
    expect(registry.getView(1)).toBe(view)
    expect(view.state.doc.toString()).toBe("still live")
  })
})

describe("editor registry scrollTop persistence across tab hides and eviction", () => {
  it("saves scrollTop before a tab hides, restores it on return, and preserves it across background eviction", () => {
    const registry = createEditorRegistry()
    const tab1 = fakeView("long tab 1", 0, 0, 480)
    const tab2 = fakeView("long tab 2", 0, 0, 0)
    registry.bindHost(1, fakeHost())
    registry.bindHost(2, fakeHost())
    registry.add(1, tab1.view)
    registry.add(2, tab2.view)

    // Capture tab 1's scrollTop before React hides its host (`display: none` zeroes scrollTop).
    registry.saveScrollTop(1)
    tab1.view.scrollDOM.scrollTop = 0

    // Non-evicted switch back: restoreScrollTop restores 480 after `hidden` clears.
    registry.restoreScrollTop(1)
    expect(tab1.view.scrollDOM.scrollTop).toBe(480)

    // Hide again and evict tab 1 while Chromium has zeroed its hidden scrollDOM.scrollTop.
    registry.saveScrollTop(1)
    tab1.view.scrollDOM.scrollTop = 0
    registry.evictOverBudget({
      activeTabId: 2,
      isEvictable: () => true,
      flush: vi.fn(),
      maxLiveViews: 1,
    })
    expect(registry.isEvicted(1)).toBe(true)

    const revived = fakeView("long tab 1", 0, 0, 0)
    registry.revive(1, () => revived.view)
    expect(revived.view.scrollDOM.scrollTop).toBe(480)
    // Simulate display:none clamping during revive before useLayoutEffect runs.
    revived.view.scrollDOM.scrollTop = 0
    registry.restoreScrollTop(1)
    expect(revived.view.scrollDOM.scrollTop).toBe(480)
  })

  it("tolerates fake views without scrollDOM", () => {
    const registry = createEditorRegistry()
    const noScroll = { state: { doc: { length: 1, toString: () => "a" } }, destroy: vi.fn() } as unknown as EditorView
    registry.add(1, noScroll)
    expect(() => registry.saveScrollTop(1)).not.toThrow()
    expect(() => registry.restoreScrollTop(1)).not.toThrow()
  })
})

describe("editor registry settings catch-up and deferred revive", () => {
  it("invokes onReusedState only when re-mounting detachedState, not on fresh create", () => {
    const registry = createEditorRegistry()
    const host1 = fakeHost()
    const host2 = fakeHost()
    registry.bindHost(1, host1)
    registry.bindHost(2, host2)
    registry.add(1, fakeView("active").view)
    registry.add(2, realView(host2, "preserved"))

    registry.evictOverBudget({
      activeTabId: 1,
      isEvictable: () => true,
      flush: vi.fn(),
      maxLiveViews: 1,
    })
    expect(registry.isEvicted(2)).toBe(true)

    const onReused = vi.fn()
    const revivedFromState = registry.revive(2, () => fakeView("unused").view, onReused)
    expect(onReused).toHaveBeenCalledTimes(1)
    expect(onReused).toHaveBeenCalledWith(revivedFromState)

    // Evict again, drop detachedState, and verify onReusedState is skipped for fresh create.
    registry.evictOverBudget({
      activeTabId: 1,
      isEvictable: () => true,
      flush: vi.fn(),
      maxLiveViews: 1,
    })
    registry.discardDetachedState(2)
    const onFresh = vi.fn()
    registry.revive(2, () => fakeView("fresh").view, onFresh)
    expect(onFresh).not.toHaveBeenCalled()
  })

  it("defers scheduleRevive while host is hidden until flushPendingRevive runs", () => {
    const registry = createEditorRegistry()
    const host1 = fakeHost()
    const host2 = fakeHost()
    host2.hidden = true
    registry.bindHost(1, host1)
    registry.bindHost(2, host2)
    registry.add(1, fakeView("one").view)
    registry.add(2, fakeView("two").view)
    registry.setActiveView(1)
    registry.evictOverBudget({
      activeTabId: 1,
      isEvictable: () => true,
      flush: vi.fn(),
      maxLiveViews: 1,
    })

    const run = vi.fn(() => undefined)
    expect(registry.scheduleRevive(2, run)).toBe("deferred")
    expect(run).not.toHaveBeenCalled()
    expect(registry.getActiveView()).toBeNull()

    host2.hidden = false
    registry.flushPendingRevive(2)
    expect(run).toHaveBeenCalledTimes(1)
  })

  it("notifies subscribeActiveView listeners on active-view transitions without duplicate fires", () => {
    const registry = createEditorRegistry()
    const host1 = fakeHost()
    const host2 = fakeHost()
    host2.hidden = true
    registry.bindHost(1, host1)
    registry.bindHost(2, host2)
    const v1 = fakeView("one").view
    const v2 = fakeView("two").view
    registry.add(1, v1)
    registry.add(2, v2)

    const snapshots: (EditorView | null)[] = []
    const unsubscribe = registry.subscribeActiveView(() => {
      snapshots.push(registry.getActiveView())
    })

    registry.setActiveView(1)
    // Repeating setActiveView on the same live view is a no-op.
    registry.setActiveView(1)
    expect(snapshots).toEqual([v1])

    registry.evictOverBudget({
      activeTabId: 1,
      isEvictable: () => true,
      flush: vi.fn(),
      maxLiveViews: 1,
    })
    const revivedView = fakeView("two-revived").view
    registry.scheduleRevive(2, () => {
      registry.revive(2, () => revivedView)
      registry.setActiveView(2)
      return undefined
    })
    expect(snapshots).toEqual([v1, null])

    host2.hidden = false
    registry.flushPendingRevive(2)
    expect(snapshots).toEqual([v1, null, revivedView])

    registry.clearActiveView()
    expect(snapshots).toEqual([v1, null, revivedView, null])

    unsubscribe()
    registry.setActiveView(1)
    expect(snapshots).toHaveLength(4)
  })
})
