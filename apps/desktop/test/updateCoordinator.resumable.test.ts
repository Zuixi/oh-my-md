import { describe, expect, it, vi } from "vitest"
import {
  createUpdateCoordinator,
  isCancelError,
  type UpdateCoordinatorDependencies,
  type UpdateState,
  type UpdateUiStatus,
} from "../src/updateCoordinator"
import type { PrepareUpdateRestartResult } from "../src/desktopServices"
import type { AdapterDownloadEvent, AdapterUpdate, UpdateAdapter } from "../src/updateAdapter"

interface ControllableHandle extends AdapterUpdate {
  emit: (event: AdapterDownloadEvent) => void
  finish: () => void
  fail: (error: Error) => void
  cancelMock: ReturnType<typeof vi.fn>
}

function makeControllableHandle(
  overrides: Partial<Pick<AdapterUpdate, "version" | "notes" | "publishedAt" | "cachedBytes">> = {},
): ControllableHandle {
  let onEvent: ((event: AdapterDownloadEvent) => void) | null = null
  let resolveDownload: (() => void) | null = null
  let rejectDownload: ((reason?: unknown) => void) | null = null
  const cancelMock = vi.fn(async () => {
    rejectDownload?.(new Error("download cancelled by user"))
  })
  return {
    currentVersion: "0.1.0",
    version: overrides.version ?? "0.2.0",
    notes: overrides.notes ?? "Release notes",
    publishedAt: overrides.publishedAt,
    cachedBytes: overrides.cachedBytes,
    download: vi.fn(async cb => {
      onEvent = cb
      await new Promise<void>((resolve, reject) => {
        resolveDownload = resolve
        rejectDownload = reject
      })
    }),
    cancelDownload: cancelMock,
    install: vi.fn(async () => {}),
    close: vi.fn(async () => {}),
    emit: event => { onEvent?.(event) },
    finish: () => { resolveDownload?.() },
    fail: error => { rejectDownload?.(error) },
    cancelMock,
  }
}

function makeEnv(overrides: Partial<UpdateCoordinatorDependencies> = {}) {
  let nowMs = 1_700_000_000_000
  const handle = makeControllableHandle()
  const updater: UpdateAdapter & {
    check: ReturnType<typeof vi.fn>
    getStatus: ReturnType<typeof vi.fn>
    cancelDownload: ReturnType<typeof vi.fn>
    relaunch: ReturnType<typeof vi.fn>
  } = {
    check: vi.fn().mockResolvedValue(handle),
    getStatus: vi.fn().mockResolvedValue({ checking: false }),
    cancelDownload: vi.fn().mockResolvedValue(undefined),
    relaunch: vi.fn().mockResolvedValue(undefined),
  }
  const deps: UpdateCoordinatorDependencies = {
    updater,
    capability: vi.fn().mockResolvedValue({ check: true, install: true }),
    flushPendingEdits: vi.fn(),
    checkRestartReadiness: vi.fn().mockReturnValue({ ready: true, reasons: [] }),
    prepareRestart: vi.fn<() => Promise<PrepareUpdateRestartResult>>().mockResolvedValue({ kind: "ready" }),
    openReleasePage: vi.fn().mockResolvedValue(undefined),
    openManualDownload: vi.fn().mockResolvedValue(undefined),
    reportManualFailure: vi.fn(),
    logFailure: vi.fn(),
    notifyLatest: vi.fn(),
    isWindows: vi.fn().mockReturnValue(false),
    classifyError: vi.fn().mockReturnValue("download"),
    now: () => nowMs,
    ...overrides,
  }
  return {
    deps,
    handle,
    updater,
    advanceNow: (ms: number) => { nowMs += ms },
    setNow: (ms: number) => { nowMs = ms },
  }
}

describe("isCancelError", () => {
  it("recognizes cancelled/canceled errors case-insensitively", () => {
    expect(isCancelError(new Error("Download cancelled"))).toBe(true)
    expect(isCancelError(new Error("Request CANCELED by user"))).toBe(true)
    expect(isCancelError("cancelled")).toBe(true)
    expect(isCancelError(new Error("network timeout"))).toBe(false)
  })
})

