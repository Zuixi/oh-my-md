import { syntaxTree } from "@codemirror/language"
import type { EditorState } from "@codemirror/state"
import type { Parser, SyntaxNode } from "@lezer/common"
import { headingSlug } from "../links"
import { markdownLanguageSupport } from "../parse/markdown"
import { TextInput } from "../parse/textInput"
import {
  referenceContextForTree,
  snapshotReferenceContext,
  type MarkdownReferenceContext,
} from "../semantic/references"

const EXPORT_ASYNC_CONCURRENCY = 6
const EXPORT_PARSE_SLICE_MS = 12
const ADVANCE_CHECK_INTERVAL = 16

export interface ExportContext {
  readonly topNode: SyntaxNode
  readonly refs: MarkdownReferenceContext
  readonly nextHeadingId: (plainText: string) => string
  readonly schedule: <T>(task: () => Promise<T>) => Promise<T>
  readonly markMathFromHtml: (html: string) => string
  readonly hasMath: () => boolean
}

export interface PrepareExportAsyncOptions {
  readonly budgetMs?: number
  readonly now?: () => number
  readonly yieldSlice?: () => Promise<void>
}

let detachedParser: Parser | null = null

function defaultYieldSlice(): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, 0))
}

function getDetachedParser(): Parser {
  detachedParser ??= markdownLanguageSupport().language.parser
  return detachedParser
}

function createConcurrencyLimiter(limit: number): <T>(task: () => Promise<T>) => Promise<T> {
  let active = 0
  const queue: Array<() => void> = []

  const release = (): void => {
    active -= 1
    const next = queue.shift()
    if (next) next()
  }

  const runNow = <T>(task: () => Promise<T>): Promise<T> => {
    active += 1
    try {
      return task().finally(release)
    } catch (error) {
      release()
      return Promise.reject(error)
    }
  }

  return <T>(task: () => Promise<T>): Promise<T> => {
    if (active < limit) return runNow(task)
    return new Promise<T>((resolve, reject) => {
      queue.push(() => {
        runNow(task).then(resolve, reject)
      })
    })
  }
}

function buildExportContext(topNode: SyntaxNode, refs: MarkdownReferenceContext): ExportContext {
  let mathPresent = false
  return {
    topNode,
    refs,
    nextHeadingId: createHeadingIdGenerator(),
    schedule: createConcurrencyLimiter(EXPORT_ASYNC_CONCURRENCY),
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
  const fullTree = getDetachedParser().parse(new TextInput(state.doc))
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
  const parse = getDetachedParser().startParse(new TextInput(state.doc))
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
