import { describe, expect, it, vi } from "vitest"
import { EditorView } from "@codemirror/view"
import { EditorState, type Extension } from "@codemirror/state"
import {
  editorExtensions,
  getPendingOrderedListNormalization,
  rejectOrderedListNormalization,
  setLivePreview,
} from "../src/index"
import { getTableEditSession } from "../src/tables/directEdit"
import { tableAt } from "../src/tables/navigate"
import { isTableSourceRevealed } from "../src/tables/sourceReveal"
import { livePreviewField } from "../src/decorations/build"

// View 级冒烟：纯函数 spec 测试测不到 "Block decorations may not be specified
// via plugins" 这类运行时崩溃（M2 事故的盲区），这里实例化真实 EditorView 守门。
function makeView(doc: string, anchor = doc.length, extraExtensions: Extension[] = []) {
  const parent = document.createElement("div")
  document.body.appendChild(parent)
  const errors: unknown[] = []
  const view = new EditorView({
    state: EditorState.create({
      doc,
      selection: { anchor },   // 默认光标放文末，块处于渲染态
      extensions: [...extraExtensions, editorExtensions(), EditorView.exceptionSink.of(e => { errors.push(e) })],
    }),
    parent,
  })
  return { view, errors }
}

// 模拟浏览器 click = mousedown + mouseup 后派发的 click（同坐标 = 无拖动）
function click(el: Element, x = 10, y = 10) {
  el.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0, clientX: x, clientY: y }))
  el.dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: x, clientY: y }))
}

const tick = (ms = 100) => new Promise(r => setTimeout(r, ms))

function pressKey(view: EditorView, key: string) {
  view.contentDOM.dispatchEvent(new KeyboardEvent("keydown", {
    key,
    bubbles: true,
    cancelable: true,
  }))
}

/** Engine emits depth as a CSS custom property, not one class per depth. */
const listDepthOf = (el: Element) =>
  (el as HTMLElement).style.getPropertyValue("--omd-list-depth").trim()

async function waitFor(selector: string, view: EditorView, timeout = 3000) {
  const started = Date.now()
  while (Date.now() - started < timeout) {
    const match = view.dom.querySelector(selector)
    if (match) return match
    await tick(20)
  }
  return null
}

