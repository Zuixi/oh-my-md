import { describe, expect, it, vi } from "vitest"
import {
  loadInitialSettings,
  restoreSavedSession,
  type AppSessionInitHost,
} from "../src/appSessionInit"
import type { DesktopServices, DiskSnapshot } from "../src/desktopServices"
import { createDocumentScaleRegistry } from "../src/documentScaleRegistry"
import type { EditorSettingsUpdate } from "../src/Editor"
import type { TreeEntry } from "../src/fileTreeState"
import { createSession, sessionContentLoaded, sessionPath } from "../src/session"
import type { SavedSessionState } from "../src/sessionRestore"
import { DEFAULT_SETTINGS, type UserSettings } from "../src/settings"
import { t } from "../src/i18n"
import { createWorkspace, type Workspace } from "../src/workspace"

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function makeHost(
  services: Partial<DesktopServices>,
  overrides: Partial<AppSessionInitHost> = {},
) {
  let workspace: Workspace = createWorkspace()
  const contents = new Map<number, string>([[workspace.tabs[0].id, ""]])
  const commitWorkspace = vi.fn((next: Workspace) => {
    workspace = next
  })
  const commitRestoredFolder = vi.fn()
  const applyEditorSettings = vi.fn()
  const host: AppSessionInitHost = {
    services: {
      reportError: vi.fn(),
      allowDocumentAssets: vi.fn(async () => undefined),
      ...services,
    } as unknown as DesktopServices,
    documentScaleRegistry: createDocumentScaleRegistry({
      safeModeLines: 50_000,
      safeModeBytes: 8_000_000,
    }),
    isMounted: () => true,
    applySpellcheck: vi.fn(),
    applyAutoPair: vi.fn(),
    applyTabSize: vi.fn(),
    applyEditorSettings,
    getSettingsState: () => DEFAULT_SETTINGS,
    commitSettings: vi.fn(),
    commitTheme: vi.fn(),
    getWorkspace: () => workspace,
    commitWorkspace,
    commitRestoredFolder,
    getContents: tabId => contents.get(tabId) ?? "",
    setContents: (tabId, value) => { contents.set(tabId, value) },
    resetTabDocument: vi.fn((session, value) => {
      workspace = {
        ...workspace,
        tabs: workspace.tabs.map(tab => (tab.id === session.id ? session : tab)),
      }
      contents.set(session.id, value)
      return true
    }),
    ensureDraftTarget: vi.fn(async () => undefined),
    adoptRecovery: vi.fn(() => null),
    syncDoc: vi.fn(),
    ...overrides,
  }
  return {
    host,
    getWorkspace: () => workspace,
    getContents: (tabId: number) => contents.get(tabId) ?? "",
    commitWorkspace,
    commitRestoredFolder,
    applyEditorSettings,
  }
}

describe("loadInitialSettings", () => {
  it("coalesces changed spellcheck, autoPair, and tabSize into one applyEditorSettings call", async () => {
    const saved: UserSettings = {
      ...DEFAULT_SETTINGS,
      spellcheck: !DEFAULT_SETTINGS.spellcheck,
      autoPair: {
        ...DEFAULT_SETTINGS.autoPair,
        quotes: !DEFAULT_SETTINGS.autoPair.quotes,
      },
      tabSize: DEFAULT_SETTINGS.tabSize === 4 ? 2 : 4,
    }
    const { host, applyEditorSettings } = makeHost({
      getSettings: vi.fn(async () => saved),
    })

    await loadInitialSettings(host)

    expect(applyEditorSettings).toHaveBeenCalledTimes(1)
    expect(applyEditorSettings).toHaveBeenCalledWith({
      spellcheck: saved.spellcheck,
      autoPair: saved.autoPair,
      tabSize: saved.tabSize,
    } satisfies EditorSettingsUpdate)
    expect(host.applySpellcheck).not.toHaveBeenCalled()
    expect(host.applyAutoPair).not.toHaveBeenCalled()
    expect(host.applyTabSize).not.toHaveBeenCalled()
  })

  it("skips applyEditorSettings when persisted editor options match defaults", async () => {
    const saved: UserSettings = { ...DEFAULT_SETTINGS, theme: "dark" }
    const { host, applyEditorSettings } = makeHost({
      getSettings: vi.fn(async () => saved),
    })

    await loadInitialSettings(host)

    expect(applyEditorSettings).not.toHaveBeenCalled()
  })
})

