import { describe, expect, it, vi } from "vitest"
import { undo } from "@codemirror/commands"
import { createEditor, makeImageResolver, setEditorDocumentContext } from "../src/Editor"
import { createDocumentStore } from "../src/documentStore"
import { createEditorRegistry } from "../src/editorRegistry"
import { createDocumentScaleRegistry } from "../src/documentScaleRegistry"
import { createDocumentIndexClient } from "../src/documentIndexClient"
import { createEditorStatusStore } from "../src/editorStatusStore"
import { createRecoveryWriter } from "../src/recoveryWriter"
import { createDocumentViews } from "../src/documentViews"
import { createTabLifecycle } from "../src/appTabs"
import { createGuardedDocumentSaver, createSaveCopy } from "../src/documentSaveRunner"
import { createFileTreeActions } from "../src/fileTreeActions"
import { emptyFileTree } from "../src/fileTreeState"
import { DEFAULT_SETTINGS } from "../src/settings"
import { OMDASSET_TOKEN_EXPIRED, OMDASSET_TOKEN_STATUS_HEADER } from "../src/constants"
import {
  createFileSession,
  createSession,
  markSaved,
  openSession,
  retargetSessionPath,
  sessionAssetToken,
  withSessionAssetToken,
} from "../src/session"
import { addTab, createWorkspace, openFolder } from "../src/workspace"
import type { DesktopServices } from "../src/desktopServices"

const { invokeMock } = vi.hoisted(() => ({
  invokeMock: vi.fn(),
}))

vi.mock("@tauri-apps/api/core", () => ({
  convertFileSrc: (path: string, protocol = "asset") =>
    `${protocol}://localhost/${encodeURIComponent(path)}`,
  invoke: invokeMock,
  Channel: class {},
}))

import { defaultServices } from "../src/desktopServices"

describe("SessionPersistence.assetToken single source of truth", () => {
  const v1 = { resolvedPath: "/workspace/dirA/a.md", fingerprint: "fp1" }

  it("preserves assetToken across same-directory save/rename and clears or updates on directory change", () => {
    const opened = openSession(createSession(1), {
      requestedPath: "/workspace/dirA/a.md",
      contents: "hello",
      version: v1,
      assetToken: "tok-dir-a",
    })
    expect(sessionAssetToken(opened)).toBe("tok-dir-a")

    // Same-directory rename preserves directory token with zero IPC
    const sameDirRenamed = retargetSessionPath(opened, "/workspace/dirA/renamed.md")
    expect(sessionAssetToken(sameDirRenamed)).toBe("tok-dir-a")

    // Cross-directory rename clears stale directory token until refreshed via withSessionAssetToken
    const crossDirRenamed = retargetSessionPath(opened, "/workspace/dirB/a.md")
    expect(sessionAssetToken(crossDirRenamed)).toBeNull()
    const refreshed = withSessionAssetToken(crossDirRenamed, "tok-dir-b")
    expect(sessionAssetToken(refreshed)).toBe("tok-dir-b")

    // Atomic markSaved updates assetToken synchronously
    const savedAs = markSaved(
      opened,
      "/workspace/dirC/copy.md",
      "hello",
      { resolvedPath: "/workspace/dirC/copy.md", fingerprint: "fp2" },
      "tok-dir-c",
    )
    expect(sessionAssetToken(savedAs)).toBe("tok-dir-c")
  })

  it("omits retainGrant on standard save_document IPC and passes retainGrant: false only when requested", async () => {
    invokeMock.mockReset()
    invokeMock.mockResolvedValue({
      status: "saved",
      version: v1,
      durability: "durable",
      assetToken: "tok-a",
    })

    await defaultServices.saveDocument("/workspace/dirA/a.md", "body", { kind: "missing" })
    expect(invokeMock).toHaveBeenCalledWith("save_document", {
      path: "/workspace/dirA/a.md",
      contents: "body",
      expected: { kind: "missing" },
    })

    invokeMock.mockClear()
    await defaultServices.saveDocument(
      "/workspace/dirA/copy.md",
      "body",
      { kind: "missing" },
      { retainGrant: false },
    )
    expect(invokeMock).toHaveBeenCalledWith("save_document", {
      path: "/workspace/dirA/copy.md",
      contents: "body",
      expected: { kind: "missing" },
      retainGrant: false,
    })

    invokeMock.mockClear()
    invokeMock.mockResolvedValueOnce(undefined)
    await defaultServices.revokeDocumentAssets?.("/workspace/dirA/old.md", ["/workspace/dirA/a.md"])
    expect(invokeMock).toHaveBeenCalledWith("revoke_document_assets", {
      documentPath: "/workspace/dirA/old.md",
      activePaths: ["/workspace/dirA/a.md"],
    })
  })
})

