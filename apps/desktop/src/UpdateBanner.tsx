import { useT, type Translator } from "./i18n"
import type { UpdateFailureKind, UpdateState } from "./updateCoordinator"
import { availableDownloadLabel, updateFailureMessageKey } from "./updatePresentation"
import { computeDownloadProgress } from "./updateProgress"
import type { UpdateBlockReason } from "./updateRestartReadiness"

export interface UpdateBannerProps {
  readonly state: UpdateState
  readonly onDownload: () => void
  readonly onViewRelease: () => void
  readonly onDismiss: () => void
  readonly onHide?: () => void
  readonly onCancelDownload?: () => void
  readonly onRetry?: () => void
  readonly onRequestInstall: () => void
  readonly onSaveAllAndInstall?: () => void
  readonly onRelaunch?: () => void
  readonly onFocusBlockedTab: (tabId: number) => void
}

const BLOCK_REASON_LABEL: Record<UpdateBlockReason, string> = {
  dirtyDocument: "update.block.dirtyDocument",
  saveConflict: "update.block.saveConflict",
  saveFailed: "update.block.saveFailed",
  pendingNormalization: "update.block.pendingNormalization",
  openOperation: "update.block.openOperation",
  activeSave: "update.block.activeSave",
}

const RELEASE_LINK_FAILURES: ReadonlySet<UpdateFailureKind> = new Set([
  "signature",
  "install",
  "download",
  "network",
])

