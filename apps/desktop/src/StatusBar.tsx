import { ChevronRight, Settings } from "lucide-react"
import type { ReactNode } from "react"
import { useT, type Translator } from "./i18n"
import { useEditorStatus, type EditorStatusStore } from "./editorStatusStore"
import { shortcutFor } from "./shortcuts"
import type { UpdateState } from "./updateCoordinator"
import { projectStatusBarPill } from "./updatePresentation"
import { baseName, comparablePath, pathWithinDir, relativeToDir } from "./workspace"

export type SaveStatus = "idle" | "saving" | "save failed" | "conflict"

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
  if (!onReveal) return null
  const pill = projectStatusBarPill(updateState, bannerHidden, t)
  if (!pill) return null
  return (
    <button
      type="button"
      className={pill.accent ? "statusbar-update-pill is-ready" : "statusbar-update-pill"}
      onClick={onReveal}
      title={t("statusbar.update.showDetails")}
    >
      {pill.indicator === "spinner" ? (
        <span className="statusbar-update-spinner" aria-hidden="true" />
      ) : pill.indicator === "progress" ? (
        <span className="statusbar-update-mini-track" aria-hidden="true">
          <span className="statusbar-update-mini-fill" style={{ width: `${pill.percent ?? 0}%` }} />
        </span>
      ) : (
        <span className="statusbar-update-dot" aria-hidden="true" />
      )}
      <span>{pill.label}</span>
    </button>
  )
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
  mergeReview?: ReactNode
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
        {props.mergeReview}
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
