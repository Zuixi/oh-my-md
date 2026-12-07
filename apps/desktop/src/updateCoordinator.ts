import type { PrepareUpdateRestartResult, UpdateCapability } from "./desktopServices"
import type { AdapterUpdate, UpdateAdapter } from "./updateAdapter"
import type { UpdateBlockedTab, UpdateRestartReadiness } from "./updateRestartReadiness"

export type UpdateSource = "startup" | "manual"
export type UpdatePhase = "connecting" | "downloading" | "verifying"
export type UpdateFailureKind =
  | "network"
  | "manifest"
  | "signature"
  | "download"
  | "platformUnsupported"
  | "flushTimeout"
  | "install"
  | "unknown"
export type UpdateStage = "check" | "download" | "readiness" | "install"

export interface UpdateUiStatus {
  readonly bannerHidden: boolean
  readonly checking: boolean
  readonly busy: boolean
  readonly lastCheckedAtMs: number | null
}

/** Minimum elapsed interval between speed samples to avoid noisy spikes. */
const SPEED_MIN_SAMPLE_MS = 250
/** Exponential moving average weight for newly observed transfer rates. */
const SPEED_SMOOTHING_ALPHA = 0.35

/** Returns true when an error represents an explicit user-triggered cancellation. */
export function isCancelError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error)
  const text = message.toLowerCase()
  return text.includes("cancelled") || text.includes("canceled")
}

/**
 * Best-effort update failure classification from dependency errors (spec §14).
 * Rust commands reject with Display text; match stable substrings and default
 * to `unknown` rather than exposing raw internals. The coordinator never
 * guesses: every thrown error flows through here with the exact stage where it
 * was thrown.
 */
export function classifyUpdateError(error: unknown, stage: UpdateStage): UpdateFailureKind {
  const message = error instanceof Error ? error.message : String(error)
  const text = message.toLowerCase()
  if (
    text.includes("fetch") || text.includes("network") || text.includes("timeout")
    || text.includes("timed out") || text.includes("offline") || text.includes("econn")
    || text.includes("connection")
  ) return "network"
  if (
    text.includes("signature") || text.includes("minisign") || text.includes("base64")
    || text.includes("decode")
  ) return "signature"
  if (
    stage === "check"
    && (text.includes("json") || text.includes("manifest") || text.includes("platform")
      || text.includes("semver") || text.includes("parse"))
  ) return "manifest"
  if (stage === "download" || text.includes("download")) return "download"
  if (stage === "install") return "install"
  return "unknown"
}

export interface AvailableUpdate {
  readonly version: string
  readonly notes: string
  readonly publishedAt?: string
  readonly cachedBytes?: number
}

export type UpdateState =
  | { readonly kind: "idle" }
  | { readonly kind: "checking"; readonly source: UpdateSource }
  | {
      readonly kind: "available"
      readonly update: AvailableUpdate
      readonly installSupported: boolean
      readonly cancelled?: boolean
    }
  | {
      readonly kind: "downloading"
      readonly update: AvailableUpdate
      readonly downloaded: number
      readonly total?: number
      readonly phase?: UpdatePhase
      readonly resumed?: boolean
      readonly bytesPerSecond?: number
      readonly etaSeconds?: number
    }
  | { readonly kind: "downloaded"; readonly update: AvailableUpdate }
  | {
      readonly kind: "blocked"
      readonly update: AvailableUpdate
      readonly reasons: readonly UpdateBlockedTab[]
      readonly afterInstall?: boolean
    }
  | { readonly kind: "readyToInstall"; readonly update: AvailableUpdate }
  | { readonly kind: "installing"; readonly update: AvailableUpdate }
  | { readonly kind: "installed"; readonly update: AvailableUpdate }
  | {
      readonly kind: "failed"
      readonly stage: UpdateStage
      readonly failure: UpdateFailureKind
      readonly retryable: boolean
      readonly afterInstall?: boolean
    }

