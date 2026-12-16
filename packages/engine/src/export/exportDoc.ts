import { syntaxTree } from "@codemirror/language"
import type { EditorState } from "@codemirror/state"
import type { SyntaxNode } from "@lezer/common"
import { headingSlug } from "../links"
import { markdownStructureParser } from "../parse/markdownStructure"
import { TextInput } from "../parse/textInput"
import {
  referenceContextForTree,
  snapshotReferenceContext,
  type MarkdownReferenceContext,
} from "../semantic/references"

const EXPORT_ASYNC_CONCURRENCY = 6
const EXPORT_PARSE_SLICE_MS = 12
const ADVANCE_CHECK_INTERVAL = 16
const DROPPED = Symbol("export-task-dropped")

export interface CancelExportOptions {
  readonly rejectPending?: boolean
}

export interface ExportContext {
  readonly topNode: SyntaxNode
  readonly refs: MarkdownReferenceContext
  readonly nextHeadingId: (plainText: string) => string
  readonly schedule: <T>(task: () => Promise<T>) => Promise<T>
  readonly cancel: (reason?: unknown, options?: CancelExportOptions) => void
  readonly markMathFromHtml: (html: string) => string
  readonly hasMath: () => boolean
}

export interface PrepareExportAsyncOptions {
  readonly budgetMs?: number
  readonly now?: () => number
  readonly yieldSlice?: () => Promise<void>
}

interface QueueItem {
  readonly task: () => Promise<unknown>
  readonly resolve: (value: unknown) => void
  readonly reject: (reason: unknown) => void
}

interface ConcurrencyLimiter {
  readonly schedule: <T>(task: () => Promise<T>) => Promise<T>
  readonly cancel: (reason?: unknown, options?: CancelExportOptions) => void
}

function defaultYieldSlice(): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, 0))
}

function createConcurrencyLimiter(limit: number): ConcurrencyLimiter {
  let active = 0
  let cancelled = false
  let dropPending = false
  let cancelReason: unknown = undefined
  let queueHead = 0
  const queue: Array<QueueItem | undefined> = []

  const cancel = (reason?: unknown, options?: CancelExportOptions): void => {
    const rejectPending = options?.rejectPending ?? true
    if (!cancelled) {
      cancelled = true
      dropPending = !rejectPending
      cancelReason = reason ?? new Error("Export cancelled")
    }
    while (queueHead < queue.length) {
      const item = queue[queueHead]
      queue[queueHead] = undefined
      queueHead += 1
      if (item && rejectPending) item.reject(cancelReason)
    }
    queue.length = 0
    queueHead = 0
  }

  const drain = (): void => {
    while (!cancelled && active < limit && queueHead < queue.length) {
      const item = queue[queueHead]
      queue[queueHead] = undefined
      queueHead += 1
      if (queueHead === queue.length) {
        queue.length = 0
        queueHead = 0
      }
      if (!item) continue
      active += 1
      // Dispatch asynchronously via microtask so synchronous throws never recurse
      // through drain() and mid-walk failures can cancel before any task starts.
      Promise.resolve()
        .then(() => {
          if (cancelled) {
            if (dropPending) return DROPPED
            throw cancelReason
          }
          try {
            return item.task()
          } catch (error) {
            cancel(error)
            throw error
          }
        })
        .then(
          value => {
            active -= 1
            if (value === DROPPED) return
            item.resolve(value)
            drain()
          },
          error => {
            active -= 1
            cancel(error)
            item.reject(error)
          },
        )
    }
  }

  const schedule = <T>(task: () => Promise<T>): Promise<T> => {
    if (cancelled) {
      return dropPending ? new Promise<T>(() => {}) : Promise.reject(cancelReason)
    }
    return new Promise<T>((resolve, reject) => {
      queue.push({
        task: task as () => Promise<unknown>,
        resolve: resolve as (value: unknown) => void,
        reject,
      })
      drain()
    })
  }

  return { schedule, cancel }
}

