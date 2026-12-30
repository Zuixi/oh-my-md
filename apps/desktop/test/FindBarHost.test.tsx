import { Profiler } from "react"
import { EditorState, Text } from "@codemirror/state"
import { EditorView } from "@codemirror/view"
import { act, render, screen, waitFor } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"
import { FindBarHost } from "../src/FindBarHost"
import { createDocumentStore, type DocumentStore } from "../src/documentStore"
import { createEditorRegistry } from "../src/editorRegistry"
import * as findReplaceModule from "../src/findReplace"
import { initLocale, setLocale } from "../src/i18n"
import { searchHighlightExtension } from "../src/searchHighlight"
import { advanceDocumentIdentity } from "../src/session"
import type { FindReplaceHandle } from "../src/useFindReplace"
import { replaceTabSession } from "../src/workspace"

/** The Find bar's own state lives in `useFindReplace`; only what it renders matters here. */
function fakeFind(overrides: Partial<FindReplaceHandle> = {}): FindReplaceHandle {
  return {
    open: false,
    query: "alpha",
    replacement: "",
    caseSensitive: false,
    regexMode: false,
    wholeWord: false,
    replaceOpen: false,
    index: 0,
    activeMatch: null,
    workerError: null,
    clearActiveMatch: vi.fn(),
    openRef: { current: false },
    goRef: { current: () => undefined },
    closeRef: { current: () => undefined },
    setOpen: vi.fn(),
    setReplaceOpen: vi.fn(),
    close: vi.fn(),
    go: vi.fn(),
    replaceCurrent: vi.fn(),
    replaceEvery: vi.fn(),
    onQuery: vi.fn(),
    onReplacement: vi.fn(),
    onCaseSensitive: vi.fn(),
    onRegex: vi.fn(),
    onWholeWord: vi.fn(),
    ...overrides,
  }
}

function storeWith(text: string): DocumentStore {
  const store = createDocumentStore()
  store.setTabDoc(1, text)
  return store
}

/** Renders through a Profiler so "did this component commit" is observable. */
function renderHost(find: FindReplaceHandle, store: DocumentStore) {
  const commits = vi.fn()
  const view = render(
    <Profiler id="find-bar" onRender={commits}>
      <FindBarHost store={store} find={find} isSafeMode={() => false} />
    </Profiler>,
  )
  return { ...view, commits }
}

