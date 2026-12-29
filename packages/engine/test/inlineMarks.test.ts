import { describe, expect, it } from "vitest"
import { syntaxTree } from "@codemirror/language"
import { collectDecorationSpecs } from "../src/decorations/build"
import { exportHtml } from "../src/export/html"
import type { MarkdownSyntaxOptions } from "../src/parse/syntaxOptions"
import { makeState } from "./helpers"

const ALL_RISE: MarkdownSyntaxOptions = { subscript: true, superscript: true }

const names = (doc: string, syntax?: Partial<MarkdownSyntaxOptions>) => {
  const out: string[] = []
  syntaxTree(makeState(doc, [], undefined, syntax)).iterate({ enter: n => { out.push(n.name) } })
  return out
}

const nodeText = (doc: string, name: string, syntax?: Partial<MarkdownSyntaxOptions>) => {
  const state = makeState(doc, [], undefined, syntax)
  const out: string[] = []
  syntaxTree(state).iterate({
    enter: n => { if (n.name === name) out.push(state.doc.sliceString(n.from, n.to)) },
  })
  return out
}

const tags = (doc: string, sel: number, syntax?: Partial<MarkdownSyntaxOptions>) => {
  const state = makeState(doc, [], undefined, syntax).update({ selection: { anchor: sel } }).state
  return collectDecorationSpecs(state, 0, doc.length).map(d => d.tag)
}

// 非空选区（拖选 / Shift+方向键 / Cmd+A）不显源码 —— 选区是视觉的，光标才是编辑。
const tagsRange = (doc: string, anchor: number, head: number) => {
  const state = makeState(doc).update({ selection: { anchor, head } }).state
  return collectDecorationSpecs(state, 0, doc.length).map(d => d.tag)
}

describe("non-caret selections keep marks folded (selection is visual)", () => {
  it("keeps emphasis marks folded while a selection crosses them", () => {
    const doc = "plain **bold** plain"
    const folded = tagsRange(doc, 0, doc.length)
    expect(folded).toContain("replace:EmphasisMark")
    expect(folded).toContain("mark:omd-strong")
    // 部分行选区压住 ** 也不展开（旧 cursorInside 的重叠分支曾在此显源码）
    const partial = tagsRange(doc, 6, 9)
    expect(partial).toContain("replace:EmphasisMark")
    // 路线 A：caret 进入也不展开（点击只定位光标；增删改走 toggle 命令）
    expect(tags(doc, 8)).toContain("replace:EmphasisMark")
  })

  it("keeps the heading mark folded while its line is selected", () => {
    const doc = "# Title\nbody\n"
    // 选区头在标题行上（旧 nearCursor 按 head 行展开整行标记）
    const sel = tagsRange(doc, 0, 5)
    expect(sel).toContain("replace:HeaderMark")
    // 路线 A：caret 在标题行也不展开
    expect(tags(doc, 3)).toContain("replace:HeaderMark")
  })

  it("keeps link URL folded while a selection crosses the link", () => {
    const doc = "see [text](http://x.com) here"
    const folded = tagsRange(doc, 0, doc.length)
    expect(folded).toContain("replace:LinkMark")
    expect(folded).toContain("replace:URL")
  })
})

