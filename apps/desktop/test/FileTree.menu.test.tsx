import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"
import type { EditorView } from "@codemirror/view"
import type { CreateEditorOptions } from "../src/Editor"
import { FileTree } from "../src/FileTree"
import { createFileSession, recoveryKey } from "../src/session"
import { createAppHarness, expectPathShown, resetMountedApps } from "./appHarness"

vi.mock("@omd/engine", async importOriginal => {
  const actual = await importOriginal<typeof import("@omd/engine")>()
  return {
    ...actual,
    exportHtml: () => "<!doctype html><html>exported</html>",
    exportRichHtml: async () => "<!doctype html><html>exported</html>",
    collectOutline: () => [],
    getPendingOrderedListNormalization: vi.fn(() => null),
    acceptOrderedListNormalization: vi.fn(() => ({
      kind: "accepted" as const,
      transaction: {},
    })),
    rejectOrderedListNormalization: vi.fn(() => ({
      kind: "reverted" as const,
      transaction: {},
      restoredMarkers: 1,
      skippedMarkers: 0,
    })),
  }
})

const { editor } = vi.hoisted(() => ({
  editor: {
    create: vi.fn(),
    reset: vi.fn(),
  },
}))

vi.mock("../src/Editor", async importOriginal => {
  const actual = await importOriginal<typeof import("../src/Editor")>()
  return {
    ...actual,
    createEditor: (parent: HTMLElement, options: CreateEditorOptions) =>
      editor.create(parent, options),
    resetEditorDocument: (view: EditorView, options: CreateEditorOptions) =>
      editor.reset(view, options),
  }
})

function makeAppHarness() {
  return createAppHarness(editor)
}

afterEach(() => {
  vi.restoreAllMocks()
  resetMountedApps()
})

async function openTreeMenu(label: string): Promise<void> {
  const sidebar = document.getElementById("primary-sidebar")
  if (!sidebar) throw new Error("primary sidebar is not mounted")
  fireEvent.contextMenu(within(sidebar).getByRole("treeitem", { name: label }))
  await waitFor(() => expect(screen.getByRole("menu")).toBeTruthy())
}

