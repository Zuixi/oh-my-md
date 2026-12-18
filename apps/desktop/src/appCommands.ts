import { redo, selectAll, undo } from "@codemirror/commands"
import { EditorView } from "@codemirror/view"
import {
  applyToggle,
} from "@omd/engine"
import type { Dispatch, RefObject, SetStateAction } from "react"
import type { ExportRenderOptions } from "./appExportActions"
import { documentTitle } from "./exportPolicy"
import { pastePlainText } from "./pastePlainText"
import { pasteViewDestroyed } from "./pasteBookmark"
import { pasteFromSystemClipboard, type ClipboardPasteOptions } from "./clipboardPaste"
import { systemClipboardReader } from "./clipboardPayload"
import { pickAndInsertImage, type ImagePasteOptions } from "./imagePaste"
import { sessionAssetToken, sessionPath, type EditorSession } from "./session"
import type { Workspace } from "./workspace"
import type { DocumentOpen } from "./documentOpen"
import type { DocumentSaveAppBridge } from "./documentSaveAppBridge"
import type { DocumentScaleRegistry } from "./documentScaleRegistry"
import { errorMessage, type DesktopServices } from "./desktopServices"
import type { UpdateCoordinator } from "./updateCoordinator"
import type { FindReplaceHandle } from "./useFindReplace"
import type { WorkspaceSearchState } from "./useWorkspaceSearch"
import type { AppCommand } from "./commands"
import { formatCommandEntries } from "./formatCommandEntries"
import { shortcutFor } from "./shortcuts"
import { toggleTheme, type AppTheme } from "./theme"

/**
 * Host accessors for the command-table factory. `commands` is memoized across
 * renders, so changing shell state must be read through getters or ref proxies
 * rather than captured as render-time snapshots.
 */
export interface AppCommandsContext {
  readonly services: DesktopServices
  readonly t: (key: string, params?: Record<string, string | number>) => string
  readonly getView: () => EditorView | null
  readonly getSession: () => EditorSession
  readonly getWorkspace: () => Workspace
  readonly tabById: (id: number) => EditorSession | undefined
  readonly openFile: () => Promise<void>
  readonly saveFile: DocumentSaveAppBridge["saveFile"]
  readonly newTab: () => void
  readonly chooseFolder: () => Promise<void>
  readonly openCoordinator: DocumentOpen
  readonly findReplace: FindReplaceHandle
  readonly search: WorkspaceSearchState
  readonly requestCloseTab: (id: number) => void
  readonly clearRecents: () => void
  readonly openVersionHistory: () => Promise<void>
  readonly setTheme: Dispatch<SetStateAction<AppTheme>>
  readonly setCustomCss: Dispatch<SetStateAction<string>>
  readonly setFocusMode: Dispatch<SetStateAction<boolean>>
  readonly setSettingsOpen: Dispatch<SetStateAction<boolean>>
  readonly setSidebarOpen: Dispatch<SetStateAction<boolean>>
  readonly setOutlineOpen: Dispatch<SetStateAction<boolean>>
  readonly setTypewriter: Dispatch<SetStateAction<boolean>>
  readonly setAboutOpen: Dispatch<SetStateAction<boolean>>
  readonly customCss: string
  readonly exportOptions: () => ExportRenderOptions
  readonly showTransientStatus: (message: string) => void
  readonly updateCoordinatorRef: RefObject<UpdateCoordinator | null>
  readonly pasteOptions: (tabId: number, documentId: number) => ClipboardPasteOptions
  readonly imageInsertOptions: (tabId: number, documentId: number) => ImagePasteOptions
  readonly documentScaleRegistry: DocumentScaleRegistry
}

