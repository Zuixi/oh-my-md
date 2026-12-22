// @vitest-environment happy-dom
import { createElement } from "react"
import { act, render, waitFor } from "@testing-library/react"
import { describe, expect, it, vi } from "vitest"
import { defaultServices, type DesktopServices } from "../src/desktopServices"
import { createFileTreeActions, type FileTreeHost } from "../src/fileTreeActions"
import { emptyFileTree, setChildren, toggleExpand, type FileTreeModel, type TreeEntry } from "../src/fileTreeState"
import type { RecoveryWriter } from "../src/recoveryWriter"
import { createFileSession, markSaved, type EditorSession } from "../src/session"
import { useWorkspaceWatcher, type WorkspaceTreeActions } from "../src/useWorkspaceWatcher"
import type { RestoredFolderHandoff } from "../src/useAppWorkspaceRuntime"
import { createWorkspace, type Workspace } from "../src/workspace"
import { versionFor } from "./fakeDisk"

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

describe("useWorkspaceWatcher watchPaths deduplication", () => {
  it("does not rebuild OS watches when tabs array identity changes without changing watched paths", async () => {
    const watchPaths = vi.fn(async (_paths: string[]) => undefined)
    const allowWorkspaceDir = vi.fn(async (dir: string) => ({ kind: "granted" as const, folder: dir }))
    const listDir = vi.fn(async (_dir: string) => [] as TreeEntry[])
    const services: DesktopServices = {
      ...defaultServices,
      watchPaths,
      allowWorkspaceDir,
      listDir,
      listenWorkspaceChange: undefined,
    }
    const treeActions: WorkspaceTreeActions = {
      refreshTree: async () => {},
      clearTreeError: () => {},
      reportTreeError: () => {},
    }
    const commitTree = () => {}

    function Harness(props: {
      folder: string | null
      tabs: readonly EditorSession[]
      services?: DesktopServices
    }) {
      useWorkspaceWatcher({
        services: props.services ?? services,
        watchMs: 0,
        folder: props.folder,
        tabs: props.tabs,
        searchOpen: false,
        treeActions,
        commitTree,
        pollFileTabs: async () => {},
      })
      return null
    }

    const tab1 = createFileSession(1, "/notes/a.md", "v1", versionFor("/notes/a.md", "v1"))
    const { rerender } = render(createElement(Harness, { folder: "/notes", tabs: [tab1] }))

    await waitFor(() => expect(watchPaths).toHaveBeenCalledTimes(1))
    expect(watchPaths).toHaveBeenCalledWith(["/notes"])
    watchPaths.mockClear()

    // Simulate autosave: new tab session + new tabs array identity, same watched paths.
    const tab1Saved = markSaved(tab1, "/notes/a.md", "v2", versionFor("/notes/a.md", "v2"))
    rerender(createElement(Harness, { folder: "/notes", tabs: [tab1Saved] }))
    await act(async () => { await Promise.resolve() })
    expect(watchPaths).not.toHaveBeenCalled()

    // Adding a standalone file outside the folder updates the watch set.
    const solo = createFileSession(2, "/solo/out.md", "s1", versionFor("/solo/out.md", "s1"))
    rerender(createElement(Harness, { folder: "/notes", tabs: [tab1Saved, solo] }))
    await waitFor(() => expect(watchPaths).toHaveBeenCalledTimes(1))
    expect(watchPaths).toHaveBeenCalledWith(["/notes", "/solo/out.md"])
    watchPaths.mockClear()

    // Reordering tabs or saving the standalone file preserves the same sorted key -> no rebuild.
    const soloSaved = markSaved(solo, "/solo/out.md", "s2", versionFor("/solo/out.md", "s2"))
    rerender(createElement(Harness, { folder: "/notes", tabs: [soloSaved, tab1Saved] }))
    await act(async () => { await Promise.resolve() })
    expect(watchPaths).not.toHaveBeenCalled()
  })

  it("re-authorizes and re-lists the same folder when services changes, clearing cached auth and primed handoff", async () => {
    const allowA = vi.fn(async (dir: string) => ({ kind: "granted" as const, folder: dir }))
    const listA = vi.fn(async (_dir: string) => [{ name: "a.md", path: "/notes/a.md", is_dir: false }])
    const watchA = vi.fn(async (_paths: string[]) => undefined)
    const servicesA: DesktopServices = {
      ...defaultServices,
      allowWorkspaceDir: allowA,
      listDir: listA,
      watchPaths: watchA,
      listenWorkspaceChange: undefined,
    }

    const allowB = vi.fn(async (dir: string) => ({ kind: "granted" as const, folder: dir }))
    const listB = vi.fn(async (_dir: string) => [{ name: "b.md", path: "/notes/b.md", is_dir: false }])
    const watchB = vi.fn(async (_paths: string[]) => undefined)
    const servicesB: DesktopServices = {
      ...defaultServices,
      allowWorkspaceDir: allowB,
      listDir: listB,
      watchPaths: watchB,
      listenWorkspaceChange: undefined,
    }

    let primed: { folder: string; services?: DesktopServices } | null = {
      folder: "/notes",
      services: servicesA,
    }
    const handoff: RestoredFolderHandoff = {
      primeRestoredFolder: (folder, _entries, svc) => { primed = { folder, services: svc } },
      isPrimedFolder: (folder, svc) => Boolean(primed && primed.folder === folder && primed.services === svc),
      clearPrimedFolder: () => { primed = null },
    }
    const treeActions: WorkspaceTreeActions = {
      refreshTree: async () => {},
      clearTreeError: () => {},
      reportTreeError: () => {},
    }

    function Harness(props: { services: DesktopServices }) {
      useWorkspaceWatcher({
        services: props.services,
        watchMs: 0,
        folder: "/notes",
        tabs: [],
        searchOpen: false,
        treeActions,
        commitTree: () => {},
        restoredFolderHandoff: handoff,
        pollFileTabs: async () => {},
      })
      return null
    }

    const { rerender } = render(createElement(Harness, { services: servicesA }))
    await waitFor(() => expect(watchA).toHaveBeenCalledWith(["/notes"]))
    // Primed under servicesA: skipped duplicate allow/list on servicesA.
    expect(allowA).not.toHaveBeenCalled()
    expect(listA).not.toHaveBeenCalled()

    // Swapping services with the SAME folder must clear cached auth & primed folder
    // and authorize + list against servicesB.
    rerender(createElement(Harness, { services: servicesB }))
    await waitFor(() => expect(listB).toHaveBeenCalledWith("/notes"))
    expect(allowB).toHaveBeenCalledWith("/notes")
    expect(watchB).toHaveBeenCalledWith(["/notes"])
    expect(primed).toBeNull()
  })
})

