import { expandReplacement } from "./findReplace"

export type RegexWorkerRequest =
  | { readonly type: "syncStart"; readonly docKey: number }
  | { readonly type: "syncChunk"; readonly docKey: number; readonly chunk: string }
  | { readonly type: "syncEnd"; readonly docKey: number }
  | { readonly type: "clear" }
  | {
      readonly type: "find"
      readonly id: number
      readonly revision: number
      readonly docKey: number
      readonly source: string
      readonly flags: string
      readonly direction: "next" | "prev"
      readonly anchor: number
    }
  | {
      readonly type: "replaceAll"
      readonly id: number
      readonly revision: number
      readonly docKey: number
      readonly source: string
      readonly flags: string
      readonly replacement: string
      readonly maxMatches: number
    }

export interface WorkerRegexMatch {
  readonly from: number
  readonly to: number
  readonly captures: readonly (string | undefined)[]
  readonly groups?: Readonly<Record<string, string | undefined>>
}

export interface WorkerReplaceEdit {
  readonly from: number
  readonly to: number
  readonly insert: string
}

export type RegexWorkerResponse =
  | { readonly type: "result"; readonly id: number; readonly revision: number; readonly match: WorkerRegexMatch | null }
  | {
      readonly type: "replaceAllResult"
      readonly id: number
      readonly revision: number
      readonly edits: readonly WorkerReplaceEdit[]
      readonly capped: boolean
    }
  | { readonly type: "error"; readonly id: number; readonly revision: number; readonly error: string }

export type LegacyRegexWorkerRequest = {
  readonly id: number
  readonly revision: number
  readonly source: string
  readonly flags: string
  readonly text: string
}

export type LegacyRegexWorkerResponse =
  | { readonly id: number; readonly revision: number; readonly match: { readonly from: number; readonly to: number } | null }
  | { readonly id: number; readonly revision: number; readonly error: string }

export type AnyRegexWorkerRequest = RegexWorkerRequest | LegacyRegexWorkerRequest
export type AnyRegexWorkerResponse = RegexWorkerResponse | LegacyRegexWorkerResponse

export interface RegexWorkerState {
  docKey: number
  chunks: string[]
  text: string
}

interface RegexWorkerScope {
  onmessage: ((event: MessageEvent<AnyRegexWorkerRequest>) => void) | null
  postMessage: (response: AnyRegexWorkerResponse) => void
}

function clamp(value: number, limit: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.min(Math.max(0, Math.trunc(value)), limit)
}

function toWorkerMatch(result: RegExpExecArray): WorkerRegexMatch {
  const captures: (string | undefined)[] = Array.from(result)
  const groups = result.groups ? { ...result.groups } : undefined
  return {
    from: result.index,
    to: result.index + result[0].length,
    captures,
    ...(groups ? { groups } : {}),
  }
}

function nextNonEmptyMatch(expression: RegExp, text: string): RegExpExecArray | null {
  let result = expression.exec(text)
  while (result !== null && result[0].length === 0) {
    if (expression.lastIndex >= text.length) return null
    expression.lastIndex += 1
    result = expression.exec(text)
  }
  return result
}

function findNextInText(expression: RegExp, text: string, anchor: number): WorkerRegexMatch | null {
  const start = clamp(anchor, text.length)
  expression.lastIndex = start
  const direct = nextNonEmptyMatch(expression, text)
  if (direct) return toWorkerMatch(direct)
  if (start === 0) return null
  expression.lastIndex = 0
  const wrapped = nextNonEmptyMatch(expression, text)
  if (!wrapped || wrapped.index + wrapped[0].length > start) return null
  return toWorkerMatch(wrapped)
}

function findPrevInText(expression: RegExp, text: string, anchor: number): WorkerRegexMatch | null {
  const stop = clamp(anchor, text.length)
  expression.lastIndex = 0
  let beforeStop: WorkerRegexMatch | null = null
  let lastOverall: WorkerRegexMatch | null = null
  for (;;) {
    const result = nextNonEmptyMatch(expression, text)
    if (!result) break
    const end = result.index + result[0].length
    if (end <= stop) {
      beforeStop = toWorkerMatch(result)
      continue
    }
    if (beforeStop !== null) break
    lastOverall = toWorkerMatch(result)
  }
  return beforeStop ?? lastOverall
}

