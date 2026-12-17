import type { Locale } from "./site"

export const NAV_LABELS = {
  en: {
    homeLabel: "oh-my-md home",
    primaryNav: "Primary",
    mobileNav: "Mobile primary",
    skipToContent: "Skip to main content",
    features: "Features",
    performance: "Performance",
    editor: "Editor",
    tableEditor: "Table Editor",
    docs: "Docs",
    changelog: "Changelog",
    download: "Download",
    github: "GitHub",
    githubLabel: "GitHub repository",
    switchLang: "中文",
    toggleTheme: "Toggle color theme",
    openMenu: "Toggle navigation menu",
  },
  zh: {
    homeLabel: "oh-my-md 首页",
    primaryNav: "主导航",
    mobileNav: "移动端主导航",
    skipToContent: "跳至正文",
    features: "特性",
    performance: "性能",
    editor: "在线体验",
    tableEditor: "表格编辑器",
    docs: "文档",
    changelog: "更新日志",
    download: "下载",
    github: "GitHub",
    githubLabel: "GitHub 仓库",
    switchLang: "EN",
    toggleTheme: "切换亮暗主题",
    openMenu: "切换导航菜单",
  },
} as const

export const UI_LABELS = {
  en: {
    copy: "Copy",
    copied: "Copied",
    copyFailed: "Failed",
  },
  zh: {
    copy: "复制",
    copied: "已复制",
    copyFailed: "复制失败",
  },
} as const

export const FOOTER_LABELS = {
  en: {
    tagline: "Free, local-first, source-faithful desktop Markdown editor for macOS, Windows, and Linux.",
    product: "Product",
    resources: "Resources",
    compare: "Compare",
    tools: "Free Tools",
    toolsCompare: "Tools & Compare",
    download: "Download",
    features: "Features",
    performance: "Performance",
    changelog: "Changelog",
    docs: "Documentation",
    shortcuts: "Keyboard Shortcuts",
    themes: "Custom CSS Themes",
    troubleshooting: "Troubleshooting",
    typora: "Typora Alternative",
    obsidian: "Obsidian Alternative",
    vscode: "VS Code Alternative",
    onlineEditor: "Online Markdown Editor",
    tableEditor: "Markdown Table Editor",
    markdownToHtml: "Markdown to HTML",
    cheatSheet: "Markdown Cheat Sheet",
    github: "GitHub",
    security: "Security & Privacy",
    contributing: "Contributing",
    license: "Apache-2.0 License",
    copyright: "© 2026 Qing Zee & oh-my-md contributors. No accounts. No telemetry.",
  },
  zh: {
    tagline: "免费开源、纯本地、源码忠实的跨平台桌面 Markdown 编辑器。",
    product: "产品",
    resources: "文档与资源",
    compare: "对比",
    tools: "免费在线工具",
    toolsCompare: "工具与对比",
    download: "下载安装",
    features: "核心特性",
    performance: "性能实测",
    changelog: "更新日志",
    docs: "使用文档",
    shortcuts: "快捷键参考",
    themes: "自定义 CSS 主题",
    troubleshooting: "日志与排错",
    typora: "Typora 免费替代",
    obsidian: "Obsidian 对比",
    vscode: "VS Code 对比",
    onlineEditor: "在线 Markdown 编辑器",
    tableEditor: "在线表格编辑器",
    markdownToHtml: "Markdown 转 HTML",
    cheatSheet: "Markdown 速查表",
    github: "GitHub",
    security: "安全与隐私",
    contributing: "参与贡献",
    license: "Apache-2.0 协议",
    copyright: "© 2026 Qing Zee 及 oh-my-md 贡献者。无账号，无遥测。",
  },
} as const

export function getNav(locale: Locale) {
  return NAV_LABELS[locale]
}

export function getUi(locale: Locale) {
  return UI_LABELS[locale]
}

export function getFooter(locale: Locale) {
  return FOOTER_LABELS[locale]
}
