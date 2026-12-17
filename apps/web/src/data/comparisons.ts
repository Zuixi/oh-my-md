import type { Locale } from "../lib/site"

export interface ComparisonRow {
  dim: string
  omd: string
  other: string
}

export interface ComparisonBullet {
  lead: string
  body: string
}

export interface ComparisonFaq {
  q: string
  a: string
}

export interface RelatedLink {
  path: string
  label: string
}

export interface ComparisonSpec {
  path: string
  otherName: string
  breadcrumb: string
  title: string
  description: string
  h1: string
  lead: string
  rows: ComparisonRow[]
  chooseOmd: ComparisonBullet[]
  chooseOther: ComparisonBullet[]
  faqs: ComparisonFaq[]
  related: RelatedLink[]
}

const OBSIDIAN: Record<Locale, ComparisonSpec> = {
  en: {
    path: "/alternatives/obsidian",
    otherName: "Obsidian",
    breadcrumb: "Obsidian Alternative",
    title: "oh-my-md vs Obsidian — Lightweight Single-File Markdown Editor",
    description:
      "Compare oh-my-md and Obsidian honestly: vault-based knowledge base with plugins and graph view vs. an instant, Apache-2.0 open-source desktop Markdown editor for plain files and clean Git diffs.",
    h1: "A lighter alternative to Obsidian for plain files.",
    lead: "Obsidian is built to be a networked second brain with vaults, backlinks, and a huge plugin ecosystem. oh-my-md solves a simpler job: opening any local .md file instantly in a clean, open-source editor without setting up a vault.",
    rows: [
      {
        dim: "Primary focus",
        omd: "Focused writing & editing for standalone files and project folders",
        other: "Personal knowledge management (PKM), linked notes, and second brain",
      },
      {
        dim: "Workspace setup",
        omd: "Open any .md file directly — no vault, no hidden config folder, no indexing",
        other: "Organizes notes inside vaults with a .obsidian settings directory",
      },
      {
        dim: "License & pricing",
        omd: "Free · Apache-2.0 open source (no commercial or sync tiers)",
        other: "Closed source · free for personal & commercial use (paid Sync, Publish, Catalyst)",
      },
      {
        dim: "Editing model",
        omd: "Inline live preview + ⌘E / Ctrl+E source mode over raw file bytes",
        other: "Live Preview, Source mode, and Reading view",
      },
      {
        dim: "Source fidelity / Git diff",
        omd: "Untouched raw bytes; even direct in-cell table edits apply byte-minimal patches",
        other: "Stores plain Markdown files; wikilinks and plugin syntax may add conventions",
      },
      {
        dim: "Large-document speed",
        omd: "Viewport-windowed: ~2.5 ms live p95 at 10 MB; ~2 ms source at 20 MB / 750k lines",
        other: "Fast for thousands of small notes; very large single files are heavier",
      },
      {
        dim: "Links, graph & canvas",
        omd: "Standard Markdown links and document outline (no graph view or Canvas)",
        other: "Backlinks, graph view, Canvas, Bases, properties, and daily notes",
      },
      {
        dim: "Plugins & themes",
        omd: "Intentional core scope (no plugin API); Light, Dark, System + custom CSS tokens",
        other: "Massive community plugin marketplace and theme gallery",
      },
      {
        dim: "Export formats",
        omd: "Self-contained HTML, paginated native PDF, 1x/2x/3x PNG on all 3 OSes",
        other: "Built-in PDF export; additional formats via community plugins",
      },
      {
        dim: "Mobile & sync",
        omd: "Desktop only (macOS, Windows, Linux); bring your own Git or folder sync",
        other: "Desktop + iOS & Android apps, plus optional first-party Obsidian Sync",
      },
    ],
    chooseOmd: [
      {
        lead: "Zero vault overhead",
        body: "double-click a README, spec, or scratch .md file anywhere on disk and start typing immediately.",
      },
      {
        lead: "Open-source software (Apache-2.0)",
        body: "inspectable codebase with no paid add-ons, no accounts, and zero telemetry.",
      },
      {
        lead: "Clean Git diffs & large single files",
        body: "ideal for repository docs, release notes, and multi-megabyte Markdown logs.",
      },
      {
        lead: "Built-in HTML, PDF & PNG export",
        body: "export consistent print-grade documents on macOS, Windows, and Linux without installing plugins.",
      },
    ],
    chooseOther: [
      {
        lead: "A networked knowledge base",
        body: "wikilinks, backlinks, graph view, Canvas, and cross-note search across thousands of files.",
      },
      {
        lead: "Deep customization via plugins",
        body: "thousands of community plugins for tasks, databases, citations, and spaced repetition.",
      },
      {
        lead: "Official mobile apps & sync",
        body: "native iOS and Android apps paired with encrypted first-party Obsidian Sync.",
      },
      {
        lead: "An integrated publishing workflow",
        body: "publish selected vault pages directly to the web with Obsidian Publish.",
      },
    ],
    faqs: [
      {
        q: "Can oh-my-md open Markdown files inside my Obsidian vault?",
        a: "Yes. Both apps store plain .md files on disk. oh-my-md can open any file in your vault for quick editing without rewriting unrelated formatting, though Obsidian-specific features like graph view, dataview blocks, or wikilink resolution stay in Obsidian.",
      },
      {
        q: "Does oh-my-md create hidden folders like .obsidian?",
        a: "No. oh-my-md leaves your document directories clean and stores only app-level recovery/snapshot data in your operating system's standard application data directory.",
      },
      {
        q: "Will oh-my-md add a plugin system or cloud sync?",
        a: "Not in the current roadmap. oh-my-md stays intentionally focused on fast, local, source-faithful desktop editing and pairs cleanly with Git, iCloud Drive, Syncthing, or any folder sync you already trust.",
      },
    ],
    related: [
      { path: "/alternatives/typora", label: "oh-my-md vs Typora" },
      { path: "/alternatives/vscode", label: "oh-my-md vs VS Code" },
      { path: "/docs/git-diff-clean-markdown", label: "Keep Git diffs clean" },
    ],
  },
  zh: {
    path: "/alternatives/obsidian",
    otherName: "Obsidian",
    breadcrumb: "Obsidian 对比",
    title: "oh-my-md vs Obsidian — 更轻量的单文件 Markdown 编辑器",
    description:
      "客观对比 oh-my-md 与 Obsidian：面向双链与插件生态的知识库，vs 开箱即用、无需建库、Apache-2.0 开源、源码零改写的轻量桌面 Markdown 编辑器。",
    h1: "如果不建知识库，更轻量的 Obsidian 替代方案。",
    lead: "Obsidian 是出色的网状“第二大脑”，擅长双链、图谱与庞大插件生态；oh-my-md 则专注解决更纯粹的需求——不用建 Vault、不用索引，随时双击打开硬盘上任意 .md 文件立即写作。",
    rows: [
      {
        dim: "核心定位",
        omd: "专注单文件与项目文件夹的轻量写作与编辑",
        other: "个人知识管理（PKM）、双向链接与“第二大脑”",
      },
      {
        dim: "打开方式 / 建库",
        omd: "直接打开任意 .md 文件——无需 Vault、无隐藏配置目录、无需建索引",
        other: "以 Vault（仓库）为单位组织笔记，目录内包含 .obsidian 配置文件夹",
      },
      {
        dim: "授权与价格",
        omd: "免费 · Apache-2.0 开源（无付费增值档位）",
        other: "闭源 · 个人与商用基础功能免费（Sync、Publish、Catalyst 为付费服务）",
      },
      {
        dim: "编辑模式",
        omd: "实时预览 + ⌘E / Ctrl+E 源码模式（基于原始字节投影）",
        other: "实时预览、源码模式与阅读视图",
      },
      {
        dim: "源码保真 / Git diff",
        omd: "字节零改写；即使是表内直编也仅应用最小范围补丁",
        other: "保存为纯文本 Markdown；双链或部分插件语法会引入额外约定",
      },
      {
        dim: "大文档性能",
        omd: "视口窗口化：10 MB 约 2.5 ms live p95；20 MB / 75 万行源码档约 2 ms",
        other: "擅长数千篇中小笔记；单个超大文件开销相对较高",
      },
      {
        dim: "双链、图谱与白板",
        omd: "标准 Markdown 链接与文档大纲（不提供关系图谱或 Canvas）",
        other: "双向链接、关系图谱、Canvas 白板、属性、日记等完整 PKM 能力",
      },
      {
        dim: "插件与主题",
        omd: "刻意克制核心范围（无插件 API）；浅色/深色/跟随系统 + 自定义 CSS 变量",
        other: "海量社区插件市场与主题库",
      },
      {
        dim: "导出能力",
        omd: "单文件 HTML、分页原生 PDF、1x/2x/3x PNG（三端一致）",
        other: "内置 PDF 导出；更多格式依赖社区插件",
      },
      {
        dim: "移动端与同步",
        omd: "仅桌面端（macOS / Windows / Linux）；配合 Git 或任意网盘同步",
        other: "桌面端 + iOS / Android 应用，提供官方 Obsidian Sync 服务",
      },
    ],
    chooseOmd: [
      {
        lead: "零建库负担",
        body: "随时双击打开 README、设计稿或临时 .md 文件，打开即写、用完即走。",
      },
      {
        lead: "完全开源（Apache-2.0）",
        body: "代码可审计、无账号、无付费订阅、零遥测上报。",
      },
      {
        lead: "干净的 Git diff 与超大单文件",
        body: "适合写代码仓库文档、发布日志与数 MB 级 Markdown 文件。",
      },
      {
        lead: "开箱即用的三端一致导出",
        body: "无需安装插件即可导出自包含 HTML、分页原生 PDF 与高清 PNG。",
      },
    ],
    chooseOther: [
      {
        lead: "网状知识库与双链整理",
        body: "需要双向链接、关系图谱、Canvas 白板与跨数千篇笔记的全局检索。",
      },
      {
        lead: "高度可定制的插件生态",
        body: "依赖任务管理、Dataview、文献引用、间隔重复等社区插件。",
      },
      {
        lead: "官方移动端与云同步",
        body: "希望在 iOS / Android 手机上随时读写并搭配加密 Obsidian Sync。",
      },
      {
        lead: "内置在线发布",
        body: "想直接把库内指定笔记通过 Obsidian Publish 发布为网站。",
      },
    ],
    faqs: [
      {
        q: "oh-my-md 可以直接打开我 Obsidian 仓库里的 .md 文件吗？",
        a: "可以。两者都使用标准纯文本 .md 文件。oh-my-md 可以打开并快速编辑且不改写无关格式，但关系图谱、Dataview 代码块或双链解析等 Obsidian 专属能力仍需在 Obsidian 中使用。",
      },
      {
        q: "oh-my-md 会在我的文件夹里生成类似 .obsidian 的隐藏目录吗？",
        a: "不会。oh-my-md 保持你的文档目录完全干净，崩溃恢复与本地快照都存放在操作系统标准的应用数据目录中。",
      },
      {
        q: "oh-my-md 以后会加入插件系统或云同步吗？",
        a: "当前路线图没有计划。我们刻意聚焦于轻量、本地、源码忠实的桌面编辑体验，你可以自由搭配 Git、iCloud Drive、Syncthing 或其他任意文件夹同步工具。",
      },
    ],
    related: [
      { path: "/alternatives/typora", label: "对比 Typora" },
      { path: "/alternatives/vscode", label: "对比 VS Code" },
      { path: "/docs/git-diff-clean-markdown", label: "保持 Git Diff 干净" },
    ],
  },
}