function buildExportContext(topNode: SyntaxNode, refs: MarkdownReferenceContext): ExportContext {
  let mathPresent = false
  const limiter = createConcurrencyLimiter(EXPORT_ASYNC_CONCURRENCY)
  return {
    topNode,
    refs,
    nextHeadingId: createHeadingIdGenerator(),
    schedule: limiter.schedule,
    cancel: limiter.cancel,
    markMathFromHtml(html: string): string {
      if (html.includes('class="katex')) mathPresent = true
      return html
    },
    hasMath(): boolean {
      return mathPresent
    },
  }
}

export function prepareExportDocument(state: EditorState): ExportContext {
  const liveTree = syntaxTree(state)
  if (liveTree.length >= state.doc.length) {
    return buildExportContext(liveTree.topNode, snapshotReferenceContext(state))
  }
  // HTML export never inspects nested code language ASTs, so the structure-only
  // Markdown parser matches the full outer tree without running nested grammars.
  const fullTree = markdownStructureParser().parse(new TextInput(state.doc))
  return buildExportContext(
    fullTree.topNode,
    referenceContextForTree(fullTree, state.doc.length, (from, to) => state.doc.sliceString(from, to)),
  )
}

/**
 * Prepares an export AST and reference index without blocking the main thread
 * on large documents: streams the CodeMirror rope through `TextInput` and
 * yields between time-budgeted parser slices.
 */
export async function prepareExportDocumentAsync(
  state: EditorState,
  options: PrepareExportAsyncOptions = {},
): Promise<ExportContext> {
  const liveTree = syntaxTree(state)
  if (liveTree.length >= state.doc.length) {
    return buildExportContext(liveTree.topNode, snapshotReferenceContext(state))
  }
  const parse = markdownStructureParser().startParse(new TextInput(state.doc))
  const budgetMs = Math.max(0, options.budgetMs ?? EXPORT_PARSE_SLICE_MS)
  const now = options.now ?? (() => performance.now())
  const yieldSlice = options.yieldSlice ?? defaultYieldSlice

  let deadline = now() + budgetMs
  let iterations = 0
  for (;;) {
    const tree = parse.advance()
    if (tree) {
      return buildExportContext(
        tree.topNode,
        referenceContextForTree(tree, state.doc.length, (from, to) => state.doc.sliceString(from, to)),
      )
    }
    iterations += 1
    if (iterations % ADVANCE_CHECK_INTERVAL === 0 && now() >= deadline) {
      await yieldSlice()
      deadline = now() + budgetMs
    }
  }
}

export function mapRendered(
  value: string | Promise<string>,
  fn: (rendered: string) => string,
): string | Promise<string> {
  return typeof value === "string" ? fn(value) : value.then(fn)
}

export function joinRendered(
  parts: readonly (string | Promise<string>)[],
): string | Promise<string> {
  for (let i = 0; i < parts.length; i++) {
    if (typeof parts[i] !== "string") {
      return Promise.all(parts).then(resolved => resolved.join(""))
    }
  }
  return (parts as readonly string[]).join("")
}

function createHeadingIdGenerator(): (plainText: string) => string {
  const seen = new Map<string, number>()
  return (plainText: string): string => {
    const base = headingSlug(plainText)
    if (!base) return ""
    const count = seen.get(base) ?? 0
    seen.set(base, count + 1)
    return count === 0 ? base : `${base}-${count}`
  }
}

export function taskCheckboxHtml(raw: string): string {
  const checked = /^\[[xX]\]$/.test(raw.trim())
  return checked
    ? '<input type="checkbox" class="omd-task-checkbox" disabled checked> '
    : '<input type="checkbox" class="omd-task-checkbox" disabled> '
}

export function footnoteIdFromRef(raw: string): string {
  return raw.slice(2, -1).trim()
}

export function footnoteIdFromDef(node: SyntaxNode, state: EditorState): string {
  const mark = node.getChild("FootnoteMark")
  if (!mark) return ""
  const raw = state.doc.sliceString(mark.from, mark.to).trim()
  const match = /^\[\^([^\]]+)\]:?$/.exec(raw)
  return match?.[1]?.trim() ?? ""
}

export function footnoteSlug(id: string): string {
  return encodeURIComponent(id.toLowerCase())
}
