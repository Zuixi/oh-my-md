import { syntaxTree, syntaxTreeAvailable } from "@codemirror/language"
import {
  CharCategory,
  Compartment,
  EditorSelection,
  Prec,
  StateEffect,
  type EditorState,
  type Extension,
  type SelectionRange,
  type TransactionSpec,
} from "@codemirror/state"
import { EditorView, keymap } from "@codemirror/view"
import type { SyntaxNode } from "@lezer/common"
import { inVerbatim } from "../parse/verbatim"

export { inVerbatim, VERBATIM_NODES } from "../parse/verbatim"

// 引擎自研的 Markdown 感知自动配对（spec 2026-10-02-auto-pair-design）。stock
// `closeBrackets` 三处 AGENTS 明文禁止：它的 token 表与上下文模型都是「猜编程语言字符串」，
// 而 omd 要的是「括号/引号全上下文保留、Markdown 标记仅在正文生效」。
//
// 三个 spec 函数是纯函数：只**返回** TransactionSpec | null，绝不 dispatch、不碰
// EditorView（§4.5 纯函数契约）。唯一 dispatcher 是 autoPairExtension 里的适配层 ——
// 「任一 range 不满足即整体放弃」因此物理上不可能产生局部改写（D10）。

export interface AutoPairOptions {
  /** `(` `[` `{` — 全部上下文（含代码块/行内代码/数学/前导元数据）。 */
  readonly brackets: boolean
  /** `"` 与 `'`（`'` 另有前一字符门控）。 */
  readonly quotes: boolean
  /** `*` `_` `` ` `` `$` — 仅正文（§4.4）。 */
  readonly markdownSyntax: boolean
}

export const DEFAULT_AUTO_PAIR: AutoPairOptions = {
  brackets: true,
  quotes: true,
  markdownSyntax: true,
}

/** D8：CM6 的 `)]}:;>` 加上 CJK 句读与闭符号。有意的超集，必须具名维护。 */
export const CLOSE_BEFORE = ")]}:;>，。、；：！？）】》”’"

/** D11：行首只有这两个有块结构风险（`*` 变列表项、`$` 进 MathBlock）。 */
export const EMPTY_LINE_MARKERS = new Set(["*", "$"])

export const BRACKET_PAIRS: Record<string, string> = { "(": ")", "[": "]", "{": "}" }
export const QUOTE_PAIRS: Record<string, string> = { '"': '"', "'": "'" }
export const MARKER_PAIRS: Record<string, string> = { "*": "*", "_": "_", "`": "`", "$": "$" }

/**
 * 当前上下文里真正生效的闭合符（D12：verbatim 下不含 T2 标记）。
 * 成对删除一律传 verbatim = false —— 成对删除刻意不过滤上下文（规则 4）。
 */
function activeClosers(options: AutoPairOptions, verbatim: boolean): Set<string> {
  const closers = new Set<string>()
  if (options.brackets) for (const close of Object.values(BRACKET_PAIRS)) closers.add(close)
  if (options.quotes) for (const close of Object.values(QUOTE_PAIRS)) closers.add(close)
  if (options.markdownSyntax && !verbatim) {
    for (const marker of Object.values(MARKER_PAIRS)) closers.add(marker)
  }
  return closers
}

/**
 * D12 的两个候选集，在 `options` 固定的地方一次算好（`autoPairExtension` 闭包持有）——
 * 逐键路径不再为每个字符新建 Set。
 * `all`：T1 + 启用中的 T2 标记（非 verbatim range，也是成对删除的集合）；
 * `textOnly`：仅 T1 —— verbatim 上下文里仍然生效的闭合符。语义与 D12 完全一致。
 */
interface CloserSets {
  readonly all: Set<string>
  readonly textOnly: Set<string>
}

function closerSets(options: AutoPairOptions): CloserSets {
  return { all: activeClosers(options, false), textOnly: activeClosers(options, true) }
}

/** 括号：`BRACKET_PAIRS[prev] === next`；引号与标记：`prev === next`；均需对应开关开启。 */
function isMatchingOpen(prev: string, next: string, options: AutoPairOptions): boolean {
  if (options.brackets && BRACKET_PAIRS[prev] === next) return true
  if (options.quotes && QUOTE_PAIRS[prev] === next) return true
  return options.markdownSyntax && MARKER_PAIRS[prev] === next
}

const WORD_BEFORE_APOSTROPHE = /[\p{L}\p{N}\p{M}]/u
const BLOCK_VERBATIM_NODES = new Set(["FencedCode", "CodeBlock", "MathBlock", "FrontMatter"])

