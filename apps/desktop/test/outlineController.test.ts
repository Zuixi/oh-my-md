import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { ChangeSet, Text } from "@codemirror/state"
import { INDEX_EAGER_MAX_CHARS, createDocumentIndexClient } from "../src/documentIndexClient"
import { createDocumentStore } from "../src/documentStore"
import { createOutlineController } from "../src/outlineController"
import { addTab, createWorkspace } from "../src/workspace"

describe("outline controller lifecycle", () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  it("re-subscribes after dispose so StrictMode keeps receiving index updates", () => {
    const store = createDocumentStore(createWorkspace())
    const active = store.getActiveSession()
    const documentIndex = createDocumentIndexClient({ coalesceMs: 0 })
    const controller = createOutlineController({ store, documentIndex })

    documentIndex.openDocument({
      tabId: active.id,
      documentId: active.documentId,
      version: 0,
      doc: "",
      active: true,
    })
    vi.advanceTimersByTime(10)
    expect(controller.getItems()).toEqual([])

    const subscriber = vi.fn()
    const unsubscribe = controller.subscribe(subscriber)

    controller.dispose()
    controller.reset()

    store.bumpDocVersion(active.id)
    documentIndex.replaceDocument({
      tabId: active.id,
      documentId: active.documentId,
      version: store.getDocVersion(active.id),
      doc: "# Heading",
      active: true,
    })
    vi.advanceTimersByTime(10)

    expect(subscriber).toHaveBeenCalledTimes(1)
    expect(controller.getItems().map(item => item.text)).toEqual(["Heading"])

    unsubscribe()
    controller.dispose()
    documentIndex.dispose()
  })

  it("composes active-tab changes in O(1), retains newer edits when an older snapshot lands, and ignores background tabs", () => {
    const store = createDocumentStore(createWorkspace())
    const active = store.getActiveSession()
    const documentIndex = createDocumentIndexClient({ coalesceMs: 0 })
    const controller = createOutlineController({ store, documentIndex })

    documentIndex.openDocument({
      tabId: active.id,
      documentId: active.documentId,
      version: 0,
      doc: "# First\n\n# Second\n",
      active: true,
    })
    vi.advanceTimersByTime(10)
    const secondStart = "# First\n\n".length
    expect(controller.getItems().map(item => item.from)).toEqual([0, secondStart])

    const subscriber = vi.fn()
    const unsubscribe = controller.subscribe(subscriber)

    controller.mapChanges(active.id + 99, 1, ChangeSet.of({ from: secondStart - 1, insert: "xyz" }, 18))
    expect(controller.mapOffset(secondStart)).toBe(secondStart)
    expect(controller.resolveCurrentIndex(secondStart - 1)).toBe(0)

    controller.mapChanges(active.id, 1, ChangeSet.of({ from: secondStart - 1, insert: "ab" }, 18))
    controller.mapChanges(active.id, 2, ChangeSet.of({ from: secondStart + 1, insert: "c" }, 20))
    expect(subscriber).not.toHaveBeenCalled()
    expect(controller.mapOffset(0)).toBe(0)
    expect(controller.mapOffset(secondStart)).toBe(secondStart + 3)
    expect(controller.resolveCurrentIndex(secondStart + 2)).toBe(0)
    expect(controller.resolveCurrentIndex(secondStart + 3)).toBe(1)

    controller.mapChanges(active.id, 3, ChangeSet.of({ from: 0, insert: "x" }, 5))
    expect(controller.mapOffset(secondStart)).toBe(secondStart)

    controller.mapChanges(active.id, 4, ChangeSet.of({ from: secondStart - 1, insert: "z" }, 18))
    expect(controller.mapOffset(secondStart)).toBe(secondStart + 1)
    controller.invalidate(active.id)
    expect(controller.mapOffset(secondStart)).toBe(secondStart)

    unsubscribe()
    controller.dispose()
    documentIndex.dispose()
  })

  it("wakes up indexing automatically when opening a >2MiB deferred doc while the outline panel is already open", () => {
    const store = createDocumentStore(createWorkspace())
    const documentIndex = createDocumentIndexClient({ coalesceMs: 0 })
    const controller = createOutlineController({ store, documentIndex })

    // Panel is opened BEFORE the >2MiB tab is opened (matching App's workspace-before-index order).
    controller.setPanelOpen(true)

    const filler = `${"a".repeat(999)}\n`.repeat(Math.ceil((INDEX_EAGER_MAX_CHARS + 2_000) / 1_000))
    const huge = Text.of(`# Deferred Top\n\n${filler}\n## Deferred Tail\n`.split("\n"))
    expect(huge.length).toBeGreaterThan(INDEX_EAGER_MAX_CHARS)

    const nextWorkspace = addTab(store.getWorkspace())
    const nextTabId = nextWorkspace.activeId
    const nextSession = nextWorkspace.tabs.find(tab => tab.id === nextTabId)!
    store.setWorkspace(nextWorkspace)

    // App opens the index after workspace state commits: openDocument notifies subscribers,
    // outlineController sees panelOpen && isDeferred, and triggers ensureIndexed automatically.
    documentIndex.openDocument({
      tabId: nextTabId,
      documentId: nextSession.documentId,
      version: 0,
      doc: huge,
      active: true,
      readDoc: () => huge,
    })
    vi.advanceTimersByTime(500)

    expect(controller.getItems().map(item => item.text)).toEqual(["Deferred Top", "Deferred Tail"])
    controller.dispose()
    documentIndex.dispose()
  })

  it("binary-searches resolveCurrentIndex identically to linear scan across all boundaries and collapsed headings", () => {
    const store = createDocumentStore(createWorkspace())
    const active = store.getActiveSession()
    const documentIndex = createDocumentIndexClient({ coalesceMs: 0 })
    const controller = createOutlineController({ store, documentIndex })

    // Empty outline -> -1 for any head
    expect(controller.resolveCurrentIndex(0)).toBe(-1)
    expect(controller.resolveCurrentIndex(50)).toBe(-1)

    // Preamble before first heading + 5 headings
    const doc = "preamble\n# H0\nbody0\n## H1\nbody1\n## H2\nbody2\n# H3\nbody3\n# H4\n"
    documentIndex.openDocument({
      tabId: active.id,
      documentId: active.documentId,
      version: 0,
      doc,
      active: true,
    })
    vi.advanceTimersByTime(10)
    const items = controller.getItems()
    expect(items.length).toBe(5)

    // Delete text between H1 and H2 so H1 and H2 map to the exact same shifted offset!
    const h1From = items[1].from
    const h2From = items[2].from
    const insertAtStart = ChangeSet.of({ from: 0, insert: "PP" }, doc.length)
    controller.mapChanges(active.id, 1, insertAtStart)
    const collapseH1ToH2 = ChangeSet.of({ from: h1From + 2, to: h2From + 2, insert: "" }, doc.length + 2)
    controller.mapChanges(active.id, 2, collapseH1ToH2)

    const linearExpected = (head: number): number => {
      let current = -1
      for (let i = 0; i < items.length; i += 1) {
        if (controller.mapOffset(items[i].from) <= head) current = i
      }
      return current
    }

    const maxPos = doc.length + 10
    for (let head = -1; head <= maxPos; head += 1) {
      expect(controller.resolveCurrentIndex(head)).toBe(linearExpected(head))
    }

    // Also verify exact collapsed boundary picks the LAST heading at that offset (H2 = index 2).
    const collapsedOffset = controller.mapOffset(h1From)
    expect(controller.mapOffset(h2From)).toBe(collapsedOffset)
    expect(controller.resolveCurrentIndex(collapsedOffset)).toBe(2)

    controller.dispose()
    documentIndex.dispose()
  })
})
