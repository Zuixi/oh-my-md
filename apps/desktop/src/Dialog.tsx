import {
  createContext,
  Suspense,
  useContext,
  useEffect,
  useMemo,
  useRef,
  type ReactNode,
  type RefObject,
} from "react"

/**
 * Modal primitive shared by every overlay (settings, about, version history,
 * command palette, quick open).
 *
 * Three things only this component owns:
 * - **Focus lifecycle:** the opener is recorded on open, initial focus moves
 *   into the dialog, and closing (or unmounting) hands focus back to the
 *   element that opened it. Re-renders while open never steal focus again.
 * - **Tab trap:** Tab / Shift+Tab cycle inside the dialog. Rows rendered with
 *   `tabindex="-1"` (palette options) are skipped, so the trap never walks 200
 *   command rows.
 * - **Background inertness:** the shell regions (`.topbar`, `.workspace-body`)
 *   become `inert` while any dialog is open, so pointer and screen-reader
 *   navigation cannot reach the document behind the overlay.
 */
export interface DialogProps {
  readonly isOpen: boolean
  readonly onClose: () => void
  readonly ariaLabel?: string
  readonly ariaLabelledBy?: string
  readonly backdropClassName?: string
  readonly className: string
  readonly initialFocusRef?: RefObject<HTMLElement | null>
  readonly children: ReactNode
}

/**
 * Focusable candidates inside a dialog. Every clause excludes `tabindex="-1"`
 * explicitly: the selector list is OR-ed, so `button:not(:disabled)` alone
 * would put the palette's roving options back into the Tab cycle.
 */
const FOCUSABLE_SELECTOR = [
  'a[href]:not([tabindex="-1"])',
  'button:not(:disabled):not([tabindex="-1"])',
  'input:not(:disabled):not([tabindex="-1"])',
  'select:not(:disabled):not([tabindex="-1"])',
  'textarea:not(:disabled):not([tabindex="-1"])',
  '[tabindex]:not([tabindex="-1"])',
].join(", ")

/** Shell regions that must stop accepting input while a modal is open. */
const MODAL_BACKGROUND_SELECTOR = ".workspace-body, .topbar"
/** Marks the `inert` attribute we added, so foreign ones are never cleared. */
const MODAL_INERT_MARKER = "data-modal-inert"
/** Chrome/WebKit keyCode reported for keys that commit an IME composition. */
const IME_COMPOSING_KEYCODE = 229

interface DialogStackEntry {
  readonly element: HTMLElement | null
  readonly opener: HTMLElement | null
}

interface OpenerSnapshot {
  readonly primary: HTMLElement | null
  readonly fallback: HTMLElement | null
}

interface DialogBoundaryContextValue {
  readonly getOpener: () => HTMLElement | null
  readonly isUnmounting: () => boolean
}

const DialogBoundaryContext = createContext<DialogBoundaryContextValue | null>(null)

let openDialogCount = 0
/** Open dialogs and pending lazy-dialog shells, topmost last. */
const dialogStack: DialogStackEntry[] = []
/**
 * Opener of a dialog that just unmounted, kept for one microtask so a
 * replacement dialog mounting in the same transition (e.g. CommandPalette ->
 * SettingsModal) inherits the shell opener instead of `document.body`.
 */
let handedOffOpener: HTMLElement | null = null
let handoffClearScheduled = false

/** True while at least one `Dialog` or pending lazy dialog is open (used by the global shortcut guard). */
export function isAnyModalOpen(): boolean {
  return openDialogCount > 0
}

function recordOpenerHandoff(opener: HTMLElement | null): void {
  if (!opener?.isConnected) return
  handedOffOpener = opener
  if (handoffClearScheduled) return
  handoffClearScheduled = true
  queueMicrotask(() => {
    handedOffOpener = null
    handoffClearScheduled = false
  })
}

function captureOpenerSnapshot(): OpenerSnapshot {
  const active = document.activeElement instanceof HTMLElement ? document.activeElement : null
  if (active && active !== document.body) {
    for (let i = dialogStack.length - 1; i >= 0; i--) {
      const entry = dialogStack[i]
      if (entry.element?.contains(active)) {
        return { primary: active, fallback: entry.opener }
      }
    }
    return { primary: active, fallback: handedOffOpener?.isConnected ? handedOffOpener : null }
  }
  if (handedOffOpener?.isConnected) {
    return { primary: handedOffOpener, fallback: null }
  }
  return { primary: active, fallback: null }
}

