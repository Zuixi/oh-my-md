/**
 * Smart Paste 编排（plan 02 Task 4）：prepare → 选候选 → 宿主边界规整一次 →
 * 验证一次 → 原样返回或整段 strict 回退。
 *
 * 三条硬约束：
 * 1. 候选在解析之前就选定（`access_token` 走明文快路径，字面 `# title` 走
 *    结构化最小 Markdown），解析只做「这串字节会不会改别处的语义」的一次性
 *    断路器。
 * 2. 每个候选都经 `normalizeBlockPaste` 精确规整一次；被验证接受后**不再**
 *    改写（不 trim、不二次规整、不替换资产）。
 * 3. 验证失败 / 超护栏 / 树不可用一律直接整段 strict 序列化（不再解析第二次）；
 *    `policy: "literalFallback"` 完全不进候选与验证流程。
 *
 * 这里是 engine 内部编排，public 面只经 `src/index.ts` 导出。
 */

import type { EditorState, Text } from "@codemirror/state"
import { syntaxTree } from "@codemirror/language"
import type { SyntaxNode } from "@lezer/common"
import { markdownSyntaxFacet, type MarkdownSyntaxOptions } from "../parse/syntaxOptions"
import { normalizeBlockPaste } from "./blockBoundaries"
import type {
  PasteBlock,
  PasteBoundary,
  PasteDiagnostic,
  PasteDocument,
  PasteImageSource,
  PasteInline,
  PasteTableRow,
  PreparedSmartPaste,
  SmartPasteInput,
  SmartPastePlan,
} from "./model"
import { normalizeHtmlPaste } from "./normalizeHtml"
import { collectDiagnostics, preparePlainTextFallback, type DiagnosticCounts } from "./normalizeHtmlData"
import { serializePasteDocument, serializePasteForTableCell } from "./serialize"
import { escapePasteText, type PasteTextContext } from "./triggerPolicy"
import { validatePasteCandidate } from "./validate"

export { preparePlainTextFallback }

export type PasteRange = { readonly from: number; readonly to: number }
export type PasteAssetResolution = ReadonlyMap<string, string>

type ResolveAsset = (key: string) => string | null

const INLINE: PasteBoundary = { start: "inline", end: "inline" }
/** strict 回退的块位：inline 片段也要独占块，否则转义字节会被邻座消费。 */
const ISOLATED: PasteBoundary = { start: "block", end: "block" }

/** 剪贴板 HTML → 规整后的 `PreparedSmartPaste`（detached DOM normalizer）。 */
export function prepareSmartPaste(input: SmartPasteInput): PreparedSmartPaste {
  return normalizeHtmlPaste(input)
}

/**
 * 为一次粘贴决定最终插入文本与诊断。
 *
 * 纯函数：不改 `prepared`，不 dispatch，不读 DOM，只读当前 state 的**已覆盖**
 * 语法树（绝不推进解析）。
 */
export function planSmartPaste(
  prepared: PreparedSmartPaste,
  state: EditorState,
  range: PasteRange,
  assets?: PasteAssetResolution,
): SmartPastePlan {
  const resolveAsset: ResolveAsset = key => assets?.get(key) ?? null
  const markdownSyntax = state.facet(markdownSyntaxFacet)
  const doc = state.doc
  const from = Math.min(Math.max(range.from, 0), doc.length)
  const safeRange: PasteRange = { from, to: Math.min(Math.max(range.to, from), doc.length) }
  const tableCellHost = isTableCellPaste(state, safeRange)
  if (prepared.policy === "literalFallback") {
    return tableCellHost
      ? strictTableCellPlan(prepared, resolveAsset, markdownSyntax, false)
      : strictPlan(prepared, safeRange, doc, resolveAsset, markdownSyntax, false)
  }

  const plainText = prepared.plainText
  if (canUsePlainCandidate(prepared.document, plainText, state, from, markdownSyntax)) {
    const boundary = INLINE
    const text = tableCellHost
      ? plainText
      : normalizeBlockPaste(doc, safeRange.from, safeRange.to, plainText, boundary).text
    const result = validatePasteCandidate({
      state,
      range: safeRange,
      text,
      boundary,
      intent: { kind: "literal" },
      markdownSyntax,
    })
    if (result.kind === "accepted") {
      return { kind: "plain", text, diagnostics: aggregate(prepared.diagnostics) }
    }
    return tableCellHost
      ? strictTableCellPlan(prepared, resolveAsset, markdownSyntax, true)
      : strictPlan(prepared, safeRange, doc, resolveAsset, markdownSyntax, true)
  }

  if (tableCellHost) {
    const serialized = serializePasteForTableCell(prepared.document, {
      mode: "minimal",
      resolveAsset,
      markdownSyntax,
    })
    const result = validatePasteCandidate({
      state,
      range: safeRange,
      text: serialized.text,
      boundary: INLINE,
      intent: { kind: "tableCell" },
      markdownSyntax,
    })
    if (result.kind === "accepted") {
      return {
        kind: "markdown",
        text: serialized.text,
        diagnostics: aggregate(prepared.diagnostics, serialized.diagnostics),
      }
    }
    return strictTableCellPlan(prepared, resolveAsset, markdownSyntax, true)
  }

  const allowComplexTable = canHostComplexTable(state, safeRange)
  const serialized = serializePasteDocument(prepared.document, {
    mode: "minimal",
    resolveAsset,
    allowComplexTable,
    markdownSyntax,
  })
  const boundary = serialized.boundary
  const text = normalizeBlockPaste(doc, safeRange.from, safeRange.to, serialized.text, boundary).text
  const result = validatePasteCandidate({
    state,
    range: safeRange,
    text,
    boundary,
    intent: {
      kind: "structured",
      document: lowerValidationDocument(prepared.document, resolveAsset, allowComplexTable),
    },
    markdownSyntax,
  })
  if (result.kind === "accepted") {
    return { kind: "markdown", text, diagnostics: aggregate(prepared.diagnostics, serialized.diagnostics) }
  }
  return strictPlan(prepared, safeRange, doc, resolveAsset, markdownSyntax, true)
}

