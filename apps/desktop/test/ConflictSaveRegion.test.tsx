import { act, fireEvent, render, screen } from "@testing-library/react"
import { EditorState } from "@codemirror/state"
import { EditorView } from "@codemirror/view"
import { afterEach, describe, expect, it, vi } from "vitest"
import { ConflictSaveRegion, DIFF_RECOMPUTE_MS } from "../src/ConflictSaveRegion"
import * as documentDiffModule from "../src/documentDiff"
import { initialSaveState, type DocumentSaveState } from "../src/documentSaveState"
import { createDocumentStore } from "../src/documentStore"
import { createEditorRegistry } from "../src/editorRegistry"

function conflictSaveState(diskContents: string, fingerprint = "v1:disk"): DocumentSaveState {
  return {
    ...initialSaveState(),
    divergence: {
      kind: "contentConflict",
      localSnapshot: "local initial",
      disk: {
        requestedPath: "/notes/a.md",
        contents: diskContents,
        version: { resolvedPath: "/notes/a.md", fingerprint },
      },
    },
  }
}

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe("ConflictSaveRegion performance and subscription", () => {
  it("subscribes to store only while diffOpen is true and runs no idle polling interval", async () => {
    vi.useFakeTimers()
    const store = createDocumentStore()
    store.setTabDoc(1, "local initial")
    const subscribeSpy = vi.spyOn(store, "subscribe")
    const setIntervalSpy = vi.spyOn(window, "setInterval")

    const { rerender } = render(
      <ConflictSaveRegion
        bannerKind="conflict"
        activeTabId={1}
        activeSaveState={conflictSaveState("disk initial")}
        localContents=""
        getLocalContents={() => store.getTabDoc(1)}
        subscribeDoc={store.subscribe}
        diffOpenTabId={null}
        diffRefreshed={false}
        conflictFocusToken={0}
        activeView={null}
        onConflictAction={vi.fn()}
        onDiffClose={vi.fn()}
        onDiskFingerprintChange={vi.fn()}
      />,
    )

    expect(subscribeSpy).not.toHaveBeenCalled()
    expect(setIntervalSpy).not.toHaveBeenCalled()

    rerender(
      <ConflictSaveRegion
        bannerKind="conflict"
        activeTabId={1}
        activeSaveState={conflictSaveState("disk initial")}
        localContents=""
        getLocalContents={() => store.getTabDoc(1)}
        subscribeDoc={store.subscribe}
        diffOpenTabId={1}
        diffRefreshed={false}
        conflictFocusToken={0}
        activeView={null}
        onConflictAction={vi.fn()}
        onDiffClose={vi.fn()}
        onDiskFingerprintChange={vi.fn()}
      />,
    )

    expect(subscribeSpy).toHaveBeenCalledTimes(1)
    expect(setIntervalSpy).not.toHaveBeenCalled()

    // Inline arrow prop changes on unrelated parent renders must not restart subscription.
    rerender(
      <ConflictSaveRegion
        bannerKind="conflict"
        activeTabId={1}
        activeSaveState={conflictSaveState("disk initial")}
        localContents=""
        getLocalContents={() => store.getTabDoc(1)}
        subscribeDoc={store.subscribe}
        diffOpenTabId={1}
        diffRefreshed={false}
        conflictFocusToken={1}
        activeView={null}
        onConflictAction={vi.fn()}
        onDiffClose={vi.fn()}
        onDiskFingerprintChange={vi.fn()}
      />,
    )

    expect(subscribeSpy).toHaveBeenCalledTimes(1)

    await act(async () => { await vi.dynamicImportSettled() })

    // Store mutation triggers a 150ms trailing debounce update.
    act(() => { store.setTabDoc(1, "local edited") })
    expect(screen.getByRole("region", { name: "Document differences" }).textContent).not.toContain("local edited")

    act(() => { vi.advanceTimersByTime(DIFF_RECOMPUTE_MS) })
    expect(screen.getByRole("region", { name: "Document differences" }).textContent).toContain("local edited")

    // Closing the diff unsubscribes immediately.
    rerender(
      <ConflictSaveRegion
        bannerKind="conflict"
        activeTabId={1}
        activeSaveState={conflictSaveState("disk initial")}
        localContents=""
        getLocalContents={() => store.getTabDoc(1)}
        subscribeDoc={store.subscribe}
        diffOpenTabId={null}
        diffRefreshed={false}
        conflictFocusToken={1}
        activeView={null}
        onConflictAction={vi.fn()}
        onDiffClose={vi.fn()}
        onDiskFingerprintChange={vi.fn()}
      />,
    )
    expect(screen.queryByRole("region", { name: "Document differences" })).toBeNull()
  })

  it("memoizes unifiedDiff across unrelated re-renders when debouncedLocal and disk contents are unchanged", () => {
    const store = createDocumentStore()
    store.setTabDoc(1, "local line\n")
    const diffSpy = vi.spyOn(documentDiffModule, "unifiedDiff")
    const saveState = conflictSaveState("disk line\n")

    const { rerender } = render(
      <ConflictSaveRegion
        bannerKind="conflict"
        activeTabId={1}
        activeSaveState={saveState}
        localContents=""
        getLocalContents={() => store.getTabDoc(1)}
        subscribeDoc={store.subscribe}
        diffOpenTabId={1}
        diffRefreshed={false}
        conflictFocusToken={0}
        activeView={null}
        onConflictAction={vi.fn()}
        onDiffClose={vi.fn()}
        onDiskFingerprintChange={vi.fn()}
      />,
    )

    expect(diffSpy).toHaveBeenCalledTimes(1)
    diffSpy.mockClear()

    rerender(
      <ConflictSaveRegion
        bannerKind="conflict"
        activeTabId={1}
        activeSaveState={saveState}
        localContents=""
        getLocalContents={() => store.getTabDoc(1)}
        subscribeDoc={store.subscribe}
        diffOpenTabId={1}
        diffRefreshed={true}
        conflictFocusToken={2}
        activeView={null}
        onConflictAction={vi.fn()}
        onDiffClose={vi.fn()}
        onDiskFingerprintChange={vi.fn()}
      />,
    )

    expect(diffSpy).not.toHaveBeenCalled()
  })

  it("reads the live active view via getActiveView on diff jump even when render-time activeView prop was stale null", async () => {
    const store = createDocumentStore()
    store.setTabDoc(1, "line one\nlocal two\n")
    const registry = createEditorRegistry()
    const parent = document.createElement("div")
    document.body.appendChild(parent)
    const view = new EditorView({
      state: EditorState.create({ doc: "line one\nlocal two\n" }),
      parent,
    })
    const focusSpy = vi.spyOn(view, "focus")
    try {
      render(
        <ConflictSaveRegion
          bannerKind="conflict"
          activeTabId={1}
          activeSaveState={conflictSaveState("line one\ndisk two\n")}
          localContents=""
          getLocalContents={() => store.getTabDoc(1)}
          subscribeDoc={store.subscribe}
          diffOpenTabId={1}
          diffRefreshed={false}
          conflictFocusToken={0}
          activeView={null}
          getActiveView={() => registry.getActiveView()}
          onConflictAction={vi.fn()}
          onDiffClose={vi.fn()}
          onDiskFingerprintChange={vi.fn()}
        />,
      )
      await act(async () => { await vi.dynamicImportSettled() })

      // Revive / lazy-load completes without re-rendering ConflictSaveRegion.
      registry.add(1, view)
      registry.setActiveView(1)

      const jumpButton = screen.getByRole("button", { name: "Go to line 2" })
      fireEvent.click(jumpButton)

      expect(view.state.selection.main.anchor).toBe(view.state.doc.line(2).from)
      expect(focusSpy).toHaveBeenCalledTimes(1)
    } finally {
      view.destroy()
      parent.remove()
    }
  })
})