describe("UpdateCoordinator resumable download, hide/reveal, retry, and status", () => {
  it("cancels an active download cleanly, preserves cachedBytes, and skips reportManualFailure", async () => {
    const { deps, handle } = makeEnv()
    const coordinator = createUpdateCoordinator(deps)
    const states: UpdateState[] = []
    coordinator.subscribe(s => states.push(s))

    await coordinator.check("manual")
    const downloadPromise = coordinator.download()
    handle.emit({ kind: "snapshot", downloaded: 2048, total: 8192, resumed: false })

    await coordinator.cancelDownload()
    await downloadPromise

    expect(handle.cancelMock).toHaveBeenCalledTimes(1)
    expect(deps.reportManualFailure).not.toHaveBeenCalled()
    expect(states[states.length - 1]).toEqual({
      kind: "available",
      installSupported: true,
      cancelled: true,
      update: { version: "0.2.0", notes: "Release notes", publishedAt: undefined, cachedBytes: 2048 },
    })
  })

  it("tracks connecting, resumed snapshot with speed/ETA, verifying, and finished phases", async () => {
    const { deps, handle, advanceNow } = makeEnv()
    const coordinator = createUpdateCoordinator(deps)
    const states: UpdateState[] = []
    coordinator.subscribe(s => states.push(s))

    await coordinator.check("manual")
    const downloadPromise = coordinator.download()

    handle.emit({ kind: "connecting", downloaded: 1000 })
    handle.emit({ kind: "snapshot", downloaded: 1000, total: 5000, resumed: true })
    // Below 250ms sample interval: no speed computed yet.
    advanceNow(100)
    handle.emit({ kind: "snapshot", downloaded: 1500, total: 5000, resumed: true })
    // Crosses >= 250ms (total 500ms since anchor): 2000 bytes / 0.5s = 4000 B/s, remaining 2000 B => 1s ETA.
    advanceNow(400)
    handle.emit({ kind: "snapshot", downloaded: 3000, total: 5000, resumed: true })
    handle.emit({ kind: "verifying", downloaded: 5000, total: 5000 })
    handle.finish()
    await downloadPromise

    const downloading = states.filter((s): s is Extract<UpdateState, { kind: "downloading" }> =>
      s.kind === "downloading")

    expect(downloading[1]).toEqual({
      kind: "downloading",
      update: { version: "0.2.0", notes: "Release notes", publishedAt: undefined },
      downloaded: 1000,
      phase: "connecting",
    })
    expect(downloading[2]).toMatchObject({
      downloaded: 1000,
      total: 5000,
      phase: "downloading",
      resumed: true,
    })
    expect(downloading[2]!.bytesPerSecond).toBeUndefined()
    expect(downloading[3]!.bytesPerSecond).toBeUndefined()
    expect(downloading[4]).toMatchObject({
      downloaded: 3000,
      total: 5000,
      phase: "downloading",
      resumed: true,
      bytesPerSecond: 4000,
      etaSeconds: 1,
    })
    expect(downloading[5]).toMatchObject({
      downloaded: 5000,
      total: 5000,
      phase: "verifying",
    })
    expect(states[states.length - 1]).toEqual({
      kind: "downloaded",
      update: { version: "0.2.0", notes: "Release notes", publishedAt: undefined },
    })
  })

  it("hides the banner during download without resetting state, stays hidden on progress, and auto-reveals on completion", async () => {
    const { deps, handle } = makeEnv()
    const coordinator = createUpdateCoordinator(deps)
    const states: UpdateState[] = []
    const statuses: UpdateUiStatus[] = []
    coordinator.subscribe(s => states.push(s))
    coordinator.subscribeStatus(st => statuses.push(st))

    await coordinator.check("manual")
    const downloadPromise = coordinator.download()
    coordinator.hideBanner()

    expect(coordinator.getStatus().bannerHidden).toBe(true)
    expect(states[states.length - 1]!.kind).toBe("downloading")

    // Mid-download progress updates state but keeps bannerHidden=true.
    handle.emit({ kind: "snapshot", downloaded: 256, total: 1024, resumed: false })
    expect(coordinator.getStatus().bannerHidden).toBe(true)
    expect(states[states.length - 1]).toMatchObject({ kind: "downloading", downloaded: 256, total: 1024 })

    // Explicit reveal unhides.
    coordinator.revealBanner()
    expect(coordinator.getStatus().bannerHidden).toBe(false)

    // Hide again, then finish: downloaded auto-reveals.
    coordinator.hideBanner()
    expect(coordinator.getStatus().bannerHidden).toBe(true)
    handle.finish()
    await downloadPromise
    expect(coordinator.getStatus().bannerHidden).toBe(false)
    expect(states[states.length - 1]!.kind).toBe("downloaded")
    expect(statuses.length).toBeGreaterThan(0)
  })

  it("auto-reveals the banner when a hidden download fails", async () => {
    const { deps, handle } = makeEnv()
    const coordinator = createUpdateCoordinator(deps)

    await coordinator.check("manual")
    const downloadPromise = coordinator.download()
    coordinator.hideBanner()
    expect(coordinator.getStatus().bannerHidden).toBe(true)

    handle.fail(new Error("connection reset"))
    await downloadPromise

    expect(coordinator.getStatus().bannerHidden).toBe(false)
  })

  it("retries from check, download (reusing handle + cachedBytes), and readiness stages", async () => {
    const firstHandle = makeControllableHandle()
    const { deps, updater } = makeEnv()
    updater.check
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce(firstHandle)
    const coordinator = createUpdateCoordinator(deps)
    const states: UpdateState[] = []
    coordinator.subscribe(s => states.push(s))

    // 1. Check failure -> retry runs check("manual").
    await coordinator.check("manual")
    expect(states[states.length - 1]).toMatchObject({ kind: "failed", stage: "check" })
    await coordinator.retry()
    expect(updater.check).toHaveBeenCalledTimes(2)
    expect(states[states.length - 1]).toMatchObject({ kind: "available" })

    // 2. Download failure after partial progress -> retry reuses handle without re-checking.
    const firstDownload = coordinator.download()
    firstHandle.emit({ kind: "snapshot", downloaded: 1500, total: 5000, resumed: false })
    firstHandle.fail(new Error("socket closed"))
    await firstDownload
    expect(states[states.length - 1]).toMatchObject({ kind: "failed", stage: "download" })

    const retryDownload = coordinator.download
    void retryDownload
    const secondDownload = coordinator.retry()
    expect(updater.check).toHaveBeenCalledTimes(2)
    expect(states[states.length - 1]).toMatchObject({ kind: "downloading", downloaded: 1500 })
    firstHandle.finish()
    await secondDownload
    expect(states[states.length - 1]).toMatchObject({ kind: "downloaded" })

    // 3. Readiness failure -> retry re-runs requestInstall().
    vi.mocked(deps.prepareRestart)
      .mockRejectedValueOnce(new Error("transient ipc error"))
      .mockResolvedValueOnce({ kind: "ready" })
    await coordinator.requestInstall()
    expect(states[states.length - 1]).toMatchObject({ kind: "failed", stage: "readiness" })
    await coordinator.retry()
    expect(states[states.length - 1]).toMatchObject({ kind: "readyToInstall" })
  })

  it("hydrates lastCheckedAtMs from updater.getStatus and updates it on check", async () => {
    const { deps, updater, setNow } = makeEnv()
    updater.getStatus.mockResolvedValueOnce({ checking: false, lastCheckedAtMs: 1_699_000_000_000 })
    const coordinator = createUpdateCoordinator(deps)

    await Promise.resolve()
    expect(coordinator.getStatus().lastCheckedAtMs).toBe(1_699_000_000_000)

    setNow(1_700_000_123_456)
    updater.check.mockResolvedValueOnce(null)
    await coordinator.check("manual")
    expect(coordinator.getStatus()).toEqual({
      bannerHidden: false,
      checking: false,
      busy: false,
      lastCheckedAtMs: 1_700_000_123_456,
    })
  })

  it("transitions to installed (not install failure) when relaunch throws after install, and lets relaunch retry", async () => {
    const { deps, handle, updater } = makeEnv()
    updater.relaunch
      .mockRejectedValueOnce(new Error("spawn failed"))
      .mockRejectedValueOnce(new Error("still blocked"))
      .mockResolvedValueOnce(undefined)
    const coordinator = createUpdateCoordinator(deps)
    const states: UpdateState[] = []
    coordinator.subscribe(s => states.push(s))

    await coordinator.check("manual")
    const dl = coordinator.download()
    handle.finish()
    await dl
    await coordinator.requestInstall()
    coordinator.hideBanner()

    await coordinator.install()

    expect(handle.install).toHaveBeenCalledTimes(1)
    expect(updater.relaunch).toHaveBeenCalledTimes(1)
    expect(deps.reportManualFailure).not.toHaveBeenCalled()
    expect(coordinator.getStatus().bannerHidden).toBe(false)
    expect(states[states.length - 1]).toEqual({
      kind: "installed",
      update: { version: "0.2.0", notes: "Release notes", publishedAt: undefined },
    })

    // First manual relaunch retry fails -> remains in installed state cleanly.
    coordinator.hideBanner()
    await coordinator.relaunch()
    expect(updater.relaunch).toHaveBeenCalledTimes(2)
    expect(deps.reportManualFailure).not.toHaveBeenCalled()
    expect(coordinator.getStatus().bannerHidden).toBe(false)
    expect(states[states.length - 1]?.kind).toBe("installed")

    // Second manual relaunch retry succeeds.
    await coordinator.relaunch()
    expect(updater.relaunch).toHaveBeenCalledTimes(3)
    expect(coordinator.getStatus().busy).toBe(false)
  })

  it("closes the Rust handle on dismiss from available/downloaded, but not during an active download", async () => {
    const first = makeControllableHandle()
    const second = makeControllableHandle()
    const third = makeControllableHandle()
    const { deps, updater } = makeEnv()
    updater.check
      .mockResolvedValueOnce(first)
      .mockResolvedValueOnce(second)
      .mockResolvedValueOnce(third)
    const coordinator = createUpdateCoordinator(deps)

    // Dismiss from available releases the handle.
    await coordinator.check("manual")
    coordinator.dismiss()
    expect(first.close).toHaveBeenCalledTimes(1)

    // Dismiss from downloaded releases the handle.
    await coordinator.check("manual")
    const dl2 = coordinator.download()
    second.finish()
    await dl2
    coordinator.dismiss()
    expect(second.close).toHaveBeenCalledTimes(1)

    // Dismiss during an active download does NOT close the handle so download finishes cleanly.
    await coordinator.check("manual")
    const dl3 = coordinator.download()
    coordinator.dismiss()
    expect(third.close).not.toHaveBeenCalled()
    third.finish()
    await dl3
  })

  it("retries from download and readiness failures via published state transitions and ignores non-retryable install failures", async () => {
    const handle = makeControllableHandle()
    vi.mocked(handle.install).mockRejectedValueOnce(new Error("installer busy"))
    const { deps, updater } = makeEnv()
    vi.mocked(deps.prepareRestart)
      .mockRejectedValueOnce(new Error("transient flush error"))
      .mockResolvedValue({ kind: "ready" })
    updater.check.mockResolvedValueOnce(handle)
    const coordinator = createUpdateCoordinator(deps)
    const states: UpdateState[] = []
    coordinator.subscribe(s => states.push(s))

    await coordinator.check("manual")
    const dl1 = coordinator.download()
    handle.fail(new Error("reset"))
    await dl1
    expect(states[states.length - 1]).toMatchObject({ kind: "failed", stage: "download" })

    const beforeDownloadRetry = states.length
    const dl2 = coordinator.retry()
    expect(states[beforeDownloadRetry]).toMatchObject({ kind: "downloading" })
    handle.finish()
    await dl2

    // Readiness fails once -> retry() re-enters readiness cleanly via published transitions.
    await coordinator.requestInstall()
    expect(states[states.length - 1]).toMatchObject({ kind: "failed", stage: "readiness" })
    const beforeReadinessRetry = states.length
    await coordinator.retry()
    expect(states.slice(beforeReadinessRetry)).toEqual([
      {
        kind: "readyToInstall",
        update: { version: "0.2.0", notes: "Release notes", publishedAt: undefined },
      },
    ])

    // Install failure routes users to Release page: retry() is an intentional no-op.
    await coordinator.install()
    expect(states[states.length - 1]).toMatchObject({ kind: "failed", stage: "install" })
    const beforeInstallRetry = states.length
    await coordinator.retry()
    expect(states.length).toBe(beforeInstallRetry)
  })

  it("sets status.busy true while downloading and clears it afterwards", async () => {
    const { deps, handle } = makeEnv()
    const coordinator = createUpdateCoordinator(deps)

    expect(coordinator.getStatus().busy).toBe(false)
    await coordinator.check("manual")
    expect(coordinator.getStatus().busy).toBe(false)

    const dl = coordinator.download()
    expect(coordinator.getStatus().busy).toBe(true)
    expect(coordinator.getStatus().checking).toBe(false)

    handle.finish()
    await dl
    expect(coordinator.getStatus().busy).toBe(false)
  })

  it("re-runs readiness and prepareRestart after handle.install() before relaunching, blocking mid-install edits without re-installing", async () => {
    const reasons = [{ tabId: 7, displayName: "notes.md", reason: "dirtyDocument" as const }]
    const order: string[] = []
    const handle = makeControllableHandle()
    vi.mocked(handle.install).mockImplementation(async () => { order.push("install") })
    const { deps, updater } = makeEnv({
      flushPendingEdits: vi.fn(() => { order.push("flush") }),
      checkRestartReadiness: vi
        .fn()
        .mockImplementationOnce(() => { order.push("readiness"); return { ready: true, reasons: [] } })
        .mockImplementationOnce(() => { order.push("readiness"); return { ready: true, reasons: [] } })
        .mockImplementationOnce(() => { order.push("readiness"); return { ready: false, reasons } })
        .mockImplementation(() => { order.push("readiness"); return { ready: true, reasons: [] } }),
      prepareRestart: vi.fn<() => Promise<PrepareUpdateRestartResult>>(async () => {
        order.push("prepare")
        return { kind: "ready" }
      }),
    })
    updater.check.mockResolvedValueOnce(handle)
    updater.relaunch.mockImplementation(async () => { order.push("relaunch") })
    const coordinator = createUpdateCoordinator(deps)
    const states: UpdateState[] = []
    coordinator.subscribe(s => states.push(s))

    await coordinator.check("manual")
    const dl = coordinator.download()
    handle.finish()
    await dl
    await coordinator.requestInstall()
    await coordinator.install()

    // Mid-install edit blocked relaunch; update is already installed on disk.
    expect(updater.relaunch).not.toHaveBeenCalled()
    expect(states[states.length - 1]).toEqual({
      kind: "blocked",
      update: { version: "0.2.0", notes: "Release notes", publishedAt: undefined },
      reasons,
      afterInstall: true,
    })

    // User saves and clicks Try again (requestInstall): runs gate + relaunch, never re-runs handle.install().
    await coordinator.requestInstall()
    expect(handle.install).toHaveBeenCalledTimes(1)
    expect(updater.relaunch).toHaveBeenCalledTimes(1)
    expect(order).toEqual([
      "flush", "readiness", "prepare",
      "flush", "readiness", "install",
      "flush", "readiness",
      "flush", "readiness", "prepare", "relaunch",
    ])
  })

  it("gates manual relaunch() from installed state through flush, readiness, and prepareRestart", async () => {
    const reasons = [{ tabId: 3, displayName: "dirty.md", reason: "dirtyDocument" as const }]
    const { deps, handle, updater } = makeEnv()
    updater.relaunch.mockRejectedValueOnce(new Error("restart failed once"))
    const coordinator = createUpdateCoordinator(deps)
    const states: UpdateState[] = []
    coordinator.subscribe(s => states.push(s))

    await coordinator.check("manual")
    const dl = coordinator.download()
    handle.finish()
    await dl
    await coordinator.requestInstall()
    await coordinator.install()
    expect(states[states.length - 1]?.kind).toBe("installed")

    // Case 1: user edited a document while in `installed` -> relaunch() blocks instead of dropping edits.
    vi.mocked(deps.checkRestartReadiness).mockReturnValueOnce({ ready: false, reasons })
    await coordinator.relaunch()
    expect(updater.relaunch).toHaveBeenCalledTimes(1)
    expect(states[states.length - 1]).toMatchObject({ kind: "blocked", reasons, afterInstall: true })

    // Case 2: user saved, Try again hits prepareRestart timeout -> aborts cleanly with retryable flushTimeout.
    vi.mocked(deps.prepareRestart).mockResolvedValueOnce({ kind: "timedOut" })
    await coordinator.requestInstall()
    expect(updater.relaunch).toHaveBeenCalledTimes(1)
    expect(states[states.length - 1]).toEqual({
      kind: "failed",
      stage: "readiness",
      failure: "flushTimeout",
      retryable: true,
      afterInstall: true,
    })

    // Case 3: Retry re-runs flush + readiness + prepareRestart and calls updater.relaunch() without re-installing.
    await coordinator.retry()
    expect(handle.install).toHaveBeenCalledTimes(1)
    expect(updater.relaunch).toHaveBeenCalledTimes(2)
  })

  it("keeps post-install readiness failures retryable in UI even when classifyError returns a non-retryable kind", async () => {
    const { deps, handle, updater } = makeEnv({
      classifyError: vi.fn().mockReturnValue("install"),
    })
    vi.mocked(deps.prepareRestart)
      .mockResolvedValueOnce({ kind: "ready" })
      .mockRejectedValueOnce(new Error("unexpected readiness error"))
      .mockResolvedValueOnce({ kind: "ready" })
    const coordinator = createUpdateCoordinator(deps)
    const states: UpdateState[] = []
    coordinator.subscribe(s => states.push(s))

    await coordinator.check("manual")
    const dl = coordinator.download()
    handle.finish()
    await dl
    await coordinator.requestInstall()
    await coordinator.install()

    expect(updater.relaunch).not.toHaveBeenCalled()
    expect(states[states.length - 1]).toEqual({
      kind: "failed",
      stage: "readiness",
      failure: "install",
      retryable: true,
      afterInstall: true,
    })

    await coordinator.retry()
    expect(handle.install).toHaveBeenCalledTimes(1)
    expect(updater.relaunch).toHaveBeenCalledTimes(1)
  })
})
