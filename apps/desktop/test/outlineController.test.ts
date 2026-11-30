import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { ChangeSet } from "@codemirror/state"
import type { EditorView } from "@codemirror/view"
import type { OutlineItem } from "@omd/engine"
import { createDocumentStore } from "../src/documentStore"
import { createWorkspace } from "../src/workspace"
import type { EditorRegistry } from "../src/editorRegistry"
import type { DocumentScaleRegistry } from "../src/documentScaleRegistry"
import {
  OUTLINE_DEBOUNCE_MS,
  createOutlineController,
} from "../src/outlineController"

const outline = vi.hoisted(() => vi.fn<() => OutlineItem[]>(() => []))
vi.mock("../src/Editor", async importOriginal => ({
  ...(await importOriginal<typeof import("../src/Editor")>()),
  documentOutline: outline,
}))

describe("outline controller lifecycle", () => {
  beforeEach(() => { vi.useFakeTimers(); outline.mockClear() })
  afterEach(() => { vi.useRealTimers() })

  it("re-subscribes to the store after dispose, so StrictMode keeps refreshing", () => {
    const store = createDocumentStore(createWorkspace())
    const view = {} as EditorView
    const registry = {
      getView: (tabId: number) => (tabId === store.getWorkspace().activeId ? view : undefined),
      getActiveView: () => view,
    } as unknown as EditorRegistry
    const scale = { isSafeMode: () => false } as unknown as DocumentScaleRegistry
    const controller = createOutlineController({ store, registry, documentScaleRegistry: scale })

    controller.setPanelOpen(true)
    vi.advanceTimersByTime(OUTLINE_DEBOUNCE_MS + 1)
    expect(outline).toHaveBeenCalledTimes(1)

    const subscriber = vi.fn()
    const unsubscribe = controller.subscribe(subscriber)

    // StrictMode unmount → remount against the same controller instance.
    controller.dispose()
    controller.reset()

    outline.mockReturnValueOnce([{ level: 1, text: "Heading", from: 0 }])
    store.bumpDocVersion(store.getWorkspace().activeId)
    vi.advanceTimersByTime(OUTLINE_DEBOUNCE_MS + 1)
    expect(outline).toHaveBeenCalledTimes(2)
    expect(subscriber).toHaveBeenCalledTimes(1)
    expect(controller.getItems()).toHaveLength(1)

    unsubscribe()
    controller.dispose()
  })

  it("composes active-tab changes in O(1) without notifying subscribers and ignores background tabs", () => {
    const store = createDocumentStore(createWorkspace())
    const activeId = store.getWorkspace().activeId
    const view = {} as EditorView
    const registry = {
      getView: (tabId: number) => (tabId === activeId ? view : undefined),
      getActiveView: () => view,
    } as unknown as EditorRegistry
    const scale = { isSafeMode: () => false } as unknown as DocumentScaleRegistry
    const controller = createOutlineController({ store, registry, documentScaleRegistry: scale })

    outline.mockReturnValueOnce([
      { level: 1, text: "First", from: 0 },
      { level: 1, text: "Second", from: 10 },
    ])
    controller.refresh(view)

    const subscriber = vi.fn()
    const unsubscribe = controller.subscribe(subscriber)

    // Background tab edits must not shift the active tab's tracked offsets.
    controller.mapChanges(activeId + 99, ChangeSet.of({ from: 9, insert: "xyz" }, 20))
    expect(controller.mapOffset(10)).toBe(10)
    expect(controller.resolveCurrentIndex(9)).toBe(0)

    // Multiple active-tab edits compose without notifying list subscribers.
    controller.mapChanges(activeId, ChangeSet.of({ from: 9, insert: "ab" }, 20))
    controller.mapChanges(activeId, ChangeSet.of({ from: 11, insert: "c" }, 22))
    expect(subscriber).not.toHaveBeenCalled()
    expect(controller.getItems().map(i => i.from)).toEqual([0, 10])
    expect(controller.mapOffset(0)).toBe(0)
    expect(controller.mapOffset(10)).toBe(13)
    expect(controller.resolveCurrentIndex(12)).toBe(0)
    expect(controller.resolveCurrentIndex(13)).toBe(1)

    // A mismatched change length (e.g. stale change after a swap) resets pending changes safely.
    controller.mapChanges(activeId, ChangeSet.of({ from: 0, insert: "x" }, 5))
    expect(controller.mapOffset(10)).toBe(10)

    // Invalidating the active tab also clears pending changes.
    controller.mapChanges(activeId, ChangeSet.of({ from: 9, insert: "z" }, 20))
    expect(controller.mapOffset(10)).toBe(11)
    controller.invalidate(activeId)
    expect(controller.mapOffset(10)).toBe(10)

    unsubscribe()
    controller.dispose()
  })
})
