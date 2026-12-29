import { readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"
import { escapePasteText, type PasteTextContext } from "../src/paste/triggerPolicy"
import { parseCell } from "../src/parse/cell"
import type { MarkdownSyntaxOptions } from "../src/parse/syntaxOptions"


type Mode = "minimal" | "strict"

function check(
  value: string,
  context: PasteTextContext,
  mode: Mode,
  expected: string,
): void {
  expect(escapePasteText(value, context, mode)).toBe(expected)
  expect(escapePasteText(value, context, mode)).toBe(escapePasteText(value, context, mode))
}

function visible(source: string): string {
  const flatten = (nodes: readonly ReturnType<typeof parseCell>[number][]): string =>
    nodes.map(node => {
      switch (node.type) {
        case "text": case "code": case "math": return node.text
        case "image": return node.alt
        case "br": return "<br>"
        case "hr": return "<hr>"
        default: return "children" in node ? flatten(node.children) : ""
      }
    }).join("")
  return flatten(parseCell(source))
}

function cellTypes(source: string): string[] {
  const out: string[] = []
  const walk = (nodes: readonly ReturnType<typeof parseCell>[number][]): void => {
    for (const node of nodes) {
      out.push(node.type)
      if ("children" in node && Array.isArray(node.children)) walk(node.children)
    }
  }
  walk(parseCell(source))
  return out
}

describe("plan exemplars", () => {
  it("leaves ordinary identifiers alone", () => {
    check("access_token", "paragraph", "minimal", "access_token")
    check("snake_case_name", "paragraph", "minimal", "snake_case_name")
  })

  it("escapes a line-start heading", () => {
    check("# title", "lineStart", "minimal", "\\# title")
  })

  it("escapes a math pair", () => {
    check("$x$", "paragraph", "minimal", "\\$x\\$")
    check("$5", "paragraph", "minimal", "$5")
  })

  it("escapes an emphasis pair", () => {
    check("**bold**", "paragraph", "minimal", "\\*\\*bold\\*\\*")
  })

  it("shields table-cell pipes and doubles cell backslashes", () => {
    check("a | b", "tableCell", "minimal", "a \\| b")
    check("a \\ b", "tableCell", "minimal", "a \\\\ b")
    check("a \\| b", "tableCell", "minimal", "a \\\\\\| b")
  })
})

describe("CommonMark punctuation and delimiter adjacency", () => {
  it.each<[string, string]>([
    ["*a*", "\\*a\\*"],
    ["_a_", "\\_a\\_"],
    ["a*b*c", "a\\*b\\*c"],
    ["2*3", "2\\*3"],
    ["a * b", "a * b"],
    ["a - b", "a - b"],
    ['say "hi"', 'say "hi"'],
    ["a 'b' c", "a 'b' c"],
    ["a.b c", "a.b c"],
    ["a \\ b", "a \\ b"],
    ["a (b) c", "a (b) c"],
    ["a ! b", "a ! b"],
    ["a , b", "a , b"],
    ["`x`", "\\`x\\`"],
    ["`` a ` b ``", "\\`\\` a \\` b \\`\\`"],
    ["a<b>c", "a\\<b>c"],
    ["<https://example.dev>", "\\<https\\://example.dev>"],
    ["</u>", "\\</u>"],
    ["2 < 3", "2 < 3"],
    ["&amp;", "\\&amp;"],
    ["&#32;", "\\&#32;"],
    ["a & b", "a & b"],
    ["[a](b)", "\\[a](b)"],
    ["[a][b]", "\\[a]\\[b]"],
    ["[a]", "\\[a]"],
    ["[", "["],
    ["a]b", "a]b"],
  ])("escapes %j as %j", (value, expected) => {
    check(value, "paragraph", "minimal", expected)
  })
})

describe("CJK, RTL and emoji", () => {
  it.each<[string, string]>([
    ["中文_强调_结束", "中文\\_强调\\_结束"],
    ["שלום_עולם", "שלום_עולם"],
    ["😀 a", "😀 a"],
    ["a 😀_b_", "a 😀\\_b\\_"],
    [":smile:", "\\:smile:"],
    [":not_an_alias:", ":not_an_alias:"],
  ])("escapes %j as %j", (value, expected) => {
    check(value, "paragraph", "minimal", expected)
  })
})

describe("whitespace and tab", () => {
  it("never squeezes whitespace", () => {
    check("a  b", "paragraph", "minimal", "a  b")
    check("  a", "lineStart", "minimal", "  a")
  })

  it("neutralises indented code at a line start", () => {
    check("    code", "lineStart", "minimal", "&#32;&#32;&#32;&#32;code")
    check("\tcode", "lineStart", "minimal", "&#9;code")
    expect(cellTypes(escapePasteText("    code", "lineStart", "minimal")))
      .not.toContain("pre")
  })
})

describe("GFM triggers", () => {
  it.each<[string, PasteTextContext, string]>([
    ["| a | b |", "lineStart", "\\| a | b |"],
    ["a | b", "paragraph", "a | b"],
    ["- item", "lineStart", "\\- item"],
    ["+ item", "lineStart", "\\+ item"],
    ["   - item", "lineStart", "   \\- item"],
    ["1. item", "lineStart", "1\\. item"],
    ["1) item", "lineStart", "1\\) item"],
    ["1. item", "paragraph", "1. item"],
    ["> quote", "lineStart", "\\> quote"],
    ["  > quote", "lineStart", "  \\> quote"],
    ["[ ] task", "lineStart", "\\[ ] task"],
    ["[x] task", "lineStart", "\\[x] task"],
    ["~~gone~~", "paragraph", "\\~\\~gone\\~\\~"],
    ["---", "lineStart", "\\---"],
    ["***", "lineStart", "\\***"],
    ["___", "lineStart", "\\___"],
    ["```js", "lineStart", "\\`\\`\\`js"],
    ["~~~", "lineStart", "\\~~~"],
    ["===", "lineStart", "\\==="],
    ["#nospace", "lineStart", "#nospace"],
  ])("escapes %j in %s as %j", (value, context, expected) => {
    check(value, context, "minimal", expected)
  })
})

describe("project dialect triggers", () => {
  it.each<[string, string]>([
    ["==mark==", "\\=\\=mark\\=\\="],
    ["===", "==="],
    ["H~2~O", "H~2~O"],
    ["x^2^", "x^2^"],
    ["<sub>2</sub>", "\\<sub>2\\</sub>"],
    ["<sup>2</sup>", "\\<sup>2\\</sup>"],
    ["4~6 人日；含弱网缓存优化约 4~7 人日", "4~6 人日；含弱网缓存优化约 4~7 人日"],
    ["a ~ b", "a ~ b"],
    ["$$x$$", "$$x$$"],
    ["[^note]", "\\[^note]"],
  ])("escapes %j as %j under default syntax", (value, expected) => {
    check(value, "paragraph", "minimal", expected)
  })

  it("escapes ~x~ and ^x^ only when their respective opt-in flags are enabled", () => {
    const subOnly: MarkdownSyntaxOptions = { subscript: true, superscript: false }
    const supOnly: MarkdownSyntaxOptions = { subscript: false, superscript: true }
    const both: MarkdownSyntaxOptions = { subscript: true, superscript: true }

    expect(escapePasteText("H~2~O", "paragraph", "minimal", subOnly)).toBe("H\\~2\\~O")
    expect(escapePasteText("x^2^", "paragraph", "minimal", subOnly)).toBe("x^2^")
    expect(escapePasteText("H~2~O", "paragraph", "minimal", supOnly)).toBe("H~2~O")
    expect(escapePasteText("x^2^", "paragraph", "minimal", supOnly)).toBe("x\\^2\\^")
    expect(escapePasteText("4~6 人日；含弱网缓存优化约 4~7 人日", "paragraph", "minimal", both))
      .toBe("4~6 人日；含弱网缓存优化约 4~7 人日")
    expect(escapePasteText("2^3 + 2^4", "paragraph", "minimal", both)).toBe("2^3 + 2^4")
  })

  it.each<[string, string]>([
    ["$$x$$", "\\$$x$$"],
    ["---\ntitle: x", "\\---\ntitle: x"],
  ])("escapes line-start %j as %j", (value, expected) => {
    check(value, "lineStart", "minimal", expected)
  })
})

describe("HTML, entity and autolink boundaries", () => {
  it.each<[string, string]>([
    ["https://example.dev/a", "https\\://example.dev/a"],
    ["www.example.dev", "www\\.example.dev"],
    ["mail me@example.dev", "mail me\\@example.dev"],
    ["just words", "just words"],
  ])("escapes bare autolinks in %j", (value, expected) => {
    check(value, "paragraph", "minimal", expected)
  })

  it("keeps fixed HTML children literal", () => {
    check("a<b>", "htmlText", "minimal", "a\\<b\\>")
    check('a"b', "htmlAttribute", "minimal", "a&quot;b")
    check("a&b<c", "htmlAttribute", "minimal", "a&amp;b&lt;c")
  })
})

describe("link contexts", () => {
  it("escapes label brackets", () => {
    check("[a]", "linkLabel", "minimal", "\\[a\\]")
    check("a]b", "linkLabel", "minimal", "a\\]b")
    check("*a*", "linkLabel", "minimal", "\\*a\\*")
  })

  it("encodes destinations without backslash escapes", () => {
    check("./notes/a.md", "linkDestination", "minimal", "./notes/a.md")
    check("a b.md", "linkDestination", "minimal", "<a b.md>")
    check("a(b).md", "linkDestination", "minimal", "<a(b).md>")
    check("C:\\Users\\a b\\p.png", "linkDestination", "minimal", "<C:\\Users\\a b\\p.png>")
    check("C:\\Users\\p.png", "linkDestination", "minimal", "<C:\\Users\\p.png>")
    check("a<b.md", "linkDestination", "minimal", "a%3Cb.md")
  })

  it("encodes attributes in both modes", () => {
    for (const mode of ["minimal", "strict"] as const) {
      expect(escapePasteText(`a"b&c`, "htmlAttribute", mode)).toBe("a&quot;b&amp;c")
      expect(escapePasteText("./a.md", "linkDestination", mode)).toBe("./a.md")
    }
  })
})

describe("strict mode", () => {
  it("escapes every CommonMark-escapable ASCII punctuation mark", () => {
    const punctuation = "!\"#$%&'()*+,-./:;<=>?@[\\]^_`{|}~"
    const escaped = escapePasteText(punctuation, "paragraph", "strict")
    expect(escaped).toBe([...punctuation].map(char => `\\${char}`).join(""))
  })

  it("leaves non-punctuation text untouched", () => {
    const value = "abc 中文 שלום 😀 1 2 3"
    expect(escapePasteText(value, "paragraph", "strict")).toBe(value)
  })

  it("doubles literal backslashes", () => {
    check("a \\ b", "paragraph", "strict", "a \\\\ b")
    check("\\", "paragraph", "strict", "\\\\")
  })

  it("protects indentation and tabs", () => {
    check("    x", "paragraph", "strict", "&#32;&#32;&#32;&#32;x")
    check("\tx", "paragraph", "strict", "&#9;x")
    check("a\n\tb", "paragraph", "strict", "a\n&#9;b")
    check("  x", "paragraph", "strict", "  x")
  })

  it("keeps cell pipes shielded in strict mode", () => {
    check("a | b", "tableCell", "strict", "a \\| b")
    check("a \\| b", "tableCell", "strict", "a \\\\\\| b")
    check("a\nb", "tableCell", "strict", "a b")
  })
})

describe("extension drift", () => {
  const CATEGORIES: Readonly<Record<string, {
    context: PasteTextContext
    value: string
    expected: string
    markdownSyntax?: Partial<MarkdownSyntaxOptions>
  }>> = {
    BareAutolink: { context: "paragraph", value: "https://example.dev/a", expected: "https\\://example.dev/a" },
    Table: { context: "lineStart", value: "| a | b |", expected: "\\| a | b |" },
    TaskList: { context: "lineStart", value: "[ ] todo", expected: "\\[ ] todo" },
    Strikethrough: { context: "paragraph", value: "~~gone~~", expected: "\\~\\~gone\\~\\~" },
    FrontMatter: { context: "lineStart", value: "---\ntitle: x", expected: "\\---\ntitle: x" },
    EmptyBulletItem: { context: "lineStart", value: "para\n- ", expected: "para\n\\- " },
    Footnotes: { context: "paragraph", value: "[^note]", expected: "\\[^note]" },
    Math: { context: "paragraph", value: "$x$", expected: "\\$x\\$" },
    RiseHtml: { context: "paragraph", value: "H<sub>2</sub>O", expected: "H\\<sub>2\\</sub>O" },
    SubscriptTilde: {
      context: "paragraph",
      value: "H~2~O",
      expected: "H\\~2\\~O",
      markdownSyntax: { subscript: true },
    },
    SuperscriptCaret: {
      context: "paragraph",
      value: "x^2^",
      expected: "x\\^2\\^",
      markdownSyntax: { superscript: true },
    },
    Highlight: { context: "paragraph", value: "==x==", expected: "\\=\\=x\\=\\=" },
    CjkUnderscore: { context: "paragraph", value: "中_文_了", expected: "中\\_文\\_了" },
    Emoji: { context: "paragraph", value: ":smile:", expected: "\\:smile:" },
  }

  function registeredExtensions(): string[] {
    const path = join(dirname(fileURLToPath(import.meta.url)), "..", "src", "parse", "markdownStructure.ts")
    const source = readFileSync(path, "utf8")
    const core = /CORE_MARKDOWN_SYNTAX_EXTENSIONS[^=]*=\s*\[([\s\S]*?)\n\]/.exec(source)?.[1] ?? ""
    const optional = /OPTIONAL_MARKDOWN_SYNTAX_EXTENSIONS[^=]*=\s*\{([\s\S]*?)\n\}/.exec(source)?.[1] ?? ""
    return [
      ...[...core.matchAll(/\b[A-Z][A-Za-z0-9]*\b/g)].map(match => match[0]),
      ...[...optional.matchAll(/\b[A-Z][A-Za-z0-9]*\b/g)].map(match => match[0]),
    ]
  }

  it("names every registered parser extension", () => {
    expect(new Set(registeredExtensions())).toEqual(new Set(Object.keys(CATEGORIES)))
    expect(registeredExtensions()).toHaveLength(Object.keys(CATEGORIES).length)
  })

  it.each(Object.entries(CATEGORIES))("escapes the %s category", (_name, category) => {
    expect(
      escapePasteText(category.value, category.context, "minimal", category.markdownSyntax),
    ).toBe(category.expected)
  })
})

describe("parser reciprocity", () => {
  it("does not create InlineMath from an escaped opener", () => {
    expect(visible("\\$x\\$")).toBe("$x$")
    expect(cellTypes("\\$x\\$")).not.toContain("math")
    expect(cellTypes("$x$")).toContain("math")
  })

  it("does not create a FootnoteReference from an escaped bracket", () => {
    expect(visible("\\[^note]")).toBe("[^note]")
    expect(cellTypes("\\[^note]")).not.toContain("link")
  })

  it("does not create a Highlight from escaped equals signs", () => {
    expect(cellTypes("\\=\\=x\\=\\=")).not.toContain("mark")
    expect(cellTypes("==x==")).toContain("mark")
  })

  it("keeps an escaped fixed opening tag literal", () => {
    expect(visible("\\<u>x</u>")).toBe("<u>x</u>")
    expect(cellTypes("\\<u>x</u>")).not.toContain("underline")
    expect(cellTypes("<u>x</u>")).toContain("underline")
  })

  it("keeps a line-start heading escaped", () => {
    const output = escapePasteText("# title", "lineStart", "minimal")
    expect(output).toBe("\\# title")
    expect(visible(output)).toBe("# title")
    expect(cellTypes(output)).not.toContain("strong")
  })
})
