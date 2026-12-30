import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"
import { SettingsModal } from "../src/SettingsModal"
import { DEFAULT_SETTINGS } from "../src/settings"
import { initLocale } from "../src/i18n"
import type { UpdateActions } from "../src/useAppLifecycleEffects"

function makeActions(overrides: Partial<UpdateActions> = {}): UpdateActions {
  return {
    check: vi.fn(),
    download: vi.fn(),
    cancelDownload: vi.fn(),
    hideBanner: vi.fn(),
    revealBanner: vi.fn(),
    dismiss: vi.fn(),
    retry: vi.fn(),
    requestInstall: vi.fn(),
    saveAllAndInstall: vi.fn(),
    relaunch: vi.fn(),
    ...overrides,
  }
}

describe("Settings > Updates section", () => {
  afterEach(() => { void initLocale("en") })

  it("renders current version, auto-check switch, last checked, and Check now button", async () => {
    const onSave = vi.fn()
    const onCheckForUpdates = vi.fn()
    render(
      <SettingsModal
        isOpen={true}
        settings={DEFAULT_SETTINGS}
        onSave={onSave}
        onClose={vi.fn()}
        getAppVersion={vi.fn(async () => "0.1.5")}
        updateStatus={{ bannerHidden: false, checking: false, busy: false, lastCheckedAtMs: null }}
        onCheckForUpdates={onCheckForUpdates}
      />,
    )

    expect(screen.getByRole("heading", { name: "Updates" })).toBeTruthy()
    await waitFor(() => expect(screen.getByText("v0.1.5")).toBeTruthy())
    expect(screen.getByText("Never")).toBeTruthy()

    const autoCheck = screen.getByLabelText("Check for updates automatically") as HTMLInputElement
    expect(autoCheck.checked).toBe(true)
    fireEvent.click(autoCheck)
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ autoCheckUpdates: false }))

    const checkBtn = screen.getByRole("button", { name: "Check now" }) as HTMLButtonElement
    expect(checkBtn.disabled).toBe(false)
    fireEvent.click(checkBtn)
    expect(onCheckForUpdates).toHaveBeenCalledTimes(1)
  })

  it("disables Check now and shows Checking… while a check is in flight", () => {
    render(
      <SettingsModal
        isOpen={true}
        settings={DEFAULT_SETTINGS}
        onSave={vi.fn()}
        onClose={vi.fn()}
        updateStatus={{ bannerHidden: false, checking: true, busy: true, lastCheckedAtMs: 1_700_000_000_000 }}
        onCheckForUpdates={vi.fn()}
      />,
    )

    const button = screen.getByRole("button", { name: "Checking…" }) as HTMLButtonElement
    expect(button.disabled).toBe(true)
    expect(screen.queryByText("Never")).toBeNull()
  })

  it("disables Check now when another update operation is busy without updateState", () => {
    render(
      <SettingsModal
        isOpen={true}
        settings={DEFAULT_SETTINGS}
        onSave={vi.fn()}
        onClose={vi.fn()}
        updateStatus={{ bannerHidden: false, checking: false, busy: true, lastCheckedAtMs: 1_700_000_000_000 }}
        onCheckForUpdates={vi.fn()}
      />,
    )

    const button = screen.getByRole("button", { name: "Check now" }) as HTMLButtonElement
    expect(button.disabled).toBe(true)
  })

  it("reflects downloaded state with Restart and install and closes Settings on click", () => {
    const onClose = vi.fn()
    const actions = makeActions()
    render(
      <SettingsModal
        isOpen={true}
        settings={DEFAULT_SETTINGS}
        onSave={vi.fn()}
        onClose={onClose}
        updateState={{ kind: "downloaded", update: { version: "0.2.0", notes: "" } }}
        updateStatus={{ bannerHidden: true, checking: false, busy: false, lastCheckedAtMs: 1_700_000_000_000 }}
        updateActions={actions}
      />,
    )

    expect(screen.getByText(/0\.2\.0 is downloaded and ready to install/)).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: "Restart and install" }))
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(actions.revealBanner).toHaveBeenCalledTimes(1)
    expect(actions.requestInstall).toHaveBeenCalledTimes(1)
    expect(actions.check).not.toHaveBeenCalled()
  })

  it("reflects downloading progress with Cancel button", () => {
    const actions = makeActions()
    render(
      <SettingsModal
        isOpen={true}
        settings={DEFAULT_SETTINGS}
        onSave={vi.fn()}
        onClose={vi.fn()}
        updateState={{
          kind: "downloading",
          update: { version: "0.2.0", notes: "" },
          downloaded: 400,
          total: 1000,
          phase: "downloading",
        }}
        updateStatus={{ bannerHidden: true, checking: false, busy: true, lastCheckedAtMs: 1_700_000_000_000 }}
        updateActions={actions}
      />,
    )

    expect(screen.getByText(/Downloading v0\.2\.0 \(40%\)/)).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }))
    expect(actions.cancelDownload).toHaveBeenCalledTimes(1)
  })

  it("reflects installed state with Restart now", () => {
    const onClose = vi.fn()
    const actions = makeActions()
    render(
      <SettingsModal
        isOpen={true}
        settings={DEFAULT_SETTINGS}
        onSave={vi.fn()}
        onClose={onClose}
        updateState={{ kind: "installed", update: { version: "0.2.0", notes: "" } }}
        updateStatus={{ bannerHidden: true, checking: false, busy: false, lastCheckedAtMs: 1_700_000_000_000 }}
        updateActions={actions}
      />,
    )

    fireEvent.click(screen.getByRole("button", { name: "Restart now" }))
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(actions.relaunch).toHaveBeenCalledTimes(1)
  })

  it("reflects retryable download, install, and post-install failures with Retry instead of Check now", () => {
    const onClose = vi.fn()
    const actions = makeActions()
    const { rerender } = render(
      <SettingsModal
        isOpen={true}
        settings={DEFAULT_SETTINGS}
        onSave={vi.fn()}
        onClose={onClose}
        updateState={{ kind: "failed", stage: "download", failure: "network", retryable: true }}
        updateStatus={{ bannerHidden: false, checking: false, busy: false, lastCheckedAtMs: 1_700_000_000_000 }}
        updateActions={actions}
      />,
    )

    fireEvent.click(screen.getByRole("button", { name: "Retry" }))
    expect(onClose).not.toHaveBeenCalled()
    expect(actions.retry).toHaveBeenCalledTimes(1)
    expect(actions.check).not.toHaveBeenCalled()

    rerender(
      <SettingsModal
        isOpen={true}
        settings={DEFAULT_SETTINGS}
        onSave={vi.fn()}
        onClose={onClose}
        updateState={{
          kind: "failed",
          stage: "install",
          failure: "install",
          retryable: true,
        }}
        updateStatus={{ bannerHidden: true, checking: false, busy: false, lastCheckedAtMs: 1_700_000_000_000 }}
        updateActions={actions}
      />,
    )

    fireEvent.click(screen.getByRole("button", { name: "Retry" }))
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(actions.retry).toHaveBeenCalledTimes(2)

    rerender(
      <SettingsModal
        isOpen={true}
        settings={DEFAULT_SETTINGS}
        onSave={vi.fn()}
        onClose={onClose}
        updateState={{
          kind: "failed",
          stage: "readiness",
          failure: "flushTimeout",
          retryable: true,
          afterInstall: true,
        }}
        updateStatus={{ bannerHidden: true, checking: false, busy: false, lastCheckedAtMs: 1_700_000_000_000 }}
        updateActions={actions}
      />,
    )

    expect(screen.getByText(/did not restart yet/)).toBeTruthy()
    expect(screen.queryByRole("button", { name: "Check now" })).toBeNull()
    fireEvent.click(screen.getByRole("button", { name: "Retry" }))
    expect(onClose).toHaveBeenCalledTimes(2)
    expect(actions.revealBanner).toHaveBeenCalledTimes(3)
    expect(actions.retry).toHaveBeenCalledTimes(3)
  })

  it("reflects post-install blocked and verifying downloading states accurately", () => {
    const actions = makeActions()
    const { rerender } = render(
      <SettingsModal
        isOpen={true}
        settings={DEFAULT_SETTINGS}
        onSave={vi.fn()}
        onClose={vi.fn()}
        updateState={{
          kind: "blocked",
          update: { version: "0.2.0", notes: "" },
          reasons: [{ tabId: 1, displayName: "a.md", reason: "dirtyDocument" }],
          afterInstall: true,
        }}
        updateStatus={{ bannerHidden: true, checking: false, busy: false, lastCheckedAtMs: 1_700_000_000_000 }}
        updateActions={actions}
      />,
    )

    expect(screen.getByText(/finish restarting for v0\.2\.0/)).toBeTruthy()

    rerender(
      <SettingsModal
        isOpen={true}
        settings={DEFAULT_SETTINGS}
        onSave={vi.fn()}
        onClose={vi.fn()}
        updateState={{
          kind: "downloading",
          update: { version: "0.2.0", notes: "" },
          downloaded: 1000,
          total: 1000,
          phase: "verifying",
        }}
        updateStatus={{ bannerHidden: true, checking: false, busy: true, lastCheckedAtMs: 1_700_000_000_000 }}
        updateActions={actions}
      />,
    )

    expect(screen.getByText(/Verifying update signature/)).toBeTruthy()
  })
})
