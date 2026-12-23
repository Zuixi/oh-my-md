import { Channel, invoke } from "@tauri-apps/api/core"
import { listen } from "@tauri-apps/api/event"
import { getCurrentWindow } from "@tauri-apps/api/window"
import { toast } from "react-toastify"
import type { Text } from "@codemirror/state"
import { exportSaveOptions } from "./exportPath"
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
import { t } from "./i18n"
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
  /**
   * Pre-assembled CodeMirror `Text` built while streaming LARGE-tier chunks (Task 10)
   * so `EditorState.create` skips whole-string line splitting. Present only on
   * client-assembled streaming results; dirty checks and persistence still read `contents`.
   */
  readonly docText?: Text
  readonly version: DocumentVersion
  /** Optional for older fixtures; production snapshots always carry it. */
  readonly stats?: DocumentFileStats
  readonly assetToken?: string | null
}

export type DiskSnapshot =
  | { readonly kind: "missing"; readonly requestedPath: string }
  | ({ readonly kind: "existing" } & ExistingDiskSnapshot)

export type DocumentStat =
  | { readonly kind: "missing"; readonly requestedPath: string }
  | { readonly kind: "existing"; readonly requestedPath: string; readonly sizeBytes: number }

/** Spec 05b LARGE 档流式打开：分块文本 + 字节进度经 Channel 推送。 */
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
  /** The draft's document path when the writer recorded one. */
  path: string | null
}

export interface RecoveredDraft {
  path: string | null
  contents: string
}

export interface ViewMenuState {
  readonly source: boolean
  readonly sidebar: boolean
  readonly outline: boolean
  readonly typewriter: boolean
  readonly focus: boolean
}

/** Spec 09/13 automatic updates: platform-owned install capability. `reason`
 *  is absent when fully capable; present with `check: false` for
 *  development/unpackaged/unknown builds and with `install: false` when the
 *  user installs manually from the Release page (MSI, deb/rpm Linux). */
export interface UpdateCapability {
  readonly check: boolean
  readonly install: boolean
  readonly reason?: "development" | "manualPackage" | "unsupported"
}

/** Spec 12 automatic updates: outcome of the update-specific session-flush
 *  round. `timedOut` means the coordinator must abort installation and keep
 *  the app running — the update flow never forces exit. */
export type PrepareUpdateRestartResult =
  | { readonly kind: "ready" }
  | { readonly kind: "timedOut" }

export interface ExportWarning {
  code: string
  detail?: string | null
}

/** Rust's typed answer to `allow_workspace_dir`. */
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
  /** Reads a user-picked custom CSS file (Rust `read_custom_css`). */
  readCustomCss?: (path: string) => Promise<string>
  /** Writes a finished standalone HTML export (Rust `write_exported_html`). */
  writeExportedHtml?: (path: string, contents: string) => Promise<void>
  /**
   * @deprecated Legacy unrestricted file pair. Kept only so existing test
   * doubles keep type-checking; production services never wire them to a
   * general-purpose Rust file command.
   */
  readFile?: (path: string) => Promise<string>
  /** @deprecated See `readFile`. */
  writeFile?: (path: string, contents: string) => Promise<void>
  revealInFinder?: (path: string) => Promise<void>
  createMarkdown?: (dir: string, name: string) => Promise<string>
  createDir?: (dir: string, name: string) => Promise<string>
  renamePath?: (from: string, toName: string) => Promise<string>
  deletePath?: (path: string) => Promise<void>
  loadRecents?: () => string[] | Promise<string[]>
  saveRecents?: (paths: string[]) => void | Promise<void>
  setRecentMenu?: (paths: string[]) => Promise<void>
  /** Re-authorizes one persisted recent entry for this window (Rust `authorize_recent_file`). */
  authorizeRecentFile?: (path: string) => Promise<void>
  setViewMenuState?: (state: ViewMenuState) => Promise<void>
  exportDiagnostics?: () => Promise<void>
  /** Reveals the resolved log directory (Rust `open_log_dir`). Rejects when no
   *  logger attached, so the caller reports it rather than opening a dead path. */
  openLogDir?: () => Promise<void>
  /** Where this run's records actually go, for the Settings degradation row. */
  getLogState?: () => Promise<LogStateView>
  /** Frontend log transport (Task 6): one batched IPC call per flush. */
  logRecords?: (records: LogRecord[]) => Promise<void>
  setMenuLocale?: (locale: string) => Promise<void>
  setWindowTheme?: (theme: "light" | "dark" | null) => Promise<void>
  quitApp?: () => Promise<void>
  /** Restart to apply a startup-only setting (currently: logging opt-in). */
  restartApp?: () => Promise<void>
  appVersion?: () => Promise<string>
  /** UTC build date (`YYYY-MM-DD`) of the running binary. */
  appBuildDate?: () => Promise<string>
  /** Opens a fresh editor window (label assigned by Rust); optional paths open on mount. */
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
  writeRecovery?: (key: string, path: string | null, contents: string) => Promise<void>
  listRecoveries?: () => Promise<RecoveryRecord[]>
  readRecovery?: (key: string) => Promise<RecoveredDraft>
  clearRecovery?: (key: string) => Promise<void>
  confirmDiscard: () => boolean
  confirmClose?: () => boolean
  confirmLargeOpen?: (label: string, mb: number) => boolean
  confirmReadonlyOpen?: (label: string, mb: number) => boolean
  confirmDelete?: (path: string) => boolean
  confirmRestore?: (label: string) => boolean
  confirmExternalChange?: () => boolean
  /** Confirm the restart that applies a startup-only logging preference. */
  confirmRestartForLogging?: () => boolean
  getSettings?: () => Promise<UserSettings>
  /** Persists settings; resolves `true` when they reached disk (Rust), `false`
   *  when only the localStorage fallback took them. Callers that act on the
   *  value later (e.g. restarting to apply logging) must check it: Rust reads
   *  the file, so a fallback-only save leaves the running preference unchanged. */
  saveSettings?: (settings: UserSettings) => Promise<boolean>
  /** null when font enumeration fails or the runtime is not Tauri */
  listSystemFonts?: () => Promise<string[] | null>
  getSessionState?: () => Promise<SavedSessionState | null>
  saveSessionState?: (state: SavedSessionState) => Promise<void>
  /** Quit-time flush: Rust prevents close/exit, emits the session-flush event, and waits for this ack. */
  listenSessionFlush?: (handler: () => void | Promise<void>) => () => void
  /** Signals the Rust FlushGate that the webview finished persisting session state. */
  sessionFlushAck?: () => Promise<void>
  /** Platform-owned automatic-update capability (spec §13); absent means no updater surface. */
  updateCapability?: () => Promise<UpdateCapability>
  /** Flush session state for an update restart without forcing exit (spec §12). */
  prepareUpdateRestart?: () => Promise<PrepareUpdateRestartResult>
  reportError: (message: string) => void
  /** Fire-and-forget success feedback (toast-backed in production; optional so tests/browser builds may omit it). */
  notifySuccess?: (message: string) => void
  /** Non-fatal export warning; the artifact was already written successfully. */
  notifyWarning?: (message: string) => void
  /** Shows a blocking progress toast with Cancel; the stop function is idempotent. */
  notifyProgress?: (message: string, onCancel: () => void) => () => void
  /** Cancels a native render identified by the request id passed to exportPreview. */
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

