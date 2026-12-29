import { act, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"
import { createElement, StrictMode } from "react"
import type { EditorView } from "@codemirror/view"
import type { CreateEditorOptions } from "../src/Editor"
import {
  createAppHarness,
  expectPathShown,
  normalizationId,
  resetMountedApps,
  type FakeUpdateHandle,
} from "./appHarness"
import App from "../src/App"
import {
  STARTUP_UPDATE_CHECK_MS, RELEASES_URL, releaseTagUrl, windowsSetupAssetUrl,
} from "../src/constants"
import { DEFAULT_SETTINGS } from "../src/settings"
import type { PrepareUpdateRestartResult } from "../src/desktopServices"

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
  }
})

const originalUserAgentDesc = Object.getOwnPropertyDescriptor(window.navigator, "userAgent")

function stubUserAgent(value: string) {
  Object.defineProperty(window.navigator, "userAgent", { value, configurable: true })
}

afterEach(() => {
  vi.useRealTimers()
  if (originalUserAgentDesc) {
    Object.defineProperty(window.navigator, "userAgent", originalUserAgentDesc)
  } else {
    delete (window.navigator as { userAgent?: string }).userAgent
  }
  resetMountedApps()
})

function makeAppHarness() {
  return createAppHarness(editor)
}

function edit(harness: ReturnType<typeof makeAppHarness>, tabId: number, doc: string) {
  harness.editorForTab(tabId).emit({ doc, docChanged: true, pendingNormalization: null })
}

function openPaletteAndRun(query: string) {
  fireEvent.keyDown(window, { key: "p", metaKey: true, shiftKey: true })
  fireEvent.change(screen.getByPlaceholderText("Run a command…"), { target: { value: query } })
  fireEvent.keyDown(screen.getByPlaceholderText("Run a command…"), { key: "Enter" })
}

async function reachDownloaded(
  harness: ReturnType<typeof makeAppHarness>,
  props?: { docMaterializeMs?: number },
): Promise<FakeUpdateHandle> {
  harness.services.updateCapability = vi.fn(async () => ({ check: true, install: true }))
  const handle = harness.updates.nextAvailable()
  harness.renderApp(props)
  openPaletteAndRun("check")
  await waitFor(() => expect(harness.updates.lastHandle()).toBe(handle))
  fireEvent.click(screen.getByRole("button", { name: "Download update" }))
  await waitFor(() => expect(handle.download).toHaveBeenCalled())
  handle.finishDownload()
  await waitFor(() => screen.getByRole("button", { name: "Restart and install" }))
  return handle
}

function updateBannerList(): Element | null {
  return document.querySelector(".update-banner-blocked-list")
}