function collectReplaceAllInText(
  expression: RegExp,
  text: string,
  replacement: string,
  maxMatches: number,
): { readonly edits: readonly WorkerReplaceEdit[]; readonly capped: boolean } {
  const limit = Number.isFinite(maxMatches) ? Math.max(1, Math.trunc(maxMatches)) : 100_000
  expression.lastIndex = 0
  const edits: WorkerReplaceEdit[] = []
  let capped = false
  for (;;) {
    const result = nextNonEmptyMatch(expression, text)
    if (!result) break
    if (edits.length >= limit) {
      capped = true
      break
    }
    edits.push({
      from: result.index,
      to: result.index + result[0].length,
      insert: expandReplacement(result, replacement),
    })
  }
  return { edits, capped }
}

export function handleRegexWorkerMessage(
  state: RegexWorkerState,
  message: RegexWorkerRequest,
): RegexWorkerResponse | null
export function handleRegexWorkerMessage(
  state: RegexWorkerState,
  message: LegacyRegexWorkerRequest,
): LegacyRegexWorkerResponse
export function handleRegexWorkerMessage(
  state: RegexWorkerState,
  message: AnyRegexWorkerRequest,
): AnyRegexWorkerResponse | null
export function handleRegexWorkerMessage(
  state: RegexWorkerState,
  message: AnyRegexWorkerRequest,
): AnyRegexWorkerResponse | null {
  if (!("type" in message)) {
    const { id, revision, source, flags, text } = message
    try {
      const expressionFlags = flags.includes("g") ? flags : `${flags}g`
      const result = nextNonEmptyMatch(new RegExp(source, expressionFlags), text)
      const match = result === null
        ? null
        : { from: result.index, to: result.index + result[0].length }
      return { id, revision, match }
    } catch (error) {
      return {
        id,
        revision,
        error: error instanceof Error ? error.message : String(error),
      }
    }
  }
  if (message.type === "syncStart") {
    state.docKey = message.docKey
    state.chunks = []
    state.text = ""
    return null
  }
  if (message.type === "syncChunk") {
    if (message.docKey === state.docKey) state.chunks.push(message.chunk)
    return null
  }
  if (message.type === "syncEnd") {
    if (message.docKey === state.docKey) {
      state.text = state.chunks.join("")
      state.chunks = []
    }
    return null
  }
  if (message.type === "clear") {
    state.docKey = -1
    state.chunks = []
    state.text = ""
    return null
  }
  if (message.type === "replaceAll") {
    const { id, revision, docKey, source, flags, replacement, maxMatches } = message
    if (docKey !== state.docKey) {
      return { type: "replaceAllResult", id, revision, edits: [], capped: false }
    }
    try {
      const expressionFlags = flags.includes("g") ? flags : `${flags}g`
      const expression = new RegExp(source, expressionFlags)
      const { edits, capped } = collectReplaceAllInText(expression, state.text, replacement, maxMatches)
      return { type: "replaceAllResult", id, revision, edits, capped }
    } catch (error) {
      return {
        type: "error",
        id,
        revision,
        error: error instanceof Error ? error.message : String(error),
      }
    }
  }
  const { id, revision, docKey, source, flags, direction, anchor } = message
  if (docKey !== state.docKey) {
    return { type: "result", id, revision, match: null }
  }
  try {
    const expressionFlags = flags.includes("g") ? flags : `${flags}g`
    const expression = new RegExp(source, expressionFlags)
    const match = direction === "next"
      ? findNextInText(expression, state.text, anchor)
      : findPrevInText(expression, state.text, anchor)
    return { type: "result", id, revision, match }
  } catch (error) {
    return {
      type: "error",
      id,
      revision,
      error: error instanceof Error ? error.message : String(error),
    }
  }
}

// Guard global worker registration so tests in happy-dom/Node can import
// `handleRegexWorkerMessage` directly without overwriting window.onmessage.
if (
  typeof self !== "undefined"
  && typeof (self as unknown as { Window?: unknown }).Window === "undefined"
  && typeof (self as unknown as RegexWorkerScope).postMessage === "function"
) {
  const scope = self as unknown as RegexWorkerScope
  const state: RegexWorkerState = { docKey: -1, chunks: [], text: "" }
  scope.onmessage = event => {
    const response = handleRegexWorkerMessage(state, event.data)
    if (response) scope.postMessage(response)
  }
}
