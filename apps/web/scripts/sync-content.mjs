#!/usr/bin/env node
/**
 * Syncs repository single-source-of-truth files into apps/web before Astro
 * runs: docs/images, docs/guides, root package.json version, and CHANGELOG.md.
 * Optionally queries GitHub Releases when FETCH_RELEASE=1 (for CI / Pages),
 * falling back cleanly to deterministic versioned URLs.
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const WEB_ROOT = fileURLToPath(new URL("..", import.meta.url))
const REPO_ROOT = fileURLToPath(new URL("../../..", import.meta.url))
const REPO_SLUG = "Zuixi/oh-my-md"
const GITHUB_BLOB_BASE = `https://github.com/${REPO_SLUG}/blob/main`
const RELEASE_FETCH_TIMEOUT_MS = 8000
const MAX_CHANGELOG_RELEASES = 15

const IMAGE_FILES = ["logo.png", "hero-dark.png", "hero-light.png"]

const GUIDE_MAPPINGS = [
  {
    src: "docs/guides/keyboard-shortcuts-en.md",
    dest: "src/content/docs/docs/keyboard-shortcuts.md",
    title: "Keyboard Shortcuts",
    description: "Complete reference of oh-my-md editor formatting and app-level keyboard shortcuts for macOS, Windows, and Linux.",
    editUrl: `${GITHUB_BLOB_BASE}/docs/guides/keyboard-shortcuts-en.md`,
  },
  {
    src: "docs/guides/keyboard-shortcuts.md",
    dest: "src/content/docs/zh/docs/keyboard-shortcuts.md",
    title: "快捷键参考",
    description: "oh-my-md 编辑格式化与应用级快捷键完整列表（macOS、Windows、Linux）。",
    editUrl: `${GITHUB_BLOB_BASE}/docs/guides/keyboard-shortcuts.md`,
  },
  {
    src: "docs/guides/troubleshooting-en.md",
    dest: "src/content/docs/docs/troubleshooting.md",
    title: "Logging & Troubleshooting",
    description: "How to enable opt-in diagnostic logging, locate log files, and export redacted support bundles in oh-my-md.",
    editUrl: `${GITHUB_BLOB_BASE}/docs/guides/troubleshooting-en.md`,
  },
  {
    src: "docs/guides/troubleshooting.md",
    dest: "src/content/docs/zh/docs/troubleshooting.md",
    title: "日志与故障排查",
    description: "如何在 oh-my-md 中开启按需诊断日志、定位日志目录并导出脱敏后的排错诊断包。",
    editUrl: `${GITHUB_BLOB_BASE}/docs/guides/troubleshooting.md`,
  },
  {
    src: "docs/guides/windows-installer.md",
    dest: "src/content/docs/zh/docs/windows-installer.md",
    title: "Windows 安装包策略",
    description: "oh-my-md Windows 单一 NSIS 安装器策略、旧版 MSI 迁移、WinGet 分发与 WebView2 引导说明。",
    editUrl: `${GITHUB_BLOB_BASE}/docs/guides/windows-installer.md`,
  },
]

function ensureDir(filePath) {
  mkdirSync(dirname(filePath), { recursive: true })
}

function writeIfChanged(filePath, content) {
  ensureDir(filePath)
  if (existsSync(filePath) && readFileSync(filePath, "utf8") === content) return
  writeFileSync(filePath, content, "utf8")
}

function syncImages() {
  const destDir = join(WEB_ROOT, "public", "images")
  mkdirSync(destDir, { recursive: true })
  for (const name of IMAGE_FILES) {
    const src = join(REPO_ROOT, "docs", "images", name)
    if (existsSync(src)) {
      copyFileSync(src, join(destDir, name))
    }
  }
}

function transformGuide(raw, meta) {
  let body = raw.replace(/\r\n/g, "\n")
  // Strip leading H1 (Starlight renders the frontmatter title as H1).
  body = body.replace(/^#\s+[^\n]+\n+/, "")
  // Strip repository-local language-switcher quote lines.
  body = body.replace(/^>\s*\[English\]\(\.\/[^)]+\)\s*·\s*\[简体中文\]\(\.\/[^)]+\)\s*\n+/m, "")
  // Rewrite relative links outside docs/guides to canonical GitHub URLs.
  body = body.replace(/\]\(\.\.\/superpowers\/([^)]+)\)/g, `](${GITHUB_BLOB_BASE}/docs/superpowers/$1)`)
  body = body.replace(/\]\(\.\.\/\.\.\/(SECURITY\.md|CONTRIBUTING\.md|LICENSE)\)/g, `](${GITHUB_BLOB_BASE}/$1)`)
  body = body.replace(/\]\(\.\.\/([^)]+)\)/g, `](${GITHUB_BLOB_BASE}/docs/$1)`)

  const frontmatter = [
    "---",
    `title: ${JSON.stringify(meta.title)}`,
    `description: ${JSON.stringify(meta.description)}`,
    `editUrl: ${JSON.stringify(meta.editUrl)}`,
    "---",
    "",
  ].join("\n")

  return frontmatter + body.trimStart()
}

function syncGuides() {
  for (const item of GUIDE_MAPPINGS) {
    const srcPath = join(REPO_ROOT, item.src)
    if (!existsSync(srcPath)) continue
    const raw = readFileSync(srcPath, "utf8")
    const out = transformGuide(raw, item)
    writeIfChanged(join(WEB_ROOT, item.dest), out)
  }
}

function parseChangelog(raw) {
  const normalized = raw.replace(/\r\n/g, "\n")
  const chunks = normalized.split(/(?=^## v)/m).filter((c) => /^## v/.test(c))
  const releases = []

  for (const chunk of chunks.slice(0, MAX_CHANGELOG_RELEASES)) {
    const headerMatch = chunk.match(/^## (v[\d.]+)\s*-\s*([^\n]+)\n([\s\S]*)$/)
    if (!headerMatch) continue
    const [, tag, date, body] = headerMatch
    const parts = body.split(/\n---\n/)
    const en = (parts[0] ?? "").trim()
    const zh = (parts.slice(1).join("\n---\n") || parts[0] || "").trim()
    releases.push({ tag, date: date.trim(), en, zh })
  }

  return releases
}

function fallbackRelease(version) {
  const tag = `v${version}`
  const base = `https://github.com/${REPO_SLUG}/releases/download/${tag}`
  return {
    version,
    tag,
    publishedAt: null,
    releaseUrl: `https://github.com/${REPO_SLUG}/releases/tag/${tag}`,
    latestUrl: `https://github.com/${REPO_SLUG}/releases/latest`,
    checksumsUrl: `${base}/SHA256SUMS.txt`,
    assets: {
      macos: `${base}/oh-my-md_${version}_universal.dmg`,
      windows: `${base}/oh-my-md_${version}_x64-setup.exe`,
      linuxAppImage: `${base}/oh-my-md_${version}_amd64.AppImage`,
      linuxDeb: `${base}/oh-my-md_${version}_amd64.deb`,
    },
    source: "package-json",
  }
}

async function resolveRelease(version) {
  const fallback = fallbackRelease(version)
  if (process.env.FETCH_RELEASE !== "1") return fallback

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), RELEASE_FETCH_TIMEOUT_MS)
  try {
    const headers = {
      Accept: "application/vnd.github+json",
      "User-Agent": "oh-my-md-web-build",
    }
    if (process.env.GITHUB_TOKEN) {
      headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`
    }
    const res = await fetch(`https://api.github.com/repos/${REPO_SLUG}/releases/latest`, {
      headers,
      signal: controller.signal,
    })
    if (!res.ok) return fallback
    const data = await res.json()
    const tag = typeof data.tag_name === "string" ? data.tag_name : fallback.tag
    const resolvedVersion = tag.replace(/^v/, "")
    const assets = Array.isArray(data.assets) ? data.assets : []
    const find = (predicate) => assets.find((a) => typeof a?.name === "string" && predicate(a.name))?.browser_download_url

    return {
      version: resolvedVersion,
      tag,
      publishedAt: typeof data.published_at === "string" ? data.published_at : null,
      releaseUrl: typeof data.html_url === "string" ? data.html_url : fallback.releaseUrl,
      latestUrl: fallback.latestUrl,
      checksumsUrl: find((n) => n === "SHA256SUMS.txt") ?? fallback.latestUrl,
      assets: {
        macos: find((n) => n.endsWith(".dmg")) ?? fallback.latestUrl,
        windows: find((n) => n.endsWith("-setup.exe")) ?? fallback.latestUrl,
        linuxAppImage: find((n) => n.endsWith(".AppImage")) ?? fallback.latestUrl,
        linuxDeb: find((n) => n.endsWith(".deb")) ?? fallback.latestUrl,
      },
      source: "github-api",
    }
  } catch {
    return fallback
  } finally {
    clearTimeout(timer)
  }
}

async function main() {
  syncImages()
  syncGuides()

  const rootPkg = JSON.parse(readFileSync(join(REPO_ROOT, "package.json"), "utf8"))
  const release = await resolveRelease(rootPkg.version)
  writeIfChanged(
    join(WEB_ROOT, "src", "data", "generated", "release.json"),
    `${JSON.stringify(release, null, 2)}\n`,
  )

  const changelogPath = join(REPO_ROOT, "CHANGELOG.md")
  const changelog = existsSync(changelogPath)
    ? parseChangelog(readFileSync(changelogPath, "utf8"))
    : []
  writeIfChanged(
    join(WEB_ROOT, "src", "data", "generated", "changelog.json"),
    `${JSON.stringify(changelog, null, 2)}\n`,
  )

  console.log(`[web:sync] synced images, ${GUIDE_MAPPINGS.length} guides, release ${release.tag} (${release.source}), ${changelog.length} changelog entries`)
}

main()