describe("useWorkspaceWatcher folder authorization outcome", () => {
  it("fails closed when allowWorkspaceDir answers notPromotable", async () => {
    const allowWorkspaceDir = vi.fn(async () => ({ kind: "notPromotable" as const }))
    const listDir = vi.fn(async (_dir: string) => [] as TreeEntry[])
    const watchPaths = vi.fn(async (_paths: string[]) => undefined)
    const reportTreeError = vi.fn()
    const services: DesktopServices = {
      ...defaultServices,
      allowWorkspaceDir,
      listDir,
      watchPaths,
      listenWorkspaceChange: undefined,
    }
    const treeActions: WorkspaceTreeActions = {
      refreshTree: async () => {},
      clearTreeError: () => {},
      reportTreeError,
    }

    function Harness() {
      useWorkspaceWatcher({
        services,
        watchMs: 0,
        folder: "/notes",
        tabs: [],
        searchOpen: false,
        treeActions,
        commitTree: () => {},
        pollFileTabs: async () => {},
      })
      return null
    }

    render(createElement(Harness))
    await waitFor(() => expect(reportTreeError).toHaveBeenCalledWith("/notes", expect.any(Error)))
    expect(listDir).not.toHaveBeenCalled()
    expect(watchPaths).not.toHaveBeenCalledWith(["/notes"])
  })

  it("retries a rejected folder authorization on the next workspace change and succeeds", async () => {
    let deny = true
    const allowWorkspaceDir = vi.fn(async (dir: string) => {
      if (deny) throw new Error("directory not authorized")
      return { kind: "granted" as const, folder: dir }
    })
    const listDir = vi.fn(async (_dir: string) => [] as TreeEntry[])
    const reportTreeError = vi.fn()
    let changeHandler: ((paths: string[]) => void) | undefined
    const services: DesktopServices = {
      ...defaultServices,
      allowWorkspaceDir,
      listDir,
      listenWorkspaceChange: next => {
        changeHandler = next
        return () => { changeHandler = undefined }
      },
    }
    const treeActions: WorkspaceTreeActions = {
      refreshTree: async list => { await list("/notes") },
      clearTreeError: () => {},
      reportTreeError,
    }

    function Harness() {
      useWorkspaceWatcher({
        services,
        watchMs: 0,
        folder: "/notes",
        tabs: [],
        searchOpen: false,
        treeActions,
        commitTree: () => {},
        pollFileTabs: async () => {},
      })
      return null
    }

    render(createElement(Harness))
    await waitFor(() => expect(reportTreeError).toHaveBeenCalledWith("/notes", expect.any(Error)))
    expect(listDir).not.toHaveBeenCalled()

    deny = false
    await act(async () => { changeHandler!(["/notes/a.md"]) })
    await waitFor(() => expect(listDir).toHaveBeenCalledWith("/notes"))
    expect(allowWorkspaceDir.mock.calls.length).toBeGreaterThanOrEqual(2)
  })
})

