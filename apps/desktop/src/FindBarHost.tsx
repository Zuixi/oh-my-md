import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react"
import type { Text } from "@codemirror/state"
import type { EditorView } from "@codemirror/view"
import { createMatchCursor, validateSearchRequest, type SearchRequest } from "./currentDocumentSearch"
import type { DocumentStore } from "./documentStore"
import { FindReplaceBar } from "./FindReplaceBar"
import { collectMatches, validateFindPattern } from "./findReplace"
import { useT } from "./i18n"
import { startSearchCount, type SearchCount } from "./searchCountJob"
import { setSearchHighlight } from "./searchHighlight"
import type { FindReplaceHandle } from "./useFindReplace"

/** Small non-safe documents compute exact `N of M` ordinals synchronously on the rope. */
export const SMALL_DOC_EXACT_COUNT_CHARS = 64 * 1024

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
 * Subscribes to the store only while `enabled` (find bar open):
 * - For real CodeMirror views, tracks the live `Text` reference (plus version bumps)
 *   without calling `doc.toString()`.
 * - For fake views (or callers without `getView`), tracks the materialized string.
 */
function useActiveSearchSource(
  store: DocumentStore,
  enabled: boolean,
  getViewRef: { current: (() => EditorView | null) | undefined },
): { readonly textDoc: Text | null; readonly fallbackDoc: string } {
  const subscribe = useCallback(
    (listener: () => void) => (enabled ? store.subscribe(listener) : NOOP_UNSUBSCRIBE),
    [store, enabled],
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
  const textDoc = useSyncExternalStore(subscribe, getTextSnapshot, getTextSnapshot)
  const fallbackDoc = useSyncExternalStore(subscribe, getFallbackSnapshot, getFallbackSnapshot)
  return { textDoc, fallbackDoc }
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
  readonly activeTabId?: number
  readonly readOnly?: boolean
}) {
  const { find, activeTabId, readOnly } = props
  const t = useT()
  const isSafeModeRef = useRef(props.isSafeMode)
  isSafeModeRef.current = props.isSafeMode
  const getViewRef = useRef(props.getView)
  getViewRef.current = props.getView

  const { textDoc, fallbackDoc } = useActiveSearchSource(props.store, find.open, getViewRef)
  const safeMode = find.open ? isSafeModeRef.current() : false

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

  const exactTextMatches = useMemo(() => {
    if (!useExactTextCount || !textDoc || find.query === "" || patternError !== null) return null
    const request: SearchRequest = {
      query: find.query,
      caseSensitive: find.caseSensitive,
      regexp: find.regexMode,
      wholeWord: find.wholeWord,
      revision: 0,
    }
    const cursor = createMatchCursor(textDoc, request, 0, textDoc.length)
    const out: { from: number; to: number }[] = []
    for (;;) {
      const next = cursor.next()
      if (!next) break
      out.push({ from: next.from, to: next.to })
    }
    return out
  }, [useExactTextCount, textDoc, find.query, find.caseSensitive, find.regexMode, find.wholeWord, patternError])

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

  // Tab switch: clear outgoing tab highlights and drop stale active match.
  const prevTabIdRef = useRef<number | undefined>(activeTabId)
  const highlightedViewRef = useRef<EditorView | null>(null)

  useEffect(() => {
    if (prevTabIdRef.current !== undefined && activeTabId !== prevTabIdRef.current) {
      if (highlightedViewRef.current) {
        dispatchHighlight(highlightedViewRef.current, null)
        highlightedViewRef.current = null
      }
      setAsyncCount(null)
      find.clearActiveMatch()
    }
    prevTabIdRef.current = activeTabId
  }, [activeTabId, find.clearActiveMatch])

  // Synchronize viewport search highlights with the active CodeMirror view.
  useEffect(() => {
    const view = getViewRef.current?.() ?? null
    if (highlightedViewRef.current && highlightedViewRef.current !== view) {
      dispatchHighlight(highlightedViewRef.current, null)
      highlightedViewRef.current = null
    }
    if (!view || realTextDoc(view) === null) return
    if (!find.open || find.query === "" || patternError !== null) {
      if (highlightedViewRef.current === view) {
        dispatchHighlight(view, null)
        highlightedViewRef.current = null
      }
      return
    }
    const currentMatch = find.activeMatch && find.activeMatch.doc === view.state.doc
      ? find.activeMatch
      : null
    dispatchHighlight(view, {
      query: find.query,
      caseSensitive: find.caseSensitive,
      regexp: find.regexMode,
      wholeWord: find.wholeWord,
      safeMode,
      activeFrom: currentMatch?.from ?? null,
      activeTo: currentMatch?.to ?? null,
    })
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
    activeTabId,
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
        const active = find.activeMatch && find.activeMatch.doc === textDoc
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
      readOnly={readOnly}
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
