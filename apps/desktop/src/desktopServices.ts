import { Channel, invoke } from "@tauri-apps/api/core"
import { listen } from "@tauri-apps/api/event"
import { getCurrentWindow } from "@tauri-apps/api/window"
import { toast } from "react-toastify"
import type { Text } from "@codemirror/state"
import { exportSaveOptions, type ExportFormat } from "./exportPath"
import { notifyExportProgress } from "./exportProgressToast"
import { parseRecents } from "./recents"
import {
  LOG_FRONTEND_COMMAND,
  SESSION_FLUSH_EVENT,
  STORAGE_KEY_RECENTS,
  STORAGE_KEY_SESSION,
  STORAGE_KEY_SETTINGS,
} from "./constants"
import { getGlobalLogger, type LogRecord } from "./logger"
import type { LogStateView } from "./logging"
import { parseSettings, type UserSettings } from "./settings"
import { parseSessionState, type SavedSessionState } from "./sessionRestore"
import type { TreeEntry } from "./FileTree"
import type { SearchHit } from "./SearchPanel"
import type { PrintSetup } from "@omd/engine"
import { getLocale, t } from "./i18n"
import { isWindows } from "./platform"
import { baseName, parentDir, plainPath, rebaseToDir } from "./workspace"
import type { PasteAssetBatch, PasteAssetWrite } from "./pasteAssets"

export async function writePasteAssets(
  documentPath: string,
  assets: readonly PasteAssetWrite[],
): Promise<PasteAssetBatch> {
  return invoke("write_paste_assets", { documentPath, assets })
}

export async function commitPasteAssets(batchId: string): Promise<void> {
  await invoke("commit_paste_assets", { batchId })
}

export async function discardPasteAssets(batchId: string): Promise<void> {
  await invoke("discard_paste_assets", { batchId })
}

export type ResolvedDocumentLink =
  | { readonly kind: "openMarkdown"; readonly path: string; readonly anchor?: string | null }
  | { readonly kind: "openedExternal" }
  | { readonly kind: "cancelled" }
  | { readonly kind: "missing"; readonly displayPath: string }
  | { readonly kind: "blocked"; readonly displayPath: string }

export async function resolveDocumentLink(
  baseDocumentPath: string,
  rawHref: string,
  locale?: string,
): Promise<ResolvedDocumentLink> {
  return invoke("resolve_document_link", {
    baseDocumentPath,
    rawHref,
    locale,
  })
}

export interface SearchResponse {
  readonly hits: SearchHit[]
  readonly truncated: boolean
}

export interface QuickOpenResponse {
  readonly paths: string[]
  readonly truncated: boolean
}

export interface SnapshotEntry {
  readonly fileName: string
  readonly mtimeMs: number
  readonly sizeBytes: number
}

export interface DocumentVersion {
  readonly resolvedPath: string
  readonly fingerprint: string
}

export interface DocumentFileStats {
  readonly byteLength: number
  readonly lineCount: number
}

export interface ExistingDiskSnapshot {
  readonly requestedPath: string
  readonly contents: string
  readonly docText?: Text
  readonly version: DocumentVersion
  readonly stats?: DocumentFileStats
  readonly assetToken?: string | null
}

export type DiskSnapshot =
  | { readonly kind: "missing"; readonly requestedPath: string }
  | ({ readonly kind: "existing" } & ExistingDiskSnapshot)

export type DocumentStat =
  | { readonly kind: "missing"; readonly requestedPath: string }
  | { readonly kind: "existing"; readonly requestedPath: string; readonly sizeBytes: number }

export type OpenStreamEvent =
  | { readonly kind: "progress"; readonly bytesRead: number; readonly byteLength: number }
  | { readonly kind: "chunk"; readonly index: number; readonly text: string }

export type DocumentOpenStream =
  | { readonly kind: "missing"; readonly requestedPath: string }
  | {
      readonly kind: "existing"
      readonly requestedPath: string
      readonly version: DocumentVersion
      readonly stats: DocumentFileStats
      readonly assetToken?: string | null
    }

export interface SaveDocumentOptions {
  readonly retainGrant?: boolean
}