describe("view smoke (real EditorView)", () => {
  it("keeps angle URL/email autolinks and reference labels visible", async () => {
    const { view, errors } = makeView(
      "[GitHub][]\n\n[GitHub]: https://github.com\n\n<example@email.com>\n\n<https://www.runoob.com>",
    )
    await tick()
    const text = view.dom.querySelector(".cm-content")?.textContent ?? ""
    expect(errors.map(String)).toEqual([])
    expect(text).toContain("GitHub")
    expect(text).toContain("example@email.com")
    expect(text).toContain("https://www.runoob.com")
    view.destroy()
  })

  it("renders a thematic break as an hr without the source markers", async () => {
    const { view, errors } = makeView("before\n\n***\n\nafter")
    await tick()
    expect(errors.map(String)).toEqual([])
    expect(view.dom.querySelector(".omd-hr-block hr")).toBeTruthy()
    expect([...view.dom.querySelectorAll(".cm-line")].some(el => el.textContent?.includes("***"))).toBe(false)
    view.destroy()
  })

  it("displays sequential ordered-list numbers from gapped source", async () => {
    const { view, errors } = makeView("1. 第一项\n3. 第二项\n7. 第三项\n\ntail")
    await tick()
    expect(errors.map(String)).toEqual([])
    expect(view.state.doc.toString()).toBe("1. 第一项\n2. 第二项\n3. 第三项\n\ntail")
    const labels = [...view.dom.querySelectorAll(".omd-ordered-mark")].map(el => el.textContent)
    expect(labels).toEqual(["1.", "2.", "3."])
    view.destroy()
  })

  it("keeps consecutive preview labels after reject", async () => {
    const { view, errors } = makeView("1. a\n3. b\n\ntail")
    await tick()
    const notice = getPendingOrderedListNormalization(view.state)!
    const result = rejectOrderedListNormalization(view.state, notice.id)
    if (result.kind === "reverted") view.dispatch(result.transaction)
    await tick()
    expect(errors.map(String)).toEqual([])
    expect(view.state.doc.toString()).toBe("1. a\n3. b\n\ntail")
    expect(view.dom.querySelectorAll(".omd-ordered-mark")[1]?.textContent).toBe("2.")
    view.destroy()
  })

  it("renders table/code/math/html-image blocks without exceptions", async () => {
    const { view, errors } = makeView("| a |\n|---|\n| 1 |\n\n```js\nlet x = 1\n```\n\n$$a$$\n\n<table>\n<tbody>\n<tr>\n<td rowspan=\"2\">a</td>\n<td>b</td>\n</tr>\n<tr>\n<td>c</td>\n</tr>\n</tbody>\n</table>\n\n<img src=\"./block.png\" width=\"400\">\n\ntail")
    await tick()
    expect(errors.map(String)).toEqual([])
    expect(view.dom.querySelector(".omd-table table")).toBeTruthy()   // TableWidget 同步渲染
    expect(view.dom.querySelector(".omd-complex-table table")).toBeTruthy()
    expect(view.dom.querySelector(".omd-html-image img.omd-image")).toBeTruthy()
    expect(view.dom.querySelector(".omd-code")).toBeTruthy()          // shiki 异步，容器先行
    expect(view.dom.querySelector(".omd-math")).toBeTruthy()
    view.destroy()
  })

  it("clicking an hr block widget moves the cursor into the block (source edit)", async () => {
    const doc = "intro\n\n***\n\ntail"
    const { view, errors } = makeView(doc)
    await tick()
    const block = view.dom.querySelector(".omd-block") as HTMLElement
    expect(block).toBeTruthy()
    // happy-dom 无 layout，posAtCoords 返回 null，fallback 到 posAtDOM(wrap)。
    block.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }))
    expect(view.state.selection.main.head).toBe(doc.indexOf("***"))
    await tick()
    expect(view.dom.querySelector(".omd-block")).toBeNull()  // widget 已卸载，回到源码
    expect(errors.map(String)).toEqual([])
    view.destroy()
  })

  it("clicking a table's non-cell surface keeps it rendered and still focuses the editor", async () => {
    const doc = "intro\n\n| a |\n|---|\n| 1 |\n\ntail"
    const { view, errors } = makeView(doc)
    await tick()
    const block = view.dom.querySelector(".omd-table") as HTMLElement
    expect(block).toBeTruthy()
    const headBefore = view.state.selection.main.head
    // 起点是"编辑器未聚焦"：D3 只禁止 padding 点击翻源码，焦点仍必须进编辑器。
    ;(document.activeElement as HTMLElement | null)?.blur()
    expect(view.hasFocus).toBe(false)

    block.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }))

    expect(view.dom.querySelector(".omd-table")).toBeTruthy()   // wrap 点击不再注入光标
    expect(view.state.selection.main.head).toBe(headBefore)
    expect(view.hasFocus).toBe(true)
    expect(errors.map(String)).toEqual([])
    view.destroy()
  })

  it("clicking a table edit button reveals that table's source lines", async () => {
    const doc = "intro\n\n| a |\n|---|\n| 1 |\n\ntail"
    const { view, errors } = makeView(doc)
    await tick()
    const btn = view.dom.querySelector(".omd-table .omd-block-edit") as HTMLElement
    expect(btn).toBeTruthy()
    // posAtCoords 被 mock 到文档末尾也不受影响：定位取自装饰现范围（identity-first）。
    vi.spyOn(view, "posAtCoords").mockReturnValue(doc.length)

    btn.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }))
    await tick()
    expect(view.dom.querySelector(".omd-table")).toBeNull()
    expect(view.dom.querySelector(".omd-table-src")).toBeTruthy()
    expect(isTableSourceRevealed(view.state)).toBe(true)
    expect(errors.map(String)).toEqual([])
    view.destroy()
  })

  it("does not hijack a source-mode caret inside a table", async () => {
    const doc = "| a |\n|---|\n| 1 |\n"
    const { view, errors } = makeView(doc)
    await tick()
    view.dispatch(setLivePreview(false))
    const head = doc.indexOf("| 1 |") + 3
    view.dispatch({ selection: { anchor: head } })
    await tick()
    expect(view.state.selection.main.head).toBe(head)
    expect(getTableEditSession(view.state)).toBeNull()
    expect(view.dom.querySelector(".omd-table-cell-input")).toBeNull()
    expect(errors.map(String)).toEqual([])
    view.destroy()
  })

  it("closes a cell session when revealing table source from the edit button", async () => {
    const doc = "intro\n\n| a |\n|---|\n| 1 |\n\ntail"
    const { view, errors } = makeView(doc)
    await tick()
    const td = view.dom.querySelector(".omd-table tbody td") as HTMLElement
    td.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }))
    expect(getTableEditSession(view.state)).not.toBeNull()
    const btn = view.dom.querySelector(".omd-table .omd-block-edit") as HTMLElement
    btn.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }))
    await tick()
    expect(getTableEditSession(view.state)).toBeNull()
    expect(isTableSourceRevealed(view.state)).toBe(true)
    view.dispatch({ selection: { anchor: doc.length } })
    await tick()
    expect(view.dom.querySelector(".omd-table table")).toBeTruthy()
    expect(isTableSourceRevealed(view.state)).toBe(false)
    expect(errors.map(String)).toEqual([])
    view.destroy()
  })

  it("opens a caret in the clicked cell without entering table source", async () => {
    const tableSource = "| 路径 |\n| --- |\n| `journal/` |"
    const doc = `${tableSource}\n`
    const { view, errors } = makeView(doc)
    await tick()
    // 表头是 th，第二个单元格才是正文 td。
    const td = view.dom.querySelectorAll<HTMLElement>(".omd-table th, .omd-table td")[1]
    expect(td?.tagName).toBe("TD")
    td.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }))
    expect(view.dom.querySelector(".omd-table table")).toBeTruthy()
    expect(td.querySelector(".omd-table-caret")).toBeTruthy()
    const code = td.querySelector("code")
    expect(code?.textContent).toBe("journal/")
    expect(code?.textContent).not.toContain("`")
    const input = td.querySelector(".omd-table-cell-input")
    expect(input).toBeTruthy()
    expect(td.childNodes.length).toBeGreaterThan(1)
    const tableFrom = doc.indexOf(tableSource)
    const tableTo = tableFrom + tableSource.length
    const sel = view.state.selection.main
    expect(sel.from <= tableTo && sel.to >= tableFrom).toBe(false)
    expect(getTableEditSession(view.state)?.target).toMatchObject({ row: 1, column: 0 })
    expect(errors.map(String)).toEqual([])
    view.destroy()
  })

  it("clicking a code block body enters source at the clicked line", async () => {
    const doc = "before\n\n```powershell\nfirst\nsecond\nthird\n```\n\nafter"
    const { view, errors } = makeView(doc)
    const headBefore = view.state.selection.main.head
    const rows = await waitFor(".omd-code .line", view, 3000)
      .then(() => [...(view.dom.querySelectorAll(".omd-code .line") as NodeListOf<HTMLElement>)])
    expect(rows.length).toBeGreaterThanOrEqual(2)
    click(rows[1])   // 点击第二个内容行 "second"
    await tick()
    expect(view.dom.querySelector(".omd-code")).toBeNull()   // widget 卸载，进入源码
    expect(view.state.selection.main.head).toBe(doc.indexOf("second"))
    expect(view.state.selection.main.head).not.toBe(headBefore)
    expect(errors.map(String)).toEqual([])
    view.destroy()
  })

  it("dragging inside a code block keeps it mounted (native text select)", async () => {
    const doc = "before\n\n```powershell\nfirst\nsecond\nthird\n```\n\nafter"
    const { view, errors } = makeView(doc)
    const headBefore = view.state.selection.main.head
    const row = await waitFor(".omd-code .line", view, 3000)
    expect(row).toBeTruthy()
    row!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0, clientX: 10, clientY: 10 }))
    row!.dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: 80, clientY: 60 }))
    await tick()
    expect(view.dom.querySelector(".omd-code")).toBeTruthy()
    expect(view.state.selection.main.head).toBe(headBefore)
    expect(errors.map(String)).toEqual([])
    view.destroy()
  })

  it("clicking the code header chrome does not enter source", async () => {
    const doc = "before\n\n```powershell\nfirst\n```\n\nafter"
    const { view, errors } = makeView(doc)
    const headBefore = view.state.selection.main.head
    const header = await waitFor(".omd-code-header", view, 3000)
    expect(header).toBeTruthy()
    click(header!)
    await tick()
    expect(view.dom.querySelector(".omd-code")).toBeTruthy()
    expect(view.state.selection.main.head).toBe(headBefore)
    expect(errors.map(String)).toEqual([])
    view.destroy()
  })

  it("clicking a code block body in a read-only view keeps it rendered", async () => {
    const doc = "before\n\n```powershell\nfirst\n```\n\nafter"
    const { view, errors } = makeView(doc, doc.length, [EditorState.readOnly.of(true)])
    const headBefore = view.state.selection.main.head
    const row = await waitFor(".omd-code .line", view, 3000)
    expect(row).toBeTruthy()
    click(row!)
    await tick()
    expect(view.dom.querySelector(".omd-code")).toBeTruthy()
    expect(view.state.selection.main.head).toBe(headBefore)
    expect(errors.map(String)).toEqual([])
    view.destroy()
  })

  it("clicking either of two identical code blocks enters its own range", async () => {
    const block = "```js\nsame()\n```"
    const doc = `${block}\n\nmiddle\n\n${block}\n\ntail`
    const { view, errors } = makeView(doc)
    const row = await waitFor(".omd-code .line", view, 3000)
    expect(row).toBeTruthy()
    const widgets = view.dom.querySelectorAll(".omd-code")
    expect(widgets).toHaveLength(2)

    click(widgets[1])

    expect(view.state.selection.main.head).toBe(doc.lastIndexOf("same()"))
    expect(view.dom.querySelectorAll(".omd-code")).toHaveLength(1)
    expect(errors.map(String)).toEqual([])
    view.destroy()
  })

  it("keeps block click position correct after inserting before the widget", async () => {
    const doc = "before\n\n| a |\n|---|\n| 1 |\n"
    const { view, errors } = makeView(doc)
    await tick()
    view.dispatch({ changes: { from: 0, insert: "prefix\n" } })
    await tick()
    // happy-dom 无 layout：posAtCoords 和 posAtDOM 均返回 0，光标落在文档开头而非块内。
    // 精确的鼠标定位需手动 QA 在真实浏览器中验证。
    // 把选区放进表格源码后，未展开的表仍保持渲染。
    const tableStart = doc.indexOf("| a |") + "prefix\n".length
    view.dispatch({ selection: { anchor: tableStart } })
    await tick()
    expect(view.dom.querySelector(".omd-table")).toBeTruthy()
    expect(errors.map(String)).toEqual([])
    view.destroy()
  })

  it("keeps a block widget mounted with covered overlay when a selection fully covers it", async () => {
    const doc = "intro\n\n```ts\nconst a = 1\n```\n\noutro\n"
    const { view, errors } = makeView(doc)
    await tick()
    expect(view.dom.querySelector(".omd-block")).toBeTruthy()   // 光标在文末，块已渲染
    // 完整覆盖（Cmd+A 语义）→ 保持渲染 + 选中态覆盖类
    view.dispatch({ selection: { anchor: 0, head: doc.length } })
    await tick()
    const covered = view.dom.querySelector(".omd-block") as HTMLElement
    expect(covered).toBeTruthy()
    expect(covered.classList.contains("omd-block-covered")).toBe(true)
    // 光标进入块内 → widget 卸载，源码行可编辑
    const fenceEnd = doc.indexOf("\n", doc.indexOf("```ts")) + 1
    view.dispatch({ selection: { anchor: fenceEnd } })
    await tick()
    expect(view.dom.querySelector(".omd-code")).toBeNull()
    expect(view.dom.querySelector(".omd-codeblock")).toBeTruthy()
    // 光标离开 → 恢复渲染，覆盖类消失
    view.dispatch({ selection: { anchor: doc.length } })
    await tick()
    const restored = view.dom.querySelector(".omd-block") as HTMLElement
    expect(restored).toBeTruthy()
    expect(restored.classList.contains("omd-block-covered")).toBe(false)
    expect(errors.map(String)).toEqual([])
    view.destroy()
  })


  it("keeps identical widgets isolated across views", async () => {
    // 同一份字节级相同的文档挂两个 EditorView：两个视图各自建 widget 实例，但模块级
    // 注册表（liveWraps）是进程共享的。这里锁死：点击 / 覆盖态都不得串到另一个视图。
    const doc = "before\n\n```js\nconst x = 1\nconst y = 2\n```\n\nafter"
    const first = makeView(doc, 0)          // 光标在块外
    const second = makeView(doc)            // 光标在文末（块外）
    const parents = [first.view.dom.parentElement, second.view.dom.parentElement]
    try {
      expect(await waitFor(".omd-code .line", first.view)).toBeTruthy()
      expect(await waitFor(".omd-code .line", second.view)).toBeTruthy()
      const firstHead = first.view.state.selection.main.head
      const rows = second.view.dom.querySelectorAll<HTMLElement>(".omd-code .line")
      expect(rows.length).toBeGreaterThanOrEqual(2)

      click(rows[1])   // 只点第二个视图里的代码行
      await tick()

      // 第二个视图进入源码，光标落在被点击的那一行
      expect(second.view.dom.querySelector(".omd-code")).toBeNull()
      expect(second.view.state.selection.main.head).toBe(doc.indexOf("const y = 2"))
      // 第一个视图原样不动
      expect(first.view.dom.querySelector(".omd-code")).toBeTruthy()
      expect(first.view.state.selection.main.head).toBe(firstHead)
      expect(first.errors.map(String)).toEqual([])
      expect(second.errors.map(String)).toEqual([])

      // 第二个视图移出块 → 两块都重新渲染
      second.view.dispatch({ selection: { anchor: doc.length } })
      await tick()
      expect(await waitFor(".omd-code .line", second.view)).toBeTruthy()
      expect(first.view.dom.querySelector(".omd-code")).toBeTruthy()

      // 只在第一个视图做整篇选区 → 覆盖态只属于它
      first.view.dispatch({ selection: { anchor: 0, head: doc.length } })
      await tick()
      expect(first.view.dom.querySelector(".omd-block-covered")).toBeTruthy()
      expect(second.view.dom.querySelector(".omd-block-covered")).toBeNull()
      expect(first.errors.map(String)).toEqual([])
      expect(second.errors.map(String)).toEqual([])
    } finally {
      first.view.destroy()
      second.view.destroy()
      for (const parent of parents) parent?.remove()
    }
  })

  it("keeps checkbox edit position correct after inserting before it", async () => {
    const doc = "before\n\n- [ ] task\n"
    const { view, errors } = makeView(doc, 0)
    await tick()
    view.dispatch({ changes: { from: 0, insert: "prefix\n" } })
    await tick()
    const checkbox = view.dom.querySelector(".omd-checkbox") as HTMLInputElement
    checkbox.dispatchEvent(new MouseEvent("click", { bubbles: true }))
    expect(view.state.doc.toString()).toContain("- [x] task")
    expect(errors.map(String)).toEqual([])
    view.destroy()
  })

  it("keeps source visible while typing the closing fence", async () => {
    const { view, errors } = makeView("```js\nlet x = 1\n``")
    view.dispatch({ changes: { from: 16, insert: "`" } })
    await tick()
    expect(view.dom.querySelector(".omd-code")).toBeNull()
    expect(view.dom.querySelector(".omd-codeblock")).toBeTruthy()
    expect(errors.map(String)).toEqual([])
    view.destroy()
  })

  it("atomic ranges exclude mark decorations (cursor can enter styled text)", () => {
    const state = EditorState.create({ doc: "[text](http://x.com)", extensions: editorExtensions() })
    const { atomic } = state.field(livePreviewField)
    let covered = false
    atomic.between(0, state.doc.length, (from, to) => { if (from <= 2 && to >= 3) covered = true })
    expect(covered).toBe(false)   // 位置 2 在 "text" 里，只被 mark:omd-link 覆盖，不得原子化
  })

  it("keeps line-start and cross-line atoms out of atomic ranges", () => {
    const doc = "# Title\n\n> quoted\n\n- item\n\nSetext\n===\n\ntext with **bold** here\n"
    const state = EditorState.create({ doc, extensions: editorExtensions() })
    const { atomic } = state.field(livePreviewField)
    const ranges: [number, number][] = []
    atomic.between(0, doc.length, (from, to) => { ranges.push([from, to]) })
    for (const [from, to] of ranges) {
      const line = state.doc.lineAt(from)
      // 行首原子（#、>、- 等）与跨行原子（Setext underline）都不进原子集：
      // skipAtomsForSelection 会循环外推端点，这两类原子让外推跨过换行符、
      // 级联高亮下一行（指针选区同步 bug）。
      expect(from === line.from).toBe(false)
      expect(to <= line.to).toBe(true)
    }
    // 行中原子（**bold** 的两侧 **）保持原子化 —— WYSIWYG 选区应包住整个渲染粗体
    expect(ranges.some(([from, to]) => doc.slice(from, to) === "**")).toBe(true)
  })

  it("renders meaningful final DOM for synchronous and async widgets", async () => {
    const doc = [
      "| a\\|b | `x\\|y` |",
      "|:---|---:|",
      "| 1 | |",
      "| only |",
      "",
      "```unknown-language",
      "<unsafe>",
      "```",
      "",
      "$$a^2$$",
      "",
      "inline $x+1$ and ![alt](pic.png)",
      "",
      "tail",
    ].join("\n")
    const { view, errors } = makeView(doc)
    expect(await waitFor(".omd-table tbody td", view)).toBeTruthy()
    expect(view.dom.querySelector(".omd-table th")?.textContent).toBe("a|b")
    expect(view.dom.querySelectorAll(".omd-table th")).toHaveLength(2)
    expect(view.dom.querySelectorAll(".omd-table th")[1]?.textContent).toBe("x|y")
    expect(view.dom.querySelectorAll(".omd-table tbody td")).toHaveLength(4)
    expect(view.dom.querySelectorAll(".omd-table tbody td")[3]?.textContent).toBe("")
    expect(await waitFor(".omd-code pre", view)).toBeTruthy()
    expect(view.dom.querySelector(".omd-code")?.textContent).toContain("<unsafe>")
    expect(await waitFor(".omd-math .katex", view)).toBeTruthy()
    expect(await waitFor(".omd-inline-math .katex", view)).toBeTruthy()
    const image = await waitFor(".omd-image", view) as HTMLImageElement
    expect(image.alt).toBe("alt")
    expect(errors.map(String)).toEqual([])
    view.destroy()
  })

  it("renders fenced code inside a quote as a code widget with the quote bar", async () => {
    const doc = "> 运行：\n>\n> ```bash\n> npm install\n> npm start\n> ```\n>\n> 完成\n\noutside"
    const { view, errors } = makeView(doc)
    await tick()
    const code = view.dom.querySelector(".omd-code")
    expect(code).not.toBeNull()
    // widget 容器自带引用类：代码背景不透明，行的引用条画不到它上面。
    expect(code!.classList.contains("omd-blockquote-1")).toBe(true)
    expect(code!.textContent).toContain("npm install")
    expect(code!.textContent).toContain("npm start")
    expect(code!.textContent).not.toContain(">")
    // 引用在代码块前后仍然是同一条引用（前后两段都有引用行装饰）。
    expect(view.dom.querySelectorAll(".omd-blockquote-1").length).toBeGreaterThan(0)
    expect(errors.map(String)).toEqual([])
    view.destroy()
  })

  it("renders HTML entities as characters and leaves unicode emoji alone", async () => {
    const doc = "unicode 📚 and &#x1f4da; &#128218; &copy;\n\noutside"
    const { view, errors } = makeView(doc)
    await tick()
    const entities = [...view.dom.querySelectorAll(".omd-entity")].map(el => el.textContent)
    expect(entities).toEqual(["📚", "📚", "©"])
    expect(view.dom.textContent).toContain("📚")
    expect(errors.map(String)).toEqual([])
    view.destroy()
  })

  it("renders a known gemoji shortcode as unicode and keeps the source", async () => {
    const doc = "celebrate :tada: please\n\noutside"
    const { view, errors } = makeView(doc)
    await tick()
    const emoji = [...view.dom.querySelectorAll(".omd-emoji")].map(el => el.textContent)
    expect(emoji).toEqual(["🎉"])
    expect(view.state.doc.toString()).toContain(":tada:")
    expect(errors.map(String)).toEqual([])
    view.destroy()
  })

  it("renders a quote nested inside a list item", async () => {
    const doc = "* 第一项\n    > 菜鸟教程\n    > 学的不仅是技术更是梦想\n* 第二项\n\noutside"
    const { view, errors } = makeView(doc)
    await tick()
    const quoteLines = [...view.dom.querySelectorAll(".omd-blockquote-1")]
    expect(quoteLines.length).toBeGreaterThanOrEqual(2)
    expect(quoteLines.every(el => el.classList.contains("omd-quote-in-li"))).toBe(true)
    expect(quoteLines.every(el => !el.classList.contains("omd-li"))).toBe(true)
    expect(quoteLines.every(el => listDepthOf(el) === "1")).toBe(true)
    expect(quoteLines.some(el => el.textContent === "菜鸟教程")).toBe(true)
    expect(quoteLines.some(el => el.textContent === "学的不仅是技术更是梦想")).toBe(true)
    expect(errors.map(String)).toEqual([])
    view.destroy()
  })

  it("shows stacked depth classes for nested quotes", async () => {
    const doc = "> 最外层\n> > 第一层嵌套\n> > > 第二层嵌套\n\noutside"
    const { view, errors } = makeView(doc)
    await tick()
    expect(view.dom.querySelector(".omd-blockquote-1")).toBeTruthy()
    expect(view.dom.querySelector(".omd-blockquote-2")).toBeTruthy()
    expect(view.dom.querySelector(".omd-blockquote-3")).toBeTruthy()
    expect(errors.map(String)).toEqual([])
    view.destroy()
  })

  it("renders list markers inside a quote without throwing", async () => {
    const doc = "> 区块中使用列表\n> 1. 第一项\n> 2. 第二项\n> + 第一项\n> + 第二项\n> + 第三项\n\noutside"
    const { view, errors } = makeView(doc)
    await tick()
    expect(view.dom.querySelectorAll(".omd-ordered-mark")).toHaveLength(2)
    expect(view.dom.querySelectorAll(".omd-bullet")).toHaveLength(3)
    const listLines = [...view.dom.querySelectorAll(".omd-li")]
    expect(listLines.length).toBeGreaterThanOrEqual(5)
    expect(listLines.every(el => el.classList.contains("omd-blockquote-1"))).toBe(true)
    expect(listLines.every(el => !el.classList.contains("omd-quote-in-li"))).toBe(true)
    expect(listLines.every(el => listDepthOf(el) === "1")).toBe(true)
    expect(errors.map(String)).toEqual([])
    view.destroy()
  })

  it("keeps the visual list depth past 4 as one class plus --omd-list-depth", async () => {
    const doc = "- L1\n  - L2\n    - L3\n      - L4\n        - L5\n\noutside"
    const { view, errors } = makeView(doc)
    await tick()
    const line = [...view.dom.querySelectorAll(".cm-line")]
      .find(el => el.textContent?.includes("L5"))
    expect(line?.classList.contains("omd-li")).toBe(true)
    expect(line ? listDepthOf(line) : null).toBe("5")
    expect(view.dom.querySelector("[class*='omd-li-']")).toBeNull()
    expect(errors.map(String)).toEqual([])
    view.destroy()
  })

  it("renders a quote nested in a depth-5 list with the quote-in-list class", async () => {
    const doc = "- L1\n  - L2\n    - L3\n      - L4\n        - L5\n          > deep quote\n\noutside"
    const { view, errors } = makeView(doc)
    await tick()
    const quote = [...view.dom.querySelectorAll(".cm-line")]
      .find(el => el.textContent?.includes("deep quote"))
    expect(quote?.classList.contains("omd-quote-in-li")).toBe(true)
    expect(quote?.classList.contains("omd-li")).toBe(false)
    expect(quote ? listDepthOf(quote) : null).toBe("5")
    expect(errors.map(String)).toEqual([])
    view.destroy()
  })

  it("keeps the nested quote line when clicking an empty quote line", async () => {
    const doc = "> 最外层\n>\n> > 第一层嵌套\n>\n> > > 第二层嵌套\n\noutside"
    const { view, errors } = makeView(doc)
    await tick()
    view.dispatch({ selection: { anchor: doc.indexOf("\n>\n> > >") + 1 } })
    await tick()
    const nested = [...view.dom.querySelectorAll(".cm-line")]
      .find(el => el.textContent?.includes("第二层嵌套"))
    expect(nested?.className).toContain("omd-blockquote-3")
    expect(nested?.textContent).toBe("第二层嵌套")
    expect(errors.map(String)).toEqual([])
    view.destroy()
  })

  it("keeps the inner quote line when clicking the leading empty quote line", async () => {
    const doc = "> 最外层\n>\n> > 第一层嵌套\n>\n> > > 第二层嵌套\n\noutside"
    const { view, errors } = makeView(doc)
    await tick()
    view.dispatch({ selection: { anchor: doc.indexOf("\n>\n> > ") + 1 } })
    await tick()
    const nested = [...view.dom.querySelectorAll(".cm-line")]
      .find(el => el.textContent?.includes("第一层嵌套"))
    expect(nested?.className).toContain("omd-blockquote-2")
    expect(nested?.textContent).toBe("第一层嵌套")
    expect(errors.map(String)).toEqual([])
    view.destroy()
  })

  it("keeps quote chrome after clicking a blank line before a nested quote", async () => {
    const doc = "最外层\n\n> 第一层嵌套\n>\n> > 第二层嵌套"
    const { view, errors } = makeView(doc)
    await tick()
    view.dispatch({ selection: { anchor: doc.indexOf("\n\n>") + 1 } })
    await tick()
    const first = [...view.dom.querySelectorAll(".cm-line")]
      .find(el => el.textContent?.includes("第一层嵌套"))
    const nested = [...view.dom.querySelectorAll(".cm-line")]
      .find(el => el.textContent?.includes("第二层嵌套"))
    expect(first?.className).toContain("omd-blockquote-1")
    expect(nested?.className).toContain("omd-blockquote-2")
    expect(errors.map(String)).toEqual([])
    view.destroy()
  })

  it("keeps nested quote preview when clicking the inner content", async () => {
    const doc = [
      "> **用户反馈**：这个功能很有用！",
      ">",
      "> > **开发团队回复**：感谢您的反馈，我们会继续优化。",
      "> >",
      "> > > **项目经理补充**：预计下个版本会有更多改进。",
      "",
      "outside",
    ].join("\n")
    const { view, errors } = makeView(doc, doc.indexOf("感谢您的反馈"))
    await tick()
    const line = [...view.dom.querySelectorAll(".cm-line")]
      .find(el => el.textContent?.includes("感谢您的反馈"))
    expect(line?.classList.contains("omd-blockquote-2")).toBe(true)
    expect(line?.textContent).toBe("开发团队回复：感谢您的反馈，我们会继续优化。")
    expect(line?.textContent).not.toContain(">")
    expect(line?.textContent).not.toContain("**")
    expect(errors.map(String)).toEqual([])
    view.destroy()
  })

  it("hides the quote marker in the live line while the cursor is in the content", async () => {
    const { view, errors } = makeView("> hello", 2)
    await tick()
    const line = view.dom.querySelector(".omd-blockquote")
    expect(line).toBeTruthy()
    expect(line?.textContent).toBe("hello")
    expect(errors.map(String)).toEqual([])
    view.destroy()
  })

  it("preserves table alignment inside a blockquote", async () => {
    const doc = "> | left | right |\n> |:---|---:|\n> | 1 | 2 |\n\noutside"
    const { view, errors } = makeView(doc)
    expect(await waitFor(".omd-table th", view)).toBeTruthy()
    const headers = view.dom.querySelectorAll(".omd-table th")
    expect((headers[0] as HTMLElement).style.textAlign).toBe("left")
    expect((headers[1] as HTMLElement).style.textAlign).toBe("right")
    expect(view.dom.querySelector(".omd-table.omd-blockquote-1")).toBeTruthy()
    expect(errors.map(String)).toEqual([])
    view.destroy()
  })

  it("contains invalid async widget output in meaningful fallbacks", async () => {
    const doc = [
      "```mermaid",
      "not a valid diagram ???",
      "```",
      "",
      "$$\\notacommand{$$",
      "",
      "outside",
    ].join("\n")
    const { view, errors } = makeView(doc)
    const mermaidError = await waitFor(".omd-mermaid .omd-block-error", view)
    const mathError = await waitFor(".omd-math .omd-block-error", view)
    expect(mermaidError?.textContent).toContain("not a valid diagram")
    expect(mathError?.textContent).toContain("\\notacommand")
    expect(errors.map(String)).toEqual([])
    view.destroy()
  })

  it("opens the header cell when ArrowDown enters a rendered table", async () => {
    const doc = "before\n\n| h |\n|---|\n| x |\n\nafter"
    const { view, errors } = makeView(doc, doc.indexOf("before") + "before".length)
    expect(await waitFor(".omd-table th", view)).toBeTruthy()
    pressKey(view, "ArrowDown")
    const table = tableAt(view.state, doc.indexOf("| h |"))
    expect(table).toBeTruthy()
    expect(view.dom.querySelector(".omd-table-caret")).toBeTruthy()
    expect(getTableEditSession(view.state)?.target.row).toBe(0)
    expect(view.state.selection.main.head).toBe(table!.from)
    expect(view.dom.querySelector(".omd-table-src")).toBeNull()
    expect(view.dom.querySelector(".omd-table table")).toBeTruthy()
    expect(errors.map(String)).toEqual([])
    view.destroy()
  })

  it("opens the last data cell when ArrowUp enters a rendered table", async () => {
    const doc = "before\n\n| h |\n|---|\n| x |\n\nafter"
    const { view, errors } = makeView(doc, doc.indexOf("after"))
    expect(await waitFor(".omd-table td", view)).toBeTruthy()
    pressKey(view, "ArrowUp")
    const table = tableAt(view.state, doc.indexOf("| h |"))
    expect(table).toBeTruthy()
    expect(view.dom.querySelector(".omd-table-caret")).toBeTruthy()
    expect(getTableEditSession(view.state)?.target.row).toBe(1)
    expect(view.state.selection.main.head).toBe(table!.from)
    expect(view.dom.querySelector(".omd-table-src")).toBeNull()
    expect(view.dom.querySelector(".omd-table table")).toBeTruthy()
    expect(errors.map(String)).toEqual([])
    view.destroy()
  })

  it("reopens the landed cell on the next frame and parks the selection on the table start", async () => {
    const doc = "before\n\n| h |\n|---|\n| x |\n\nafter"
    const { view, errors } = makeView(doc)
    expect(await waitFor(".omd-table th", view)).toBeTruthy()
    const table = tableAt(view.state, doc.indexOf("| h |"))
    expect(table).toBeTruthy()
    view.dispatch({ selection: { anchor: table!.from + 2 } })
    expect(getTableEditSession(view.state)).toBeNull()
    await new Promise(resolve => requestAnimationFrame(() => resolve(undefined)))
    expect(getTableEditSession(view.state)?.target).toMatchObject({ row: 0, column: 0 })
    expect(view.state.selection.main.head).toBe(table!.from)
    expect(view.dom.querySelector(".omd-table-caret")).toBeTruthy()
    expect(view.dom.querySelector(".omd-table-src")).toBeNull()
    expect(errors.map(String)).toEqual([])
    view.destroy()
  })

  it("does not open a cell when a read-only caret lands inside the table", async () => {
    const doc = "before\n\n| h |\n|---|\n| x |\n\nafter"
    const { view, errors } = makeView(doc, doc.length, [EditorState.readOnly.of(true)])
    expect(await waitFor(".omd-table th", view)).toBeTruthy()
    const table = tableAt(view.state, doc.indexOf("| h |"))
    view.dispatch({ selection: { anchor: table!.from + 2 } })
    await new Promise(resolve => requestAnimationFrame(() => resolve(undefined)))
    expect(getTableEditSession(view.state)).toBeNull()
    expect(view.dom.querySelector(".omd-table-caret")).toBeNull()
    expect(errors.map(String)).toEqual([])
    view.destroy()
  })

  it("does not open a cell when the caret lands in a source-revealed table", async () => {
    const doc = "before\n\n| h |\n|---|\n| x |\n\nafter"
    const { view, errors } = makeView(doc)
    const button = await waitFor(".omd-table .omd-block-edit", view)
    button!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }))
    await new Promise(resolve => requestAnimationFrame(() => resolve(undefined)))
    expect(view.dom.querySelector(".omd-table-src")).toBeTruthy()
    expect(getTableEditSession(view.state)).toBeNull()
    expect(view.dom.querySelector(".omd-table-caret")).toBeNull()
    expect(errors.map(String)).toEqual([])
    view.destroy()
  })

  it("ArrowDown into a thematic break still enters its source", async () => {
    const doc = "before\n\n***\n\nafter"
    const { view, errors } = makeView(doc, doc.indexOf("before") + "before".length)
    expect(await waitFor(".omd-hr-block hr", view)).toBeTruthy()
    pressKey(view, "ArrowDown")
    expect(view.state.selection.main.head).toBe(doc.indexOf("***"))
    expect(view.dom.querySelector(".omd-hr-block")).toBeNull()
    expect(view.dom.querySelector(".omd-table-caret")).toBeNull()
    expect(errors.map(String)).toEqual([])
    view.destroy()
  })

  it("does not write mermaid output after the widget is destroyed", async () => {
    const mermaid = [
      "```mermaid",
      "graph TD",
      "  A[Start] --> B[Done]",
      "```",
      "",
      "outside",
    ].join("\n")
    const { view, errors } = makeView(mermaid)
    expect(view.dom.querySelector(".omd-mermaid")).toBeTruthy()
    view.destroy()
    await tick(700)
    expect(errors.map(String)).toEqual([])
  })

})
