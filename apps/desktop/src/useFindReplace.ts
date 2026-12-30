import { useCallback, useEffect, useRef, useState, type RefObject } from "react"
import type { EditorView } from "@codemirror/view"
import { ChangeSet, type Text } from "@codemirror/state"
import {
  MAX_REPLACE_ALL_MATCHES,
  buildReplaceAll,
  expandReplacement,
  findNextMatch,
  findPreviousMatch,
  replaceCurrentSpec,
  validateSearchRequest,
  type RegexMatchCaptures,
  type SearchMatch,
  type SearchRequest,
} from "./currentDocumentSearch"
import {
  collectMatches,
  nextIndex,
  prevIndex,
  replaceAll,
  type FindQuery,
} from "./findReplace"
import {
  createSearchWorkerClient,
  type SearchWorkerClient,
  type WorkerFactory,
} from "./searchWorkerClient"
import { getDocumentLang, t } from "./i18n"

/**
 * Host state injection for find/replace: reads live refs via getters so
 * keyboard handlers and ref mirrors always observe the latest state.
 */
export interface FindReplaceHost {
  /** Active editor view, or null before mount. */
  getView(): EditorView | null
  /** Materialized document fallback for fake views without a real Text rope. */
  getDoc(): string
  /** Over-scale gate (Spec 05 Safe Mode). */
  isActiveSafeMode(): boolean
  /** Injectable worker factory for deterministic tests. */
  readonly createRegexWorker?: WorkerFactory
  /** Injectable regex timeout (ms) for deterministic tests. */
  readonly regexTimeoutMs?: number
  /** Optional notice channel (e.g. replace-all cap notification). */
  readonly onNotice?: (message: string) => void
}

export interface FindReplaceHandle {
  readonly open: boolean
  readonly query: string
  readonly replacement: string
  readonly caseSensitive: boolean
  readonly regexMode: boolean
  readonly wholeWord: boolean
  readonly replaceOpen: boolean
  readonly index: number
  /** Reactive active match (with `doc` identity) for count ordinals and highlights. */
  readonly activeMatch: SearchMatch | null
  /** Worker regex timeout / execution error shown in the find bar. */
  readonly workerError: string | null
  /** Latest callback refs consumed by the window keydown listener. */
  readonly openRef: RefObject<boolean>
  readonly goRef: RefObject<(direction: "next" | "prev") => void>
  readonly closeRef: RefObject<() => void>
  setOpen(open: boolean): void
  setReplaceOpen(open: boolean): void
  close(): void
  clearActiveMatch(): void
  go(direction: "next" | "prev"): void
  replaceCurrent(): void
  replaceEvery(): void
  onQuery(query: string): void
  onReplacement(value: string): void
  onCaseSensitive(value: boolean): void
  onRegex(value: boolean): void
  onWholeWord(value: boolean): void
}

interface WorkerMatchCaptures {
  readonly match: SearchMatch
  readonly captures: RegexMatchCaptures
}

function realTextDoc(view: EditorView | null): Text | null {
  if (!view) return null
  try {
    const candidate = view.state.doc
    return typeof candidate.sliceString === "function" ? candidate : null
  } catch {
    return null
  }
}

function toCaptures(
  list: readonly (string | undefined)[],
  groups?: Readonly<Record<string, string | undefined>>,
): RegexMatchCaptures {
  const captures: Record<number, string | undefined> & {
    length: number
    groups?: Readonly<Record<string, string | undefined>>
  } = { length: list.length, ...(groups ? { groups } : {}) }
  for (let i = 0; i < list.length; i++) captures[i] = list[i]
  return captures
}

/**
 * Single owner of in-document find/replace state. Real CodeMirror `Text` views
 * route uniformly through `currentDocumentSearch` (zero `doc.toString()`) and
 * offload Safe Mode regex searches to `searchRegex.worker.ts`; fake views in
 * unit tests fall back cleanly to `findReplace.ts`.
 */