describe("makeImageResolver and memoized setEditorDocumentContext", () => {
  const convert = vi.fn((path: string, protocol = "asset") => `${protocol}://${path}`)

  it("builds omdasset ?src= URLs without client path math and never leaks filesystem paths when token is missing", () => {
    convert.mockClear()
    const resolve = makeImageResolver(
      () => "\\\\?\\C:\\project\\docs\\chapter1.md",
      convert,
      () => "0123456789abcdef0123456789abcdef",
    )

    expect(resolve("./dd.png")).toBe(
      `omdasset://0123456789abcdef0123456789abcdef?src=${encodeURIComponent("./dd.png")}`,
    )
    expect(resolve(".\\images\\dd.png#dark")).toBe(
      `omdasset://0123456789abcdef0123456789abcdef?src=${encodeURIComponent(".\\images\\dd.png#dark")}`,
    )
    expect(resolve("/assets/cover.png")).toBe(
      `omdasset://0123456789abcdef0123456789abcdef?src=${encodeURIComponent("/assets/cover.png")}`,
    )
    expect(resolve("images/C%23-logo.png#fig")).toBe(
      `omdasset://0123456789abcdef0123456789abcdef?src=${encodeURIComponent("images/C%23-logo.png#fig")}`,
    )
    expect(resolve("images/OTA升级.png")).toBe(
      `omdasset://0123456789abcdef0123456789abcdef?src=${encodeURIComponent("images/OTA升级.png")}`,
    )
    expect(resolve("\\\\attacker\\share\\a.png")).toBe("")
    expect(resolve("javascript:alert(1)")).toBe("")
    for (const [argPath] of convert.mock.calls) {
      expect(argPath).toBe("0123456789abcdef0123456789abcdef")
    }

    convert.mockClear()
    const untokenized = makeImageResolver(() => "\\\\?\\C:\\project\\docs\\chapter1.md", convert, () => null)
    expect(untokenized("../images/pic.png")).toBe("../images/pic.png")
    expect(untokenized("//attacker/share/a.png")).toBe("")
    expect(convert).not.toHaveBeenCalled()
  })

  it("hot-refreshes live image widgets and table images only when (comparablePath, assetToken) changes, preserving undo history", () => {
    const host = document.createElement("div")
    const view = createEditor(host, {
      doc: "intro\n\n![diagram](./dd.png)\n\n| col |\n| - |\n| ![cell](./cell.png) |\n",
      tabId: 1,
      documentId: 1,
      getDocPath: () => null,
      getAssetToken: () => null,
      getDocumentId: () => 1,
      onDocumentUpdate: vi.fn(),
      onError: vi.fn(),
    })

    try {
      view.dispatch({
        changes: { from: 0, to: 5, insert: "hello" },
        selection: { anchor: 5 },
      })

      const imgsBefore = [...view.dom.querySelectorAll("img:not(.cm-widgetBuffer)")].map(el => el.getAttribute("src"))
      expect(imgsBefore).toEqual(["./dd.png", "./cell.png"])

      // First save to C:\dirA\note.md
      expect(setEditorDocumentContext(view, "\\\\?\\C:\\dirA\\note.md", "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa")).toBe(true)
      const imgsFirstSave = [...view.dom.querySelectorAll("img:not(.cm-widgetBuffer)")].map(el => el.getAttribute("src"))
      expect(imgsFirstSave).toEqual([
        `omdasset://localhost/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa?src=${encodeURIComponent("./dd.png")}`,
        `omdasset://localhost/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa?src=${encodeURIComponent("./cell.png")}`,
      ])

      // Repeated autosaves with same path (even in different Windows separator spelling) must be a no-op!
      const dispatchSpy = vi.spyOn(view, "dispatch")
      expect(setEditorDocumentContext(view, "C:/dirA/note.md", "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa")).toBe(false)
      expect(dispatchSpy).not.toHaveBeenCalled()
      dispatchSpy.mockRestore()

      // Save As to C:\dirB\note.md
      expect(setEditorDocumentContext(view, "C:\\dirB\\note.md", "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb")).toBe(true)
      const imgsSaveAs = [...view.dom.querySelectorAll("img:not(.cm-widgetBuffer)")].map(el => el.getAttribute("src"))
      expect(imgsSaveAs).toEqual([
        `omdasset://localhost/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb?src=${encodeURIComponent("./dd.png")}`,
        `omdasset://localhost/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb?src=${encodeURIComponent("./cell.png")}`,
      ])

      expect(undo(view)).toBe(true)
      expect(view.state.doc.toString()).toContain("intro")
    } finally {
      view.destroy()
    }
  })
})

