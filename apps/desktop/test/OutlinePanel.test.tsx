import { Profiler } from "react"
import { fireEvent, render, screen, act } from "@testing-library/react"
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest"
import type { EditorView } from "@codemirror/view"
import type { OutlineItem } from "@omd/engine"
import { createDocumentStore } from "../src/documentStore"
import { createEditor } from "../src/Editor"
import { createEditorStatusStore } from "../src/editorStatusStore"
import { createEditorRegistry } from "../src/editorRegistry"
import { INDEX_CHANGE_COALESCE_MS, createDocumentIndexClient } from "../src/documentIndexClient"
import { createOutlineController, useOutlineItems, type OutlineController } from "../src/outlineController"
import { AppOutlinePanel } from "../src/AppOutlinePanel"
import { OutlineList, OutlinePanel } from "../src/OutlinePanel"
import { createWorkspace } from "../src/workspace"

// happy-dom 无布局且其 scrollIntoView 不把元素作为实参（身份在 this 上）：
// 包装捕获 this，使断言可验证「滚的是哪个元素 + 什么选项」。
const scrollIntoView = vi.fn()
beforeAll(() => {
  Element.prototype.scrollIntoView = function scrollIntoViewCapture(
    this: Element,
    opts?: ScrollIntoViewOptions,
  ) {
    scrollIntoView(this, opts)
  } as typeof Element.prototype.scrollIntoView
})
afterEach(() => scrollIntoView.mockClear())

// 组件契约：条目点击跳转 onJump(from)；current 由 statusStore.head 驱动
// （outlineCurrentIndex 最深匹配节），aria-current 暴露给无障碍树。
const ITEMS: OutlineItem[] = [
  { level: 1, text: "Intro", from: 0 },
  { level: 2, text: "Deep", from: 8 },
  { level: 1, text: "Next", from: 20 },
]

function setup(head: number) {
  const store = createEditorStatusStore({ cursor: "1:1", head, mode: "live" })
  const onJump = vi.fn()
  render(<OutlineList items={ITEMS} statusStore={store} onJump={onJump} />)
  return { store, onJump }
}

const currentItem = () =>
  screen.getAllByRole("button").find(button => button.getAttribute("aria-current") === "location")

describe("OutlineList current-section tracking", () => {
  it("marks the deepest section containing the cursor and follows head updates", () => {
    const { store } = setup(10) // “Deep” 节内
    expect(currentItem()?.textContent).toBe("Deep")

    act(() => store.publish({ cursor: "1:1", head: 25, mode: "live" })) // 跳到 “Next” 节
    expect(currentItem()?.textContent).toBe("Next")

    act(() => store.publish({ cursor: "1:1", head: 4, mode: "live" })) // 回到 “Intro”
    expect(currentItem()?.textContent).toBe("Intro")
  })

  it("marks nothing before the first heading", () => {
    setup(0) // from=0 的标题节从 0 起，这里用带 preamble 的场景验证 -1：
    // items[0].from === 0 时 head=0 命中第一节；为覆盖 -1 分支另用负偏移不可行，
    // 改由 head 小于首标题 from 的文档形态覆盖 —— 见下一用例。
    expect(currentItem()?.textContent).toBe("Intro")
  })

  it("marks nothing when head precedes every heading", () => {
    const store = createEditorStatusStore({ cursor: "1:1", head: 0, mode: "live" })
    const preamble: OutlineItem[] = [{ level: 1, text: "H", from: 5 }]
    render(<OutlineList items={preamble} statusStore={store} onJump={vi.fn()} />)
    expect(currentItem()).toBeUndefined()
  })

  it("jumps by heading position on click", () => {
    const { onJump } = setup(0)
    fireEvent.click(screen.getByRole("button", { name: "Deep" }))
    expect(onJump).toHaveBeenCalledWith(8)
  })

  it("marks nothing while the outline is empty", () => {
    const store = createEditorStatusStore({ cursor: "1:1", head: 3, mode: "live" })
    render(<OutlineList items={[]} statusStore={store} onJump={vi.fn()} />)
    expect(screen.queryAllByRole("button")).toHaveLength(0)
  })
})

describe("OutlineList heading depth contract", () => {
  // Geometry is proven in e2e/outline-indent.spec.ts (happy-dom cannot resolve
  // clamp() over a custom property); this pins the TS → CSS input for every
  // Markdown heading level, with no per-level class left to fall out of sync.
  it("hands every heading level from H1 to H6 to CSS as --omd-outline-level", () => {
    const levels = [1, 2, 3, 4, 5, 6]
    const items: OutlineItem[] = levels.map(level => ({ level, text: `H${level}`, from: level * 10 }))
    render(<OutlineList items={items} current={-1} onJump={vi.fn()} />)
    const rows = screen.getAllByRole("button")
    expect(rows.map(row => row.style.getPropertyValue("--omd-outline-level"))).toEqual(levels.map(String))
    expect(rows.every(row => !/\blevel-\d/.test(row.className))).toBe(true)
  })
})