export function buildAppCommands(ctx: AppCommandsContext): AppCommand[] {
  const {
    services, t,
    getView, getSession, getWorkspace, tabById,
    openFile, saveFile, newTab, chooseFolder, openCoordinator,
    findReplace, search,
    requestCloseTab, clearRecents, openVersionHistory,
    setTheme, setCustomCss, setFocusMode, setSettingsOpen, setSidebarOpen,
    setOutlineOpen, setTypewriter, setAboutOpen,
    customCss, exportOptions, showTransientStatus, updateCoordinatorRef,
    pasteOptions, imageInsertOptions, documentScaleRegistry,
  } = ctx

  const runEditorCommand = (command: (view: EditorView) => boolean): (() => void) => () => {
    const view = getView()
    if (view) try { command(view) } catch { /* mock views */ }
  }

  /** Menu copy/cut read the editor selection into the system clipboard; cut
   * deletes only after the write succeeds and target identity is revalidated.
   * Best-effort — clipboard access can fail in restricted webviews, and the
   * native Ctrl+C/X path stays primary. */
  const runClipboardCopy = (cut: boolean): (() => void) => () => {
    const view = getView()
    if (!view) return
    const active = getSession()
    const tabId = active.id
    const docId = active.documentId
    let text = ""
    let from = 0
    let to = 0
    let docBefore: unknown = null
    try {
      if (cut && view.state.readOnly) return
      const selection = view.state.selection.main
      from = selection.from
      to = selection.to
      if (from === to) return
      docBefore = view.state.doc
      text = view.state.sliceDoc(from, to)
    } catch {
      return // mock views
    }
    if (text === "") return
    const write = navigator.clipboard?.writeText(text)
    if (!write) return
    void write.then(
      () => {
        if (!cut) return
        try {
          if (
            pasteViewDestroyed(view)
            || getView() !== view
            || getWorkspace().activeId !== tabId
            || tabById(tabId)?.documentId !== docId
            || view.state.readOnly
            || view.state.doc !== docBefore
          ) return
          const current = view.state.selection.main
          if (current.from !== from || current.to !== to) return
          view.dispatch({
            changes: { from, to, insert: "" },
            userEvent: "delete.cut",
            scrollIntoView: true,
          })
        } catch { /* mock views */ }
      },
      () => undefined,
    )
  }

  /** Menu paste delegates to pastePlainText so the caret lands after the
   * pasted text and an empty clipboard no-ops instead of deleting the
   * selection. Best-effort — the native Ctrl/Cmd-V path stays primary. */
  const runClipboardPaste = (): (() => void) => () => {
    const view = getView()
    if (!view) return
    const active = getSession()
    void pasteFromSystemClipboard(
      view,
      systemClipboardReader,
      pasteOptions(active.id, active.documentId),
    )
  }

  const insertImage = () => {
    const view = getView()
    const active = getSession()
    if (!view) return
    // 只读档（HUGE）不可变：不弹文件选择器（imagePaste 侧 state.readOnly 兜底再拦）。
    if (documentScaleRegistry.isReadOnly(active.id)) return
    void pickAndInsertImage(view, imageInsertOptions(active.id, active.documentId))
  }

  return [
    { id: "open", label: t("cmd.label.open"), shortcut: shortcutFor("open"), run: () => void openFile() },
    { id: "quick-open", label: t("cmd.label.quick-open"), shortcut: shortcutFor("quick-open"), run: () => void openCoordinator.openQuickOpen() },
    { id: "save", label: t("cmd.label.save"), shortcut: shortcutFor("save"), run: () => void saveFile(getWorkspace().activeId, "explicit") },
    { id: "save-as", label: t("cmd.label.save-as"), shortcut: shortcutFor("save-as"), run: () => void saveFile(getWorkspace().activeId, "explicit", true) },
    { id: "folder", label: t("cmd.label.folder"), run: () => void chooseFolder() },
    { id: "tab", label: t("cmd.label.tab"), shortcut: shortcutFor("tab"), run: newTab },
    { id: "new-window", label: t("cmd.label.newWindow"), shortcut: shortcutFor("new-window"), run: () => {
      void services.createNewWindow?.()?.catch(error => {
        services.reportError(errorMessage(t("error.newWindowFailed"), error))
      })
    } },
    { id: "close", label: t("cmd.label.close"), shortcut: shortcutFor("close"), run: () => requestCloseTab(getWorkspace().activeId) },
    { id: "theme", label: t("cmd.label.theme"), run: () => setTheme(current => toggleTheme(current)) },
    { id: "css", label: t("cmd.label.css"), run: () => {
      void import("./appExportActions")
        .then(({ loadCustomCss }) => loadCustomCss(services, setCustomCss))
        .catch(error => services.reportError(errorMessage(t("error.css.failed"), error)))
    } },
    { id: "focus", label: t("cmd.label.focus"), run: () => setFocusMode(on => !on) },
    { id: "preferences", label: t("cmd.label.preferences"), shortcut: shortcutFor("preferences"), run: () => setSettingsOpen(true) },
    { id: "sidebar", label: t("cmd.label.sidebar"), shortcut: shortcutFor("sidebar"), run: () => setSidebarOpen(open => !open) },
    { id: "outline", label: t("cmd.label.outline"), shortcut: shortcutFor("outline"), run: () => setOutlineOpen(open => !open) },
    { id: "typewriter", label: t("cmd.label.typewriter"), run: () => setTypewriter(on => !on) },
    { id: "source", label: t("cmd.label.source"), shortcut: shortcutFor("source"), run: () => {
      const view = getView()
      if (!view) return
      try {
        view.dispatch(applyToggle(view.state))
      } catch { /* mock views */ }
    } },
    ...formatCommandEntries(t, runEditorCommand),
    { id: "insert-image", label: t("cmd.label.insert-image"), run: insertImage },
    { id: "undo", label: t("cmd.label.undo"), shortcut: shortcutFor("undo"), run: runEditorCommand(undo) },
    { id: "redo", label: t("cmd.label.redo"), shortcut: shortcutFor("redo"), run: runEditorCommand(redo) },
    { id: "cut", label: t("cmd.label.cut"), shortcut: shortcutFor("cut"), run: runClipboardCopy(true) },
    { id: "copy", label: t("cmd.label.copy"), shortcut: shortcutFor("copy"), run: runClipboardCopy(false) },
    { id: "paste", label: t("cmd.label.paste"), shortcut: shortcutFor("paste"), run: runClipboardPaste() },
    { id: "pastePlainText", label: t("cmd.label.pastePlainText"), shortcut: shortcutFor("pastePlainText"), run: () => {
      const view = getView()
      const active = getSession()
      if (view) void pastePlainText(view, pasteOptions(active.id, active.documentId))
    } },
    { id: "select-all", label: t("cmd.label.select-all"), shortcut: shortcutFor("select-all"), run: runEditorCommand(selectAll) },
    { id: "find", label: t("cmd.label.find"), shortcut: shortcutFor("find"), run: () => {
      findReplace.setOpen(true)
      findReplace.setReplaceOpen(false)
    } },
    { id: "search", label: t("cmd.label.search"), shortcut: shortcutFor("search"), run: () => search.setOpen(true) },
    ...(["html", "pdf", "png"] as const).map(kind => ({
      id: kind === "png" ? "export-image" : `export-${kind}`,
      label: t(kind === "png" ? "cmd.label.export-image" : `cmd.label.export-${kind}`),
      run: () => {
        const tab = tabById(getWorkspace().activeId)
        const docPath = tab ? sessionPath(tab) : null
        const base = exportOptions()
        const view = getView()
        const renderOptions = {
          ...base,
          sourcePath: docPath,
          page: base.page
            ? { ...base.page, headerTitle: documentTitle(docPath) }
            : base.page,
        }
        void Promise.all([
          import("./appExportActions"),
          import("./exportImages"),
        ])
          .then(([{ exportCurrent }, { makeExportImageResolver }]) => exportCurrent(
            services,
            view,
            kind,
            signal => ({
              resolveImageSrc: makeExportImageResolver(
                () => docPath,
                signal,
                async () => {
                  const current = tab ? tabById(tab.id) ?? tab : null
                  const existing = current ? sessionAssetToken(current) : null
                  if (existing) return existing
                  if (!docPath || !services.allowDocumentAssets) return null
                  const minted = await services.allowDocumentAssets(docPath).catch(() => null)
                  return typeof minted === "string" && minted.length > 0 ? minted : null
                },
                async () => {
                  if (!docPath || !services.allowDocumentAssets) return null
                  const minted = await services.allowDocumentAssets(docPath).catch(() => null)
                  return typeof minted === "string" && minted.length > 0 ? minted : null
                },
              ),
            }),
            customCss,
            showTransientStatus,
            renderOptions,
          ))
          .catch(error => services.reportError(errorMessage(t("error.export.failed"), error)))
      },
    })),
    { id: "clear-recents", label: t("cmd.label.clear-recents"), run: clearRecents },
    { id: "check-updates", label: t("cmd.label.check-updates"), run: () => { void updateCoordinatorRef.current?.check("manual") } },
    { id: "export-diagnostics", label: t("cmd.label.export-diagnostics"), run: () => {
      void import("./appDiagnosticsActions").then(m => m.exportDiagnostics(services))
    } },
    { id: "open-log-folder", label: t("cmd.label.open-log-folder"), run: () => {
      void import("./appDiagnosticsActions").then(m => m.openLogFolder(services))
    } },
    { id: "history", label: t("cmd.label.history"), run: () => void openVersionHistory() },
    { id: "quit", label: t("cmd.label.quit"), run: () => void services.quitApp?.() },
    { id: "about", label: t("cmd.label.about"), run: () => setAboutOpen(true) },
  ]
}
