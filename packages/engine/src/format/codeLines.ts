import type { ChangeSpec, Extension, Line } from "@codemirror/state"
import { Prec, StateEffect, StateField, type EditorState, type TransactionSpec } from "@codemirror/state"
import { syntaxTree } from "@codemirror/language"
import { keymap, type Command, type EditorView } from "@codemirror/view"
import { lineContentStart } from "./blockPrefix"

// 围栏代码**内容行**的续行与缩进。
//
// 为什么单独一层：引用内的代码内容行带行块前缀（`> `），而 @codemirror/lang-markdown
// 的 insertNewlineContinueMarkup 在 FencedCode 内主动 bail（getContext 遇到
// FencedCode 直接 return），于是这些行落到别的命令手里 —— 结果要么只补前缀、丢掉
// 代码缩进（新行与上一行不对齐），要么把光标留在上一行（插入点正好在光标处时
// CodeMirror 的默认映射不移动光标）。本模块只认「围栏内容行」这一种行，其余行返回
// null 让 continueFence / continueQuote / continueList / 宿主命令各自接管。
//
// 判定必须严格，否则会抢走开围栏行（continueFence 要补全闭合围栏）与闭围栏行
// （编辑态由 line:omd-codeblock-num 折叠）：光标行含 CodeMark 一律让位。