describe("OutlinePanel reveals the current item", () => {
  const MANY: OutlineItem[] = Array.from({ length: 40 }, (_, i) => ({
    level: 1,
    text: `H${i}`,
    from: i * 10,
  }))

  afterEach(() => scrollIntoView.mockClear())

  function setupPanel(head: number) {
    const store = createEditorStatusStore({ cursor: "1:1", head, mode: "live" })
    const { rerender } = render(
      <OutlinePanel items={MANY} statusStore={store} onJump={vi.fn()} />,
    )
    return { store, rerender }
  }

  it("scrolls the current item into view when the section changes", () => {
    const { store } = setupPanel(35 * 10) // 第 36 节
    const target = screen.getByRole("button", { name: "H35" })
    expect(target.getAttribute("aria-current")).toBe("location")
    expect(scrollIntoView).toHaveBeenCalledExactlyOnceWith(target, { block: "nearest" })
    // 同节内光标移动不触发新的滚动
    scrollIntoView.mockClear()
    act(() => store.publish({ cursor: "1:1", head: 35 * 10 + 3, mode: "live" }))
    expect(scrollIntoView).not.toHaveBeenCalled()
    // 换节才滚动
    act(() => store.publish({ cursor: "1:1", head: 8 * 10, mode: "live" }))
    expect(scrollIntoView).toHaveBeenCalledTimes(1)
  })

  it("does not scroll when there is no current section", () => {
    // 首标题 from=100：head 在其前 → current = -1，不滚动。
    const deferred = MANY.map(item => ({ ...item, from: item.from + 100 }))
    const store = createEditorStatusStore({ cursor: "1:1", head: 5, mode: "live" })
    render(<OutlinePanel items={deferred} statusStore={store} onJump={vi.fn()} />)
    expect(scrollIntoView).not.toHaveBeenCalled()
    act(() => store.publish({ cursor: "1:1", head: 112, mode: "live" })) // 进入首节
    expect(scrollIntoView).toHaveBeenCalledTimes(1)
  })

  it("does not re-scroll for the same section across item refreshes", () => {
    const { store, rerender } = setupPanel(20 * 10)
    scrollIntoView.mockClear()
    // 文档编辑后大纲条目对象重建，但 current 索引未变 → 不再滚动
    rerender(
      <OutlinePanel
        items={MANY.map(item => ({ ...item }))}
        statusStore={store}
        onJump={vi.fn()}
      />,
    )
    expect(scrollIntoView).not.toHaveBeenCalled()
  })

  it("re-arms the reveal after a tab switch remounts the panel (key change)", () => {
    // 同索引不同文档：切 tab 后 App 以 key 重挂面板，守卫归零，current 重新带入视野。
    const first = setupPanel(20 * 10)
    scrollIntoView.mockClear()
    const second = render(
      <OutlinePanel
        key="tab-2"
        items={MANY.map(item => ({ ...item, text: `${item.text}'` }))}
        statusStore={first.store}
        onJump={vi.fn()}
      />,
    )
    expect(scrollIntoView).toHaveBeenCalledTimes(1)
    second.unmount()
  })
})

// Zero-churn reactivity: the panel subscribes to the derived current-section
// index, so the status snapshot churning on every key press (cursor text) does
// not re-render the heading list unless the section actually changes.
describe("OutlineList subscribes to the current index", () => {
  it("does not re-render when the caret moves inside the same section", () => {
    const store = createEditorStatusStore({ cursor: "1:1", head: 10, mode: "live" })
    const commits = vi.fn()
    render(
      <Profiler id="outline" onRender={commits}>
        <OutlineList items={ITEMS} statusStore={store} onJump={vi.fn()} />
      </Profiler>,
    )
    expect(currentItem()?.textContent).toBe("Deep")
    commits.mockClear()

    act(() => store.publish({ cursor: "1:5", head: 12, mode: "live" }))
    expect(commits).not.toHaveBeenCalled()
    expect(currentItem()?.textContent).toBe("Deep")

    // Crossing into another heading still commits, so the guard is not a freeze.
    act(() => store.publish({ cursor: "2:1", head: 25, mode: "live" }))
    expect(commits).toHaveBeenCalled()
    expect(currentItem()?.textContent).toBe("Next")
  })
})