describe("App update integration", () => {
  it("runs one startup check eight seconds after mount, surfaces StatusBar pill quietly, and expands on click", async () => {
    const harness = makeAppHarness()
    harness.services.updateCapability = vi.fn(async () => ({ check: true, install: true }))
    const handle = harness.updates.nextAvailable({ version: "0.9.9" })

    vi.useFakeTimers()
    harness.renderApp()

    await act(async () => { await vi.advanceTimersByTimeAsync(STARTUP_UPDATE_CHECK_MS - 1) })
    expect(document.querySelector(".update-banner")).toBeNull()
    expect(document.querySelector(".statusbar-update-pill")).toBeNull()
    expect(harness.updates.lastHandle()).toBeNull()

    await act(async () => { await vi.advanceTimersByTimeAsync(1) })
    for (let i = 0; i < 5; i += 1) {
      await act(async () => { await Promise.resolve() })
    }
    expect(harness.updates.lastHandle()).toBe(handle)
    expect(document.querySelector(".update-banner")).toBeNull()
    const pill = document.querySelector(".statusbar-update-pill")
    expect(pill?.textContent).toContain("0.9.9")

    fireEvent.click(pill!)
    expect(document.querySelector(".update-banner-message")?.textContent).toContain("0.9.9")
  })

  it("reuses an already-downloaded local package directly without downloading again", async () => {
    const harness = makeAppHarness()
    harness.services.updateCapability = vi.fn(async () => ({ check: true, install: true }))
    const handle = harness.updates.nextAvailable({ version: "0.9.9", cachedBytes: 1024, alreadyDownloaded: true })

    harness.renderApp()
    openPaletteAndRun("check")

    await waitFor(() => screen.getByRole("button", { name: "Restart and install" }))
    expect(handle.download).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole("button", { name: "Restart and install" }))
    await waitFor(() => expect(handle.install).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(harness.updates.relaunch()).toHaveBeenCalledTimes(1))
  })

  it("logs a startup check failure through the log hook with no user UI", async () => {
    const harness = makeAppHarness()
    harness.services.updateCapability = vi.fn(async () => ({ check: true, install: true }))
    harness.updates.nextCheckError(new Error("Failed to fetch release JSON"))
    const logUpdateFailure = vi.fn()

    vi.useFakeTimers()
    harness.renderApp({ logUpdateFailure })

    await act(async () => { await vi.advanceTimersByTimeAsync(STARTUP_UPDATE_CHECK_MS) })
    for (let i = 0; i < 5; i += 1) {
      await act(async () => { await Promise.resolve() })
    }
    expect(logUpdateFailure).toHaveBeenCalledTimes(1)
    expect(logUpdateFailure).toHaveBeenCalledWith("network")
    expect(harness.services.reportError).not.toHaveBeenCalled()
    expect(harness.services.notifySuccess).not.toHaveBeenCalled()
    expect(document.querySelector(".update-banner")).toBeNull()
  })

  it("runs a manual check from the command palette and shows the available update", async () => {
    const harness = makeAppHarness()
    harness.services.updateCapability = vi.fn(async () => ({ check: true, install: true }))
    const handle = harness.updates.nextAvailable({ version: "0.2.0" })

    harness.renderApp()
    openPaletteAndRun("check")

    await waitFor(() => expect(harness.updates.lastHandle()).toBe(handle))
    expect(document.querySelector(".update-banner-message")?.textContent).toContain("0.2.0")
  })

  it("reports manual no-update as current and manual failure with a failed banner", async () => {
    const harness = makeAppHarness()
    harness.services.updateCapability = vi.fn(async () => ({ check: true, install: true }))

    harness.updates.nextNoUpdate()
    harness.renderApp()
    openPaletteAndRun("check")
    await waitFor(() =>
      expect(harness.services.notifySuccess).toHaveBeenCalledWith("oh-my-md is up to date."))
    expect(document.querySelector(".update-banner")).toBeNull()
    expect(harness.services.reportError).not.toHaveBeenCalled()
  })

  it("classifies a manual check failure into the failed banner and a service error", async () => {
    const harness = makeAppHarness()
    harness.services.updateCapability = vi.fn(async () => ({ check: true, install: true }))
    harness.updates.nextCheckError(new Error("Fetch timed out"))

    harness.renderApp()
    openPaletteAndRun("check")

    await waitFor(() =>
      expect(document.querySelector(".update-banner-message")?.textContent)
        .toContain("Could not reach the update service"))
    await waitFor(() => expect(harness.services.reportError).toHaveBeenCalled())
    expect(String(vi.mocked(harness.services.reportError).mock.calls[0][0]))
      .toContain("Could not reach the update service")
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy()
    expect(screen.getByRole("button", { name: "Open Release" })).toBeTruthy()
  })

  it("downloads only after the explicit user action, showing progress and completion", async () => {
    const harness = makeAppHarness()
    harness.services.updateCapability = vi.fn(async () => ({ check: true, install: true }))
    const handle = harness.updates.nextAvailable()

    harness.renderApp()
    openPaletteAndRun("check")
    await waitFor(() => expect(harness.updates.lastHandle()).toBe(handle))
    expect(handle.download).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole("button", { name: "Download update" }))
    await waitFor(() => expect(handle.download).toHaveBeenCalled())
    expect(document.querySelector(".update-banner-message")?.textContent)
      .toContain("Downloading oh-my-md")

    handle.emitDownload({ kind: "snapshot", downloaded: 256, total: 1024, resumed: false })
    await waitFor(() => {
      const progress = document.querySelector(".update-banner-progress")?.textContent
      expect(progress).toContain("256 B")
      expect(progress).toContain("1 KB")
    })

    handle.finishDownload()
    await waitFor(() =>
      expect(document.querySelector(".update-banner-message")?.textContent)
        .toContain("ready to install"))
  })

  it("routes a Windows check-only package to the versioned NSIS installer without downloading", async () => {
    stubUserAgent("Mozilla/5.0 (Windows NT 10.0; Win64; x64)")
    const harness = makeAppHarness()
    harness.services.updateCapability = vi.fn(async () => ({ check: true, install: false }))
    const handle = harness.updates.nextAvailable()
    const openExternal = vi.fn(async () => undefined)
    harness.services.openExternal = openExternal

    harness.renderApp()
    openPaletteAndRun("check")
    const button = await screen.findByRole("button", { name: "Download installer (NSIS)" })
    expect(screen.queryByRole("button", { name: "Download update" })).toBeNull()

    fireEvent.click(button)
    await waitFor(() =>
      expect(openExternal).toHaveBeenCalledWith(windowsSetupAssetUrl(handle.version)))
    expect(openExternal).not.toHaveBeenCalledWith(RELEASES_URL)
    expect(handle.download).not.toHaveBeenCalled()
  })

  it("routes a Linux check-only package to the versioned Release tag page without downloading", async () => {
    stubUserAgent("Mozilla/5.0 (X11; Linux x86_64)")
    const harness = makeAppHarness()
    harness.services.updateCapability = vi.fn(async () => ({ check: true, install: false }))
    const handle = harness.updates.nextAvailable()
    const openExternal = vi.fn(async () => undefined)
    harness.services.openExternal = openExternal

    harness.renderApp()
    openPaletteAndRun("check")
    const button = await screen.findByRole("button", { name: "Download from Release" })
    expect(screen.queryByRole("button", { name: "Download installer (NSIS)" })).toBeNull()

    fireEvent.click(button)
    await waitFor(() =>
      expect(openExternal).toHaveBeenCalledWith(releaseTagUrl(handle.version)))
    expect(handle.download).not.toHaveBeenCalled()
  })

  it("falls back to the Release page when the installer deep-link open fails", async () => {
    stubUserAgent("Mozilla/5.0 (Windows NT 10.0; Win64; x64)")
    const harness = makeAppHarness()
    harness.services.updateCapability = vi.fn(async () => ({ check: true, install: false }))
    harness.updates.nextAvailable()
    const openExternal = vi.fn(async (url: string) => {
      if (url.includes("/releases/download/")) throw new Error("no opener")
    })
    harness.services.openExternal = openExternal as unknown as typeof harness.services.openExternal

    harness.renderApp()
    openPaletteAndRun("check")
    fireEvent.click(await screen.findByRole("button", { name: "Download installer (NSIS)" }))
    await waitFor(() => expect(openExternal).toHaveBeenCalledWith(RELEASES_URL))
  })

  it("reports a Release-page open failure at the service boundary", async () => {
    stubUserAgent("Mozilla/5.0 (Windows NT 10.0; Win64; x64)")
    const harness = makeAppHarness()
    harness.services.updateCapability = vi.fn(async () => ({ check: true, install: false }))
    harness.updates.nextAvailable()
    harness.services.openExternal = vi.fn(async () => { throw new Error("no opener") })

    harness.renderApp()
    openPaletteAndRun("check")
    fireEvent.click(await screen.findByRole("button", { name: "Download installer (NSIS)" }))

    await waitFor(() => expect(harness.services.reportError).toHaveBeenCalled())
    expect(String(vi.mocked(harness.services.reportError).mock.calls[0][0]))
      .toContain("Could not open the Release page")
  })

  it("blocks on dirty named files, offers Save all and install, and installs immediately after saving", async () => {
    const harness = makeAppHarness()
    const handle = await reachDownloaded(harness)
    await harness.openFileTab("/notes/a.md", "saved")
    edit(harness, 1, "unsaved words")

    fireEvent.click(screen.getByRole("button", { name: "Restart and install" }))

    await waitFor(() => expect(updateBannerList()?.textContent).toContain("a.md"))
    expect(updateBannerList()?.textContent).toContain("Unsaved changes")
    expect(harness.services.prepareUpdateRestart).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole("button", { name: "Save all and install" }))
    await waitFor(() => expect(handle.install).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(harness.updates.relaunch()).toHaveBeenCalledTimes(1))
    expect(harness.disk("/notes/a.md").contents()).toBe("unsaved words")
  })

  it("auto-updates blocked banner to ready-to-install as soon as the user saves manually", async () => {
    const harness = makeAppHarness()
    const handle = await reachDownloaded(harness)
    await harness.openFileTab("/notes/a.md", "saved")
    edit(harness, 1, "unsaved words")

    fireEvent.click(screen.getByRole("button", { name: "Restart and install" }))
    await waitFor(() => expect(updateBannerList()?.textContent).toContain("a.md"))

    await harness.saveActive()

    await waitFor(() =>
      expect(document.querySelector(".update-banner-message")?.textContent)
        .toContain("All documents are saved"))

    edit(harness, 1, "edited again after save")
    await waitFor(() =>
      expect(document.querySelector(".update-banner-message")?.textContent)
        .not.toContain("All documents are saved"))

    await harness.saveActive()
    fireEvent.click(screen.getByRole("button", { name: "Restart and install" }))
    await waitFor(() => expect(handle.install).toHaveBeenCalledTimes(1))
  })

  it("does not silently accept pending normalization when Save all and install runs across tabs", async () => {
    const harness = makeAppHarness()
    const handle = await reachDownloaded(harness)
    await harness.openFileTab("/notes/a.md", "saved-a")
    await harness.openInNewTab("/notes/b.md", "1. a\n3. b")
    edit(harness, 1, "edited-a")
    edit(harness, 2, "1. a\n2. b")

    const gate = harness.pauseNextSave()
    fireEvent.click(screen.getByRole("button", { name: "Restart and install" }))
    await waitFor(() => screen.getByRole("button", { name: "Save all and install" }))

    fireEvent.click(screen.getByRole("button", { name: "Save all and install" }))
    await act(async () => { await Promise.resolve() })
    harness.emitPending(2, normalizationId(2))
    gate.resolve()

    await waitFor(() => expect(updateBannerList()?.textContent).toContain("Ordered-list review pending"))
    expect(handle.install).not.toHaveBeenCalled()
    expect(harness.disk("/notes/b.md").contents()).toBe("1. a\n3. b")
  })

  it("preserves downloaded state in StatusBar when clicking Install later from blocked", async () => {
    const harness = makeAppHarness()
    const handle = await reachDownloaded(harness)
    await harness.openFileTab("/notes/a.md", "saved")
    edit(harness, 1, "unsaved words")

    fireEvent.click(screen.getByRole("button", { name: "Restart and install" }))
    await waitFor(() => expect(updateBannerList()?.textContent).toContain("a.md"))

    fireEvent.click(screen.getByRole("button", { name: "Install later" }))
    await waitFor(() => expect(document.querySelector(".update-banner")).toBeNull())
    expect(handle.close).not.toHaveBeenCalled()
    const pill = document.querySelector(".statusbar-update-pill")
    expect(pill).toBeTruthy()

    await harness.saveActive()
    fireEvent.click(pill!)
    await waitFor(() => screen.getByRole("button", { name: "Restart and install" }))
    expect(handle.download).toHaveBeenCalledTimes(1)
  })

  it("blocks restart while a tab is in a save conflict", async () => {
    const harness = makeAppHarness()
    await reachDownloaded(harness)
    await harness.openFileTab("/notes/a.md", "saved")
    harness.disk("/notes/a.md").set("theirs")
    edit(harness, 1, "mine")
    await harness.saveActive()
    await waitFor(() => expect(screen.getByRole("status", { name: "Save conflict" })).toBeTruthy())

    fireEvent.click(screen.getByRole("button", { name: "Restart and install" }))

    await waitFor(() => expect(updateBannerList()?.textContent).toContain("a.md"))
    expect(updateBannerList()?.textContent).toContain("Save conflict")
    expect(screen.queryByRole("button", { name: "Save all and install" })).toBeNull()
  })

  it("blocks restart after a failed save", async () => {
    const harness = makeAppHarness()
    await reachDownloaded(harness)
    await harness.openFileTab("/notes/a.md", "saved")
    edit(harness, 1, "edited")
    harness.failNextSave({ code: "internal", message: "disk full" })
    await harness.saveActive()
    await waitFor(() => expect(screen.getByText("save failed")).toBeTruthy())

    fireEvent.click(screen.getByRole("button", { name: "Restart and install" }))

    await waitFor(() => expect(updateBannerList()?.textContent).toContain("a.md"))
    expect(updateBannerList()?.textContent).toContain("Save failed")
  })

  it("blocks restart while a tab is actively saving", async () => {
    const harness = makeAppHarness()
    await reachDownloaded(harness)
    await harness.openFileTab("/notes/a.md", "saved")
    edit(harness, 1, "edited")
    const gate = harness.pauseNextSave()
    await harness.saveActive()

    fireEvent.click(screen.getByRole("button", { name: "Restart and install" }))

    await waitFor(() => expect(updateBannerList()?.textContent).toContain("a.md"))
    expect(updateBannerList()?.textContent).toContain("Currently saving")
    gate.resolve()
    await act(async () => { await Promise.resolve() })
  })

  it("blocks restart while ordered-list normalization is pending", async () => {
    const harness = makeAppHarness()
    await reachDownloaded(harness)
    await harness.openFileTab("/notes/a.md", "1. a\n3. b")
    harness.emitPending(1, normalizationId(1))

    fireEvent.click(screen.getByRole("button", { name: "Restart and install" }))

    await waitFor(() => expect(updateBannerList()?.textContent).toContain("a.md"))
    expect(updateBannerList()?.textContent).toContain("Ordered-list review pending")
  })

  it("blocks restart while a file is opening and clears automatically when the open finishes", async () => {
    const harness = makeAppHarness()
    await reachDownloaded(harness)
    let rejectRead!: (error: Error) => void
    vi.mocked(harness.services.readDocument).mockReturnValueOnce(
      new Promise((_, reject) => { rejectRead = reject }),
    )
    vi.mocked(harness.services.pickOpenPath).mockResolvedValueOnce("/notes/a.md")
    fireEvent.keyDown(window, { key: "o", metaKey: true })
    await act(async () => { await Promise.resolve() })

    fireEvent.click(screen.getByRole("button", { name: "Restart and install" }))

    await waitFor(() => expect(updateBannerList()?.textContent).toContain("Opening the file"))

    rejectRead(new Error("cancelled"))
    await waitFor(() =>
      expect(document.querySelector(".update-banner-message")?.textContent)
        .toContain("All documents are saved"))
  })

  it("flushes the materializer so the last edit is visible before readiness", async () => {
    const harness = makeAppHarness()
    await reachDownloaded(harness, { docMaterializeMs: 60_000 })
    await harness.openFileTab("/notes/a.md", "saved")
    edit(harness, 1, "last words before install")

    fireEvent.click(screen.getByRole("button", { name: "Restart and install" }))

    await waitFor(() => expect(updateBannerList()?.textContent).toContain("a.md"))
    expect(updateBannerList()?.textContent).toContain("Unsaved changes")
    expect(harness.services.prepareUpdateRestart).not.toHaveBeenCalled()
  })

  it("navigates to the first blocked document from the banner", async () => {
    const harness = makeAppHarness()
    await reachDownloaded(harness)
    await harness.openFileTab("/notes/a.md", "saved")
    await harness.openInNewTab("/notes/b.md", "clean")
    edit(harness, 1, "dirty draft")

    fireEvent.click(screen.getByRole("button", { name: "Restart and install" }))
    await waitFor(() => expect(updateBannerList()?.textContent).toContain("a.md"))

    fireEvent.click(screen.getByRole("button", { name: "View first problem document" }))
    await waitFor(() => expectPathShown("/notes/a.md", { dirty: true }))
  })

  it("keeps the app mounted after a session-flush timeout and never installs", async () => {
    const harness = makeAppHarness()
    const handle = await reachDownloaded(harness)
    harness.services.prepareUpdateRestart = vi.fn<() => Promise<PrepareUpdateRestartResult>>(async () => ({ kind: "timedOut" }))

    fireEvent.click(screen.getByRole("button", { name: "Restart and install" }))

    await waitFor(() =>
      expect(document.querySelector(".update-banner-message")?.textContent)
        .toContain("did not finish saving session state"))
    expect(handle.install).not.toHaveBeenCalled()
    expect(harness.updates.relaunch()).not.toHaveBeenCalled()
    expectPathShown("unnamed")
  })

  it("installs and relaunches in one click when all documents are clean", async () => {
    const harness = makeAppHarness()
    const handle = await reachDownloaded(harness)

    fireEvent.click(screen.getByRole("button", { name: "Restart and install" }))

    await waitFor(() => expect(handle.install).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(harness.updates.relaunch()).toHaveBeenCalledTimes(1))
  })

  it("hiding during a download collapses into a StatusBar pill, stays hidden across progress, and reappears on completion", async () => {
    const harness = makeAppHarness()
    harness.services.updateCapability = vi.fn(async () => ({ check: true, install: true }))
    const handle = harness.updates.nextAvailable()

    harness.renderApp()
    openPaletteAndRun("check")
    await waitFor(() => screen.getByRole("button", { name: "Download update" }))
    fireEvent.click(screen.getByRole("button", { name: "Download update" }))
    await waitFor(() => expect(handle.download).toHaveBeenCalled())

    fireEvent.click(screen.getByRole("button", { name: "Hide" }))
    await waitFor(() => expect(document.querySelector(".update-banner")).toBeNull())
    expect(document.querySelector(".statusbar-update-pill")).toBeTruthy()

    handle.emitDownload({ kind: "snapshot", downloaded: 500, total: 1000, resumed: false })
    await waitFor(() =>
      expect(document.querySelector(".statusbar-update-pill")?.textContent).toContain("50%"))
    expect(document.querySelector(".update-banner")).toBeNull()

    fireEvent.click(document.querySelector(".statusbar-update-pill")!)
    await waitFor(() => expect(document.querySelector(".update-banner")).toBeTruthy())

    fireEvent.click(screen.getByRole("button", { name: "Hide" }))
    await waitFor(() => expect(document.querySelector(".update-banner")).toBeNull())
    handle.finishDownload()
    await waitFor(() =>
      expect(document.querySelector(".update-banner-message")?.textContent)
        .toContain("ready to install"))
  })

  it("cancelling a download returns cleanly to a resumable available state without error toast", async () => {
    const harness = makeAppHarness()
    harness.services.updateCapability = vi.fn(async () => ({ check: true, install: true }))
    const handle = harness.updates.nextAvailable()

    harness.renderApp()
    openPaletteAndRun("check")
    await waitFor(() => screen.getByRole("button", { name: "Download update" }))
    fireEvent.click(screen.getByRole("button", { name: "Download update" }))
    await waitFor(() => expect(handle.download).toHaveBeenCalled())

    handle.emitDownload({ kind: "snapshot", downloaded: 4096, total: 8192, resumed: false })
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }))

    await waitFor(() => expect(screen.getByRole("button", { name: "Resume download" })).toBeTruthy())
    expect(harness.services.reportError).not.toHaveBeenCalled()
  })

  it("skips the 8s startup check when autoCheckUpdates is disabled in settings", async () => {
    const harness = makeAppHarness()
    harness.services.updateCapability = vi.fn(async () => ({ check: true, install: true }))
    harness.services.getSettings = vi.fn(async () => ({ ...DEFAULT_SETTINGS, autoCheckUpdates: false }))
    harness.updates.nextAvailable({ version: "0.9.9" })

    vi.useFakeTimers()
    harness.renderApp()
    for (let i = 0; i < 5; i += 1) {
      await act(async () => { await Promise.resolve() })
    }
    await act(async () => { await vi.advanceTimersByTimeAsync(STARTUP_UPDATE_CHECK_MS + 100) })
    for (let i = 0; i < 5; i += 1) {
      await act(async () => { await Promise.resolve() })
    }

    expect(harness.updates.adapter().check).not.toHaveBeenCalled()
    expect(document.querySelector(".update-banner")).toBeNull()
  })

  it("waits for slow settings load before deciding whether to run the startup update check", async () => {
    let resolveSettings!: (value: typeof DEFAULT_SETTINGS) => void
    const harness = makeAppHarness()
    harness.services.updateCapability = vi.fn(async () => ({ check: true, install: true }))
    harness.services.getSettings = vi.fn(
      () => new Promise<typeof DEFAULT_SETTINGS>(res => { resolveSettings = res }),
    )
    harness.updates.nextAvailable({ version: "0.9.9" })

    vi.useFakeTimers()
    harness.renderApp()

    await act(async () => { await vi.advanceTimersByTimeAsync(STARTUP_UPDATE_CHECK_MS + 100) })
    for (let i = 0; i < 5; i += 1) {
      await act(async () => { await Promise.resolve() })
    }
    expect(harness.updates.adapter().check).not.toHaveBeenCalled()

    resolveSettings({ ...DEFAULT_SETTINGS, autoCheckUpdates: false })
    for (let i = 0; i < 8; i += 1) {
      await act(async () => { await Promise.resolve() })
    }
    expect(harness.updates.adapter().check).not.toHaveBeenCalled()
    expect(document.querySelector(".update-banner")).toBeNull()
  })

  it("shows an installed banner with Restart now and StatusBar pill when relaunch fails after install", async () => {
    const harness = makeAppHarness()
    const handle = await reachDownloaded(harness)
    harness.updates.relaunch()
      .mockRejectedValueOnce(new Error("restart failed"))
      .mockResolvedValueOnce(undefined)

    fireEvent.click(screen.getByRole("button", { name: "Restart and install" }))

    await waitFor(() =>
      expect(document.querySelector(".update-banner-message")?.textContent)
        .toContain("has been installed"))
    expect(handle.install).toHaveBeenCalledTimes(1)
    expect(harness.services.reportError).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole("button", { name: "Restart later" }))
    await waitFor(() => expect(document.querySelector(".update-banner")).toBeNull())
    const pill = document.querySelector(".statusbar-update-pill")
    expect(pill?.textContent).toContain("Restart")
    fireEvent.click(pill!)
    await waitFor(() => screen.getByRole("button", { name: "Restart now" }))

    fireEvent.click(screen.getByRole("button", { name: "Restart now" }))
    await waitFor(() => expect(harness.updates.relaunch()).toHaveBeenCalledTimes(2))
  })

  it("disposes the coordinator and suppresses late publications after unmount", async () => {
    const harness = makeAppHarness()
    harness.services.updateCapability = vi.fn(async () => ({ check: true, install: true }))
    const handle = harness.updates.nextAvailable()

    const rendered = harness.renderApp()
    openPaletteAndRun("check")
    await waitFor(() => expect(harness.updates.lastHandle()).toBe(handle))
    fireEvent.click(screen.getByRole("button", { name: "Download update" }))
    await waitFor(() => expect(handle.download).toHaveBeenCalled())

    rendered.unmount()
    expect(handle.close).toHaveBeenCalled()

    handle.emitDownload({ kind: "snapshot", downloaded: 0, total: 8, resumed: false })
    handle.finishDownload()
    await act(async () => { await Promise.resolve() })
    expect(document.querySelector(".update-banner")).toBeNull()
  })

  it("keeps a live coordinator when StrictMode double-invokes mount effects", async () => {
    const harness = makeAppHarness()
    harness.services.updateCapability = vi.fn(async () => ({ check: true, install: true }))
    const handle = harness.updates.nextAvailable()

    vi.useFakeTimers()
    render(
      createElement(StrictMode, null,
        createElement(App, {
          services: harness.services,
          updateAdapter: harness.updates.adapter(),
        })),
    )

    await act(async () => { await vi.advanceTimersByTimeAsync(STARTUP_UPDATE_CHECK_MS) })
    for (let i = 0; i < 5; i += 1) {
      await act(async () => { await Promise.resolve() })
    }

    expect(harness.updates.lastHandle()).toBe(handle)
    expect(document.querySelector(".statusbar-update-pill")).toBeTruthy()
    const before = harness.updates.adapter().check.mock.calls.length
    openPaletteAndRun("check")
    await act(async () => { await Promise.resolve() })
    for (let i = 0; i < 5; i += 1) {
      await act(async () => { await Promise.resolve() })
    }
    expect(harness.updates.adapter().check.mock.calls.length)
      .toBe(before + 1)
  })

  it("skips the startup update check when loading persisted settings fails", async () => {
    const harness = makeAppHarness()
    harness.services.updateCapability = vi.fn(async () => ({ check: true, install: true }))
    harness.services.getSettings = vi.fn(async () => { throw new Error("settings unreadable") })
    harness.updates.nextAvailable()

    vi.useFakeTimers()
    harness.renderApp()
    await act(async () => { await vi.advanceTimersByTimeAsync(STARTUP_UPDATE_CHECK_MS) })
    for (let i = 0; i < 5; i += 1) {
      await act(async () => { await Promise.resolve() })
    }

    expect(harness.updates.adapter().check).not.toHaveBeenCalled()
  })
})