describe("restoreSavedSession", () => {
  it("forwards the validated folder listing to commitRestoredFolder once", async () => {
    const entries: TreeEntry[] = [
      { name: "a.md", path: "/notes/a.md", is_dir: false },
      { name: "sub", path: "/notes/sub", is_dir: true },
    ]
    const allowWorkspaceDir = vi.fn(async () => ({ kind: "granted" as const, folder: "/notes" }))
    const listDir = vi.fn(async () => entries)
    const { host, commitRestoredFolder, getWorkspace } = makeHost({
      getSessionState: vi.fn(async (): Promise<SavedSessionState> => ({
        folder: "/notes",
        openPaths: [],
        activePath: null,
      })),
      allowWorkspaceDir,
      listDir,
    })

    await restoreSavedSession(host)

    expect(allowWorkspaceDir).toHaveBeenCalledTimes(1)
    expect(allowWorkspaceDir).toHaveBeenCalledWith("/notes")
    expect(listDir).toHaveBeenCalledTimes(1)
    expect(listDir).toHaveBeenCalledWith("/notes")
    expect(commitRestoredFolder).toHaveBeenCalledTimes(1)
    expect(commitRestoredFolder).toHaveBeenCalledWith("/notes", entries)
    expect(getWorkspace().folder).toBe("/notes")
  })

  it("refuses a restored folder Rust will not re-authorize and keeps the workspace empty", async () => {
    const allowWorkspaceDir = vi.fn(async () => ({ kind: "notPromotable" as const }))
    const listDir = vi.fn(async () => [] as TreeEntry[])
    const { host, commitRestoredFolder, getWorkspace } = makeHost({
      getSessionState: vi.fn(async (): Promise<SavedSessionState> => ({
        folder: "/notes",
        openPaths: [],
        activePath: null,
      })),
      allowWorkspaceDir,
      listDir,
    })

    await restoreSavedSession(host)

    expect(allowWorkspaceDir).toHaveBeenCalledWith("/notes")
    expect(host.services.reportError).toHaveBeenCalledWith(t("error.workspaceFolderMissing"))
    expect(listDir).not.toHaveBeenCalled()
    expect(commitRestoredFolder).not.toHaveBeenCalled()
    expect(getWorkspace().folder).toBeNull()
  })

  it("batches legacy openPaths lazy-tab additions into a single commitWorkspace call", async () => {
    const paths = ["/notes/a.md", "/notes/b.md", "/notes/c.md", "/notes/d.md", "/notes/e.md"]
    const readDocument = vi.fn(async (path: string): Promise<DiskSnapshot> => ({
      kind: "existing",
      requestedPath: path,
      contents: `body of ${path}`,
      version: { resolvedPath: path, fingerprint: `fp-${path}` },
    }))
    const { host, commitWorkspace, getWorkspace } = makeHost({
      getSessionState: vi.fn(async (): Promise<SavedSessionState> => ({
        folder: null,
        openPaths: paths,
        activePath: "/notes/c.md",
      })),
      readDocument,
    })

    await restoreSavedSession(host)

    // Primary tab uses resetTabDocument; the remaining 4 lazy tabs + focus
    // land in a single batched commitWorkspace call instead of 4 + 1 calls.
    expect(commitWorkspace).toHaveBeenCalledTimes(1)
    expect(readDocument).toHaveBeenCalledTimes(1)
    expect(readDocument).toHaveBeenCalledWith("/notes/c.md")
    const ws = getWorkspace()
    expect(ws.tabs.map(tab => sessionPath(tab))).toEqual([
      "/notes/c.md",
      "/notes/a.md",
      "/notes/b.md",
      "/notes/d.md",
      "/notes/e.md",
    ])
    expect(ws.activeId).toBe(ws.tabs[0].id)
  })

  it("parallelizes Hot Exit draft reads, dirty file reads, and recovery claims while preserving tab order", async () => {
    const draft1 = deferred<{ path: string | null; contents: string }>()
    const draft2 = deferred<{ path: string | null; contents: string }>()
    const readRecovery = vi.fn((key: string) => {
      if (key === "k1") return draft1.promise
      if (key === "k2") return draft2.promise
      throw new Error(`unexpected key: ${key}`)
    })

    const doc1 = deferred<DiskSnapshot>()
    const doc3 = deferred<DiskSnapshot>()
    const readDocument = vi.fn((path: string) => {
      if (path === "/notes/one.md") return doc1.promise
      if (path === "/notes/three.md") return doc3.promise
      throw new Error(`unexpected path: ${path}`)
    })

    const write1 = deferred<void>()
    const write2 = deferred<void>()
    let writeCount = 0
    const writeRecovery = vi.fn(() => {
      writeCount += 1
      return writeCount === 1 ? write1.promise : write2.promise
    })

    const sessionState: SavedSessionState = {
      folder: null,
      openPaths: ["/notes/one.md", "/notes/three.md"],
      activePath: "/notes/three.md",
      activeTabIndex: 2,
      hotExitTabs: [
        { kind: "file", path: "/notes/one.md", recoveryKey: "k1" },
        { kind: "untitled", path: null, recoveryKey: "k2" },
        { kind: "file", path: "/notes/three.md", recoveryKey: null },
      ],
    }

    const { host, getWorkspace, getContents } = makeHost({
      getSessionState: vi.fn(async () => sessionState),
      readRecovery,
      readDocument,
      writeRecovery,
      clearRecovery: vi.fn(async () => undefined),
    })

    const restorePromise = restoreSavedSession(host)

    // Both Hot Exit drafts must be requested concurrently before either settles.
    await vi.waitFor(() => {
      expect(readRecovery).toHaveBeenCalledTimes(2)
    })
    expect(readRecovery).toHaveBeenCalledWith("k1")
    expect(readRecovery).toHaveBeenCalledWith("k2")
    draft2.resolve({ path: null, contents: "untitled draft" })
    draft1.resolve({ path: "/notes/one.md", contents: "dirty one" })

    // Dirty file tab (/notes/one.md) and active clean tab (/notes/three.md)
    // must both start readDocument concurrently before either resolves.
    await vi.waitFor(() => {
      expect(readDocument).toHaveBeenCalledTimes(2)
    })
    expect(readDocument).toHaveBeenCalledWith("/notes/one.md")
    expect(readDocument).toHaveBeenCalledWith("/notes/three.md")
    doc3.resolve({
      kind: "existing",
      requestedPath: "/notes/three.md",
      contents: "clean three",
      version: { resolvedPath: "/notes/three.md", fingerprint: "fp-3" },
    })
    doc1.resolve({
      kind: "existing",
      requestedPath: "/notes/one.md",
      contents: "disk one",
      version: { resolvedPath: "/notes/one.md", fingerprint: "fp-1" },
    })

    // Both dirty claims must start writeRecovery concurrently.
    await vi.waitFor(() => {
      expect(writeRecovery).toHaveBeenCalledTimes(2)
    })
    write2.resolve()
    write1.resolve()

    const claimed = await restorePromise
    const ws = getWorkspace()
    expect(ws.tabs.map(tab => sessionPath(tab))).toEqual([
      "/notes/one.md",
      null,
      "/notes/three.md",
    ])
    expect(ws.activeId).toBe(ws.tabs[2].id)
    expect(getContents(ws.tabs[0].id)).toBe("dirty one")
    expect(getContents(ws.tabs[1].id)).toBe("untitled draft")
    expect(getContents(ws.tabs[2].id)).toBe("clean three")
    expect(claimed.has("k1")).toBe(true)
    expect(claimed.has("k2")).toBe(true)
  })

  it("handles a rejected prefetched session state promise without throwing", async () => {
    const { host } = makeHost({})
    const prefetched = Promise.reject(new Error("corrupt shard"))
    void prefetched.catch(() => undefined)

    const claimed = await restoreSavedSession(host, prefetched)

    expect(claimed.size).toBe(0)
    expect(createSession(1).id).toBe(1)
  })

  it("never reuses firstTabId or calls resetTabDocument on a lazy Hot Exit entry when activeTabIndex > 0", async () => {
    const readDocument = vi.fn(async (path: string): Promise<DiskSnapshot> => ({
      kind: "existing",
      requestedPath: path,
      contents: `body of ${path}`,
      version: { resolvedPath: path, fingerprint: `fp-${path}` },
    }))
    const { host, getWorkspace, getContents } = makeHost({
      getSessionState: vi.fn(async (): Promise<SavedSessionState> => ({
        folder: null,
        openPaths: ["/notes/a.md", "/notes/b.md"],
        activePath: "/notes/b.md",
        activeTabIndex: 1,
        hotExitTabs: [
          { kind: "file", path: "/notes/a.md", recoveryKey: null },
          { kind: "file", path: "/notes/b.md", recoveryKey: null },
        ],
      })),
      readDocument,
    })

    await restoreSavedSession(host)

    const ws = getWorkspace()
    expect(ws.tabs.map(tab => sessionPath(tab))).toEqual(["/notes/a.md", "/notes/b.md"])
    // Active tab b.md reuses scratch firstTabId=1; lazy tab a.md gets a fresh id.
    expect(ws.tabs[1].id).toBe(1)
    expect(ws.tabs[0].id).not.toBe(1)
    expect(ws.activeId).toBe(ws.tabs[1].id)
    expect(sessionContentLoaded(ws.tabs[0])).toBe(false)
    expect(sessionContentLoaded(ws.tabs[1])).toBe(true)
    expect(getContents(ws.tabs[1].id)).toBe("body of /notes/b.md")
    // resetTabDocument must only run for loaded entries, never for lazy a.md.
    expect(host.resetTabDocument).toHaveBeenCalledTimes(1)
    expect(host.resetTabDocument).toHaveBeenCalledWith(ws.tabs[1], "body of /notes/b.md")
    expect(readDocument).toHaveBeenCalledTimes(1)
    expect(readDocument).toHaveBeenCalledWith("/notes/b.md")
  })

  it("eagerly promotes the fallback active lazy entry when entries[activeTabIndex] was deleted on disk", async () => {
    const readDocument = vi.fn(async (path: string): Promise<DiskSnapshot> => {
      if (path === "/notes/deleted.md") {
        return { kind: "missing", requestedPath: path }
      }
      return {
        kind: "existing",
        requestedPath: path,
        contents: `body of ${path}`,
        version: { resolvedPath: path, fingerprint: `fp-${path}` },
      }
    })
    const { host, getWorkspace, getContents } = makeHost({
      getSessionState: vi.fn(async (): Promise<SavedSessionState> => ({
        folder: null,
        openPaths: ["/notes/a.md", "/notes/deleted.md"],
        activePath: "/notes/deleted.md",
        activeTabIndex: 1,
        hotExitTabs: [
          { kind: "file", path: "/notes/a.md", recoveryKey: null },
          { kind: "file", path: "/notes/deleted.md", recoveryKey: null },
        ],
      })),
      readDocument,
    })

    await restoreSavedSession(host)

    const ws = getWorkspace()
    expect(ws.tabs.map(tab => sessionPath(tab))).toEqual(["/notes/a.md"])
    expect(ws.activeId).toBe(ws.tabs[0].id)
    expect(sessionContentLoaded(ws.tabs[0])).toBe(true)
    expect(getContents(ws.tabs[0].id)).toBe("body of /notes/a.md")
    expect(host.resetTabDocument).toHaveBeenCalledWith(ws.tabs[0], "body of /notes/a.md")
  })
})
