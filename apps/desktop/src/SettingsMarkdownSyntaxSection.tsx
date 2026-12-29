import { useT } from "./i18n"
import { SettingsRow, SettingsSwitch } from "./SettingsControls"
import type { UserSettings } from "./settings"

export interface SettingsMarkdownSyntaxSectionProps {
  readonly settings: UserSettings
  readonly onUpdate: (partial: Partial<UserSettings>) => void
}

export function SettingsMarkdownSyntaxSection({
  settings,
  onUpdate,
}: SettingsMarkdownSyntaxSectionProps) {
  const t = useT()

  return (
    <>
      <h4 className="settings-subheading">{t("settings.editor.group.markdownSyntax")}</h4>
      <div className="settings-card">
        <SettingsRow
          htmlFor="setting-syntax-subscript"
          label={t("settings.label.syntaxSubscript")}
          note={t("settings.note.syntaxSubscript")}
          control={(
            <SettingsSwitch
              id="setting-syntax-subscript"
              checked={settings.markdownSyntax.subscript}
              onChange={subscript => onUpdate({
                markdownSyntax: { ...settings.markdownSyntax, subscript },
              })}
            />
          )}
        />

        <SettingsRow
          htmlFor="setting-syntax-superscript"
          label={t("settings.label.syntaxSuperscript")}
          note={t("settings.note.syntaxSuperscript")}
          control={(
            <SettingsSwitch
              id="setting-syntax-superscript"
              checked={settings.markdownSyntax.superscript}
              onChange={superscript => onUpdate({
                markdownSyntax: { ...settings.markdownSyntax, superscript },
              })}
            />
          )}
        />
      </div>
    </>
  )
}