function ConnectedOutlinePanel(props: {
  controller: OutlineController
  statusStore: ReturnType<typeof createEditorStatusStore>
  onJump?: (from: number) => void
  onRender?: React.ProfilerOnRenderCallback
}) {
  const items = useOutlineItems(props.controller)
  const panel = (
    <OutlinePanel
      items={items}
      resolveCurrentIndex={props.controller.resolveCurrentIndex}
      mapOffset={props.controller.mapOffset}
      statusStore={props.statusStore}
      onJump={props.onJump ?? vi.fn()}
    />
  )
  return props.onRender ? <Profiler id="connected-outline" onRender={props.onRender}>{panel}</Profiler> : panel
}

describe("OutlinePanel stays stable while typing above a heading", () => {
  afterEach(() => { vi.useRealTimers() })

  it("does not flicker to the following heading or re-render when typing on the blank line above it", () => {
    vi.useFakeTimers()
    const doc = [
      "# 秒拍模式",
      "记录仪目录：",
      "DCIM_P 目录",
      "",
      "",
      "# Dashcam 架构设计调整",
    ].join("\n")

    const docStore = createDocumentStore(createWorkspace())
    const active = docStore.getActiveSession()
    const tabId = active.id
    const statusStore = createEditorStatusStore()
    const documentIndex = createDocumentIndexClient()
    let view!: EditorView
    const controller = createOutlineController({
      store: docStore,
      documentIndex,
    })

    const host = document.createElement("div")
    document.body.appendChild(host)
    view = createEditor(host, {
      doc,
      tabId,
      documentId: active.documentId,
      getDocPath: () => null,
      getDocumentId: () => active.documentId,
      onDocumentUpdate: update => {
        if (update.docChanged) {
          docStore.bumpDocVersion(update.tabId)
          const nextVersion = docStore.getDocVersion(update.tabId)
          if (update.changes) controller.mapChanges(update.tabId, nextVersion, update.changes)
          if (update.changeSet) {
            documentIndex.applyChanges({
              tabId: update.tabId,
              documentId: update.documentId,
              version: nextVersion,
              changes: update.changeSet,
              active: true,
              readDoc: () => view.state.doc,
            })
          }
        }
      },
      onStatusChange: status => statusStore.publish(status),
      onError: vi.fn(),
    })

    documentIndex.openDocument({
      tabId,
      documentId: active.documentId,
      version: 0,
      doc: view.state.doc,
      active: true,
      readDoc: () => view.state.doc,
    })
    controller.setPanelOpen(true)
    vi.advanceTimersByTime(10)
    const commits = vi.fn()
    const onJump = vi.fn()
    render(
      <ConnectedOutlinePanel
        controller={controller}
        statusStore={statusStore}
        onJump={onJump}
        onRender={commits}
      />,
    )

    // Place the caret on the blank line immediately above `# Dashcam 架构设计调整`.
    const blankLinePos = view.state.doc.line(5).from
    act(() => {
      view.dispatch({ selection: { anchor: blankLinePos } })
    })
    expect(currentItem()?.textContent).toBe("秒拍模式")
    commits.mockClear()

    // Type characters one by one before the debounced outline refresh runs.
    for (const ch of ["a", "b", "测", "试"]) {
      act(() => {
        const pos = view.state.selection.main.head
        view.dispatch({
          changes: { from: pos, to: pos, insert: ch },
          selection: { anchor: pos + ch.length },
        })
      })
      expect(currentItem()?.textContent).toBe("秒拍模式")
    }
    // Zero panel re-renders during the debounce window while staying in the same section.
    expect(commits).not.toHaveBeenCalled()

    // Clicking the following heading during the debounce window jumps to its live shifted offset.
    fireEvent.click(screen.getByRole("button", { name: "Dashcam 架构设计调整" }))
    expect(onJump).toHaveBeenLastCalledWith(view.state.doc.line(6).from)

    // Deleting characters back toward the line start also stays in the first section.
    act(() => {
      const pos = view.state.selection.main.head
      view.dispatch({
        changes: { from: pos - 2, to: pos, insert: "" },
        selection: { anchor: pos - 2 },
      })
    })
    expect(currentItem()?.textContent).toBe("秒拍模式")

    // After the debounce settles, the section must still be the first heading.
    act(() => { vi.advanceTimersByTime(INDEX_CHANGE_COALESCE_MS + 20) })
    expect(currentItem()?.textContent).toBe("秒拍模式")

    // Pressing Enter at the start of the second heading keeps the caret in that section.
    const secondHeadingFrom = view.state.doc.line(6).from
    act(() => {
      view.dispatch({ selection: { anchor: secondHeadingFrom } })
    })
    expect(currentItem()?.textContent).toBe("Dashcam 架构设计调整")
    act(() => {
      view.dispatch({
        changes: { from: secondHeadingFrom, to: secondHeadingFrom, insert: "\n" },
        selection: { anchor: secondHeadingFrom + 1 },
      })
    })
    expect(currentItem()?.textContent).toBe("Dashcam 架构设计调整")

    controller.dispose()
    documentIndex.dispose()
    view.destroy()
    host.remove()
  })

  it("renders full visible heading text in the outline for headings containing escapes and inline syntax", () => {
    vi.useFakeTimers()
    const doc = [
      "## First, pick where your agents live",
      "",
      "## 3\\. Write your own skills",
      "",
      "## See [my *guide*](https://example.com) now",
    ].join("\n")

    const docStore = createDocumentStore(createWorkspace())
    const active = docStore.getActiveSession()
    const tabId = active.id
    const statusStore = createEditorStatusStore()
    const documentIndex = createDocumentIndexClient({ coalesceMs: 0 })
    let view!: EditorView
    const controller = createOutlineController({
      store: docStore,
      documentIndex,
    })

    const host = document.createElement("div")
    document.body.appendChild(host)
    view = createEditor(host, {
      doc,
      tabId,
      documentId: active.documentId,
      getDocPath: () => null,
      getDocumentId: () => active.documentId,
      onDocumentUpdate: vi.fn(),
      onStatusChange: status => statusStore.publish(status),
      onError: vi.fn(),
    })

    documentIndex.openDocument({
      tabId,
      documentId: active.documentId,
      version: 0,
      doc: view.state.doc,
      active: true,
    })
    controller.setPanelOpen(true)
    vi.advanceTimersByTime(10)
    const onJump = vi.fn()
    render(
      <ConnectedOutlinePanel
        controller={controller}
        statusStore={statusStore}
        onJump={onJump}
      />,
    )

    expect(screen.getAllByRole("button").map(button => button.textContent)).toEqual([
      "First, pick where your agents live",
      "3. Write your own skills",
      "See my guide now",
    ])
    fireEvent.click(screen.getByRole("button", { name: "3. Write your own skills" }))
    expect(onJump).toHaveBeenCalledWith(doc.indexOf("## 3\\. Write your own skills"))

    controller.dispose()
    documentIndex.dispose()
    view.destroy()
    host.remove()
  })

  it("renders a degraded error message with a Retry button when indexing fails with no items", () => {
    const statusStore = createEditorStatusStore()
    const onRetry = vi.fn()
    render(
      <OutlinePanel
        items={[]}
        error="parse error"
        onRetry={onRetry}
        statusStore={statusStore}
        onJump={vi.fn()}
      />,
    )

    expect(screen.getByRole("status").textContent).toContain("Outline unavailable")
    fireEvent.click(screen.getByRole("button", { name: "Retry" }))
    expect(onRetry).toHaveBeenCalledTimes(1)
  })
})

