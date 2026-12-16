import { act, fireEvent, screen, waitFor } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"
import type { EditorView } from "@codemirror/view"
import { EditorState, Text } from "@codemirror/state"
import {
  blockRenderBudget,
  editorPerformancePolicy,
  performancePolicyExtension,
  SAFE_PERFORMANCE_POLICY,
  safeModeRenderingEnabled,
  STANDARD_PERFORMANCE_POLICY,
  WINDOWED_LIVE_MIN_LINES,
  WINDOWED_PERFORMANCE_POLICY,
} from "@omd/engine"
import type { CreateEditorOptions } from "../src/Editor"
import type { DocumentOpenStream } from "../src/desktopServices"
import { createAppHarness, expectPathShown, resetMountedApps, versionFor, type FakeEditorHandle } from "./appHarness"
import {
  OPEN_READONLY_THRESHOLD_BYTES,
  SAFE_MODE_BYTES,
} from "../src/constants"

vi.mock("@omd/engine", async importOriginal => {
  const actual = await importOriginal<typeof import("@omd/engine")>()
  return {
    ...actual,
    exportHtml: () => "<!doctype html><html>exported</html>",
    exportRichHtml: async () => "<!doctype html><html>exported</html>",
    collectOutline: () => [],
    getPendingOrderedListNormalization: vi.fn(() => null),
  }
})

