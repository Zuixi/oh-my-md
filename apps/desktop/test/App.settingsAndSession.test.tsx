import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import { screen, fireEvent, waitFor, act } from "@testing-library/react"
import type { EditorView } from "@codemirror/view"
import type { AutoPairOptions } from "@omd/engine"
import type { CreateEditorOptions } from "../src/Editor"
import { createAppHarness, expectPathShown, resetMountedApps } from "./appHarness"
import { DEFAULT_SETTINGS, type UserSettings } from "../src/settings"
import type { SavedSessionState } from "../src/sessionRestore"

vi.mock("@omd/engine", async importOriginal => {
  const actual = await importOriginal<typeof import("@omd/engine")>()
  return {
    ...actual,
    exportHtml: () => "<!doctype html><html>exported</html>",
    exportRichHtml: async () => "<!doctype html><html>exported</html>",
    collectOutline: () => [],
    getPendingOrderedListNormalization: vi.fn(() => null),
    acceptOrderedListNormalization: vi.fn(() => ({
      kind: "accepted" as const,
      transaction: {},
    })),
    rejectOrderedListNormalization: vi.fn(() => ({
      kind: "reverted" as const,
      transaction: {},
      restoredMarkers: 1,
      skippedMarkers: 0,
    })),
  }
})

const { editor } = vi.hoisted(() => ({
  editor: {
    create: vi.fn(),
    reset: vi.fn(),
    setAutoPair: vi.fn(),
  },
}))

vi.mock("../src/Editor", async importOriginal => {
  const actual = await importOriginal<typeof import("../src/Editor")>()
  return {
    ...actual,
    createEditor: (parent: HTMLElement, options: CreateEditorOptions) =>
      editor.create(parent, options),
    resetEditorDocument: (view: EditorView, options: CreateEditorOptions) =>
      editor.reset(view, options),
    setEditorAutoPair: (view: EditorView, options: AutoPairOptions) =>
      editor.setAutoPair(view, options),
  }
})

