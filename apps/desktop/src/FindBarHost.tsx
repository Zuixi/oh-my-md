import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react"
import type { Text } from "@codemirror/state"
import type { EditorView } from "@codemirror/view"
import { createMatchCursor, validateSearchRequest, type SearchRequest } from "./currentDocumentSearch"
import type { DocumentStore } from "./documentStore"
import { FindReplaceBar } from "./FindReplaceBar"
import { collectMatches, validateFindPattern } from "./findReplace"
import { useT } from "./i18n"
import { startSearchCount, type SearchCount } from "./searchCountJob"
import {
  getSearchHighlightConfig,
  sameSearchHighlightConfig,
  setSearchHighlight,
  type SearchHighlightState,
} from "./searchHighlight"
import type { FindReplaceHandle } from "./useFindReplace"

/** Small non-safe documents compute exact `N of M` ordinals synchronously on the rope. */
export const SMALL_DOC_EXACT_COUNT_CHARS = 64 * 1024
/** Above this size, text-only recounts debounce while typing to avoid per-keystroke rescans. */
export const FAST_EXACT_COUNT_CHARS = 4 * 1024
export const EXACT_COUNT_DEBOUNCE_MS = 150

/** No subscription while the bar is closed. */
const NOOP_UNSUBSCRIBE = (): void => {}

function realTextDoc(view: EditorView | null): Text | null {
  if (!view) return null
  try {
    const candidate = view.state.doc
    return typeof candidate.sliceString === "function" ? candidate : null
  } catch {
    return null
  }
}

function dispatchHighlight(view: EditorView | null, payload: Parameters<typeof setSearchHighlight.of>[0]): void {
  if (!view) return
  try {
    view.dispatch({ effects: setSearchHighlight.of(payload) })
  } catch {
    /* fake views in unit tests */
  }
}

/**
 * Subscribes to the store and active-view transitions only while `enabled` (find bar open):
 * - For real CodeMirror views, tracks the live `Text` reference (plus version bumps)
 *   and `view.state.readOnly` without calling `doc.toString()`.
 * - For fake views (or callers without `getView`), tracks the materialized string.
 */
function useActiveSearchSource(
  store: DocumentStore,
  enabled: boolean,
  getViewRef: { current: (() => EditorView | null) | undefined },
  subscribeActiveView?: (listener: () => void) => () => void,
): { readonly textDoc: Text | null; readonly fallbackDoc: string; readonly viewReadOnly: boolean | null } {
  const subscribe = useCallback(
    (listener: () => void) => {
      if (!enabled) return NOOP_UNSUBSCRIBE
      const unsubStore = store.subscribe(listener)
      const unsubView = subscribeActiveView?.(listener)
      return () => {
        unsubStore()
        unsubView?.()
      }
    },
    [store, enabled, subscribeActiveView],
  )
  const getTextSnapshot = useCallback(
    () => (enabled ? realTextDoc(getViewRef.current?.() ?? null) : null),
    [enabled, getViewRef],
  )
  const getFallbackSnapshot = useCallback(
    () => {
      if (!enabled) return ""
      if (realTextDoc(getViewRef.current?.() ?? null) !== null) return ""
      return store.getTabDoc(store.getWorkspace().activeId)
    },
    [store, enabled, getViewRef],
  )
  const getReadOnlySnapshot = useCallback((): boolean | null => {
    if (!enabled) return null
    const view = getViewRef.current?.() ?? null
    if (!view) return null
    try {
      return typeof view.state?.readOnly === "boolean" ? view.state.readOnly : null
    } catch {
      return null
    }
  }, [enabled, getViewRef])
  const textDoc = useSyncExternalStore(subscribe, getTextSnapshot, getTextSnapshot)
  const fallbackDoc = useSyncExternalStore(subscribe, getFallbackSnapshot, getFallbackSnapshot)
  const viewReadOnly = useSyncExternalStore(subscribe, getReadOnlySnapshot, getReadOnlySnapshot)
  return { textDoc, fallbackDoc, viewReadOnly }
}

/**
 * Find bar wiring: owns viewport highlight sync, exact small-doc ordinals,
 * async chunked counting for large/safe-mode docs, and tab-switch cleanup.
 */
