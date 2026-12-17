import { execFileSync } from "node:child_process"
import { fileURLToPath } from "node:url"
import { defineConfig } from "astro/config"
import starlight from "@astrojs/starlight"
import sitemap from "@astrojs/sitemap"

const MONOREPO_ROOT = fileURLToPath(new URL("../..", import.meta.url))
const SITE_URL = "https://oh-my-md.app"
const GOOGLE_FONTS_URL =
  "https://fonts.googleapis.com/css2?family=IBM+Plex+Mono:wght@400;500;600&family=IBM+Plex+Sans:wght@400;500;600&family=Newsreader:ital,opsz,wght@0,6..72,400;0,6..72,500;0,6..72,600;1,6..72,400&family=Plus+Jakarta+Sans:wght@500;600;700&display=swap"

const ROUTE_SOURCE_MAP = {
  "/": "apps/web/src/components/LandingPage.astro",
  "/download": "apps/web/src/components/DownloadPage.astro",
  "/changelog": "CHANGELOG.md",
  "/editor": "apps/web/src/components/OnlineEditorPage.astro",
  "/tools/markdown-table-editor": "apps/web/src/components/TableEditorPage.astro",
  "/tools/markdown-to-html": "apps/web/src/components/MarkdownToHtmlPage.astro",
  "/tools/markdown-cheat-sheet": "apps/web/src/components/CheatSheetPage.astro",
  "/alternatives/typora": "apps/web/src/components/TyporaAlternativePage.astro",
  "/alternatives/obsidian": "apps/web/src/data/comparisons.ts",
  "/alternatives/vscode": "apps/web/src/data/comparisons.ts",
  "/docs": "apps/web/src/content/docs/docs/index.md",
  "/docs/custom-themes": "apps/web/src/content/docs/docs/custom-themes.md",
  "/docs/keyboard-shortcuts": "docs/guides/keyboard-shortcuts.md",
  "/docs/troubleshooting": "docs/guides/troubleshooting.md",
  "/docs/windows-installer": "apps/web/src/content/docs/docs/windows-installer.md",
  "/docs/git-diff-clean-markdown": "apps/web/src/content/docs/docs/git-diff-clean-markdown.md",
  "/docs/large-markdown-files": "apps/web/src/content/docs/docs/large-markdown-files.md",
  "/docs/export-markdown-pdf-html": "apps/web/src/content/docs/docs/export-markdown-pdf-html.md",
}

const lastModCache = new Map()
const BUILD_DATE = new Date().toISOString()

