import type { Locale } from "../lib/site"

export interface CheatItem {
  id: string
  category: string
  syntax: string
  note: string
  group: "core" | "extended"
}

export const CHEAT_SHEET_ITEMS: Record<Locale, CheatItem[]> = {
  en: [
    {
      id: "headings",
      category: "Headings",
      syntax: "# Title\n## Section\n### Subsection",
      note: "Use 1 to 6 `#` characters followed by a space.",
      group: "core",
    },
    {
      id: "emphasis",
      category: "Bold, Italic & Strike",
      syntax: "**bold**  *italic*  ~~strikethrough~~  ***both***",
      note: "Underscores (`_`) work too and are never rewritten on save.",
      group: "core",
    },
    {
      id: "lists",
      category: "Lists",
      syntax: "- First item\n- Second item\n  - Nested item\n\n1. Step one\n2. Step two",
      note: "Supports `-`, `*`, or `+` bullets; keeps whichever marker you type.",
      group: "core",
    },
    {
      id: "tasks",
      category: "Task Lists",
      syntax: "- [x] Write specification\n- [ ] Review pull request",
      note: "GitHub Flavored Markdown checkboxes toggle directly in live preview.",
      group: "core",
    },
    {
      id: "links",
      category: "Links & Images",
      syntax: "[oh-my-md](https://oh-my-md.app)\n![Diagram caption](https://oh-my-md.app/og/default.png)",
      note: "Reference-style links `[label][id]` stay untouched in oh-my-md.",
      group: "core",
    },
    {
      id: "blockquote",
      category: "Blockquotes",
      syntax: "> Keep your source text untouched.\n>\n> — oh-my-md",
      note: "Stack `>` for nested quotes.",
      group: "core",
    },
    {
      id: "code",
      category: "Inline & Fenced Code",
      syntax: "Run `pnpm build` first.\n\n```ts\nexport const greet = (name: string) => `Hello, ${name}`\n```",
      note: "Add a language identifier after the opening backticks for highlighting.",
      group: "core",
    },
    {
      id: "rule",
      category: "Horizontal Rule",
      syntax: "---",
      note: "Three or more `-`, `*`, or `_` on their own line.",
      group: "core",
    },
    {
      id: "tables",
      category: "Tables",
      syntax: "| Format | Native | Notes |\n| :--- | :---: | ---: |\n| HTML | Yes | Inlined |\n| PDF | Yes | Paginated |",
      note: "Use `:---`, `:---:`, and `---:` for left, center, and right alignment.",
      group: "extended",
    },
    {
      id: "highlight",
      category: "Highlight & Underline",
      syntax: "Mark ==important changes== and <u>underlined terms</u>.",
      note: "Extended inline syntax supported directly in oh-my-md live preview.",
      group: "extended",
    },
    {
      id: "math",
      category: "Math (KaTeX)",
      syntax: "Inline $E = mc^2$ and block:\n\n$$\n\\sum_{i=1}^{n} i = \\frac{n(n+1)}{2}\n$$",
      note: "Rendered locally with KaTeX in preview and all exports.",
      group: "extended",
    },
    {
      id: "mermaid",
      category: "Diagrams (Mermaid)",
      syntax: "```mermaid\nflowchart LR\n  Write --> Preview --> Export\n```",
      note: "Flowcharts, sequence diagrams, and more render inline.",
      group: "extended",
    },
    {
      id: "footnotes",
      category: "Footnotes",
      syntax: "Plain Markdown stays portable[^1].\n\n[^1]: No proprietary binary format required.",
      note: "Click the footnote marker to inspect or jump to its definition.",
      group: "extended",
    },
  ],
  zh: [
    {
      id: "headings",
      category: "标题",
      syntax: "# 一级标题\n## 二级标题\n### 三级标题",
      note: "使用 1 到 6 个 `#` 加一个空格。",
      group: "core",
    },
    {
      id: "emphasis",
      category: "加粗、斜体与删除线",
      syntax: "**加粗**  *斜体*  ~~删除线~~  ***粗斜体***",
      note: "同样支持下划线（`_`），保存时不会改写你的原始符号。",
      group: "core",
    },
    {
      id: "lists",
      category: "无序与有序列表",
      syntax: "- 第一项\n- 第二项\n  - 嵌套子项\n\n1. 第一步\n2. 第二步",
      note: "支持 `-`、`*`、`+`，并原样保留你输入的符号。",
      group: "core",
    },
    {
      id: "tasks",
      category: "任务列表",
      syntax: "- [x] 完成需求文档\n- [ ] 评审代码变更",
      note: "GFM 复选框可在实时预览中直接勾选切换。",
      group: "core",
    },
    {
      id: "links",
      category: "链接与图片",
      syntax: "[oh-my-md](https://oh-my-md.app)\n![示意图](https://oh-my-md.app/og/default.png)",
      note: "参考式链接 `[文本][id]` 也会被完整保留。",
      group: "core",
    },
    {
      id: "blockquote",
      category: "引用",
      syntax: "> 预览只是投影，源码永远属于你。\n>\n> — oh-my-md",
      note: "连续使用多个 `>` 可嵌套引用。",
      group: "core",
    },
    {
      id: "code",
      category: "行内代码与代码块",
      syntax: "先执行 `pnpm build`。\n\n```ts\nexport const greet = (name: string) => `你好，${name}`\n```",
      note: "在起始反引号后填语言名即可启用语法高亮。",
      group: "core",
    },
    {
      id: "rule",
      category: "分隔线",
      syntax: "---",
      note: "单独一行输入三个及以上 `-`、`*` 或 `_`。",
      group: "core",
    },
    {
      id: "tables",
      category: "表格",
      syntax: "| 格式 | 原生支持 | 说明 |\n| :--- | :---: | ---: |\n| HTML | 是 | 单文件 |\n| PDF | 是 | 分页导出 |",
      note: "`:---`、`:---:`、`---:` 分别表示左对齐、居中、右对齐。",
      group: "extended",
    },
    {
      id: "highlight",
      category: "高亮与下划线",
      syntax: "标记 ==关键改动== 与 <u>下划线内容</u>。",
      note: "oh-my-md 实时预览原生支持的扩展行内语法。",
      group: "extended",
    },
    {
      id: "math",
      category: "数学公式（KaTeX）",
      syntax: "行内 $E = mc^2$ 与块级公式：\n\n$$\n\\sum_{i=1}^{n} i = \\frac{n(n+1)}{2}\n$$",
      note: "预览与各类导出均在本地使用 KaTeX 渲染。",
      group: "extended",
    },
    {
      id: "mermaid",
      category: "图表（Mermaid）",
      syntax: "```mermaid\nflowchart LR\n  写作 --> 预览 --> 导出\n```",
      note: "支持流程图、时序图等行内实时渲染。",
      group: "extended",
    },
    {
      id: "footnotes",
      category: "脚注",
      syntax: "纯文本 Markdown 始终保持可迁移性[^1]。\n\n[^1]: 无需依赖专有二进制格式。",
      note: "适合论文、技术规范与长文注释。",
      group: "extended",
    },
  ],
}