/**
 * Registration target for window-scoped events. Rust emits `menu-command`,
 * `open-file`, `workspace-changed`, and the session-flush event with
 * `emit_to(<this window>)`; the JS `listen()` default (`{ kind: "Any" }`)
 * would ALSO receive every other window's targeted events, so each listener
 * must pin its own label.
 */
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

/** Spec 2026-08-20 toast notifications: error toasts linger so failure detail is readable; success toasts are transient. */
const ERROR_TOAST_AUTO_CLOSE_MS = 8000
const SUCCESS_TOAST_AUTO_CLOSE_MS = 3000

export const defaultServices: DesktopServices = {
  // Every picker runs in Rust: the chosen path is the only trusted origin for a
  // per-window filesystem grant, so the webview must not be the one reporting it.
  pickOpenPath: () => invoke<string | null>("pick_open_markdown", { filterLabel: t("dialog.filter.files") }),
  pickSavePath: () => invoke<string | null>("pick_save_markdown", { filterLabel: t("dialog.filter.file") }),
  pickFolder: () => invoke<string | null>("pick_workspace_folder"),
  pickExportPath: async (format = "html", sourcePath) => {
    const options = exportSaveOptions(format, sourcePath)
    return invoke<string | null>("pick_export_path", {
      format,
      defaultPath: options.defaultPath,
      filterLabel: options.filters[0]?.name ?? format.toUpperCase(),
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
  // Legacy names delegate to the scoped commands instead of a general-purpose
  // file API, so even a stale caller cannot read or write arbitrary paths.
  readFile: (path) => invoke<string>("read_custom_css", { path }),
  writeFile: async (path, contents) => {
    await invoke("write_exported_html", { path, contents })
  },
  revealInFinder: async path => {
    // Rejects by design: callers report via .catch → reportError — do not swallow like openExternal (best-effort).
    // Windows UI paths use `/`, which turns `\\?\C:\…` into `//?/C:/…`; restoring the
    // backslashes lets the shell parse the extended-length path again.
    await invoke("reveal_in_finder", { path: isWindows() ? path.replace(/\//g, "\\") : path })
  },
  // Rust canonicalizes the parent, so create/rename results can come back as
  // verbatim (`\\?\C:\…`) paths on Windows or symlink-resolved (`/private/tmp`
  // for `/tmp`, `/var` for `/private/var`) paths on macOS, while tree rows keep
  // the caller's form. Normalize and rebase at the wire boundary so every
  // consumer sees one path identity.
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
  // Recents live in `config_dir/recents.json` so Rust can validate them. The
  // legacy `localStorage` list is read only when the command itself is
  // unavailable: a resolved (even empty) answer is authoritative, because
  // falling back to stored paths would launder entries Rust refused.
  loadRecents: async () => {
    try {
      const paths = await invoke<string[]>("get_recent_files")
      // Drop any stale mirror so it can never resurface after this point.
      try { localStorage.removeItem(STORAGE_KEY_RECENTS) } catch { /* storage unavailable */ }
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
        // Storage unavailable too: the list is a convenience, not data.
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
    // Pre-export notice (spec §3.7). The bundle carries logs, settings, and
    // session state, so the user gets to see what leaves the machine before a
    // destination is even chosen.
    //
    // There is deliberately no full-paths question here. The spec asks for an
    // opt-in checkbox (default off), which needs a labelled control this module
    // has no UI seam for; `window.confirm` cannot label its buttons, so its OK
    // would silently mean "include full paths" — the privacy-invasive answer.
    // The export therefore always ships with paths collapsed, and the command's
    // `include_full_paths` parameter stays in place for that checkbox to drive
    // when it exists.
    if (!window.confirm(t("confirm.exportDiagnostics"))) return
    const path = await invoke<string | null>("pick_export_path", {
      format: "zip",
      defaultPath: "oh-my-md-diagnostics.zip",
      filterLabel: t("dialog.filter.diagnostics"),
    })
    if (typeof path !== "string") return
    // No logging policy here: flushing the frontend queue before the bundle is
    // written belongs to the *export use case* (`appDiagnosticsActions`), not to
    // the module whose only job is to turn calls into `invoke`.
    await invoke("export_diagnostics", { path, includeFullPaths: false })
  },
  openLogDir: async () => {
    // Rejects by design: a disabled destination has no folder to open, and the
    // caller reports that through reportError (same contract as revealInFinder).
    await invoke("open_log_dir")
  },
  getLogState: async () => {
    return await invoke<LogStateView>("log_state")
  },
  logRecords: async records => {
    // Rejects by design: the facade swallows and counts the failed batch.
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
  writeRecovery: (key, path, contents) => invoke("write_recovery", { key, path, contents }),
  listRecoveries: () => invoke<RecoveryRecord[]>("list_recoveries"),
  readRecovery: (key) => invoke<RecoveredDraft>("read_recovery", { key }),
  clearRecovery: (key) => invoke("clear_recovery", { key }),
  confirmDiscard: () => window.confirm(t("confirm.discard")),
  confirmClose: () => window.confirm(t("confirm.close")),
  confirmLargeOpen: (label, mb) => window.confirm(t("confirm.largeOpen", { label, mb })),
  confirmReadonlyOpen: (label, mb) => window.confirm(t("confirm.readonlyOpen", { label, mb })),
  confirmDelete: path => window.confirm(t("confirm.delete", { name: baseName(path) })),
  confirmRestore: (label) => window.confirm(t("confirm.restore", { label })),
  confirmExternalChange: () => window.confirm(t("confirm.externalChange")),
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
        // Storage unavailable too: the caller sees `false` and can say so.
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
        // ignore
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
      // Rust bounds the wait anyway; never stall the quit on a lost ack.
    }
  },
  updateCapability: () => invoke<UpdateCapability>("update_capability"),
  prepareUpdateRestart: () => invoke<PrepareUpdateRestartResult>("prepare_update_restart"),
  reportError: message => {
    // This is a handled operation failure. Fatal capture has its own channel;
    // ordinary UI errors must obey the facade's rate control.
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
    // Native drag events carry real file paths (HTML File objects do not);
    // the image drop channel in imagePaste.ts stays on HTML events.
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
      // Watching is only an early hint; the fallback poll keeps correctness.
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
      // Rust only allows http(s)/mailto here, so a link in a document cannot
      // become a `file:` or `javascript:` action.
      await invoke("open_external_url", { url })
    } catch {
      // Opening the browser is best-effort; never block the editor on it.
    }
  },
  resolveDocumentLink,
}

/**
 * The user-facing line for a failure, and the same line the log records.
 *
 * A Rust command rejects with a typed `{ code, message }` object
 * (`toDocumentCommandError`), so a plain `String(error)` renders the useless
 * `[object Object]` — and the log then explains nothing about a failed save or
 * open. The typed `message` is the underlying reason (`Access denied (os error
 * 5)`), so it is preferred; an `Error` and a plain string keep their own text,
 * and anything else falls back to its tag rather than inventing a message.
 */
export function errorMessage(prefix: string, error: unknown): string {
  let detail: string
  if (isCommandError(error)) {
    detail = error.message
  } else if (error instanceof Error) {
    detail = error.message
  } else if (typeof error === "string") {
    detail = error
  } else {
    // An unrecognized thrown value: name its type instead of stringifying it,
    // because `String({...})` (and `JSON.stringify`) can carry payload.
    detail = error === null || error === undefined ? "" : "unrecognized error"
  }
  return detail ? `${prefix}: ${detail}` : prefix
}

/** The typed rejection shape Rust command wrappers throw. */
function isCommandError(error: unknown): error is DocumentCommandError {
  return (
    typeof error === "object"
    && error !== null
    && "code" in error
    && "message" in error
    && typeof (error as { message: unknown }).message === "string"
  )
}