function getLastModForUrl(url) {
  let pathname = "/"
  try {
    pathname = new URL(url).pathname.replace(/\/+$/, "") || "/"
  } catch {
    return BUILD_DATE
  }
  const normalized = pathname === "/zh" ? "/" : pathname.replace(/^\/zh(?=\/)/, "")
  const relPath = ROUTE_SOURCE_MAP[normalized]
  if (!relPath) return BUILD_DATE
  if (lastModCache.has(relPath)) return lastModCache.get(relPath)
  try {
    const out = execFileSync("git", ["log", "-1", "--format=%cI", "--", relPath], {
      cwd: MONOREPO_ROOT,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim()
    const resolved = out || BUILD_DATE
    lastModCache.set(relPath, resolved)
    return resolved
  } catch {
    lastModCache.set(relPath, BUILD_DATE)
    return BUILD_DATE
  }
}

export default defineConfig({
  site: SITE_URL,
  output: "static",
  trailingSlash: "never",
  integrations: [
    starlight({
      title: "oh-my-md",
      description: "Free, local-first, source-faithful Markdown editor with true live preview.",
      favicon: "/favicon.svg",
      disable404Route: true,
      tableOfContents: { minHeadingLevel: 2, maxHeadingLevel: 3 },
      components: {
        Head: "./src/components/starlight/Head.astro",
        Header: "./src/components/starlight/Header.astro",
        PageTitle: "./src/components/starlight/PageTitle.astro",
        Sidebar: "./src/components/starlight/Sidebar.astro",
      },
      logo: {
        light: "./src/assets/logo-light.svg",
        dark: "./src/assets/logo-dark.svg",
        replacesTitle: true,
      },
      defaultLocale: "root",
      locales: {
        root: {
          label: "English",
          lang: "en",
        },
        zh: {
          label: "简体中文",
          lang: "zh-Hans",
        },
      },
      social: [
        { icon: "github", label: "GitHub", href: "https://github.com/Zuixi/oh-my-md" },
      ],
      customCss: ["./src/styles/tokens.css", "./src/styles/starlight-custom.css"],
      editLink: {
        baseUrl: "https://github.com/Zuixi/oh-my-md/tree/main/apps/web/",
      },
      head: [
        {
          tag: "meta",
          attrs: { name: "theme-color", content: "#F4F5F6", media: "(prefers-color-scheme: light)" },
        },
        {
          tag: "meta",
          attrs: { name: "theme-color", content: "#121212", media: "(prefers-color-scheme: dark)" },
        },
        {
          tag: "link",
          attrs: { rel: "preconnect", href: "https://fonts.googleapis.com" },
        },
        {
          tag: "link",
          attrs: { rel: "preconnect", href: "https://fonts.gstatic.com", crossorigin: "" },
        },
        {
          tag: "link",
          attrs: { rel: "stylesheet", href: GOOGLE_FONTS_URL },
        },
        {
          tag: "meta",
          attrs: { property: "og:site_name", content: "oh-my-md" },
        },
        {
          tag: "meta",
          attrs: { property: "og:image", content: `${SITE_URL}/og/docs.png` },
        },
        {
          tag: "meta",
          attrs: { name: "twitter:card", content: "summary_large_image" },
        },
      ],
      sidebar: [
        {
          label: "Start Here",
          translations: { "zh-Hans": "快速开始" },
          items: [
            {
              label: "Getting Started",
              translations: { "zh-Hans": "入门指南" },
              slug: "docs",
            },
            {
              label: "Download & Install",
              translations: { "zh-Hans": "下载与安装" },
              link: "/download",
            },
          ],
        },
        {
          label: "Guides",
          translations: { "zh-Hans": "使用指南" },
          items: [
            {
              label: "Keyboard Shortcuts",
              translations: { "zh-Hans": "快捷键参考" },
              slug: "docs/keyboard-shortcuts",
            },
            {
              label: "Custom CSS Themes",
              translations: { "zh-Hans": "自定义 CSS 主题" },
              slug: "docs/custom-themes",
            },
            {
              label: "Logging & Troubleshooting",
              translations: { "zh-Hans": "日志与故障排查" },
              slug: "docs/troubleshooting",
            },
            {
              label: "Clean Git Diffs",
              translations: { "zh-Hans": "保持 Git Diff 干净" },
              slug: "docs/git-diff-clean-markdown",
            },
            {
              label: "Large Markdown Files",
              translations: { "zh-Hans": "大文档流畅编辑" },
              slug: "docs/large-markdown-files",
            },
            {
              label: "Export to PDF, HTML & PNG",
              translations: { "zh-Hans": "导出 PDF / HTML / PNG" },
              slug: "docs/export-markdown-pdf-html",
            },
            {
              label: "Windows Installer Policy",
              translations: { "zh-Hans": "Windows 安装包策略" },
              slug: "docs/windows-installer",
            },
          ],
        },
        {
          label: "Tools & Compare",
          translations: { "zh-Hans": "工具与对比" },
          items: [
            {
              label: "Online Editor",
              translations: { "zh-Hans": "在线编辑器" },
              link: "/editor",
            },
            {
              label: "Table Editor",
              translations: { "zh-Hans": "表格编辑器" },
              link: "/tools/markdown-table-editor",
            },
            {
              label: "Markdown to HTML",
              translations: { "zh-Hans": "Markdown 转 HTML" },
              link: "/tools/markdown-to-html",
            },
            {
              label: "Markdown Cheat Sheet",
              translations: { "zh-Hans": "Markdown 速查表" },
              link: "/tools/markdown-cheat-sheet",
            },
            {
              label: "vs Typora",
              translations: { "zh-Hans": "对比 Typora" },
              link: "/alternatives/typora",
            },
            {
              label: "vs Obsidian",
              translations: { "zh-Hans": "对比 Obsidian" },
              link: "/alternatives/obsidian",
            },
            {
              label: "vs VS Code",
              translations: { "zh-Hans": "对比 VS Code" },
              link: "/alternatives/vscode",
            },
            {
              label: "Changelog",
              translations: { "zh-Hans": "更新日志" },
              link: "/changelog",
            },
          ],
        },
      ],
    }),
    sitemap({
      i18n: {
        defaultLocale: "en",
        locales: {
          en: "en",
          zh: "zh-Hans",
        },
      },
      filter: (page) => !page.includes("/404"),
      serialize(item) {
        return { ...item, lastmod: getLastModForUrl(item.url) }
      },
    }),
  ],
  vite: {
    server: {
      fs: {
        allow: [MONOREPO_ROOT],
      },
    },
    optimizeDeps: {
      exclude: ["@omd/engine"],
    },
    worker: {
      format: "es",
    },
    build: {
      target: "es2022",
    },
  },
})