/** True when `pos` is preceded by an odd number of backslashes (i.e. escaped). */
function isEscaped(state: EditorState, pos: number): boolean {
  let slashes = 0
  let at = pos
  while (at > 0 && state.doc.sliceString(at - 1, at) === "\\") {
    slashes++
    at--
  }
  return slashes % 2 === 1
}

/**
 * True when `pos` sits right before the single-character closing delimiter of a
 * closed `InlineCode` (`CodeMark` length 1) or `InlineMath` (`MathMark` length 1)
 * outside any block verbatim host. Multi-backtick closers (e.g. ``a``) return false
 * so typing one backtick never half-skips into the closing run.
 */
function atSingleDelimiterInlineCloser(state: EditorState, pos: number, text: string): boolean {
  if (text !== "`" && text !== "$") return false
  if (!syntaxTreeAvailable(state, pos + 1)) return false
  const targetNode = text === "`" ? "InlineCode" : "InlineMath"
  const markName = text === "`" ? "CodeMark" : "MathMark"
  let inlineNode: SyntaxNode | null = null
  for (let node: SyntaxNode | null = syntaxTree(state).resolveInner(pos, 1); node; node = node.parent) {
    if (BLOCK_VERBATIM_NODES.has(node.name)) return false
    if (!inlineNode && node.name === targetNode) inlineNode = node
  }
  if (!inlineNode) return false
  let closeMark: SyntaxNode | null = null
  for (let child = inlineNode.lastChild; child; child = child.prevSibling) {
    if (child.name === markName) {
      closeMark = child
      break
    }
  }
  if (!closeMark) return false
  return closeMark.from === pos && closeMark.to === inlineNode.to && closeMark.to - closeMark.from === 1
}

/** Per-range gate for Rule 1 insertion; any failing range bails out of all ranges (D10). */
function rangeAccepts(
  state: EditorState,
  range: SelectionRange,
  text: string,
  isMarker: boolean,
): boolean {
  if (!range.empty) return false  // v1 does not wrap selections (D7 / Task 4)
  if (isEscaped(state, range.from)) return false
  const prev = range.from > 0 ? state.doc.sliceString(range.from - 1, range.from) : ""
  if (text === "'" && WORD_BEFORE_APOSTROPHE.test(prev)) return false
  const next = state.doc.sliceString(range.to, range.to + 1)
  if (next && !/\s/.test(next) && !CLOSE_BEFORE.includes(next)) return false
  if (isMarker) {
    if (prev === text) return false  // 2a: lets users type `**bold**` naturally
    if (EMPTY_LINE_MARKERS.has(text)) {  // 2b (D11, `*` and `$` only)
      const line = state.doc.lineAt(range.from)
      if (line.text.slice(0, range.from - line.from).trim() === "") return false
    }
    if (inVerbatim(state, range.from)) return false  // §4.4
  }
  return true
}

/** 规则 1 — 插入：返回 spec 或 null；不适用时交给 CM 默认管线（裸字符给所有光标）。 */
export function autoPairSpec(
  state: EditorState,
  from: number,
  to: number,
  text: string,
  options: AutoPairOptions,
): TransactionSpec | null {
  if (state.readOnly || text.length !== 1) return null
  // DOM diff 只对应聚焦（主）range —— CM6 自身也这么比（§4.5）。
  const main = state.selection.main
  if (main.from !== from || main.to !== to) return null
  const isMarker = !!MARKER_PAIRS[text]
  const enabled = isMarker
    ? options.markdownSyntax
    : (options.brackets && !!BRACKET_PAIRS[text]) || (options.quotes && !!QUOTE_PAIRS[text])
  if (!enabled) return null
  const close = BRACKET_PAIRS[text] ?? text
  let bailed = false
  const spec = state.changeByRange(range => {
    if (!rangeAccepts(state, range, text, isMarker)) {
      bailed = true
      return { range }
    }
    return {
      changes: { from: range.from, to: range.to, insert: text + close },
      range: EditorSelection.cursor(range.from + 1),
    }
  })
  if (bailed) return null  // 交回默认插入：所有光标都拿到裸字符（D10）
  // scrollIntoView 对齐 CM 自家 handleOpen：默认输入管线（`input.ts` 的
  // `startState.update(tr, { userEvent, scrollIntoView: true })`）会在插入后把光标滚进视口，
  // 被我们拦截后这条不能再丢 —— 视口底边敲配对符、或插入闭合符让行变高时尤其可见。
  return {
    changes: spec.changes,
    selection: spec.selection,
    userEvent: "input.type",
    scrollIntoView: true,
  }
}

/**
 * 规则 3 — 无状态跳越：后接字符与输入相同，且其后一个不是词字符（CM6 charCategorizer）。
 * 必须先于插入判定，否则 `*bold*` 的收尾会变成 `*bold**`。
 */
