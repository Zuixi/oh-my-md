import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"
import { UpdateBanner, type UpdateBannerProps } from "../src/UpdateBanner"
import type { UpdateState } from "../src/updateCoordinator"
import type { UpdateBlockedTab } from "../src/updateRestartReadiness"

const UPDATE = {
  version: "0.1.1",
  notes: "Bug fixes and polish.\n\nA second paragraph.",
  publishedAt: "2026-09-10T10:00:00Z",
} as const

const originalUserAgentDesc = Object.getOwnPropertyDescriptor(window.navigator, "userAgent")

function stubUserAgent(value: string) {
  Object.defineProperty(window.navigator, "userAgent", { value, configurable: true })
}

afterEach(() => {
  if (originalUserAgentDesc) {
    Object.defineProperty(window.navigator, "userAgent", originalUserAgentDesc)
  } else {
    delete (window.navigator as { userAgent?: string }).userAgent
  }
})

function baseProps(overrides: Partial<UpdateBannerProps> = {}): UpdateBannerProps {
  return {
    state: { kind: "idle" },
    onDownload: vi.fn(),
    onViewRelease: vi.fn(),
    onDismiss: vi.fn(),
    onHide: vi.fn(),
    onCancelDownload: vi.fn(),
    onRetry: vi.fn(),
    onRequestInstall: vi.fn(),
    onSaveAllAndInstall: vi.fn(),
    onRelaunch: vi.fn(),
    onFocusBlockedTab: vi.fn(),
    ...overrides,
  }
}

function renderBanner(state: UpdateState, overrides: Partial<UpdateBannerProps> = {}) {
  const props = baseProps({ state, ...overrides })
  render(<UpdateBanner {...props} />)
  return props
}