describe("atomic save, Save As, saveCopy, folder rename, hot-exit token mint, and tab close revocation", () => {
  it("completes save and saveCopy without allowDocumentAssets IPC and revokes closed standalone grants", async () => {
    const store = createDocumentStore(openFolder(createWorkspace(), "/workspace"))
    const registry = createEditorRegistry()
    const scaleRegistry = createDocumentScaleRegistry({ safeModeLines: 50_000, safeModeBytes: 1_000_000 })
    const indexClient = createDocumentIndexClient({ coalesceMs: 0 })
    const recoveryWriter = createRecoveryWriter()
    const allowDocumentAssets = vi.fn(async (path: string) => `minted:${path}`)
    const revokeDocumentAssets = vi.fn(async () => undefined)
    const services = {
      allowDocumentAssets,
      revokeDocumentAssets,
      confirmDiscard: () => true,
      confirmClose: () => true,
      reportError: vi.fn(),
      renamePath: vi.fn(async (_from: string, toName: string) => `/workspace/${toName}`),
    } as unknown as DesktopServices

    const docViews = createDocumentViews({
      services,
      store,
      registry,
      documentScaleRegistry: scaleRegistry,
      documentIndex: indexClient,
      editorStatusStore: createEditorStatusStore(),
      recoveryWriter,
      getSettings: () => DEFAULT_SETTINGS,
      getOpenCoordinator: () => { throw new Error("unused") },
      applyScalePolicy: Object.assign(vi.fn(), { refresh: vi.fn() }),
      setNotice: vi.fn(),
      setSourceMode: vi.fn(),
      setTransientStatus: vi.fn(),
      reportError: vi.fn(),
      scheduleAutosave: vi.fn(),
      commitWorkspace: next => store.setWorkspace(next),
      commitNormalization: next => store.setNormalizationByTab(next),
      invalidateOutline: vi.fn(),
      pendingJump: { current: null },
      pendingFocus: { current: false },
      materializeDelayMs: 0,
    })

    const host1 = document.createElement("div")
    registry.bindHost(1, host1)
    store.setTabDoc(1, "Title\n\n![pic](./pic.png)\n")
    docViews.ensureViews()

    const view1 = registry.getView(1)!
    view1.dispatch({ selection: { anchor: 0 } })
    expect(view1.dom.querySelector("img:not(.cm-widgetBuffer)")?.getAttribute("src")).toBe("./pic.png")

    let nextPickedPath = "/workspace/old-dir/doc.md"
    const saveDocument = vi.fn(async (path: string) => ({
      status: "saved" as const,
      version: { resolvedPath: path, fingerprint: `fp:${path}` },
      durability: "durable" as const,
      assetToken: `atomic:${path}`,
    }))

    const saveHost = {
      isOpening: () => false,
      getTab: (id: number) => store.getWorkspace().tabs.find(t => t.id === id),
      getView: (id: number) => registry.getView(id),
      getContents: (id: number) => store.getTabDoc(id),
      getNormalization: () => store.getNormalizationByTab(),
      setNormalization: (next: ReturnType<typeof store.getNormalizationByTab>) => store.setNormalizationByTab(next),
      getWorkspace: () => store.getWorkspace(),
      setWorkspace: (next: ReturnType<typeof store.getWorkspace>) => store.setWorkspace(next),
      getViews: () => registry.views(),
      getSaveStates: () => store.getSaveStateByTab(),
      setSaveStates: (next: ReturnType<typeof store.getSaveStateByTab>) => store.setSaveStateByTab(next),
      pickSavePath: async () => nextPickedPath,
      saveDocument,
      readDocument: async () => ({ kind: "missing" as const, requestedPath: "" }),
      readDocumentVersion: async () => ({ kind: "missing" as const }),
      revokeDocumentAssets,
      revealFolder: vi.fn(),
      rememberRecent: vi.fn(),
      syncDoc: docViews.syncDoc,
      clearRecovery: vi.fn(),
      operationSeq: { current: 0 },
      enqueue: async (_tabId: number, work: () => Promise<void>) => work(),
      onDurabilityWarning: vi.fn(),
      incrementFocusToken: vi.fn(),
      logReadFailed: vi.fn(),
      reportStatus: vi.fn(),
    }
    const saveFile = createGuardedDocumentSaver(saveHost)
    const saveCopy = createSaveCopy(saveHost)

    // 1. First save on untitled tab receives atomic assetToken from save_document with ZERO allowDocumentAssets IPC!
    await saveFile(1, "explicit")
    expect(allowDocumentAssets).not.toHaveBeenCalled()
    expect(sessionAssetToken(store.getWorkspace().tabs[0]!)).toBe("atomic:/workspace/old-dir/doc.md")
    expect(view1.dom.querySelector("img:not(.cm-widgetBuffer)")?.getAttribute("src")).toBe(
      `omdasset://localhost/${encodeURIComponent("atomic:/workspace/old-dir/doc.md")}?src=${encodeURIComponent("./pic.png")}`,
    )

    // 2. Save As to another path revokes the previous path and updates token synchronously
    nextPickedPath = "/workspace/other-dir/doc.md"
    await saveFile(1, "explicit", true)
    expect(allowDocumentAssets).not.toHaveBeenCalled()
    expect(revokeDocumentAssets).toHaveBeenCalledWith("/workspace/old-dir/doc.md", ["/workspace/other-dir/doc.md"])
    expect(sessionAssetToken(store.getWorkspace().tabs[0]!)).toBe("atomic:/workspace/other-dir/doc.md")

    // 3. saveCopy passes { retainGrant: false } and revokes the copy path immediately
    revokeDocumentAssets.mockClear()
    nextPickedPath = "/outside/copy.md"
    await saveCopy(1)
    expect(saveDocument).toHaveBeenLastCalledWith(
      "/outside/copy.md",
      expect.any(String),
      { kind: "missing" },
      { retainGrant: false },
    )
    expect(allowDocumentAssets).not.toHaveBeenCalled()
    expect(revokeDocumentAssets).toHaveBeenCalledWith("/outside/copy.md", ["/workspace/other-dir/doc.md"])

    // 4. Folder rename in FileTree mints fresh token via allowDocumentAssets and revokes old path
    revokeDocumentAssets.mockClear()
    let tree = emptyFileTree()
    const treeActions = createFileTreeActions({
      services,
      getTreeModel: () => tree,
      commitTree: next => { tree = next },
      getWorkspace: () => store.getWorkspace(),
      commitWorkspace: next => store.setWorkspace(next),
      getContents: id => store.getTabDoc(id),
      flushMaterializer: vi.fn(),
      isOpenInFlight: () => false,
      invalidateOpen: vi.fn(),
      closeTab: () => false,
      recoveryWriter,
      notifySuccess: vi.fn(),
      reportError: vi.fn(),
      reportUserError: vi.fn(),
      t: key => key,
      confirmDiscard: () => true,
      confirmClose: () => true,
      confirmDelete: () => true,
      isMounted: () => true,
      setPendingFocus: vi.fn(),
      openPath: async () => {},
      refreshTabImages: docViews.refreshTabImages,
      treeErrorSignatures: new Map(),
      treePollInFlight: { current: false },
      pendingListDirs: new Set(),
    })

    await treeActions.renameTreeEntry(
      { name: "other-dir", path: "/workspace/other-dir", is_dir: true },
      "new-dir",
    )
    await vi.waitFor(() => {
      expect(sessionAssetToken(store.getWorkspace().tabs[0]!)).toBe("minted:/workspace/new-dir/doc.md")
    })
    expect(revokeDocumentAssets).toHaveBeenCalledWith("/workspace/other-dir/doc.md", ["/workspace/new-dir/doc.md"])
    expect(view1.dom.querySelector("img:not(.cm-widgetBuffer)")?.getAttribute("src")).toBe(
      `omdasset://localhost/${encodeURIComponent("minted:/workspace/new-dir/doc.md")}?src=${encodeURIComponent("./pic.png")}`,
    )

    // 5. Hot-exit / recovery fallback ensureTabAssetToken mints token once and guards tab identity
    const tab2 = createFileSession(2, "/workspace/recovered.md", "draft", {
      resolvedPath: "/workspace/recovered.md",
      fingerprint: "v1",
    })
    store.setWorkspace(addTab(store.getWorkspace(), tab2))
    docViews.ensureTabAssetToken(2, "/workspace/recovered.md")
    await vi.waitFor(() => {
      const current2 = store.getWorkspace().tabs.find(t => t.id === 2)!
      expect(sessionAssetToken(current2)).toBe("minted:/workspace/recovered.md")
    })

    // 6. Tab close revokes closed document path and passes remaining active tab paths
    revokeDocumentAssets.mockClear()
    const tabs = createTabLifecycle({
      services,
      store,
      registry,
      views: docViews,
      documentScaleRegistry: scaleRegistry,
      documentIndex: indexClient,
      recoveryWriter,
      tabSaveQueues: new Map(),
      getOpenCoordinator: () => { throw new Error("unused") },
      commitWorkspace: next => store.setWorkspace(next),
      commitNormalization: next => store.setNormalizationByTab(next),
      commitSaveState: next => store.setSaveStateByTab(next),
      invalidateOutline: vi.fn(),
      applyScalePolicy: vi.fn(),
      reportError: vi.fn(),
      setOpeningLabel: vi.fn(),
      setOpeningProgress: vi.fn(),
      revealFolder: vi.fn(),
      rememberRecent: vi.fn(),
      cancelAutosave: vi.fn(),
    })

    tabs.closeTabInternal(1, { confirm: false, allowReplaceLast: false })
    expect(revokeDocumentAssets).toHaveBeenCalledWith(
      "/workspace/new-dir/doc.md",
      ["/workspace/recovered.md"],
    )

    // 7. Evicted token recovery on <img> error & bounded non-looping behavior on missing image files,
    // plus non-silent error reporting when allowDocumentAssets rejects.
    const reportError = vi.fn()
    const recoveryDocViews = createDocumentViews({
      services,
      store,
      registry,
      documentScaleRegistry: scaleRegistry,
      documentIndex: indexClient,
      editorStatusStore: createEditorStatusStore(),
      recoveryWriter,
      getSettings: () => DEFAULT_SETTINGS,
      getOpenCoordinator: () => { throw new Error("unused") },
      applyScalePolicy: Object.assign(vi.fn(), { refresh: vi.fn() }),
      setNotice: vi.fn(),
      setSourceMode: vi.fn(),
      setTransientStatus: vi.fn(),
      reportError,
      scheduleAutosave: vi.fn(),
      commitWorkspace: next => store.setWorkspace(next),
      commitNormalization: next => store.setNormalizationByTab(next),
      invalidateOutline: vi.fn(),
      pendingJump: { current: null },
      pendingFocus: { current: false },
      materializeDelayMs: 0,
    })

    const host2 = document.createElement("div")
    registry.bindHost(2, host2)
    store.setTabDoc(2, "Title\n\n![pic](./pic.png)\n\n![remote](https://example.invalid/404.png)\n")
    recoveryDocViews.ensureViews()
    const view2 = registry.getView(2)!
    view2.dispatch({ selection: { anchor: 0 } })

    // Broken external HTTPS image must never trigger an omdasset HEAD fetch or IPC call.
    const headFetchMock = vi.fn().mockResolvedValueOnce(
      new Response(null, {
        status: 404,
        headers: { [OMDASSET_TOKEN_STATUS_HEADER]: OMDASSET_TOKEN_EXPIRED },
      }),
    )
    vi.stubGlobal("fetch", headFetchMock)
    allowDocumentAssets.mockClear()
    const imgs = Array.from(view2.dom.querySelectorAll<HTMLImageElement>("img.omd-image"))
    const imgBeforeEvict = imgs.find(img => img.getAttribute("src")?.startsWith("omdasset:"))!
    const remoteImg = imgs.find(img => img.getAttribute("src")?.startsWith("https://"))!
    remoteImg.dispatchEvent(new Event("error"))
    expect(headFetchMock).toHaveBeenCalledTimes(0)
    expect(allowDocumentAssets).toHaveBeenCalledTimes(0)

    // Simulate LRU eviction: HEAD probe reports expired token (`x-omd-token-status: expired`),
    // triggering allowDocumentAssets once to mint "re-minted:1" and hot-refresh the view.
    allowDocumentAssets.mockResolvedValueOnce("re-minted:1")
    imgBeforeEvict.dispatchEvent(new Event("error"))
    await vi.waitFor(() => {
      expect(sessionAssetToken(store.getWorkspace().tabs.find(t => t.id === 2)!)).toBe("re-minted:1")
    })
    expect(headFetchMock).toHaveBeenCalledTimes(1)
    expect(allowDocumentAssets).toHaveBeenCalledTimes(1)

    // Genuinely missing image file: HEAD returns plain 404 (without `x-omd-token-status: expired`);
    // zero allowDocumentAssets IPC calls are made, and repeated error events for that URL are latched.
    headFetchMock.mockClear()
    headFetchMock.mockResolvedValue(new Response(null, { status: 404 }))
    allowDocumentAssets.mockClear()
    const imgAfterRemint = Array.from(
      view2.dom.querySelectorAll<HTMLImageElement>("img.omd-image"),
    ).find(img => img.getAttribute("src")?.startsWith("omdasset:"))!
    imgAfterRemint.dispatchEvent(new Event("error"))
    await vi.waitFor(() => {
      expect(headFetchMock).toHaveBeenCalledTimes(1)
    })
    imgAfterRemint.dispatchEvent(new Event("error"))
    expect(headFetchMock).toHaveBeenCalledTimes(1)
    expect(allowDocumentAssets).toHaveBeenCalledTimes(0)
    vi.unstubAllGlobals()

    // Authorization rejection on allowDocumentAssets surfaces through reportError instead of being swallowed.
    const tab3 = createFileSession(3, "/workspace/unauthorized.md", "draft", {
      resolvedPath: "/workspace/unauthorized.md",
      fingerprint: "v1",
    })
    store.setWorkspace(addTab(store.getWorkspace(), tab3))
    allowDocumentAssets.mockRejectedValueOnce(new Error("path is outside the authorized workspace"))
    recoveryDocViews.ensureTabAssetToken(3, "/workspace/unauthorized.md")
    await vi.waitFor(() => {
      expect(reportError).toHaveBeenCalledWith(
        expect.stringContaining("path is outside the authorized workspace"),
      )
    })

    registry.destroyAll()
    indexClient.dispose()
  })
})