export function FindBarHost(props: {
  readonly store: DocumentStore
  readonly find: FindReplaceHandle
  /** Over-scale gate: safe-mode tabs count asynchronously and offload regex to a Worker. */
  readonly isSafeMode: () => boolean
  readonly getView?: () => EditorView | null
  readonly subscribeActiveView?: (listener: () => void) => () => void
  readonly activeTabId?: number
  readonly readOnly?: boolean
}) {
  const { find, activeTabId, readOnly } = props
  const t = useT()
  const isSafeModeRef = useRef(props.isSafeMode)
  isSafeModeRef.current = props.isSafeMode
  const getViewRef = useRef(props.getView)
  getViewRef.current = props.getView

  const { textDoc, fallbackDoc, viewReadOnly } = useActiveSearchSource(
    props.store,
    find.open,
    getViewRef,
    props.subscribeActiveView,
  )
  const effectiveReadOnly = viewReadOnly !== null ? viewReadOnly : Boolean(readOnly)
  const safeMode = find.open ? isSafeModeRef.current() : false

  // Track both tab id and documentId so opening/reloading a different file in-place
  // on the same tab releases the worker's cached doc and clears stale matches.
  const subscribeStoreState = useCallback(
    (listener: () => void) => props.store.subscribeState(listener),
    [props.store],
  )
  const getDocumentIdentity = useCallback(() => {
    const workspace = props.store.getWorkspace()
    const targetId = activeTabId ?? workspace.activeId
    const tab = workspace.tabs.find(item => item.id === targetId)
    return `${targetId}:${tab?.documentId ?? ""}`
  }, [props.store, activeTabId])
  const docIdentity = useSyncExternalStore(
    subscribeStoreState,
    getDocumentIdentity,
    getDocumentIdentity,
  )

  const patternError = useMemo(() => {
    if (!find.open || !find.regexMode || find.query === "") return null
    if (textDoc) {
      return validateSearchRequest({
        query: find.query,
        caseSensitive: find.caseSensitive,
        regexp: true,
        wholeWord: false,
        revision: 0,
      })
    }
    return validateFindPattern({
      query: find.query,
      caseSensitive: find.caseSensitive,
      regex: true,
      wholeWord: false,
    })
  }, [find.open, find.regexMode, find.query, find.caseSensitive, textDoc])

  const useExactTextCount = Boolean(
    find.open && textDoc && !safeMode && textDoc.length <= SMALL_DOC_EXACT_COUNT_CHARS,
  )
  const useAsyncCount = Boolean(
    find.open
    && textDoc
    && find.query !== ""
    && patternError === null
    && !useExactTextCount
    && !(safeMode && find.regexMode),
  )

  const [debouncedCountDoc, setDebouncedCountDoc] = useState<Text | null>(null)
  const prevCountKeyRef = useRef<string>("")
  const countKey = `${find.open ? 1 : 0}\0${docIdentity}\0${safeMode ? 1 : 0}\0${find.query}\0${find.caseSensitive ? 1 : 0}\0${find.regexMode ? 1 : 0}\0${find.wholeWord ? 1 : 0}\0${patternError ?? ""}`
  const needsSyncExactCount = Boolean(
    useExactTextCount
    && textDoc
    && find.query !== ""
    && patternError === null
    && (
      textDoc.length <= FAST_EXACT_COUNT_CHARS
      || countKey !== prevCountKeyRef.current
      || debouncedCountDoc === null
      || (find.activeMatch && find.activeMatch.doc === textDoc)
    ),
  )
  const countedTextDoc = needsSyncExactCount ? textDoc : debouncedCountDoc

  useEffect(() => {
    prevCountKeyRef.current = countKey
    if (!useExactTextCount || !textDoc || find.query === "" || patternError !== null) {
      setDebouncedCountDoc(null)
      return
    }
    if (needsSyncExactCount) {
      setDebouncedCountDoc(textDoc)
      return
    }
    const timer = window.setTimeout(() => {
      setDebouncedCountDoc(textDoc)
    }, EXACT_COUNT_DEBOUNCE_MS)
    return () => { window.clearTimeout(timer) }
  }, [useExactTextCount, textDoc, countKey, needsSyncExactCount, find.query, patternError])

  const exactTextMatches = useMemo(() => {
    if (!useExactTextCount || !countedTextDoc || find.query === "" || patternError !== null) return null
    const request: SearchRequest = {
      query: find.query,
      caseSensitive: find.caseSensitive,
      regexp: find.regexMode,
      wholeWord: find.wholeWord,
      revision: 0,
    }
    const cursor = createMatchCursor(countedTextDoc, request, 0, countedTextDoc.length)
    const out: { from: number; to: number }[] = []
    for (;;) {
      const next = cursor.next()
      if (!next) break
      out.push({ from: next.from, to: next.to })
    }
    return out
  }, [useExactTextCount, countedTextDoc, find.query, find.caseSensitive, find.regexMode, find.wholeWord, patternError])

  const [asyncCount, setAsyncCount] = useState<{
    readonly doc: Text
    readonly key: string
    readonly result: SearchCount
  } | null>(null)
  const asyncKey = `${find.query}\0${find.caseSensitive ? 1 : 0}\0${find.regexMode ? 1 : 0}\0${find.wholeWord ? 1 : 0}`

  useEffect(() => {
    if (!useAsyncCount || !textDoc) {
      setAsyncCount(null)
      return
    }
    const request: SearchRequest = {
      query: find.query,
      caseSensitive: find.caseSensitive,
      regexp: find.regexMode,
      wholeWord: find.wholeWord,
      revision: 0,
    }
    const job = startSearchCount(textDoc, request, undefined, result => {
      setAsyncCount({ doc: textDoc, key: asyncKey, result })
    })
    return () => { job.cancel() }
  }, [useAsyncCount, textDoc, find.query, find.caseSensitive, find.regexMode, find.wholeWord, asyncKey])

  // Tab switch or in-place document reload: clear outgoing highlights and drop stale match/worker doc.
  const prevDocIdentityRef = useRef<string>(docIdentity)
  const highlightedViewRef = useRef<EditorView | null>(null)

  useEffect(() => {
    if (docIdentity !== prevDocIdentityRef.current) {
      if (highlightedViewRef.current) {
        dispatchHighlight(highlightedViewRef.current, null)
        highlightedViewRef.current = null
      }
      setAsyncCount(null)
      find.clearActiveMatch()
    }
    prevDocIdentityRef.current = docIdentity
  }, [docIdentity, find.clearActiveMatch])

  // Synchronize viewport search highlights with the active CodeMirror view.
  useEffect(() => {
    const view = getViewRef.current?.() ?? null
    if (highlightedViewRef.current && highlightedViewRef.current !== view) {
      if (getSearchHighlightConfig(highlightedViewRef.current.state) !== null) {
        dispatchHighlight(highlightedViewRef.current, null)
      }
      highlightedViewRef.current = null
    }
    if (!view || realTextDoc(view) === null) return
    if (!find.open || find.query === "" || patternError !== null) {
      if (highlightedViewRef.current === view) {
        if (getSearchHighlightConfig(view.state) !== null) {
          dispatchHighlight(view, null)
        }
        highlightedViewRef.current = null
      }
      return
    }
    const currentMatch = find.activeMatch && find.activeMatch.doc === view.state.doc
      ? find.activeMatch
      : null
    const desired: SearchHighlightState = {
      query: find.query,
      caseSensitive: find.caseSensitive,
      regexp: find.regexMode,
      wholeWord: find.wholeWord,
      safeMode,
      activeFrom: currentMatch?.from ?? null,
      activeTo: currentMatch?.to ?? null,
    }
    if (!sameSearchHighlightConfig(getSearchHighlightConfig(view.state), desired)) {
      dispatchHighlight(view, desired)
    }
    highlightedViewRef.current = view
  }, [
    find.open,
    find.query,
    find.caseSensitive,
    find.regexMode,
    find.wholeWord,
    find.activeMatch,
    patternError,
    safeMode,
    textDoc,
    docIdentity,
  ])

  useEffect(() => () => {
    if (highlightedViewRef.current) {
      dispatchHighlight(highlightedViewRef.current, null)
      highlightedViewRef.current = null
    }
  }, [])

  const fallbackMatchCount = useMemo<number | null>(() => {
    if (!find.open || textDoc !== null) return null
    if (safeMode) return null
    return collectMatches(fallbackDoc, {
      query: find.query,
      caseSensitive: find.caseSensitive,
      regex: find.regexMode,
      wholeWord: find.wholeWord,
    }).length
  }, [find.open, textDoc, safeMode, fallbackDoc, find.query, find.caseSensitive, find.regexMode, find.wholeWord])

  let matchCount: number | null = fallbackMatchCount
  let activeIndex = find.index
  let statusText: string | undefined

  if (find.open && textDoc !== null) {
    if (find.query === "" || patternError !== null) {
      matchCount = 0
      statusText = t("find.status.zero")
    } else if (useExactTextCount && exactTextMatches !== null) {
      matchCount = exactTextMatches.length
      if (exactTextMatches.length === 0) {
        statusText = t("find.status.zero")
      } else {
        const active = find.activeMatch && find.activeMatch.doc === countedTextDoc
          ? exactTextMatches.findIndex(m => m.from === find.activeMatch!.from && m.to === find.activeMatch!.to)
          : -1
        activeIndex = active
        statusText = t("find.status.count", { active: active + 1, total: exactTextMatches.length })
      }
    } else if (safeMode && find.regexMode) {
      matchCount = null
      statusText = t("find.status.unavailable")
    } else if (asyncCount && asyncCount.doc === textDoc && asyncCount.key === asyncKey) {
      const { count, complete } = asyncCount.result
      matchCount = count
      if (count === 0) statusText = t("find.status.zero")
      else if (!complete) statusText = t("find.status.capped", { cap: count })
      else statusText = t("find.status.total", { total: count })
    } else {
      matchCount = null
      statusText = t("find.status.counting")
    }
  }

  return (
    <FindReplaceBar
      open={find.open}
      query={find.query}
      replacement={find.replacement}
      caseSensitive={find.caseSensitive}
      regex={find.regexMode}
      wholeWord={find.wholeWord}
      patternError={patternError}
      workerError={find.workerError}
      replaceOpen={find.replaceOpen}
      readOnly={effectiveReadOnly}
      matchCount={matchCount}
      activeIndex={activeIndex}
      statusText={statusText}
      onQuery={find.onQuery}
      onReplacement={find.onReplacement}
      onCaseSensitive={find.onCaseSensitive}
      onRegex={find.onRegex}
      onWholeWord={find.onWholeWord}
      onNext={() => find.go("next")}
      onPrev={() => find.go("prev")}
      onReplace={find.replaceCurrent}
      onReplaceAll={find.replaceEvery}
      onClose={find.close}
    />
  )
}