describe("App Settings & Session Restore integration", () => {
  beforeEach(() => {
    vi.useRealTimers()
    editor.setAutoPair.mockClear()
  })

  afterEach(() => {
    resetMountedApps()
  })

  it("loads user settings on startup and applies theme and CSS custom properties", async () => {
    const harness = createAppHarness(editor)
    const customSettings: UserSettings = {
      ...DEFAULT_SETTINGS,
      theme: "dark",
      fontSize: 18,
      lineHeight: 1.8,
      fontFamily: "Menlo, monospace",
      tabSize: 4,
      defaultMode: "source",
      spellcheck: true,
      loggingEnabled: true,
    }

    vi.mocked(harness.services.getSettings!).mockResolvedValue(customSettings)
    harness.renderApp()

    await waitFor(() => {
      expect(harness.services.getSettings).toHaveBeenCalled()
      expect(document.documentElement.dataset.theme).toBe("dark")
      expect(document.documentElement.style.getPropertyValue("--omd-font-size")).toBe("18px")
      expect(document.documentElement.style.getPropertyValue("--omd-line-height")).toBe("1.8")
      expect(document.documentElement.style.getPropertyValue("--omd-font-family")).toBe("Menlo, monospace")
    })
  })

  it("opens settings modal with Cmd+, shortcut, modifies a setting, and saves", async () => {
    const harness = createAppHarness(editor)
    harness.renderApp()

    // Press Cmd+,
    fireEvent.keyDown(window, { key: ",", metaKey: true })

    expect(await screen.findByRole("dialog", { name: "Preferences" })).toBeTruthy()

    // Switch to Editor tab and change font size input
    fireEvent.click(screen.getByRole("tab", { name: "Editor" }))
    const fontSizeInput = screen.getByLabelText("Font Size") as HTMLInputElement
    fireEvent.change(fontSizeInput, { target: { value: "20" } })

    // Click Done to save
    const doneBtn = screen.getByRole("button", { name: "Done" })
    fireEvent.click(doneBtn)

    await waitFor(() => {
      expect(harness.services.saveSettings).toHaveBeenCalledWith(
        expect.objectContaining({ fontSize: 20 }),
      )
      expect(screen.queryByRole("dialog", { name: "Preferences" })).toBeNull()
    })
  })

  it("reuses cached system fonts when reopening conditionally unmounted Settings", async () => {
    const harness = createAppHarness(editor)
    const listSystemFonts = vi.fn(async () => ["Arial", "Menlo"])
    harness.services.listSystemFonts = listSystemFonts
    harness.renderApp()

    fireEvent.keyDown(window, { key: ",", metaKey: true })
    fireEvent.click(await screen.findByRole("tab", { name: "Editor" }))
    fireEvent.click(screen.getByLabelText("Font Family"))
    await screen.findByRole("option", { name: "Arial" })
    expect(listSystemFonts).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByRole("button", { name: "Done" }))
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "Preferences" })).toBeNull()
    })

    // Reopening mounts a fresh SettingsModal instance and must hit the module cache.
    fireEvent.keyDown(window, { key: ",", metaKey: true })
    fireEvent.click(await screen.findByRole("tab", { name: "Editor" }))
    fireEvent.click(screen.getByLabelText("Font Family"))
    await screen.findByRole("option", { name: "Menlo" })
    expect(listSystemFonts).toHaveBeenCalledTimes(1)
  })

  it("hot-applies an auto pair toggle to every mounted editor view", async () => {
    const harness = createAppHarness(editor)
    harness.renderApp()
    await act(async () => { await Promise.resolve() })
    await harness.openInNewTab("/notes/second.md", "second")

    const views = harness.allEditors().map(handle => handle.view)
    expect(views.length).toBe(2)

    fireEvent.keyDown(window, { key: ",", metaKey: true })
    fireEvent.click(await screen.findByRole("tab", { name: "Editor" }))
    fireEvent.click(screen.getByLabelText("Auto pair quotes"))

    const expected: AutoPairOptions = { brackets: true, quotes: false, markdownSyntax: true }
    await waitFor(() => {
      for (const view of views) {
        expect(editor.setAutoPair).toHaveBeenCalledWith(view, expected)
      }
    })
    // The store persists what the editor actually received.
    await waitFor(() => {
      expect(harness.services.saveSettings).toHaveBeenCalledWith(
        expect.objectContaining({ autoPair: expected }),
      )
    })
  })

  it("pushes settings loaded at startup into already mounted editors", async () => {
    const harness = createAppHarness(editor)
    const saved: UserSettings = {
      ...DEFAULT_SETTINGS,
      autoPair: { brackets: false, quotes: true, markdownSyntax: true },
    }
    vi.mocked(harness.services.getSettings!).mockResolvedValue(saved)

    harness.renderApp()

    const view = harness.allEditors()[0].view
    await waitFor(() => {
      expect(view.dispatch).toHaveBeenCalledTimes(1)
      expect(view.dispatch).toHaveBeenCalledWith({
        effects: [
          expect.objectContaining({
            value: expect.objectContaining({
              extension: expect.any(Array),
            }),
          }),
        ],
      })
    })

    // A tab opened later is constructed with the toggles already applied, and
    // the restored/loaded document keeps them without a reopen.
    const created = harness.allEditors().length
    await harness.openInNewTab("/notes/later.md", "later")
    expect(harness.allEditors()[created].getOptions().autoPair).toEqual(saved.autoPair)
  })

  it("restores saved workspace folder and tabs from session state on startup", async () => {
    const harness = createAppHarness(editor)
    const savedSession: SavedSessionState = {
      folder: "/projects/my-notes",
      openPaths: ["/projects/my-notes/readme.md", "/projects/my-notes/todo.md"],
      activePath: "/projects/my-notes/todo.md",
    }

    vi.mocked(harness.services.getSessionState!).mockResolvedValue(savedSession)
    harness.seedFile("/projects/my-notes/readme.md", "Readme content")
    harness.seedFile("/projects/my-notes/todo.md", "Todo content")

    harness.renderApp()

    await waitFor(() => {
      expect(harness.services.getSessionState).toHaveBeenCalled()
      expect(harness.services.allowWorkspaceDir).toHaveBeenCalledWith("/projects/my-notes")
      expect(screen.getAllByText("todo.md").length).toBeGreaterThan(0)
      expect(screen.getAllByText("readme.md").length).toBeGreaterThan(0)
    })
  })

  it("debounces and saves workspace session state when tabs change", async () => {
    const harness = createAppHarness(editor)
    harness.seedFile("/notes/work.md", "work notes")
    harness.renderApp()

    await harness.openFileTab("/notes/work.md", "work notes")

    await waitFor(() => {
      expect(harness.services.saveSessionState).toHaveBeenCalledWith(
        expect.objectContaining({
          openPaths: expect.arrayContaining(["/notes/work.md"]),
          activePath: "/notes/work.md",
        }),
      )
    }, { timeout: 2500 })
  })

  describe("non-main window mount flow", () => {
    // windowScope.currentWindowLabel reads __TAURI_INTERNALS__ lazily at call
    // time, so stubbing the global before renderApp turns this webview into a
    // restored editor-N window — no module mocking needed.
    const tauriInternals = window as { __TAURI_INTERNALS__?: unknown }

    beforeEach(() => {
      tauriInternals.__TAURI_INTERNALS__ = { metadata: { currentWindow: { label: "editor-1" } } }
    })

    afterEach(() => {
      delete tauriInternals.__TAURI_INTERNALS__
    })

    it("restores its own session shard on mount without offering the app-global draft", async () => {
      const harness = createAppHarness(editor)
      const savedSession: SavedSessionState = {
        folder: null,
        openPaths: ["/projects/shard.md"],
        activePath: "/projects/shard.md",
      }
      vi.mocked(harness.services.getSessionState!).mockResolvedValue(savedSession)
      harness.seedFile("/projects/shard.md", "Shard content")
      harness.services.listRecoveries = vi.fn(async () => [])
      harness.services.readRecovery = vi.fn(async () => ({ path: null, contents: "" }))

      harness.renderApp()

      // The restored tab comes from THIS window's shard (get_session_state is
      // window-scoped) — not just geometry, and not a fresh untitled tab.
      await waitFor(() => {
        expect(harness.services.getSessionState).toHaveBeenCalled()
        expect(screen.getAllByText("shard.md").length).toBeGreaterThan(0)
      })
      // Recovery records are app-global: a non-main window must never even
      // list them, let alone offer the draft.
      expect(harness.services.listRecoveries).not.toHaveBeenCalled()
      expect(harness.services.readRecovery).not.toHaveBeenCalled()

      // Normal flow intact: the restored workspace re-arms the 1s debounce
      // and re-saves this window's shard.
      await waitFor(() => {
        expect(harness.services.saveSessionState).toHaveBeenCalledWith(
          expect.objectContaining({ openPaths: ["/projects/shard.md"] }),
        )
      }, { timeout: 2500 })
    })

    it("keeps the fresh untitled tab on an empty shard and never drafts", async () => {
      const harness = createAppHarness(editor)
      // Empty shard (get_session_state "{}"): nothing to restore.
      vi.mocked(harness.services.getSessionState!).mockResolvedValue({
        folder: null,
        openPaths: [],
        activePath: null,
      })
      harness.services.listRecoveries = vi.fn(async () => [])

      harness.renderApp()

      await waitFor(() => {
        expect(harness.services.getSessionState).toHaveBeenCalled()
      })
      // Let the mount chain finish the restoreDraft gate decision.
      await act(async () => { await Promise.resolve() })

      expectPathShown("unnamed")
      expect(harness.services.listRecoveries).not.toHaveBeenCalled()
    })
  })
})

