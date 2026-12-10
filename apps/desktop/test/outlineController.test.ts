import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { ChangeSet } from "@codemirror/state"
import { createDocumentIndexClient } from "../src/documentIndexClient"
import { createDocumentStore } from "../src/documentStore"
import { createOutlineController } from "../src/outlineController"
import { createWorkspace } from "../src/workspace"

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
})