export function autoPairTypeOverSpec(
  state: EditorState,
  from: number,
  to: number,
  text: string,
  options: AutoPairOptions,
): TransactionSpec | null {
  return typeOverSpec(state, from, to, text, closerSets(options))
}

/** 同 `autoPairTypeOverSpec`，但复用调用方预先算好的 D12 候选集（逐键路径）。 */
function typeOverSpec(
  state: EditorState,
  from: number,
  to: number,
  text: string,
  closers: CloserSets,
): TransactionSpec | null {
  if (state.readOnly || text.length !== 1) return null
  const main = state.selection.main
  if (main.from !== from || main.to !== to) return null
  if (!closers.all.has(text)) return null
  const isMarker = !!MARKER_PAIRS[text]
  let bailed = false
  const spec = state.changeByRange(range => {
    if (!range.empty) {
      bailed = true
      return { range }
    }
    // D12: markers inside verbatim hosts are literal except at a single-delimiter
    // InlineCode / InlineMath closing mark (never inside FencedCode/MathBlock or multi-backticks).
    const inlineCloser = isMarker && atSingleDelimiterInlineCloser(state, range.to, text)
    const verbatim = isMarker && !inlineCloser && inVerbatim(state, range.from)
    if (!(verbatim ? closers.textOnly : closers.all).has(text)) {
      bailed = true
      return { range }
    }
    if (state.doc.sliceString(range.to, range.to + 1) !== text) {
      bailed = true
      return { range }
    }
    // Backslashes do not escape backticks inside CommonMark code spans, so only
    // refuse escaped closers outside a single-tick InlineCode closing delimiter.
    if (!(inlineCloser && text === "`") && isEscaped(state, range.to)) {
      bailed = true
      return { range }
    }
    const after = state.doc.sliceString(range.to + 1, range.to + 2)
    if (after && state.charCategorizer(range.to + 1)(after) === CharCategory.Word) {
      bailed = true
      return { range }
    }
    return { range: EditorSelection.cursor(range.from + 1) }
  })
  if (bailed) return null
  return { selection: spec.selection, userEvent: "input.type", scrollIntoView: true }
}

/**
 * 规则 4 — 成对删除（Backspace）。刻意不做 `inVerbatim` 过滤（D12 的例外，对齐 CM6
 * deleteBracketPair）：删除是用户主动按键，多删一个符合代码编辑器预期，一次 Undo 可回退。
 */
export function deletePairSpec(state: EditorState, options: AutoPairOptions): TransactionSpec | null {
  if (state.readOnly) return null
  let bailed = false
  const spec = state.changeByRange(range => {
    if (!range.empty) {
      bailed = true
      return { range }
    }
    const prev = range.from > 0 ? state.doc.sliceString(range.from - 1, range.from) : ""
    const next = state.doc.sliceString(range.to, range.to + 1)
    if (!isMatchingOpen(prev, next, options)) {
      bailed = true
      return { range }
    }
    return {
      changes: { from: range.from - 1, to: range.to + 1, insert: "" },
      range: EditorSelection.cursor(range.from - 1),
    }
  })
  if (bailed) return null
  return {
    changes: spec.changes,
    selection: spec.selection,
    userEvent: "delete.backward",
    scrollIntoView: true,
  }
}

/** 三开关的热切换槽；装配点见 `packages/engine/src/index.ts`（不经 barrel 导出）。 */
export const autoPairCompartment = new Compartment()

/** 输入层适配：inputHandler（跳越优先于插入）+ Prec.high Backspace。 */
export function autoPairExtension(options: AutoPairOptions): Extension {
  // D12 的两个候选集按 options 只算一次（reconfigure 时重建），逐键路径零 Set 分配。
  const closers = closerSets(options)
  return [
    EditorView.inputHandler.of((view, from, to, text) => {
      if (view.composing || view.compositionStarted || view.state.readOnly) return false
      const spec = typeOverSpec(view.state, from, to, text, closers)
        ?? autoPairSpec(view.state, from, to, text, options)
      if (!spec) return false
      view.dispatch(spec)
      return true
    }),
    // Prec.high：desktop 的 defaultKeymap 在 editorExtensions() 之前注册，
    // 同优先级先注册者胜；不适用时必须 return false，让 skipAtomic / deleteCharBackward 接手。
    Prec.high(keymap.of([{
      key: "Backspace",
      run: target => {
        const spec = deletePairSpec(target.state, options)
        if (!spec) return false
        target.dispatch(spec)
        return true
      },
    }])),
  ]
}

/** 热切换三个开关（desktop 设置面板经 `@omd/engine` 导出的 setAutoPair 调用）。 */
export function setAutoPair(options: AutoPairOptions): StateEffect<unknown> {
  return autoPairCompartment.reconfigure(autoPairExtension(options))
}