// Restarting to apply logging must not outrun the settings write: the restart
// replaces the process and the new one reads settings.json. This pins that the
// panel's restart action waits for the save the toggle itself triggered.
it("waits for the settings save before restarting to apply logging", async () => {
  const harness = createAppHarness(editor)
  let releaseSave!: () => void
  const saveGate = new Promise<void>(resolve => { releaseSave = resolve })
  vi.mocked(harness.services.saveSettings!).mockImplementation(async () => {
    await saveGate
    return true
  })
  harness.renderApp()
  await act(async () => { await Promise.resolve() })

  fireEvent.keyDown(window, { key: ",", metaKey: true })
  fireEvent.click(await screen.findByRole("tab", { name: "Logging" }))
  fireEvent.click(screen.getByLabelText("Save diagnostic logs"))
  fireEvent.click(screen.getByRole("button", { name: "Restart now to apply" }))

  await Promise.resolve()
  expect(harness.services.prepareUpdateRestart).not.toHaveBeenCalled()

  releaseSave()
  await vi.waitFor(() => expect(harness.services.restartApp!).toHaveBeenCalledOnce())
  expect(harness.services.prepareUpdateRestart).toHaveBeenCalledOnce()
})

describe("startup pending-open failure resilience", () => {
  it("completes themeSyncReady, locale init, session restore, and draft check when takePendingOpenFiles rejects", async () => {
    const harness = createAppHarness(editor)
    harness.services.takePendingOpenFiles = vi.fn(async () => {
      throw new Error("ipc pending-open failed")
    })
    harness.services.setWindowTheme = vi.fn(async () => undefined)
    harness.services.setMenuLocale = vi.fn(async () => undefined)
    harness.services.listRecoveries = vi.fn(async () => [])
    vi.mocked(harness.services.getSessionState!).mockResolvedValue({
      folder: null,
      openPaths: ["/notes/recovered.md"],
      activePath: "/notes/recovered.md",
    })
    harness.seedFile("/notes/recovered.md", "Still restored")

    harness.renderApp()

    await waitFor(() => {
      expect(harness.services.setWindowTheme).toHaveBeenCalled()
      expect(harness.services.setMenuLocale).toHaveBeenCalled()
      expect(harness.services.getSessionState).toHaveBeenCalled()
      expect(harness.services.listRecoveries).toHaveBeenCalled()
      expect(screen.getAllByText("recovered.md").length).toBeGreaterThan(0)
    })
  })

  it("completes startup when takePendingOpenFiles throws synchronously", async () => {
    const harness = createAppHarness(editor)
    harness.services.takePendingOpenFiles = vi.fn(() => {
      throw new Error("sync pending-open crash")
    })
    harness.services.setWindowTheme = vi.fn(async () => undefined)
    vi.mocked(harness.services.getSessionState!).mockResolvedValue({
      folder: null,
      openPaths: ["/notes/sync-fallback.md"],
      activePath: "/notes/sync-fallback.md",
    })
    harness.seedFile("/notes/sync-fallback.md", "Sync fallback ok")

    harness.renderApp()

    await waitFor(() => {
      expect(harness.services.setWindowTheme).toHaveBeenCalled()
      expect(harness.services.getSessionState).toHaveBeenCalled()
      expect(screen.getAllByText("sync-fallback.md").length).toBeGreaterThan(0)
    })
  })
})

