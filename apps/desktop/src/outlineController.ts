import { useCallback, useSyncExternalStore } from "react"
import type { ChangeDesc } from "@codemirror/state"
import { outlineCurrentIndex, type OutlineItem } from "@omd/engine"
import type { DocumentIndexClient } from "./documentIndexClient"
import type { DocumentStore } from "./documentStore"

export const OUTLINE_HOVER_OPEN_MS = 180
export const OUTLINE_HOVER_CLOSE_MS = 120

const EMPTY_OUTLINE: readonly OutlineItem[] = []

interface PendingEdit {
  readonly version: number
  readonly changes: ChangeDesc
}

export interface OutlineController {
  readonly subscribe: (listener: () => void) => () => void
  readonly getItems: () => readonly OutlineItem[]
  readonly getError: () => string | null
  readonly retry: () => void
  readonly mapOffset: (from: number) => number
  readonly resolveCurrentIndex: (head: number) => number
  readonly mapChanges: (tabId: number, version: number, changes: ChangeDesc) => void
  readonly isHoverOpen: () => boolean
  readonly setPanelOpen: (open: boolean) => void
  readonly invalidate: (tabId: number) => void
  readonly openHoverPreview: () => void
  readonly scheduleHoverClose: () => void
  readonly closeHover: () => void
  readonly dispose: () => void
  readonly reset: () => void
}