describe("UpdateBanner", () => {
  it("renders nothing while idle", () => {
    renderBanner({ kind: "idle" })
    expect(document.querySelector(".update-banner")).toBeNull()
  })

  it("shows a checking status with a spinner", () => {
    renderBanner({ kind: "checking", source: "manual" })
    expect(screen.getByRole("status").textContent).toContain("Checking for updates")
    expect(document.querySelector(".update-banner-spinner")).toBeTruthy()
    expect(screen.queryAllByRole("button")).toHaveLength(0)
  })

  it("renders the available state with version, plain-text notes, and primary/secondary actions", () => {
    const props = renderBanner({
      kind: "available",
      update: UPDATE,
      installSupported: true,
    })
    const status = screen.getByRole("status")
    expect(status.textContent).toContain("0.1.1")
    expect(status.textContent).toContain("is available")
    expect(screen.getByText(/Bug fixes and polish\./)).toBeTruthy()
    const buttons = screen.getAllByRole("button")
    expect(buttons.map(button => button.textContent)).toEqual([
      "Download update",
      "View release",
      "Later",
    ])
    expect(buttons[0]?.className).toContain("update-banner-primary")
    fireEvent.click(buttons[0]!)
    expect(props.onDownload).toHaveBeenCalled()
    fireEvent.click(screen.getByRole("button", { name: "View release" }))
    expect(props.onViewRelease).toHaveBeenCalled()
    fireEvent.click(screen.getByRole("button", { name: "Later" }))
    expect(props.onDismiss).toHaveBeenCalled()
  })

  it("shows Resume download and paused notice when cachedBytes > 0 and cancelled", () => {
    renderBanner({
      kind: "available",
      update: { ...UPDATE, cachedBytes: 512 * 1024 },
      installSupported: true,
      cancelled: true,
    })
    expect(screen.getByRole("button", { name: "Resume download" })).toBeTruthy()
    expect(document.querySelector(".update-banner-progress")?.textContent).toContain("paused")
  })

  it("omits the notes paragraph when the manifest carries none", () => {
    renderBanner({
      kind: "available",
      update: { version: "0.1.1", notes: "" },
      installSupported: true,
    })
    expect(document.querySelector(".update-banner-notes")).toBeNull()
  })

  it("renders plain-text notes without injecting HTML", () => {
    renderBanner({
      kind: "available",
      update: { version: "0.1.1", notes: '<img src="x" onerror="window.__pwned = true">bogus' },
      installSupported: true,
    })
    expect(document.querySelector(".update-banner-notes img")).toBeNull()
    expect(document.querySelector(".update-banner-notes")?.textContent).toContain("<img")
    expect((window as unknown as { __pwned?: boolean }).__pwned).toBeUndefined()
    expect(document.querySelector("[dangerouslySetInnerHTML]")).toBeNull()
  })

  it("renders check-only available state as NSIS installer on Windows and Release page on Linux", () => {
    stubUserAgent("Mozilla/5.0 (Windows NT 10.0; Win64; x64)")
    const winProps = renderBanner({
      kind: "available",
      update: UPDATE,
      installSupported: false,
    })
    expect(screen.getAllByRole("button").map(b => b.textContent)).toEqual([
      "Download installer (NSIS)",
      "Later",
    ])
    fireEvent.click(screen.getByRole("button", { name: "Download installer (NSIS)" }))
    expect(winProps.onDownload).toHaveBeenCalled()
  })

  it("renders check-only available state as Download from Release on Linux", () => {
    stubUserAgent("Mozilla/5.0 (X11; Linux x86_64)")
    const linuxProps = renderBanner({
      kind: "available",
      update: UPDATE,
      installSupported: false,
    })
    expect(screen.getAllByRole("button").map(b => b.textContent)).toEqual([
      "Download from Release",
      "Later",
    ])
    fireEvent.click(screen.getByRole("button", { name: "Download from Release" }))
    expect(linuxProps.onDownload).toHaveBeenCalled()
  })

  it("renders determinate progressbar, speed, ETA, Cancel, Hide, and Manual download when total is known", () => {
    const props = renderBanner({
      kind: "downloading",
      update: UPDATE,
      downloaded: 512 * 1024,
      total: 1024 * 1024,
      phase: "downloading",
      bytesPerSecond: 2 * 1024 * 1024,
      etaSeconds: 8,
    })
    expect(screen.getByRole("status").textContent).toContain("Downloading oh-my-md 0.1.1")
    const bar = screen.getByRole("progressbar")
    expect(bar.getAttribute("aria-valuenow")).toBe("50")
    expect(bar.getAttribute("aria-valuemin")).toBe("0")
    expect(bar.getAttribute("aria-valuemax")).toBe("100")
    expect(bar.className).not.toContain("is-indeterminate")

    const progress = document.querySelector(".update-banner-progress")?.textContent ?? ""
    expect(progress).toContain("512 KB")
    expect(progress).toContain("1.0 MB")
    expect(progress).toContain("50%")
    expect(progress).toContain("2.0 MB/s")
    expect(progress).toContain("~8s left")

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }))
    expect(props.onCancelDownload).toHaveBeenCalled()
    fireEvent.click(screen.getByRole("button", { name: "Hide" }))
    expect(props.onHide).toHaveBeenCalled()
    fireEvent.click(screen.getByRole("button", { name: "Manual download" }))
    expect(props.onViewRelease).toHaveBeenCalled()
  })

  it("renders indeterminate progressbar and downloaded bytes when total is unknown", () => {
    renderBanner({
      kind: "downloading",
      update: UPDATE,
      downloaded: 2048,
    })
    const bar = screen.getByRole("progressbar")
    expect(bar.className).toContain("is-indeterminate")
    expect(bar.getAttribute("aria-valuenow")).toBeNull()
    expect(document.querySelector(".update-banner-progress")?.textContent).toContain("Downloaded 2 KB")
  })

  it("renders connecting and verifying phases with indeterminate progressbars", () => {
    const { rerender } = render(
      <UpdateBanner
        {...baseProps({
          state: { kind: "downloading", update: UPDATE, downloaded: 1024, phase: "connecting" },
        })}
      />,
    )
    expect(screen.getByRole("progressbar").className).toContain("is-indeterminate")
    expect(document.querySelector(".update-banner-progress")?.textContent).toContain("Resuming from 1 KB")

    rerender(
      <UpdateBanner
        {...baseProps({
          state: { kind: "downloading", update: UPDATE, downloaded: 4096, total: 4096, phase: "verifying" },
        })}
      />,
    )
    expect(screen.getByRole("progressbar").className).toContain("is-indeterminate")
    expect(document.querySelector(".update-banner-progress")?.textContent).toContain("Verifying update signature")
  })

  it("renders downloaded with Restart and install and Install later wired to onHide", () => {
    const props = renderBanner({ kind: "downloaded", update: UPDATE })
    const status = screen.getByRole("status")
    expect(status.textContent).toContain("0.1.1")
    expect(status.textContent).toContain("ready to install")
    fireEvent.click(screen.getByRole("button", { name: "Restart and install" }))
    expect(props.onRequestInstall).toHaveBeenCalled()
    fireEvent.click(screen.getByRole("button", { name: "Install later" }))
    expect(props.onHide).toHaveBeenCalled()
    expect(props.onDismiss).not.toHaveBeenCalled()
  })

  it("renders resolved-after-block copy when all blockers were saved", () => {
    renderBanner({ kind: "downloaded", update: UPDATE, resolvedAfterBlock: true })
    expect(screen.getByRole("status").textContent).toContain("All documents are saved")
  })

  it("lists every blocked document as clickable and hides instead of dismissing on Install later", () => {
    const reasons: readonly UpdateBlockedTab[] = [
      { tabId: 1, displayName: "draft.md", reason: "dirtyDocument" },
      { tabId: 2, displayName: "notes.md", reason: "pendingNormalization" },
    ]
    const props = renderBanner({
      kind: "blocked",
      update: UPDATE,
      reasons,
    })
    expect(document.querySelector(".update-banner.is-warning")).toBeTruthy()
    expect(screen.getByRole("status").textContent).toContain("0.1.1")
    fireEvent.click(screen.getByRole("button", { name: /notes\.md/ }))
    expect(props.onFocusBlockedTab).toHaveBeenCalledWith(2)
    fireEvent.click(screen.getByRole("button", { name: "Try again" }))
    expect(props.onRequestInstall).toHaveBeenCalled()
    fireEvent.click(screen.getByRole("button", { name: "View first problem document" }))
    expect(props.onFocusBlockedTab).toHaveBeenCalledWith(1)
    fireEvent.click(screen.getByRole("button", { name: "Install later" }))
    expect(props.onHide).toHaveBeenCalledTimes(1)
    expect(props.onDismiss).not.toHaveBeenCalled()
  })

  it("renders Save all and install when blockers are saveable named files", () => {
    const props = renderBanner({
      kind: "blocked",
      update: UPDATE,
      reasons: [{ tabId: 1, displayName: "draft.md", reason: "dirtyDocument" }],
      canSaveAll: true,
    })
    fireEvent.click(screen.getByRole("button", { name: "Save all and install" }))
    expect(props.onSaveAllAndInstall).toHaveBeenCalledTimes(1)
    cleanup()

    const savingProps = renderBanner({
      kind: "blocked",
      update: UPDATE,
      reasons: [{ tabId: 1, displayName: "draft.md", reason: "dirtyDocument" }],
      canSaveAll: true,
      saving: true,
    })
    const savingButton = screen.getByRole("button", { name: "Saving…" })
    expect(savingButton.getAttribute("aria-disabled")).toBe("true")
    fireEvent.click(savingButton)
    expect(savingProps.onSaveAllAndInstall).not.toHaveBeenCalled()
  })

  it("renders the installing state with a spinner and Hide action", () => {
    const props = renderBanner({ kind: "installing", update: UPDATE })
    expect(screen.getByRole("status").textContent).toContain("Installing oh-my-md 0.1.1")
    expect(document.querySelector(".update-banner-spinner")).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: "Hide" }))
    expect(props.onHide).toHaveBeenCalled()
  })

  it("renders the installed state with restart-effect copy, Restart now, and Restart later actions", () => {
    const props = renderBanner({ kind: "installed", update: UPDATE })
    const status = screen.getByRole("status")
    expect(status.textContent).toContain("0.1.1")
    expect(status.textContent).toContain("will take effect after you restart")
    fireEvent.click(screen.getByRole("button", { name: "Restart now" }))
    expect(props.onRelaunch).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole("button", { name: "Restart later" }))
    expect(props.onHide).toHaveBeenCalledTimes(1)
  })

  it("renders post-install blocked and restart flushTimeout banners with hide instead of dismiss", () => {
    const blockedProps = renderBanner({
      kind: "blocked",
      update: UPDATE,
      reasons: [{ tabId: 1, displayName: "draft.md", reason: "dirtyDocument" }],
      canSaveAll: true,
      afterInstall: true,
    })
    expect(screen.getByRole("status").textContent).toContain("is installed")
    fireEvent.click(screen.getByRole("button", { name: "Save all and restart" }))
    expect(blockedProps.onSaveAllAndInstall).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole("button", { name: "Restart later" }))
    expect(blockedProps.onHide).toHaveBeenCalledTimes(1)
    expect(blockedProps.onDismiss).not.toHaveBeenCalled()
    cleanup()

    const timeoutProps = renderBanner({
      kind: "failed",
      stage: "readiness",
      failure: "flushTimeout",
      retryable: true,
      afterInstall: true,
    })
    expect(screen.getByRole("status").textContent).toContain("did not restart yet")
    fireEvent.click(screen.getByRole("button", { name: "Retry" }))
    expect(timeoutProps.onRetry).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole("button", { name: "Restart later" }))
    expect(timeoutProps.onHide).toHaveBeenCalledTimes(1)
    expect(timeoutProps.onDismiss).not.toHaveBeenCalled()
  })

  it("renders Retry and Open Release fallback for retryable network failures", () => {
    const props = renderBanner({
      kind: "failed",
      stage: "check",
      failure: "network",
      retryable: true,
    })
    expect(document.querySelector(".update-banner.is-error")).toBeTruthy()
    expect(screen.getByRole("status").textContent).toContain("Could not reach the update service")
    fireEvent.click(screen.getByRole("button", { name: "Retry" }))
    expect(props.onRetry).toHaveBeenCalled()
    fireEvent.click(screen.getByRole("button", { name: "Open Release" }))
    expect(props.onViewRelease).toHaveBeenCalled()
    fireEvent.click(screen.getByRole("button", { name: "Later" }))
    expect(props.onDismiss).toHaveBeenCalled()
  })

  it("keeps downloaded update intact on readiness flushTimeout by wiring Install later to onHide", () => {
    const props = renderBanner({
      kind: "failed",
      stage: "readiness",
      failure: "flushTimeout",
      retryable: true,
    })
    const status = screen.getByRole("status")
    expect(status.textContent).toContain("did not finish saving session state")
    fireEvent.click(screen.getByRole("button", { name: "Retry" }))
    expect(props.onRetry).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole("button", { name: "Install later" }))
    expect(props.onHide).toHaveBeenCalledTimes(1)
    expect(props.onDismiss).not.toHaveBeenCalled()
  })

  it("allows dismissing a non-retryable pre-install readiness failure instead of looping", () => {
    const props = renderBanner({
      kind: "failed",
      stage: "readiness",
      failure: "unknown",
      retryable: false,
    })
    fireEvent.click(screen.getByRole("button", { name: "Later" }))
    expect(props.onDismiss).toHaveBeenCalledTimes(1)
    expect(props.onHide).not.toHaveBeenCalled()
  })

  it("offers the official Release link for signature failures", () => {
    const props = renderBanner({
      kind: "failed",
      stage: "install",
      failure: "signature",
      retryable: false,
    })
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull()
    fireEvent.click(screen.getByRole("button", { name: "Open Release" }))
    expect(props.onViewRelease).toHaveBeenCalled()
  })

  it("renders Retry, Open Release, and dismissable Later on retryable install failures", () => {
    const props = renderBanner({
      kind: "failed",
      stage: "install",
      failure: "install",
      retryable: true,
    })
    fireEvent.click(screen.getByRole("button", { name: "Retry" }))
    expect(props.onRetry).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole("button", { name: "Open Release" }))
    expect(props.onViewRelease).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole("button", { name: "Later" }))
    expect(props.onDismiss).toHaveBeenCalledTimes(1)
    expect(props.onHide).not.toHaveBeenCalled()
  })
})