// ------------------------------------------------------------ candidates

/**
 * 明文快路径：文档只有 Text/Paragraph/HardBreak、可见文本与边界都和归一化后的
 * plain text 相等，且 trigger policy 在宿主上下文里找不到任何隐患。
 */
function canUsePlainCandidate(
  document: PasteDocument,
  plainText: string,
  state: EditorState,
  pos: number,
  markdownSyntax: MarkdownSyntaxOptions,
): boolean {
  if (plainText === "") return document.blocks.length === 0
  if (document.blocks.some(block => block.type !== "paragraph" || !block.children.every(isPlainInline))) {
    return false
  }
  if (!sameVisibleText(document, plainText)) return false
  return !hasTriggerHazard(plainText, hostTextContext(state, pos), markdownSyntax)
}

function isPlainInline(node: PasteInline): boolean {
  return node.type === "text" || node.type === "hardBreak"
}

/** CRLF/CR → LF 只用于「HTML 可见文本 = plain text」这一处等价判断。 */
function toLf(value: string): string {
  return value.replace(/\r\n|\r/g, "\n")
}

function sameVisibleText(document: PasteDocument, plainText: string): boolean {
  const paragraphs: string[] = []
  for (const block of document.blocks) {
    if (block.type !== "paragraph") return false
    let text = ""
    for (const node of block.children) {
      if (node.type === "text") text += node.value
      else if (node.type === "hardBreak") text += "\n"
      else return false
    }
    paragraphs.push(text)
  }
  return paragraphs.join("\n\n") === toLf(plainText)
}

/**
 * trigger policy 是「这段可见文本会不会被读成语义」的唯一判据：最小转义若改变
 * 了字节，说明宿主上下文里存在隐患，明文快路径不安全。
 */
function hasTriggerHazard(
  text: string,
  context: PasteTextContext,
  markdownSyntax: MarkdownSyntaxOptions,
): boolean {
  if (escapePasteText(text, "lineStart", "minimal", markdownSyntax) !== text) return true
  if (context === "paragraph") return false
  return escapePasteText(text, context, "minimal", markdownSyntax) !== text
}

/** 插入点所在的宿主行内上下文（未覆盖的树按 `paragraph` 处理）。 */
function hostTextContext(state: EditorState, pos: number): PasteTextContext {
  const tree = syntaxTree(state)
  if (pos < 0 || pos > tree.length) return "paragraph"
  let node: SyntaxNode | null = tree.resolveInner(pos, 1)
  while (node !== null) {
    switch (node.name) {
      case "Link":
      case "LinkLabel":
      case "Image":
        return "linkLabel"
      case "Emphasis":
      case "StrongEmphasis":
      case "Strikethrough":
      case "Highlight":
      case "Underline":
      case "Subscript":
      case "Superscript":
        return "emphasis"
      case "Table":
      case "TableHeader":
      case "TableRow":
      case "TableCell":
        return "tableCell"
      case "Document":
        return "paragraph"
      default:
        node = node.parent
    }
  }
  return "paragraph"
}