/**
 * Desktop-owned update state machine (spec §9/§11/§12). Holds the raw update
 * adapter handle privately so it never reaches React state, publishes a
 * serializable projection, and serializes every operation behind one guard.
 * It never downloads silently (startup checks stop at `available`), never
 * forces exit (a flush timeout aborts while the app keeps running), and never
 * installs before the separate `install()` action.
 */
export interface UpdateCoordinator {
  subscribe(listener: (state: UpdateState) => void): () => void
  subscribeStatus(listener: (status: UpdateUiStatus) => void): () => void
  getStatus(): UpdateUiStatus
  check(source: UpdateSource): Promise<void>
  download(): Promise<void>
  cancelDownload(): Promise<void>
  retry(): Promise<void>
  requestInstall(): Promise<void>
  install(): Promise<void>
  relaunch(): Promise<void>
  hideBanner(): void
  revealBanner(): void
  dismiss(): void
  dispose(): void
}

export interface UpdateCoordinatorDependencies {
  readonly updater: UpdateAdapter
  readonly capability: () => Promise<UpdateCapability>
  readonly flushPendingEdits: () => void
  readonly checkRestartReadiness: () => UpdateRestartReadiness
  readonly prepareRestart: () => Promise<PrepareUpdateRestartResult>
  /** Open the generic releases page (fallback when the direct link fails). */
  readonly openReleasePage: () => Promise<void>
  /** Deep-link the versioned installer or tag page for check-only installs. */
  readonly openManualDownload: (version: string) => Promise<void>
  readonly reportManualFailure: (failure: UpdateFailureKind) => void
  /** Startup-check failure log sink (spec §10/§14): no user UI, only a structured log entry. */
  readonly logFailure: (failure: UpdateFailureKind) => void
  readonly notifyLatest: () => void
  readonly isWindows: () => boolean
  readonly classifyError: (error: unknown, stage: UpdateStage) => UpdateFailureKind
  /** Clock source for transfer rate and last-checked timestamps (injectable for tests). */
  readonly now?: () => number
}

/** Failures where a plain retry of the same action may plausibly succeed. */
const RETRYABLE_FAILURES: ReadonlySet<UpdateFailureKind> = new Set(["network", "download", "unknown"])

function isRetryable(failure: UpdateFailureKind): boolean {
  return RETRYABLE_FAILURES.has(failure)
}

function toAvailable(handle: AdapterUpdate): AvailableUpdate {
  const cachedBytes = typeof handle.cachedBytes === "number" && handle.cachedBytes > 0
    ? handle.cachedBytes
    : undefined
  return cachedBytes !== undefined
    ? { version: handle.version, notes: handle.notes, publishedAt: handle.publishedAt, cachedBytes }
    : { version: handle.version, notes: handle.notes, publishedAt: handle.publishedAt }
}

function withCachedBytes(update: AvailableUpdate, downloaded: number): AvailableUpdate {
  if (downloaded <= 0) return update
  return { ...update, cachedBytes: downloaded }
}

