import { describe, expect, it, vi } from "vitest"
import {
  classifyUpdateError,
  createUpdateCoordinator,
  type UpdateCoordinatorDependencies,
  type UpdateState,
} from "../src/updateCoordinator"
import { UpdateSaveTimeoutError } from "../src/updateProgress"
import type { PrepareUpdateRestartResult } from "../src/desktopServices"
import type { AdapterUpdate, UpdateAdapter } from "../src/updateAdapter"

function makeHandle(overrides: Partial<AdapterUpdate> = {}): AdapterUpdate {
  return {
    currentVersion: "0.1.0",
    version: "0.2.0",
    notes: "Release notes",
    download: vi.fn(async () => {}),
    install: vi.fn(async () => {}),
    close: vi.fn(async () => {}),
    ...overrides,
  }
}

function makeCoordinator(overrides: Partial<UpdateCoordinatorDependencies> = {}) {
  const handle = makeHandle()
  const updater: UpdateAdapter & {
    check: ReturnType<typeof vi.fn>
    relaunch: ReturnType<typeof vi.fn>
  } = {
    check: vi.fn().mockResolvedValue(handle),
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
    classifyError: classifyUpdateError,
    ...overrides,
  }
  const coordinator = createUpdateCoordinator(deps)
  const states: UpdateState[] = []
  coordinator.subscribe(state => states.push(state))
  return { coordinator, deps, handle, updater, states }
}

describe("UpdateCoordinator failure recovery", () => {
  it("retries install failures without re-downloading", async () => {
    const { coordinator, handle, updater, states } = makeCoordinator()
    vi.mocked(handle.install)
      .mockRejectedValueOnce(new Error("update install failed: connection timeout"))
      .mockResolvedValueOnce(undefined)

    await coordinator.check("manual")
    await coordinator.download()
    await coordinator.requestInstall()

    expect(states[states.length - 1]).toEqual({
      kind: "failed",
      stage: "install",
      failure: "install",
      retryable: true,
    })

    await coordinator.retry()
    expect(handle.download).toHaveBeenCalledTimes(1)
    expect(handle.install).toHaveBeenCalledTimes(2)
    expect(updater.relaunch).toHaveBeenCalledTimes(1)
  })

  it("classifies saveBlockedTabs timeout as flushTimeout instead of network and preserves ready package", async () => {
    let dirty = true
    const reasons = [{ tabId: 2, displayName: "doc.md", reason: "dirtyDocument" as const }]
    const saveBlockedTabs = vi.fn(async () => {
      throw new UpdateSaveTimeoutError()
    })
    const { coordinator, deps, handle, updater, states } = makeCoordinator({
      checkRestartReadiness: vi.fn(() => (dirty ? { ready: false, reasons } : { ready: true, reasons: [] })),
      resolveSaveableBlockedTabs: () => [2],
      saveBlockedTabs,
    })

    await coordinator.check("manual")
    await coordinator.download()
    await coordinator.requestInstall()
    await coordinator.saveAllAndInstall()

    expect(deps.reportManualFailure).toHaveBeenCalledWith("flushTimeout")
    expect(states[states.length - 1]).toEqual({
      kind: "failed",
      stage: "readiness",
      failure: "flushTimeout",
      retryable: true,
    })

    dirty = false
    await coordinator.retry()
    expect(handle.download).toHaveBeenCalledTimes(1)
    expect(handle.install).toHaveBeenCalledTimes(1)
    expect(updater.relaunch).toHaveBeenCalledTimes(1)
  })

  it("re-checks on retry when install fails because the cached verified package is missing or stale", async () => {
    const first = makeHandle({
      install: vi.fn().mockRejectedValueOnce(new Error("no verified update is ready to install")),
    })
    const second = makeHandle()
    const { coordinator, updater, states } = makeCoordinator()
    updater.check
      .mockResolvedValueOnce(first)
      .mockResolvedValueOnce(second)

    await coordinator.check("manual")
    await coordinator.download()
    await coordinator.requestInstall()

    expect(first.close).toHaveBeenCalledTimes(1)
    expect(states[states.length - 1]).toEqual({
      kind: "failed",
      stage: "install",
      failure: "install",
      retryable: true,
    })

    await coordinator.retry()
    expect(updater.check).toHaveBeenCalledTimes(2)
    expect(first.install).toHaveBeenCalledTimes(1)
    expect(states[states.length - 1]).toMatchObject({ kind: "available", update: { version: "0.2.0" } })
  })

  it("clears stale verifying total when fallback download connects and streams without Content-Length", async () => {
    const handle = makeHandle({
      download: vi.fn(async onEvent => {
        onEvent?.({ kind: "verifying", downloaded: 10_000, total: 10_000 })
        onEvent?.({ kind: "connecting", downloaded: 0 })
        onEvent?.({ kind: "snapshot", downloaded: 20_000, resumed: false })
        onEvent?.({ kind: "finished" })
      }),
    })
    const { coordinator, updater, states } = makeCoordinator()
    updater.check.mockResolvedValueOnce(handle)

    await coordinator.check("manual")
    await coordinator.download()

    const connecting = states.find(
      (state): state is Extract<UpdateState, { kind: "downloading" }> =>
        state.kind === "downloading" && state.phase === "connecting",
    )
    const snapshot = states.find(
      (state): state is Extract<UpdateState, { kind: "downloading" }> =>
        state.kind === "downloading" && state.phase === "downloading",
    )
    expect(connecting?.total).toBeUndefined()
    expect(snapshot).toMatchObject({ downloaded: 20_000, phase: "downloading" })
    expect(snapshot?.total).toBeUndefined()
  })

  it("treats retry as a no-op for non-retryable signature and manifest failures", async () => {
    const { coordinator, handle, updater, states } = makeCoordinator()
    vi.mocked(handle.install).mockRejectedValueOnce(new Error("minisign signature verification failed"))

    await coordinator.check("manual")
    await coordinator.download()
    await coordinator.requestInstall()

    expect(states[states.length - 1]).toEqual({
      kind: "failed",
      stage: "install",
      failure: "signature",
      retryable: false,
    })
    const afterInstallFailure = states.length
    await coordinator.retry()
    expect(states.length).toBe(afterInstallFailure)
    expect(handle.install).toHaveBeenCalledTimes(1)
    expect(updater.check).toHaveBeenCalledTimes(1)

    updater.check.mockRejectedValueOnce(new Error("invalid manifest json"))
    await coordinator.check("manual")
    expect(states[states.length - 1]).toEqual({
      kind: "failed",
      stage: "check",
      failure: "manifest",
      retryable: false,
    })
    const afterCheckFailure = states.length
    await coordinator.retry()
    expect(states.length).toBe(afterCheckFailure)
    expect(updater.check).toHaveBeenCalledTimes(2)
  })
})
