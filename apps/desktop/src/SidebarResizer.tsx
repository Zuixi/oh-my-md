import { useEffect, useRef, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from "react"
import { SIDEBAR_KEYBOARD_STEP, SIDEBAR_MIN_WIDTH } from "./constants"
import { clampSidebarWidth } from "./sidebarResize"
import { useT } from "./i18n"

/** Applied to <body> while dragging so text selection never fights the pointer
 *  and the col-resize cursor follows outside the handle (see styles.css). */
const BODY_RESIZING_CLASS = "omd-resizing-sidebar"
const PRIMARY_SIDEBAR_ID = "primary-sidebar"
const SIDEBAR_WIDTH_CSS_VAR = "--omd-sidebar-width"

interface DragState {
  pointerId: number
  startX: number
  startWidth: number
  lastWidth: number
  rafId: number | null
}

function applySidebarWidth(px: number, sash: HTMLElement | null): void {
  const sidebar = document.getElementById(PRIMARY_SIDEBAR_ID)
  if (sidebar) {
    sidebar.style.setProperty(SIDEBAR_WIDTH_CSS_VAR, `${px}px`)
  }
  sash?.setAttribute("aria-valuenow", String(Math.round(px)))
}

function cancelPendingFrame(drag: DragState | null): void {
  if (!drag || drag.rafId === null) return
  window.cancelAnimationFrame(drag.rafId)
  drag.rafId = null
}

/**
 * Vertical sash on the file sidebar's edge: drag to resize (pointer-captured),
 * double-click to restore the default width, arrows to resize from the
 * keyboard. Mounted as a flex sibling of the sidebar so it never scrolls with
 * the tree; rendered only while the sidebar is visible.
 */
export function SidebarResizer(props: {
  width: number
  onResize: (px: number) => void
  onCommit: (px: number) => void
  onReset: () => void
}) {
  const dragRef = useRef<DragState | null>(null)
  const sashRef = useRef<HTMLDivElement | null>(null)
  const t = useT()

  // Collapsing the sidebar (⌘\) unmounts the sash mid-drag; cancel any queued
  // frame, clear the body class, and restore the pre-drag width so
  // `#primary-sidebar`'s inline CSS variable stays in sync with React state.
  useEffect(() => () => {
    const drag = dragRef.current
    cancelPendingFrame(drag)
    dragRef.current = null
    document.body.classList.remove(BODY_RESIZING_CLASS)
    if (drag) applySidebarWidth(drag.startWidth, null)
  }, [])

  function handlePointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    const target = event.currentTarget
    if (typeof target.setPointerCapture === "function") {
      try {
        target.setPointerCapture(event.pointerId)
      } catch { /* capture is best-effort; drag still works over the handle */ }
    }
    cancelPendingFrame(dragRef.current)
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startWidth: props.width,
      lastWidth: props.width,
      rafId: null,
    }
    document.body.classList.add(BODY_RESIZING_CLASS)
  }

  function handlePointerMove(event: ReactPointerEvent<HTMLDivElement>) {
    const drag = dragRef.current
    if (!drag || drag.pointerId !== event.pointerId) return
    drag.lastWidth = clampSidebarWidth(drag.startWidth + event.clientX - drag.startX, window.innerWidth)
    if (drag.rafId !== null) return
    drag.rafId = window.requestAnimationFrame(() => {
      drag.rafId = null
      if (dragRef.current !== drag) return
      applySidebarWidth(drag.lastWidth, sashRef.current)
    })
  }

  function endDrag(event: ReactPointerEvent<HTMLDivElement>) {
    const drag = dragRef.current
    if (!drag || drag.pointerId !== event.pointerId) return
    cancelPendingFrame(drag)
    dragRef.current = null
    document.body.classList.remove(BODY_RESIZING_CLASS)
    const target = event.currentTarget
    if (typeof target.releasePointerCapture === "function") {
      try {
        target.releasePointerCapture(event.pointerId)
      } catch { /* already released by the browser */ }
    }
    applySidebarWidth(drag.lastWidth, sashRef.current)
    props.onCommit(drag.lastWidth)
  }

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return
    event.preventDefault()
    const delta = event.key === "ArrowLeft" ? -SIDEBAR_KEYBOARD_STEP : SIDEBAR_KEYBOARD_STEP
    const next = clampSidebarWidth(props.width + delta, window.innerWidth)
    props.onResize(next)
    props.onCommit(next)
  }

  return (
    <div
      ref={sashRef}
      className="sidebar-resizer"
      role="separator"
      aria-orientation="vertical"
      aria-label={t("sidebar.aria.resize")}
      aria-valuemin={SIDEBAR_MIN_WIDTH}
      aria-valuenow={Math.round(props.width)}
      tabIndex={0}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onDoubleClick={() => props.onReset()}
      onKeyDown={handleKeyDown}
    />
  )
}