export function createUpdateCoordinator(dependencies: UpdateCoordinatorDependencies): UpdateCoordinator {
  const {
    updater,
    capability,
    flushPendingEdits,
    checkRestartReadiness,
    prepareRestart,
    openReleasePage,
    openManualDownload,
    reportManualFailure,
    logFailure,
    notifyLatest,
    isWindows,
    classifyError,
    now = () => Date.now(),
  } = dependencies

  const listeners = new Set<(state: UpdateState) => void>()
  const statusListeners = new Set<(status: UpdateUiStatus) => void>()
  let privateHandle: AdapterUpdate | null = null
  let lastAvailableUpdate: AvailableUpdate | null = null
  let lastInstallSupported = true
  let lastDownloadedUpdate: AvailableUpdate | null = null
  let lastInstalledUpdate: AvailableUpdate | null = null
  let disposed = false
  let operationActive = false
  let downloadInProgress = false
  let cancelRequested = false
  let current: UpdateState = { kind: "idle" }
  let status: UpdateUiStatus = { bannerHidden: false, checking: false, busy: false, lastCheckedAtMs: null }

  function publish(next: UpdateState): void {
    if (disposed) return
    current = next
    for (const listener of listeners) listener(next)
  }

  function publishStatus(patch: Partial<UpdateUiStatus>): void {
    if (disposed) return
    const next: UpdateUiStatus = {
      bannerHidden: patch.bannerHidden ?? status.bannerHidden,
      checking: patch.checking ?? status.checking,
      busy: patch.busy ?? status.busy,
      lastCheckedAtMs: patch.lastCheckedAtMs !== undefined ? patch.lastCheckedAtMs : status.lastCheckedAtMs,
    }
    if (
      next.bannerHidden === status.bannerHidden
      && next.checking === status.checking
      && next.busy === status.busy
      && next.lastCheckedAtMs === status.lastCheckedAtMs
    ) {
      return
    }
    status = next
    for (const listener of statusListeners) listener(next)
  }

  function closeHandleBestEffort(): void {
    const handle = privateHandle
    privateHandle = null
    if (handle) void handle.close().catch(() => {})
  }

  /** Replace the private handle, closing the previous one best-effort. */
  function remember(handle: AdapterUpdate): void {
    closeHandleBestEffort()
    if (disposed) {
      // A check that lands after disposal must not retain a live resource.
      void handle.close().catch(() => {})
      return
    }
    privateHandle = handle
  }

  // Hydrate window-scoped check status from Rust on init.
  if (updater.getStatus) {
    void updater.getStatus().then((proc) => {
      if (disposed) return
      publishStatus({
        checking: status.checking || proc.checking,
        lastCheckedAtMs: proc.lastCheckedAtMs ?? status.lastCheckedAtMs,
      })
    }).catch(() => {})
  }

  async function check(source: UpdateSource): Promise<void> {
    if (disposed || operationActive) return
    operationActive = true
    publishStatus({
      checking: true,
      busy: true,
      bannerHidden: source === "manual" ? false : status.bannerHidden,
    })
    publish({ kind: "checking", source })
    try {
      const platform = await capability()
      if (!platform.check) {
        if (source === "manual") {
          publishStatus({ bannerHidden: false })
          reportManualFailure("platformUnsupported")
          publish({ kind: "failed", stage: "check", failure: "platformUnsupported", retryable: false })
        } else {
          publish({ kind: "idle" })
        }
        return
      }
      const found = await updater.check()
      const checkedAt = now()
      publishStatus({ lastCheckedAtMs: checkedAt })
      if (found === null) {
        closeHandleBestEffort()
        lastAvailableUpdate = null
        lastDownloadedUpdate = null
        lastInstalledUpdate = null
        if (source === "manual") notifyLatest()
        publish({ kind: "idle" })
        return
      }
      remember(found)
      const available = toAvailable(found)
      lastAvailableUpdate = available
      lastInstallSupported = platform.install
      lastDownloadedUpdate = null
      lastInstalledUpdate = null
      publishStatus({ bannerHidden: false })
      publish({ kind: "available", update: available, installSupported: platform.install })
    } catch (error) {
      const failure = classifyError(error, "check")
      if (source === "manual") {
        publishStatus({ bannerHidden: false })
        reportManualFailure(failure)
        publish({ kind: "failed", stage: "check", failure, retryable: isRetryable(failure) })
      } else {
        // Startup failures stay off the user UI; only the classified product
        // kind reaches the log sink (spec §10/§14), never raw error internals.
        logFailure(failure)
        publish({ kind: "idle" })
      }
    } finally {
      operationActive = false
      publishStatus({ checking: false, busy: false })
    }
  }

  async function runDownload(update: AvailableUpdate, installSupported: boolean): Promise<void> {
    // Check-only packages (former MSI installs, deb/rpm Linux) deep-link the
    // versioned installer asset or tag page; fall back to the generic Release page.
    if (!installSupported) {
      operationActive = true
      publishStatus({ busy: true })
      try {
        try {
          await openManualDownload(update.version)
        } catch {
          await openReleasePage()
        }
      } finally {
        operationActive = false
        publishStatus({ busy: false })
      }
      return
    }
    const handle = privateHandle
    if (handle === null) return
    operationActive = true
    publishStatus({ busy: true })
    downloadInProgress = true
    cancelRequested = false
    let downloaded = update.cachedBytes ?? 0
    let total: number | undefined
    let sampleTimeMs: number | null = null
    let sampleBytes = downloaded
    let bytesPerSecond: number | undefined
    let etaSeconds: number | undefined
    try {
      publish({ kind: "downloading", update, downloaded })
      await handle.download((event) => {
        switch (event.kind) {
          case "finished":
            publish({ kind: "downloading", update, downloaded, total })
            return
          case "connecting":
            if (event.downloaded !== undefined) downloaded = event.downloaded
            publish({
              kind: "downloading",
              update,
              downloaded,
              ...(total !== undefined ? { total } : {}),
              phase: "connecting",
            })
            return
          case "snapshot": {
            downloaded = event.downloaded
            if (event.total !== undefined) total = event.total
            const timestamp = now()
            if (sampleTimeMs === null) {
              sampleTimeMs = timestamp
              sampleBytes = downloaded
            } else {
              const elapsedMs = timestamp - sampleTimeMs
              if (elapsedMs >= SPEED_MIN_SAMPLE_MS) {
                const deltaBytes = Math.max(0, downloaded - sampleBytes)
                const instantBps = (deltaBytes * 1000) / elapsedMs
                bytesPerSecond = bytesPerSecond === undefined
                  ? instantBps
                  : bytesPerSecond * (1 - SPEED_SMOOTHING_ALPHA) + instantBps * SPEED_SMOOTHING_ALPHA
                sampleTimeMs = timestamp
                sampleBytes = downloaded
                if (total !== undefined && total > downloaded && bytesPerSecond > 0) {
                  etaSeconds = Math.ceil((total - downloaded) / bytesPerSecond)
                } else if (total !== undefined && downloaded >= total) {
                  etaSeconds = 0
                } else {
                  etaSeconds = undefined
                }
              }
            }
            publish({
              kind: "downloading",
              update,
              downloaded,
              ...(total !== undefined ? { total } : {}),
              phase: "downloading",
              ...(event.resumed !== undefined ? { resumed: event.resumed } : {}),
              ...(bytesPerSecond !== undefined ? { bytesPerSecond } : {}),
              ...(etaSeconds !== undefined ? { etaSeconds } : {}),
            })
            return
          }
          case "verifying":
            if (event.downloaded !== undefined) downloaded = event.downloaded
            if (event.total !== undefined) total = event.total
            publish({
              kind: "downloading",
              update,
              downloaded,
              ...(total !== undefined ? { total } : {}),
              phase: "verifying",
            })
            return
        }
      })
      lastDownloadedUpdate = update
      publishStatus({ bannerHidden: false })
      publish({ kind: "downloaded", update })
    } catch (error) {
      if (cancelRequested || isCancelError(error)) {
        const pausedUpdate = withCachedBytes(update, downloaded)
        lastAvailableUpdate = pausedUpdate
        publishStatus({ bannerHidden: false })
        publish({ kind: "available", update: pausedUpdate, installSupported, cancelled: true })
        return
      }
      if (downloaded > 0) {
        lastAvailableUpdate = withCachedBytes(update, downloaded)
      }
      const failure = classifyError(error, "download")
      publishStatus({ bannerHidden: false })
      reportManualFailure(failure)
      publish({ kind: "failed", stage: "download", failure, retryable: isRetryable(failure) })
    } finally {
      downloadInProgress = false
      cancelRequested = false
      operationActive = false
      publishStatus({ busy: false })
    }
  }

  async function download(): Promise<void> {
    if (disposed || operationActive) return
    const state = current
    if (state.kind !== "available") return
    await runDownload(state.update, state.installSupported)
  }

  async function cancelDownload(): Promise<void> {
    if (disposed || !downloadInProgress) return
    cancelRequested = true
    const cancel = privateHandle?.cancelDownload ?? updater.cancelDownload
    if (!cancel) return
    try {
      await cancel()
    } catch {
      // The in-flight download rejection owns the state transition.
    }
  }

  /**
   * Runs the full document-safety and session-flush gate before a restart:
   * materialize pending edits -> verify restart readiness -> await Rust
   * session-shard + recovery-draft flush (`prepareRestart`). Every call to
   * `updater.relaunch()` (`restart_app`, which skips `ExitRequested`'s quit
   * flush) must pass through this gate immediately beforehand.
   */
  async function runRestartGate(update: AvailableUpdate, afterInstall: boolean): Promise<boolean> {
    try {
      flushPendingEdits()
      const readiness = checkRestartReadiness()
      if (!readiness.ready) {
        publishStatus({ bannerHidden: false })
        publish({
          kind: "blocked",
          update,
          reasons: readiness.reasons,
          ...(afterInstall ? { afterInstall: true } : {}),
        })
        return false
      }
      const flush = await prepareRestart()
      if (flush.kind !== "ready") {
        publishStatus({ bannerHidden: false })
        reportManualFailure("flushTimeout")
        publish({
          kind: "failed",
          stage: "readiness",
          failure: "flushTimeout",
          retryable: afterInstall,
          ...(afterInstall ? { afterInstall: true } : {}),
        })
        return false
      }
      return true
    } catch (error) {
      const failure = classifyError(error, "readiness")
      publishStatus({ bannerHidden: false })
      reportManualFailure(failure)
      publish({
        kind: "failed",
        stage: "readiness",
        failure,
        retryable: afterInstall || isRetryable(failure),
        ...(afterInstall ? { afterInstall: true } : {}),
      })
      return false
    }
  }

  /**
   * Completes a restart after `handle.install()` has already replaced the
   * bundle on disk. Re-runs the full flush + readiness gate because the user
   * may have edited documents while installation was running or while the
   * banner sat in `installed`.
   */
  async function runRelaunchBody(update: AvailableUpdate): Promise<void> {
    if (!(await runRestartGate(update, true))) return
    try {
      await updater.relaunch()
    } catch {
      // The update is already installed on disk; report that accurately
      // with a Restart now action instead of claiming installation failed.
      publishStatus({ bannerHidden: false })
      publish({ kind: "installed", update })
    }
  }

  async function runRelaunch(update: AvailableUpdate): Promise<void> {
    operationActive = true
    publishStatus({ busy: true })
    try {
      await runRelaunchBody(update)
    } finally {
      operationActive = false
      publishStatus({ busy: false })
    }
  }

  async function runRequestInstall(update: AvailableUpdate): Promise<void> {
    operationActive = true
    publishStatus({ busy: true })
    try {
      if (!(await runRestartGate(update, false))) return
      publishStatus({ bannerHidden: false })
      publish({ kind: "readyToInstall", update })
    } finally {
      operationActive = false
      publishStatus({ busy: false })
    }
  }

  async function requestInstall(): Promise<void> {
    if (disposed || operationActive) return
    const state = current
    if (state.kind === "blocked" && state.afterInstall) {
      await runRelaunch(state.update)
      return
    }
    if (state.kind !== "downloaded" && state.kind !== "blocked") return
    await runRequestInstall(state.update)
  }

  async function install(): Promise<void> {
    if (disposed || operationActive) return
    const state = current
    if (state.kind !== "readyToInstall") return
    const handle = privateHandle
    if (handle === null) return
    operationActive = true
    publishStatus({ busy: true })
    try {
      // Edits made after the final confirmation must block installation: flush
      // pending materialization and re-run the document-safety gate exactly as
      // requestInstall does. A blocked install stays in `blocked` and keeps the
      // downloaded handle; the user saves and repeats requestInstall, which
      // performs prepareRestart again before a later install() may proceed.
      try {
        flushPendingEdits()
        const readiness = checkRestartReadiness()
        if (!readiness.ready) {
          publishStatus({ bannerHidden: false })
          publish({ kind: "blocked", update: state.update, reasons: readiness.reasons })
          return
        }
      } catch (error) {
        const failure = classifyError(error, "readiness")
        publishStatus({ bannerHidden: false })
        reportManualFailure(failure)
        publish({ kind: "failed", stage: "readiness", failure, retryable: isRetryable(failure) })
        return
      }
      publish({ kind: "installing", update: state.update })
      try {
        await handle.install()
      } catch (error) {
        const failure = classifyError(error, "install")
        publishStatus({ bannerHidden: false })
        reportManualFailure(failure)
        publish({ kind: "failed", stage: "install", failure, retryable: isRetryable(failure) })
        return
      }
      // Rust's `update_install` already replaced the bundle and cleared the
      // window's verified slot; track the installed update for safe relaunch.
      privateHandle = null
      lastAvailableUpdate = null
      lastDownloadedUpdate = null
      lastInstalledUpdate = state.update
      // On Windows the NSIS installer relaunches the app itself; the call may
      // terminate the process without resolving, so never require it to.
      if (!isWindows()) {
        await runRelaunchBody(state.update)
      }
    } finally {
      operationActive = false
      publishStatus({ busy: false })
    }
  }

  async function relaunch(): Promise<void> {
    if (disposed || operationActive) return
    const state = current
    if (state.kind !== "installed") return
    await runRelaunch(state.update)
  }

  async function retry(): Promise<void> {
    if (disposed || operationActive) return
    const state = current
    if (state.kind !== "failed") return
    if (state.stage === "check") {
      await check("manual")
      return
    }
    if (state.stage === "download") {
      if (privateHandle !== null && lastAvailableUpdate !== null) {
        await runDownload(lastAvailableUpdate, lastInstallSupported)
      } else {
        await check("manual")
      }
      return
    }
    if (state.stage === "readiness" && state.afterInstall && lastInstalledUpdate !== null) {
      await runRelaunch(lastInstalledUpdate)
      return
    }
    if (state.stage === "readiness") {
      if (privateHandle !== null && lastDownloadedUpdate !== null) {
        await runRequestInstall(lastDownloadedUpdate)
      } else {
        await check("manual")
      }
    }
    // `stage === "install"` failures are intentionally non-retryable and route
    // the user to the official Release page instead of retrying a broken installer.
  }

  function hideBanner(): void {
    if (disposed) return
    publishStatus({ bannerHidden: true })
  }

  function revealBanner(): void {
    if (disposed) return
    publishStatus({ bannerHidden: false })
  }

  function dismiss(): void {
    if (disposed) return
    if (!operationActive && !downloadInProgress) {
      closeHandleBestEffort()
      lastAvailableUpdate = null
      lastDownloadedUpdate = null
      lastInstalledUpdate = null
    }
    publishStatus({ bannerHidden: false })
    publish({ kind: "idle" })
  }

  function dispose(): void {
    if (disposed) return
    disposed = true
    listeners.clear()
    statusListeners.clear()
    closeHandleBestEffort()
  }

  return {
    subscribe(listener: (state: UpdateState) => void): () => void {
      listeners.add(listener)
      if (!disposed) listener(current)
      return () => {
        listeners.delete(listener)
      }
    },
    subscribeStatus(listener: (next: UpdateUiStatus) => void): () => void {
      statusListeners.add(listener)
      if (!disposed) listener(status)
      return () => {
        statusListeners.delete(listener)
      }
    },
    getStatus(): UpdateUiStatus {
      return status
    },
    check,
    download,
    cancelDownload,
    retry,
    requestInstall,
    install,
    relaunch,
    hideBanner,
    revealBanner,
    dismiss,
    dispose,
  }
}
