import { describe, expect, it, vi } from "vitest"
import {
  createUpdateCoordinator,
  type AvailableUpdate,
  type UpdateCoordinator,
  type UpdateCoordinatorDependencies,
  type UpdateState,
} from "../src/updateCoordinator"
import type { PrepareUpdateRestartResult } from "../src/desktopServices"
import type { AdapterDownloadEvent, AdapterUpdate, UpdateAdapter } from "../src/updateAdapter"
import type { UpdateBlockedTab } from "../src/updateRestartReadiness"

const UPDATE: AvailableUpdate = {
  version: "0.1.1",
  notes: "Bug fixes and polish.",
  publishedAt: "2026-09-10T10:00:00Z",
}

interface FakeAdapterUpdate {
  readonly currentVersion: string
  readonly version: string
  readonly notes: string
  readonly publishedAt?: string
  readonly cachedBytes?: number
  readonly alreadyDownloaded?: boolean
  download(onEvent?: (event: AdapterDownloadEvent) => void): Promise<void>
  install(): Promise<void>
  close(): Promise<void>
}

interface FakeUpdater {
  check: ReturnType<typeof vi.fn>
  relaunch: ReturnType<typeof vi.fn>
}

function makeHandle(overrides: Partial<FakeAdapterUpdate> = {}): FakeAdapterUpdate {
  return {
    currentVersion: "0.0.1",
    version: "0.1.1",
    notes: "Bug fixes and polish.",
    publishedAt: "2026-09-10T10:00:00Z",
    download: vi.fn(async () => {}),
    install: vi.fn(async () => {}),
    close: vi.fn(async () => {}),
    ...overrides,
  }
}

function makeEnv(overrides: Partial<UpdateCoordinatorDependencies> = {}) {
  const handle = makeHandle()
  const updater: FakeUpdater = {
    check: vi.fn().mockResolvedValue(handle),
    relaunch: vi.fn().mockResolvedValue(undefined),
  }
  const deps: UpdateCoordinatorDependencies = {
    updater: updater as unknown as UpdateAdapter,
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
    classifyError: vi.fn().mockReturnValue("unknown"),
    ...overrides,
  }
  return { deps, handle, updater }
}

function collect(coordinator: UpdateCoordinator): {
  states: UpdateState[]
  unsubscribe: () => void
} {
  const states: UpdateState[] = []
  const unsubscribe = coordinator.subscribe((state) => states.push(state))
  return { states, unsubscribe }
}

function last(states: UpdateState[]): UpdateState {
  return states[states.length - 1]!
}

function statesOf(coordinator: UpdateCoordinator): UpdateState[] {
  return collect(coordinator).states
}

async function reachDownloaded(coordinator: UpdateCoordinator): Promise<void> {
  await coordinator.check("manual")
  await coordinator.download()
}

function deferredCheck(overrides: Partial<UpdateCoordinatorDependencies> = {}): {
  deps: UpdateCoordinatorDependencies
  updater: FakeUpdater
  resolveCheck: (handle: AdapterUpdate | null) => void
} {
  let resolveCheck: (handle: AdapterUpdate | null) => void = () => {}
  const updater: FakeUpdater = {
    check: vi.fn().mockReturnValue(
      new Promise<AdapterUpdate | null>((resolve) => {
        resolveCheck = resolve
      }),
    ),
    relaunch: vi.fn().mockResolvedValue(undefined),
  }
  const env = makeEnv({ updater: updater as unknown as UpdateAdapter, ...overrides })
  return { deps: env.deps, updater, resolveCheck }
}

