import { useEffect, useState } from "react"
import { getLocale, useT } from "./i18n"
import type { UserSettings } from "./settings"
import { SettingsRow, SettingsSwitch } from "./SettingsControls"
import type { UpdateState, UpdateUiStatus } from "./updateCoordinator"
import { projectSettingsUpdateRow } from "./updatePresentation"
import type { UpdateActions } from "./useAppLifecycleEffects"

export interface SettingsUpdatesSectionProps {
  readonly settings: UserSettings
  readonly onUpdate: (partial: Partial<UserSettings>) => void
  readonly getAppVersion?: () => Promise<string>
  readonly updateState?: UpdateState
  readonly updateStatus?: UpdateUiStatus
  readonly updateActions?: UpdateActions
  readonly onCheckForUpdates?: () => void
  readonly onCloseModal?: () => void
}

function formatLastChecked(timestampMs: number | null, neverLabel: string): string {
  if (timestampMs === null) return neverLabel
  try {
    const locale = getLocale() === "zh" ? "zh-CN" : "en"
    return new Intl.DateTimeFormat(locale, {
      dateStyle: "medium",
      timeStyle: "short",
    }).format(new Date(timestampMs))
  } catch {
    return new Date(timestampMs).toLocaleString()
  }
}

export function SettingsUpdatesSection(props: SettingsUpdatesSectionProps) {
  const {
    settings,
    onUpdate,
    getAppVersion,
    updateState,
    updateStatus,
    updateActions,
    onCheckForUpdates,
    onCloseModal,
  } = props
  const t = useT()
  const [version, setVersion] = useState<string | null>(null)

  useEffect(() => {
    if (!getAppVersion) return
    let active = true
    void getAppVersion().then(
      value => { if (active) setVersion(value) },
      () => { if (active) setVersion(null) },
    )
    return () => { active = false }
  }, [getAppVersion])

  const lastChecked = formatLastChecked(
    updateStatus?.lastCheckedAtMs ?? null,
    t("settings.updates.neverChecked"),
  )
  const action = projectSettingsUpdateRow({
    state: updateState,
    status: updateStatus,
    lastChecked,
    actions: updateActions,
    onCheckForUpdates,
    onCloseModal,
    t,
  })

  return (
    <>
      <h4 className="settings-subheading">{t("settings.section.updates")}</h4>
      <div className="settings-card">
        <SettingsRow
          label={t("settings.updates.currentVersion")}
          control={(
            <span className="settings-value-text">
              {version ? `v${version}` : "—"}
            </span>
          )}
        />
        <SettingsRow
          htmlFor="setting-auto-check-updates"
          label={t("settings.updates.autoCheck")}
          note={t("settings.updates.autoCheckNote")}
          control={(
            <SettingsSwitch
              id="setting-auto-check-updates"
              checked={settings.autoCheckUpdates}
              onChange={autoCheckUpdates => onUpdate({ autoCheckUpdates })}
            />
          )}
        />
        <SettingsRow
          label={t("settings.updates.lastChecked")}
          note={action.note}
          control={(
            <button
              type="button"
              className="settings-btn settings-btn-secondary"
              disabled={action.disabled}
              onClick={action.onClick}
            >
              {action.label}
            </button>
          )}
        />
      </div>
    </>
  )
}