export type ExpectedDocumentVersion =
  | { readonly kind: "missing" }
  | { readonly kind: "existing"; readonly version: DocumentVersion }

export type SaveDocumentResult =
  | {
      readonly status: "saved"
      readonly version: DocumentVersion
      readonly durability: "durable" | "directorySyncFailed"
      readonly assetToken?: string | null
    }
  | {
      readonly status: "contentConflict" | "createdConflict"
      readonly disk: ExistingDiskSnapshot
    }
  | { readonly status: "deletedConflict"; readonly requestedPath: string }
  | { readonly status: "pathChangedConflict"; readonly requestedPath: string }
  | { readonly status: "unexpectedSymlinkConflict"; readonly requestedPath: string }

export type DocumentErrorCode =
  | "invalidPath"
  | "notUtf8"
  | "readFailed"
  | "writeFailed"
  | "permissionDenied"
  | "metadataFailed"
  | "internal"

export interface DocumentCommandError {
  readonly code: DocumentErrorCode
  readonly message: string
}

export const DOCUMENT_ERROR_CODES = [
  "invalidPath",
  "notUtf8",
  "readFailed",
  "writeFailed",
  "permissionDenied",
  "metadataFailed",
  "internal",
] as const satisfies readonly DocumentErrorCode[]

export interface RecoveryRecord {
  key: string
  label: string
  path: string | null
}

export interface RecoveredDraft {
  path: string | null
  contents: string
  baseFingerprint?: string | null
}

export interface ViewMenuState {
  readonly source: boolean
  readonly sidebar: boolean
  readonly outline: boolean
  readonly typewriter: boolean
  readonly focus: boolean
}

export interface UpdateCapability {
  readonly check: boolean
  readonly install: boolean
  readonly reason?: "development" | "manualPackage" | "unsupported"
}

export type PrepareUpdateRestartResult =
  | { readonly kind: "ready" }
  | { readonly kind: "timedOut" }

export interface ExportWarning {
  code: string
  detail?: string | null
}

export type WorkspaceDirAuthOutcome =
  | { readonly kind: "granted"; readonly folder: string }
  | { readonly kind: "notPromotable" }

