import { useT, type Translator } from "./i18n"
import { isWindows } from "./platform"
import type { UpdateFailureKind, UpdateState } from "./updateCoordinator"
import type { UpdateBlockReason } from "./updateRestartReadiness"

/**
 * Non-modal state banner for the automatic-update flow (spec §11). Renders a
 * projection of `UpdateState`; the coordinator owns the state machine and the
 * raw handle, this component only maps state to plain text and actions.
 *
 * Release notes are remote plain text and are deliberately rendered as text
 * (React-evaluated), never through `dangerouslySetInnerHTML`.
 */
export interface UpdateBannerProps {
  readonly state: UpdateState
  /** `available` -> start/resume the explicit download (or open manual download). */
  readonly onDownload: () => void
  /** Open the official immutable GitHub Release page. */
  readonly onViewRelease: () => void
  /** Dismiss the banner back to idle. */
  readonly onDismiss: () => void
  /** Collapse an active download/downloaded/installing banner into the StatusBar pill. */
  readonly onHide?: () => void
  /** Cancel an active download while preserving partial bytes on disk. */
  readonly onCancelDownload?: () => void
  /** Retry a retryable failure from its failed stage. */
  readonly onRetry?: () => void
  /** `downloaded`/`blocked` -> flush, re-check readiness, then enter the final confirmation. */
  readonly onRequestInstall: () => void
  /** `readyToInstall` final confirmation -> actually invoke the installer. */
  readonly onInstall: () => void
  /** `installed` -> retry relaunching the app after install succeeded. */
  readonly onRelaunch?: () => void
  /** `blocked` -> activate a problem document. */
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

/** Failures where the official Release page is a safe manual recovery path. */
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

function clampPercent(downloaded: number, total: number): number {
  if (total <= 0) return 0
  return Math.min(100, Math.max(0, Math.round((downloaded / total) * 100)))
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
  onInstall,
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
      const canResume = state.installSupported && (state.update.cachedBytes ?? 0) > 0
      const primaryLabel = state.installSupported
        ? t(canResume ? "update.resumeDownload" : "update.download")
        : t(isWindows() ? "update.downloadInstaller" : "update.downloadFromRelease")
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
      const hasTotal = state.total !== undefined && state.total > 0
      const percent = hasTotal ? clampPercent(state.downloaded, state.total!) : 0
      const indeterminate = !hasTotal || state.phase === "connecting" || state.phase === "verifying"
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
            {t("update.downloaded", { version: state.update.version })}
          </p>
          <div className="update-banner-actions">
            <button type="button" className="update-banner-primary" onClick={onRequestInstall}>
              {t("update.requestInstall")}
            </button>
            <button type="button" className="update-banner-dismiss" onClick={handleHide}>
              {t("update.later")}
            </button>
          </div>
        </div>
      )
    case "blocked": {
      const first = state.reasons[0]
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
            <button type="button" className="update-banner-primary" onClick={onRequestInstall}>
              {t("update.tryAgain")}
            </button>
            <button
              type="button"
              className="update-banner-view"
              onClick={() => { if (first) onFocusBlockedTab(first.tabId) }}
            >
              {t("update.focusBlocked")}
            </button>
            <button
              type="button"
              className="update-banner-dismiss"
              onClick={state.afterInstall ? handleHide : onDismiss}
            >
              {t(state.afterInstall ? "update.restartLater" : "update.later")}
            </button>
          </div>
        </div>
      )
    }
    case "readyToInstall":
      return (
        <div className="update-banner">
          <p className="update-banner-message" role="status">
            {t("update.readyToInstall")}
          </p>
          <div className="update-banner-actions">
            <button type="button" className="update-banner-primary" onClick={onInstall}>
              {t("update.confirmInstall")}
            </button>
            <button type="button" className="update-banner-dismiss" onClick={onDismiss}>
              {t("update.later")}
            </button>
          </div>
        </div>
      )
    case "installing":
      return (
        <div className="update-banner">
          <span className="update-banner-spinner" aria-hidden="true" />
          <p className="update-banner-message" role="status">
            {t("update.installing", { version: state.update.version })}
          </p>
          <div className="update-banner-actions">
            {/* The app quits/relaunches on success; on Windows install may not
                resolve at all, so hiding is tolerated but never cancels. */}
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
      const messageKey = state.failure === "flushTimeout" && state.afterInstall
        ? "update.failure.restartFlushTimeout"
        : `update.failure.${state.failure}`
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
              onClick={state.afterInstall ? handleHide : onDismiss}
            >
              {t(state.afterInstall ? "update.restartLater" : "update.later")}
            </button>
          </div>
        </div>
      )
    }
  }
}