/**
 * 整段 strict 回退：strict 序列化 + 宿主边界规整一次，**不再解析**。
 * `addDiagnostic` 为 false 时沿用 prepared 已带的 `strictFallback`（literalFallback）。
 */
function strictTableCellPlan(
  prepared: PreparedSmartPaste,
  resolveAsset: ResolveAsset,
  markdownSyntax: MarkdownSyntaxOptions,
  addDiagnostic: boolean,
): SmartPastePlan {
  const serialized = serializePasteForTableCell(prepared.document, {
    mode: "strict",
    resolveAsset,
    markdownSyntax,
  })
  return {
    kind: "markdown",
    text: serialized.text,
    diagnostics: aggregate(
      prepared.diagnostics,
      serialized.diagnostics,
      addDiagnostic ? [{ kind: "strictFallback", count: 1 }] : [],
    ),
  }
}

function isTableCellPaste(state: EditorState, range: PasteRange): boolean {
  const tree = syntaxTree(state)
  if (state.doc.length === 0 || tree.length === 0) return false
  if (range.from > tree.length || range.to > tree.length) return false
  const findTable = (pos: number, side: -1 | 1): SyntaxNode | null => {
    let node: SyntaxNode | null = tree.resolveInner(pos, side)
    while (node !== null && node.name !== "Table") node = node.parent
    return node
  }
  if (range.from === range.to) {
    const table = findTable(range.from, 1) ?? (range.from > 0 ? findTable(range.from, -1) : null)
    return Boolean(table && range.from > table.from && range.from < table.to)
  }
  const table = findTable(range.from, 1) ?? findTable(range.to, -1)
  if (!table) return false
  if (range.from <= table.from && range.to >= table.to) return false
  return range.to > table.from && range.from < table.to
}

function strictPlan(
  prepared: PreparedSmartPaste,
  range: PasteRange,
  doc: Text,
  resolveAsset: ResolveAsset,
  markdownSyntax: MarkdownSyntaxOptions,
  addDiagnostic: boolean,
): SmartPastePlan {
  const serialized = serializePasteDocument(prepared.document, {
    mode: "strict",
    resolveAsset,
    markdownSyntax,
  })
  const boundary: PasteBoundary = {
    start: "block",
    end: serialized.boundary.end === "inline" ? ISOLATED.end : serialized.boundary.end,
  }
  const text = normalizeBlockPaste(doc, range.from, range.to, serialized.text, boundary).text
  return {
    kind: "markdown",
    text,
    diagnostics: aggregate(
      prepared.diagnostics,
      serialized.diagnostics,
      addDiagnostic ? [{ kind: "strictFallback", count: 1 }] : [],
    ),
  }
}

/**
 * 复杂表 canonical HTML（CommonMark Type 6）只有在顶层/段落上下文才安全隔离；
 * 树未覆盖或插入点在列表/引用/围栏/HTML/表格等块容器内时一律禁止发射 HTMLBlock，
 * 由 serializer 直接降级为可见单元格文本 + `unsupportedTable`。
 */
function canHostComplexTable(state: EditorState, range: PasteRange): boolean {
  const tree = syntaxTree(state)
  if (tree.length < state.doc.length && tree.length < range.to) return false
  if (state.doc.length > 0 && tree.length === 0) return false
  return isTopLevelOrParagraphHost(tree, range.from) && isTopLevelOrParagraphHost(tree, range.to)
}

function isTopLevelOrParagraphHost(tree: ReturnType<typeof syntaxTree>, pos: number): boolean {
  for (const side of [-1, 1] as const) {
    let node: SyntaxNode | null = tree.resolveInner(pos, side)
    while (node !== null) {
      switch (node.name) {
        case "BulletList":
        case "OrderedList":
        case "ListItem":
        case "Blockquote":
        case "FencedCode":
        case "CodeBlock":
        case "HTMLBlock":
        case "Table":
        case "MathBlock":
        case "FrontMatter":
        case "CommentBlock":
          return false
        default:
          node = node.parent
      }
    }
  }
  return true
}

/**
 * 未解析（embedded 缺资产 / unavailable）的图片在进验证基准前先降级成 alt 文本，
 * 否则「意图里有 Image、候选里只有 alt」会被判成 inlineCount 假阳性。
 * 若宿主不允许复杂 HTML 表，则同步清除 `requiresComplexHtml`，使验证器期望 `Table`。
 */
function lowerValidationDocument(
  document: PasteDocument,
  resolveAsset: ResolveAsset,
  allowComplexTable: boolean,
): PasteDocument {
  return { blocks: lowerBlocks(document.blocks, resolveAsset, allowComplexTable) }
}

