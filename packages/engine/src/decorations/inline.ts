import type { SyntaxNodeRef } from "@lezer/common"
import type { EditorState } from "@codemirror/state"
import { Decoration } from "@codemirror/view"
import { cursorInside, lineDeco, type DecoSpec } from "./types"
import { EntityWidget, EmojiWidget } from "./widgets"
import { InlineMathWidget } from "./widgets/math"
import { imageAlignDefault, imageResolver, ImageWidget } from "./widgets/image"
import { isEffectiveHeading } from "../semantic/heading"
import { parseSafeHtmlImgTag } from "../semantic/htmlImg"
import { imageParagraph, imageParts } from "../semantic/image"
import { linkParts } from "../semantic/link"
import { labelRange } from "../semantic/inlineText"
import { editorReferenceContext } from "../semantic/references"
import { escapeParts, hardBreakParts } from "../semantic/breaks"
import { decodeHtmlEntity } from "../parse/entities"
import { resolveEmoji } from "../parse/emoji"

const HEADING_CLASS: Record<string, string> = {
  ATXHeading1: "omd-h1", ATXHeading2: "omd-h2", ATXHeading3: "omd-h3",
  ATXHeading4: "omd-h4", ATXHeading5: "omd-h5", ATXHeading6: "omd-h6",
  SetextHeading1: "omd-h1", SetextHeading2: "omd-h2",
}

// Hoisted stateless decorations: a dirty-range rebuild pushes one spec per folded
// mark / styled line, so building a fresh `Decoration.replace` / `mark` / `line` for
// each of them is pure allocation churn. The values are immutable — the generic
// no-options replace and one instance per class are safe to share across ranges.
const DECO_REPLACE_EMPTY = Decoration.replace({})
// Setext underlines are folded across their line break; a replace spanning a line
// break has to be block-level.
const DECO_REPLACE_BLOCK = Decoration.replace({ block: true })

interface HeadingLineDecos { readonly plain: Decoration; readonly active: Decoration }

const MARK_DECOS = new Map<string, Decoration>()
const HEADING_LINE_DECOS = new Map<string, HeadingLineDecos>()

/** One `Decoration.mark` per CSS class. */
function markDeco(cssClass: string): Decoration {
  const cached = MARK_DECOS.get(cssClass)
  if (cached) return cached
  const created = Decoration.mark({ class: cssClass })
  MARK_DECOS.set(cssClass, created)
  return created
}

/** One pair of heading line styles per level; the active one carries the level badge. */
function headingLineDecos(cssClass: string): HeadingLineDecos {
  const cached = HEADING_LINE_DECOS.get(cssClass)
  if (cached) return cached
  const created: HeadingLineDecos = {
    plain: Decoration.line({ class: cssClass }),
    active: Decoration.line({
      class: `${cssClass} omd-h-active`,
      attributes: { "data-omd-h": cssClass.slice(-1) },
    }),
  }
  HEADING_LINE_DECOS.set(cssClass, created)
  return created
}

function childMarks(node: SyntaxNodeRef, name: string): { from: number; to: number }[] {
  const marks: { from: number; to: number }[] = []
  const c = node.node.cursor()
  if (c.firstChild()) do { if (c.name === name) marks.push({ from: c.from, to: c.to }) } while (c.nextSibling())
  return marks
}

// 路线 A：成对强调标记无条件折叠 —— 光标进入不显源码（不闪行），
// 增删改走 format/commands.ts 导出的 toggle 命令或折叠边界 Backspace。
function foldPair(node: SyntaxNodeRef, out: DecoSpec[], markName: string, markClass: string) {
  const marks = childMarks(node, markName)
  if (marks.length >= 2) {
    for (const m of [marks[0], marks[marks.length - 1]])
      out.push({ from: m.from, to: m.to, tag: `replace:${markName}`, deco: DECO_REPLACE_EMPTY })
  }
  out.push({ from: node.from, to: node.to, tag: `mark:${markClass}`, deco: markDeco(markClass) })
}