describe("subscript / superscript parsing", () => {
  it("keeps ~x~ and ^x^ literal by default while always parsing <sub> and <sup>", () => {
    expect(names("H~2~O and x^2^ here")).not.toContain("Subscript")
    expect(names("H~2~O and x^2^ here")).not.toContain("Superscript")
    expect(names("H<sub>2</sub>O and x<sup>2</sup> here")).toContain("Subscript")
    expect(names("H<sub>2</sub>O and x<sup>2</sup> here")).toContain("Superscript")
    const doc = "H<sub>2</sub>O and x<sup>2</sup>\n\nfar away"
    const t = tags(doc, doc.length)
    expect(t).toContain("mark:omd-sub")
    expect(t).toContain("mark:omd-sup")
    expect(t).toContain("replace:RiseMark")
  })

  it("parses ~x~ as Subscript and ^x^ as Superscript when enabled", () => {
    expect(names("H~2~O and x^2^ here", ALL_RISE)).toContain("Subscript")
    expect(names("H~2~O and x^2^ here", ALL_RISE)).toContain("Superscript")
    expect(names("H~2~O and x^2^ here", { subscript: true })).toContain("Subscript")
    expect(names("H~2~O and x^2^ here", { subscript: true })).not.toContain("Superscript")
    expect(names("H~2~O and x^2^ here", { superscript: true })).not.toContain("Subscript")
    expect(names("H~2~O and x^2^ here", { superscript: true })).toContain("Superscript")
  })

  it("does not treat ~~strikethrough~~ as subscript", () => {
    for (const syntax of [undefined, ALL_RISE]) {
      const n = names("~~strike~~", syntax)
      expect(n).not.toContain("Subscript")
      expect(n).toContain("Strikethrough")
    }
  })

  it("folds the marks and applies omd-sub / omd-sup classes off-cursor when enabled", () => {
    const doc = "H~2~O and x^2^\n\nfar away"
    const t = tags(doc, doc.length, ALL_RISE)
    expect(t).toContain("mark:omd-sub")
    expect(t).toContain("mark:omd-sup")
  })

  it("handles escaped chars, inline code spans, and rejects unescaped whitespace inside ~x~/^x^", () => {
    expect(nodeText("~a\\b~", "Subscript", ALL_RISE)).toEqual(["~a\\b~"])
    expect(nodeText("~a\\ b~", "Subscript", ALL_RISE)).toEqual(["~a\\ b~"])
    expect(nodeText("~a`b~c`d~", "Subscript", ALL_RISE)).toEqual(["~a`b~c`d~"])
    expect(nodeText("^x\\y^", "Superscript", ALL_RISE)).toEqual(["^x\\y^"])
    expect(nodeText("~a `b~c` d~", "Subscript", ALL_RISE)).toEqual([])
    expect(nodeText("~a b~", "Subscript", ALL_RISE)).toEqual([])
    expect(nodeText("~a\tb~", "Subscript", ALL_RISE)).toEqual([])
    expect(nodeText("~a\u3000b~", "Subscript", ALL_RISE)).toEqual([])
    expect(nodeText("^a b^", "Superscript", ALL_RISE)).toEqual([])
  })
})

describe("LaTeX-style math delimiters still parse", () => {
  it("parses $ ... $ and $$ ... $$", () => {
    expect(names("energy $E=mc^2$ here")).toContain("InlineMath")
    expect(names("$$E=mc^2$$")).toContain("MathBlock")
  })
})

describe("sub/sup export", () => {
  it("exports always-on <sub>/<sup> and opt-in ~x~/^x^ as <sub>/<sup>", () => {
    expect(exportHtml(makeState("H<sub>2</sub>O"))).toContain("<sub>2</sub>")
    expect(exportHtml(makeState("x<sup>2</sup>"))).toContain("<sup>2</sup>")
    expect(exportHtml(makeState("H~2~O"))).toContain("H~2~O")
    expect(exportHtml(makeState("H~2~O"))).not.toContain("<sub>2</sub>")
    expect(exportHtml(makeState("H~2~O", [], undefined, ALL_RISE))).toContain("<sub>2</sub>")
    expect(exportHtml(makeState("x^2^", [], undefined, ALL_RISE))).toContain("<sup>2</sup>")
  })
})

describe("fixed HTML pair escape contract", () => {
  it("skips a same-name closing tag inside a complete code span", () => {
    expect(nodeText("<u>`</u>`x</u>", "Underline")).toEqual(["<u>`</u>`x</u>"])
    expect(nodeText("<mark>`</mark>`x</mark>", "Highlight")).toEqual(["<mark>`</mark>`x</mark>"])
  })

  it("still closes at the first tag when no code span intervenes", () => {
    expect(nodeText("<u>a</u>b</u>", "Underline")).toEqual(["<u>a</u>"])
  })

  it("treats an unclosed code span as its opener and closes after it", () => {
    // skipInlineCode 对未闭合 span 只跳过 opener ticks，所以后面的 </u> 是真闭合。
    expect(nodeText("<u>`</u>x</u>", "Underline")).toEqual(["<u>`</u>"])
  })

  it("rejects an escaped opener", () => {
    expect(nodeText("a \\<u>x</u> b", "Underline")).toEqual([])
  })

  it("keeps the opener when the backslash run is even", () => {
    expect(nodeText("a \\\\<u>x</u> b", "Underline")).toEqual(["<u>x</u>"])
  })

  it("keeps the case-insensitive fixed no-attribute shape", () => {
    expect(nodeText("<U>x</u>", "Underline")).toEqual(["<U>x</u>"])
    expect(nodeText("<u >x</U >", "Underline")).toEqual(["<u >x</U >"])
    // 带属性的 opener 不是固定形状
    expect(nodeText("<u class=\"x\">x</u>", "Underline")).toEqual([])
    // 带属性的 closer 不能被当成 fixed close
    expect(nodeText("<u>x</u class=\"x\">", "Underline")).toEqual([])
  })
})