const { editor } = vi.hoisted(() => ({
  editor: { create: vi.fn(), reset: vi.fn() },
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

afterEach(() => resetMountedApps())

const MB = 1024 * 1024

interface PolicyView {
  state: EditorState
  dispatch(spec: Parameters<EditorState["update"]>[0]): void
  focus(): void
  destroy(): void
  dom: HTMLElement
}

/** A fake view whose state is a real `EditorState`, so the per-view engine
 *  performance facet can be observed exactly as `Editor.ts` mounts it. */
function policyView(doc: string | Text): PolicyView {
  const view: PolicyView = {
    state: EditorState.create({ doc, extensions: [performancePolicyExtension(null)] }),
    dispatch(spec) {
      view.state = view.state.update(spec).state
    },
    focus: () => undefined,
    destroy: () => undefined,
    dom: document.createElement("div"),
  }
  return view
}

/** Cmd+O 触发 runOpen → pickPath，等待 readDocument 完成（或不发生）。 */
async function pressOpenAndSettle(harness: ReturnType<typeof createAppHarness>, path: string) {
  vi.mocked(harness.services.pickOpenPath).mockResolvedValueOnce(path)
  fireEvent.keyDown(window, { key: "o", metaKey: true })
  await act(async () => { await Promise.resolve() })
}

function activateLazyTab(tabId: number) {
  const button = document.getElementById(`omd-tab-${tabId}`)
  if (!button) throw new Error(`lazy tab ${tabId} has no tab button`)
  fireEvent.click(button)
}

/** Task 10：流式打开必须把 chunk 组装的 Text 交给编辑器（而非整串字符串）。 */
function streamedDocText(handle: FakeEditorHandle): Text {
  const doc = handle.getOptions().doc
  if (typeof doc !== "object" || doc === null) {
    throw new Error(`expected a Text doc from the streaming path, got: ${typeof doc}`)
  }
  return doc
}

describe("open tiers (Spec 05b)", () => {
  it("opens a NORMAL file with one-shot read and no overlay", async () => {
    const harness = createAppHarness(editor)
    harness.seedFile("/note.md", "hello")
    harness.services.statDocument = vi.fn(async () => ({
      kind: "existing" as const,
      requestedPath: "/note.md",
      sizeBytes: 5,
    }))
    harness.services.confirmLargeOpen = vi.fn(() => true)
    harness.services.readDocumentStreaming = vi.fn()
    harness.renderApp()
    await harness.openFileTab("/note.md", "hello")
    expect(harness.services.confirmLargeOpen).not.toHaveBeenCalled()
    expect(harness.services.readDocumentStreaming).not.toHaveBeenCalled()
    expect(harness.services.readDocument).toHaveBeenCalledWith("/note.md")
    expect(harness.editorForTab(1).getOptions().doc).toBe("hello")
    expect(document.querySelector(".opening-overlay")).toBeNull()
  })

  it("does not flash the overlay while a NORMAL file is still reading", async () => {
    const harness = createAppHarness(editor)
    harness.seedFile("/note.md", "hello")
    harness.services.statDocument = vi.fn(async () => ({
      kind: "existing" as const,
      requestedPath: "/note.md",
      sizeBytes: 5,
    }))
    let resolveRead!: (value: Awaited<ReturnType<typeof harness.services.readDocument>>) => void
    harness.services.readDocument = vi.fn(
      () => new Promise<Awaited<ReturnType<typeof harness.services.readDocument>>>(resolve => {
        resolveRead = resolve
      }),
    )
    harness.renderApp()
    vi.mocked(harness.services.pickOpenPath).mockResolvedValueOnce("/note.md")
    fireEvent.keyDown(window, { key: "o", metaKey: true })
    await act(async () => { await Promise.resolve() })
    expect(document.querySelector(".opening-overlay")).toBeNull()
    await act(async () => {
      resolveRead({
        kind: "existing",
        requestedPath: "/note.md",
        contents: "hello",
        version: { resolvedPath: "/note.md", fingerprint: "v1:note" },
        stats: { byteLength: 5, lineCount: 1 },
      })
      await Promise.resolve()
    })
    await waitFor(() => {
      expect(harness.editorForTab(1).getOptions().doc).toBe("hello")
    })
    expect(document.querySelector(".opening-overlay")).toBeNull()
  })

  it("asks before a LARGE open and honors cancel without reading", async () => {
    const harness = createAppHarness(editor)
    harness.seedFile("/big.md", "big body")
    harness.services.statDocument = vi.fn(async () => ({
      kind: "existing" as const,
      requestedPath: "/big.md",
      sizeBytes: 20 * MB,
    }))
    const confirm = vi.fn(() => false)
    harness.services.confirmLargeOpen = confirm
    harness.renderApp()
    await pressOpenAndSettle(harness, "/big.md")
    await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1))
    expect(harness.services.readDocument).not.toHaveBeenCalled()
  })

  it("enters safe mode by bytes for a long-line document under the line threshold", async () => {
    // 10MB+ 的单行文件：行数轴失明，字节轴必须兜住（Spec 05b 盲区回归）。
    // 渐进渲染落地后仍默认 Live —— 安全模式只影响预算/窗口化，不切模式。
    const singleLine = "x".repeat(SAFE_MODE_BYTES + 1)
    const harness = createAppHarness(editor)
    harness.seedFile("/long.md", singleLine)
    harness.services.statDocument = vi.fn(async () => ({
      kind: "existing" as const,
      requestedPath: "/long.md",
      sizeBytes: SAFE_MODE_BYTES + 1,
    }))
    harness.services.confirmLargeOpen = vi.fn(() => true)
    harness.renderApp()
    await harness.openFileTab("/long.md", singleLine)
    expect(harness.editorForTab(1).getOptions().doc).toBe(singleLine)
    // 默认 Live：键完全缺席（undefined 赋值也算缺席的更严口径），防回归。
    expect("defaultLivePreview" in harness.editorForTab(1).getOptions()).toBe(false)
    // 字节轴安全模式通过横幅暴露；进程级全局保持默认（无兼容镜像）。
    expect(document.querySelector(".update-banner-message")?.textContent).toContain("progressively")
    expect(safeModeRenderingEnabled()).toBe(false)
    expect(blockRenderBudget()).toBe(Infinity)
  })

  it("opens a HUGE file read-only in live preview after confirm", async () => {
    const harness = createAppHarness(editor)
    harness.seedFile("/huge.md", "huge body\n")
    harness.services.statDocument = vi.fn(async () => ({
      kind: "existing" as const,
      requestedPath: "/huge.md",
      sizeBytes: OPEN_READONLY_THRESHOLD_BYTES + 1,
    }))
    harness.services.confirmReadonlyOpen = vi.fn(() => true)
    harness.renderApp()
    await harness.openFileTab("/huge.md", "huge body\n")
    const options = harness.editorForTab(1).getOptions()
    // 只读挡编辑，但语言/装饰照常装配（plainText 路径已从引擎移除）。
    expect(options.readOnly).toBe(true)
    expect("plainText" in options).toBe(false)
    expect("defaultLivePreview" in options).toBe(false)
    expect(safeModeRenderingEnabled()).toBe(false)
    await waitFor(() => {
      expect(document.querySelector(".update-banner-message")?.textContent)
        .toContain("read-only")
    })
  })

  it("cancels a HUGE open without reading", async () => {
    const harness = createAppHarness(editor)
    harness.seedFile("/huge.md", "huge body")
    harness.services.statDocument = vi.fn(async () => ({
      kind: "existing" as const,
      requestedPath: "/huge.md",
      sizeBytes: OPEN_READONLY_THRESHOLD_BYTES + 1,
    }))
    harness.services.confirmReadonlyOpen = vi.fn(() => false)
    harness.renderApp()
    await pressOpenAndSettle(harness, "/huge.md")
    await waitFor(() =>
      expect(harness.services.confirmReadonlyOpen).toHaveBeenCalledTimes(1))
    expect(harness.services.readDocument).not.toHaveBeenCalled()
  })

  it("streams a LARGE open through chunks instead of one read", async () => {
    const harness = createAppHarness(editor)
    harness.seedFile("/stream.md", "disk copy that must not be used")
    harness.services.statDocument = vi.fn(async () => ({
      kind: "existing" as const,
      requestedPath: "/stream.md",
      sizeBytes: 20 * MB,
    }))
    harness.services.confirmLargeOpen = vi.fn(() => true)
    harness.services.readDocumentStreaming = vi.fn(async (_path, onEvent) => {
      onEvent({ kind: "chunk", index: 0, text: "alpha " })
      onEvent({ kind: "progress", bytesRead: 6, byteLength: 12 })
      onEvent({ kind: "chunk", index: 1, text: "beta" })
      onEvent({ kind: "progress", bytesRead: 10, byteLength: 12 })
      return {
        kind: "existing" as const,
        requestedPath: "/stream.md",
        version: { resolvedPath: "/stream.md", fingerprint: "v1:stream" },
        stats: { byteLength: 10, lineCount: 1 },
      }
    })
    harness.renderApp()
    await harness.openFileTab("/stream.md", "disk copy that must not be used")
    expect(harness.services.readDocument).not.toHaveBeenCalled()
    // Task 10：编辑器收到的是 chunk 组装的 Text（而非 join 后的整串），
    // 且与整串 split 的参照 Text 同构 —— EditorState.create 由此跳过整串切行。
    const doc = streamedDocText(harness.editorForTab(1))
    expect(doc.eq(Text.of("alpha beta".split(/\r\n?|\n/)))).toBe(true)
    expect(harness.editorForTab(1).view.state.doc).toBe(doc)
    // LARGE 档开箱即 Live（渐进渲染），不再以源码模式打开。
    expect("defaultLivePreview" in harness.editorForTab(1).getOptions()).toBe(false)
  })

  it("carries a \\r\\n split across chunk boundaries into the Text doc", async () => {
    // Rust 分块只对齐 UTF-8 字符边界：\r 与 \n 可能分属两个 chunk，切行助手
    // 必须携带 pending 裁决（含空 chunk 不裁决）；编辑用 Text 归一为 \n 行。
    const harness = createAppHarness(editor)
    const joined = "alpha\r\nbeta\r\ngamma"
    harness.seedFile("/crlf.md", joined)
    harness.services.statDocument = vi.fn(async () => ({
      kind: "existing" as const,
      requestedPath: "/crlf.md",
      sizeBytes: 20 * MB,
    }))
    harness.services.confirmLargeOpen = vi.fn(() => true)
    harness.services.readDocumentStreaming = vi.fn(async (_path, onEvent) => {
      onEvent({ kind: "chunk", index: 0, text: "alpha\r" })
      onEvent({ kind: "chunk", index: 1, text: "" })
      onEvent({ kind: "chunk", index: 2, text: "\nbeta\r" })
      onEvent({ kind: "chunk", index: 3, text: "\ngamma" })
      return {
        kind: "existing" as const,
        requestedPath: "/crlf.md",
        version: versionFor("/crlf.md", joined),
        stats: { byteLength: joined.length, lineCount: 3 },
      }
    })
    harness.renderApp()
    await harness.openFileTab("/crlf.md", joined)
    const doc = streamedDocText(harness.editorForTab(1))
    expect(doc.eq(Text.of(joined.split(/\r\n?|\n/)))).toBe(true)
    expect(doc.lines).toBe(3)
    expect(harness.editorForTab(1).view.state.doc).toBe(doc)
    // 字符串镜像仍是原始 joined（与 openSession 的 savedContents 同源）：
    // 脏检查口径不变 —— 打开即是干净状态，无未保存标记。
    expectPathShown("/crlf.md")
  })

  it("hands the streamed Text to a NEW tab's view via the docTexts stash", async () => {
    // 新 tab 分支不经 resetTabDocument：组装 Text 走 docTextsRef 暂存（App.openPath
    // inNewTab），由 ensureViews 建 view 时消费 —— 钉死 create 收到的就是 Text。
    const harness = createAppHarness(editor)
    harness.seedFile("/root.md", "root body")
    harness.seedFile("/stream.md", "disk copy that must not be used")
    harness.services.statDocument = vi.fn(async (path: string) => ({
      kind: "existing" as const,
      requestedPath: path,
      sizeBytes: path === "/stream.md" ? 20 * MB : 9,
    }))
    harness.services.confirmLargeOpen = vi.fn(() => true)
    harness.services.readDocumentStreaming = vi.fn(async (_path, onEvent) => {
      onEvent({ kind: "chunk", index: 0, text: "alpha " })
      onEvent({ kind: "chunk", index: 1, text: "beta" })
      return {
        kind: "existing" as const,
        requestedPath: "/stream.md",
        version: { resolvedPath: "/stream.md", fingerprint: "v1:stream" },
        stats: { byteLength: 10, lineCount: 1 },
      }
    })
    harness.renderApp()
    await harness.openFileTab("/root.md", "root body")
    expect(editor.create).toHaveBeenCalledTimes(1)
    // markdown 链接是新 tab 打开的真实入口（openPath(…, inNewTab=true)）。
    await act(async () => {
      harness.editorForTab(1).getOptions().onOpenMarkdownHref?.("/stream.md")
      await Promise.resolve()
    })
    await waitFor(() => expect(harness.allEditors()).toHaveLength(2))
    expect(harness.services.readDocument).not.toHaveBeenCalledWith("/stream.md")
    expect(editor.create).toHaveBeenCalledTimes(2)
    const doc = streamedDocText(harness.editorForTab(2))
    expect(doc.eq(Text.of("alpha beta".split(/\r\n?|\n/)))).toBe(true)
    expect(harness.editorForTab(2).view.state.doc).toBe(doc)
    // ensureViews 消费暂存的直接证据：第二次 create 的入参 options.doc 即该 Text。
    expect(editor.create.mock.calls[1][1].doc).toBe(doc)
  })

  it("falls back to a one-shot read when streaming fails", async () => {
    const harness = createAppHarness(editor)
    harness.seedFile("/stream.md", "fallback body")
    harness.services.statDocument = vi.fn(async () => ({
      kind: "existing" as const,
      requestedPath: "/stream.md",
      sizeBytes: 20 * MB,
    }))
    harness.services.confirmLargeOpen = vi.fn(() => true)
    harness.services.readDocumentStreaming = vi.fn(async () => {
      throw { code: "readFailed", message: "channel closed" }
    })
    harness.renderApp()
    await harness.openFileTab("/stream.md", "fallback body")
    expect(harness.services.readDocument).toHaveBeenCalledWith("/stream.md")
    expect(harness.editorForTab(1).getOptions().doc).toBe("fallback body")
  })

  /** LARGE 档流式打开中途取消：流稍后才完成，late 结果必须全部作废。 */
  async function cancelDuringStreamTest(cancel: () => void) {
    const harness = createAppHarness(editor)
    harness.seedFile("/stream.md", "disk copy")
    harness.services.statDocument = vi.fn(async () => ({
      kind: "existing" as const,
      requestedPath: "/stream.md",
      sizeBytes: 20 * MB,
    }))
    harness.services.confirmLargeOpen = vi.fn(() => true)
    let resolveStream!: (value: DocumentOpenStream) => void
    harness.services.readDocumentStreaming = vi.fn((_path, onEvent) => {
      onEvent({ kind: "chunk", index: 0, text: "alpha " })
      onEvent({ kind: "progress", bytesRead: 6, byteLength: 12 })
      return new Promise<DocumentOpenStream>(resolve => { resolveStream = resolve })
    })
    harness.renderApp()
    await pressOpenAndSettle(harness, "/stream.md")
    await waitFor(() => expect(document.querySelector(".opening-overlay")).toBeTruthy())
    cancel()
    expect(document.querySelector(".opening-overlay")).toBeNull()
    // 流迟到完成：不落地任何内容——未授权 assets、未重置编辑器、无 tab。
    await act(async () => {
      resolveStream({
        kind: "existing",
        requestedPath: "/stream.md",
        version: { resolvedPath: "/stream.md", fingerprint: "v1:stream" },
        stats: { byteLength: 10, lineCount: 1 },
      })
      await Promise.resolve()
    })
    expect(harness.services.allowDocumentAssets).not.toHaveBeenCalledWith("/stream.md")
    expect(harness.editorForTab(1).getOptions().doc).toBe("")
    expect(harness.allEditors()).toHaveLength(1)
  }

  it("canceling a streaming open via the overlay button discards late chunks", async () => {
    await cancelDuringStreamTest(() => {
      fireEvent.click(document.querySelector(".opening-overlay-cancel")!)
    })
  })

  it("Escape cancels an in-flight streaming open", async () => {
    await cancelDuringStreamTest(() => {
      fireEvent.keyDown(window, { key: "Escape" })
    })
  })
})

describe("lazy session restore (Spec 05b)", () => {
  it("restores only the active path eagerly and loads the rest on activation", async () => {
    const harness = createAppHarness(editor)
    harness.seedFile("/a.md", "alpha")
    harness.seedFile("/b.md", "beta")
    harness.services.getSessionState = vi.fn(async () => ({
      folder: null,
      openPaths: ["/a.md", "/b.md"],
      activePath: "/a.md",
    }))
    harness.renderApp()
    await waitFor(() => {
      expect(harness.editorForTab(1).getOptions().doc).toBe("alpha")
    })
    expect(harness.services.readDocument).toHaveBeenCalledTimes(1)

    activateLazyTab(2)
    await waitFor(() => {
      expect(harness.editorForTab(2).getOptions().doc).toBe("beta")
    })
    expect(harness.services.readDocument).toHaveBeenCalledTimes(2)
  })

  it("streams a lazily activated LARGE tab into a Text doc for the existing view", async () => {
    // 惰性 tab 首激活走 loadLazyTab：流式快照的 docText 直达已挂载的空 view
    // （resetTabDocument 主路径）；view 缺位的兜底与新 tab 分支共用 docTextsRef
    // 暂存链路（ensureViews 消费），此处钉住 Text 端到端落到 view.state.doc。
    const harness = createAppHarness(editor)
    const joined = "alpha\r\nbeta\r\ngamma"
    harness.seedFile("/small.md", "small")
    harness.seedFile("/lazy.md", joined)
    harness.services.getSessionState = vi.fn(async () => ({
      folder: null,
      openPaths: ["/small.md", "/lazy.md"],
      activePath: "/small.md",
    }))
    harness.services.statDocument = vi.fn(async (path: string) => ({
      kind: "existing" as const,
      requestedPath: path,
      sizeBytes: path === "/lazy.md" ? 20 * MB : 5,
    }))
    harness.services.confirmLargeOpen = vi.fn(() => true)
    harness.services.readDocumentStreaming = vi.fn(async (_path, onEvent) => {
      onEvent({ kind: "chunk", index: 0, text: "alpha\r" })
      onEvent({ kind: "chunk", index: 1, text: "\nbeta\r" })
      onEvent({ kind: "chunk", index: 2, text: "\ngamma" })
      return {
        kind: "existing" as const,
        requestedPath: "/lazy.md",
        version: versionFor("/lazy.md", joined),
        stats: { byteLength: joined.length, lineCount: 3 },
      }
    })
    harness.renderApp()
    await waitFor(() => {
      expect(harness.editorForTab(1).getOptions().doc).toBe("small")
    })
    activateLazyTab(2)
    await waitFor(() => {
      expect(streamedDocText(harness.editorForTab(2)).eq(Text.of(joined.split(/\r\n?|\n/)))).toBe(true)
    })
    const doc = streamedDocText(harness.editorForTab(2))
    expect(doc.lines).toBe(3)
    expect(harness.editorForTab(2).view.state.doc).toBe(doc)
    // 惰性档只有主路径整读一次；LARGE 激活必须走流式（不二次整读）。
    expect(harness.services.readDocument).toHaveBeenCalledTimes(1)
  })

  it("keeps the over-scale tab's safe policy when restore skips lazy placeholder views", async () => {
    // I-1 回归：restore 的主 tab 复用 tabs[0] 的 id，activeId 全程不变 ——
    // ensureViews 跳过未加载的惰性占位 tab，并在激活加载后只为其自身建 view，
    // 不得影响激活的 over-scale tab 的策略。
    const big = bigDoc(50010)
    const harness = createAppHarness(editor)
    harness.seedFile("/big.md", big)
    harness.seedFile("/lazy.md", "lazy body")
    harness.services.getSessionState = vi.fn(async () => ({
      folder: null,
      openPaths: ["/big.md", "/lazy.md"],
      activePath: "/big.md",
    }))
    const views = new Map<number, PolicyView>()
    editor.create.mockImplementation((_parent, options) => {
      const view = policyView(options.doc)
      views.set(options.tabId, view)
      return view as unknown as EditorView
    })
    editor.reset.mockImplementation((view, options) => {
      ;(view as unknown as { state: EditorState }).state = policyView(options.doc).state
    })
    harness.renderApp()
    await waitFor(() => expect(views.get(1)?.state.doc.toString()).toBe(big))
    expect(views.size).toBe(1)
    expect(editor.reset.mock.calls[0][1].performancePolicy).toEqual(SAFE_PERFORMANCE_POLICY)
    expect(editorPerformancePolicy(views.get(1)!.state)).toEqual(SAFE_PERFORMANCE_POLICY)

    activateLazyTab(2)
    await waitFor(() => expect(views.size).toBe(2))
    expect(views.get(2)!.state.doc.toString()).toBe("lazy body")
    expect(editorPerformancePolicy(views.get(1)!.state)).toEqual(SAFE_PERFORMANCE_POLICY)
    expect(editorPerformancePolicy(views.get(2)!.state)).toEqual(STANDARD_PERFORMANCE_POLICY)
    // 进程级全局保持默认：不存在跨 tab 的共享状态可以互相覆盖。
    expect(blockRenderBudget()).toBe(Infinity)
    expect(safeModeRenderingEnabled()).toBe(false)
  })

  it("restores 15 tabs (1 active + 14 lazyFile) with exactly 1 EditorView and clears activeView while lazy load awaits", async () => {
    const harness = createAppHarness(editor)
    const paths = Array.from({ length: 15 }, (_, idx) => `/doc-${idx + 1}.md`)
    for (const path of paths) harness.seedFile(path, `content ${path}`)
    let resolveLazy!: (snap: Awaited<ReturnType<typeof harness.services.readDocument>>) => void
    const defaultRead = harness.services.readDocument
    harness.services.readDocument = vi.fn(async (path: string) => {
      if (path === "/doc-2.md") {
        return new Promise<Awaited<ReturnType<typeof harness.services.readDocument>>>(resolve => {
          resolveLazy = resolve
        })
      }
      return defaultRead(path)
    })
    harness.services.getSessionState = vi.fn(async () => ({
      folder: null,
      openPaths: paths,
      activePath: "/doc-1.md",
    }))
    harness.renderApp()
    await waitFor(() => {
      expect(harness.editorForTab(1).getOptions().doc).toBe("content /doc-1.md")
    })
    await act(async () => { await Promise.resolve() })
    expect(harness.allEditors()).toHaveLength(1)
    expect(harness.services.readDocument).toHaveBeenCalledTimes(1)

    // Switch to unloaded lazy tab 2 while disk read is pending: activeView must be cleared
    // immediately so commands (e.g. Find) cannot act on tab 1's view while tab 2 loads.
    fireEvent.keyDown(window, { key: "f", metaKey: true })
    const findInput = screen.getByPlaceholderText("Find in document…")
    fireEvent.change(findInput, { target: { value: "content" } })
    const dispatchTab1 = vi.mocked(harness.editorForTab(1).view.dispatch)
    dispatchTab1.mockClear()

    activateLazyTab(2)
    await waitFor(() => expect(resolveLazy).toBeTypeOf("function"))
    fireEvent.keyDown(findInput, { key: "Enter" })
    expect(dispatchTab1).not.toHaveBeenCalled()
    expect(harness.allEditors()).toHaveLength(1)

    await act(async () => {
      resolveLazy({
        kind: "existing",
        requestedPath: "/doc-2.md",
        contents: "content /doc-2.md",
        version: versionFor("/doc-2.md", "content /doc-2.md"),
        stats: { byteLength: 17, lineCount: 1 },
      })
      await Promise.resolve()
    })
    await waitFor(() => {
      expect(harness.allEditors()).toHaveLength(2)
      expect(harness.editorForTab(2).getOptions().doc).toBe("content /doc-2.md")
    })
  })

  it("pre-classifies performancePolicy on initial createEditor and resetEditorDocument before applyScalePolicy", async () => {
    const harness = createAppHarness(editor)
    const windowedText = bigDoc(WINDOWED_LIVE_MIN_LINES + 5)
    harness.seedFile("/windowed.md", windowedText)
    harness.seedFile("/big-bytes.md", "short")
    harness.seedFile("/huge-ro.md", "huge")
    const defaultStat = harness.services.statDocument
    harness.services.statDocument = vi.fn(async (path: string) => {
      if (path === "/big-bytes.md") return { kind: "existing" as const, requestedPath: path, sizeBytes: SAFE_MODE_BYTES + 1 }
      if (path === "/huge-ro.md") return { kind: "existing" as const, requestedPath: path, sizeBytes: OPEN_READONLY_THRESHOLD_BYTES + 1 }
      return defaultStat!(path)
    })
    const defaultRead = harness.services.readDocument
    harness.services.readDocument = vi.fn(async (path: string) => {
      if (path === "/big-bytes.md") {
        return {
          kind: "existing" as const,
          requestedPath: path,
          contents: "short",
          version: versionFor(path, "short"),
          stats: { byteLength: SAFE_MODE_BYTES + 1, lineCount: 1 },
        }
      }
      return defaultRead(path)
    })
    harness.services.confirmLargeOpen = vi.fn(() => true)
    harness.services.confirmReadonlyOpen = vi.fn(() => true)
    harness.renderApp()

    await harness.openFileTab("/windowed.md", windowedText)
    expect(editor.reset.mock.calls[editor.reset.mock.calls.length - 1]?.[1].performancePolicy)
      .toEqual(WINDOWED_PERFORMANCE_POLICY)

    // Opening in a new tab via markdown link goes straight through ensureViews -> createEditor.
    await act(async () => {
      harness.editorForTab(1).getOptions().onOpenMarkdownHref?.("/big-bytes.md")
      await Promise.resolve()
    })
    await waitFor(() => expect(harness.allEditors()).toHaveLength(2))
    expect(editor.create.mock.calls[editor.create.mock.calls.length - 1]?.[1].performancePolicy)
      .toEqual(SAFE_PERFORMANCE_POLICY)

    await act(async () => {
      harness.editorForTab(1).getOptions().onOpenMarkdownHref?.("/huge-ro.md")
      await Promise.resolve()
    })
    await waitFor(() => expect(harness.allEditors()).toHaveLength(3))
    expect(editor.create.mock.calls[editor.create.mock.calls.length - 1]?.[1].performancePolicy)
      .toEqual(SAFE_PERFORMANCE_POLICY)
  })

  it("clears recovery dedup on clean save so returning to pre-save text writes recovery again", async () => {
    const harness = createAppHarness(editor)
    harness.seedFile("/note.md", "clean")
    harness.renderApp({ docMaterializeMs: 0 })
    await harness.openFileTab("/note.md", "clean")

    vi.useFakeTimers()
    try {
      harness.editorForTab(1).emit({ doc: "draft-1", docChanged: true, pendingNormalization: null })
      await act(async () => { await vi.advanceTimersByTimeAsync(900) })
      expect(harness.services.writeRecovery).toHaveBeenCalledTimes(1)

      await harness.saveActive()
      expect(harness.services.clearRecovery).toHaveBeenCalled()

      // Editing back to "draft-1" after a clean save deleted the recovery record must write again.
      harness.editorForTab(1).emit({ doc: "draft-1", docChanged: true, pendingNormalization: null })
      await act(async () => { await vi.advanceTimersByTimeAsync(900) })
      expect(harness.services.writeRecovery).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it("clears read-only state when a failed open retries at a lower tier and retries failed lazy loads", async () => {
    // 已有 view 的 tab 在 resetTabDocument 抛错时回滚会话，档位元数据却已写入：
    // 降档重试若不无条件写 setReadOnly(false)，会留下过期只读标记。惰性 tab 首次
    // 读盘失败后也必须保持惰性并在再次激活时按最新档位装载。
    const harness = createAppHarness(editor)
    harness.seedFile("/small.md", "small")
    harness.seedFile("/target.md", "target body")
    harness.seedFile("/lazy.md", "lazy body")
    harness.services.getSessionState = vi.fn(async () => ({
      folder: null,
      openPaths: ["/small.md", "/lazy.md"],
      activePath: "/small.md",
    }))
    let targetIsHuge = true
    harness.services.statDocument = vi.fn(async (path: string) => ({
      kind: "existing" as const,
      requestedPath: path,
      sizeBytes: (path === "/target.md" || path === "/lazy.md") && targetIsHuge
        ? OPEN_READONLY_THRESHOLD_BYTES + 1
        : 5,
    }))
    harness.services.confirmReadonlyOpen = vi.fn(() => true)
    harness.renderApp()
    await waitFor(() => expect(harness.editorForTab(1).getOptions().doc).toBe("small"))

    // 1. Existing view: resetTabDocument throws after setReadOnly(1, true); retry at lower tier clears readOnly.
    harness.failNextReset(new Error("reset failed"))
    await pressOpenAndSettle(harness, "/target.md")
    await waitFor(() => expect(harness.services.reportError).toHaveBeenCalled())

    targetIsHuge = false
    await harness.openIntoActive("/target.md", "target body")
    expect(harness.editorForTab(1).getOptions().readOnly).toBe(false)

    // 2. Lazy tab: first load fails on readDocument, retry at lower tier loads editable.
    vi.mocked(harness.services.readDocument).mockRejectedValueOnce(new Error("transient read failed"))
    activateLazyTab(2)
    await waitFor(() => expect(harness.services.reportError).toHaveBeenCalledTimes(2))

    harness.activateTab(1)
    activateLazyTab(2)
    await waitFor(() => expect(harness.editorForTab(2).getOptions().doc).toBe("lazy body"))
    expect(harness.editorForTab(2).getOptions().readOnly).toBe(false)
  })

  it("clears stale byte metadata when an open retry reports no stats", async () => {
    // 同理字节数：重试快照没有 stats 时必须清掉旧值，否则过期的大档字节数
    // 会把普通文档钉在安全模式（窗口化装饰 + 渲染预算）。
    const harness = createAppHarness(editor)
    harness.seedFile("/small.md", "small")
    let targetStats: { byteLength: number; lineCount: number } | undefined = {
      byteLength: SAFE_MODE_BYTES + 1,
      lineCount: 1,
    }
    const readSmall = harness.services.readDocument
    harness.services.readDocument = vi.fn(async (path: string) => {
      if (path !== "/target.md") return readSmall(path)
      return {
        kind: "existing" as const,
        requestedPath: "/target.md",
        contents: "target body",
        version: versionFor("/target.md", "target body"),
        ...(targetStats ? { stats: targetStats } : {}),
      }
    })
    harness.renderApp()
    await waitFor(() => expect(harness.editorForTab(1).getOptions().doc).toBe(""))

    harness.failNextReset(new Error("reset failed"))
    await pressOpenAndSettle(harness, "/target.md")
    await waitFor(() => expect(harness.services.reportError).toHaveBeenCalled())

    targetStats = undefined
    await pressOpenAndSettle(harness, "/target.md")
    await waitFor(() => expect(harness.editorForTab(1).getOptions().doc).toBe("target body"))
    // 过期字节数没有把普通文档钉在安全模式：横幅不出现，全局也从未被改写。
    expect(document.querySelector(".update-banner-message")).toBeNull()
    expect(safeModeRenderingEnabled()).toBe(false)
    expect(blockRenderBudget()).toBe(Infinity)
  })
})

function bigDoc(lines: number): string {
  return Array.from({ length: lines }, (_, i) => `line ${i}`).join("\n")
}

function openPaletteAndRun(query: string) {
  fireEvent.keyDown(window, { key: "p", metaKey: true, shiftKey: true })
  fireEvent.change(screen.getByPlaceholderText("Run a command…"), { target: { value: query } })
  fireEvent.keyDown(screen.getByPlaceholderText("Run a command…"), { key: "Enter" })
}

describe("read-only tabs never mutate or persist (I-2)", () => {
  function seedHugeFile(harness: ReturnType<typeof createAppHarness>) {
    harness.seedFile("/huge.md", "huge body\n")
    harness.services.statDocument = vi.fn(async () => ({
      kind: "existing" as const,
      requestedPath: "/huge.md",
      sizeBytes: OPEN_READONLY_THRESHOLD_BYTES + 1,
    }))
    harness.services.confirmReadonlyOpen = vi.fn(() => true)
  }

  it("opens the insert-image command as a no-op on a read-only tab", async () => {
    const harness = createAppHarness(editor)
    seedHugeFile(harness)
    harness.renderApp()
    await harness.openFileTab("/huge.md", "huge body\n")
    expect(harness.editorForTab(1).getOptions().readOnly).toBe(true)
    openPaletteAndRun("insert image")
    // 未经只读早退时 pickAndInsertImage 会往 body 挂 input[type=file]。
    expect(document.querySelector('input[type="file"]')).toBeNull()
  })

  it("never schedules autosave for a read-only tab, even when its buffer diverges", async () => {
    // 纵深防御：readOnly facet 挡正常编辑，但若未来出现新的变异路径把只读
    // buffer 弄脏，autosave 也不得把变化写回用户的 ≥50MiB 文件。
    const harness = createAppHarness(editor)
    seedHugeFile(harness)
    harness.renderApp({ autosaveMs: 20 })
    await harness.openFileTab("/huge.md", "huge body\n")
    harness.editorForTab(1).emit({ doc: "mutated", docChanged: true, pendingNormalization: null })
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 120)) })
    expect(harness.services.saveDocument).not.toHaveBeenCalled()
  })
})
