import { RegExpCursor, SearchCursor } from "@codemirror/search"
import { ChangeSet, Text } from "@codemirror/state"
import type { ChangeSpec, EditorState, TransactionSpec } from "@codemirror/state"
import { expandReplacement, type RegexMatchCaptures } from "./findReplace"
import { createLiteralMatcher, type LiteralMatcher } from "./searchFold"

export { expandReplacement, type RegexMatchCaptures }

export interface SearchRequest {
  readonly query: string
  readonly caseSensitive: boolean
  readonly regexp: boolean
  readonly wholeWord: boolean
  readonly revision: number
}

export interface SearchMatch {
  readonly from: number
  readonly to: number
  readonly revision: number
  readonly doc?: Text
}

export interface MatchCursor {
  next(): SearchMatch | null
}

export const PREVIOUS_SEARCH_INITIAL_WINDOW_CHARS = 256 * 1024
export const MAX_REPLACE_ALL_MATCHES = 100_000

const VIEWPORT_MATCH_LIMIT = 1000
const MAX_POSITION = Number.MAX_SAFE_INTEGER

type AnyCursor = SearchCursor | RegExpCursor

interface OpenedCursor {
  readonly cursor: AnyCursor
  readonly literal: LiteralMatcher | null
}

function clampPosition(value: number, limit: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.min(Math.max(0, Math.trunc(value)), limit)
}

function doubleWidth(width: number): number {
  return width >= MAX_POSITION / 2 ? MAX_POSITION : width * 2
}

function openCursor(
  doc: Text,
  request: SearchRequest,
  from: number,
  to: number,
): OpenedCursor | null {
  if (request.query === "" || to <= from) return null
  if (request.regexp) {
    try {
      return {
        cursor: new RegExpCursor(doc, request.query, { ignoreCase: !request.caseSensitive }, from, to),
        literal: null,
      }
    } catch {
      return null
    }
  }
  const normalize = request.caseSensitive ? undefined : (text: string) => text.toLowerCase()
  return {
    cursor: new SearchCursor(doc, request.query, from, to, normalize),
    literal: createLiteralMatcher(request.query, request.caseSensitive),
  }
}

function wholeWordEdgesMatch(doc: Text, from: number, to: number, query: string): boolean {
  if (/^\w/.test(query) && from > 0 && /\w/.test(doc.sliceString(from - 1, from))) return false
  if (/\w$/.test(query) && to < doc.length && /\w/.test(doc.sliceString(to, to + 1))) return false
  return true
}

interface LocatedMatch {
  readonly from: number
  readonly to: number
  readonly groups: RegExpExecArray | null
}

function advance(
  opened: OpenedCursor,
  doc: Text,
  request: SearchRequest,
): LocatedMatch | null {
  const { cursor, literal } = opened
  for (;;) {
    cursor.next()
    if (cursor.done) return null
    const raw = cursor.value
    if (raw.to <= raw.from) continue
    if (!literal) {
      return {
        from: raw.from,
        to: raw.to,
        groups: "match" in raw ? raw.match : null,
      }
    }
    const accepted = literal(doc, raw.from, raw.to, raw.precise)
    if (!accepted) continue
    if (request.wholeWord && !wholeWordEdgesMatch(doc, accepted.from, accepted.to, request.query)) {
      continue
    }
    return { from: accepted.from, to: accepted.to, groups: null }
  }
}

function locateMatch(
  doc: Text,
  request: SearchRequest,
  from: number,
  to: number,
): LocatedMatch | null {
  const opened = openCursor(
    doc,
    request,
    clampPosition(from, doc.length),
    clampPosition(to, doc.length),
  )
  return opened ? advance(opened, doc, request) : null
}

