import type { PrepareUpdateRestartResult, UpdateCapability } from "./desktopServices"
import type { AdapterUpdate, UpdateAdapter } from "./updateAdapter"
import {
  classifyUpdateError,
  createTransferRateTracker,
  isCancelError,
  isRetryableUpdateFailure,
  isStaleUpdateHandleError,
} from "./updateProgress"
import {
  sameBlockedReasons,
  type UpdateBlockedTab,
  type UpdateRestartReadiness,
} from "./updateRestartReadiness"

export { classifyUpdateError, isCancelError }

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
  | {
      readonly kind: "downloaded"
      readonly update: AvailableUpdate
      readonly resolvedAfterBlock?: boolean
    }
  | {
      readonly kind: "blocked"
      readonly update: AvailableUpdate
      readonly reasons: readonly UpdateBlockedTab[]
      readonly canSaveAll?: boolean
      readonly saving?: boolean
      readonly afterInstall?: boolean
    }
  | { readonly kind: "installing"; readonly update: AvailableUpdate }
  | { readonly kind: "installed"; readonly update: AvailableUpdate }
  | {
      readonly kind: "failed"
      readonly stage: UpdateStage
      readonly failure: UpdateFailureKind
      readonly retryable: boolean
      readonly afterInstall?: boolean
    }

export interface UpdateCoordinator {
  subscribe(listener: (state: UpdateState) => void): () => void
  subscribeStatus(listener: (status: UpdateUiStatus) => void): () => void
  getStatus(): UpdateUiStatus
  check(source: UpdateSource): Promise<void>
  download(): Promise<void>
  cancelDownload(): Promise<void>
  retry(): Promise<void>
  requestInstall(): Promise<void>
  saveAllAndInstall(): Promise<void>
  relaunch(): Promise<void>
  refreshBlockedReadiness(): void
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
  readonly resolveSaveableBlockedTabs?: (reasons: readonly UpdateBlockedTab[]) => readonly number[] | null
  readonly saveBlockedTabs?: (tabIds: readonly number[]) => Promise<void>
  readonly prepareRestart: () => Promise<PrepareUpdateRestartResult>
  readonly openReleasePage: () => Promise<void>
  readonly openManualDownload: (version: string) => Promise<void>
  readonly reportManualFailure: (failure: UpdateFailureKind, afterInstall?: boolean) => void
  readonly logFailure: (failure: UpdateFailureKind) => void
  readonly notifyLatest: () => void
  readonly isWindows: () => boolean
  readonly classifyError: (error: unknown, stage: UpdateStage) => UpdateFailureKind
  readonly now?: () => number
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
    resolveSaveableBlockedTabs,
    saveBlockedTabs,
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

  function remember(handle: AdapterUpdate): void {
    closeHandleBestEffort()
    if (disposed) {
      void handle.close().catch(() => {})
      return
    }
    privateHandle = handle
  }

  function canSaveReasons(reasons: readonly UpdateBlockedTab[]): boolean {
    return Boolean(saveBlockedTabs && resolveSaveableBlockedTabs?.(reasons))
  }

  function publishBlocked(
    update: AvailableUpdate,
    reasons: readonly UpdateBlockedTab[],
    afterInstall: boolean,
    reveal = true,
  ): void {
    const canSaveAll = canSaveReasons(reasons)
    if (reveal) publishStatus({ bannerHidden: false })
    publish({
      kind: "blocked",
      update,
      reasons,
      ...(canSaveAll ? { canSaveAll: true } : {}),
      ...(afterInstall ? { afterInstall: true } : {}),
    })
  }

