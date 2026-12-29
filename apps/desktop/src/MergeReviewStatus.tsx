import { lazy, useEffect, useMemo, useRef, useState } from "react"
import type { EditorView } from "@codemirror/view"
import { Dialog, LazyDialogBoundary } from "./Dialog"
import { unifiedDiff } from "./documentDiff"
import { useMergeReview, type DocumentStore } from "./documentStore"
import type { MergeReview } from "./externalSync"
import { useT } from "./i18n"

const DocumentDiffPanel = lazy(() =>
  import("./DocumentDiffPanel").then(m => ({ default: m.DocumentDiffPanel })),
)

export function MergeReviewStatus(props: {
  readonly store: DocumentStore
  readonly getActiveView?: () => EditorView | null
}) {
  const t = useT()
  const review = useMergeReview(props.store)
  const [opened, setOpened] = useState<MergeReview | null>(null)
  const pendingFocusViewRef = useRef<EditorView | null>(null)
  const open = review !== null && opened === review
  const hunks = useMemo(
    () => (open && review ? unifiedDiff(review.after, review.before) : null),
    [open, review],
  )

  useEffect(() => {
    if (open || !pendingFocusViewRef.current) return
    const view = pendingFocusViewRef.current
    pendingFocusViewRef.current = null
    view.focus()
    if (typeof requestAnimationFrame === "function") {
      requestAnimationFrame(() => { view.focus() })
    }
  }, [open])

  if (!review) return null

  const close = (): void => {
    setOpened(null)
  }

  const jump = (line: number): void => {
    const view = props.getActiveView?.() ?? null
    if (!view || line < 1 || line > view.state.doc.lines) return
    view.dispatch({
      selection: { anchor: view.state.doc.line(line).from },
      scrollIntoView: true,
    })
    pendingFocusViewRef.current = view
    setOpened(null)
  }

  return (
    <>
      <button
        type="button"
        className="statusbar-merge-review"
        onClick={() => setOpened(review)}
      >
        {t(`mergeReview.${review.kind}`)} {t("mergeReview.view")}
      </button>
      {open && hunks ? (
        <LazyDialogBoundary onClose={close}>
          <Dialog
            isOpen
            onClose={close}
            className="merge-review-modal"
            ariaLabel={t("diff.title")}
          >
            <DocumentDiffPanel
              hunks={hunks}
              deleted={false}
              refreshed={false}
              onJump={jump}
              onClose={close}
            />
          </Dialog>
        </LazyDialogBoundary>
      ) : null}
    </>
  )
}
