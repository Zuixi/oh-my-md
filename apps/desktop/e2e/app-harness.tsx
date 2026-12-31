import { StrictMode } from "react"
import { createRoot } from "react-dom/client"
import App from "../src/App"
import type {
  DesktopServices,
  ResolvedDocumentLink,
  SnapshotEntry,
} from "../src/desktopServices"
import type { TreeEntry } from "../src/fileTreeState"
import type { SearchHit } from "../src/SearchPanel"
import type { SavedSessionState } from "../src/sessionRestore"
import type { UpdateAdapter } from "../src/updateAdapter"
import { DEFAULT_SETTINGS, type UserSettings } from "../src/settings"
import { setLocale } from "../src/i18n"
import { parseMarkdownHref, pathWithinDir, plainPath } from "../src/workspace"
import { makeFakeDisk } from "../test/fakeDisk"
import { COLUMN_WIDTH_DOC } from "./fixtures/columnWidthDoc"
import "../src/styles.css"

const WORKSPACE = "/notes"
const WELCOME_PATH = `${WORKSPACE}/welcome.md`
const ROADMAP_PATH = `${WORKSPACE}/roadmap.md`
const COPY_PATH = `${WORKSPACE}/copy.md`
const NOTE_NAMES = ["roadmap.md", "welcome.md"] as const

const WELCOME_DOC = [
  "# Welcome",
  "",
  "Paragraph in welcome note.",
  "",
  '![Sample diagram](data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAYAAACp8Z5+AAAAEklEQVR42mNk+M9QzwAEjDAGACCcAwb3t2wGAAAAAElFTkSuQmCC "Sample diagram")',
  "",
  "| Column | Value |",
  "| --- | --- |",
  "| Alpha | 1 |",
  "",
].join("\n")

const ROADMAP_DOC = "# Roadmap\n\nInitial roadmap plan.\n"
const SNAPSHOT_FILE = "1700000000001.md"
const SNAPSHOT_MTIME_MS = 1700000000001
const SNAPSHOT_BYTES = 2048
const SNAPSHOT_TEXT = "# Roadmap\n\nRestored snapshot milestone.\n"
const AUTOSAVE_MS = 60_000
const WATCH_MS = 0
const DOC_MATERIALIZE_MS = 0

interface SavedEntry {
  readonly path: string
  readonly contents: string
}

interface SeededSnapshot {
  readonly entry: SnapshotEntry
  readonly contents: string
}

export interface RecordedLinkPrompt {
  readonly kind: "markdown" | "externalFile"
  readonly path: string
  readonly locale?: string
}

export interface AppTestHandle {
  readDisk(path: string): string | null
  setDiskExternal(path: string, contents: string): void
  notifyWorkspaceChange(): void
  savedHistory(): readonly SavedEntry[]
  exportedHtmlHistory(): readonly SavedEntry[]
  runMenuCommand(id: string): void
  errors(): readonly string[]
  allowAssetCalls(): readonly string[]
  revokedAssetCalls(): readonly { documentPath: string; activePaths: readonly string[] }[]
  setConfirmLinkResult(allow: boolean): void
  linkPrompts(): readonly RecordedLinkPrompt[]
  openedExternalFiles(): readonly string[]
  flushSession(): Promise<void>
}

declare global {
  interface Window {
    __omdAppTest: AppTestHandle
  }
}

const params = new URLSearchParams(location.search)
const isWindowsNestedScenario = params.get("scenario") === "windows-nested"
const isColumnWidthScenario = params.get("scenario") === "column-width"
const persistSessionAcrossReload = params.get("persistSession") === "1"
const E2E_SESSION_KEY = "omd-e2e-persisted-session"
const E2E_DISK_KEY = "omd-e2e-persisted-disk"
setLocale("en")
const initialTheme: UserSettings["theme"] = params.get("theme") === "dark" ? "dark" : "light"
document.documentElement.dataset.theme = initialTheme

const tauriWindow = window as unknown as {
  __TAURI_INTERNALS__?: {
    convertFileSrc: (filePath: string, protocol?: string) => string
  }
}
tauriWindow.__TAURI_INTERNALS__ ??= {
  convertFileSrc: (filePath: string, protocol = "asset") =>
    `${location.origin}/__omd_e2e_protocol__/${protocol}/${encodeURIComponent(filePath)}`,
}

const WIN_WORKSPACE = "C:\\project"
const WIN_README_VERBATIM = "\\\\?\\C:\\project\\README.md"
const WIN_CHAPTER_VERBATIM = "\\\\?\\C:\\project\\docs\\chapter1.md"
const WIN_SAVE_PATH = "C:\\project\\docs\\saved-draft.md"
const WIN_DOCS_TOKEN = "0123456789abcdef0123456789abcdef"
const WIN_ROOT_TOKEN = "fedcba9876543210fedcba9876543210"

