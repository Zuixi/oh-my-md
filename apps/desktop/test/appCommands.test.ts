import { Compartment, EditorState } from "@codemirror/state"
import { EditorView } from "@codemirror/view"
import { afterEach, describe, expect, it, vi } from "vitest"
import { buildAppCommands, type AppCommandsContext } from "../src/appCommands"
import { pasteBookmarkExtension } from "../src/pasteBookmark"
import { DEFAULT_SETTINGS } from "../src/settings"
import type { EditorSession } from "../src/session"
import type { Workspace } from "../src/workspace"

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function makeSession(id: number, documentId: number): EditorSession {
  return {
    id,
    documentId,
    persistence: { kind: "untitled", savedContents: "" },
  }
}

function makeContext(opts: {
  getView: () => EditorView | null
  getSession: () => EditorSession
  getWorkspace: () => Workspace
  tabById: (id: number) => EditorSession | undefined
}): AppCommandsContext {
  const noop = () => undefined
  const asyncNoop = async () => undefined
  return {
    services: {} as AppCommandsContext["services"],
    t: key => key,
    getView: opts.getView,
    getSession: opts.getSession,
    getWorkspace: opts.getWorkspace,
    tabById: opts.tabById,
    openFile: asyncNoop,
    saveFile: asyncNoop,
    newTab: noop,
    chooseFolder: asyncNoop,
    openCoordinator: { openQuickOpen: asyncNoop } as unknown as AppCommandsContext["openCoordinator"],
    findReplace: { setOpen: noop, setReplaceOpen: noop } as unknown as AppCommandsContext["findReplace"],
    search: { setOpen: noop } as unknown as AppCommandsContext["search"],
    requestCloseTab: noop,
    clearRecents: noop,
    openVersionHistory: asyncNoop,
    setTheme: noop,
    setCustomCss: noop,
    setFocusMode: noop,
    setSettingsOpen: noop,
    setSidebarOpen: noop,
    setOutlineOpen: noop,
    setTypewriter: noop,
    setAboutOpen: noop,
    customCss: "",
    exportOptions: () => ({
      width: DEFAULT_SETTINGS.exportWidth,
      scale: DEFAULT_SETTINGS.exportScale,
      theme: "light",
    }),
    showTransientStatus: noop,
    updateCoordinatorRef: { current: null },
    pasteOptions: () => ({}) as ReturnType<AppCommandsContext["pasteOptions"]>,
    imageInsertOptions: () => ({}) as ReturnType<AppCommandsContext["imageInsertOptions"]>,
    documentScaleRegistry: { isReadOnly: () => false } as unknown as AppCommandsContext["documentScaleRegistry"],
  }
}

function mountEditor(doc: string, from: number, to: number, readOnly = false) {
  const parent = document.createElement("div")
  document.body.appendChild(parent)
  const readOnlyComp = new Compartment()
  const events: string[] = []
  const view = new EditorView({
    state: EditorState.create({
      doc,
      selection: { anchor: from, head: to },
      extensions: [
        pasteBookmarkExtension,
        readOnlyComp.of(EditorState.readOnly.of(readOnly)),
        EditorView.updateListener.of(update => {
          for (const tr of update.transactions) {
            if (tr.isUserEvent("delete.cut")) events.push("delete.cut")
          }
        }),
      ],
    }),
    parent,
  })
  return {
    view,
    readOnlyComp,
    events,
    cleanup: () => {
      view.destroy()
      parent.remove()
    },
  }
}