describe("SettingsModal system font cache resilience", () => {
  it("retries after a transient listSystemFonts failure and deduplicates concurrent in-flight loads", async () => {
    const harness = createAppHarness(editor)
    let callCount = 0
    let resolveSecond!: (fonts: string[] | null) => void
    const listSystemFonts = vi.fn(() => {
      callCount += 1
      if (callCount === 1) return Promise.reject(new Error("transient font scan error"))
      return new Promise<string[] | null>(resolve => { resolveSecond = resolve })
    })
    harness.services.listSystemFonts = listSystemFonts

    harness.renderApp()
    await act(async () => { await Promise.resolve() })

    // Open Settings -> Editor -> open Font picker (first call fails transiently).
    fireEvent.keyDown(window, { key: ",", metaKey: true })
    fireEvent.click(await screen.findByRole("tab", { name: "Editor" }))
    const pickerButton = screen.getByRole("button", { name: "Font Family" })
    fireEvent.click(pickerButton)
    await waitFor(() => expect(listSystemFonts).toHaveBeenCalledTimes(1))
    // Close picker popover and Settings modal.
    fireEvent.click(pickerButton)
    fireEvent.click(screen.getByRole("button", { name: "Done" }))
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())

    // Reopen Settings -> Editor -> opening the picker retries instead of pinning the null failure.
    fireEvent.keyDown(window, { key: ",", metaKey: true })
    fireEvent.click(await screen.findByRole("tab", { name: "Editor" }))
    const retryButton = screen.getByRole("button", { name: "Font Family" })
    fireEvent.click(retryButton)
    // Close and immediately reopen while the second load is still in flight -> must deduplicate.
    fireEvent.click(retryButton)
    fireEvent.click(retryButton)
    expect(listSystemFonts).toHaveBeenCalledTimes(2)

    await act(async () => {
      resolveSecond(["Inter", "JetBrains Mono"])
      await Promise.resolve()
    })
    expect(await screen.findByRole("option", { name: "JetBrains Mono" })).toBeTruthy()
  })
})