const WIN_README_SPACER = Array.from(
  { length: 40 },
  (_, index) => `Paragraph ${index + 1} padding content before target anchors.`,
).join("\n\n")

const WIN_README_DOC = [
  "# Project Manual",
  "",
  "Intro paragraph.",
  "",
  WIN_README_SPACER,
  "",
  "## Directory",
  "",
  "Table of contents section.",
  "",
  "## 中文章节",
  "",
  "Chinese section details.",
  "",
].join("\n")

const WIN_OUTSIDE_GUIDE_PATH = "C:/outside/external-guide.md"
const WIN_OUTSIDE_GUIDE_DOC = [
  "# External Guide",
  "",
  WIN_README_SPACER,
  "",
  "## Details",
  "",
  "Out-of-folder Markdown section.",
  "",
].join("\n")

const WIN_CHAPTER_DOC = [
  "# Chapter 1",
  "",
  "- [ ] **Full Stack Developer Roadmap** — Interactive map",
  "  - 链接：[https://roadmap.sh/full-stack](https://roadmap.sh/full-stack)",
  "  - 要点：Frontend, Backend, DevOps",
  "",
  "- 下一章：第 2 章 Video formats",
  "- 返回：[本书目录](../README.md#directory)",
  "- 中文锚点：[跳到中文](../README.md#%E4%B8%AD%E6%96%87%E7%AB%A0%E8%8A%82)",
  "- 跨目录：[外部指南](../../outside/external-guide.md#details)",
  "- 本地附件：[架构PDF](./arch.pdf)",
  "",
  "| Topic | Target |",
  "| --- | --- |",
  "| Overview | [Table Directory](../README.md#directory) |",
  "",
  "![](./dd.png)",
  "",
  "![OTA升级](images/OTA升级.png)",
  "",
  "![CSharp](images/C%23-logo.png#badge)",
  "",
].join("\n")

const disk = makeFakeDisk()
const existingLocalAttachments = new Set<string>()
if (isWindowsNestedScenario) {
  disk.seed("C:/project/README.md", WIN_README_DOC)
  disk.seed(WIN_README_VERBATIM, WIN_README_DOC)
  disk.seed(WIN_CHAPTER_VERBATIM, WIN_CHAPTER_DOC)
  disk.seed("C:/project/docs/chapter1.md", WIN_CHAPTER_DOC)
  disk.seed(WIN_OUTSIDE_GUIDE_PATH, WIN_OUTSIDE_GUIDE_DOC)
  existingLocalAttachments.add("C:/project/docs/arch.pdf")
} else {
  disk.seed(WELCOME_PATH, isColumnWidthScenario ? COLUMN_WIDTH_DOC : WELCOME_DOC)
  disk.seed(ROADMAP_PATH, ROADMAP_DOC)
}
if (persistSessionAcrossReload) {
  try {
    const rawDisk = sessionStorage.getItem(E2E_DISK_KEY)
    if (rawDisk) {
      const overrides = JSON.parse(rawDisk) as Record<string, string>
      for (const [overridePath, overrideContents] of Object.entries(overrides)) {
        disk.seed(overridePath, overrideContents)
      }
    }
  } catch {
    sessionStorage.removeItem(E2E_DISK_KEY)
  }
}
const savedHistory: SavedEntry[] = []
const exportedHtmlHistory: SavedEntry[] = []
const errors: string[] = []
const allowAssetCalls: string[] = []
const revokedAssetCalls: { documentPath: string; activePaths: readonly string[] }[] = []
const linkPrompts: RecordedLinkPrompt[] = []
const openedExternalFiles: string[] = []
let confirmLinkAllowed = true

function scenarioAssetToken(path: string): string {
  if (!isWindowsNestedScenario) return "aaaaaaaa11111111aaaaaaaa11111111"
  return /[/\\]docs[/\\]/i.test(path) ? WIN_DOCS_TOKEN : WIN_ROOT_TOKEN
}
const snapshotsByPath = new Map<string, SeededSnapshot[]>([
  [ROADMAP_PATH, [{
    entry: { fileName: SNAPSHOT_FILE, mtimeMs: SNAPSHOT_MTIME_MS, sizeBytes: SNAPSHOT_BYTES },
    contents: SNAPSHOT_TEXT,
  }]],
])
const memory: { session: SavedSessionState | null; settings: UserSettings } = {
  session: null,
  settings: { ...DEFAULT_SETTINGS, theme: initialTheme },
}
const listeners: {
  menu: ((id: string) => void) | null
  workspace: ((paths: string[]) => void) | null
  sessionFlush: (() => void | Promise<void>) | null
} = {
  menu: null,
  workspace: null,
  sessionFlush: null,
}
let snapshotSequence = 0