export function useFindReplace(options: FindReplaceHost): FindReplaceHandle {
  const { getView, getDoc, isActiveSafeMode, createRegexWorker, regexTimeoutMs, onNotice } = options
  const [findOpen, setFindOpen] = useState(false)
  const [findQuery, setFindQuery] = useState("")
  const [findReplace, setFindReplace] = useState("")
  const [findCase, setFindCase] = useState(false)
  const [findRegexMode, setFindRegexMode] = useState(false)
  const [findWholeWord, setFindWholeWord] = useState(false)
  const [replaceOpen, setReplaceOpen] = useState(false)
  const [findIndex, setFindIndex] = useState(-1)
  const [activeMatch, setActiveMatch] = useState<SearchMatch | null>(null)
  const [workerError, setWorkerError] = useState<string | null>(null)

  const findOpenRef = useRef(false)
  findOpenRef.current = findOpen
  const findQueryRef = useRef(findQuery)
  findQueryRef.current = findQuery
  const findReplaceRef = useRef(findReplace)
  findReplaceRef.current = findReplace
  const findCaseRef = useRef(findCase)
  findCaseRef.current = findCase
  const findRegexModeRef = useRef(findRegexMode)
  findRegexModeRef.current = findRegexMode
  const findWholeWordRef = useRef(findWholeWord)
  findWholeWordRef.current = findWholeWord
  const findIndexRef = useRef(findIndex)
  findIndexRef.current = findIndex
  const activeFindMatchRef = useRef<SearchMatch | null>(null)
  const activeWorkerCapturesRef = useRef<WorkerMatchCaptures | null>(null)
  const findRevisionRef = useRef(0)
  const closeEpochRef = useRef(0)
  const workerClientRef = useRef<SearchWorkerClient | null>(null)

  useEffect(() => () => {
    workerClientRef.current?.dispose()
    workerClientRef.current = null
  }, [])

  function getWorkerClient(): SearchWorkerClient {
    if (!workerClientRef.current) {
      workerClientRef.current = createSearchWorkerClient({
        createWorker: createRegexWorker,
        timeoutMs: regexTimeoutMs,
      })
    }
    return workerClientRef.current
  }

  const clearActiveMatch = useCallback(() => {
    findRevisionRef.current += 1
    workerClientRef.current?.releaseDoc()
    activeFindMatchRef.current = null
    activeWorkerCapturesRef.current = null
    setActiveMatch(null)
    setFindIndex(-1)
    setWorkerError(null)
  }, [])

  function closeFind() {
    closeEpochRef.current += 1
    workerClientRef.current?.releaseDoc()
    clearActiveState()
    setFindIndex(-1)
    setFindOpen(false)
    setReplaceOpen(false)
    setWorkerError(null)
    try { getView()?.focus() } catch { /* mock views */ }
  }

  function currentFindQuery(): FindQuery {
    return {
      query: findQueryRef.current,
      caseSensitive: findCaseRef.current,
      regex: findRegexModeRef.current,
      wholeWord: findWholeWordRef.current,
    }
  }

  function currentSearchRequest(revision = findRevisionRef.current): SearchRequest {
    return {
      query: findQueryRef.current,
      caseSensitive: findCaseRef.current,
      regexp: findRegexModeRef.current,
      wholeWord: findWholeWordRef.current,
      revision,
    }
  }

  function validCurrentMatch(textDoc: Text, revision: number): SearchMatch | null {
    const current = activeFindMatchRef.current
    if (!current || current.revision !== revision) return null
    if (current.doc !== undefined && current.doc !== textDoc) return null
    return current
  }

  function clearActiveState() {
    activeFindMatchRef.current = null
    activeWorkerCapturesRef.current = null
    setActiveMatch(null)
  }

  function selectRange(view: EditorView, from: number, to: number) {
    try {
      view.dispatch({ selection: { anchor: from, head: to }, scrollIntoView: true })
    } catch { /* mock views */ }
  }

  function dispatchSingleReplace(view: EditorView, from: number, to: number, insert: string) {
    findRevisionRef.current += 1
    clearActiveState()
    try {
      view.dispatch({
        changes: { from, to, insert },
        selection: { anchor: from, head: from + insert.length },
        scrollIntoView: true,
      })
    } catch { /* mock views */ }
  }

  function runSafeModeWorkerFind(
    view: EditorView,
    textDoc: Text,
    direction: "next" | "prev",
    anchor: number,
    onMatch?: (match: SearchMatch, captures: RegexMatchCaptures) => void,
  ): void {
    const request = currentSearchRequest()
    if (validateSearchRequest(request) !== null) return
    const revision = request.revision
    const closeEpoch = closeEpochRef.current
    setWorkerError(null)
    void getWorkerClient().find({
      doc: textDoc,
      revision,
      source: request.query,
      caseSensitive: request.caseSensitive,
      direction,
      anchor,
    }).then(result => {
      if (
        getView() !== view
        || realTextDoc(view) !== textDoc
        || findRevisionRef.current !== revision
        || closeEpochRef.current !== closeEpoch
      ) {
        return
      }
      if (result.kind === "cancelled") return
      if (result.kind === "timeout") {
        clearActiveState()
        setWorkerError(t("find.status.regexTimeout"))
        return
      }
      if (result.kind === "error") {
        clearActiveState()
        setWorkerError(result.message)
        return
      }
      if (!result.match) {
        clearActiveState()
        setFindIndex(-1)
        return
      }
      const match: SearchMatch = {
        from: result.match.from,
        to: result.match.to,
        revision,
        doc: textDoc,
      }
      const captures = toCaptures(result.match.captures, result.match.groups)
      if (onMatch) {
        onMatch(match, captures)
        return
      }
      activeFindMatchRef.current = match
      activeWorkerCapturesRef.current = { match, captures }
      setActiveMatch(match)
      selectRange(view, match.from, match.to)
    })
  }

  function goFind(direction: "next" | "prev") {
    const view = getView()
    const query = findQueryRef.current
    if (!view || query === "") return
    const textDoc = realTextDoc(view)
    if (textDoc) {
      const request = currentSearchRequest()
      const current = validCurrentMatch(textDoc, request.revision)
      const sel = view.state.selection.main
      const anchor = direction === "next"
        ? (current ? current.to : sel.to)
        : (current ? current.from : sel.from)
      if (isActiveSafeMode() && request.regexp) {
        runSafeModeWorkerFind(view, textDoc, direction, anchor)
        return
      }
      setWorkerError(null)
      const match = direction === "next"
        ? findNextMatch(textDoc, request, anchor)
        : findPreviousMatch(textDoc, request, anchor)
      activeFindMatchRef.current = match
      activeWorkerCapturesRef.current = null
      setActiveMatch(match)
      if (!match) {
        setFindIndex(-1)
        return
      }
      selectRange(view, match.from, match.to)
      return
    }
    let doc: string
    try { doc = view.state.doc.toString() } catch { doc = getDoc() }
    const matches = collectMatches(doc, currentFindQuery())
    if (matches.length === 0) {
      clearActiveState()
      setFindIndex(-1)
      return
    }
    const index = direction === "next"
      ? nextIndex(matches.length, findIndexRef.current)
      : prevIndex(matches.length, findIndexRef.current)
    const match = matches[index]
    const nextMatch: SearchMatch = { from: match.from, to: match.to, revision: findRevisionRef.current }
    activeFindMatchRef.current = nextMatch
    setActiveMatch(nextMatch)
    selectRange(view, match.from, match.to)
    setFindIndex(index)
  }

  function replaceCurrent() {
    const view = getView()
    const query = findQueryRef.current
    if (!view || query === "") return
    try { if (view.state?.readOnly) return } catch { /* mock views */ }
    const textDoc = realTextDoc(view)
    if (textDoc) {
      const request = currentSearchRequest()
      if (isActiveSafeMode() && request.regexp) {
        const cached = activeWorkerCapturesRef.current
        const current = validCurrentMatch(textDoc, request.revision)
        if (cached && current && cached.match === current) {
          dispatchSingleReplace(view, current.from, current.to, expandReplacement(cached.captures, findReplaceRef.current))
          return
        }
        runSafeModeWorkerFind(view, textDoc, "next", view.state.selection.main.head, (match, captures) => {
          try { if (view.state?.readOnly) return } catch { /* mock views */ }
          dispatchSingleReplace(view, match.from, match.to, expandReplacement(captures, findReplaceRef.current))
        })
        return
      }
      const spec = replaceCurrentSpec(view.state, request, activeFindMatchRef.current, findReplaceRef.current)
      if (!spec) return
      findRevisionRef.current += 1
      clearActiveState()
      try { view.dispatch(spec) } catch { /* mock views */ }
      return
    }
    let doc: string
    try { doc = view.state.doc.toString() } catch { doc = getDoc() }
    const matches = collectMatches(doc, currentFindQuery())
    if (matches.length === 0) return

    const index = findIndexRef.current >= 0 && findIndexRef.current < matches.length
      ? findIndexRef.current
      : 0
    const match = matches[index]
    dispatchSingleReplace(view, match.from, match.to, findReplaceRef.current)
  }

  function runSafeModeWorkerReplaceAll(
    view: EditorView,
    textDoc: Text,
    request: SearchRequest,
    replacement: string,
  ): void {
    if (validateSearchRequest(request) !== null) return
    const revision = request.revision
    const closeEpoch = closeEpochRef.current
    setWorkerError(null)
    void getWorkerClient().replaceAll({
      doc: textDoc,
      revision,
      source: request.query,
      caseSensitive: request.caseSensitive,
      replacement,
      maxMatches: MAX_REPLACE_ALL_MATCHES,
    }).then(result => {
      if (
        getView() !== view
        || realTextDoc(view) !== textDoc
        || findRevisionRef.current !== revision
        || closeEpochRef.current !== closeEpoch
        || findReplaceRef.current !== replacement
      ) {
        return
      }
      try { if (view.state?.readOnly) return } catch { /* mock views */ }
      if (result.kind === "cancelled") return
      if (result.kind === "timeout") {
        setWorkerError(t("find.status.regexTimeout"))
        return
      }
      if (result.kind === "error") {
        setWorkerError(result.message)
        return
      }
      if (result.edits.length === 0) return
      const changes = ChangeSet.of(result.edits, textDoc.length)
      findRevisionRef.current += 1
      activeFindMatchRef.current = null
      activeWorkerCapturesRef.current = null
      setActiveMatch(null)
      try { view.dispatch({ changes }) } catch { /* mock views */ }
      if (result.capped) {
        onNotice?.(t("find.replaceAllCapped", {
          max: MAX_REPLACE_ALL_MATCHES.toLocaleString(getDocumentLang()),
        }))
      }
    })
  }

  function replaceEvery() {
    const view = getView()
    const query = findQueryRef.current
    if (!view || query === "") return
    try { if (view.state?.readOnly) return } catch { /* mock views */ }
    const textDoc = realTextDoc(view)
    if (textDoc) {
      const request = currentSearchRequest()
      if (isActiveSafeMode() && request.regexp) {
        runSafeModeWorkerReplaceAll(view, textDoc, request, findReplaceRef.current)
        return
      }
      const result = buildReplaceAll(textDoc, request, findReplaceRef.current)
      if (!result) return
      findRevisionRef.current += 1
      activeFindMatchRef.current = null
      activeWorkerCapturesRef.current = null
      setActiveMatch(null)
      try { view.dispatch({ changes: result.changes }) } catch { /* mock views */ }
      if (result.capped) {
        onNotice?.(t("find.replaceAllCapped", {
          max: MAX_REPLACE_ALL_MATCHES.toLocaleString(getDocumentLang()),
        }))
      }
      return
    }
    let doc: string
    try { doc = view.state.doc.toString() } catch { doc = getDoc() }
    const next = replaceAll(doc, currentFindQuery(), findReplaceRef.current)
    if (next === doc) return
    findRevisionRef.current += 1
    activeFindMatchRef.current = null
    setActiveMatch(null)
    try {
      view.dispatch({ changes: { from: 0, to: doc.length, insert: next } })
    } catch { /* mock views */ }
  }

  function resetSearchOption() {
    findRevisionRef.current += 1
    activeFindMatchRef.current = null
    activeWorkerCapturesRef.current = null
    setActiveMatch(null)
    setWorkerError(null)
    setFindIndex(-1)
  }

  const goFindRef = useRef(goFind)
  const closeFindRef = useRef(closeFind)
  goFindRef.current = goFind
  closeFindRef.current = closeFind

  return {
    open: findOpen,
    query: findQuery,
    replacement: findReplace,
    caseSensitive: findCase,
    regexMode: findRegexMode,
    wholeWord: findWholeWord,
    replaceOpen,
    index: findIndex,
    activeMatch,
    workerError,
    openRef: findOpenRef,
    goRef: goFindRef,
    closeRef: closeFindRef,
    setOpen: setFindOpen,
    setReplaceOpen,
    close: closeFind,
    clearActiveMatch,
    go: goFind,
    replaceCurrent,
    replaceEvery,
    onQuery: query => { resetSearchOption(); setFindQuery(query) },
    onReplacement: setFindReplace,
    onCaseSensitive: value => { resetSearchOption(); setFindCase(value) },
    onRegex: value => { resetSearchOption(); setFindRegexMode(value) },
    onWholeWord: value => { resetSearchOption(); setFindWholeWord(value) },
  }
}
