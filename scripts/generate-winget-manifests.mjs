#!/usr/bin/env node
/**
 * Generate WinGet manifests (microsoft/winget-pkgs) for a published oh-my-md release.
 *
 * Usage:
 *   node scripts/generate-winget-manifests.mjs \
 *     --version 0.1.6 \
 *     --sha256 <64-hex> \
 *     --release-date 2026-11-25 \
 *     --out ./winget-out
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { parseArgs } from "node:util"

const ROOT = fileURLToPath(new URL("..", import.meta.url))
const TAURI_CONF_PATH = join(ROOT, "apps", "desktop", "src-tauri", "tauri.conf.json")

export const WINGET_PACKAGE_ID = "Zuixi.oh-my-md"
export const WINGET_MANIFEST_VERSION = "1.28.0"
export const WINGET_REPO_URL = "https://github.com/Zuixi/oh-my-md"

const SEMVER_RE = /^\d+\.\d+\.\d+$/
const SHA256_RE = /^[0-9a-fA-F]{64}$/
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/

const SECONDARY_LOCALES = [
  {
    locale: "zh-CN",
    shortDescription: "快速、源码保真的本地优先 Markdown 编辑器",
    description:
      "免费开源的本地优先、源码保真 Markdown 编辑器，支持实时预览、表格单元格内编辑、KaTeX 公式、Mermaid 图表以及原生 HTML/PDF/PNG 导出。",
    tags: ["markdown", "编辑器", "笔记", "写作"],
  },
  {
    locale: "ja-JP",
    shortDescription: "高速でソース忠実なローカルファーストMarkdownエディター",
    description:
      "ライブプレビュー、セル内テーブル編集、KaTeX数式、Mermaid図表、ネイティブHTML/PDF/PNGエクスポートを備えた、無料のローカルファースト・ソース忠実Markdownエディターです。",
    tags: ["markdown", "エディター", "ノート", "執筆"],
  },
  {
    locale: "ko-KR",
    shortDescription: "빠르고 원본에 충실한 로컬 우선 Markdown 편집기",
    description:
      "실시간 미리보기, 셀 내 표 편집, KaTeX 수식, Mermaid 다이어그램 및 네이티브 HTML/PDF/PNG 내보내기를 지원하는 무료 로컬 우선 원본 충실 Markdown 편집기입니다.",
    tags: ["markdown", "편집기", "노트", "글쓰기"],
  },
]

export function readTauriMetadata(confPath = TAURI_CONF_PATH) {
  const conf = JSON.parse(readFileSync(confPath, "utf8"))
  const productName = conf.productName
  const publisher = conf.bundle?.publisher
  const shortDescription = conf.bundle?.shortDescription
  if (!productName || !publisher || !shortDescription) {
    throw new Error(`Missing required productName/publisher/shortDescription in ${confPath}`)
  }
  return { productName, publisher, shortDescription }
}

export function buildWingetManifests({
  version,
  sha256,
  releaseDate,
  productName,
  publisher,
  shortDescription,
}) {
  if (!SEMVER_RE.test(version)) {
    throw new Error(`--version must be exact X.Y.Z semver (got ${JSON.stringify(version)})`)
  }
  if (!SHA256_RE.test(sha256)) {
    throw new Error(`--sha256 must be a 64-character hex digest (got ${JSON.stringify(sha256)})`)
  }
  if (!ISO_DATE_RE.test(releaseDate)) {
    throw new Error(`--release-date must be YYYY-MM-DD (got ${JSON.stringify(releaseDate)})`)
  }

  const tag = `v${version}`
  const installerUrl = `${WINGET_REPO_URL}/releases/download/${tag}/${productName}_${version}_x64-setup.exe`
  const shaUpper = sha256.toUpperCase()
  const schemaBase = "https://aka.ms/winget-manifest"

  const versionYaml = [
    `# yaml-language-server: $schema=${schemaBase}.version.${WINGET_MANIFEST_VERSION}.schema.json`,
    "",
    `PackageIdentifier: ${WINGET_PACKAGE_ID}`,
    `PackageVersion: ${version}`,
    "DefaultLocale: en-US",
    "ManifestType: version",
    `ManifestVersion: ${WINGET_MANIFEST_VERSION}`,
    "",
  ].join("\n")

  const installerYaml = [
    `# yaml-language-server: $schema=${schemaBase}.installer.${WINGET_MANIFEST_VERSION}.schema.json`,
    "",
    `PackageIdentifier: ${WINGET_PACKAGE_ID}`,
    `PackageVersion: ${version}`,
    "Platform:",
    "- Windows.Desktop",
    "InstallerType: nullsoft",
    "Scope: user",
    // Do not override SilentWithProgress to /P: Tauri's NSIS template calls
    // MUI_LANGDLL_DISPLAY unconditionally in .onInit when displayLanguageSelector
    // is enabled, which blocks /P on a clean machine waiting for language input.
    // Omitting InstallerSwitches lets WinGet use nullsoft's default /S for both
    // Silent and SilentWithProgress (which also activates our exit-1603 MSI guard).
    "ExpectedReturnCodes:",
    "- InstallerReturnCode: 1603",
    "  ReturnResponse: custom",
    `  ReturnResponseUrl: ${WINGET_REPO_URL}/blob/main/docs/guides/windows-installer.md`,
    "UpgradeBehavior: install",
    "FileExtensions:",
    "- md",
    "- markdown",
    "- mdx",
    `ReleaseDate: ${releaseDate}`,
    "AppsAndFeaturesEntries:",
    `- DisplayName: ${productName}`,
    `  Publisher: ${publisher}`,
    "  InstallerType: nullsoft",
    "Installers:",
    "- Architecture: x64",
    `  InstallerUrl: ${installerUrl}`,
    `  InstallerSha256: ${shaUpper}`,
    "ManifestType: installer",
    `ManifestVersion: ${WINGET_MANIFEST_VERSION}`,
    "",
  ].join("\n")

  const enLocaleYaml = [
    `# yaml-language-server: $schema=${schemaBase}.defaultLocale.${WINGET_MANIFEST_VERSION}.schema.json`,
    "",
    `PackageIdentifier: ${WINGET_PACKAGE_ID}`,
    `PackageVersion: ${version}`,
    "PackageLocale: en-US",
    `Publisher: ${publisher}`,
    `PublisherUrl: ${WINGET_REPO_URL}`,
    `PublisherSupportUrl: ${WINGET_REPO_URL}/issues`,
    `PackageName: ${productName}`,
    `PackageUrl: ${WINGET_REPO_URL}`,
    "License: Apache-2.0",
    `LicenseUrl: ${WINGET_REPO_URL}/blob/main/LICENSE`,
    `ShortDescription: ${shortDescription}`,
    "Description: A free, local-first, source-faithful Markdown editor with live preview, in-cell table editing, KaTeX math, Mermaid diagrams, and native HTML/PDF/PNG export.",
    "Moniker: oh-my-md",
    "Tags:",
    "- markdown",
    "- editor",
    "- notes",
    "- writing",
    "- katex",
    "- mermaid",
    `ReleaseNotesUrl: ${WINGET_REPO_URL}/releases/tag/${tag}`,
    "ManifestType: defaultLocale",
    `ManifestVersion: ${WINGET_MANIFEST_VERSION}`,
    "",
  ].join("\n")

  const files = {
    [`${WINGET_PACKAGE_ID}.yaml`]: versionYaml,
    [`${WINGET_PACKAGE_ID}.installer.yaml`]: installerYaml,
    [`${WINGET_PACKAGE_ID}.locale.en-US.yaml`]: enLocaleYaml,
  }

  for (const entry of SECONDARY_LOCALES) {
    files[`${WINGET_PACKAGE_ID}.locale.${entry.locale}.yaml`] = buildSecondaryLocaleYaml({
      schemaBase,
      version,
      tag,
      publisher,
      productName,
      ...entry,
    })
  }

  return files
}

function buildSecondaryLocaleYaml({
  schemaBase,
  version,
  tag,
  publisher,
  productName,
  locale,
  shortDescription,
  description,
  tags,
}) {
  return [
    `# yaml-language-server: $schema=${schemaBase}.locale.${WINGET_MANIFEST_VERSION}.schema.json`,
    "",
    `PackageIdentifier: ${WINGET_PACKAGE_ID}`,
    `PackageVersion: ${version}`,
    `PackageLocale: ${locale}`,
    `Publisher: ${publisher}`,
    `PublisherUrl: ${WINGET_REPO_URL}`,
    `PublisherSupportUrl: ${WINGET_REPO_URL}/issues`,
    `PackageName: ${productName}`,
    `PackageUrl: ${WINGET_REPO_URL}`,
    "License: Apache-2.0",
    `LicenseUrl: ${WINGET_REPO_URL}/blob/main/LICENSE`,
    `ShortDescription: ${shortDescription}`,
    `Description: ${description}`,
    "Tags:",
    ...tags.map((item) => `- ${item}`),
    `ReleaseNotesUrl: ${WINGET_REPO_URL}/releases/tag/${tag}`,
    "ManifestType: locale",
    `ManifestVersion: ${WINGET_MANIFEST_VERSION}`,
    "",
  ].join("\n")
}

export function writeWingetManifests(options) {
  const { outDir, version } = options
  const metadata = readTauriMetadata(options.tauriConfPath)
  const files = buildWingetManifests({
    version,
    sha256: options.sha256,
    releaseDate: options.releaseDate,
    ...metadata,
  })
  const targetDir = join(outDir, "manifests", "z", "Zuixi", "oh-my-md", version)
  mkdirSync(targetDir, { recursive: true })
  const written = []
  for (const [name, content] of Object.entries(files)) {
    const filePath = join(targetDir, name)
    writeFileSync(filePath, content, "utf8")
    written.push(filePath)
  }
  return { targetDir, written }
}

function main(argv) {
  const { values } = parseArgs({
    args: argv,
    options: {
      version: { type: "string" },
      sha256: { type: "string" },
      "release-date": { type: "string" },
      out: { type: "string" },
    },
    strict: true,
  })

  if (!values.version || !values.sha256 || !values["release-date"] || !values.out) {
    console.error(
      "Usage: node scripts/generate-winget-manifests.mjs --version X.Y.Z --sha256 <64-hex> --release-date YYYY-MM-DD --out <dir>",
    )
    process.exit(1)
  }

  const { targetDir, written } = writeWingetManifests({
    version: values.version.replace(/^v/, ""),
    sha256: values.sha256,
    releaseDate: values["release-date"],
    outDir: values.out,
  })

  console.log(`Generated ${written.length} WinGet manifest files in ${targetDir}`)
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    main(process.argv.slice(2))
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err))
    process.exit(1)
  }
}