function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`
  return `${Math.round(bytes)} B`
}

function formatSpeed(bytesPerSecond: number): string {
  return `${formatBytes(bytesPerSecond)}/s`
}

function formatEta(etaSeconds: number, t: Translator): string {
  if (etaSeconds < 60) {
    return t("update.etaSeconds", { seconds: Math.max(1, Math.round(etaSeconds)) })
  }
  return t("update.etaMinutes", { minutes: Math.ceil(etaSeconds / 60) })
}

function downloadDetailText(
  state: Extract<UpdateState, { kind: "downloading" }>,
  percent: number,
  t: Translator,
): string | null {
  if (state.phase === "connecting") {
    return state.downloaded > 0
      ? t("update.connectingResume", { downloaded: formatBytes(state.downloaded) })
      : t("update.connecting")
  }
  if (state.phase === "verifying") {
    return t("update.verifying")
  }
  if (state.total !== undefined) {
    const parts = [
      t("update.downloadProgress", {
        downloaded: formatBytes(state.downloaded),
        total: formatBytes(state.total),
        percent,
      }),
    ]
    if (state.bytesPerSecond !== undefined && state.bytesPerSecond > 0) {
      parts.push(formatSpeed(state.bytesPerSecond))
      if (state.etaSeconds !== undefined && state.etaSeconds > 0) {
        parts.push(formatEta(state.etaSeconds, t))
      }
    }
    return parts.join(" · ")
  }
  if (state.downloaded > 0) {
    return t("update.downloadedBytes", { downloaded: formatBytes(state.downloaded) })
  }
  return null
}

export function UpdateBanner({
  state,
  onDownload,
  onViewRelease,
  onDismiss,
  onHide,
  onCancelDownload,
  onRetry,
  onRequestInstall,
  onSaveAllAndInstall,
  onRelaunch,
  onFocusBlockedTab,
}: UpdateBannerProps) {
  const t = useT()
  const handleHide = onHide ?? onDismiss

  switch (state.kind) {
    case "idle":
      return null
    case "checking":
      return (
        <div className="update-banner">
          <span className="update-banner-spinner" aria-hidden="true" />
          <p className="update-banner-message" role="status">{t("update.checking")}</p>
        </div>
      )
    case "available": {
      const primaryLabel = availableDownloadLabel(
        state.installSupported,
        state.update.cachedBytes,
        t,
      )
      return (
        <div className="update-banner">
          <p className="update-banner-message" role="status">
            {t("update.available", { version: state.update.version })}
          </p>
          {state.cancelled ? (
            <p className="update-banner-progress">{t("update.downloadPaused")}</p>
          ) : null}
          {state.update.notes ? (
            <p className="update-banner-notes">{state.update.notes}</p>
          ) : null}
          <div className="update-banner-actions">
            <button type="button" className="update-banner-primary" onClick={onDownload}>
              {primaryLabel}
            </button>
            {state.installSupported ? (
              <button type="button" className="update-banner-view" onClick={onViewRelease}>
                {t("update.viewRelease")}
              </button>
            ) : null}
            <button type="button" className="update-banner-dismiss" onClick={onDismiss}>
              {t("update.later")}
            </button>
          </div>
        </div>
      )
    }
    case "downloading": {
      const { percent, indeterminate } = computeDownloadProgress(
        state.downloaded,
        state.total,
        state.phase,
      )
      const label = t("update.downloading", { version: state.update.version })
      const detail = downloadDetailText(state, percent, t)
      return (
        <div className="update-banner">
          <p className="update-banner-message" role="status">{label}</p>
          {indeterminate ? (
            <div
              className="update-progress-track is-indeterminate"
              role="progressbar"
              aria-label={label}
            >
              <div className="update-progress-fill" />
            </div>
          ) : (
            <div
              className="update-progress-track"
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={percent}
              aria-label={label}
            >
              <div className="update-progress-fill" style={{ width: `${percent}%` }} />
            </div>
          )}
          {detail ? <p className="update-banner-progress">{detail}</p> : null}
          <div className="update-banner-actions">
            {onCancelDownload ? (
              <button type="button" className="update-banner-dismiss" onClick={onCancelDownload}>
                {t("update.cancelDownload")}
              </button>
            ) : null}
            <button type="button" className="update-banner-dismiss" onClick={handleHide}>
              {t("update.hide")}
            </button>
            <button type="button" className="update-banner-view" onClick={onViewRelease}>
              {t("update.manualDownload")}
            </button>
          </div>
        </div>
      )
    }
    case "downloaded":
      return (
        <div className="update-banner">
          <p className="update-banner-message" role="status">
            {t(state.resolvedAfterBlock ? "update.downloadedResolved" : "update.downloaded", {
              version: state.update.version,
            })}
          </p>
          <div className="update-banner-actions">
            <button type="button" className="update-banner-primary" onClick={onRequestInstall}>
              {t("update.requestInstall")}
            </button>
            <button type="button" className="update-banner-dismiss" onClick={handleHide}>
              {t("update.installLater")}
            </button>
          </div>
        </div>
      )
    case "blocked": {
      const first = state.reasons[0]
      const showSaveAll = Boolean(state.canSaveAll && onSaveAllAndInstall)
      const saveAllLabel = state.saving
        ? t("update.savingAll")
        : t(state.afterInstall ? "update.saveAllAndRestart" : "update.saveAllAndInstall")
      return (
        <div className="update-banner is-warning">
          <p className="update-banner-message" role="status">
            {t(state.afterInstall ? "update.blockedRestart" : "update.blocked", {
              version: state.update.version,
            })}
          </p>
          <ul className="update-banner-blocked-list">
            {state.reasons.map(item => (
              <li key={`${item.tabId}-${item.reason}`}>
                <button
                  type="button"
                  className="update-banner-blocked-item"
                  onClick={() => onFocusBlockedTab(item.tabId)}
                >
                  {t("update.blockedItem", {
                    name: item.displayName,
                    reason: t(BLOCK_REASON_LABEL[item.reason]),
                  })}
                </button>
              </li>
            ))}
          </ul>
          <div className="update-banner-actions">
            {showSaveAll ? (
              <button
                type="button"
                className="update-banner-primary"
                aria-disabled={state.saving || undefined}
                onClick={() => { if (!state.saving) onSaveAllAndInstall?.() }}
              >
                {saveAllLabel}
              </button>
            ) : (
              <button type="button" className="update-banner-primary" onClick={onRequestInstall}>
                {t(state.afterInstall ? "update.restartNow" : "update.tryAgain")}
              </button>
            )}
            {first ? (
              <button
                type="button"
                className="update-banner-view"
                onClick={() => onFocusBlockedTab(first.tabId)}
              >
                {t("update.focusBlocked")}
              </button>
            ) : null}
            <button
              type="button"
              className="update-banner-dismiss"
              onClick={handleHide}
            >
              {t(state.afterInstall ? "update.restartLater" : "update.installLater")}
            </button>
          </div>
        </div>
      )
    }
    case "installing":
      return (
        <div className="update-banner">
          <span className="update-banner-spinner" aria-hidden="true" />
          <p className="update-banner-message" role="status">
            {t("update.installing", { version: state.update.version })}
          </p>
          <div className="update-banner-actions">
            <button type="button" className="update-banner-dismiss" onClick={handleHide}>
              {t("update.hide")}
            </button>
          </div>
        </div>
      )
    case "installed":
      return (
        <div className="update-banner">
          <p className="update-banner-message" role="status">
            {t("update.installed", { version: state.update.version })}
          </p>
          <div className="update-banner-actions">
            {onRelaunch ? (
              <button type="button" className="update-banner-primary" onClick={onRelaunch}>
                {t("update.restartNow")}
              </button>
            ) : null}
            <button type="button" className="update-banner-dismiss" onClick={handleHide}>
              {t("update.restartLater")}
            </button>
          </div>
        </div>
      )
    case "failed": {
      const messageKey = updateFailureMessageKey(state.failure, state.afterInstall)
      const preserveReady = Boolean(
        state.afterInstall || (state.stage === "readiness" && state.retryable),
      )
      const dismissLabel = state.afterInstall
        ? t("update.restartLater")
        : preserveReady
          ? t("update.installLater")
          : t("update.later")
      return (
        <div className="update-banner is-error">
          <p className="update-banner-message" role="status">
            {t(messageKey)}
          </p>
          <div className="update-banner-actions">
            {state.retryable && onRetry ? (
              <button type="button" className="update-banner-primary" onClick={onRetry}>
                {t("update.retry")}
              </button>
            ) : null}
            {RELEASE_LINK_FAILURES.has(state.failure) ? (
              <button type="button" className="update-banner-view" onClick={onViewRelease}>
                {t("update.openRelease")}
              </button>
            ) : null}
            <button
              type="button"
              className="update-banner-dismiss"
              onClick={preserveReady ? handleHide : onDismiss}
            >
              {dismissLabel}
            </button>
          </div>
        </div>
      )
    }
  }
}
