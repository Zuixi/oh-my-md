import type { Locale } from "../lib/site"

export interface PlaygroundSample {
  id: string
  filename: string
  content: string
}

const EN_SAMPLES: PlaygroundSample[] = [
  {
    id: "overview",
    filename: "overview.md",
    content: `# Live preview. Untouched bytes.

**oh-my-md** renders Markdown as you write—without silently rewriting your file on save. Press **Ctrl/⌘ E** (or click the button above) to inspect the exact raw source.

- [x] True inline live preview — marks appear when your cursor enters them
- [x] Byte-minimal edits — clean, readable \`git diff\` on every commit
- [x] ==Highlights==, ~~strikethrough~~, <u>underline</u>, and clickable footnotes[^1]
- [ ] Click directly inside the table below to edit a cell

| Metric | 350 KB | 10 MB (380k lines) |
| --- | ---: | ---: |
| Live typing p95 | ~2.5 ms | ~2.5 ms |
| Source typing p95 | ~2 ms | ~2 ms |
| Main-thread open | ~10 ms | ~15 ms |

> Live preview is a projection over your raw \`.md\` bytes, never a rich-text AST that reformats your document behind your back.

[^1]: Every edit here runs on the real \`@omd/engine\` package shipped in the desktop app.
`,
  },
  {
    id: "rich",
    filename: "math-code.md",
    content: `## Math, code & inline formatting

Inline math like $E = mc^2$ and display equations render with KaTeX—click an expression to inspect or edit it directly:

$$
\\mathrm{p95}(T_{\\text{keystroke}}) \\ll \\frac{1000\\,\\text{ms}}{60} \\approx 16.67\\,\\text{ms}
$$

Fenced code blocks are highlighted with **Shiki** in dual light/dark themes:

\`\`\`rust
pub enum SaveOutcome {
    Saved { version: String },
    Conflict { current_hash: String },
}
\`\`\`

Try typing \`**bold**\`, \`==highlight==\`, or switching between **Live** and **Source** mode.
`,
  },
  {
    id: "table",
    filename: "release-matrix.md",
    content: `## Direct in-cell table editing

Click any cell below to edit in place. Only the bytes you change are patched—neighboring columns and untouched lines stay identical.

| Platform | Package | Auto-update | Export |
| --- | --- | :---: | --- |
| macOS | Universal \`.dmg\` | Yes (minisign) | HTML, PDF, PNG |
| Windows x64 | NSIS \`-setup.exe\` | Yes (minisign) | HTML, PDF, PNG |
| Linux x64 | \`.AppImage\` | Yes (minisign) | HTML, PDF, PNG |
| Linux x64 | \`.deb\` | Manual notify | HTML, PDF, PNG |
`,
  },
]

const ZH_SAMPLES: PlaygroundSample[] = [
  {
    id: "overview",
    filename: "overview.md",
    content: `# 所见即所得，字节零改写

**oh-my-md** 在你输入时实时渲染 Markdown，且**绝不在保存时偷偷重写你的源码**。按下 **Ctrl/⌘ E**（或点击右上角切换按钮）即可瞬间查看原始文本。

- [x] 真正的实时预览——光标进入时展开语法标记，离开即渲染
- [x] 字节最小化编辑——每次提交都保持干净、易读的 \`git diff\`
- [x] 支持 ==高亮==、~~删除线~~、<u>下划线</u>、__中文粗体__ 与脚注[^1]
- [ ] 直接点击下方表格的任意单元格试试表内直编

| 指标 | 350 KB | 10 MB（38 万行） |
| --- | ---: | ---: |
| 实时输入 p95 | ~2.5 ms | ~2.5 ms |
| 源码输入 p95 | ~2 ms | ~2 ms |
| 主线程打开耗时 | ~10 ms | ~15 ms |

> 实时预览只是原始 \`.md\` 字节上的投影，而不是在后台暗自重排你文档的富文本 AST。

[^1]: 此处运行的就是桌面端同款 \`@omd/engine\` 核心引擎，100% 在你的浏览器本地执行。
`,
  },
  {
    id: "rich",
    filename: "math-code.md",
    content: `## 公式与代码高亮

行内公式 $E = mc^2$ 与块级公式均由 KaTeX 渲染，点击即可编辑：

$$
\\mathrm{p95}(T_{\\text{keystroke}}) \\ll \\frac{1000\\,\\text{ms}}{60} \\approx 16.67\\,\\text{ms}
$$

代码块采用 **Shiki** 渲染，自动同步网站与编辑器的亮/暗双主题：

\`\`\`rust
pub enum SaveOutcome {
    Saved { version: String },
    Conflict { current_hash: String },
}
\`\`\`

试着输入 \`**加粗**\`、\`==重点==\`，或点击顶部按钮切换**实时 / 源码**模式。
`,
  },
  {
    id: "table",
    filename: "release-matrix.md",
    content: `## 表格单元格直接编辑

直接点击下方任意单元格修改内容。引擎只修补你改动的那几个字节，相邻列与未触碰的行保持原样。

| 平台 | 安装包格式 | 应用内更新 | 导出格式 |
| --- | --- | :---: | --- |
| macOS | Universal \`.dmg\` | 支持（minisign） | HTML / PDF / PNG |
| Windows x64 | NSIS \`-setup.exe\` | 支持（minisign） | HTML / PDF / PNG |
| Linux x64 | \`.AppImage\` | 支持（minisign） | HTML / PDF / PNG |
| Linux x64 | \`.deb\` | 提示手动更新 | HTML / PDF / PNG |
`,
  },
]

export function getSamples(locale: Locale): PlaygroundSample[] {
  return locale === "zh" ? ZH_SAMPLES : EN_SAMPLES
}

export const TABLE_TOOL_SAMPLE: Record<Locale, string> = {
  en: `| Feature | oh-my-md | Split-pane editors | Rich-text AST editors |
| --- | :---: | :---: | :---: |
| True live preview | Yes | No | Yes |
| Preserves raw Markdown bytes | Yes | Yes | Often reformats |
| Direct in-cell table editing | Yes | No | Yes |
| 10 MB windowed live typing | ~2.5 ms | Varies | Often lags |
`,
  zh: `| 能力 | oh-my-md | 左右分栏编辑器 | 富文本 AST 编辑器 |
| --- | :---: | :---: | :---: |
| 实时所见即所得 | 支持 | 否 | 支持 |
| 保持原始 Markdown 字节 | 支持 | 支持 | 常暗自重排 |
| 表格单元格直接编辑 | 支持 | 否 | 支持 |
| 10 MB 文档实时输入 | ~2.5 ms | 视实现而定 | 常出现卡顿 |
`,
}