describe("appCommands clipboard cut/copy guards", () => {
  const originalClipboard = navigator.clipboard

  afterEach(() => {
    Object.defineProperty(navigator, "clipboard", {
      value: originalClipboard,
      configurable: true,
    })
  })

  function mockClipboard(impl: (text: string) => Promise<void>) {
    const writeText = vi.fn(impl)
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    })
    return writeText
  }

  it("refuses cut in read-only before touching the clipboard, while still allowing copy", async () => {
    const writeText = mockClipboard(async () => undefined)
    const { view, cleanup } = mountEditor("hello world", 0, 5, true)
    const session = makeSession(1, 1)
    const commands = buildAppCommands(makeContext({
      getView: () => view,
      getSession: () => session,
      getWorkspace: () => ({ activeId: 1, tabs: [session], nextId: 2, folder: null }),
      tabById: () => session,
    }))
    try {
      commands.find(c => c.id === "cut")!.run()
      await Promise.resolve()
      expect(writeText).not.toHaveBeenCalled()
      expect(view.state.doc.toString()).toBe("hello world")

      commands.find(c => c.id === "copy")!.run()
      await Promise.resolve()
      expect(writeText).toHaveBeenCalledWith("hello")
    } finally {
      cleanup()
    }
  })

  it("does not overwrite clipboard when selection is empty", async () => {
    const writeText = mockClipboard(async () => undefined)
    const { view, cleanup } = mountEditor("hello world", 3, 3)
    const session = makeSession(1, 1)
    const commands = buildAppCommands(makeContext({
      getView: () => view,
      getSession: () => session,
      getWorkspace: () => ({ activeId: 1, tabs: [session], nextId: 2, folder: null }),
      tabById: () => session,
    }))
    try {
      commands.find(c => c.id === "cut")!.run()
      commands.find(c => c.id === "copy")!.run()
      await Promise.resolve()
      expect(writeText).not.toHaveBeenCalled()
      expect(view.state.doc.toString()).toBe("hello world")
    } finally {
      cleanup()
    }
  })

  it("cancels cut deletion when doc, selection, tab, documentId, or view changes while clipboard write is pending", async () => {
    const cases: Array<{
      name: string
      mutate: (args: {
        view: EditorView
        setActiveView: (v: EditorView | null) => void
        setActiveTab: (id: number) => void
        setDocumentId: (docId: number) => void
        cleanup: () => void
      }) => void
      expectedDoc: string
    }> = [
      {
        name: "doc mutated",
        mutate: ({ view }) => {
          view.dispatch({ changes: { from: 11, insert: "!" } })
        },
        expectedDoc: "hello world!",
      },
      {
        name: "selection moved",
        mutate: ({ view }) => {
          view.dispatch({ selection: { anchor: 6, head: 11 } })
        },
        expectedDoc: "hello world",
      },
      {
        name: "tab switched",
        mutate: ({ setActiveTab }) => {
          setActiveTab(2)
        },
        expectedDoc: "hello world",
      },
      {
        name: "active view changed",
        mutate: ({ setActiveView }) => {
          setActiveView(null)
        },
        expectedDoc: "hello world",
      },
      {
        name: "documentId reloaded",
        mutate: ({ setDocumentId }) => {
          setDocumentId(2)
        },
        expectedDoc: "hello world",
      },
      {
        name: "view destroyed",
        mutate: ({ view }) => {
          view.destroy()
        },
        expectedDoc: "hello world",
      },
    ]

    for (const testCase of cases) {
      const pending = deferred<void>()
      mockClipboard(() => pending.promise)
      const { view, cleanup } = mountEditor("hello world", 0, 5)
      let activeView: EditorView | null = view
      let activeTab = 1
      let docId = 1
      const commands = buildAppCommands(makeContext({
        getView: () => activeView,
        getSession: () => makeSession(activeTab, docId),
        getWorkspace: () => ({ activeId: activeTab, tabs: [makeSession(1, docId)], nextId: 2, folder: null }),
        tabById: id => (id === 1 ? makeSession(1, docId) : undefined),
      }))
      try {
        commands.find(c => c.id === "cut")!.run()
        testCase.mutate({
          view,
          setActiveView: v => { activeView = v },
          setActiveTab: id => { activeTab = id },
          setDocumentId: next => { docId = next },
          cleanup,
        })
        pending.resolve(undefined)
        await pending.promise
        await Promise.resolve()
        expect(view.state.doc.toString(), testCase.name).toBe(testCase.expectedDoc)
      } finally {
        cleanup()
      }
    }
  })

  it("cuts selected text with delete.cut userEvent when state stays unchanged", async () => {
    const writeText = mockClipboard(async () => undefined)
    const { view, events, cleanup } = mountEditor("hello world", 0, 5)
    const session = makeSession(1, 1)
    const commands = buildAppCommands(makeContext({
      getView: () => view,
      getSession: () => session,
      getWorkspace: () => ({ activeId: 1, tabs: [session], nextId: 2, folder: null }),
      tabById: () => session,
    }))
    try {
      commands.find(c => c.id === "cut")!.run()
      await Promise.resolve()
      await Promise.resolve()
      expect(writeText).toHaveBeenCalledWith("hello")
      expect(view.state.doc.toString()).toBe(" world")
      expect(events).toEqual(["delete.cut"])
    } finally {
      cleanup()
    }
  })
})
