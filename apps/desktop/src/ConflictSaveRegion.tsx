import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react"
import type { EditorView } from "@codemirror/view"
import {
  CONFLICT_ACTION_LABELS,
  conflictBannerModel,
  type ConflictActionId,
  type TopBannerKind,
} from "./documentSaveCoordinator"
import { diskSnapshotFromDivergence } from "./conflictActions"
import { unifiedDiff } from "./documentDiff"
import type { DocumentErrorCode } from "./desktopServices"
import type { DocumentSaveState } from "./documentSaveState"
import { SaveConflictBanner } from "./SaveConflictBanner"
import { useT } from "./i18n"

const DocumentDiffPanel = lazy(() =>
  import("./DocumentDiffPanel").then(m => ({ default: m.DocumentDiffPanel })),
)

export const DIFF_RECOMPUTE_MS = 150

export interface ConflictSaveRegionProps {
  readonly bannerKind: TopBannerKind | null
  readonly activeTabId: number
  readonly activeSaveState: DocumentSaveState
  readonly saveErrorCode?: DocumentErrorCode
  /** Static snapshot; ignored when `getLocalContents` is provided. */
  readonly localContents: string
  /**
   * Live reader for the tab's text. The shell no longer re-renders per
   * materialized keystroke, so an open diff reads this on store updates.
   */
  readonly getLocalContents?: () => string
  /** Event-driven document store subscription (active only while diff is open). */
  readonly subscribeDoc?: (listener: () => void) => () => void
  readonly diffOpenTabId: number | null
  readonly diffRefreshed: boolean
  readonly conflictFocusToken: number
  readonly activeView: EditorView | null
  /** Live active-view reader so post-revive/lazy-load jumps never read a stale render prop. */
  readonly getActiveView?: () => EditorView | null
  readonly onConflictAction: (action: ConflictActionId) => void
  readonly onDiffClose: () => void
  readonly onDiskFingerprintChange: (fingerprint: string) => void
}

export function ConflictSaveRegion(props: ConflictSaveRegionProps) {
  const t = useT()
  const conflictModel = conflictBannerModel(props.activeSaveState, props.saveErrorCode)
  const showBanner = (props.bannerKind === "conflict" || props.bannerKind === "saveFailed")
    && conflictModel !== null

  // Keep inline getter/text props in refs so unrelated App renders never tear
  // down and re-arm the diff subscription or debounce timer.
  const getLocalContentsRef = useRef(props.getLocalContents)
  getLocalContentsRef.current = props.getLocalContents
  const localContentsRef = useRef(props.localContents)
  localContentsRef.current = props.localContents
  const getActiveViewRef = useRef(props.getActiveView)
  getActiveViewRef.current = props.getActiveView
  const activeViewRef = useRef(props.activeView)
  activeViewRef.current = props.activeView

  const readLocal = useCallback(
    () => getLocalContentsRef.current?.() ?? localContentsRef.current,
    [],
  )
  const [debouncedLocal, setDebouncedLocal] = useState(readLocal)
  const diffOpen = props.diffOpenTabId === props.activeTabId
  const hasLiveReader = Boolean(props.getLocalContents)
  const disk = diskSnapshotFromDivergence(props.activeSaveState.divergence)
  const prevFingerprintRef = useRef<string | null>(null)

  useEffect(() => {
    if (!diffOpen) return
    setDebouncedLocal(readLocal())
  }, [diffOpen, props.diffOpenTabId, props.activeTabId, readLocal])

  useEffect(() => {
    if (!diffOpen) return
    if (props.subscribeDoc) {
      let timer: number | null = null
      const unsubscribe = props.subscribeDoc(() => {
        if (timer !== null) window.clearTimeout(timer)
        timer = window.setTimeout(() => {
          timer = null
          setDebouncedLocal(readLocal())
        }, DIFF_RECOMPUTE_MS)
      })
      return () => {
        if (timer !== null) window.clearTimeout(timer)
        unsubscribe()
      }
    }
    const timer = window.setTimeout(() => setDebouncedLocal(readLocal()), DIFF_RECOMPUTE_MS)
    if (!hasLiveReader) return () => window.clearTimeout(timer)
    const interval = window.setInterval(() => setDebouncedLocal(readLocal()), DIFF_RECOMPUTE_MS)
    return () => {
      window.clearTimeout(timer)
      window.clearInterval(interval)
    }
  }, [diffOpen, props.subscribeDoc, hasLiveReader, props.localContents, readLocal])

  useEffect(() => {
    if (!diffOpen || !disk) {
      prevFingerprintRef.current = null
      return
    }
    const fingerprint = disk.version.fingerprint
    if (prevFingerprintRef.current !== null && prevFingerprintRef.current !== fingerprint) {
      props.onDiskFingerprintChange(fingerprint)
    }
    prevFingerprintRef.current = fingerprint
  }, [disk?.version.fingerprint, diffOpen, props.onDiskFingerprintChange])

  const diskContents = disk?.contents ?? null
  const diffHunks = useMemo(
    () => (diffOpen && diskContents !== null ? unifiedDiff(debouncedLocal, diskContents) : null),
    [diffOpen, debouncedLocal, diskContents],
  )

  const diffPanel = diffOpen && diffHunks !== null ? (
    <Suspense fallback={null}>
      <DocumentDiffPanel
        hunks={diffHunks}
        deleted={false}
        refreshed={props.diffRefreshed}
        onJump={line => {
          const view = getActiveViewRef.current ? getActiveViewRef.current() : activeViewRef.current
          if (!view) return
          try {
            const lineInfo = view.state.doc.line(line)
            view.dispatch({ selection: { anchor: lineInfo.from } })
            view.focus()
          } catch {
            /* mock views */
          }
        }}
        onClose={props.onDiffClose}
      />
    </Suspense>
  ) : null

  if (!showBanner && !diffPanel) return null

  const bannerText = showBanner && conflictModel
    ? (props.bannerKind === "saveFailed" ? conflictModel.messageKey : t(conflictModel.messageKey))
    : ""

  return (
    <>
      {showBanner && conflictModel ? (
        <SaveConflictBanner
          message={bannerText}
          actions={conflictModel.actions.map(id => ({
            id,
            label: t(CONFLICT_ACTION_LABELS[id]),
          }))}
          busy={props.activeSaveState.lifecycle.kind === "saving"}
          focusToken={props.conflictFocusToken}
          onSelect={props.onConflictAction}
        />
      ) : null}
      {diffPanel}
    </>
  )
}