function resolveOpenerSnapshot(snapshot: OpenerSnapshot): HTMLElement | null {
  if (snapshot.primary?.isConnected && snapshot.primary !== document.body) {
    return snapshot.primary
  }
  if (snapshot.fallback?.isConnected) return snapshot.fallback
  if (handedOffOpener?.isConnected) return handedOffOpener
  return snapshot.primary?.isConnected ? snapshot.primary : null
}

function restoreFocus(opener: HTMLElement | null): void {
  if (!opener?.isConnected) return
  opener.focus()
  // Chromium resolves `inert` during style recalculation, so the focus call
  // above can be dropped in the very frame that clears it (the opener in the
  // topbar or the sidebar is inside an inert region). Retry once the frame
  // has committed; a detached or still-inert opener is left alone.
  if (document.activeElement === opener) return
  if (typeof requestAnimationFrame !== "function") return
  requestAnimationFrame(() => {
    if (opener.isConnected && opener.closest("[inert]") === null) opener.focus()
  })
}

function setBackgroundInert(inert: boolean): void {
  if (typeof document === "undefined") return
  for (const element of document.querySelectorAll<HTMLElement>(MODAL_BACKGROUND_SELECTOR)) {
    if (inert) {
      element.setAttribute(MODAL_INERT_MARKER, "true")
      // Set both the property and the attribute: the property is the API, the
      // attribute is what a test environment without layout support reflects.
      element.inert = true
      element.setAttribute("inert", "")
      continue
    }
    if (!element.hasAttribute(MODAL_INERT_MARKER)) continue
    element.removeAttribute(MODAL_INERT_MARKER)
    element.removeAttribute("inert")
    element.inert = false
  }
}

function registerDialog(entry: DialogStackEntry): void {
  openDialogCount += 1
  dialogStack.push(entry)
  if (openDialogCount === 1) setBackgroundInert(true)
}

function unregisterDialog(entry: DialogStackEntry): void {
  const index = dialogStack.indexOf(entry)
  if (index >= 0) dialogStack.splice(index, 1)
  openDialogCount = Math.max(0, openDialogCount - 1)
  if (openDialogCount === 0) setBackgroundInert(false)
}

function focusableElements(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR))
}

function focusInitial(
  dialog: HTMLElement,
  initialFocusRef: RefObject<HTMLElement | null> | undefined,
): void {
  const target = initialFocusRef?.current
    ?? dialog.querySelector<HTMLElement>("[autofocus]")
    ?? focusableElements(dialog)[0]
  target?.focus()
}

function trapTab(dialog: HTMLElement, event: KeyboardEvent): void {
  const focusables = focusableElements(dialog)
  if (focusables.length === 0) {
    event.preventDefault()
    return
  }
  const first = focusables[0]
  const last = focusables[focusables.length - 1]
  const active = document.activeElement
  const inside = active instanceof HTMLElement && dialog.contains(active)
  if (event.shiftKey) {
    if (inside && active !== first) return
    event.preventDefault()
    last?.focus()
    return
  }
  if (inside && active !== last) return
  event.preventDefault()
  first?.focus()
}

function PendingDialogFallback(props: { readonly onClose: () => void }) {
  const boundary = useContext(DialogBoundaryContext)
  const onCloseRef = useRef(props.onClose)
  onCloseRef.current = props.onClose

  useEffect(() => {
    const entry: DialogStackEntry = {
      element: null,
      opener: boundary?.getOpener() ?? null,
    }
    registerDialog(entry)

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return
      if (event.isComposing || event.keyCode === IME_COMPOSING_KEYCODE) return
      if (dialogStack[dialogStack.length - 1] !== entry) return
      if (event.key === "Escape") {
        event.preventDefault()
        event.stopPropagation()
        onCloseRef.current()
      }
    }
    document.addEventListener("keydown", handleKeyDown)
    return () => {
      document.removeEventListener("keydown", handleKeyDown)
      unregisterDialog(entry)
      // Restore focus only when the boundary itself unmounts (e.g. Escape while
      // still loading), not when Suspense hands off to the mounted Dialog.
      if (boundary?.isUnmounting()) {
        const opener = boundary.getOpener()
        recordOpenerHandoff(opener)
        restoreFocus(opener)
      }
    }
  }, [boundary])

  return null
}