const noOpUpdateAdapter: UpdateAdapter = {
  check: async () => null,
  relaunch: async () => undefined,
}

function noteEntries(): TreeEntry[] {
  return NOTE_NAMES
    .map(name => ({ name, path: `${WORKSPACE}/${name}`, is_dir: false }))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
}

function searchNotes(root: string, query: string, caseSensitive = false): SearchHit[] {
  const hits: SearchHit[] = []
  if (!query) return hits
  const dir = root.replace(/\/+$/, "")
  const needle = caseSensitive ? query : query.toLowerCase()
  for (const name of NOTE_NAMES) {
    const path = `${dir}/${name}`
    const snapshot = disk.readDocument(path)
    if (snapshot.kind !== "existing") continue
    snapshot.contents.split("\n").forEach((text, index) => {
      const at = (caseSensitive ? text : text.toLowerCase()).indexOf(needle)
      if (at < 0) return
      hits.push({ path, line: index + 1, text, start: at, end: at + query.length })
    })
  }
  return hits
}

const services: DesktopServices = {
  getSessionState: async () => {
    if (persistSessionAcrossReload) {
      const raw = sessionStorage.getItem(E2E_SESSION_KEY)
      if (raw) {
        try {
          return JSON.parse(raw) as SavedSessionState
        } catch {
          sessionStorage.removeItem(E2E_SESSION_KEY)
        }
      }
    }
    return isWindowsNestedScenario
      ? {
        folder: WIN_WORKSPACE,
        openPaths: [WIN_CHAPTER_VERBATIM],
        activePath: WIN_CHAPTER_VERBATIM,
      }
      : {
        folder: WORKSPACE,
        openPaths: [WELCOME_PATH],
        activePath: WELCOME_PATH,
      }
  },
  saveSessionState: async state => {
    memory.session = state
    if (persistSessionAcrossReload) {
      sessionStorage.setItem(E2E_SESSION_KEY, JSON.stringify(state))
    }
  },
  listenSessionFlush: handler => {
    listeners.sessionFlush = handler
    return () => { listeners.sessionFlush = null }
  },
  sessionFlushAck: async () => undefined,
  getSettings: async () => ({ ...memory.settings }),
  saveSettings: async next => {
    memory.settings = next
    return true
  },
  allowWorkspaceDir: async path => ({ kind: "granted", folder: path }),
  allowDocumentAssets: async path => {
    allowAssetCalls.push(path)
    return scenarioAssetToken(path)
  },
  revokeDocumentAssets: async (documentPath, activePaths) => {
    revokedAssetCalls.push({ documentPath, activePaths: [...activePaths] })
  },
  watchPaths: async () => undefined,
  listDir: async path => {
    if (isWindowsNestedScenario) {
      if (path === WIN_WORKSPACE) {
        return [
          { name: "docs", path: "\\\\?\\C:\\project\\docs", is_dir: true },
          { name: "README.md", path: WIN_README_VERBATIM, is_dir: false },
        ]
      }
      if (/docs$/i.test(path)) {
        return [{ name: "chapter1.md", path: WIN_CHAPTER_VERBATIM, is_dir: false }]
      }
      return []
    }
    return path === WORKSPACE ? noteEntries() : []
  },
  listMarkdownFiles: async () => ({
    paths: [...NOTE_NAMES].map(name => `${WORKSPACE}/${name}`),
    truncated: false,
  }),
  searchMarkdown: async (root, query, caseSensitive) => ({
    hits: searchNotes(root, query, caseSensitive),
    truncated: false,
  }),
  readDocument: async path => {
    const snapshot = disk.readDocument(path)
    return snapshot.kind === "existing"
      ? { ...snapshot, assetToken: scenarioAssetToken(path) }
      : snapshot
  },
  readDocumentStreaming: async (path, onEvent) => {
    const snapshot = disk.readDocument(path)
    if (snapshot.kind === "missing") return snapshot
    onEvent({ kind: "chunk", index: 0, text: snapshot.contents })
    const byteLength = snapshot.stats?.byteLength ?? snapshot.contents.length
    onEvent({ kind: "progress", bytesRead: byteLength, byteLength })
    return {
      kind: "existing",
      requestedPath: snapshot.requestedPath,
      version: snapshot.version,
      stats: snapshot.stats ?? {
        byteLength,
        lineCount: snapshot.contents ? snapshot.contents.split("\n").length : 1,
      },
      assetToken: scenarioAssetToken(path),
    }
  },
  readDocumentVersion: async path => disk.readDocumentVersion(path),
  saveDocument: async (path, contents, expected) => {
    const result = disk.saveDocument(path, contents, expected)
    if (result.status === "saved") {
      savedHistory.push({ path, contents })
      return { ...result, assetToken: scenarioAssetToken(path) }
    }
    return result
  },
  snapshotDocument: async path => {
    const snapshot = disk.readDocument(path)
    if (snapshot.kind !== "existing") return
    const now = Date.now()
    const list = snapshotsByPath.get(path) ?? []
    list.push({
      entry: {
        fileName: `${now}-${snapshotSequence++}.md`,
        mtimeMs: now,
        sizeBytes: snapshot.contents.length,
      },
      contents: snapshot.contents,
    })
    snapshotsByPath.set(path, list)
  },
  listSnapshots: async path =>
    (snapshotsByPath.get(path) ?? []).map(snapshot => snapshot.entry),
  readSnapshot: async (path, fileName) => {
    const found = (snapshotsByPath.get(path) ?? [])
      .find(snapshot => snapshot.entry.fileName === fileName)
    if (!found) throw new Error(`no snapshot ${fileName} for ${path}`)
    return found.contents
  },
  clearSnapshots: async path => { snapshotsByPath.delete(path) },
  pickOpenPath: async () => null,
  pickSavePath: async () => (isWindowsNestedScenario ? WIN_SAVE_PATH : COPY_PATH),
  pickExportPath: async format => `${WORKSPACE}/exported.${format}`,
  writeExportedHtml: async (path, html) => {
    exportedHtmlHistory.push({ path, contents: html })
    disk.disk(path).set(html)
  },
  confirmDiscard: () => true,
  confirmClose: () => true,
  appVersion: async () => "0.1.5",
  appBuildDate: async () => "2026-11-24",
  openExternal: async () => undefined,
  resolveDocumentLink: async (
    baseDocumentPath,
    rawHref,
    locale,
  ): Promise<ResolvedDocumentLink> => {
    const trimmed = rawHref.trim()
    if (plainPath(trimmed).startsWith("\\\\")) {
      return { kind: "blocked", displayPath: trimmed }
    }
    const { path, anchor } = parseMarkdownHref(baseDocumentPath, trimmed)
    if (!path) {
      return { kind: "blocked", displayPath: trimmed }
    }
    const scopeFolder = isWindowsNestedScenario ? WIN_WORKSPACE : WORKSPACE
    if (/\.(md|markdown|mdx)$/i.test(path)) {
      if (disk.readDocument(path).kind === "missing") {
        return { kind: "missing", displayPath: path }
      }
      if (!pathWithinDir(path, scopeFolder)) {
        linkPrompts.push({ kind: "markdown", path, locale })
        if (!confirmLinkAllowed) return { kind: "cancelled" }
      }
      return { kind: "openMarkdown", path, anchor }
    }
    if (!existingLocalAttachments.has(path)) {
      return { kind: "missing", displayPath: path }
    }
    linkPrompts.push({ kind: "externalFile", path, locale })
    if (!confirmLinkAllowed) return { kind: "cancelled" }
    openedExternalFiles.push(path)
    return { kind: "openedExternal" }
  },
  listenMenu: handler => {
    listeners.menu = handler
    return () => { listeners.menu = null }
  },
  listenWorkspaceChange: handler => {
    listeners.workspace = handler
    return () => { listeners.workspace = null }
  },
  reportError: message => { errors.push(message) },
}

