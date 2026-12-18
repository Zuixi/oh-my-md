import { ChevronRight, Settings } from "lucide-react"
import { useT, type Translator } from "./i18n"
import { useEditorStatus, type EditorStatusStore } from "./editorStatusStore"
import { shortcutFor } from "./shortcuts"
import type { UpdateState } from "./updateCoordinator"
import { baseName, comparablePath, pathWithinDir, relativeToDir } from "./workspace"

export type SaveStatus = "idle" | "saving" | "save failed" | "conflict"

/** `idle` renders nothing (the caller filters it), so it has no label key. */
type VisibleSaveStatus = Exclude<SaveStatus, "idle">

function saveStatusDisplay(status: VisibleSaveStatus, t: (key: string) => string): string {
  switch (status) {
    case "saving": return t("statusbar.status.saving")
    case "save failed": return t("statusbar.status.saveFailed")
    case "conflict": return t("statusbar.status.conflict")
  }
}

function buildBreadcrumb(workspace: string | null | undefined, filePath: string | null | undefined): string[] {
  if (!filePath) return []
  // relativeToDir yields forward-slash segments only on Windows; a POSIX file
  // name may contain a literal backslash, which must not become a segment.
  if (workspace && pathWithinDir(filePath, workspace)) {
    return relativeToDir(filePath, workspace).split("/")
  }
  return [baseName(filePath)]
}

function renderUpdatePill(
  updateState: UpdateState | undefined,
  bannerHidden: boolean | undefined,
  onReveal: (() => void) | undefined,
  t: Translator,
) {
  if (!bannerHidden || !updateState || !onReveal) return null
  if (updateState.kind === "downloading") {
    const hasTotal = updateState.total !== undefined && updateState.total > 0
    const indeterminate = !hasTotal || updateState.phase === "connecting" || updateState.phase === "verifying"
    const percent = hasTotal
      ? Math.min(100, Math.max(0, Math.round((updateState.downloaded / updateState.total!) * 100)))
      : 0
    return (
      <button
        type="button"
        className="statusbar-update-pill"
        onClick={onReveal}
        title={t("statusbar.update.showDetails")}
      >
        {indeterminate ? (
          <span className="statusbar-update-spinner" aria-hidden="true" />
        ) : (
          <span className="statusbar-update-mini-track" aria-hidden="true">
            <span className="statusbar-update-mini-fill" style={{ width: `${percent}%` }} />
          </span>
        )}
        <span>
          {indeterminate
            ? t("statusbar.update.downloading")
            : t("statusbar.update.downloadingPercent", { percent })}
        </span>
      </button>
    )
  }
  if (updateState.kind === "downloaded") {
    return (
      <button
        type="button"
        className="statusbar-update-pill is-ready"
        onClick={onReveal}
        title={t("statusbar.update.showDetails")}
      >
        <span className="statusbar-update-dot" aria-hidden="true" />
        <span>{t("statusbar.update.ready", { version: updateState.update.version })}</span>
      </button>
    )
  }
  if (updateState.kind === "installing") {
    return (
      <button
        type="button"
        className="statusbar-update-pill"
        onClick={onReveal}
        title={t("statusbar.update.showDetails")}
      >
        <span className="statusbar-update-spinner" aria-hidden="true" />
        <span>{t("statusbar.update.installing")}</span>
      </button>
    )
  }
  if (
    updateState.kind === "installed"
    || (updateState.kind === "blocked" && updateState.afterInstall)
    || (updateState.kind === "failed" && updateState.afterInstall)
  ) {
    const label = updateState.kind === "failed"
      ? t("update.restartNow")
      : t("statusbar.update.installed", { version: updateState.update.version })
    return (
      <button
        type="button"
        className="statusbar-update-pill is-ready"
        onClick={onReveal}
        title={t("statusbar.update.showDetails")}
      >
        <span className="statusbar-update-dot" aria-hidden="true" />
        <span>{label}</span>
      </button>
    )
  }
  return null
}