describe("OutlinePanel subscription efficiency and collapsed shell", () => {
  it("subscribes to statusStore once per mounted OutlinePanel instead of twice", () => {
    const store = createEditorStatusStore({ cursor: "1:1", head: 10, mode: "live" })
    const subscribeSpy = vi.spyOn(store, "subscribe")
    render(<OutlinePanel items={ITEMS} statusStore={store} onJump={vi.fn()} />)
    expect(subscribeSpy).toHaveBeenCalledTimes(1)
  })

  it("keeps the outline landmark shell in DOM while closed without mounting OutlinePanel or subscribing to statusStore", () => {
    const docStore = createDocumentStore(createWorkspace())
    const documentIndex = createDocumentIndexClient({ coalesceMs: 0 })
    const controller = createOutlineController({ store: docStore, documentIndex })
    const statusStore = createEditorStatusStore({ cursor: "1:1", head: 0, mode: "live" })
    const subscribeSpy = vi.spyOn(statusStore, "subscribe")
    const registry = createEditorRegistry()

    try {
      const { rerender } = render(
        <AppOutlinePanel
          store={docStore}
          registry={registry}
          outline={controller}
          statusStore={statusStore}
          outlineOpen={false}
          onToggleOutline={vi.fn()}
        />,
      )

      const aside = document.getElementById("outline-panel")
      expect(aside).toBeTruthy()
      expect(aside?.classList.contains("is-hidden")).toBe(true)
      expect(aside?.querySelector(".outline")).toBeNull()
      expect(subscribeSpy).not.toHaveBeenCalled()

      rerender(
        <AppOutlinePanel
          store={docStore}
          registry={registry}
          outline={controller}
          statusStore={statusStore}
          outlineOpen={true}
          onToggleOutline={vi.fn()}
        />,
      )

      expect(aside?.querySelector(".outline")).toBeTruthy()
      expect(subscribeSpy).toHaveBeenCalledTimes(1)
    } finally {
      controller.dispose()
      documentIndex.dispose()
    }
  })
})