export interface DesktopServices {
  pickOpenPath: () => Promise<string | null>
  pickSavePath: () => Promise<string | null>
  pickFolder?: () => Promise<string | null>
  pickExportPath?: (
    format?: "html" | "png" | "pdf",
    sourcePath?: string | null,
  ) => Promise<string | null>
  exportPreview?: (
    html: string,
    path: string,
    format: "pdf" | "png",
    scale: number,
    width: number,
    requestId: string,
    page: PrintSetup,
  ) => Promise<ExportWarning | null>
  pickCssPath?: () => Promise<string | null>
  readDocument: (path: string) => Promise<DiskSnapshot>
  readDocumentVersion: (path: string) => Promise<ExpectedDocumentVersion>
  statDocument?: (path: string) => Promise<DocumentStat>
  readDocumentStreaming?: (
    path: string,
    onEvent: (event: OpenStreamEvent) => void,
  ) => Promise<DocumentOpenStream>
  saveDocument: (
    path: string,
    contents: string,
    expected: ExpectedDocumentVersion,
    options?: SaveDocumentOptions,
  ) => Promise<SaveDocumentResult>
  readCustomCss?: (path: string) => Promise<string>
  writeExportedHtml?: (path: string, contents: string) => Promise<void>
  readFile?: (path: string) => Promise<string>
  writeFile?: (path: string, contents: string) => Promise<void>
  revealInFinder?: (path: string) => Promise<void>
  createMarkdown?: (dir: string, name: string) => Promise<string>
  createDir?: (dir: string, name: string) => Promise<string>
  renamePath?: (from: string, toName: string) => Promise<string>
  deletePath?: (path: string) => Promise<void>
  loadRecents?: () => string[] | Promise<string[]>
  saveRecents?: (paths: string[]) => void | Promise<void>
  setRecentMenu?: (paths: string[]) => Promise<void>
  authorizeRecentFile?: (path: string) => Promise<void>
  setViewMenuState?: (state: ViewMenuState) => Promise<void>
  exportDiagnostics?: () => Promise<void>
  openLogDir?: () => Promise<void>
  getLogState?: () => Promise<LogStateView>
  logRecords?: (records: LogRecord[]) => Promise<void>
  setMenuLocale?: (locale: string) => Promise<void>
  setWindowTheme?: (theme: "light" | "dark" | null) => Promise<void>
  quitApp?: () => Promise<void>
  restartApp?: () => Promise<void>
  appVersion?: () => Promise<string>
  appBuildDate?: () => Promise<string>
  createNewWindow?: (initialPaths?: string[]) => Promise<void>
  allowDocumentAssets: (path: string) => Promise<string | void>
  revokeDocumentAssets?: (documentPath: string, activePaths: readonly string[]) => Promise<void>
  allowWorkspaceDir?: (path: string) => Promise<WorkspaceDirAuthOutcome>
  listDir?: (path: string) => Promise<TreeEntry[]>
  searchMarkdown?: (root: string, query: string, caseSensitive?: boolean) => Promise<SearchResponse>
  listMarkdownFiles?: (root: string) => Promise<QuickOpenResponse>
  snapshotDocument?: (path: string) => Promise<void>
  listSnapshots?: (path: string) => Promise<SnapshotEntry[]>
  readSnapshot?: (path: string, fileName: string) => Promise<string>
  clearSnapshots?: (path: string) => Promise<void>
  writeRecovery?: (key: string, path: string | null, contents: string, baseFingerprint?: string | null) => Promise<void>
  listRecoveries?: () => Promise<RecoveryRecord[]>
  readRecovery?: (key: string) => Promise<RecoveredDraft>
  clearRecovery?: (key: string) => Promise<void>
  confirmDiscard: () => boolean
  confirmClose?: () => boolean
  confirmLargeOpen?: (label: string, mb: number) => boolean
  confirmReadonlyOpen?: (label: string, mb: number) => boolean
  confirmDelete?: (path: string) => boolean
  confirmRestore?: (label: string) => boolean
  confirmRestartForLogging?: () => boolean
  getSettings?: () => Promise<UserSettings>
  saveSettings?: (settings: UserSettings) => Promise<boolean>
  listSystemFonts?: () => Promise<string[] | null>
  getSessionState?: () => Promise<SavedSessionState | null>
  saveSessionState?: (state: SavedSessionState) => Promise<void>
  listenSessionFlush?: (handler: () => void | Promise<void>) => () => void
  sessionFlushAck?: () => Promise<void>
  updateCapability?: () => Promise<UpdateCapability>
  prepareUpdateRestart?: () => Promise<PrepareUpdateRestartResult>
  reportError: (message: string) => void
  notifySuccess?: (message: string) => void
  notifyWarning?: (message: string) => void
  notifyProgress?: (message: string, onCancel: () => void) => () => void
  cancelExport?: (requestId: string) => Promise<void>
  listenMenu?: (handler: (id: string) => void) => () => void
  listenOpenFile?: (handler: (path: string) => void) => () => void
  listenDragDrop?: (handler: (paths: string[]) => void) => () => void
  listenWorkspaceChange?: (handler: (paths: string[]) => void) => () => void
  watchPaths?: (paths: string[]) => Promise<void>
  takePendingOpenFiles?: () => Promise<string[]>
  openExternal?: (url: string) => Promise<void>
  readonly resolveDocumentLink?: typeof resolveDocumentLink
}

function isDocumentErrorCode(code: string): code is DocumentErrorCode {
  return (DOCUMENT_ERROR_CODES as readonly string[]).includes(code)
}

function listenTarget(): { kind: "AnyLabel"; label: string } {
  return { kind: "AnyLabel", label: getCurrentWindow().label }
}

export function toDocumentCommandError(error: unknown): DocumentCommandError {
  if (
    typeof error === "object"
    && error !== null
    && "code" in error
    && "message" in error
    && typeof error.code === "string"
    && typeof error.message === "string"
    && isDocumentErrorCode(error.code)
  ) {
    return { code: error.code, message: error.message }
  }
  if (error instanceof Error) {
    return { code: "internal", message: error.message }
  }
  return { code: "internal", message: String(error) }
}