describe("FileTree sidebar menu", () => {
  it("creates a new markdown file in the clicked file's parent, opens and focuses it, and refreshes the listing", async () => {
    const harness = makeAppHarness()
    let entries = [
      { name: "doc.md", path: "/notes/doc.md", is_dir: false },
      { name: "untitled.md", path: "/notes/untitled.md", is_dir: false },
    ]
    harness.services.listDir = vi.fn(async () => entries)
    vi.mocked(harness.services.createMarkdown).mockImplementation(async (dir, name) => {
      entries = [...entries, { name, path: `${dir}/${name}`, is_dir: false }]
      harness.seedFile(`${dir}/${name}`, "")
      return `${dir}/${name}`
    })

    harness.renderApp()
    await harness.openIntoActive("/notes/doc.md", "saved")
    await waitFor(() => expect(screen.getByText("untitled.md")).toBeTruthy())
    const editorsBefore = new Set(harness.allEditors())

    await openTreeMenu("doc.md")
    fireEvent.click(screen.getByRole("menuitem", { name: "New File" }))
    const input = screen.getByRole<HTMLInputElement>("textbox", { name: "New file name" })
    // The placeholder appears immediately; the listing-based suggestion
    // replaces it asynchronously and must win while the draft is untouched.
    await waitFor(() => expect(input.value).toBe("untitled-2.md"))
    fireEvent.keyDown(input, { key: "Enter" })

    await waitFor(() => {
      expect(harness.services.createMarkdown).toHaveBeenCalledWith("/notes", "untitled-2.md")
      expect(screen.getByText("untitled-2.md", { selector: ".filetree-name" })).toBeTruthy()
    })
    const createdRow = screen.getByText("untitled-2.md", { selector: ".filetree-name" }).closest("button")
    expect(createdRow?.className).toContain("is-selected")
    expect(harness.services.notifySuccess).toHaveBeenCalledWith("Created untitled-2.md")
    expect(vi.mocked(harness.services.listDir).mock.calls.slice(-1)[0]?.[0]).toBe("/notes")
    await waitFor(() => expectPathShown("/notes/untitled-2.md"))
    const added = harness.allEditors().filter(handle => !editorsBefore.has(handle))
    expect(added).toHaveLength(1)
    expect(added[0].view.focus).toHaveBeenCalled()
  })

  it("Windows 原生根目录新建文件：刷新原生目录、选中新行并在新标签打开", async () => {
    const harness = makeAppHarness()
    const rootPath = "C:\\notes"
    let entries = [
      { name: "doc.md", path: "C:\\notes\\doc.md", is_dir: false },
      { name: "untitled.md", path: "C:\\notes\\untitled.md", is_dir: false },
    ]
    harness.services.pickFolder = vi.fn(async () => rootPath)
    harness.services.listDir = vi.fn(async path => (path === rootPath ? entries : []))
    vi.mocked(harness.services.createMarkdown).mockImplementation(async (dir, name) => {
      const path = `${dir}\\${name}`
      entries = [...entries, { name, path, is_dir: false }]
      harness.seedFile(path, "")
      return path
    })

    harness.renderApp()
    fireEvent.keyDown(window, { key: "p", metaKey: true, shiftKey: true })
    fireEvent.change(screen.getByPlaceholderText("Run a command…"), { target: { value: "Open folder" } })
    fireEvent.keyDown(screen.getByPlaceholderText("Run a command…"), { key: "Enter" })
    await waitFor(() => expect(screen.getByText("doc.md", { selector: ".filetree-name" })).toBeTruthy())
    await harness.openIntoActive("C:\\notes\\doc.md", "saved")
    const editorsBefore = new Set(harness.allEditors())

    await openTreeMenu("doc.md")
    fireEvent.click(screen.getByRole("menuitem", { name: "New File" }))
    const input = screen.getByRole<HTMLInputElement>("textbox", { name: "New file name" })
    await waitFor(() => expect(input.value).toBe("untitled-2.md"))
    fireEvent.keyDown(input, { key: "Enter" })

    await waitFor(() => {
      expect(harness.services.createMarkdown).toHaveBeenCalledWith(rootPath, "untitled-2.md")
      expect(screen.getByText("untitled-2.md", { selector: ".filetree-name" })).toBeTruthy()
    })
    const createdRow = screen.getByText("untitled-2.md", { selector: ".filetree-name" }).closest("button")
    expect(createdRow?.className).toContain("is-selected")
    expect(harness.services.notifySuccess).toHaveBeenCalledWith("Created untitled-2.md")
    expect(vi.mocked(harness.services.listDir).mock.calls.slice(-1)[0]?.[0]).toBe(rootPath)
    await waitFor(() => expectPathShown("C:\\notes\\untitled-2.md"))
    const added = harness.allEditors().filter(handle => !editorsBefore.has(handle))
    expect(added).toHaveLength(1)
    expect(added[0].view.focus).toHaveBeenCalled()
  })

  it("creates a new folder in the clicked directory and refreshes the listing", async () => {
    const harness = makeAppHarness()
    const childEntries: Record<string, Array<{ name: string; path: string; is_dir: boolean }>> = {
      "/notes": [{ name: "drafts", path: "/notes/drafts", is_dir: true }],
      "/notes/drafts": [],
    }
    harness.services.listDir = vi.fn(async path => childEntries[path] ?? [])
    vi.mocked(harness.services.createDir).mockImplementation(async (dir: string, name: string) => {
      childEntries[dir] = [...(childEntries[dir] ?? []), { name, path: `${dir}/${name}`, is_dir: true }]
      childEntries[`${dir}/${name}`] = []
      return `${dir}/${name}`
    })

    harness.renderApp()
    await harness.openIntoActive("/notes/doc.md", "saved")
    await waitFor(() => expect(screen.getByText("drafts")).toBeTruthy())

    await openTreeMenu("drafts")
    fireEvent.click(screen.getByRole("menuitem", { name: "New Folder" }))
    const input = screen.getByRole<HTMLInputElement>("textbox", { name: "New folder name" })
    expect(input.value).toBe("untitled-folder")
    fireEvent.change(input, { target: { value: "ideas" } })
    fireEvent.keyDown(input, { key: "Enter" })

    await waitFor(() => {
      expect(harness.services.createDir).toHaveBeenCalledWith("/notes/drafts", "ideas")
    })
    expect(harness.services.notifySuccess).toHaveBeenCalledWith("Created ideas")
    expect(vi.mocked(harness.services.listDir).mock.calls.slice(-1)[0]?.[0]).toBe("/notes/drafts")
  })

  it("renames an open markdown file without rereading it and refreshes the listing", async () => {
    const harness = makeAppHarness()
    let entries = [{ name: "doc.md", path: "/notes/doc.md", is_dir: false }]
    harness.services.listDir = vi.fn(async () => entries)
    vi.mocked(harness.services.renamePath).mockImplementation(async (_from: string, toName: string) => {
      entries = [{ name: toName, path: `/notes/${toName}`, is_dir: false }]
      return `/notes/${toName}`
    })

    harness.renderApp()
    await harness.openIntoActive("/notes/doc.md", "saved")
    expect(harness.services.readDocument).toHaveBeenCalledTimes(1)

    await openTreeMenu("doc.md")
    fireEvent.click(screen.getByRole("menuitem", { name: "Rename" }))
    const input = screen.getByRole("textbox", { name: "Rename" })
    fireEvent.change(input, { target: { value: "renamed" } })
    fireEvent.keyDown(input, { key: "Enter" })

    await waitFor(() => {
      expect(harness.services.renamePath).toHaveBeenCalledWith("/notes/doc.md", "renamed.md")
      expectPathShown("/notes/renamed.md")
    })
    expect(harness.services.readDocument).toHaveBeenCalledTimes(1)
    expect(vi.mocked(harness.services.listDir).mock.calls.slice(-1)[0]?.[0]).toBe("/notes")
  })

  it("校验失败保留输入，原名称不调用原生重命名", async () => {
    const harness = makeAppHarness()
    harness.services.listDir = vi.fn(async () => [
      { name: "doc.md", path: "/notes/doc.md", is_dir: false },
    ])
    harness.renderApp()
    await harness.openIntoActive("/notes/doc.md", "saved")
    await openTreeMenu("doc.md")
    fireEvent.click(screen.getByRole("menuitem", { name: "Rename" }))
    const input = screen.getByRole<HTMLInputElement>("textbox", { name: "Rename" })
    fireEvent.change(input, { target: { value: "../bad" } })
    fireEvent.keyDown(input, { key: "Enter" })
    await waitFor(() => expect(input.getAttribute("aria-invalid")).toBe("true"))
    expect(input.value).toBe("../bad")
    expect(harness.services.renamePath).not.toHaveBeenCalled()
    fireEvent.change(input, { target: { value: "doc" } })
    fireEvent.keyDown(input, { key: "Enter" })
    await waitFor(() => expect(screen.queryByRole("textbox", { name: "Rename" })).toBeNull())
    expect(harness.services.renamePath).not.toHaveBeenCalled()
    expect(harness.services.notifySuccess).not.toHaveBeenCalled()
  })

  it("原生失败在原地提示，不重复 toast；修改后可重试", async () => {
    const harness = makeAppHarness()
    let entries = [{ name: "doc.md", path: "/notes/doc.md", is_dir: false }]
    harness.services.listDir = vi.fn(async () => entries)
    vi.mocked(harness.services.renamePath)
      .mockRejectedValueOnce(new Error("path already exists"))
      .mockImplementationOnce(async (_path, name) => {
        entries = [{ name, path: `/notes/${name}`, is_dir: false }]
        return `/notes/${name}`
      })
    harness.renderApp()
    await harness.openIntoActive("/notes/doc.md", "saved")
    await openTreeMenu("doc.md")
    fireEvent.click(screen.getByRole("menuitem", { name: "Rename" }))
    const input = screen.getByRole<HTMLInputElement>("textbox", { name: "Rename" })
    fireEvent.change(input, { target: { value: "taken" } })
    fireEvent.keyDown(input, { key: "Enter" })
    await waitFor(() => expect(input.getAttribute("aria-invalid")).toBe("true"))
    expect(input.value).toBe("taken")
    expect(screen.getByText(/path already exists/)).toBeTruthy()
    expect(harness.services.reportError).not.toHaveBeenCalled()
    fireEvent.change(input, { target: { value: "available" } })
    fireEvent.keyDown(input, { key: "Enter" })
    await waitFor(() => expectPathShown("/notes/available.md"))
    expect(harness.services.renamePath).toHaveBeenCalledTimes(2)
  })

  it("提交中切换其他文件，原生失败仍通过 toast 报告", async () => {
    const harness = makeAppHarness()
    harness.services.listDir = vi.fn(async () => [
      { name: "doc.md", path: "/notes/doc.md", is_dir: false },
      { name: "other.md", path: "/notes/other.md", is_dir: false },
    ])
    harness.seedFile("/notes/other.md", "other")
    let reject!: (error: Error) => void
    vi.mocked(harness.services.renamePath).mockImplementation(
      () => new Promise((_resolve, fail) => { reject = fail }),
    )
    harness.renderApp()
    await harness.openIntoActive("/notes/doc.md", "saved")
    await openTreeMenu("doc.md")
    fireEvent.click(screen.getByRole("menuitem", { name: "Rename" }))
    fireEvent.change(screen.getByRole("textbox", { name: "Rename" }), { target: { value: "taken.md" } })
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Rename" }), { key: "Enter" })
    fireEvent.click(screen.getByRole("treeitem", { name: "other.md" }))
    expect(screen.queryByRole("textbox", { name: "Rename" })).toBeNull()
    await act(async () => { reject(new Error("path already exists")) })
    await waitFor(() => expect(harness.services.reportError)
      .toHaveBeenCalledWith(expect.stringContaining("path already exists")))
  })

  it("重命名成功后刷新失败，不保留可重试输入或旧文件名", async () => {
    const harness = makeAppHarness()
    let renamed = false
    harness.services.listDir = vi.fn(async () => {
      if (renamed) throw new Error("listing unavailable")
      return [{ name: "doc.md", path: "/notes/doc.md", is_dir: false }]
    })
    vi.mocked(harness.services.renamePath).mockImplementation(async () => {
      renamed = true
      return "/notes/renamed.md"
    })
    harness.renderApp()
    await harness.openIntoActive("/notes/doc.md", "saved")
    await openTreeMenu("doc.md")
    fireEvent.click(screen.getByRole("menuitem", { name: "Rename" }))
    const input = screen.getByRole("textbox", { name: "Rename" })
    fireEvent.change(input, { target: { value: "renamed" } })
    fireEvent.keyDown(input, { key: "Enter" })
    await waitFor(() => expectPathShown("/notes/renamed.md"))
    await waitFor(() => expect(screen.queryByRole("textbox", { name: "Rename" })).toBeNull())
    expect(screen.getByText("renamed.md", { selector: ".filetree-name" })).toBeTruthy()
    expect(harness.services.renamePath).toHaveBeenCalledTimes(1)
    expect(harness.services.notifySuccess).toHaveBeenCalledWith("Renamed to renamed.md")
    expect(harness.services.reportError).toHaveBeenCalledWith(expect.stringContaining("listing unavailable"))
  })

  it("Windows 目录重命名迁移反斜杠子标签并保留最新脏内容", async () => {
    const harness = makeAppHarness()
    const from = "C:\\notes\\drafts"
    const to = "C:\\notes\\ideas"
    let renamed = false
    harness.services.pickFolder = vi.fn(async () => "C:/notes")
    harness.services.listDir = vi.fn(async path => {
      if (path === "C:/notes") {
        return [{ name: renamed ? "ideas" : "drafts", path: renamed ? to : from, is_dir: true }]
      }
      return [{ name: "doc.md", path: `${renamed ? to : from}\\doc.md`, is_dir: false }]
    })
    vi.mocked(harness.services.renamePath).mockImplementation(async () => {
      renamed = true
      return to
    })
    harness.renderApp({ docMaterializeMs: 250 })
    fireEvent.keyDown(window, { key: "p", metaKey: true, shiftKey: true })
    fireEvent.change(screen.getByPlaceholderText("Run a command…"), { target: { value: "Open folder" } })
    fireEvent.keyDown(screen.getByPlaceholderText("Run a command…"), { key: "Enter" })
    await waitFor(() => expect(screen.getByText("drafts")).toBeTruthy())
    fireEvent.click(screen.getByRole("treeitem", { name: "drafts" }))
    await waitFor(() => expect(screen.getByText("doc.md", { selector: ".filetree-name" })).toBeTruthy())
    await harness.openIntoActive(`${from}\\doc.md`, "saved")
    const handle = harness.editorForTab(1)
    handle.emit({ doc: "latest edit", docChanged: true, pendingNormalization: null })
    const resets = editor.reset.mock.calls.length
    await openTreeMenu("drafts")
    fireEvent.click(screen.getByRole("menuitem", { name: "Rename" }))
    const input = screen.getByRole("textbox", { name: "Rename" })
    fireEvent.change(input, { target: { value: "ideas" } })
    fireEvent.keyDown(input, { key: "Enter" })
    await waitFor(() => expectPathShown(`${to}\\doc.md`, { dirty: true }))
    expect(harness.services.renamePath).toHaveBeenCalledWith(from, "ideas")
    expect(harness.services.allowDocumentAssets).toHaveBeenCalledWith(`${to}\\doc.md`)
    expect(editor.reset.mock.calls.length).toBe(resets)
    expect(harness.editorForTab(1)).toBe(handle)
    await waitFor(() => expect(harness.services.writeRecovery).toHaveBeenCalledWith(
      recoveryKey(createFileSession(1, `${to}\\doc.md`, "saved", {
        resolvedPath: `${to}\\doc.md`, fingerprint: "v1:aa",
      })),
      `${to}\\doc.md`, "latest edit",
    ))
    expect(screen.getByText("doc.md", { selector: ".filetree-name" })).toBeTruthy()
  })

  it("成功后图片授权失败单独提示，不把已完成的重命名留作重试", async () => {
    const harness = makeAppHarness()
    let rootEntries = [{ name: "drafts", path: "/notes/drafts", is_dir: true }]
    const childEntries = () => [{ name: "doc.md", path: `${rootEntries[0]!.path}/doc.md`, is_dir: false }]
    harness.services.pickFolder = vi.fn(async () => "/notes")
    harness.services.listDir = vi.fn(async (dir: string) =>
      dir === "/notes" ? rootEntries : childEntries(),
    )
    vi.mocked(harness.services.renamePath).mockImplementation(async () => {
      rootEntries = [{ name: "ideas", path: "/notes/ideas", is_dir: true }]
      return "/notes/ideas"
    })
    harness.renderApp()
    fireEvent.keyDown(window, { key: "p", metaKey: true, shiftKey: true })
    fireEvent.change(screen.getByPlaceholderText("Run a command…"), { target: { value: "Open folder" } })
    fireEvent.keyDown(screen.getByPlaceholderText("Run a command…"), { key: "Enter" })
    await waitFor(() => expect(screen.getByText("drafts")).toBeTruthy())
    await harness.openIntoActive("/notes/drafts/doc.md", "saved")
    vi.mocked(harness.services.allowDocumentAssets).mockRejectedValue(new Error("asset permission denied"))
    await openTreeMenu("drafts")
    fireEvent.click(screen.getByRole("menuitem", { name: "Rename" }))
    const input = screen.getByRole("textbox", { name: "Rename" })
    fireEvent.change(input, { target: { value: "ideas" } })
    fireEvent.keyDown(input, { key: "Enter" })
    await waitFor(() => expectPathShown("/notes/ideas/doc.md"))
    await waitFor(() => expect(screen.queryByRole("textbox", { name: "Rename" })).toBeNull())
    await waitFor(() =>
      expect(harness.services.reportError).toHaveBeenCalledWith(
        "Renamed, but application synchronization failed: asset permission denied",
      ),
    )
    expect(harness.services.renamePath).toHaveBeenCalledTimes(1)
  })

  it("deletes a file after confirmation and refreshes the listing", async () => {
    const harness = makeAppHarness()
    let entries = [
      { name: "doc.md", path: "/notes/doc.md", is_dir: false },
      { name: "other.md", path: "/notes/other.md", is_dir: false },
    ]
    harness.services.listDir = vi.fn(async () => entries)
    vi.mocked(harness.services.deletePath).mockImplementation(async (path: string) => {
      entries = entries.filter(entry => entry.path !== path)
    })

    harness.renderApp()
    await harness.openIntoActive("/notes/doc.md", "saved")
    await waitFor(() => expect(screen.getByText("other.md")).toBeTruthy())

    await openTreeMenu("other.md")
    fireEvent.click(screen.getByRole("menuitem", { name: "Delete" }))

    expect(harness.services.confirmDelete).toHaveBeenCalledWith("/notes/other.md")
    await waitFor(() => {
      expect(harness.services.deletePath).toHaveBeenCalledWith("/notes/other.md")
      expect(screen.queryByText("other.md")).toBeNull()
    })
    expect(vi.mocked(harness.services.listDir).mock.calls.slice(-1)[0]?.[0]).toBe("/notes")
  })

  it("confirms before deleting a dirty open file and replaces the last tab", async () => {
    const harness = makeAppHarness()
    let entries = [{ name: "doc.md", path: "/notes/doc.md", is_dir: false }]
    harness.services.listDir = vi.fn(async () => entries)
    vi.mocked(harness.services.deletePath).mockImplementation(async path => {
      entries = entries.filter(entry => entry.path !== path)
    })

    harness.renderApp()
    await harness.openIntoActive("/notes/doc.md", "saved")
    harness.editorForTab(1).emit({ doc: "dirty", docChanged: true, pendingNormalization: null })

    await openTreeMenu("doc.md")
    fireEvent.click(screen.getByRole("menuitem", { name: "Delete" }))

    expect(harness.services.confirmClose).toHaveBeenCalledOnce()
    expect(harness.services.confirmDelete).toHaveBeenCalledWith("/notes/doc.md")
    await waitFor(() => expectPathShown("unnamed"))
    expect(screen.queryByText("doc.md")).toBeNull()
  })

  it("sees edits made inside the materialization window when dirty-checking a delete", async () => {
    // Spec 05a 回归护栏：docsRef 滞后 250ms（物化节奏），删除前的脏检查必须先 flush，
    // 否则窗口内的编辑被判定为"未修改"→ 跳过确认 → 删文件丢内容。
    const harness = makeAppHarness()
    const entries = [{ name: "doc.md", path: "/notes/doc.md", is_dir: false }]
    harness.services.listDir = vi.fn(async () => entries)
    // confirmClose 返回 false：只要脏检查看到编辑，删除就应被拦下。
    vi.mocked(harness.services.confirmClose).mockReturnValue(false)

    harness.renderApp({ docMaterializeMs: 250 })
    await harness.openIntoActive("/notes/doc.md", "saved")
    harness.editorForTab(1).emit({ doc: "edited just now", docChanged: true, pendingNormalization: null })

    await openTreeMenu("doc.md")
    fireEvent.click(screen.getByRole("menuitem", { name: "Delete" }))

    expect(harness.services.confirmClose).toHaveBeenCalledOnce()
    expect(harness.services.deletePath).not.toHaveBeenCalled()
  })

  it("abandons an in-flight open when the file is deleted before the open lands", async () => {
    // 新建→立刻删除的竞态：openPath 停在 allowDocumentAssets 时删除完成，
    // 放行后 openPath 必须自检作废登记并放弃 —— 不加 tab、不报错。
    const harness = makeAppHarness()
    let entries = [
      { name: "doc.md", path: "/notes/doc.md", is_dir: false },
      { name: "untitled.md", path: "/notes/untitled.md", is_dir: false },
    ]
    harness.services.listDir = vi.fn(async () => entries)
    vi.mocked(harness.services.createMarkdown).mockImplementation(async (dir, name) => {
      entries = [...entries, { name, path: `${dir}/${name}`, is_dir: false }]
      harness.seedFile(`${dir}/${name}`, "")
      return `${dir}/${name}`
    })
    vi.mocked(harness.services.deletePath).mockImplementation(async path => {
      entries = entries.filter(entry => entry.path !== path)
    })

    harness.renderApp()
    await harness.openIntoActive("/notes/doc.md", "saved")
    let releaseRead!: () => void
    const readHeld = new Promise<void>(resolve => { releaseRead = resolve })
    const origReadImpl = vi.mocked(harness.services.readDocument).getMockImplementation()!
    vi.mocked(harness.services.readDocument).mockImplementation(async path => {
      if (path === "/notes/untitled-2.md") await readHeld
      return origReadImpl(path)
    })

    await openTreeMenu("doc.md")
    fireEvent.click(screen.getByRole("menuitem", { name: "New File" }))
    const input = screen.getByRole<HTMLInputElement>("textbox", { name: "New file name" })
    await waitFor(() => expect(input.value).toBe("untitled-2.md"))
    fireEvent.keyDown(input, { key: "Enter" })
    await waitFor(() => expect(screen.getByText("untitled-2.md", { selector: ".filetree-name" })).toBeTruthy())

    await openTreeMenu("untitled-2.md")
    fireEvent.click(screen.getByRole("menuitem", { name: "Delete" }))
    await waitFor(() => expect(harness.services.deletePath).toHaveBeenCalledWith("/notes/untitled-2.md"))
    await waitFor(() => expect(screen.queryByText("untitled-2.md")).toBeNull())

    await act(async () => {
      releaseRead()
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
    })
    expectPathShown("/notes/doc.md")
    expect(screen.queryByText("untitled-2.md")).toBeNull()
    expect(vi.mocked(harness.services.reportError)).not.toHaveBeenCalled()
  })

  it("closes a tab that lands inside the delete await window", async () => {
    // 竞态的另一侧：tab 在 await deletePath 让出的窗口内才落地，删除完成后的
    // 重查必须把它关掉（旧实现在 confirm 前快照 openTab，会漏掉）。
    const harness = makeAppHarness()
    let entries = [
      { name: "doc.md", path: "/notes/doc.md", is_dir: false },
      { name: "untitled.md", path: "/notes/untitled.md", is_dir: false },
    ]
    harness.services.listDir = vi.fn(async () => entries)
    vi.mocked(harness.services.createMarkdown).mockImplementation(async (dir, name) => {
      entries = [...entries, { name, path: `${dir}/${name}`, is_dir: false }]
      harness.seedFile(`${dir}/${name}`, "")
      return `${dir}/${name}`
    })
    let releaseRead!: () => void
    const readHeld = new Promise<void>(resolve => { releaseRead = resolve })
    let releaseDelete!: () => void
    const deleteHeld = new Promise<void>(resolve => { releaseDelete = resolve })
    vi.mocked(harness.services.deletePath).mockImplementation(async path => {
      await deleteHeld
      entries = entries.filter(entry => entry.path !== path)
    })

    harness.renderApp()
    await harness.openIntoActive("/notes/doc.md", "saved")
    const origReadImpl = vi.mocked(harness.services.readDocument).getMockImplementation()!
    vi.mocked(harness.services.readDocument).mockImplementation(async path => {
      if (path === "/notes/untitled-2.md") await readHeld
      return origReadImpl(path)
    })

    await openTreeMenu("doc.md")
    fireEvent.click(screen.getByRole("menuitem", { name: "New File" }))
    const input = screen.getByRole<HTMLInputElement>("textbox", { name: "New file name" })
    await waitFor(() => expect(input.value).toBe("untitled-2.md"))
    fireEvent.keyDown(input, { key: "Enter" })
    await waitFor(() => expect(screen.getByText("untitled-2.md", { selector: ".filetree-name" })).toBeTruthy())

    // Delete begins (parked on deleteHeld), then the in-flight open lands inside the window.
    await openTreeMenu("untitled-2.md")
    fireEvent.click(screen.getByRole("menuitem", { name: "Delete" }))
    await waitFor(() => expect(harness.services.deletePath).toHaveBeenCalledWith("/notes/untitled-2.md"))
    releaseRead()
    await waitFor(() => expectPathShown("/notes/untitled-2.md"))

    releaseDelete()
    await waitFor(() => expect(screen.queryByText("untitled-2.md", { selector: ".filetree-name" })).toBeNull())
    expectPathShown("/notes/doc.md")
    expect(vi.mocked(harness.services.reportError)).not.toHaveBeenCalled()
  })

  it("opens a re-created file of the same name after a delete with no open in flight", async () => {
    // 回归护栏：作废登记必须只针对在途打开 —— 无条件登记会把同名重建文件
    // （自动命名会复用 untitled.md）的首个打开静默吞掉。
    const harness = makeAppHarness()
    let entries = [
      { name: "doc.md", path: "/notes/doc.md", is_dir: false },
      { name: "untitled.md", path: "/notes/untitled.md", is_dir: false },
    ]
    harness.services.listDir = vi.fn(async () => entries)
    vi.mocked(harness.services.deletePath).mockImplementation(async path => {
      entries = entries.filter(entry => entry.path !== path)
    })
    vi.mocked(harness.services.createMarkdown).mockImplementation(async (dir, name) => {
      entries = [...entries, { name, path: `${dir}/${name}`, is_dir: false }]
      harness.seedFile(`${dir}/${name}`, "")
      return `${dir}/${name}`
    })

    harness.renderApp()
    await harness.openIntoActive("/notes/doc.md", "saved")
    await waitFor(() => expect(screen.getByText("untitled.md")).toBeTruthy())

    await openTreeMenu("untitled.md")
    fireEvent.click(screen.getByRole("menuitem", { name: "Delete" }))
    await waitFor(() => expect(screen.queryByText("untitled.md")).toBeNull())

    await openTreeMenu("doc.md")
    fireEvent.click(screen.getByRole("menuitem", { name: "New File" }))
    const input = screen.getByRole<HTMLInputElement>("textbox", { name: "New file name" })
    await waitFor(() => expect(input.value).toBe("untitled.md"))
    fireEvent.keyDown(input, { key: "Enter" })
    await waitFor(() => expectPathShown("/notes/untitled.md"))
    expect(vi.mocked(harness.services.reportError)).not.toHaveBeenCalled()
  })

  it("reveals the selected path in the file manager", async () => {
    const harness = makeAppHarness()
    harness.services.listDir = vi.fn(async () => [
      { name: "doc.md", path: "/notes/doc.md", is_dir: false },
    ])

    harness.renderApp()
    await harness.openIntoActive("/notes/doc.md", "saved")

    await openTreeMenu("doc.md")
    fireEvent.click(screen.getByRole("menuitem", { name: "Reveal in File Manager" }))

    await waitFor(() => expect(harness.services.revealInFinder).toHaveBeenCalledWith("/notes/doc.md"))
  })

  it("creates a file in the workspace root from the empty tree", async () => {
    const harness = makeAppHarness()
    let entries: Array<{ name: string; path: string; is_dir: boolean }> = []
    harness.services.listDir = vi.fn(async () => entries)
    vi.mocked(harness.services.createMarkdown).mockImplementation(async (dir, name) => {
      entries = [{ name, path: `${dir}/${name}`, is_dir: false }]
      harness.seedFile(`${dir}/${name}`, "")
      return `${dir}/${name}`
    })

    harness.renderApp()
    await harness.openIntoActive("/notes/doc.md", "saved")
    fireEvent.contextMenu(screen.getByRole("tree", { name: "Files" }))
    await waitFor(() => expect(screen.getByRole("menu", { name: "Folder actions" })).toBeTruthy())
    expect(screen.queryByRole("menuitem", { name: "Rename" })).toBeNull()
    fireEvent.click(screen.getByRole("menuitem", { name: "New File" }))
    const input = screen.getByRole<HTMLInputElement>("textbox", { name: "New file name" })
    await waitFor(() => expect(input.value).toBe("untitled.md"))
    fireEvent.keyDown(input, { key: "Enter" })

    await waitFor(() => {
      expect(harness.services.createMarkdown).toHaveBeenCalledWith("/notes", "untitled.md")
      expect(screen.getByText("untitled.md", { selector: ".filetree-name" })).toBeTruthy()
    })
    await waitFor(() => expectPathShown("/notes/untitled.md"))
  })

  it("clears the old recovery draft after renaming a dirty open file", async () => {
    const harness = makeAppHarness()
    let entries = [{ name: "doc.md", path: "/notes/doc.md", is_dir: false }]
    harness.services.listDir = vi.fn(async () => entries)
    vi.mocked(harness.services.renamePath).mockImplementation(async (_from, toName) => {
      entries = [{ name: toName, path: `/notes/${toName}`, is_dir: false }]
      return `/notes/${toName}`
    })

    harness.renderApp()
    await harness.openIntoActive("/notes/doc.md", "saved")
    harness.editorForTab(1).emit({ doc: "dirty", docChanged: true, pendingNormalization: null })

    await openTreeMenu("doc.md")
    fireEvent.click(screen.getByRole("menuitem", { name: "Rename" }))
    const input = screen.getByRole("textbox", { name: "Rename" })
    fireEvent.change(input, { target: { value: "renamed" } })
    fireEvent.keyDown(input, { key: "Enter" })

    await waitFor(() => {
      expect(harness.services.clearRecovery).toHaveBeenCalledWith(
        recoveryKey(createFileSession(1, "/notes/doc.md", "saved", {
          resolvedPath: "/notes/doc.md",
          fingerprint: "0",
        })),
      )
      expectPathShown("/notes/renamed.md", { dirty: true })
    })
  })

  it("keeps a durable draft when a dirty file is renamed without another edit", async () => {
    const harness = makeAppHarness()
    const records = new Map<string, string>()
    harness.services.writeRecovery = vi.fn(async (key, _path, contents) => {
      records.set(key, contents)
    })
    harness.services.clearRecovery = vi.fn(async key => { records.delete(key) })
    let entries = [{ name: "doc.md", path: "/notes/doc.md", is_dir: false }]
    harness.services.listDir = vi.fn(async () => entries)
    vi.mocked(harness.services.renamePath).mockImplementation(async (_from, toName) => {
      entries = [{ name: toName, path: `/notes/${toName}`, is_dir: false }]
      return `/notes/${toName}`
    })

    harness.renderApp()
    await harness.openIntoActive("/notes/doc.md", "saved")
    harness.editorForTab(1).emit({ doc: "dirty", docChanged: true, pendingNormalization: null })
    const oldKey = recoveryKey(createFileSession(1, "/notes/doc.md", "saved", {
      resolvedPath: "/notes/doc.md", fingerprint: "0",
    }))
    const newKey = recoveryKey(createFileSession(1, "/notes/renamed.md", "saved", {
      resolvedPath: "/notes/renamed.md", fingerprint: "0",
    }))
    await waitFor(() => expect(records.get(oldKey)).toBe("dirty"), { timeout: 2_000 })

    await openTreeMenu("doc.md")
    fireEvent.click(screen.getByRole("menuitem", { name: "Rename" }))
    const input = screen.getByRole("textbox", { name: "Rename" })
    fireEvent.change(input, { target: { value: "renamed" } })
    fireEvent.keyDown(input, { key: "Enter" })

    await waitFor(() => expectPathShown("/notes/renamed.md", { dirty: true }))
    await waitFor(() => expect(records.has(oldKey)).toBe(false), { timeout: 2_000 })
    expect(records.get(newKey)).toBe("dirty")
  })

  it("keeps the old draft if writing the renamed file's draft fails", async () => {
    const harness = makeAppHarness()
    const records = new Map<string, string>()
    const oldKey = recoveryKey(createFileSession(1, "/notes/doc.md", "saved", {
      resolvedPath: "/notes/doc.md", fingerprint: "0",
    }))
    harness.services.writeRecovery = vi.fn(async (key, _path, contents) => {
      if (key !== oldKey) throw new Error("disk full")
      records.set(key, contents)
    })
    harness.services.clearRecovery = vi.fn(async key => { records.delete(key) })
    let entries = [{ name: "doc.md", path: "/notes/doc.md", is_dir: false }]
    harness.services.listDir = vi.fn(async () => entries)
    vi.mocked(harness.services.renamePath).mockImplementation(async (_from, toName) => {
      entries = [{ name: toName, path: `/notes/${toName}`, is_dir: false }]
      return `/notes/${toName}`
    })

    harness.renderApp()
    await harness.openIntoActive("/notes/doc.md", "saved")
    harness.editorForTab(1).emit({ doc: "dirty", docChanged: true, pendingNormalization: null })
    await waitFor(() => expect(records.get(oldKey)).toBe("dirty"), { timeout: 2_000 })
    await openTreeMenu("doc.md")
    fireEvent.click(screen.getByRole("menuitem", { name: "Rename" }))
    const input = screen.getByRole("textbox", { name: "Rename" })
    fireEvent.change(input, { target: { value: "renamed" } })
    fireEvent.keyDown(input, { key: "Enter" })

    await waitFor(() => expect(harness.services.reportError)
      .toHaveBeenCalledWith(expect.stringContaining("disk full")))
    expect(records.get(oldKey)).toBe("dirty")
  })
})

