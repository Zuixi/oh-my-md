import { lazy } from "react"
import type { MediaInspectTarget } from "@omd/engine"
import { CommandPalette } from "./CommandPalette"
import { LazyDialogBoundary } from "./Dialog"
import type { AppCommand } from "./commands"
import type { DesktopServices } from "./desktopServices"
import type { DocumentOpen, QuickOpenState } from "./documentOpen"
import type { LogStateView } from "./logging"
import { OpeningOverlay } from "./OpeningOverlay"
import { QuickOpenModal } from "./QuickOpenModal"
import type { UserSettings } from "./settings"
import type { UpdateState, UpdateUiStatus } from "./updateCoordinator"
import type { UpdateActions } from "./useAppLifecycleEffects"
import type { SnapshotHistory } from "./useSnapshotHistory"

const AboutDialog = lazy(() =>
  import("./AboutDialog").then(m => ({ default: m.AboutDialog })),
)
const MediaLightbox = lazy(() =>
  import("./MediaLightbox").then(m => ({ default: m.MediaLightbox })),
)
const SettingsModal = lazy(() =>
  import("./SettingsModal").then(m => ({ default: m.SettingsModal })),
)
const VersionHistoryModal = lazy(() =>
  import("./VersionHistoryModal").then(m => ({ default: m.VersionHistoryModal })),
)

/**
 * Modal layer: the opening overlay, command palette, quick open, version
 * history, settings, and about. Kept in one place so `App` describes state
 * transitions rather than dialog markup.
 */
export function AppOverlays(props: {
  readonly services: DesktopServices
  readonly openCoordinator: DocumentOpen
  readonly openingLabel: string | null
  readonly openingProgress: { bytesRead: number; byteLength: number } | null
  readonly paletteOpen: boolean
  readonly commands: AppCommand[]
  readonly onClosePalette: () => void
  readonly quickOpen: QuickOpenState
  readonly folder: string | null
  readonly onChooseRecent: (path: string) => void
  readonly history: SnapshotHistory
  readonly settingsOpen: boolean
  readonly settings: UserSettings
  readonly logState: LogStateView | null
  readonly onSaveSettings: (next: UserSettings) => void
  readonly onCloseSettings: () => void
  readonly onRestartForLogging: () => void
  readonly updateState: UpdateState
  readonly updateStatus: UpdateUiStatus
  readonly updateActions: UpdateActions
  readonly aboutOpen: boolean
  readonly onCloseAbout: () => void
  readonly lightboxTarget: MediaInspectTarget | null
  readonly onCloseLightbox: () => void
}) {
  const { history } = props
  return (
    <>
      {props.openingLabel !== null ? (
        <OpeningOverlay
          label={props.openingLabel}
          progress={props.openingProgress}
          onCancel={props.openCoordinator.cancelOpening}
        />
      ) : null}
      {props.paletteOpen ? (
        <CommandPalette commands={props.commands} onClose={props.onClosePalette} />
      ) : null}
      {props.quickOpen.open ? (
        <QuickOpenModal
          files={props.quickOpen.files}
          folder={props.folder}
          truncated={props.quickOpen.truncated}
          loading={props.quickOpen.loading}
          onChoose={props.onChooseRecent}
          onClose={props.openCoordinator.closeQuickOpen}
        />
      ) : null}
      {history.state.open ? (
        <LazyDialogBoundary onClose={history.close}>
          <VersionHistoryModal
            path={history.state.path}
            entries={history.state.entries}
            loading={history.state.loading}
            onRestore={history.restoreCopy}
            onRestoreInPlace={history.restoreInPlace}
            onClear={history.clear}
            onClose={history.close}
          />
        </LazyDialogBoundary>
      ) : null}
      {props.settingsOpen ? (
        <LazyDialogBoundary onClose={props.onCloseSettings}>
          <SettingsModal
            isOpen={props.settingsOpen}
            settings={props.settings}
            onSave={props.onSaveSettings}
            onClose={props.onCloseSettings}
            listSystemFonts={props.services.listSystemFonts}
            logState={props.logState}
            openUrl={url => { void props.services.openExternal?.(url) }}
            onRestartToApplyLogging={props.onRestartForLogging}
            getAppVersion={props.services.appVersion}
            updateState={props.updateState}
            updateStatus={props.updateStatus}
            updateActions={props.updateActions}
          />
        </LazyDialogBoundary>
      ) : null}
      {props.aboutOpen ? (
        <LazyDialogBoundary onClose={props.onCloseAbout}>
          <AboutDialog
            isOpen={props.aboutOpen}
            services={props.services}
            onClose={props.onCloseAbout}
          />
        </LazyDialogBoundary>
      ) : null}
      {props.lightboxTarget !== null ? (
        <LazyDialogBoundary onClose={props.onCloseLightbox}>
          <MediaLightbox target={props.lightboxTarget} onClose={props.onCloseLightbox} />
        </LazyDialogBoundary>
      ) : null}
    </>
  )
}
