import { history } from "@codemirror/commands"
import { Compartment, EditorState, type Transaction } from "@codemirror/state"
import { EditorView } from "@codemirror/view"
import { forceParsing } from "@codemirror/language"
import { describe, expect, it, vi } from "vitest"
import { editorExtensions, pasteTextIntoActiveTableCell } from "../src"
import { drainPendingLiveBuild } from "../src/decorations/build"
import { activeTableInputControllerCountForTest } from "../src/decorations/widgets/table"
import { getTableEditSession } from "../src/tables/directEdit"

const DOC = "intro\n\n| **bold** | B |\n| --- | --- |\n| 1 | 2 |\n\ntail"

function mountView(doc = DOC, extraOptions?: Parameters<typeof editorExtensions>[0]) {
  const parent = document.createElement("div")
  document.body.appendChild(parent)
  const transactions: Transaction[] = []
  const errors: unknown[] = []
  const view = new EditorView({
    state: EditorState.create({
      doc,
      selection: { anchor: 0 },
      extensions: [
        history(),
        editorExtensions(extraOptions),
        EditorView.exceptionSink.of(err => errors.push(err)),
        EditorView.updateListener.of(update => {
          for (const tr of update.transactions) transactions.push(tr)
        }),
      ],
    }),
    parent,
  })
  forceParsing(view, view.state.doc.length, 10_000)
  drainPendingLiveBuild(view)
  return {
    view,
    transactions,
    errors,
    cleanup: () => {
      view.destroy()
      parent.remove()
    },
  }
}

async function waitCells(view: EditorView): Promise<HTMLElement[][]> {
  for (let i = 0; i < 100; i++) {
    const head = [...view.dom.querySelectorAll<HTMLElement>(".omd-table thead th")]
    const rows = [...view.dom.querySelectorAll<HTMLElement>(".omd-table tbody tr")]
      .map(tr => [...tr.children] as HTMLElement[])
    if (head.length > 0) return [head, ...rows]
    await new Promise(resolve => setTimeout(resolve, 5))
  }
  throw new Error("expected rendered table")
}

function openCell(cells: HTMLElement[][], row: number, col: number): void {
  cells[row][col].dispatchEvent(
    new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 }),
  )
}

function onlyInput(view: EditorView): HTMLInputElement {
  const inputs = [...view.dom.querySelectorAll<HTMLInputElement>(".omd-table-cell-input")]
  expect(inputs).toHaveLength(1)
  return inputs[0]
}