describe("FileTree shortcut hints", () => {
  const MACOS_UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)"
  const WINDOWS_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0"

  function withUserAgent(userAgent: string, run: () => void): void {
    const original = Object.getOwnPropertyDescriptor(window.navigator, "userAgent")
    Object.defineProperty(window.navigator, "userAgent", { value: userAgent, configurable: true })
    try {
      run()
    } finally {
      if (original) Object.defineProperty(window.navigator, "userAgent", original)
    }
  }

  function renderFileTree(): void {
    render(
      <FileTree
        folder="/notes"
        rows={[]}
        activePath={null}
        onOpenFile={() => {}}
        onToggleDir={() => {}}
        onSearch={() => {}}
        onCollapse={() => {}}
      />,
    )
  }

  it("shows macOS glyphs in the search kbd and collapse tooltip on mac", () => {
    withUserAgent(MACOS_UA, () => {
      renderFileTree()
      expect(document.querySelector(".filetree-search-bar kbd")?.textContent).toBe("⇧⌘F")
      expect(screen.getByRole("button", { name: /hide sidebar/i }).getAttribute("title"))
        .toBe("Hide sidebar (⌘\\)")
    })
  })

  it("shows Ctrl forms in the search kbd and collapse tooltip on windows", () => {
    withUserAgent(WINDOWS_UA, () => {
      renderFileTree()
      expect(document.querySelector(".filetree-search-bar kbd")?.textContent).toBe("Ctrl+Shift+F")
      expect(screen.getByRole("button", { name: /hide sidebar/i }).getAttribute("title"))
        .toBe("Hide sidebar (Ctrl+\\)")
    })
  })
})