  function refreshBlockedReadiness(): void {
    if (disposed || operationActive) return
    const state = current
    if (state.kind === "downloaded" && state.resolvedAfterBlock) {
      if (!checkRestartReadiness().ready) {
        publish({ kind: "downloaded", update: state.update })
      }
      return
    }
    if (state.kind !== "blocked") return
    const readiness = checkRestartReadiness()
    if (readiness.ready) {
      if (state.afterInstall) {
        publish({ kind: "installed", update: state.update })
      } else {
        publish({ kind: "downloaded", update: state.update, resolvedAfterBlock: true })
      }
      return
    }
    const canSaveAll = canSaveReasons(readiness.reasons)
    if (
      sameBlockedReasons(state.reasons, readiness.reasons)
      && Boolean(state.canSaveAll) === canSaveAll
    ) {
      return
    }
    publishBlocked(state.update, readiness.reasons, Boolean(state.afterInstall), false)
  }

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
    if (disposed) return
    if (operationActive) {
      if (source === "manual") publishStatus({ bannerHidden: false })
      return
    }
    if (lastInstalledUpdate !== null) {
      if (source === "manual") {
        if (current.kind === "blocked") refreshBlockedReadiness()
        publishStatus({ bannerHidden: false })
      }
      return
    }
    if (source === "startup" && (current.kind !== "idle" || status.lastCheckedAtMs !== null)) {
      return
    }
    if (
      source === "manual"
      && (current.kind === "downloaded" || current.kind === "blocked")
      && privateHandle !== null
      && status.bannerHidden
    ) {
      if (current.kind === "blocked") refreshBlockedReadiness()
      publishStatus({ bannerHidden: false })
      return
    }
    operationActive = true
    publishStatus({
      checking: true,
      busy: true,
      bannerHidden: source === "startup",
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
          publishStatus({ bannerHidden: false })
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
        publishStatus({ bannerHidden: false })
        publish({ kind: "idle" })
        return
      }
      remember(found)
      const available = toAvailable(found)
      lastAvailableUpdate = available
      lastInstallSupported = platform.install
      lastInstalledUpdate = null
      if (found.alreadyDownloaded && platform.install) {
        lastDownloadedUpdate = available
        publishStatus({ bannerHidden: source === "startup" })
        publish({ kind: "downloaded", update: available })
        return
      }
      lastDownloadedUpdate = null
      publishStatus({ bannerHidden: source === "startup" })
      publish({ kind: "available", update: available, installSupported: platform.install })
    } catch (error) {
      const failure = classifyError(error, "check")
      if (source === "manual") {
        publishStatus({ bannerHidden: false })
        reportManualFailure(failure)
        publish({
          kind: "failed",
          stage: "check",
          failure,
          retryable: isRetryableUpdateFailure(failure),
        })
      } else {
        logFailure(failure)
        publishStatus({ bannerHidden: false })
        publish({ kind: "idle" })
      }
    } finally {
      operationActive = false
      publishStatus({ checking: false, busy: false })
    }
  }

  async function runDownload(update: AvailableUpdate, installSupported: boolean): Promise<void> {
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
    const rate = createTransferRateTracker(downloaded)
    try {
      publish({ kind: "downloading", update, downloaded })
      await handle.download((event) => {
        switch (event.kind) {
          case "finished":
            publish({ kind: "downloading", update, downloaded, total })
            return
          case "connecting":
            if (event.downloaded !== undefined) downloaded = event.downloaded
            total = undefined
            publish({
              kind: "downloading",
              update,
              downloaded,
              phase: "connecting",
            })
            return
          case "snapshot": {
            downloaded = event.downloaded
            total = event.total
            const speed = rate.sample(downloaded, total, now())
            publish({
              kind: "downloading",
              update,
              downloaded,
              ...(total !== undefined ? { total } : {}),
              phase: "downloading",
              ...(event.resumed !== undefined ? { resumed: event.resumed } : {}),
              ...speed,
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
      publish({
        kind: "failed",
        stage: "download",
        failure,
        retryable: isRetryableUpdateFailure(failure),
      })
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
      return
    }
  }

  async function runRestartGate(update: AvailableUpdate, afterInstall: boolean): Promise<boolean> {
    try {
      flushPendingEdits()
      const readiness = checkRestartReadiness()
      if (!readiness.ready) {
        publishBlocked(update, readiness.reasons, afterInstall)
        return false
      }
      const flush = await prepareRestart()
      if (flush.kind !== "ready") {
        publishStatus({ bannerHidden: false })
        if (afterInstall) reportManualFailure("flushTimeout", true)
        else reportManualFailure("flushTimeout")
        publish({
          kind: "failed",
          stage: "readiness",
          failure: "flushTimeout",
          retryable: true,
          ...(afterInstall ? { afterInstall: true } : {}),
        })
        return false
      }
      flushPendingEdits()
      const postFlush = checkRestartReadiness()
      if (!postFlush.ready) {
        publishBlocked(update, postFlush.reasons, afterInstall)
        return false
      }
      return true
    } catch (error) {
      const failure = classifyError(error, "readiness")
      const canRetry = afterInstall
        || (privateHandle !== null && lastDownloadedUpdate !== null)
        || isRetryableUpdateFailure(failure)
      publishStatus({ bannerHidden: false })
      if (afterInstall) reportManualFailure(failure, true)
      else reportManualFailure(failure)
      publish({
        kind: "failed",
        stage: "readiness",
        failure,
        retryable: canRetry,
        ...(afterInstall ? { afterInstall: true } : {}),
      })
      return false
    }
  }

  async function runRelaunchBody(update: AvailableUpdate): Promise<void> {
    if (!(await runRestartGate(update, true))) return
    try {
      await updater.relaunch()
      if (current.kind === "blocked") {
        publishStatus({ bannerHidden: false })
        publish({ kind: "installed", update })
      }
    } catch {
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

  async function runInstallBody(update: AvailableUpdate): Promise<void> {
    const handle = privateHandle
    if (handle === null) {
      publishStatus({ bannerHidden: false })
      publish({ kind: "failed", stage: "readiness", failure: "unknown", retryable: false })
      return
    }
    if (!(await runRestartGate(update, false))) return
    publishStatus({ bannerHidden: false })
    publish({ kind: "installing", update })
    try {
      await handle.install()
    } catch (error) {
      if (isStaleUpdateHandleError(error)) {
        closeHandleBestEffort()
        lastAvailableUpdate = null
        lastDownloadedUpdate = null
      }
      const failure = classifyError(error, "install")
      publishStatus({ bannerHidden: false })
      reportManualFailure(failure)
      publish({
        kind: "failed",
        stage: "install",
        failure,
        retryable: isRetryableUpdateFailure(failure),
      })
      return
    }
    privateHandle = null
    lastAvailableUpdate = null
    lastDownloadedUpdate = null
    lastInstalledUpdate = update
    if (isWindows()) {
      publishStatus({ bannerHidden: false })
      publish({ kind: "installed", update })
      return
    }
    await runRelaunchBody(update)
  }

  async function runInstall(update: AvailableUpdate): Promise<void> {
    operationActive = true
    publishStatus({ busy: true })
    try {
      await runInstallBody(update)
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
    await runInstall(state.update)
  }

  async function saveAllAndInstall(): Promise<void> {
    if (disposed || operationActive || !saveBlockedTabs || !resolveSaveableBlockedTabs) return
    const state = current
    if (state.kind !== "blocked" || !state.canSaveAll) return
    const tabIds = resolveSaveableBlockedTabs(state.reasons)
    if (!tabIds || tabIds.length === 0) return
    operationActive = true
    publishStatus({ busy: true })
    publish({ ...state, saving: true })
    try {
      await saveBlockedTabs(tabIds)
      if (disposed) return
      if (state.afterInstall) {
        await runRelaunchBody(state.update)
      } else {
        await runInstallBody(state.update)
      }
    } catch (error) {
      const failure = classifyError(error, "readiness")
      const afterInstall = Boolean(state.afterInstall)
      const canRetry = afterInstall
        || (privateHandle !== null && lastDownloadedUpdate !== null)
        || isRetryableUpdateFailure(failure)
      publishStatus({ bannerHidden: false })
      if (afterInstall) reportManualFailure(failure, true)
      else reportManualFailure(failure)
      publish({
        kind: "failed",
        stage: "readiness",
        failure,
        retryable: canRetry,
        ...(afterInstall ? { afterInstall: true } : {}),
      })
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
    if (state.kind !== "failed" || !state.retryable) return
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
    if (state.stage === "install") {
      if (privateHandle !== null && lastDownloadedUpdate !== null) {
        await runInstall(lastDownloadedUpdate)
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
        await runInstall(lastDownloadedUpdate)
      } else {
        await check("manual")
      }
    }
  }

  function hideBanner(): void {
    if (disposed) return
    publishStatus({ bannerHidden: true })
  }

  function revealBanner(): void {
    if (disposed) return
    if (current.kind === "blocked") refreshBlockedReadiness()
    publishStatus({ bannerHidden: false })
  }

  function dismiss(): void {
    if (disposed) return
    if (operationActive && !downloadInProgress) return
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
    saveAllAndInstall,
    relaunch,
    refreshBlockedReadiness,
    hideBanner,
    revealBanner,
    dismiss,
    dispose,
  }
}