const VSCODE: Record<Locale, ComparisonSpec> = {
  en: {
    path: "/alternatives/vscode",
    otherName: "VS Code",
    breadcrumb: "VS Code Alternative",
    title: "oh-my-md vs VS Code — Focused Markdown Writing Without Split Panes",
    description:
      "Compare oh-my-md and VS Code for Markdown writing: a full IDE with side-by-side preview vs. a dedicated, single-pane live-preview editor with clean Git diffs and native PDF export.",
    h1: "A calmer alternative to VS Code for writing Markdown.",
    lead: "VS Code is an unmatched code editor, and you probably already keep it open. When it is time to draft a long spec, README, or article without squinting at split panes and extensions, oh-my-md gives you a dedicated inline writing surface.",
    rows: [
      {
        dim: "Primary focus",
        omd: "Dedicated Markdown reading, writing, and print-grade export",
        other: "General-purpose code editor and IDE for hundreds of languages",
      },
      {
        dim: "Preview experience",
        omd: "Single-pane inline live preview (syntax unfolds only at the cursor) + ⌘E / Ctrl+E",
        other: "Side-by-side split preview pane by default (inline rendering requires extensions)",
      },
      {
        dim: "Setup & extensions",
        omd: "Tables, KaTeX math, Mermaid diagrams, and Shiki highlighting built in",
        other: "Needs extensions for Mermaid, rich math, paste formatting, and PDF export",
      },
      {
        dim: "Source fidelity / Git diff",
        omd: "Raw-byte projection; untouched markers, escapes, and minimal table patches",
        other: "Plain-text editing (exact bytes preserved unless a formatter runs)",
      },
      {
        dim: "Table editing",
        omd: "Click inside rendered cells to edit; Smart Paste handles merged cells",
        other: "Raw pipe editing in text (formatting helpers available via extensions)",
      },
      {
        dim: "Export formats",
        omd: "Built-in self-contained HTML, paginated native PDF, and 1x/2x/3x PNG",
        other: "No built-in PDF/HTML export; requires third-party extensions",
      },
      {
        dim: "Footprint",
        omd: "Lightweight native shell + system WebView (~7 MB Windows installer)",
        other: "Full desktop IDE runtime (~100 MB+ installer, heavier with extensions)",
      },
      {
        dim: "Developer workflow",
        omd: "Pairs alongside your IDE; conflict-safe atomic saves catch external Git edits",
        other: "Integrated Git UI, terminal, debugger, LSP, and remote SSH/containers",
      },
    ],
    chooseOmd: [
      {
        lead: "Single-pane focus",
        body: "read and edit in one clean typographic canvas instead of managing two side-by-side panes.",
      },
      {
        lead: "Zero extension setup",
        body: "KaTeX math, Mermaid diagrams, syntax-highlighted code blocks, and visual tables work out of the box.",
      },
      {
        lead: "One-click PDF, HTML & PNG export",
        body: "share polished documents with teammates without installing Chromium-based export plugins.",
      },
      {
        lead: "Safe alongside Git & VS Code",
        body: "double-compare guarded saves detect external changes so switching branches never silently overwrites work.",
      },
    ],
    chooseOther: [
      {
        lead: "Code and docs in one window",
        body: "jump directly between source files, terminal commands, tests, and Markdown documentation.",
      },
      {
        lead: "Built-in Git & review tooling",
        body: "stage hunks, resolve merge conflicts, and inspect inline blame without leaving the editor.",
      },
      {
        lead: "Linters & repo automation",
        body: "run markdownlint, spellcheckers, Prettier, and custom tasks automatically on save.",
      },
      {
        lead: "Remote development",
        body: "edit Markdown inside WSL, Docker dev containers, or SSH hosts seamlessly.",
      },
    ],
    faqs: [
      {
        q: "Can I use oh-my-md and VS Code on the same Git repository?",
        a: "Yes. Many developers keep VS Code for coding and open docs or specs in oh-my-md. Because oh-my-md preserves raw bytes and uses guarded saves that verify disk hashes before writing, external edits or branch switches are caught cleanly.",
      },
      {
        q: "Does oh-my-md support keyboard shortcuts like VS Code?",
        a: "oh-my-md ships with familiar Markdown formatting shortcuts (bold, italic, headings, lists, links, tables, and ⌘E / Ctrl+E to toggle source mode). See the Keyboard Shortcuts guide for the complete list.",
      },
      {
        q: "Can I paste tables from Notion or spreadsheets into oh-my-md?",
        a: "Yes. Smart Paste converts rich HTML tables—including merged cells—into clean, editable Markdown tables, and you can also test basic table editing in our online Markdown Table Editor.",
      },
    ],
    related: [
      { path: "/alternatives/typora", label: "oh-my-md vs Typora" },
      { path: "/alternatives/obsidian", label: "oh-my-md vs Obsidian" },
      { path: "/docs/keyboard-shortcuts", label: "Keyboard shortcuts" },
    ],
  },
  zh: {
    path: "/alternatives/vscode",
    otherName: "VS Code",
    breadcrumb: "VS Code 对比",
    title: "oh-my-md vs VS Code — 告别双栏割裂的专注 Markdown 写作",
    description:
      "客观对比 oh-my-md 与 VS Code 写 Markdown 的体验：需要双栏预览与插件配置的全能 IDE，vs 开箱即用、单栏实时预览、源码零改写、内置原生 PDF 导出的轻量写作工具。",
    h1: "写 Markdown 时，比 VS Code 更安静的单栏选择。",
    lead: "VS Code 是无可替代的代码 IDE，你很可能每天都开着它。但当你需要专注撰写长篇设计稿、README 或技术文章，不想盯着左右双栏与一堆插件时，oh-my-md 提供了一个纯粹的所见即所得写作画布。",
    rows: [
      {
        dim: "核心定位",
        omd: "专注 Markdown 阅读、写作与印刷级导出",
        other: "面向数百种语言的通用代码编辑器与 IDE",
      },
      {
        dim: "预览方式",
        omd: "单栏行内实时预览（仅光标处展开语法）+ ⌘E / Ctrl+E 切源码",
        other: "默认左右双栏对照预览（行内渲染需安装第三方扩展）",
      },
      {
        dim: "开箱即用",
        omd: "内置表格直编、KaTeX 公式、Mermaid 图表与 Shiki 代码高亮",
        other: "Mermaid、数学公式增强、智能粘贴与 PDF 导出需自行装扩展",
      },
      {
        dim: "源码保真 / Git diff",
        omd: "基于原始字节投影；不改写无关标记，表内编辑也是最小范围补丁",
        other: "纯文本编辑（除非触发格式化工具，否则原样保留字节）",
      },
      {
        dim: "表格编辑",
        omd: "点击渲染后的单元格直接编辑；智能粘贴支持合并单元格",
        other: "在纯文本中手动编辑竖线（可借助插件辅助对齐）",
      },
      {
        dim: "导出格式",
        omd: "内置单文件 HTML、分页原生 PDF 与 1x/2x/3x PNG",
        other: "无内置 PDF/HTML 导出，需安装第三方扩展",
      },
      {
        dim: "体积与启动",
        omd: "原生轻量壳 + 系统 WebView（Windows 安装包 ~7 MB）",
        other: "完整桌面 IDE 运行时（安装包百 MB 级，装多扩展后更重）",
      },
      {
        dim: "开发工作流",
        omd: "与 IDE 互补；冲突安全的原子保存能识别外部 Git 变更",
        other: "集成 Git 面板、终端、调试器、LSP 与远程 SSH/容器开发",
      },
    ],
    chooseOmd: [
      {
        lead: "单栏沉浸式排版",
        body: "在一张干净的画布里阅读和写作，不再被左右双栏的同步滚动分散注意力。",
      },
      {
        lead: "零插件配置",
        body: "KaTeX 公式、Mermaid 图表、代码高亮与可视化表格全部开箱即用。",
      },
      {
        lead: "一键导出 PDF / HTML / PNG",
        body: "无需配置额外导出插件，即可把排版一致的文档发给同事或客户。",
      },
      {
        lead: "与 Git / VS Code 安全共存",
        body: "双比较守卫保存会在落盘前校验磁盘哈希，切分支或外部修改不会被静默覆盖。",
      },
    ],
    chooseOther: [
      {
        lead: "代码与文档同窗联动",
        body: "需要在源码文件、终端命令、单元测试与 Markdown 文档之间频繁跳转。",
      },
      {
        lead: "内置 Git 与评审工具",
        body: "习惯在编辑器内直接分块暂存、解决合并冲突与查看行内 blame。",
      },
      {
        lead: "校验器与仓库自动化",
        body: "依赖保存时自动运行 markdownlint、拼写检查、Prettier 与自定义任务。",
      },
      {
        lead: "远程开发环境",
        body: "需要直接在 WSL、Docker Dev Container 或 SSH 远端主机上编辑文档。",
      },
    ],
    faqs: [
      {
        q: "可以在同一个 Git 仓库里同时使用 oh-my-md 和 VS Code 吗？",
        a: "完全可以。很多开发者用 VS Code 写代码，用 oh-my-md 写设计稿和文档。由于 oh-my-md 保持源码字节零改写，且在保存前会校验磁盘哈希，外部改动或 Git 切分支都会被安全检测到。",
      },
      {
        q: "oh-my-md 支持常用的 Markdown 快捷键吗？",
        a: "支持。内置加粗、斜体、标题、列表、链接、表格及 ⌘E / Ctrl+E 源码切换等常用快捷键，完整列表可查阅「快捷键参考」文档。",
      },
      {
        q: "能把 Notion 或表格软件里的表格直接粘贴进来吗？",
        a: "可以。桌面版内置智能粘贴，可将富文本 HTML 表格（含合并单元格）转换为干净的 Markdown 表格；你也可以先在「在线表格编辑器」里体验单元格直编。",
      },
    ],
    related: [
      { path: "/alternatives/typora", label: "对比 Typora" },
      { path: "/alternatives/obsidian", label: "对比 Obsidian" },
      { path: "/docs/keyboard-shortcuts", label: "快捷键参考" },
    ],
  },
}

export const COMPARISONS = {
  obsidian: OBSIDIAN,
  vscode: VSCODE,
} as const