function CursorModeIndicator(props: { statusStore: EditorStatusStore }) {
  const { cursor, mode } = useEditorStatus(props.statusStore)
  return (
    <>
      <span>{cursor}</span>
      <span>{mode}</span>
    </>
  )
}

export function StatusBar(props: {
  statusStore: EditorStatusStore
  /** null = stats are suppressed (safe mode) or pending initial index. */
  stats: { words: number; chars: number } | null
  statsPending?: boolean
  normalizationReviewRequired: boolean
  saveStatus: SaveStatus
  onRequestStats?: () => void
  workspace?: string | null
  filePath?: string | null
  onOpenSettings?: () => void
  onRevealPath?: (path: string) => void
  updateState?: UpdateState
  updateBannerHidden?: boolean
  onRevealUpdateBanner?: () => void
}) {
  const t = useT()
  const trimmedWorkspace = props.workspace
    ? comparablePath(props.workspace).replace(/\/+$/, "")
    : ""
  const workspaceName = props.workspace
    ? (trimmedWorkspace && !/^[A-Za-z]:$/.test(trimmedWorkspace)
        ? baseName(trimmedWorkspace)
        : t("topbar.workspaceFallback"))
    : null
  const breadcrumb = buildBreadcrumb(props.workspace, props.filePath)
  const showBreadcrumb = breadcrumb.length > 0 && Boolean(workspaceName)

  const breadcrumbContent = showBreadcrumb ? (
    <>
      <span className="statusbar-workspace">{workspaceName}</span>
      {breadcrumb.map((segment, i) => (
        <span key={i} className="statusbar-segment">
          <ChevronRight size={11} className="statusbar-separator" aria-hidden="true" />
          <span className="statusbar-dir">{segment}</span>
        </span>
      ))}
    </>
  ) : null

  return (
    <div className="statusbar">
      <div className="statusbar-left">
        {props.onOpenSettings ? (
          <button
            type="button"
            className="statusbar-action-btn"
            onClick={props.onOpenSettings}
            aria-label={t("topbar.aria.preferences")}
            title={t("topbar.title.preferences", { shortcut: shortcutFor("preferences") ?? "" })}
          >
            <Settings size={14} aria-hidden="true" />
          </button>
        ) : null}
        {props.onOpenSettings && showBreadcrumb ? (
          <span className="statusbar-divider" aria-hidden="true" />
        ) : null}
        {showBreadcrumb ? (
          props.onRevealPath && props.filePath ? (
            <button
              type="button"
              className="statusbar-breadcrumb statusbar-breadcrumb-interactive"
              title={props.filePath}
              onClick={() => props.onRevealPath?.(props.filePath!)}
            >
              {breadcrumbContent}
            </button>
          ) : (
            <div className="statusbar-breadcrumb" title={props.filePath ?? undefined}>
              {breadcrumbContent}
            </div>
          )
        ) : null}
      </div>

      <div className="statusbar-right">
        {renderUpdatePill(props.updateState, props.updateBannerHidden, props.onRevealUpdateBanner, t)}
        {props.normalizationReviewRequired
          ? <span className="statusbar-review">{t("statusbar.reviewRequired")}</span>
          : null}
        {props.saveStatus !== "idle"
          ? <span className="statusbar-save-status">{saveStatusDisplay(props.saveStatus, t)}</span>
          : null}
        {props.stats
          ? <span>{t("statusbar.wordsChars", { words: props.stats.words, chars: props.stats.chars })}</span>
          : props.onRequestStats
            ? <button type="button" className="statusbar-count" onClick={props.onRequestStats}>
                {t("statusbar.countWords")}
              </button>
            : props.statsPending
              ? <span aria-hidden="true">—</span>
              : null}
        <CursorModeIndicator statusStore={props.statusStore} />
      </div>
    </div>
  )
}
