import type { Locale } from "../lib/site"

export interface PerfRow {
  tier: string
  meta: string
  liveMs: number | null
  sourceMs: number
  openMs: number
  note?: string
}

export const PERF_ROWS: Record<Locale, PerfRow[]> = {
  en: [
    { tier: "350 KB", meta: "4,800 formatted paragraphs", liveMs: 2.5, sourceMs: 2, openMs: 10 },
    { tier: "1.3 MB", meta: "13,600 formatted paragraphs", liveMs: 2.5, sourceMs: 2, openMs: 8, note: "windowed" },
    { tier: "10 MB", meta: "380k lines", liveMs: 2.5, sourceMs: 2, openMs: 15, note: "windowed" },
    { tier: "20 MB", meta: "750k lines", liveMs: null, sourceMs: 2, openMs: 30, note: "source tier" },
  ],
  zh: [
    { tier: "350 KB", meta: "4,800 个富格式段落", liveMs: 2.5, sourceMs: 2, openMs: 10 },
    { tier: "1.3 MB", meta: "13,600 个富格式段落", liveMs: 2.5, sourceMs: 2, openMs: 8, note: "视口窗口化" },
    { tier: "10 MB", meta: "38 万行", liveMs: 2.5, sourceMs: 2, openMs: 15, note: "视口窗口化" },
    { tier: "20 MB", meta: "75 万行", liveMs: null, sourceMs: 2, openMs: 30, note: "源码档位" },
  ],
}

export interface CapabilityItem {
  index: string
  title: string
  body: string
}

export const CAPABILITY_INDEX: Record<Locale, CapabilityItem[]> = {
  en: [
    {
      index: "01",
      title: "Tables & Smart Paste",
      body: "In-cell editing with byte-minimal patches and full keyboard navigation. Paste from Notion, Feishu, Word, and HTML including rowspan and colspan.",
    },
    {
      index: "02",
      title: "KaTeX, Mermaid & Shiki off-thread",
      body: "Inline LaTeX popup, content-addressed Mermaid SVG disk cache for zero-flash reopens, and Shiki syntax highlighting inside an idle-reclaiming Web Worker.",
    },
    {
      index: "03",
      title: "Single-file first, folder ready",
      body: "Zero mandatory vault: double-click any .md file to edit, or open a folder for a virtualized file tree, Quick Open (⌘P), outline, and regex search.",
    },
    {
      index: "04",
      title: "First-class CJK & writing polish",
      body: "Tight selection geometry that copies exact Markdown across rendered blocks, Typewriter and Focus modes, and tested CJK IME and __bold__ flanking.",
    },
  ],
  zh: [
    {
      index: "01",
      title: "表格直编与智能粘贴",
      body: "表内直接编辑并以字节最小化补丁写回源码，支持完整键盘导航；可从 Notion、飞书、Word 与网页粘贴，含 rowspan/colspan 合并单元格。",
    },
    {
      index: "02",
      title: "KaTeX、Mermaid 与离主线程 Shiki",
      body: "KaTeX 行内 LaTeX 悬浮编辑、基于内容哈希的持久化 Mermaid SVG 磁盘缓存，以及运行在空闲自动回收 Web Worker 中的 Shiki 高亮。",
    },
    {
      index: "03",
      title: "单文件优先，文件夹就绪",
      body: "无需强制建库：双击任意 .md 即可打开编辑；打开文件夹即获得虚拟化文件树、快速打开（⌘P）、全文档大纲与正则查找替换。",
    },
    {
      index: "04",
      title: "一流的中文输入法与写作细节",
      body: "跨渲染块精确复制原 Markdown 的紧致选区几何、打字机与专注模式，以及经过严格验证的中文 IME 组词与 __粗体__ 边界行为。",
    },
  ],
}

export const SCOPE = {
  en: {
    inTitle: "In 1.0",
    inItems: [
      "True live preview over raw Markdown bytes (zero silent rewrites)",
      "Conflict-safe local files: atomic save, recovery, and snapshots",
      "Fast editing on very large documents via viewport windowing",
      "Native HTML, paginated PDF, and high-DPI PNG on all 3 OSes",
      "Small footprint (~7 MB Windows installer) using the system WebView",
    ],
    outTitle: "Deliberately omitted",
    outItems: [
      "No accounts, logins, paywalls, or telemetry",
      "No cloud sync or real-time collaboration (bring Git, iCloud, or Syncthing)",
      "No plugin runtime in 1.0 (deferred rather than half-built)",
      "No AI writing assistant surfaces or background uploads in 1.0",
      "No mobile apps—1.0 focuses strictly on desktop macOS, Windows, and Linux",
    ],
  },
  zh: {
    inTitle: "1.0 内置",
    inItems: [
      "基于原始 Markdown 字节的真正实时预览（零静默改写）",
      "冲突安全的本地文件链路：原子保存、崩溃恢复与本地快照",
      "依托视口窗口化的超大文档流畅编辑体验",
      "macOS / Windows / Linux 三端一致的 HTML、分页 PDF 与高清 PNG 导出",
      "轻量体积（Windows 安装包 ~7 MB），复用系统原生 WebView",
    ],
    outTitle: "刻意不做",
    outItems: [
      "无账号、无登录、无付费墙、无任何遥测上报",
      "无内置云同步与实时协作（可自由配合 Git、iCloud 或 Syncthing）",
      "1.0 暂不含插件运行时（宁可克制延后，也不做半成品）",
      "1.0 暂不内置 AI 写作助手界面或任何后台上传",
      "无移动端——1.0 专注打磨 macOS、Windows 与 Linux 桌面体验",
    ],
  },
} as const