// Reveal/fold granularity is the whole syntax node, never per child: when the caret sits
// inside the link text it overlaps LinkMark's span but not URL's span, so per-child checks
// would produce a half-unfolded `[text](` state. Only destination URL/LinkTitle nodes at or
// after `afterLabel` are folded so any URL-shaped node inside a label remains visible.
function foldLink(node: SyntaxNodeRef, state: EditorState, out: DecoSpec[]) {
  const parts = linkParts(node.node, editorReferenceContext(state))
  if (!parts) {
    // Unresolved shortcut/reference brackets (`[WIP]`, `array[0]`, `[x][missing]`) stay
    // literal prose; track the span so a later `[wip]: url` definition folds it live.
    out.push({
      from: node.from,
      to: node.to,
      tag: "mark:omd-unresolved-ref",
      deco: markDeco("omd-unresolved-ref"),
    })
    return
  }
  const active = cursorInside(state, node.from, node.to)
  if (!active) {
    for (const m of childMarks(node, "LinkMark"))
      out.push({ from: m.from, to: m.to, tag: "replace:LinkMark", deco: DECO_REPLACE_EMPTY })
    if (node.name === "Link") {
      const afterLabel = labelRange(node.node, state.doc)?.to ?? node.from
      let openParenTo = -1
      let closeParenFrom = -1
      let sawTailChild = false
      const c = node.node.cursor()
      if (c.firstChild()) do {
        if (c.from < afterLabel) continue
        if (c.name === "LinkMark") {
          const mark = state.doc.sliceString(c.from, c.to)
          if (mark === "(" && openParenTo < 0) openParenTo = c.to
          else if (mark === ")") closeParenFrom = c.from
        }
        if (c.name === "LinkLabel") {
          sawTailChild = true
          let from = c.from
          while (from > afterLabel + 1 && /[ \t]/.test(state.doc.sliceString(from - 1, from))) from--
          out.push({ from, to: c.to, tag: "replace:LinkLabel", deco: DECO_REPLACE_EMPTY })
        }
        if (c.name === "URL") {
          sawTailChild = true
          out.push({ from: c.from, to: c.to, tag: "replace:URL", deco: DECO_REPLACE_EMPTY })
        }
        // Swallow the separator whitespace between URL and LinkTitle along with the quoted title.
        if (c.name === "LinkTitle") {
          sawTailChild = true
          const line = state.doc.lineAt(c.from)
          let from = c.from
          while (from > line.from && /[ \t]/.test(state.doc.sliceString(from - 1, from))) from--
          out.push({ from, to: c.to, tag: "replace:LinkTitle", deco: DECO_REPLACE_EMPTY })
        }
      } while (c.nextSibling())
      if (!sawTailChild && openParenTo >= 0 && closeParenFrom > openParenTo) {
        out.push({ from: openParenTo, to: closeParenFrom, tag: "replace:URL", deco: DECO_REPLACE_EMPTY })
      }
    }
  }
  out.push({ from: node.from, to: node.to, tag: "mark:omd-link", deco: markDeco("omd-link") })
}