export function validateSearchRequest(request: SearchRequest): string | null {
  if (!request.regexp || request.query === "") return null
  try {
    new RegExp(request.query)
    return null
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
}

export function createMatchCursor(
  doc: Text,
  request: SearchRequest,
  from: number,
  to: number,
): MatchCursor {
  const opened = openCursor(
    doc,
    request,
    clampPosition(from, doc.length),
    clampPosition(to, doc.length),
  )
  return {
    next(): SearchMatch | null {
      if (!opened) return null
      const match = advance(opened, doc, request)
      if (!match) return null
      return { from: match.from, to: match.to, revision: request.revision, doc }
    },
  }
}

function firstMatch(
  doc: Text,
  request: SearchRequest,
  from: number,
  to: number,
): SearchMatch | null {
  const located = locateMatch(doc, request, from, to)
  return located ? { from: located.from, to: located.to, revision: request.revision, doc } : null
}

function lastMatch(
  doc: Text,
  request: SearchRequest,
  from: number,
  to: number,
): SearchMatch | null {
  const cursor = createMatchCursor(doc, request, from, to)
  let latest: SearchMatch | null = null
  for (;;) {
    const match = cursor.next()
    if (!match) return latest
    latest = match
  }
}

export function findNextMatch(
  doc: Text,
  request: SearchRequest,
  anchor: number,
): SearchMatch | null {
  const start = clampPosition(anchor, doc.length)
  const direct = firstMatch(doc, request, start, doc.length)
  if (direct || start === 0) return direct
  return firstMatch(doc, request, 0, start)
}

// 向左逐窗回溯的扫描：`edge` 是固定右边界，`limit` 是允许触达的最左位置。
// 字面量传非负的 overlap，每轮只扫「新暴露的左区间 + 右重叠」——左边界翻倍推进，
// 已扫过的整段不再重扫，只重扫 overlap 个字符以覆盖跨界匹配。overlap 可以为 0
// （单字符 query），此时窗口依然只覆盖新暴露的左区间。
// 正则传 null，退回累计窗口 [edge - reach, edge)：任意长度的正则没有有限重叠量可以
// 保证不漏匹配，只能每轮从左边界一路扫到 edge。
function scanBackward(
  doc: Text,
  request: SearchRequest,
  edge: number,
  limit: number,
  overlap: number | null,
): SearchMatch | null {
  let reach = PREVIOUS_SEARCH_INITIAL_WINDOW_CHARS
  let right = edge
  for (;;) {
    const from = Math.max(limit, edge - reach)
    const to = overlap === null ? edge : Math.min(edge, right + overlap)
    const match = lastMatch(doc, request, from, to)
    if (match) return match
    if (from === limit) return null
    right = from
    reach = doubleWidth(reach)
  }
}

// 重叠量必须按 SearchCursor 自己的归一化契约算（NFKD，非区分大小写时再 toLowerCase），
// 而不是原始 query.length：预组合 `é` 归一化后是 `e` + U+0301 两个码元，按 1 算的
// query.length - 1 = 0 会让跨窗口边界的分解式匹配被切掉。
export function literalOverlap(request: SearchRequest): number {
  const normalized = request.caseSensitive
    ? request.query.normalize("NFKD")
    : request.query.normalize("NFKD").toLowerCase()
  return Math.max(0, normalized.length - 1)
}

export function findPreviousMatch(
  doc: Text,
  request: SearchRequest,
  anchor: number,
): SearchMatch | null {
  const stop = clampPosition(anchor, doc.length)
  const overlap = request.regexp ? null : literalOverlap(request)
  const backward = scanBackward(doc, request, stop, 0, overlap)
  if (backward || doc.length <= stop) return backward
  return scanBackward(doc, request, doc.length, stop, overlap)
}

export function matchStillValid(doc: Text, request: SearchRequest, match: SearchMatch): boolean {
  if (match.revision !== request.revision) return false
  if (match.doc !== undefined && match.doc !== doc) return false
  if (match.from < 0 || match.to > doc.length || match.to <= match.from) return false
  const current = createMatchCursor(doc, request, match.from, match.to).next()
  return current !== null && current.from === match.from && current.to === match.to
}

export function collectViewportMatches(
  doc: Text,
  request: SearchRequest,
  ranges: readonly { readonly from: number; readonly to: number }[],
  limit: number = VIEWPORT_MATCH_LIMIT,
): readonly SearchMatch[] {
  const cap = Number.isFinite(limit) ? Math.max(0, Math.trunc(limit)) : VIEWPORT_MATCH_LIMIT
  const matches: SearchMatch[] = []
  for (const range of ranges) {
    if (matches.length >= cap) break
    const cursor = createMatchCursor(doc, request, range.from, range.to)
    for (;;) {
      if (matches.length >= cap) return matches
      const match = cursor.next()
      if (!match) break
      matches.push(match)
    }
  }
  return matches
}

function replacementText(
  request: SearchRequest,
  groups: RegexMatchCaptures | null,
  replacement: string,
): string {
  if (!request.regexp || !groups) return replacement
  return expandReplacement(groups, replacement)
}

export function replaceCurrentSpec(
  state: EditorState,
  request: SearchRequest,
  active: SearchMatch | null,
  replacement: string,
): TransactionSpec | null {
  const doc = state.doc
  const located = active
    && active.revision === request.revision
    && (active.doc === undefined || active.doc === doc)
    ? locateMatch(doc, request, active.from, active.to)
    : null
  let target = located && active && located.from === active.from && located.to === active.to
    ? located
    : null
  if (!target) {
    const next = findNextMatch(doc, request, state.selection.main.head)
    if (!next) return null
    const fallback = locateMatch(doc, request, next.from, next.to)
    if (!fallback || fallback.from !== next.from || fallback.to !== next.to) return null
    target = fallback
  }
  const insert = replacementText(request, target.groups, replacement)
  return {
    changes: { from: target.from, to: target.to, insert },
    selection: { anchor: target.from, head: target.from + insert.length },
    scrollIntoView: true,
  }
}

export interface ReplaceAllResult {
  readonly changes: ChangeSet
  readonly replacements: number
  readonly revision: number
  readonly capped: boolean
}

export function buildReplaceAll(
  doc: Text,
  request: SearchRequest,
  replacement: string,
  maxMatches: number = MAX_REPLACE_ALL_MATCHES,
): ReplaceAllResult | null {
  const opened = openCursor(doc, request, 0, doc.length)
  if (!opened) return null
  const limit = Number.isFinite(maxMatches) ? Math.max(1, Math.trunc(maxMatches)) : MAX_REPLACE_ALL_MATCHES
  const changes: ChangeSpec[] = []
  let capped = false
  for (;;) {
    const match = advance(opened, doc, request)
    if (!match) break
    if (changes.length >= limit) {
      capped = true
      break
    }
    changes.push({
      from: match.from,
      to: match.to,
      insert: replacementText(request, match.groups, replacement),
    })
  }
  if (changes.length === 0) return null
  return {
    changes: ChangeSet.of(changes, doc.length),
    replacements: changes.length,
    revision: request.revision,
    capped,
  }
}
