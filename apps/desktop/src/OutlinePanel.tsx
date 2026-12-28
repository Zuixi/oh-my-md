import { useCallback, useEffect, useRef, useSyncExternalStore, type CSSProperties } from "react"
import type { OutlineItem } from "@omd/engine"
import { outlineCurrentIndex } from "@omd/engine"
import { useT } from "./i18n"
import type { EditorStatusStore } from "./editorStatusStore"

export function OutlinePanel(props: {
  items: readonly OutlineItem[]
  error?: string | null
  onRetry?: () => void
  resolveCurrentIndex?: (head: number) => number
  mapOffset?: (from: number) => number
  statusStore: EditorStatusStore
  onJump: (from: number) => void
}) {
  const t = useT()
  const revealRef = useRef<HTMLDivElement | null>(null)
  const current = useCurrentOutlineIndex(props.items, props.statusStore, props.resolveCurrentIndex)
  useCurrentReveal(current, revealRef)
  return (
    <aside className="outline">
      <div className="sidebar-title">{t("outline.title")}</div>
      {props.error && props.items.length === 0 ? (
        <div className="outline-error" role="status">
          <span>{t("outline.error")}</span>
          {props.onRetry ? (
            <button type="button" className="outline-retry-btn" onClick={props.onRetry}>
              {t("outline.retry")}
            </button>
          ) : null}
        </div>
      ) : (
        <div ref={revealRef}>
          <OutlineList
            items={props.items}
            current={current}
            mapOffset={props.mapOffset}
            onJump={props.onJump}
          />
        </div>
      )}
    </aside>
  )
}

/**
 * The caret's current heading index, subscribed as a primitive.
 *
 * Subscribing to the whole status snapshot re-rendered the heading list on every
 * keystroke and arrow key, because the cursor string changes constantly while the
 * current *section* usually does not. `useSyncExternalStore` compares the derived
 * index, so a snapshot that maps to the same section commits nothing.
 */
function useCurrentOutlineIndex(
  items: readonly OutlineItem[],
  store: EditorStatusStore,
  resolveCurrentIndex?: (head: number) => number,
): number {
  const getSnapshot = useCallback(
    () => {
      const head = store.getSnapshot().head
      return resolveCurrentIndex ? resolveCurrentIndex(head) : outlineCurrentIndex(items, head)
    },
    [items, store, resolveCurrentIndex],
  )
  return useSyncExternalStore(store.subscribe, getSnapshot, getSnapshot)
}

/**
 * Scrolls the freshly-changed current item into view, panel only (the hover
 * peek is transient and must never scroll). Guarded by the current *index*:
 * cursor moves inside one section trigger no scroll, and outline refreshes
 * that rebuild item objects do not re-scroll an unchanged section.
 * `block: "nearest"` keeps an already-visible item — and the user's manual
 * panel scroll — untouched; same pattern as FileTree's active-row reveal.
 */
function useCurrentReveal(
  current: number,
  revealRef: React.RefObject<HTMLDivElement | null>,
) {
  const lastRevealedRef = useRef(-1)
  useEffect(() => {
    if (current < 0 || current === lastRevealedRef.current) return
    lastRevealedRef.current = current
    const buttons = revealRef.current?.querySelectorAll<HTMLButtonElement>(".outline-item")
    buttons?.[current]?.scrollIntoView({ block: "nearest" })
  }, [current, revealRef])
}

function OutlineListItems(props: {
  items: readonly OutlineItem[]
  current: number
  mapOffset?: (from: number) => number
  onJump: (from: number) => void
}) {
  return (
    <>
      {props.items.map((item, i) => (
        <button
          key={`${item.from}-${item.text}`}
          type="button"
          className={`outline-item${i === props.current ? " is-current" : ""}`}
          style={outlineLevelStyle(item.level)}
          aria-current={i === props.current ? "location" : undefined}
          onClick={() => props.onJump(props.mapOffset ? props.mapOffset(item.from) : item.from)}
        >
          {item.text}
        </button>
      ))}
    </>
  )
}

/**
 * Heading depth crosses into CSS as one semantic custom property; styles.css
 * owns the level → indent ladder (and its clamp), so no level needs its own
 * class and an unstyled level can never fall back to the H1 inset (#130).
 */
type OutlineLevelStyle = CSSProperties & { readonly "--omd-outline-level": number }

function outlineLevelStyle(level: number): OutlineLevelStyle {
  return { "--omd-outline-level": level }
}

function SubscribedOutlineList(props: {
  items: readonly OutlineItem[]
  resolveCurrentIndex?: (head: number) => number
  mapOffset?: (from: number) => number
  statusStore: EditorStatusStore
  onJump: (from: number) => void
}) {
  const current = useCurrentOutlineIndex(props.items, props.statusStore, props.resolveCurrentIndex)
  return (
    <OutlineListItems
      items={props.items}
      current={current}
      mapOffset={props.mapOffset}
      onJump={props.onJump}
    />
  )
}

/**
 * Heading list shared by the outline panel and the collapsed hover peek, so
 * both speak the same row-state language. "Current" follows the caret's
 * section (outlineCurrentIndex, deepest enclosing heading) — click-to-jump
 * needs no separate selection state because dispatching the selection moves
 * the caret, which moves current along. v1 boundary: pure reading scrolls do
 * not update current (documented in docs/manual-qa.md).
 */
export function OutlineList(props: {
  items: readonly OutlineItem[]
  current?: number
  resolveCurrentIndex?: (head: number) => number
  mapOffset?: (from: number) => number
  statusStore?: EditorStatusStore
  onJump: (from: number) => void
}) {
  if (props.current !== undefined || !props.statusStore) {
    return (
      <OutlineListItems
        items={props.items}
        current={props.current ?? -1}
        mapOffset={props.mapOffset}
        onJump={props.onJump}
      />
    )
  }
  return (
    <SubscribedOutlineList
      items={props.items}
      resolveCurrentIndex={props.resolveCurrentIndex}
      mapOffset={props.mapOffset}
      statusStore={props.statusStore}
      onJump={props.onJump}
    />
  )
}