function makeTreeActionsHarness(initialFolder = "/notes") {
  let model: FileTreeModel = emptyFileTree()
  let workspace: Workspace = { ...createWorkspace(), folder: initialFolder }
  let mounted = true
  const commitTree = vi.fn((next: FileTreeModel) => { model = next })
  const listDir = vi.fn<(path: string) => Promise<TreeEntry[]>>(async () => [])
  const services: DesktopServices = {
    ...defaultServices,
    listDir,
  }
  const host: FileTreeHost = {
    services,
    getTreeModel: () => model,
    commitTree,
    getWorkspace: () => workspace,
    commitWorkspace: next => { workspace = next },
    getContents: () => "",
    flushMaterializer: () => {},
    isOpenInFlight: () => false,
    invalidateOpen: () => {},
    closeTab: () => true,
    recoveryWriter: { forget: async () => {}, clearDedup: () => {}, persistNow: async () => true } as unknown as RecoveryWriter,
    notifySuccess: () => {},
    reportError: () => {},
    reportUserError: () => {},
    t: key => key,
    confirmDiscard: () => true,
    confirmClose: () => true,
    confirmDelete: () => true,
    isMounted: () => mounted,
    setPendingFocus: () => {},
    openPath: async () => {},
    treeErrorSignatures: new Map(),
    treePollInFlight: { current: false },
    pendingListDirs: new Set(),
  }
  return {
    actions: createFileTreeActions(host),
    commitTree,
    listDir,
    getModel: () => model,
    setModel: (next: FileTreeModel) => { model = next },
    setWorkspace: (next: Workspace) => { workspace = next },
    setMounted: (next: boolean) => { mounted = next },
  }
}