function lowerBlocks(
  blocks: readonly PasteBlock[],
  resolveAsset: ResolveAsset,
  allowComplexTable: boolean,
): readonly PasteBlock[] {
  let changed = false
  const out: PasteBlock[] = []
  for (const block of blocks) {
    switch (block.type) {
      case "paragraph":
      case "heading": {
        const children = lowerInlines(block.children, resolveAsset)
        changed ||= children !== block.children
        out.push(children === block.children ? block : { ...block, children })
        break
      }
      case "blockquote": {
        const children = lowerBlocks(block.children, resolveAsset, allowComplexTable)
        changed ||= children !== block.children
        out.push(children === block.children ? block : { ...block, children })
        break
      }
      case "list": {
        const items = block.items.map(item => {
          const children = lowerListItemBlocks(lowerBlocks(item.children, resolveAsset, allowComplexTable))
          return children === item.children ? item : { ...item, children }
        })
        changed ||= items.some((item, index) => item !== block.items[index])
        out.push(items.every((item, index) => item === block.items[index]) ? block : { ...block, items })
        break
      }
      case "table": {
        const rows = lowerRows(block.table.rows, resolveAsset, allowComplexTable)
        const requiresComplexHtml = allowComplexTable ? block.table.requiresComplexHtml : false
        const tableChanged = rows !== block.table.rows || requiresComplexHtml !== block.table.requiresComplexHtml
        changed ||= tableChanged
        out.push(
          !tableChanged
            ? block
            : { ...block, table: { ...block.table, rows, requiresComplexHtml } },
        )
        break
      }
      default:
        out.push(block)
    }
  }
  return changed ? out : blocks
}

function lowerListItemBlocks(blocks: readonly PasteBlock[]): readonly PasteBlock[] {
  if (!blocks.some(block => block.type === "mathBlock")) return blocks
  return blocks.map(block =>
    block.type === "mathBlock"
      ? { type: "paragraph", children: [{ type: "mathInline", value: block.value }] }
      : block,
  )
}

function lowerRows(
  rows: readonly PasteTableRow[],
  resolveAsset: ResolveAsset,
  allowComplexTable: boolean,
): readonly PasteTableRow[] {
  let changed = false
  const out = rows.map(row => {
    const cells = row.cells.map(cell => {
      const blocks = lowerBlocks(cell.blocks, resolveAsset, allowComplexTable)
      return blocks === cell.blocks ? cell : { ...cell, blocks }
    })
    if (cells.every((cell, index) => cell === row.cells[index])) return row
    changed = true
    return { ...row, cells }
  })
  return changed ? out : rows
}

function lowerInlines(nodes: readonly PasteInline[], resolveAsset: ResolveAsset): readonly PasteInline[] {
  let changed = false
  const out: PasteInline[] = []
  for (const node of nodes) {
    if (node.type === "image") {
      if (resolvable(node.source, resolveAsset)) {
        out.push(node)
        continue
      }
      changed = true
      if (node.alt !== "") out.push({ type: "text", value: node.alt })
      continue
    }
    if (node.type === "link") {
      const children = lowerInlines(node.children, resolveAsset)
      changed ||= children !== node.children
      out.push(children === node.children ? node : { ...node, children })
      continue
    }
    if (node.type === "text" || node.type === "code" || node.type === "mathInline" || node.type === "hardBreak") {
      out.push(node)
      continue
    }
    const children = lowerInlines(node.children, resolveAsset)
    changed ||= children !== node.children
    out.push(children === node.children ? node : { ...node, children })
  }
  return changed ? out : nodes
}

/** 与 `serialize.ts::imageSource` 同一条判定：url 直通，unavailable/缺资产降级。 */
function resolvable(source: PasteImageSource, resolveAsset: ResolveAsset): boolean {
  if (source.kind === "url") return true
  if (source.kind === "unavailable") return false
  const resolved = resolveAsset(source.key)
  return resolved !== null && resolved !== ""
}

// ------------------------------------------------------------ diagnostics

/** 聚合诊断：同类计数相加，顺序与 normalizer 的稳定顺序一致。 */
function aggregate(...lists: readonly (readonly PasteDiagnostic[])[]): PasteDiagnostic[] {
  const counts: DiagnosticCounts = {}
  for (const list of lists) {
    for (const diagnostic of list) {
      counts[diagnostic.kind] = (counts[diagnostic.kind] ?? 0) + diagnostic.count
    }
  }
  return collectDiagnostics(counts)
}