const INDENT_UNIT = "  "
// 光标前的内容以开括号/冒号结尾 → 新行再缩进一级（IDE 手感的最小启发式）。
// 完整的语言感知缩进应走 indentService，但 markdown 只声明 Document: () => null，
// 嵌套语言在 IndentContext 里也拿不到节点属性（实测 getIndentation 在围栏内恒为
// null，见 docs/memory/gotchas-engine.md「围栏内没有缩进服务」）。
const OPENS_BLOCK = /[{([:]$/

export interface CodeContentLine {
  readonly line: Line
  /** 行块前缀原文（引用/列表标记 + 后随空白）；无前缀时为空串。 */
  readonly prefix: string
  /** 去掉前缀后的代码内容。 */
  readonly content: string
}

/** 从行尾向前一字符解析：行首可能落在 QuoteMark 上（同 fences.ts 的注释）。 */
function fencedCodeAt(state: EditorState, line: Line) {
  let node = syntaxTree(state).resolveInner(Math.max(line.from, line.to - 1), 1)
  while (node && node.name !== "FencedCode") {
    if (!node.parent) return null
    node = node.parent
  }
  return node
}

export function codeContentLine(state: EditorState): CodeContentLine | null {
  const main = state.selection.main
  if (!main.empty) return null
  const line = state.doc.lineAt(main.head)
  const fence = fencedCodeAt(state, line)
  if (!fence) return null
  for (let child = fence.firstChild; child; child = child.nextSibling) {
    if (child.name === "CodeMark" && state.doc.lineAt(child.from).number === line.number) return null
  }
  // 前缀边界 = 标记 + 恰好一个后随空白；其余空白属于**代码缩进**而不是前缀，
  // 否则 Tab/Shift-Tab 改不到缩进（会被前缀吞掉），"与上一行对齐"也只是碰巧。
  const end = lineContentStart(state, line)
  return { line, prefix: state.doc.sliceString(line.from, end), content: state.doc.sliceString(end, line.to) }
}

/** 新行内容缩进：默认复制当前行的前导空白（与上一行对齐），开括号结尾再进一级。 */
function nextIndent(content: string, caretInContent: number): string {
  const base = /^[ \t]*/.exec(content)?.[0] ?? ""
  if (OPENS_BLOCK.test(content.slice(0, caretInContent).trimEnd())) return `${base}${INDENT_UNIT}`
  return base
}

function contentStartOf(info: CodeContentLine): number {
  return info.line.from + info.prefix.length
}

const markCodeExitBlankLine = StateEffect.define<number>()

/**
 * Tracks a blank final content line created by pressing Enter immediately before a
 * closing fence. Only an immediate second Enter removes that line; any intervening
 * edit or cursor movement clears this marker so pre-existing blank lines are preserved.
 */
const codeExitBlankLineField = StateField.define<number | null>({
  create: () => null,
  update(value, tr) {
    for (const effect of tr.effects) {
      if (effect.is(markCodeExitBlankLine)) return effect.value
    }
    if (tr.docChanged || tr.selection) return null
    return value
  },
})

function closingFenceLine(state: EditorState, line: Line): Line | null {
  const fence = fencedCodeAt(state, line)
  if (!fence) return null
  for (let child = fence.firstChild; child; child = child.nextSibling) {
    if (child.name !== "CodeMark") continue
    const markLine = state.doc.lineAt(child.from)
    if (markLine.number === line.number + 1) return markLine
  }
  return null
}

function exitCodeBlockSpec(state: EditorState, info: CodeContentLine): TransactionSpec | null {
  if (state.selection.main.head !== info.line.to || info.content.trim() !== "") return null
  const closingLine = closingFenceLine(state, info.line)
  if (!closingLine) return null

  const removeBlankLine = state.field(codeExitBlankLineField, false) === info.line.number
    && info.line.number > 1
  const blankRemovalFrom = info.line.from - 1
  const blankRemovalLen = removeBlankLine ? info.line.to - blankRemovalFrom : 0
  const changes: ChangeSpec[] = removeBlankLine
    ? [{ from: blankRemovalFrom, to: info.line.to, insert: "" }]
    : []

  if (closingLine.number < state.doc.lines) {
    const next = state.doc.line(closingLine.number + 1)
    if (next.text.startsWith(info.prefix) && next.text.slice(info.prefix.length).trim() === "") {
      return {
        ...(changes.length > 0 ? { changes } : {}),
        selection: { anchor: next.to - blankRemovalLen },
        scrollIntoView: true,
      }
    }
  }
  const insert = `\n${info.prefix}`
  changes.push({ from: closingLine.to, to: closingLine.to, insert })
  return {
    changes,
    selection: { anchor: closingLine.to - blankRemovalLen + insert.length },
    scrollIntoView: true,
  }
}

function dispatchSpec(spec: (state: EditorState) => TransactionSpec | null): Command {
  return target => {
    // readOnly 是建议性 facet：keymap 命令直接 dispatch 会绕过输入拦截。
    if (target.state.readOnly) return false
    const result = spec(target.state)
    if (!result) return false
    target.dispatch(result)
    return true
  }
}

/**
 * 代码内容行回车：插入换行 + 行块前缀 + 内容缩进，并把光标显式放到新行内容起点。
 * 光标落在前缀内部时按内容起点切分（与前缀内回车不得复制标记后空格同理）。
 */
export function continueCodeLineSpec(state: EditorState): TransactionSpec | null {
  const info = codeContentLine(state)
  if (!info) return null
  const exit = exitCodeBlockSpec(state, info)
  if (exit) return exit
  const contentStart = contentStartOf(info)
  const at = Math.max(state.selection.main.head, contentStart)
  const caretInContent = Math.min(info.content.length, Math.max(0, at - contentStart))
  // 光标正好夹在一对相邻的 `{` `}` 之间（auto-pair 的产物）：另起两行，内行再缩进
  // 一级，闭合花括号留在与 `{` 同列的开括号行 —— 就地保留它，绝不重插/替换。
  if (info.content[caretInContent - 1] === "{" && info.content[caretInContent] === "}") {
    const base = /^[ \t]*/.exec(info.content)?.[0] ?? ""
    const insert = `\n${info.prefix}${base}${INDENT_UNIT}\n${info.prefix}${base}`
    return {
      changes: { from: at, to: at, insert },
      selection: { anchor: at + 1 + info.prefix.length + base.length + INDENT_UNIT.length },
    }
  }
  const insert = `\n${info.prefix}${nextIndent(info.content, caretInContent)}`
  const createsExitBlank = at === info.line.to && closingFenceLine(state, info.line) !== null
  return {
    changes: { from: at, to: at, insert },
    selection: { anchor: at + insert.length },
    ...(createsExitBlank ? { effects: markCodeExitBlankLine.of(info.line.number + 1) } : {}),
  }
}

/** Tab: insert one indent unit at the line's content start. */
export function indentCodeLineSpec(state: EditorState): TransactionSpec | null {
  const info = codeContentLine(state)
  if (!info) return null
  const at = contentStartOf(info)
  return {
    changes: { from: at, to: at, insert: INDENT_UNIT },
    selection: { anchor: state.selection.main.head + INDENT_UNIT.length },
  }
}

/** Shift-Tab: remove one level of indentation (one tab or up to two spaces). */
export function outdentCodeLineSpec(state: EditorState): TransactionSpec | null {
  const info = codeContentLine(state)
  if (!info) return null
  const remove = /^(?:\t| {1,2})/.exec(info.content)?.[0]
  if (!remove) return null
  const at = contentStartOf(info)
  const head = state.selection.main.head
  return {
    changes: { from: at, to: at + remove.length, insert: "" },
    selection: { anchor: Math.max(at, head - remove.length) },
  }
}

function outdentCodeLineCommand(target: EditorView): boolean {
  if (target.state.readOnly) return false
  // Consume Shift-Tab on 0-indent code content lines so browser focus stays inside the editor.
  if (!codeContentLine(target.state)) return false
  const result = outdentCodeLineSpec(target.state)
  if (result) target.dispatch(result)
  return true
}

export const continueCodeLine = dispatchSpec(continueCodeLineSpec)
export const indentCodeLine = dispatchSpec(indentCodeLineSpec)
export const outdentCodeLine = outdentCodeLineCommand

// Prec.highest: @codemirror/lang-markdown mounts Prec.high Enter bindings first.
export const codeLineKeymap: Extension = [
  codeExitBlankLineField,
  Prec.highest(keymap.of([
    { key: "Enter", run: continueCodeLine },
  ])),
]

export const codeIndentKeymap = Prec.highest(keymap.of([
  { key: "Tab", run: indentCodeLine },
  { key: "Shift-Tab", run: outdentCodeLine },
]))
