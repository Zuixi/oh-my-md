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
  overrides: Partial<Pick<AdapterUpdate, "version" | "notes" | "publishedAt" | "cachedBytes" | "alreadyDownloaded">> = {},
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
    alreadyDownloaded: overrides.alreadyDownloaded,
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

describe("UpdateCoordinator resumable download, local reuse, save-all, and live readiness", () => {
  it("transitions directly to downloaded when updater.check reports alreadyDownloaded", async () => {
    const readyHandle = makeControllableHandle({ cachedBytes: 12_345, alreadyDownloaded: true })
    const { deps, updater } = makeEnv()
    updater.check.mockResolvedValueOnce(readyHandle)
    const coordinator = createUpdateCoordinator(deps)
    const states: UpdateState[] = []
    coordinator.subscribe(s => states.push(s))

    await coordinator.check("manual")

    expect(readyHandle.download).not.toHaveBeenCalled()
    expect(coordinator.getStatus().bannerHidden).toBe(false)
    expect(states[states.length - 1]).toEqual({
      kind: "downloaded",
      update: { version: "0.2.0", notes: "Release notes", publishedAt: undefined, cachedBytes: 12_345 },
    })

    await coordinator.requestInstall()
    expect(readyHandle.install).toHaveBeenCalledTimes(1)
    expect(updater.relaunch).toHaveBeenCalledTimes(1)
  })

  it("keeps banner hidden on startup check and reveals on manual check without re-downloading", async () => {
    const readyHandle = makeControllableHandle({ cachedBytes: 8192, alreadyDownloaded: true })
    const { deps, updater } = makeEnv()
    updater.check.mockResolvedValueOnce(readyHandle)
    const coordinator = createUpdateCoordinator(deps)

    await coordinator.check("startup")
    expect(coordinator.getStatus().bannerHidden).toBe(true)

    await coordinator.check("manual")
    expect(updater.check).toHaveBeenCalledTimes(1)
    expect(coordinator.getStatus().bannerHidden).toBe(false)
    expect(readyHandle.download).not.toHaveBeenCalled()
  })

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
    advanceNow(100)
    handle.emit({ kind: "snapshot", downloaded: 1500, total: 5000, resumed: true })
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

    handle.emit({ kind: "snapshot", downloaded: 256, total: 1024, resumed: false })
    expect(coordinator.getStatus().bannerHidden).toBe(true)
    expect(states[states.length - 1]).toMatchObject({ kind: "downloading", downloaded: 256, total: 1024 })

    coordinator.revealBanner()
    expect(coordinator.getStatus().bannerHidden).toBe(false)

    coordinator.hideBanner()
    expect(coordinator.getStatus().bannerHidden).toBe(true)
    handle.finish()
    await downloadPromise
    expect(coordinator.getStatus().bannerHidden).toBe(false)
    expect(states[states.length - 1]!.kind).toBe("downloaded")
    expect(statuses.length).toBeGreaterThan(0)
  })

  it("auto-reveals the banner when a hidden download fails or when manual check is invoked mid-download", async () => {
    const { deps, handle } = makeEnv()
    const coordinator = createUpdateCoordinator(deps)

    await coordinator.check("manual")
    const downloadPromise = coordinator.download()
    coordinator.hideBanner()
    expect(coordinator.getStatus().bannerHidden).toBe(true)

    await coordinator.check("manual")
    expect(coordinator.getStatus().bannerHidden).toBe(false)

    coordinator.hideBanner()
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

    await coordinator.check("manual")
    expect(states[states.length - 1]).toMatchObject({ kind: "failed", stage: "check" })
    await coordinator.retry()
    expect(updater.check).toHaveBeenCalledTimes(2)
    expect(states[states.length - 1]).toMatchObject({ kind: "available" })

    const firstDownload = coordinator.download()
    firstHandle.emit({ kind: "snapshot", downloaded: 1500, total: 5000, resumed: false })
    firstHandle.fail(new Error("socket closed"))
    await firstDownload
    expect(states[states.length - 1]).toMatchObject({ kind: "failed", stage: "download" })

    const secondDownload = coordinator.retry()
    expect(updater.check).toHaveBeenCalledTimes(2)
    expect(states[states.length - 1]).toMatchObject({ kind: "downloading", downloaded: 1500 })
    firstHandle.finish()
    await secondDownload
    expect(states[states.length - 1]).toMatchObject({ kind: "downloaded" })

    vi.mocked(deps.prepareRestart)
      .mockRejectedValueOnce(new Error("transient ipc error"))
      .mockResolvedValue({ kind: "ready" })
    await coordinator.requestInstall()
    expect(states[states.length - 1]).toMatchObject({ kind: "failed", stage: "readiness" })
    await coordinator.retry()
    expect(firstHandle.install).toHaveBeenCalledTimes(1)
    expect(updater.relaunch).toHaveBeenCalledTimes(1)
  })

  it("saves all blocked tabs and immediately installs via saveAllAndInstall", async () => {
    let dirty = true
    const reasons = [{ tabId: 4, displayName: "note.md", reason: "dirtyDocument" as const }]
    const saveBlockedTabs = vi.fn(async () => { dirty = false })
    const { deps, handle, updater } = makeEnv({
      checkRestartReadiness: vi.fn(() => (dirty ? { ready: false, reasons } : { ready: true, reasons: [] })),
      resolveSaveableBlockedTabs: () => [4],
      saveBlockedTabs,
    })
    const coordinator = createUpdateCoordinator(deps)
    const states: UpdateState[] = []
    coordinator.subscribe(s => states.push(s))

    await coordinator.check("manual")
    const dl = coordinator.download()
    handle.finish()
    await dl
    await coordinator.requestInstall()

    expect(states[states.length - 1]).toEqual({
      kind: "blocked",
      update: { version: "0.2.0", notes: "Release notes", publishedAt: undefined },
      reasons,
      canSaveAll: true,
    })

    await coordinator.saveAllAndInstall()
    expect(saveBlockedTabs).toHaveBeenCalledWith([4])
    expect(handle.install).toHaveBeenCalledTimes(1)
    expect(updater.relaunch).toHaveBeenCalledTimes(1)
  })

  it("refreshes blocked list live and advances to downloaded once manually saved", async () => {
    let blockers = [
      { tabId: 1, displayName: "a.md", reason: "dirtyDocument" as const },
      { tabId: 2, displayName: "b.md", reason: "dirtyDocument" as const },
    ]
    const { deps, handle } = makeEnv({
      checkRestartReadiness: vi.fn(() => ({ ready: blockers.length === 0, reasons: blockers })),
    })
    const coordinator = createUpdateCoordinator(deps)
    const states: UpdateState[] = []
    coordinator.subscribe(s => states.push(s))

    await coordinator.check("manual")
    const dl = coordinator.download()
    handle.finish()
    await dl
    await coordinator.requestInstall()
    expect(states[states.length - 1]).toMatchObject({ kind: "blocked", reasons: blockers })

    blockers = [{ tabId: 2, displayName: "b.md", reason: "dirtyDocument" as const }]
    coordinator.refreshBlockedReadiness()
    expect(states[states.length - 1]).toMatchObject({ kind: "blocked", reasons: blockers })

    blockers = []
    coordinator.refreshBlockedReadiness()
    expect(states[states.length - 1]).toEqual({
      kind: "downloaded",
      update: { version: "0.2.0", notes: "Release notes", publishedAt: undefined },
      resolvedAfterBlock: true,
    })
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

  it("transitions to installed when relaunch throws after install, and lets relaunch retry", async () => {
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
    coordinator.hideBanner()

    await coordinator.requestInstall()

    expect(handle.install).toHaveBeenCalledTimes(1)
    expect(updater.relaunch).toHaveBeenCalledTimes(1)
    expect(deps.reportManualFailure).not.toHaveBeenCalled()
    expect(coordinator.getStatus().bannerHidden).toBe(false)
    expect(states[states.length - 1]).toEqual({
      kind: "installed",
      update: { version: "0.2.0", notes: "Release notes", publishedAt: undefined },
    })

    coordinator.hideBanner()
    await coordinator.check("manual")
    expect(updater.check).toHaveBeenCalledTimes(1)
    expect(coordinator.getStatus().bannerHidden).toBe(false)

    coordinator.hideBanner()
    await coordinator.relaunch()
    expect(updater.relaunch).toHaveBeenCalledTimes(2)
    expect(deps.reportManualFailure).not.toHaveBeenCalled()
    expect(coordinator.getStatus().bannerHidden).toBe(false)
    expect(states[states.length - 1]?.kind).toBe("installed")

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

    await coordinator.check("manual")
    coordinator.dismiss()
    expect(first.close).toHaveBeenCalledTimes(1)

    await coordinator.check("manual")
    const dl2 = coordinator.download()
    second.finish()
    await dl2
    coordinator.dismiss()
    expect(second.close).toHaveBeenCalledTimes(1)

    await coordinator.check("manual")
    const dl3 = coordinator.download()
    coordinator.dismiss()
    expect(third.close).not.toHaveBeenCalled()
    third.finish()
    await dl3
  })

  it("retries install failures without re-downloading", async () => {
    const handle = makeControllableHandle()
    vi.mocked(handle.install)
      .mockRejectedValueOnce(new Error("installer busy"))
      .mockResolvedValueOnce(undefined)
    const { deps, updater } = makeEnv({ classifyError: vi.fn().mockReturnValue("install") })
    updater.check.mockResolvedValueOnce(handle)
    const coordinator = createUpdateCoordinator(deps)
    const states: UpdateState[] = []
    coordinator.subscribe(s => states.push(s))

    await coordinator.check("manual")
    const dl = coordinator.download()
    handle.finish()
    await dl

    await coordinator.requestInstall()
    expect(states[states.length - 1]).toMatchObject({ kind: "failed", stage: "install", retryable: true })
    await coordinator.retry()
    expect(handle.install).toHaveBeenCalledTimes(2)
    expect(handle.download).toHaveBeenCalledTimes(1)
    expect(updater.relaunch).toHaveBeenCalledTimes(1)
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

    expect(updater.relaunch).not.toHaveBeenCalled()
    expect(states[states.length - 1]).toEqual({
      kind: "blocked",
      update: { version: "0.2.0", notes: "Release notes", publishedAt: undefined },
      reasons,
      afterInstall: true,
    })

    await coordinator.requestInstall()
    expect(handle.install).toHaveBeenCalledTimes(1)
    expect(updater.relaunch).toHaveBeenCalledTimes(1)
    expect(order).toEqual([
      "flush", "readiness", "prepare", "flush", "readiness",
      "install",
      "flush", "readiness",
      "flush", "readiness", "prepare", "flush", "readiness", "relaunch",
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
    expect(states[states.length - 1]?.kind).toBe("installed")

    vi.mocked(deps.checkRestartReadiness).mockReturnValueOnce({ ready: false, reasons })
    await coordinator.relaunch()
    expect(updater.relaunch).toHaveBeenCalledTimes(1)
    expect(states[states.length - 1]).toMatchObject({ kind: "blocked", reasons, afterInstall: true })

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

    await coordinator.retry()
    expect(handle.install).toHaveBeenCalledTimes(1)
    expect(updater.relaunch).toHaveBeenCalledTimes(2)
  })

  it("keeps post-install readiness failures retryable in UI even when classifyError returns a non-retryable kind", async () => {
    const { deps, handle, updater } = makeEnv({
      classifyError: vi.fn().mockReturnValue("signature"),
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

    expect(updater.relaunch).not.toHaveBeenCalled()
    expect(states[states.length - 1]).toEqual({
      kind: "failed",
      stage: "readiness",
      failure: "signature",
      retryable: true,
      afterInstall: true,
    })

    await coordinator.retry()
    expect(handle.install).toHaveBeenCalledTimes(1)
    expect(updater.relaunch).toHaveBeenCalledTimes(1)
  })

  it("never resets post-install blocked or failed states on manual check and prevents duplicate install", async () => {
    const reasons = [{ tabId: 5, displayName: "note.md", reason: "dirtyDocument" as const }]
    const { deps, handle, updater } = makeEnv()
    vi.mocked(deps.checkRestartReadiness)
      .mockReturnValueOnce({ ready: true, reasons: [] })
      .mockReturnValueOnce({ ready: true, reasons: [] })
      .mockReturnValueOnce({ ready: false, reasons })
      .mockReturnValue({ ready: true, reasons: [] })
    const coordinator = createUpdateCoordinator(deps)
    const states: UpdateState[] = []
    coordinator.subscribe(s => states.push(s))

    await coordinator.check("manual")
    const dl = coordinator.download()
    handle.finish()
    await dl
    await coordinator.requestInstall()

    expect(states[states.length - 1]).toMatchObject({ kind: "blocked", afterInstall: true })
    coordinator.hideBanner()
    await coordinator.check("manual")

    expect(updater.check).toHaveBeenCalledTimes(1)
    expect(coordinator.getStatus().bannerHidden).toBe(false)
    expect(states[states.length - 1]).toEqual({
      kind: "installed",
      update: { version: "0.2.0", notes: "Release notes", publishedAt: undefined },
    })

    vi.mocked(deps.prepareRestart).mockResolvedValueOnce({ kind: "timedOut" })
    await coordinator.relaunch()
    expect(deps.reportManualFailure).toHaveBeenLastCalledWith("flushTimeout", true)
    expect(states[states.length - 1]).toMatchObject({
      kind: "failed",
      stage: "readiness",
      failure: "flushTimeout",
      afterInstall: true,
    })

    coordinator.hideBanner()
    await coordinator.check("manual")
    expect(updater.check).toHaveBeenCalledTimes(1)
    expect(coordinator.getStatus().bannerHidden).toBe(false)
  })

  it("skips startup check when a manual check already ran or an active state exists", async () => {
    const { deps, updater } = makeEnv()
    const coordinator = createUpdateCoordinator(deps)

    await coordinator.check("manual")
    expect(coordinator.getStatus().bannerHidden).toBe(false)

    await coordinator.check("startup")
    expect(updater.check).toHaveBeenCalledTimes(1)
    expect(coordinator.getStatus().bannerHidden).toBe(false)
  })

  it("allows manual re-check when downloaded banner is already visible to discover a newer release", async () => {
    const v1 = makeControllableHandle({ version: "0.2.0", cachedBytes: 1024, alreadyDownloaded: true })
    const v2 = makeControllableHandle({ version: "0.2.1", cachedBytes: 0, alreadyDownloaded: false })
    const { deps, updater } = makeEnv()
    updater.check.mockResolvedValueOnce(v1).mockResolvedValueOnce(v2)
    const coordinator = createUpdateCoordinator(deps)
    const states: UpdateState[] = []
    coordinator.subscribe(s => states.push(s))

    await coordinator.check("manual")
    expect(states[states.length - 1]).toMatchObject({ kind: "downloaded", update: { version: "0.2.0" } })

    coordinator.hideBanner()
    await coordinator.check("manual")
    expect(updater.check).toHaveBeenCalledTimes(1)
    expect(coordinator.getStatus().bannerHidden).toBe(false)

    await coordinator.check("manual")
    expect(updater.check).toHaveBeenCalledTimes(2)
    expect(states[states.length - 1]).toMatchObject({ kind: "available", update: { version: "0.2.1" } })
  })

  it("clears resolvedAfterBlock back to plain downloaded when a document becomes dirty again", async () => {
    let dirty = true
    const reasons = [{ tabId: 1, displayName: "a.md", reason: "dirtyDocument" as const }]
    const { deps, handle } = makeEnv({
      checkRestartReadiness: vi.fn(() => (dirty ? { ready: false, reasons } : { ready: true, reasons: [] })),
    })
    const coordinator = createUpdateCoordinator(deps)
    const states: UpdateState[] = []
    coordinator.subscribe(s => states.push(s))

    await coordinator.check("manual")
    const dl = coordinator.download()
    handle.finish()
    await dl
    await coordinator.requestInstall()
    expect(states[states.length - 1]?.kind).toBe("blocked")

    dirty = false
    coordinator.refreshBlockedReadiness()
    expect(states[states.length - 1]).toMatchObject({ kind: "downloaded", resolvedAfterBlock: true })

    dirty = true
    coordinator.refreshBlockedReadiness()
    expect(states[states.length - 1]).toEqual({
      kind: "downloaded",
      update: { version: "0.2.0", notes: "Release notes", publishedAt: undefined },
    })
  })

  it("transitions to installed on Windows if handle.install resolves and ignores dismiss mid-install", async () => {
    let resolveInstall!: () => void
    const handle = makeControllableHandle()
    vi.mocked(handle.install).mockImplementation(
      () => new Promise<void>(res => { resolveInstall = res }),
    )
    const { deps, updater } = makeEnv({ isWindows: vi.fn().mockReturnValue(true) })
    updater.check.mockResolvedValueOnce(handle)
    const coordinator = createUpdateCoordinator(deps)
    const states: UpdateState[] = []
    coordinator.subscribe(s => states.push(s))

    await coordinator.check("manual")
    const dl = coordinator.download()
    handle.finish()
    await dl
    const installing = coordinator.requestInstall()
    await Promise.resolve()
    await Promise.resolve()

    coordinator.dismiss()
    expect(states[states.length - 1]?.kind).toBe("installing")

    resolveInstall()
    await installing
    expect(updater.relaunch).not.toHaveBeenCalled()
    expect(states[states.length - 1]).toEqual({
      kind: "installed",
      update: { version: "0.2.0", notes: "Release notes", publishedAt: undefined },
    })
  })

  it("suppresses late download completion after disposal", async () => {
    const { deps, handle } = makeEnv()
    const coordinator = createUpdateCoordinator(deps)
    const states: UpdateState[] = []
    coordinator.subscribe(s => states.push(s))

    await coordinator.check("manual")
    const pending = coordinator.download()
    const beforeDispose = states.length
    coordinator.dispose()
    handle.finish()
    await pending

    expect(states.length).toBe(beforeDispose)
  })
})