window.__omdAppTest = {
  readDisk: path => disk.disk(path).contents(),
  setDiskExternal: (path, contents) => {
    disk.disk(path).set(contents)
    if (persistSessionAcrossReload) {
      try {
        const current = JSON.parse(sessionStorage.getItem(E2E_DISK_KEY) ?? "{}") as Record<string, string>
        current[path] = contents
        sessionStorage.setItem(E2E_DISK_KEY, JSON.stringify(current))
      } catch {
        sessionStorage.removeItem(E2E_DISK_KEY)
      }
    }
  },
  notifyWorkspaceChange: () => { listeners.workspace?.() },
  savedHistory: () => savedHistory,
  exportedHtmlHistory: () => exportedHtmlHistory,
  runMenuCommand: id => { listeners.menu?.(id) },
  errors: () => errors,
  allowAssetCalls: () => allowAssetCalls,
  revokedAssetCalls: () => revokedAssetCalls,
  setConfirmLinkResult: allow => { confirmLinkAllowed = allow },
  linkPrompts: () => linkPrompts,
  openedExternalFiles: () => openedExternalFiles,
  flushSession: async () => { await listeners.sessionFlush?.() },
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App
      services={services}
      autosaveMs={AUTOSAVE_MS}
      watchMs={WATCH_MS}
      docMaterializeMs={DOC_MATERIALIZE_MS}
      updateAdapter={noOpUpdateAdapter}
    />
  </StrictMode>,
)