describe("createUpdateCoordinator", () => {
  it("starts idle and replays the current state on subscribe", () => {
    const { deps } = makeEnv()
    const coordinator = createUpdateCoordinator(deps)
    const { states } = collect(coordinator)
    expect(states).toEqual([{ kind: "idle" }])
  })

  it("stops notifying a listener after unsubscribe", async () => {
    const { deps } = makeEnv()
    const coordinator = createUpdateCoordinator(deps)
    const { states, unsubscribe } = collect(coordinator)
    unsubscribe()

    await coordinator.check("manual")

    expect(states).toEqual([{ kind: "idle" }])
  })

  it("publishes manual check -> available with install support and visible banner", async () => {
    const { deps, updater } = makeEnv()
    const coordinator = createUpdateCoordinator(deps)
    const { states } = collect(coordinator)

    await coordinator.check("manual")

    expect(updater.check).toHaveBeenCalledTimes(1)
    expect(coordinator.getStatus().bannerHidden).toBe(false)
    expect(states).toEqual([
      { kind: "idle" },
      { kind: "checking", source: "manual" },
      { kind: "available", installSupported: true, update: UPDATE },
    ])
  })

  it("publishes startup check -> available with hidden banner for StatusBar discovery", async () => {
    const { deps } = makeEnv()
    const coordinator = createUpdateCoordinator(deps)
    const { states } = collect(coordinator)

    await coordinator.check("startup")

    expect(coordinator.getStatus().bannerHidden).toBe(true)
    expect(states).toEqual([
      { kind: "idle" },
      { kind: "checking", source: "startup" },
      { kind: "available", installSupported: true, update: UPDATE },
    ])
  })

  it("omits publishedAt from available when the update lacks one", async () => {
    const { deps, updater } = makeEnv()
    updater.check.mockResolvedValueOnce(makeHandle({ publishedAt: undefined }))
    const coordinator = createUpdateCoordinator(deps)
    const { states } = collect(coordinator)

    await coordinator.check("manual")

    expect(last(states)).toEqual({
      kind: "available",
      installSupported: true,
      update: { version: "0.1.1", notes: "Bug fixes and polish." },
    })
  })

  it("notifies that the app is current and returns idle when a manual check finds no update", async () => {
    const { deps, updater } = makeEnv()
    updater.check.mockResolvedValueOnce(null)
    const coordinator = createUpdateCoordinator(deps)
    const { states } = collect(coordinator)

    await coordinator.check("manual")

    expect(deps.notifyLatest).toHaveBeenCalledTimes(1)
    expect(deps.reportManualFailure).not.toHaveBeenCalled()
    expect(states).toEqual([
      { kind: "idle" },
      { kind: "checking", source: "manual" },
      { kind: "idle" },
    ])
  })

  it("stays silent when a startup check finds no update", async () => {
    const { deps, updater } = makeEnv()
    updater.check.mockResolvedValueOnce(null)
    const coordinator = createUpdateCoordinator(deps)
    const { states } = collect(coordinator)

    await coordinator.check("startup")

    expect(deps.notifyLatest).not.toHaveBeenCalled()
    expect(deps.reportManualFailure).not.toHaveBeenCalled()
    expect(states).toEqual([
      { kind: "idle" },
      { kind: "checking", source: "startup" },
      { kind: "idle" },
    ])
  })

  it("logs a startup check failure through logFailure with no user UI", async () => {
    const boom = new Error("minisign signature mismatch")
    const { deps, updater } = makeEnv({ classifyError: vi.fn().mockReturnValue("signature") })
    updater.check.mockRejectedValueOnce(boom)
    const coordinator = createUpdateCoordinator(deps)
    const { states } = collect(coordinator)

    await coordinator.check("startup")

    expect(deps.classifyError).toHaveBeenCalledWith(boom, "check")
    expect(deps.logFailure).toHaveBeenCalledWith("signature")
    expect(deps.reportManualFailure).not.toHaveBeenCalled()
    expect(deps.notifyLatest).not.toHaveBeenCalled()
    expect(states).toEqual([
      { kind: "idle" },
      { kind: "checking", source: "startup" },
      { kind: "idle" },
    ])
  })

  it("reports and publishes a manual check failure with the classified kind", async () => {
    const boom = new Error("bad manifest")
    const { deps, updater } = makeEnv({ classifyError: vi.fn().mockReturnValue("manifest") })
    updater.check.mockRejectedValueOnce(boom)
    const coordinator = createUpdateCoordinator(deps)
    const { states } = collect(coordinator)

    await coordinator.check("manual")

    expect(deps.logFailure).not.toHaveBeenCalled()
    expect(deps.classifyError).toHaveBeenCalledWith(boom, "check")
    expect(deps.reportManualFailure).toHaveBeenCalledWith("manifest")
    expect(last(states)).toEqual({
      kind: "failed",
      stage: "check",
      failure: "manifest",
      retryable: false,
    })
  })

  it.each([
    ["network", true],
    ["download", true],
    ["unknown", true],
    ["manifest", false],
    ["signature", false],
    ["platformUnsupported", false],
    ["flushTimeout", false],
    ["install", false],
  ] as const)("maps a %s failure to retryable=%s", async (kind, retryable) => {
    const { deps, updater } = makeEnv({ classifyError: vi.fn().mockReturnValue(kind) })
    updater.check.mockRejectedValueOnce(new Error(kind))
    const coordinator = createUpdateCoordinator(deps)

    await coordinator.check("manual")

    expect(deps.reportManualFailure).toHaveBeenCalledWith(kind)
    expect(last(statesOf(coordinator))).toEqual({
      kind: "failed",
      stage: "check",
      failure: kind,
      retryable,
    })
  })

  it("routes a manual check to platform-unsupported failure when the platform cannot check", async () => {
    const { deps, updater } = makeEnv({
      capability: vi.fn().mockResolvedValue({ check: false, install: false, reason: "development" }),
    })
    const coordinator = createUpdateCoordinator(deps)
    const { states } = collect(coordinator)

    await coordinator.check("manual")

    expect(updater.check).not.toHaveBeenCalled()
    expect(deps.reportManualFailure).toHaveBeenCalledWith("platformUnsupported")
    expect(last(states)).toEqual({
      kind: "failed",
      stage: "check",
      failure: "platformUnsupported",
      retryable: false,
    })
  })

  it("keeps a startup check silent when the platform cannot check", async () => {
    const { deps, updater } = makeEnv({
      capability: vi.fn().mockResolvedValue({ check: false, install: false, reason: "unsupported" }),
    })
    const coordinator = createUpdateCoordinator(deps)

    await coordinator.check("startup")

    expect(updater.check).not.toHaveBeenCalled()
    expect(deps.reportManualFailure).not.toHaveBeenCalled()
    expect(deps.notifyLatest).not.toHaveBeenCalled()
  })

  it("classifies a capability failure as a check-stage failure", async () => {
    const boom = new Error("capability broken")
    const { deps } = makeEnv({
      capability: vi.fn().mockRejectedValue(boom),
      classifyError: vi.fn().mockReturnValue("unknown"),
    })
    const coordinator = createUpdateCoordinator(deps)
    const { states } = collect(coordinator)

    await coordinator.check("manual")

    expect(deps.classifyError).toHaveBeenCalledWith(boom, "check")
    expect(last(states)).toEqual({
      kind: "failed",
      stage: "check",
      failure: "unknown",
      retryable: true,
    })
  })

  it("allows a new manual check after a failure", async () => {
    const { deps, updater } = makeEnv({ classifyError: vi.fn().mockReturnValue("network") })
    updater.check.mockRejectedValueOnce(new Error("first")).mockResolvedValueOnce(makeHandle())
    const coordinator = createUpdateCoordinator(deps)

    await coordinator.check("manual")
    await coordinator.check("manual")

    expect(updater.check).toHaveBeenCalledTimes(2)
    expect(last(statesOf(coordinator))).toEqual({
      kind: "available",
      installSupported: true,
      update: UPDATE,
    })
  })

  it("ignores a repeated check while a check is already running", async () => {
    const { deps, updater, resolveCheck } = deferredCheck()
    const coordinator = createUpdateCoordinator(deps)
    const { states } = collect(coordinator)

    const first = coordinator.check("manual")
    const second = coordinator.check("startup")
    await second
    resolveCheck(null)
    await first

    expect(updater.check).toHaveBeenCalledTimes(1)
    expect(deps.reportManualFailure).not.toHaveBeenCalled()
    expect(states).toEqual([
      { kind: "idle" },
      { kind: "checking", source: "manual" },
      { kind: "idle" },
    ])
  })

  it("treats an install request during a check as a no-op", async () => {
    const { deps, resolveCheck } = deferredCheck()
    const coordinator = createUpdateCoordinator(deps)

    const checkPromise = coordinator.check("manual")
    await coordinator.requestInstall()
    resolveCheck(makeHandle())
    await checkPromise

    expect(deps.flushPendingEdits).not.toHaveBeenCalled()
    expect(deps.prepareRestart).not.toHaveBeenCalled()
  })

  it("tracks snapshot download progress and keeps the same handle", async () => {
    const events: AdapterDownloadEvent[] = [
      { kind: "snapshot", downloaded: 0, total: 1000 },
      { kind: "snapshot", downloaded: 120, total: 1000 },
      { kind: "snapshot", downloaded: 300, total: 1000 },
      { kind: "finished" },
    ]
    const handle = makeHandle({
      download: vi.fn(async (onEvent) => {
        if (onEvent) for (const event of events) onEvent(event)
      }),
    })
    const { deps, updater } = makeEnv()
    updater.check.mockResolvedValueOnce(handle)
    const coordinator = createUpdateCoordinator(deps)
    const { states } = collect(coordinator)

    await coordinator.check("manual")
    await coordinator.download()

    expect(states).toEqual([
      { kind: "idle" },
      { kind: "checking", source: "manual" },
      { kind: "available", installSupported: true, update: UPDATE },
      { kind: "downloading", update: UPDATE, downloaded: 0 },
      { kind: "downloading", update: UPDATE, downloaded: 0, total: 1000, phase: "downloading" },
      { kind: "downloading", update: UPDATE, downloaded: 120, total: 1000, phase: "downloading" },
      { kind: "downloading", update: UPDATE, downloaded: 300, total: 1000, phase: "downloading" },
      { kind: "downloading", update: UPDATE, downloaded: 300, total: 1000 },
      { kind: "downloaded", update: UPDATE },
    ])
  })

  it("keeps total absent while the download size is unknown", async () => {
    const handle = makeHandle({
      download: vi.fn(async (onEvent) => onEvent?.({ kind: "snapshot", downloaded: 8 })),
    })
    const { deps, updater } = makeEnv()
    updater.check.mockResolvedValueOnce(handle)
    const coordinator = createUpdateCoordinator(deps)
    const { states } = collect(coordinator)

    await coordinator.check("manual")
    await coordinator.download()

    const downloading = states.filter((state) => state.kind === "downloading")
    expect(downloading).toEqual([
      { kind: "downloading", update: UPDATE, downloaded: 0 },
      { kind: "downloading", update: UPDATE, downloaded: 8, phase: "downloading" },
    ])
  })

  it("classifies and reports a download failure as retryable", async () => {
    const boom = new Error("interrupted")
    const handle = makeHandle({ download: vi.fn().mockRejectedValue(boom) })
    const { deps, updater } = makeEnv({ classifyError: vi.fn().mockReturnValue("download") })
    updater.check.mockResolvedValueOnce(handle)
    const coordinator = createUpdateCoordinator(deps)
    const { states } = collect(coordinator)

    await coordinator.check("manual")
    await coordinator.download()

    expect(deps.classifyError).toHaveBeenCalledWith(boom, "download")
    expect(deps.reportManualFailure).toHaveBeenCalledWith("download")
    expect(last(states)).toEqual({
      kind: "failed",
      stage: "download",
      failure: "download",
      retryable: true,
    })
  })

  it("ignores download outside the available state", async () => {
    const { deps, handle } = makeEnv()
    const coordinator = createUpdateCoordinator(deps)

    await coordinator.download()

    expect(handle.download).not.toHaveBeenCalled()
  })

  it("ignores a second download and a check while a download is running", async () => {
    let finishDownload: () => void = () => {}
    const handle = makeHandle({
      download: vi.fn().mockReturnValue(
        new Promise<void>((resolve) => {
          finishDownload = resolve
        }),
      ),
    })
    const { deps, updater } = makeEnv()
    updater.check.mockResolvedValueOnce(handle)
    const coordinator = createUpdateCoordinator(deps)

    await coordinator.check("manual")
    const first = coordinator.download()
    await coordinator.download()
    await coordinator.check("manual")
    finishDownload()
    await first

    expect(handle.download).toHaveBeenCalledTimes(1)
    expect(updater.check).toHaveBeenCalledTimes(1)
  })

  it("flushes edits, checks readiness, runs prepareRestart, installs, and relaunches in one click", async () => {
    const order: string[] = []
    const handle = makeHandle({
      install: vi.fn(async () => { order.push("install") }),
    })
    const { deps, updater } = makeEnv({
      flushPendingEdits: vi.fn(() => { order.push("flush") }),
      checkRestartReadiness: vi.fn(() => {
        order.push("readiness")
        return { ready: true, reasons: [] }
      }),
      prepareRestart: vi.fn<() => Promise<PrepareUpdateRestartResult>>(async () => {
        order.push("prepare")
        return { kind: "ready" }
      }),
    })
    updater.check.mockResolvedValueOnce(handle)
    updater.relaunch.mockImplementation(async () => { order.push("relaunch") })
    const coordinator = createUpdateCoordinator(deps)

    await reachDownloaded(coordinator)
    await coordinator.requestInstall()

    expect(order).toEqual([
      "flush", "readiness", "prepare", "flush", "readiness",
      "install",
      "flush", "readiness", "prepare", "flush", "readiness",
      "relaunch",
    ])
  })

  it("presents blockers and skips prepareRestart and install when readiness fails", async () => {
    const reasons: UpdateBlockedTab[] = [{ tabId: 1, displayName: "draft.md", reason: "dirtyDocument" }]
    const { deps, handle } = makeEnv({
      checkRestartReadiness: vi.fn().mockReturnValue({ ready: false, reasons }),
    })
    const coordinator = createUpdateCoordinator(deps)
    const { states } = collect(coordinator)

    await reachDownloaded(coordinator)
    await coordinator.requestInstall()

    expect(deps.flushPendingEdits).toHaveBeenCalledTimes(1)
    expect(deps.prepareRestart).not.toHaveBeenCalled()
    expect(handle.install).not.toHaveBeenCalled()
    expect(last(states)).toEqual({ kind: "blocked", update: UPDATE, reasons })
  })

  it("re-evaluates readiness when asked again from the blocked state and installs once clean", async () => {
    const { deps, handle, updater } = makeEnv({
      checkRestartReadiness: vi
        .fn()
        .mockReturnValueOnce({
          ready: false,
          reasons: [{ tabId: 1, displayName: "a.md", reason: "activeSave" }] satisfies UpdateBlockedTab[],
        })
        .mockReturnValue({ ready: true, reasons: [] }),
    })
    const coordinator = createUpdateCoordinator(deps)
    const { states } = collect(coordinator)

    await reachDownloaded(coordinator)
    await coordinator.requestInstall()
    expect(last(states)).toEqual({
      kind: "blocked",
      update: UPDATE,
      reasons: [{ tabId: 1, displayName: "a.md", reason: "activeSave" }],
    })

    await coordinator.requestInstall()
    expect(handle.install).toHaveBeenCalledTimes(1)
    expect(updater.relaunch).toHaveBeenCalledTimes(1)
  })

  it("blocks install when a document becomes dirty during prepareRestart", async () => {
    const reasons: UpdateBlockedTab[] = [{ tabId: 1, displayName: "draft.md", reason: "dirtyDocument" }]
    const { deps, handle, updater } = makeEnv({
      checkRestartReadiness: vi
        .fn()
        .mockReturnValueOnce({ ready: true, reasons: [] })
        .mockReturnValueOnce({ ready: false, reasons }),
    })
    const coordinator = createUpdateCoordinator(deps)
    const { states } = collect(coordinator)

    await reachDownloaded(coordinator)
    await coordinator.requestInstall()

    expect(deps.prepareRestart).toHaveBeenCalledTimes(1)
    expect(handle.install).not.toHaveBeenCalled()
    expect(updater.relaunch).not.toHaveBeenCalled()
    expect(last(states)).toEqual({ kind: "blocked", update: UPDATE, reasons })
  })

  it("aborts with a retryable flush-timeout failure while keeping the app running", async () => {
    const { deps, handle } = makeEnv({
      prepareRestart: vi.fn<() => Promise<PrepareUpdateRestartResult>>().mockResolvedValue({ kind: "timedOut" }),
    })
    const coordinator = createUpdateCoordinator(deps)
    const { states } = collect(coordinator)

    await reachDownloaded(coordinator)
    await coordinator.requestInstall()

    expect(deps.reportManualFailure).toHaveBeenCalledWith("flushTimeout")
    expect(handle.install).not.toHaveBeenCalled()
    expect(states.some((state) => state.kind === "installing")).toBe(false)
    expect(last(states)).toEqual({
      kind: "failed",
      stage: "readiness",
      failure: "flushTimeout",
      retryable: true,
    })
  })

  it("classifies a readiness-stage throw through the dependency", async () => {
    const boom = new Error("flush broken")
    const { deps } = makeEnv({
      prepareRestart: vi.fn().mockRejectedValue(boom),
      classifyError: vi.fn().mockReturnValue("unknown"),
    })
    const coordinator = createUpdateCoordinator(deps)
    const { states } = collect(coordinator)

    await reachDownloaded(coordinator)
    await coordinator.requestInstall()

    expect(deps.classifyError).toHaveBeenCalledWith(boom, "readiness")
    expect(last(states)).toEqual({
      kind: "failed",
      stage: "readiness",
      failure: "unknown",
      retryable: true,
    })
  })

  it("ignores an install request while the update is only available", async () => {
    const { deps } = makeEnv()
    const coordinator = createUpdateCoordinator(deps)

    await coordinator.check("manual")
    await coordinator.requestInstall()

    expect(deps.flushPendingEdits).not.toHaveBeenCalled()
    expect(deps.checkRestartReadiness).not.toHaveBeenCalled()
  })

  it("relaunches only after install resolves on non-Windows", async () => {
    let finishInstall: () => void = () => {}
    const handle = makeHandle({
      install: vi.fn().mockReturnValue(
        new Promise<void>((resolve) => {
          finishInstall = resolve
        }),
      ),
    })
    const { deps, updater } = makeEnv()
    updater.check.mockResolvedValueOnce(handle)
    const coordinator = createUpdateCoordinator(deps)
    const { states } = collect(coordinator)

    await reachDownloaded(coordinator)
    const installPromise = coordinator.requestInstall()
    await Promise.resolve()
    await Promise.resolve()
    expect(handle.install).toHaveBeenCalledTimes(1)
    expect(updater.relaunch).not.toHaveBeenCalled()
    expect(last(states)).toEqual({ kind: "installing", update: UPDATE })

    finishInstall()
    await installPromise
    expect(updater.relaunch).toHaveBeenCalledTimes(1)
  })

  it("calls the installer on Windows without requiring resolution or relaunching", async () => {
    const handle = makeHandle({ install: vi.fn().mockReturnValue(new Promise<void>(() => {})) })
    const { deps, updater } = makeEnv({ isWindows: vi.fn().mockReturnValue(true) })
    updater.check.mockResolvedValueOnce(handle)
    const coordinator = createUpdateCoordinator(deps)

    await reachDownloaded(coordinator)
    void coordinator.requestInstall()
    await Promise.resolve()
    await Promise.resolve()

    expect(handle.install).toHaveBeenCalledTimes(1)
    expect(updater.relaunch).not.toHaveBeenCalled()
  })

  it("classifies and reports an install failure without relaunching", async () => {
    const boom = new Error("installer failed")
    const handle = makeHandle({ install: vi.fn().mockRejectedValue(boom) })
    const { deps, updater } = makeEnv({ classifyError: vi.fn().mockReturnValue("install") })
    updater.check.mockResolvedValueOnce(handle)
    const coordinator = createUpdateCoordinator(deps)
    const { states } = collect(coordinator)

    await reachDownloaded(coordinator)
    await coordinator.requestInstall()

    expect(deps.classifyError).toHaveBeenCalledWith(boom, "install")
    expect(deps.reportManualFailure).toHaveBeenCalledWith("install")
    expect(updater.relaunch).not.toHaveBeenCalled()
    expect(last(states)).toEqual({
      kind: "failed",
      stage: "install",
      failure: "install",
      retryable: false,
    })
  })

  it("closes the previous handle when a newer check replaces it or finds no update", async () => {
    const first = makeHandle()
    const second = makeHandle()
    const { deps, updater } = makeEnv()
    updater.check
      .mockResolvedValueOnce(first)
      .mockResolvedValueOnce(second)
      .mockResolvedValueOnce(null)
    const coordinator = createUpdateCoordinator(deps)

    await coordinator.check("manual")
    await coordinator.check("manual")
    expect(first.close).toHaveBeenCalledTimes(1)
    expect(second.close).not.toHaveBeenCalled()

    await coordinator.check("manual")
    expect(second.close).toHaveBeenCalledTimes(1)
  })

  it("closes the retained handle on dispose even when close rejects", async () => {
    const handle = makeHandle({ close: vi.fn().mockRejectedValue(new Error("close failed")) })
    const { deps, updater } = makeEnv()
    updater.check.mockResolvedValueOnce(handle)
    const coordinator = createUpdateCoordinator(deps)

    await coordinator.check("manual")
    coordinator.dispose()

    expect(handle.close).toHaveBeenCalledTimes(1)
  })

  it("suppresses late publications from an in-flight check after disposal", async () => {
    const lateHandle = makeHandle()
    const { deps, resolveCheck } = deferredCheck()
    const coordinator = createUpdateCoordinator(deps)
    const { states } = collect(coordinator)

    const pending = coordinator.check("manual")
    const lengthBeforeDisposal = states.length
    coordinator.dispose()
    resolveCheck(lateHandle)
    await pending

    expect(states.length).toBe(lengthBeforeDisposal)
    expect(lateHandle.close).toHaveBeenCalledTimes(1)
  })

  it("treats operations after disposal as no-ops", async () => {
    const { deps, updater, handle } = makeEnv()
    const coordinator = createUpdateCoordinator(deps)

    coordinator.dispose()
    await coordinator.check("manual")

    expect(updater.check).not.toHaveBeenCalled()
    expect(handle.close).not.toHaveBeenCalled()
  })

  it("dismisses back to idle from available and downloaded", async () => {
    const { deps } = makeEnv()
    const coordinator = createUpdateCoordinator(deps)
    const { states } = collect(coordinator)

    await coordinator.check("manual")
    coordinator.dismiss()
    expect(last(states)).toEqual({ kind: "idle" })

    await reachDownloaded(coordinator)
    coordinator.dismiss()
    expect(last(states)).toEqual({ kind: "idle" })
  })

  it("dismissing during download does not cancel it and still reports completion", async () => {
    let finishDownload: () => void = () => {}
    const handle = makeHandle({
      download: vi.fn().mockReturnValue(
        new Promise<void>((resolve) => {
          finishDownload = resolve
        }),
      ),
    })
    const { deps, updater } = makeEnv()
    updater.check.mockResolvedValueOnce(handle)
    const coordinator = createUpdateCoordinator(deps)
    const { states } = collect(coordinator)

    await coordinator.check("manual")
    const pending = coordinator.download()
    coordinator.dismiss()
    expect(last(states)).toEqual({ kind: "idle" })

    finishDownload()
    await pending
    expect(last(states)).toEqual({ kind: "downloaded", update: UPDATE })
  })
})