describe("FindBarHost document subscription", () => {
  afterEach(() => { void initLocale("en") })

  it("does not re-render a closed find bar when the document materializes", () => {
    setLocale("en")
    const store = storeWith("alpha beta")
    const { commits } = renderHost(fakeFind({ open: false }), store)
    commits.mockClear()

    act(() => { store.setTabDoc(1, "alpha beta alpha gamma") })

    expect(commits).not.toHaveBeenCalled()
    expect(screen.queryByRole("search")).toBeNull()
  })

  it("counts matches while open and re-counts on materialized edits", () => {
    setLocale("en")
    const store = storeWith("alpha beta alpha")
    const { commits } = renderHost(fakeFind({ open: true }), store)
    expect(screen.getByText("1 of 2")).toBeTruthy()

    act(() => { store.setTabDoc(1, "alpha") })

    expect(screen.getByText("1 of 1")).toBeTruthy()
    expect(commits).toHaveBeenCalled()
  })

  it("reads the current text when the bar opens after edits landed while closed", () => {
    setLocale("en")
    const store = storeWith("alpha")
    const { rerender } = renderHost(fakeFind({ open: false }), store)

    // Edits that arrive while closed are not observed...
    act(() => { store.setTabDoc(1, "alpha alpha alpha") })
    // ...but opening re-subscribes and counts the text that is current now.
    rerender(
      <Profiler id="find-bar" onRender={vi.fn()}>
        <FindBarHost store={store} find={fakeFind({ open: true })} isSafeMode={() => false} />
      </Profiler>,
    )

    expect(screen.getByText("1 of 3")).toBeTruthy()
  })

  it("shows exact reactive 0 of M -> 1 of M for small real Text docs without collectMatches or doc.toString()", () => {
    setLocale("en")
    const collectSpy = vi.spyOn(findReplaceModule, "collectMatches")
    const parent = document.createElement("div")
    document.body.appendChild(parent)
    const view = new EditorView({
      state: EditorState.create({ doc: "alpha beta alpha" }),
      parent,
    })
    const toStringSpy = vi.spyOn(view.state.doc, "toString")
    const store = storeWith("")
    try {
      const { rerender } = render(
        <FindBarHost
          store={store}
          find={fakeFind({ open: true, query: "alpha", activeMatch: null })}
          isSafeMode={() => false}
          getView={() => view}
          activeTabId={1}
        />,
      )
      expect(screen.getByText("0 of 2")).toBeTruthy()
      expect(collectSpy).not.toHaveBeenCalled()
      expect(toStringSpy).not.toHaveBeenCalled()

      rerender(
        <FindBarHost
          store={store}
          find={fakeFind({
            open: true,
            query: "alpha",
            activeMatch: { from: 0, to: 5, revision: 0, doc: view.state.doc },
          })}
          isSafeMode={() => false}
          getView={() => view}
          activeTabId={1}
        />,
      )
      expect(screen.getByText("1 of 2")).toBeTruthy()
      expect(collectSpy).not.toHaveBeenCalled()
      expect(toStringSpy).not.toHaveBeenCalled()
    } finally {
      collectSpy.mockRestore()
      toStringSpy.mockRestore()
      view.destroy()
      parent.remove()
    }
  })

  it("runs async chunked count for safe-mode / large docs showing counting -> total matches (never 0 of N)", async () => {
    setLocale("en")
    const parent = document.createElement("div")
    document.body.appendChild(parent)
    const doc = Text.of(["alpha", "beta", "alpha", "gamma", "alpha"])
    const view = new EditorView({ state: EditorState.create({ doc }), parent })
    const store = storeWith("")
    try {
      render(
        <FindBarHost
          store={store}
          find={fakeFind({ open: true, query: "alpha", activeMatch: null })}
          isSafeMode={() => true}
          getView={() => view}
          activeTabId={1}
        />,
      )
      expect(screen.getByText("…")).toBeTruthy()
      await waitFor(() => {
        expect(screen.getByText("3 matches")).toBeTruthy()
      })
      expect(screen.queryByText(/0 of/)).toBeNull()
    } finally {
      view.destroy()
      parent.remove()
    }
  })

  it("clears retained asyncCount on Find close and suppresses redundant 0 matches on invalid regex", async () => {
    setLocale("en")
    const parent = document.createElement("div")
    document.body.appendChild(parent)
    const doc = Text.of(["alpha", "beta", "alpha"])
    const view = new EditorView({ state: EditorState.create({ doc }), parent })
    const store = storeWith("")
    try {
      const { rerender } = render(
        <FindBarHost
          store={store}
          find={fakeFind({ open: true, query: "alpha", activeMatch: null })}
          isSafeMode={() => true}
          getView={() => view}
          activeTabId={1}
        />,
      )
      await waitFor(() => {
        expect(screen.getByText("2 matches")).toBeTruthy()
      })

      // Closing Find must clear the cached asyncCount state so closed large tabs' Text ropes aren't retained.
      rerender(
        <FindBarHost
          store={store}
          find={fakeFind({ open: false, query: "alpha", activeMatch: null })}
          isSafeMode={() => true}
          getView={() => view}
          activeTabId={1}
        />,
      )
      // Re-opening starts fresh at counting ("…") rather than showing a stale retained count.
      rerender(
        <FindBarHost
          store={store}
          find={fakeFind({ open: true, query: "alpha", activeMatch: null })}
          isSafeMode={() => true}
          getView={() => view}
          activeTabId={1}
        />,
      )
      expect(screen.getByText("…")).toBeTruthy()

      // Invalid regex displays the alert without a redundant "0 matches" badge.
      rerender(
        <FindBarHost
          store={store}
          find={fakeFind({ open: true, query: "[", regexMode: true, activeMatch: null })}
          isSafeMode={() => false}
          getView={() => view}
          activeTabId={1}
        />,
      )
      expect(screen.getByRole("alert").textContent).toContain("Invalid regex")
      expect(screen.queryByText("0 matches")).toBeNull()
    } finally {
      view.destroy()
      parent.remove()
    }
  })

  it("skips redundant highlight dispatches on edits when searchHighlightConfig already matches, yet restores after setState", () => {
    setLocale("en")
    const parent = document.createElement("div")
    document.body.appendChild(parent)
    const view = new EditorView({
      state: EditorState.create({ doc: "alpha beta alpha", extensions: [searchHighlightExtension] }),
      parent,
    })
    const store = storeWith("alpha beta alpha")
    try {
      render(
        <FindBarHost
          store={store}
          find={fakeFind({ open: true, query: "alpha", activeMatch: null })}
          isSafeMode={() => false}
          getView={() => view}
          activeTabId={1}
        />,
      )
      expect(view.dom.querySelectorAll(".omd-search-match").length).toBe(2)

      const dispatchSpy = vi.spyOn(view, "dispatch")
      // Simulate typing: CM6 updates view.state.doc and searchHighlightPlugin updates on update.docChanged.
      act(() => {
        view.dispatch({ changes: { from: view.state.doc.length, insert: " gamma" } })
        store.bumpDocVersion(1)
      })
      // Only our own typing transaction ran; FindBarHost did NOT dispatch a second redundant setSearchHighlight.
      expect(dispatchSpy).toHaveBeenCalledTimes(1)

      dispatchSpy.mockClear()
      // Simulate resetTabDocument replacing EditorState on the same EditorView.
      act(() => {
        view.setState(EditorState.create({ doc: "alpha delta alpha alpha", extensions: [searchHighlightExtension] }))
        store.bumpDocVersion(1)
      })
      // Fresh EditorState has null searchHighlightConfig, so FindBarHost restores highlights once.
      expect(dispatchSpy).toHaveBeenCalledTimes(1)
      expect(view.dom.querySelectorAll(".omd-search-match").length).toBe(3)
    } finally {
      view.destroy()
      parent.remove()
    }
  })

  it("counts synchronously on initial open for >4KiB docs and debounces textDoc-only recounts while typing", () => {
    setLocale("en")
    vi.useFakeTimers()
    const parent = document.createElement("div")
    document.body.appendChild(parent)
    const initialDoc = `alpha ${"x".repeat(5_000)}`
    const view = new EditorView({
      state: EditorState.create({ doc: initialDoc, extensions: [searchHighlightExtension] }),
      parent,
    })
    const store = storeWith(initialDoc)
    try {
      render(
        <FindBarHost
          store={store}
          find={fakeFind({ open: true, query: "alpha", activeMatch: null })}
          isSafeMode={() => false}
          getView={() => view}
          activeTabId={1}
        />,
      )
      expect(screen.getByText("0 of 1")).toBeTruthy()

      act(() => {
        view.dispatch({ changes: { from: view.state.doc.length, insert: " alpha" } })
        store.bumpDocVersion(1)
      })
      // Not recounted synchronously on every keystroke for >4KiB docs.
      expect(screen.getByText("0 of 1")).toBeTruthy()

      act(() => {
        vi.advanceTimersByTime(200)
      })
      expect(screen.getByText("0 of 2")).toBeTruthy()
    } finally {
      vi.useRealTimers()
      view.destroy()
      parent.remove()
    }
  })

  it("derives readOnly live from registry active-view transitions after deferred revive even when readOnly prop is stale false", () => {
    setLocale("en")
    const registry = createEditorRegistry()
    const store = storeWith("alpha beta alpha")
    const parent = document.createElement("div")
    document.body.appendChild(parent)
    const readOnlyView = new EditorView({
      state: EditorState.create({
        doc: "alpha beta alpha",
        extensions: [EditorState.readOnly.of(true), searchHighlightExtension],
      }),
      parent,
    })
    try {
      // Simulate AppCanvas during deferred revive: activeView is null, so prop readOnly=false.
      render(
        <FindBarHost
          store={store}
          find={fakeFind({ open: true, replaceOpen: true, query: "alpha", activeMatch: null })}
          isSafeMode={() => false}
          getView={() => registry.getActiveView()}
          subscribeActiveView={registry.subscribeActiveView}
          activeTabId={1}
          readOnly={false}
        />,
      )
      const replaceInput = screen.getByLabelText("Replace") as HTMLInputElement
      expect(replaceInput.disabled).toBe(false)

      // Deferred revive finishes in useLayoutEffect without re-rendering App.tsx.
      act(() => {
        registry.add(1, readOnlyView)
        registry.setActiveView(1)
      })

      expect(replaceInput.disabled).toBe(true)
      expect((screen.getByRole("button", { name: "Replace" }) as HTMLButtonElement).disabled).toBe(true)
      expect((screen.getByRole("button", { name: "Replace all" }) as HTMLButtonElement).disabled).toBe(true)
      expect(readOnlyView.dom.querySelectorAll(".omd-search-match").length).toBe(2)
    } finally {
      readOnlyView.destroy()
      parent.remove()
    }
  })

  it("clears active match and worker document when documentId advances in-place on the same tab", () => {
    setLocale("en")
    const store = storeWith("alpha beta")
    const clearActiveMatch = vi.fn()
    render(
      <FindBarHost
        store={store}
        find={fakeFind({ open: true, query: "alpha", clearActiveMatch })}
        isSafeMode={() => false}
        activeTabId={1}
      />,
    )
    expect(clearActiveMatch).not.toHaveBeenCalled()

    const current = store.getWorkspace().tabs[0]
    const reloaded = advanceDocumentIdentity(current)
    act(() => {
      store.setWorkspace(replaceTabSession(store.getWorkspace(), reloaded))
    })

    expect(clearActiveMatch).toHaveBeenCalledTimes(1)
  })
})