describe("table direct edit UX hardening", () => {
  it("converts multiline paste newlines to <br> and escapes pipes inside cell input", async () => {
    const { view, errors, cleanup } = mountView()
    try {
      const cells = await waitCells(view)
      openCell(cells, 1, 0)
      const input = onlyInput(view)
      input.setSelectionRange(0, input.value.length)

      const pasteEvent = new Event("paste", { bubbles: true, cancelable: true }) as ClipboardEvent
      Object.defineProperty(pasteEvent, "clipboardData", {
        value: { getData: (type: string) => (type === "text/plain" ? "line1|a\r\nline2\nline3" : "") },
      })
      input.dispatchEvent(pasteEvent)

      expect(pasteEvent.defaultPrevented).toBe(true)
      expect(input.value).toBe("line1\\|a<br>line2<br>line3")
      expect(view.state.doc.toString()).toContain("| line1\\|a<br>line2<br>line3 |")
      expect(errors).toEqual([])
    } finally {
      cleanup()
    }
  })

  it("dispatches a single combined transaction on compositionend", async () => {
    const { view, transactions, errors, cleanup } = mountView()
    try {
      const cells = await waitCells(view)
      openCell(cells, 1, 1)
      const input = onlyInput(view)
      input.dispatchEvent(new Event("compositionstart", { bubbles: true }))
      expect(getTableEditSession(view.state)?.composing).toBe(true)

      const beforeEnd = transactions.length
      input.value = "中文"
      input.dispatchEvent(new Event("compositionend", { bubbles: true }))

      const emitted = transactions.slice(beforeEnd)
      expect(emitted).toHaveLength(1)
      expect(emitted[0].docChanged).toBe(true)
      expect(getTableEditSession(view.state)?.composing).toBe(false)
      expect(view.state.doc.toString()).toContain("| 中文 |")
      expect(errors).toEqual([])
    } finally {
      cleanup()
    }
  })

  it("anchors outer selection at table.from on Escape so later typing does not jump back to offset 0", async () => {
    const { view, errors, cleanup } = mountView()
    try {
      const cells = await waitCells(view)
      expect(view.state.selection.main.head).toBe(0)
      openCell(cells, 1, 0)
      const input = onlyInput(view)
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }))

      expect(getTableEditSession(view.state)).toBeNull()
      expect(view.state.selection.main.head).toBe(DOC.indexOf("| **bold**"))
      expect(activeTableInputControllerCountForTest()).toBe(0)
      expect(errors).toEqual([])
    } finally {
      cleanup()
    }
  })

  it("resolves local/relative image src via owner.resolveSrc while editing a table cell", async () => {
    const imgDoc = "intro\n\n| A | B |\n| --- | --- |\n| before ![pic](assets/a.png) | 2 |\n\ntail"
    const { view, errors, cleanup } = mountView(imgDoc, {
      resolveImageSrc: src => `https://asset.local/${src}`,
    })
    try {
      const cells = await waitCells(view)
      openCell(cells, 1, 0)
      const input = onlyInput(view)
      input.setSelectionRange(1, 1)
      document.dispatchEvent(new Event("selectionchange"))
      const img = cells[1][0].querySelector(".omd-table-cell-view img")
      expect(img).toBeTruthy()
      expect(img?.getAttribute("src")).toBe("https://asset.local/assets/a.png")
      expect(errors).toEqual([])
    } finally {
      cleanup()
    }
  })

  it("skips zero-width hidden *Mark offsets on ArrowLeft/ArrowRight inside a cell", async () => {
    const { view, errors, cleanup } = mountView()
    try {
      const cells = await waitCells(view)
      openCell(cells, 0, 0)
      const input = onlyInput(view)
      expect(input.value).toBe("**bold**")
      input.setSelectionRange(0, 0)

      const right1 = new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true })
      input.dispatchEvent(right1)
      expect(right1.defaultPrevented).toBe(true)
      expect(input.selectionStart).toBe(3)

      input.setSelectionRange(6, 6)
      const rightEdge = new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true })
      input.dispatchEvent(rightEdge)
      expect(rightEdge.defaultPrevented).toBe(true)
      expect(getTableEditSession(view.state)?.target).toMatchObject({ row: 0, column: 1 })

      const nextInput = onlyInput(view)
      nextInput.setSelectionRange(0, 0)
      nextInput.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true, cancelable: true }))
      const backInput = onlyInput(view)
      expect(getTableEditSession(view.state)?.target).toMatchObject({ row: 0, column: 0 })
      expect(backInput.selectionStart).toBe(8)

      const left1 = new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true, cancelable: true })
      backInput.dispatchEvent(left1)
      expect(left1.defaultPrevented).toBe(true)
      expect(backInput.selectionStart).toBe(5)
      expect(errors).toEqual([])
    } finally {
      cleanup()
    }
  })

  it("ArrowUp from below a tall table scrolls the bottom row cell into view and dispatches only one beginTableEdit", async () => {
    const rows = Array.from({ length: 12 }, (_, i) => `| r${i} | v${i} |`).join("\n")
    const tallDoc = `intro\n\n| H1 | H2 |\n| --- | --- |\n${rows}\n\ntail`
    const { view, transactions, errors, cleanup } = mountView(tallDoc)
    try {
      const cells = await waitCells(view)
      const bottomCell = cells[cells.length - 1][0]
      const scrollSpy = vi.fn()
      bottomCell.scrollIntoView = scrollSpy

      view.dispatch({ selection: { anchor: tallDoc.indexOf("tail") } })
      const before = transactions.length

      view.contentDOM.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true, cancelable: true }),
      )

      const emitted = transactions.slice(before)
      const beginEffectCount = emitted.reduce(
        (sum, tr) => sum + tr.effects.filter(e => {
          const val = e.value as { tableFrom?: number; row?: number } | null
          return val !== null && typeof val === "object" && typeof val.tableFrom === "number"
        }).length,
        0,
      )
      expect(beginEffectCount).toBe(1)
      expect(getTableEditSession(view.state)?.target.row).toBe(12)
      expect(scrollSpy).toHaveBeenCalled()
      expect(errors).toEqual([])
    } finally {
      cleanup()
    }
  })

  it("copies and cuts only the selected cell content without padding or falling back to CodeMirror line copy", async () => {
    const paddedDoc = [
      "| 配置项               | 说明                       |",
      "| -------------------- | -------------------------- |",
      "| 授权方               | 数据所属账户               |",
      "| 被授权方             | 获得访问数据               |",
    ].join("\n")
    const { view, transactions, errors, cleanup } = mountView(paddedDoc)
    try {
      const cells = await waitCells(view)
      cells[1][1].dispatchEvent(
        new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0, detail: 1 }),
      )
      cells[1][1].dispatchEvent(
        new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0, detail: 2 }),
      )
      const input = onlyInput(view)
      expect(input.value.slice(input.selectionStart ?? 0, input.selectionEnd ?? 0)).toBe("数据所属账户")

      const copied: Record<string, string> = {}
      const copyEvent = new Event("copy", { bubbles: true, cancelable: true }) as ClipboardEvent
      Object.defineProperty(copyEvent, "clipboardData", {
        value: {
          getData: (type: string) => copied[type] ?? "",
          setData: (type: string, value: string) => { copied[type] = value },
          clearData: () => { for (const k of Object.keys(copied)) delete copied[k] },
        },
      })
      input.dispatchEvent(copyEvent)
      expect(copyEvent.defaultPrevented).toBe(true)
      expect(copied["text/plain"]).toBe("数据所属账户")

      input.setSelectionRange(1, 1)
      const emptyCopied: Record<string, string> = {}
      const emptyCopyEvent = new Event("copy", { bubbles: true, cancelable: true }) as ClipboardEvent
      Object.defineProperty(emptyCopyEvent, "clipboardData", {
        value: {
          getData: (type: string) => emptyCopied[type] ?? "",
          setData: (type: string, value: string) => { emptyCopied[type] = value },
          clearData: () => { for (const k of Object.keys(emptyCopied)) delete emptyCopied[k] },
        },
      })
      input.dispatchEvent(emptyCopyEvent)
      expect(emptyCopied["text/plain"]).toBeUndefined()

      const selectAllKey = new KeyboardEvent("keydown", {
        key: "a",
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      })
      input.dispatchEvent(selectAllKey)
      expect(selectAllKey.defaultPrevented).toBe(true)
      expect(input.value.slice(input.selectionStart ?? 0, input.selectionEnd ?? 0)).toBe("数据所属账户")

      const beforeCutCount = transactions.length
      const cutData: Record<string, string> = {}
      const cutEvent = new Event("cut", { bubbles: true, cancelable: true }) as ClipboardEvent
      Object.defineProperty(cutEvent, "clipboardData", {
        value: {
          getData: (type: string) => cutData[type] ?? "",
          setData: (type: string, value: string) => { cutData[type] = value },
          clearData: () => { for (const k of Object.keys(cutData)) delete cutData[k] },
        },
      })
      input.dispatchEvent(cutEvent)
      expect(cutEvent.defaultPrevented).toBe(true)
      expect(cutData["text/plain"]).toBe("数据所属账户")
      expect(view.state.doc.line(3).text).toContain("| 授权方")
      expect(view.state.doc.line(3).text).not.toContain("数据所属账户")
      expect(transactions.slice(beforeCutCount).some(tr => tr.isUserEvent("delete.cut"))).toBe(true)
      expect(errors).toEqual([])
    } finally {
      cleanup()
    }
  })

  it("supports pasteTextIntoActiveTableCell and blocks paste mutations when readOnly", async () => {
    const readOnlyCompartment = new Compartment()
    const parent = document.createElement("div")
    document.body.appendChild(parent)
    const errors: unknown[] = []
    const view = new EditorView({
      state: EditorState.create({
        doc: DOC,
        selection: { anchor: 0 },
        extensions: [
          history(),
          editorExtensions(),
          readOnlyCompartment.of(EditorState.readOnly.of(false)),
          EditorView.exceptionSink.of(err => errors.push(err)),
        ],
      }),
      parent,
    })
    forceParsing(view, view.state.doc.length, 10_000)
    drainPendingLiveBuild(view)
    try {
      expect(pasteTextIntoActiveTableCell(view, "ignored")).toBe(false)
      expect(view.state.doc.toString()).toBe(DOC)

      const cells = await waitCells(view)
      openCell(cells, 1, 0)
      const input = onlyInput(view)
      input.setSelectionRange(0, input.value.length)

      expect(pasteTextIntoActiveTableCell(view, "row1|x\r\nrow2\nrow3")).toBe(true)
      expect(input.value).toBe("row1\\|x<br>row2<br>row3")
      expect(input.selectionStart).toBe("row1\\|x<br>row2<br>row3".length)
      expect(input.selectionEnd).toBe("row1\\|x<br>row2<br>row3".length)
      expect(view.state.doc.toString()).toContain("| row1\\|x<br>row2<br>row3 |")

      const docBeforeReadOnly = view.state.doc.toString()
      view.dispatch({ effects: readOnlyCompartment.reconfigure(EditorState.readOnly.of(true)) })

      expect(pasteTextIntoActiveTableCell(view, "blocked\ntext")).toBe(true)
      expect(input.value).toBe("row1\\|x<br>row2<br>row3")
      expect(view.state.doc.toString()).toBe(docBeforeReadOnly)

      const pasteEvent = new Event("paste", { bubbles: true, cancelable: true }) as ClipboardEvent
      Object.defineProperty(pasteEvent, "clipboardData", {
        value: { getData: (type: string) => (type === "text/plain" ? "blocked2\ntext" : "") },
      })
      input.dispatchEvent(pasteEvent)
      expect(pasteEvent.defaultPrevented).toBe(true)
      expect(input.value).toBe("row1\\|x<br>row2<br>row3")
      expect(view.state.doc.toString()).toBe(docBeforeReadOnly)
      expect(errors).toEqual([])
    } finally {
      view.destroy()
      parent.remove()
    }
  })
})