export function createOutlineController(input: {
  readonly store: DocumentStore
  readonly documentIndex: DocumentIndexClient
}): OutlineController {
  const { store, documentIndex } = input
  const listeners = new Set<() => void>()

  let items: readonly OutlineItem[] = EMPTY_OUTLINE
  let error: string | null = null
  let itemsTabId = store.getWorkspace().activeId
  let itemsDocumentId = store.getActiveSession().documentId
  let itemsVersion = -1
  let pendingEdits: PendingEdit[] = []
  let composedPending: ChangeDesc | null = null
  let hoverOpen = false
  let panelOpen = false
  let hoverTimer: number | null = null
  let subscribedTabId: number | null = null
  let unsubscribeStore: (() => void) | null = null
  let unsubscribeIndex: (() => void) | null = null

  const notify = (): void => {
    for (const listener of [...listeners]) listener()
  }

  const rebuildComposedPending = (): void => {
    if (pendingEdits.length === 0) {
      composedPending = null
      return
    }
    let acc = pendingEdits[0].changes
    for (let i = 1; i < pendingEdits.length; i += 1) {
      const next = pendingEdits[i].changes
      if (acc.newLength !== next.length) {
        pendingEdits = []
        composedPending = null
        return
      }
      acc = acc.composeDesc(next)
    }
    composedPending = acc
  }

  const clearPending = (): void => {
    pendingEdits = []
    composedPending = null
  }

  const mapOffset = (from: number): number => {
    if (!composedPending || from < 0 || from > composedPending.length) return from
    return composedPending.mapPos(from, 1)
  }

  const resolveCurrentIndex = (head: number): number => {
    if (!composedPending) return outlineCurrentIndex(items, head)
    let low = 0
    let high = items.length - 1
    let current = -1
    while (low <= high) {
      const mid = (low + high) >>> 1
      if (mapOffset(items[mid].from) <= head) {
        current = mid
        low = mid + 1
      } else {
        high = mid - 1
      }
    }
    return current
  }

  const setHoverOpen = (next: boolean): void => {
    if (next === hoverOpen) return
    hoverOpen = next
    notify()
  }

  const syncFromIndex = (): void => {
    const active = store.getActiveSession()
    const tabId = active.id
    const documentId = active.documentId
    const indexed = documentIndex.getSnapshot(tabId)
    const nextError = documentIndex.getError(tabId)
    const tabOrDocChanged = tabId !== itemsTabId || documentId !== itemsDocumentId
    let changed = false
    if (nextError !== error) {
      error = nextError
      changed = true
    }

    if (indexed && indexed.documentId === documentId) {
      const nextItems = indexed.snapshot.headings
      if (tabOrDocChanged) {
        itemsTabId = tabId
        itemsDocumentId = documentId
        itemsVersion = indexed.version
        clearPending()
        if (nextItems !== items) {
          items = nextItems
          changed = true
        }
        if (changed) notify()
        return
      }
      if (indexed.version !== itemsVersion || nextItems !== items) {
        itemsVersion = indexed.version
        pendingEdits = pendingEdits.filter(edit => edit.version > indexed.version)
        rebuildComposedPending()
        if (nextItems !== items) {
          items = nextItems
          changed = true
        }
      }
      if (changed) notify()
      return
    }

    if ((panelOpen || hoverOpen) && documentIndex.isDeferred(tabId)) {
      documentIndex.ensureIndexed(tabId)
    }

    if (tabOrDocChanged || items !== EMPTY_OUTLINE) {
      itemsTabId = tabId
      itemsDocumentId = documentId
      itemsVersion = -1
      clearPending()
      if (items !== EMPTY_OUTLINE) {
        items = EMPTY_OUTLINE
        changed = true
      }
    }
    if (changed) notify()
  }

  const rebindActiveTabIndex = (tabId: number): void => {
    if (subscribedTabId === tabId && unsubscribeIndex !== null) return
    unsubscribeIndex?.()
    subscribedTabId = tabId
    unsubscribeIndex = documentIndex.subscribeTab(tabId, syncFromIndex)
  }

  const onStoreChange = (): void => {
    const activeTabId = store.getWorkspace().activeId
    rebindActiveTabIndex(activeTabId)
    if (panelOpen) documentIndex.ensureIndexed(activeTabId)
    syncFromIndex()
  }

  const attachSubscriptions = (): void => {
    unsubscribeStore?.()
    unsubscribeIndex?.()
    subscribedTabId = null
    unsubscribeStore = store.subscribeState(onStoreChange)
    rebindActiveTabIndex(store.getWorkspace().activeId)
  }
  attachSubscriptions()
  syncFromIndex()

  const cancelHoverTimer = (): void => {
    if (hoverTimer !== null) window.clearTimeout(hoverTimer)
    hoverTimer = null
  }

  return {
    subscribe: listener => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    getItems: () => items,
    getError: () => error,
    retry: () => {
      documentIndex.retryTab(store.getWorkspace().activeId)
    },
    mapOffset,
    resolveCurrentIndex,
    mapChanges: (tabId, version, changes) => {
      if (tabId !== store.getWorkspace().activeId) return
      if (items.length === 0 || changes.empty) return
      if (version <= itemsVersion) return
      if (composedPending && composedPending.newLength !== changes.length) {
        clearPending()
        return
      }
      pendingEdits.push({ version, changes })
      composedPending = composedPending ? composedPending.composeDesc(changes) : changes
    },
    isHoverOpen: () => hoverOpen,
    setPanelOpen: open => {
      panelOpen = open
      if (open) {
        documentIndex.ensureIndexed(store.getWorkspace().activeId)
        syncFromIndex()
      }
    },
    invalidate: tabId => {
      if (tabId !== store.getWorkspace().activeId) return
      clearPending()
      syncFromIndex()
    },
    openHoverPreview: () => {
      if (panelOpen) return
      cancelHoverTimer()
      hoverTimer = window.setTimeout(() => {
        hoverTimer = null
        documentIndex.ensureIndexed(store.getWorkspace().activeId)
        syncFromIndex()
        setHoverOpen(true)
      }, OUTLINE_HOVER_OPEN_MS)
    },
    scheduleHoverClose: () => {
      cancelHoverTimer()
      hoverTimer = window.setTimeout(() => {
        hoverTimer = null
        setHoverOpen(false)
      }, OUTLINE_HOVER_CLOSE_MS)
    },
    closeHover: () => {
      cancelHoverTimer()
      setHoverOpen(false)
    },
    dispose: () => {
      unsubscribeStore?.()
      unsubscribeStore = null
      unsubscribeIndex?.()
      unsubscribeIndex = null
      subscribedTabId = null
      cancelHoverTimer()
    },
    reset: () => {
      if (unsubscribeStore !== null) return
      attachSubscriptions()
      syncFromIndex()
    },
  }
}

export function useOutlineItems(controller: OutlineController): readonly OutlineItem[] {
  const subscribe = useCallback((listener: () => void) => controller.subscribe(listener), [controller])
  return useSyncExternalStore(subscribe, controller.getItems, controller.getItems)
}

export function useOutlineHover(controller: OutlineController): boolean {
  const subscribe = useCallback((listener: () => void) => controller.subscribe(listener), [controller])
  return useSyncExternalStore(subscribe, controller.isHoverOpen, controller.isHoverOpen)
}

export function useOutlineError(controller: OutlineController): string | null {
  const subscribe = useCallback((listener: () => void) => controller.subscribe(listener), [controller])
  return useSyncExternalStore(subscribe, controller.getError, controller.getError)
}
