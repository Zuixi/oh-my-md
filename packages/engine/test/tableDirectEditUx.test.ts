import { history } from "@codemirror/commands"
import { EditorState, type Transaction } from "@codemirror/state"
import { EditorView } from "@codemirror/view"
import { forceParsing } from "@codemirror/language"
import { describe, expect, it, vi } from "vitest"
import { editorExtensions } from "../src"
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
        editorExtensions({ experimentalTableDirectEdit: true, ...extraOptions }),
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
      // Cell (0, 0) source is "**bold**" (`**` at 0..2, `bold` at 2..6, `**` at 6..8).
      openCell(cells, 0, 0)
      const input = onlyInput(view)
      expect(input.value).toBe("**bold**")
      input.setSelectionRange(0, 0)

      // Pressing ArrowRight from offset 0 (before opening `**`) must jump past `**` + 'b' to 3 (no dead keypress!).
      const right1 = new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true })
      input.dispatchEvent(right1)
      expect(right1.defaultPrevented).toBe(true)
      expect(input.selectionStart).toBe(3)

      // At offset 6 (after 'd', before closing `**`), ArrowRight reaches visual cell end -> moves to cell (0, 1).
      input.setSelectionRange(6, 6)
      const rightEdge = new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true })
      input.dispatchEvent(rightEdge)
      expect(rightEdge.defaultPrevented).toBe(true)
      expect(getTableEditSession(view.state)?.target).toMatchObject({ row: 0, column: 1 })

      // Entering back from (0, 1) via ArrowLeft lands at trailing=8 (after closing `**`);
      // pressing ArrowLeft from 8 must jump past `**` + 'd' to 5 (no dead keypress!).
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

      // Park caret on `tail` below the tall table.
      view.dispatch({ selection: { anchor: tallDoc.indexOf("tail") } })
      const before = transactions.length

      // Trigger blockMotionKeymap's ArrowUp command directly via keydown on contentDOM.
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
})