/**
 * Synchronous modal shell around a `React.lazy` dialog. Captures the opener
 * before `<Suspense>` suspends and keeps background `inert` + `Escape` active
 * while the chunk loads, handing the captured opener straight to `<Dialog>`.
 */
export function LazyDialogBoundary(props: {
  readonly onClose: () => void
  readonly children: ReactNode
}) {
  const openerSnapshotRef = useRef<OpenerSnapshot | null>(null)
  if (openerSnapshotRef.current === null) {
    openerSnapshotRef.current = captureOpenerSnapshot()
  }
  const unmountingRef = useRef(false)

  useEffect(() => {
    unmountingRef.current = false
    return () => {
      unmountingRef.current = true
    }
  }, [])

  const contextValue = useMemo<DialogBoundaryContextValue>(() => ({
    getOpener: () => (
      openerSnapshotRef.current ? resolveOpenerSnapshot(openerSnapshotRef.current) : null
    ),
    isUnmounting: () => unmountingRef.current,
  }), [])

  return (
    <DialogBoundaryContext.Provider value={contextValue}>
      <Suspense fallback={<PendingDialogFallback onClose={props.onClose} />}>
        {props.children}
      </Suspense>
    </DialogBoundaryContext.Provider>
  )
}

/**
 * Resolve the opener captured synchronously by an enclosing `LazyDialogBoundary`
 * (or `null` when mounted outside one). Native `<dialog>` overlays like
 * `MediaLightbox` read this so focus restoration survives chunk suspension.
 */
export function useLazyDialogOpener(): HTMLElement | null {
  const boundary = useContext(DialogBoundaryContext)
  return boundary?.getOpener() ?? null
}

export function Dialog(props: DialogProps) {
  const boundary = useContext(DialogBoundaryContext)
  const dialogRef = useRef<HTMLDivElement | null>(null)
  const openerRef = useRef<HTMLElement | null>(null)
  // Read through a ref so the keydown listener registers once per open/close
  // transition instead of once per parent render.
  const onCloseRef = useRef(props.onClose)
  onCloseRef.current = props.onClose
  const { isOpen, initialFocusRef } = props

  useEffect(() => {
    if (!isOpen) return
    const dialog = dialogRef.current
    if (!dialog) return
    openerRef.current = boundary?.getOpener()
      ?? resolveOpenerSnapshot(captureOpenerSnapshot())
    const entry: DialogStackEntry = { element: dialog, opener: openerRef.current }
    registerDialog(entry)
    focusInitial(dialog, initialFocusRef)

    const handleKeyDown = (event: KeyboardEvent) => {
      // A nested control (e.g. the font picker popover) already consumed it.
      if (event.defaultPrevented) return
      if (event.isComposing || event.keyCode === IME_COMPOSING_KEYCODE) return
      if (dialogStack[dialogStack.length - 1] !== entry) return
      if (event.key === "Escape") {
        event.preventDefault()
        event.stopPropagation()
        onCloseRef.current()
        return
      }
      if (event.key === "Tab") trapTab(dialog, event)
    }
    document.addEventListener("keydown", handleKeyDown)
    return () => {
      document.removeEventListener("keydown", handleKeyDown)
      unregisterDialog(entry)
      const opener = openerRef.current
      openerRef.current = null
      recordOpenerHandoff(opener)
      restoreFocus(opener)
    }
  }, [isOpen, initialFocusRef, boundary])

  if (!isOpen) return null

  return (
    <div className={props.backdropClassName ?? "modal-backdrop"} onClick={props.onClose}>
      <div
        ref={dialogRef}
        className={props.className}
        role="dialog"
        aria-modal="true"
        aria-label={props.ariaLabel}
        aria-labelledby={props.ariaLabelledBy}
        onClick={event => event.stopPropagation()}
      >
        {props.children}
      </div>
    </div>
  )
}