async function invokeDocument<T>(command: string, args: Record<string, unknown>): Promise<T> {
  try {
    return await invoke<T>(command, args)
  } catch (error) {
    throw toDocumentCommandError(error)
  }
}

const ERROR_TOAST_AUTO_CLOSE_MS = 8000
const SUCCESS_TOAST_AUTO_CLOSE_MS = 3000

const EXPORT_FILTER_KEYS: Record<ExportFormat, string> = {
  html: "dialog.filter.exportHtml",
  pdf: "dialog.filter.exportPdf",
  png: "dialog.filter.exportPng",
}

export const defaultServices: DesktopServices = {
  pickOpenPath: () => invoke<string | null>("pick_open_markdown", { filterLabel: t("dialog.filter.files") }),
  pickSavePath: () => invoke<string | null>("pick_save_markdown", {
    filterLabel: t("dialog.filter.file"),
    locale: getLocale(),
  }),
  pickFolder: () => invoke<string | null>("pick_workspace_folder"),
  pickExportPath: async (format = "html", sourcePath) => {
    const options = exportSaveOptions(format, sourcePath)
    return invoke<string | null>("pick_export_path", {
      format,
      defaultPath: options.defaultPath,
      filterLabel: t(EXPORT_FILTER_KEYS[format]),
      locale: getLocale(),
    })
  },
  pickCssPath: () => invoke<string | null>("pick_custom_css", { filterLabel: t("dialog.filter.files") }),
  readDocument: path => invokeDocument<DiskSnapshot>("read_document", { path }),
  readDocumentVersion: path =>
    invokeDocument<ExpectedDocumentVersion>("read_document_version", { path }),
  statDocument: path => invokeDocument<DocumentStat>("stat_document", { path }),
  readDocumentStreaming: (path, onEvent) => {
    const channel = new Channel<OpenStreamEvent>()
    channel.onmessage = onEvent
    return invokeDocument<DocumentOpenStream>("read_document_streaming", {
      path,
      onChunk: channel,
    })
  },
  saveDocument: (path, contents, expected, options) =>
    invokeDocument<SaveDocumentResult>(
      "save_document",
      options?.retainGrant === false
        ? { path, contents, expected, retainGrant: false }
        : { path, contents, expected },
    ),
  readCustomCss: (path) => invoke<string>("read_custom_css", { path }),
  writeExportedHtml: async (path, contents) => {
    await invoke("write_exported_html", { path, contents })
  },
  readFile: (path) => invoke<string>("read_custom_css", { path }),
  writeFile: async (path, contents) => {
    await invoke("write_exported_html", { path, contents })
  },
  revealInFinder: async path => {
    await invoke("reveal_in_finder", { path: isWindows() ? path.replace(/\//g, "\\") : path })
  },
  createMarkdown: async (dir, name) =>
    rebaseToDir(plainPath(await invoke<string>("create_markdown", { dir, name })), dir, name),
  createDir: async (dir, name) =>
    rebaseToDir(plainPath(await invoke<string>("create_dir", { dir, name })), dir, name),
  renamePath: async (from, toName) => {
    const result = plainPath(await invoke<string>("rename_path", { from, toName }))
    const dir = parentDir(from)
    return dir === null ? result : rebaseToDir(result, dir, toName)
  },
  deletePath: async path => {
    await invoke("delete_path", { path })
  },
  exportPreview: async (html, path, format, scale, width, requestId, page) => {
    return await invoke<ExportWarning | null>("export_preview", {
      html, path, format, scale, width, requestId, page,
    })
  },
  cancelExport: async requestId => {
    await invoke("cancel_export", { requestId })
  },
  loadRecents: async () => {
    try {
      const paths = await invoke<string[]>("get_recent_files")
      try { localStorage.removeItem(STORAGE_KEY_RECENTS) } catch {}
      return paths
    } catch {
      try {
        return parseRecents(localStorage.getItem(STORAGE_KEY_RECENTS))
      } catch {
        return []
      }
    }
  },
  saveRecents: async paths => {
    try {
      await invoke("save_recent_files", { paths })
    } catch {
      try {
        localStorage.setItem(STORAGE_KEY_RECENTS, JSON.stringify(paths))
      } catch {
      }
    }
  },
  setRecentMenu: async paths => {
    await invoke("set_recent_files", { paths })
  },
  authorizeRecentFile: async path => {
    await invoke("authorize_recent_file", { path })
  },
  setViewMenuState: async state => {
    await invoke("set_view_menu_state", { state })
  },
  exportDiagnostics: async () => {
    if (!window.confirm(t("confirm.exportDiagnostics"))) return
    const path = await invoke<string | null>("pick_export_path", {
      format: "zip",
      defaultPath: "oh-my-md-diagnostics.zip",
      filterLabel: t("dialog.filter.diagnostics"),
      locale: getLocale(),
    })
    if (typeof path !== "string") return
    await invoke("export_diagnostics", { path, includeFullPaths: false })
  },
  openLogDir: async () => {
    await invoke("open_log_dir")
  },
  getLogState: async () => {
    return await invoke<LogStateView>("log_state")
  },
  logRecords: async records => {
    await invoke(LOG_FRONTEND_COMMAND, { records })
  },
  setMenuLocale: async locale => {
    await invoke("set_menu_locale", { locale })
  },
  setWindowTheme: async theme => {
    await invoke("set_window_theme", { theme })
  },
  quitApp: async () => {
    await invoke("quit_app")
  },
  restartApp: async () => {
    await invoke("restart_app")
  },
  appVersion: () => invoke<string>("app_version"),
  appBuildDate: () => invoke<string>("app_build_date"),
  createNewWindow: async initialPaths => {
    await invoke("create_editor_window", { initialPaths })
  },
  allowDocumentAssets: (path) =>
    invoke<string>("allow_document_assets", { documentPath: path }),
  revokeDocumentAssets: async (documentPath, activePaths) => {
    await invoke("revoke_document_assets", { documentPath, activePaths })
  },
  allowWorkspaceDir: (path) =>
    invoke<WorkspaceDirAuthOutcome>("allow_workspace_dir", { path }),
  listDir: (path) => invoke<TreeEntry[]>("list_dir", { path }),
  searchMarkdown: (root, query, caseSensitive = false) =>
    invoke<SearchResponse>("search_markdown", { root, query, caseSensitive }),
  listMarkdownFiles: root =>
    invoke<QuickOpenResponse>("list_markdown_files", { root }),
  snapshotDocument: path => invoke<void>("snapshot_document", { path }),
  listSnapshots: path => invoke<SnapshotEntry[]>("list_snapshots", { path }),
  readSnapshot: (path, fileName) =>
    invoke<string>("read_snapshot", { path, fileName }),
  clearSnapshots: path => invoke<void>("clear_snapshots", { path }),
  writeRecovery: (key, path, contents, baseFingerprint) =>
    invoke("write_recovery", { key, path, contents, baseFingerprint: baseFingerprint ?? null }),
  listRecoveries: () => invoke<RecoveryRecord[]>("list_recoveries"),
  readRecovery: (key) => invoke<RecoveredDraft>("read_recovery", { key }),
  clearRecovery: (key) => invoke("clear_recovery", { key }),
  confirmDiscard: () => window.confirm(t("confirm.discard")),
  confirmClose: () => window.confirm(t("confirm.close")),
  confirmLargeOpen: (label, mb) => window.confirm(t("confirm.largeOpen", { label, mb })),
  confirmReadonlyOpen: (label, mb) => window.confirm(t("confirm.readonlyOpen", { label, mb })),
  confirmDelete: path => window.confirm(t("confirm.delete", { name: baseName(path) })),
  confirmRestore: (label) => window.confirm(t("confirm.restore", { label })),
  confirmRestartForLogging: () => window.confirm(t("settings.logging.restartConfirm")),
  getSettings: async () => {
    try {
      const json = await invoke<string>("get_settings")
      return parseSettings(json)
    } catch {
      try {
        const local = localStorage.getItem(STORAGE_KEY_SETTINGS)
        return parseSettings(local ?? "{}")
      } catch {
        return parseSettings("{}")
      }
    }
  },
  saveSettings: async (settings: UserSettings) => {
    const json = JSON.stringify(settings, null, 2)
    try {
      await invoke("save_settings", { contents: json })
      return true
    } catch {
      try {
        localStorage.setItem(STORAGE_KEY_SETTINGS, json)
      } catch {
      }
      return false
    }
  },
  listSystemFonts: async () => {
    try {
      return await invoke<string[]>("list_system_fonts")
    } catch {
      return null
    }
  },
  getSessionState: async () => {
    try {
      const json = await invoke<string>("get_session_state")
      return parseSessionState(json)
    } catch {
      try {
        const local = localStorage.getItem(STORAGE_KEY_SESSION)
        return parseSessionState(local ?? "{}")
      } catch {
        return null
      }
    }
  },
  saveSessionState: async (state: SavedSessionState) => {
    const json = JSON.stringify(state, null, 2)
    try {
      await invoke("save_session_state", { contents: json })
    } catch {
      try {
        localStorage.setItem(STORAGE_KEY_SESSION, json)
      } catch {
      }
    }
  },
  listenSessionFlush: handler => {
    const pending = listen(SESSION_FLUSH_EVENT, () => handler(), { target: listenTarget() })
    return () => { void pending.then(unlisten => unlisten()) }
  },
  sessionFlushAck: async () => {
    try {
      await invoke("session_flush_ack")
    } catch {
    }
  },
  updateCapability: () => invoke<UpdateCapability>("update_capability"),
  prepareUpdateRestart: () => invoke<PrepareUpdateRestartResult>("prepare_update_restart"),
  reportError: message => {
    getGlobalLogger().warn("ui", message)
    toast.error(message, { autoClose: ERROR_TOAST_AUTO_CLOSE_MS })
  },
  notifySuccess: message => { toast.success(message, { autoClose: SUCCESS_TOAST_AUTO_CLOSE_MS }) },
  notifyWarning: message => { toast.warning(message, { autoClose: ERROR_TOAST_AUTO_CLOSE_MS }) },
  notifyProgress: notifyExportProgress,
  listenMenu: handler => {
    const pending = listen<string>(
      "menu-command",
      event => handler(event.payload),
      { target: listenTarget() },
    )
    return () => { void pending.then(unlisten => unlisten()) }
  },
  listenOpenFile: handler => {
    const pending = listen<string>(
      "open-file",
      event => handler(event.payload),
      { target: listenTarget() },
    )
    return () => { void pending.then(unlisten => unlisten()) }
  },
  listenDragDrop: handler => {
    const pending = import("@tauri-apps/api/webview").then(({ getCurrentWebview }) =>
      getCurrentWebview().onDragDropEvent(event => {
        if (event.payload.type === "drop") handler(event.payload.paths)
      }))
    return () => { void pending.then(unlisten => unlisten()) }
  },
  listenWorkspaceChange: handler => {
    const pending = listen<string[]>(
      "workspace-changed",
      event => handler(event.payload),
      { target: listenTarget() },
    )
    return () => { void pending.then(unlisten => unlisten()) }
  },
  watchPaths: async paths => {
    try {
      await invoke("watch_paths", { paths })
    } catch {
    }
  },
  takePendingOpenFiles: async () => {
    try {
      return await invoke<string[]>("take_pending_open_files")
    } catch {
      return []
    }
  },
  openExternal: async url => {
    try {
      await invoke("open_external_url", { url })
    } catch {
    }
  },
  resolveDocumentLink,
}

export function errorMessage(prefix: string, error: unknown): string {
  let detail: string
  if (isCommandError(error)) {
    detail = error.message
  } else if (error instanceof Error) {
    detail = error.message
  } else if (typeof error === "string") {
    detail = error
  } else {
    detail = error === null || error === undefined ? "" : "unrecognized error"
  }
  return detail ? `${prefix}: ${detail}` : prefix
}

function isCommandError(error: unknown): error is DocumentCommandError {
  return (
    typeof error === "object"
    && error !== null
    && "code" in error
    && "message" in error
    && typeof (error as { message: unknown }).message === "string"
  )
}