function isAnchorTagRaw(raw: string): boolean {
  return /^<a\b[^>]*\bid\s*=\s*(['"])[^'"]+\1[^>]*>$/i.test(raw) || /^<\/a\s*>$/i.test(raw)
}

export function inlineRules(node: SyntaxNodeRef, state: EditorState, out: DecoSpec[]) {
  if (node.name === "HTMLTag") {
    if (cursorInside(state, node.from, node.to)) return
    const raw = state.doc.sliceString(node.from, node.to)
    if (isAnchorTagRaw(raw)) {
      out.push({ from: node.from, to: node.to, tag: "replace:HTMLTag", deco: DECO_REPLACE_EMPTY })
      return
    }
    const img = parseSafeHtmlImgTag(raw)
    if (!img) return
    out.push({
      from: node.from,
      to: node.to,
      tag: "widget:image",
      deco: Decoration.replace({
        widget: new ImageWidget(img, state.facet(imageResolver)(img.src), img.loading, img.decoding),
      }),
    })
    return
  }

  const headingClass = HEADING_CLASS[node.name]
  if (headingClass && isEffectiveHeading(node.node)) {
    // Overlay an H1..H6 level badge in the left gutter while the cursor is inside
    // the heading (`.omd-h-active::before` in styles.css); folded `#` marks leave
    // no other level cue, so the badge answers "which level?" only during editing.
    // Inclusive end (`node.to + 1`): clicking at the end of a heading (`head === node.to`)
    // still edits that heading.
    const active = cursorInside(state, node.from, node.to + 1)
    const classes = active ? `${headingClass} omd-h-active` : headingClass
    const lineDecos = headingLineDecos(headingClass)
    const firstLine = state.doc.lineAt(node.from)
    out.push({
      from: firstLine.from, to: firstLine.from, tag: `line:${classes}`,
      deco: active ? lineDecos.active : lineDecos.plain,
    })

    let underlineLineNumber: number | null = null
    const cursor = node.node.cursor()
    if (cursor.firstChild()) {
      do {
        if (cursor.name === "HeaderMark") {
          const line = state.doc.lineAt(cursor.from)
          const end = Math.min(cursor.to + 1, line.to)  // ATX: include trailing space after '#'
          // ATX heading marks stay unconditionally folded; Setext underlines fold as a
          // block (including trailing newline) only when no selection overlaps the
          // underline line — block-replacing an active line collapses its DOM height to
          // 0px and forces CodeMirror's `inlineDOMNearPos` onto the title line.
          if (line.from > firstLine.from) {
            underlineLineNumber = line.number
            const overlapsUnderline = state.selection.ranges.some(
              r => r.from <= line.to && r.to >= line.from,
            )
            if (!overlapsUnderline) {
              const to = Math.min(state.doc.length, line.to + 1)
              out.push({
                from: line.from, to, tag: "replace:HeaderMark", deco: DECO_REPLACE_BLOCK,
              })
            }
          } else {
            out.push({ from: cursor.from, to: end, tag: "replace:HeaderMark", deco: DECO_REPLACE_EMPTY })
          }
        }
      } while (cursor.nextSibling())
    }
    // Style continuation lines of a multi-line Setext heading while keeping the
    // `.omd-h-active` gutter badge strictly on line 1.
    if (underlineLineNumber !== null) {
      for (let num = firstLine.number + 1; num < underlineLineNumber; num++) {
        const line = state.doc.line(num)
        out.push({
          from: line.from, to: line.from, tag: `line:${headingClass}`,
          deco: lineDecos.plain,
        })
      }
    }
    return
  }
  if (headingClass) return

  switch (node.name) {
    // 链接/图片/行内公式/脚注引用保留“光标进入 span 展开”（cursorInside，节点级）：
    // 其源码（URL、src、tex、id）没有其它编辑入口，展开是刻意的，但粒度是光标
    // 进入该语法自身，不是落行 —— 见 foldLink 注释与 types.ts 的分工说明。
    case "StrongEmphasis": return foldPair(node, out, "EmphasisMark", "omd-strong")
    case "Emphasis":       return foldPair(node, out, "EmphasisMark", "omd-em")
    case "Strikethrough":  return foldPair(node, out, "StrikethroughMark", "omd-del")
    case "Highlight":      return foldPair(node, out, "HighlightMark", "omd-highlight")
    case "Underline":      return foldPair(node, out, "UnderlineMark", "omd-u")
    case "Kbd":            return foldPair(node, out, "KbdMark", "omd-kbd")
    case "Subscript":      return foldPair(node, out, "RiseMark", "omd-sub")
    case "Superscript":    return foldPair(node, out, "RiseMark", "omd-sup")
    case "InlineCode":     return foldPair(node, out, "CodeMark", "omd-inline-code")
    case "Link":
    case "Autolink":       return foldLink(node, state, out)
    case "Paragraph": {
      const info = imageParagraph(node.node, editorReferenceContext(state))
      if (!info) return
      const align = info.explicitAlign ?? state.facet(imageAlignDefault)
      if (align !== "center" && align !== "right") return
      const cssClass = `omd-image-line--${align}`
      const tag = `line:${cssClass}`
      const deco = lineDeco(cssClass)
      const firstLine = state.doc.lineAt(node.from).number
      const lastLine = state.doc.lineAt(node.to).number
      for (let lineNum = firstLine; lineNum <= lastLine; lineNum++) {
        const line = state.doc.line(lineNum)
        out.push({ from: line.from, to: line.from, tag, deco })
      }
      return
    }
    case "Image": {
      if (cursorInside(state, node.from, node.to)) return
      const parts = imageParts(node.node, editorReferenceContext(state))
      if (!parts) {
        out.push({
          from: node.from,
          to: node.to,
          tag: "mark:omd-unresolved-ref",
          deco: markDeco("omd-unresolved-ref"),
        })
        return
      }
      if (!parts.src) return
      out.push({
        from: node.from, to: node.to, tag: "widget:image",
        deco: Decoration.replace({
          widget: new ImageWidget(parts, state.facet(imageResolver)(parts.src)),
        }),
      })
      return
    }
    case "InlineMath": {
      if (cursorInside(state, node.from, node.to)) return
      // 剥掉两侧 $，内容为 node.from+1 .. node.to-1
      const tex = state.doc.sliceString(node.from + 1, node.to - 1)
      out.push({
        from: node.from, to: node.to, tag: "widget:inline-math",
        deco: Decoration.replace({ widget: new InlineMathWidget(tex) }),
      })
      return
    }
    case "Entity": {
      if (cursorInside(state, node.from, node.to)) return
      const raw = state.doc.sliceString(node.from, node.to)
      const ch = decodeHtmlEntity(raw)
      if (!ch) return
      out.push({
        from: node.from, to: node.to, tag: "widget:entity",
        deco: Decoration.replace({ widget: new EntityWidget(ch, raw) }),
      })
      return
    }
    case "Emoji": {
      if (cursorInside(state, node.from, node.to)) return
      const raw = state.doc.sliceString(node.from, node.to)
      const ch = resolveEmoji(raw.slice(1, -1))
      if (!ch) return
      out.push({
        from: node.from, to: node.to, tag: "widget:emoji",
        deco: Decoration.replace({ widget: new EmojiWidget(ch, raw) }),
      })
      return
    }
    // Escape/HardBreak 是「marker + 真实字符」的双段语义：只藏 marker（`\` / 行末
    // `\` / 行末空格），保留被转义字符与换行本身 —— 换行不是可折叠的语法标记，
    // 替换它会让两行在预览里并成一行。行末空格必须整段替换，否则预览行尾留空白。
    // 光标落在节点内（含行末换行符之前的空光标位）才展开 marker，供直接编辑；
    // 非空选区不算光标编辑（cursorInside 的约定）。
    case "Escape": {
      const parts = escapeParts(node.node)
      if (!parts || cursorInside(state, node.from, node.to)) return
      out.push({
        from: parts.markerFrom, to: parts.markerTo, tag: "replace:EscapeMark", deco: DECO_REPLACE_EMPTY,
      })
      return
    }
    case "HardBreak": {
      const parts = hardBreakParts(node.node, state.doc)
      if (!parts || cursorInside(state, node.from, node.to)) return
      // HardBreak 站点（marker + 换行）见 build.ts isAtomicSpec：该 tag 永不原子化。
      out.push({
        from: parts.markerFrom, to: parts.markerTo, tag: "replace:HardBreakMark", deco: DECO_REPLACE_EMPTY,
      })
      return
    }
    case "FootnoteReference": {
      if (!cursorInside(state, node.from, node.to)) {
        out.push({ from: node.from, to: node.from + 2, tag: "replace:FootnoteMark", deco: DECO_REPLACE_EMPTY })
        out.push({ from: node.to - 1, to: node.to, tag: "replace:FootnoteMark", deco: DECO_REPLACE_EMPTY })
      }
      out.push({ from: node.from, to: node.to, tag: "mark:omd-footnote",
                 deco: markDeco("omd-footnote") })
      return
    }
  }
}
