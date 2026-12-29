import type { Translator } from "./i18n"
import { isWindows } from "./platform"
import type { UpdateFailureKind, UpdateState, UpdateUiStatus } from "./updateCoordinator"
import { computeDownloadProgress } from "./updateProgress"
import type { UpdateActions } from "./useAppLifecycleEffects"

export interface StatusBarUpdatePill {
  readonly indicator: "dot" | "spinner" | "progress"
  readonly label: string
  readonly percent?: number
  readonly accent?: boolean
}

export interface SettingsUpdateActionRow {
  readonly note: string
  readonly label: string
  readonly disabled: boolean
  readonly onClick?: () => void
}

export function updateFailureMessageKey(
  failure: UpdateFailureKind,
  afterInstall?: boolean,
): string {
  if (failure === "flushTimeout" && afterInstall) {
    return "update.failure.restartFlushTimeout"
  }
  return `update.failure.${failure}`
}

export function availableDownloadLabel(
  installSupported: boolean,
  cachedBytes: number | undefined,
  t: Translator,
): string {
  if (!installSupported) {
    return t(isWindows() ? "update.downloadInstaller" : "update.downloadFromRelease")
  }
  return t((cachedBytes ?? 0) > 0 ? "update.resumeDownload" : "update.download")
}

export function projectStatusBarPill(
  state: UpdateState | undefined,
  bannerHidden: boolean | undefined,
  t: Translator,
): StatusBarUpdatePill | null {
  if (!bannerHidden || !state) return null
  switch (state.kind) {
    case "idle":
    case "checking":
      return null
    case "available":
      return {
        indicator: "dot",
        label: t("statusbar.update.available", { version: state.update.version }),
        accent: true,
      }
    case "downloading": {
      const { percent, indeterminate } = computeDownloadProgress(
        state.downloaded,
        state.total,
        state.phase,
      )
      return indeterminate
        ? { indicator: "spinner", label: t("statusbar.update.downloading") }
        : {
            indicator: "progress",
            percent,
            label: t("statusbar.update.downloadingPercent", { percent }),
          }
    }
    case "downloaded":
      return {
        indicator: "dot",
        label: t("statusbar.update.ready", { version: state.update.version }),
        accent: true,
      }
    case "blocked":
      if (state.saving) {
        return { indicator: "spinner", label: t("update.savingAll") }
      }
      return {
        indicator: "dot",
        label: t(
          state.afterInstall ? "statusbar.update.saveToRestart" : "statusbar.update.saveToUpdate",
          { version: state.update.version },
        ),
        accent: true,
      }
    case "installing":
      return { indicator: "spinner", label: t("statusbar.update.installing") }
    case "installed":
      return {
        indicator: "dot",
        label: t("statusbar.update.installed", { version: state.update.version }),
        accent: true,
      }
    case "failed":
      if (state.afterInstall || (state.stage === "readiness" && state.retryable)) {
        return {
          indicator: "dot",
          label: t("statusbar.update.attention"),
          accent: true,
        }
      }
      return null
  }
}

export function projectSettingsUpdateRow(input: {
  readonly state?: UpdateState
  readonly status?: UpdateUiStatus
  readonly lastChecked: string
  readonly actions?: UpdateActions
  readonly onCheckForUpdates?: () => void
  readonly onCloseModal?: () => void
  readonly t: Translator
}): SettingsUpdateActionRow {
  const { state, status, lastChecked, actions, onCheckForUpdates, onCloseModal, t } = input
  const checking = status?.checking ?? false
  const busy = status?.busy ?? false
  const checkHandler = actions?.check ?? onCheckForUpdates

  if (!state || state.kind === "idle" || state.kind === "checking") {
    return {
      note: lastChecked,
      label: t(checking ? "settings.updates.checking" : "settings.updates.checkNow"),
      disabled: checking || busy || !checkHandler,
      onClick: checkHandler,
    }
  }

  switch (state.kind) {
    case "available":
      return {
        note: t("settings.updates.availableNote", { version: state.update.version }),
        label: availableDownloadLabel(state.installSupported, state.update.cachedBytes, t),
        disabled: busy || !actions,
        onClick: actions
          ? () => {
              actions.revealBanner()
              actions.download()
            }
          : undefined,
      }
    case "downloading": {
      const { percent, indeterminate } = computeDownloadProgress(
        state.downloaded,
        state.total,
        state.phase,
      )
      const note = state.phase === "verifying"
        ? t("update.verifying")
        : state.phase === "connecting"
          ? t("update.connecting")
          : indeterminate
            ? t("settings.updates.downloadingNote", { version: state.update.version })
            : t("settings.updates.downloadingPercentNote", {
                version: state.update.version,
                percent,
              })
      return {
        note,
        label: t("update.cancelDownload"),
        disabled: !actions,
        onClick: actions?.cancelDownload,
      }
    }
    case "downloaded":
      return {
        note: t("settings.updates.readyNote", { version: state.update.version }),
        label: t("update.requestInstall"),
        disabled: busy || !actions,
        onClick: actions
          ? () => {
              onCloseModal?.()
              actions.revealBanner()
              actions.requestInstall()
            }
          : undefined,
      }
    case "blocked":
      if (state.saving) {
        return {
          note: t("settings.updates.savingNote", { version: state.update.version }),
          label: t("update.savingAll"),
          disabled: true,
        }
      }
      return {
        note: t(
          state.afterInstall ? "settings.updates.blockedRestartNote" : "settings.updates.blockedNote",
          { version: state.update.version },
        ),
        label: t("settings.updates.viewBlocked"),
        disabled: !actions,
        onClick: actions
          ? () => {
              onCloseModal?.()
              actions.revealBanner()
            }
          : undefined,
      }
    case "installing":
      return {
        note: t("settings.updates.installingNote", { version: state.update.version }),
        label: t("settings.updates.installingAction"),
        disabled: true,
      }
    case "installed":
      return {
        note: t("settings.updates.installedNote", { version: state.update.version }),
        label: t("update.restartNow"),
        disabled: busy || !actions,
        onClick: actions
          ? () => {
              onCloseModal?.()
              actions.revealBanner()
              actions.relaunch()
            }
          : undefined,
      }
    case "failed": {
      const note = t(updateFailureMessageKey(state.failure, state.afterInstall))
      if (state.retryable && actions) {
        const needsCanvas = Boolean(state.afterInstall || state.stage === "readiness")
        return {
          note,
          label: t("update.retry"),
          disabled: busy,
          onClick: () => {
            if (needsCanvas) onCloseModal?.()
            actions.revealBanner()
            actions.retry()
          },
        }
      }
      if (state.afterInstall && actions) {
        return {
          note,
          label: t("settings.updates.viewDetails"),
          disabled: false,
          onClick: () => {
            onCloseModal?.()
            actions.revealBanner()
          },
        }
      }
      return {
        note,
        label: t("settings.updates.checkNow"),
        disabled: checking || busy || !checkHandler,
        onClick: checkHandler,
      }
    }
  }
}