describe("fileTreeActions refreshTree & expandToPath", () => {
  it("refreshes root and expanded directories concurrently with bounded concurrency and ignores stale folder results", async () => {
    const fx = makeTreeActionsHarness("/notes")
    const dirs = Array.from({ length: 8 }, (_, i) => `/notes/dir-${i}`)
    let seeded = setChildren(emptyFileTree(), "/notes", dirs.map(path => ({
      name: path.split("/").pop()!, path, is_dir: true,
    })))
    for (const dir of dirs) {
      seeded = toggleExpand(seeded, dir)
      seeded = setChildren(seeded, dir, [])
    }
    // Collapse dir-7 while keeping its cached children: refreshTree must skip it.
    seeded = toggleExpand(seeded, "/notes/dir-7")
    fx.setModel(seeded)

    let inFlight = 0
    let maxInFlight = 0
    const listed: string[] = []
    const rootGate = deferred<TreeEntry[]>()
    const listMock = vi.fn(async (path: string): Promise<TreeEntry[]> => {
      listed.push(path)
      inFlight += 1
      maxInFlight = Math.max(maxInFlight, inFlight)
      try {
        if (path === "/notes") return await rootGate.promise
        await new Promise(resolve => setTimeout(resolve, 10))
        return [{ name: "updated.md", path: `${path}/updated.md`, is_dir: false }]
      } finally {
        inFlight -= 1
      }
    })

    const refreshing = fx.actions.refreshTree(listMock)
    await vi.waitFor(() => expect(maxInFlight).toBeGreaterThan(1))
    expect(maxInFlight).toBeLessThanOrEqual(6)

    rootGate.resolve(seeded.childrenByPath["/notes"]! as TreeEntry[])
    await refreshing

    expect(listed).not.toContain("/notes/dir-7")
    expect(fx.getModel().childrenByPath["/notes/dir-0"]).toEqual([
      { name: "updated.md", path: "/notes/dir-0/updated.md", is_dir: false },
    ])

    // Stale workspace folder switch mid-refresh must not commit stale children.
    fx.commitTree.mockClear()
    const staleGate = deferred<TreeEntry[]>()
    const secondRefresh = fx.actions.refreshTree(async () => staleGate.promise)
    fx.setWorkspace({ ...createWorkspace(), folder: "/other" })
    staleGate.resolve([{ name: "stale.md", path: "/notes/stale.md", is_dir: false }])
    await secondRefresh
    expect(fx.commitTree).not.toHaveBeenCalled()
  })

  it("batches expandToPath commits instead of committing twice per ancestor", async () => {
    const fx = makeTreeActionsHarness("/notes")
    const gates = new Map<string, ReturnType<typeof deferred<TreeEntry[]>>>()
    fx.listDir.mockImplementation(dir => {
      const gate = deferred<TreeEntry[]>()
      gates.set(dir, gate)
      return gate.promise
    })

    const expanding = fx.actions.expandToPath("/notes/a/b/c/d/note.md")
    // Expansion happens in a single commit and all 4 ancestor listings start concurrently.
    expect(fx.commitTree).toHaveBeenCalledTimes(1)
    expect(gates.size).toBe(4)

    for (const [dir, gate] of gates) {
      gate.resolve([{ name: "child", path: `${dir}/child`, is_dir: false }])
    }
    await expanding

    // Total commits = 2 (one expand batch + one children batch), not 2 * depth = 8.
    expect(fx.commitTree).toHaveBeenCalledTimes(2)
    expect(fx.getModel().expanded.has("/notes/a/b/c/d")).toBe(true)
    expect(fx.getModel().childrenByPath["/notes/a/b/c/d"]).toHaveLength(1)
  })

  it("does not repopulate children for a directory collapsed while refreshTree is in flight", async () => {
    const fx = makeTreeActionsHarness("/notes")
    let seeded = setChildren(emptyFileTree(), "/notes", [
      { name: "sub", path: "/notes/sub", is_dir: true },
    ])
    seeded = toggleExpand(seeded, "/notes/sub")
    seeded = setChildren(seeded, "/notes/sub", [
      { name: "old.md", path: "/notes/sub/old.md", is_dir: false },
    ])
    fx.setModel(seeded)

    const subGate = deferred<TreeEntry[]>()
    const refreshing = fx.actions.refreshTree(async path => {
      if (path === "/notes/sub") return subGate.promise
      return seeded.childrenByPath["/notes"]! as TreeEntry[]
    })

    // Collapse /notes/sub and clear its cached children while its listing is still pending.
    const collapsed = toggleExpand(fx.getModel(), "/notes/sub")
    const { ["/notes/sub"]: _dropped, ...remainingChildren } = collapsed.childrenByPath
    fx.setModel({ ...collapsed, childrenByPath: remainingChildren })
    fx.commitTree.mockClear()

    subGate.resolve([{ name: "zombie.md", path: "/notes/sub/zombie.md", is_dir: false }])
    await refreshing

    expect(fx.getModel().expanded.has("/notes/sub")).toBe(false)
    expect(fx.getModel().childrenByPath["/notes/sub"]).toBeUndefined()
    expect(fx.commitTree).not.toHaveBeenCalled()
  })
})
