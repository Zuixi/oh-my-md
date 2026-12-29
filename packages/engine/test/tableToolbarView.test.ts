import { forceParsing } from "@codemirror/language"
import { EditorState, type Extension } from "@codemirror/state"
import { EditorView } from "@codemirror/view"
import { describe, expect, it, vi } from "vitest"
import { drainPendingLiveBuild } from "../src/decorations/build"
import { DEFAULT_TABLE_MENU_LABELS, editorExtensions, resolveTableLabels, setLivePreview } from "../src/index"
import { getTableEditSession } from "../src/tables/directEdit"
import { isTableSourceRevealed } from "../src/tables/sourceReveal"

function makeInteractView(doc: string, extraExtensions: Extension[] = []) {
  const parent = document.createElement("div")
  document.body.appendChild(parent)
  const errors: unknown[] = []
  let docChanged = 0
  const view = new EditorView({
    state: EditorState.create({
      doc,
      selection: { anchor: doc.length },
      extensions: [
        ...extraExtensions,
        editorExtensions(),
        EditorView.exceptionSink.of(e => { errors.push(e) }),
        EditorView.updateListener.of(u => { if (u.docChanged) docChanged++ }),
      ],
    }),
    parent,
  })
  forceParsing(view, view.state.doc.length, 10_000)
  drainPendingLiveBuild(view)
  return {
    view,
    errors,
    count: () => docChanged,
    cleanup: () => {
      view.destroy()
      parent.remove()
    },
  }
}

function openCellMenu(view: EditorView, selector: string, index = 0): HTMLElement {
  const cell = view.dom.querySelectorAll<HTMLElement>(selector)[index]
  expect(cell).toBeTruthy()
  const ev = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 40, clientY: 60 })
  cell!.dispatchEvent(ev)
  expect(ev.defaultPrevented).toBe(true)
  const menu = view.dom.querySelector<HTMLElement>(".omd-table-menu")
  expect(menu).toBeTruthy()
  return menu!
}

function clickMenuAction(view: EditorView, act: string): void {
  const btn = view.dom.querySelector<HTMLButtonElement>(`.omd-table-menu [data-act='${act}']`)
  expect(btn).toBeTruthy()
  expect(btn!.disabled).toBe(false)
  btn!.click()
}

describe("table right-click context menu", () => {
  it("mounts zero floating toolbars or block-edit buttons on rendered GFM tables", () => {
    const { view, errors, cleanup } = makeInteractView("| a | b |\n|---|---|\n| 1 | 2 |\n\ntail")
    try {
      expect(view.dom.querySelector(".omd-table")).toBeTruthy()
      expect(view.dom.querySelector(".omd-table-toolbar")).toBeNull()
      expect(view.dom.querySelector(".omd-table-toolbar-floating")).toBeNull()
      expect(view.dom.querySelector(".omd-table .omd-block-edit")).toBeNull()
      expect(errors.map(String)).toEqual([])
    } finally {
      cleanup()
    }
  })

  it("inserts a row below the right-clicked cell in one transaction and closes the menu", () => {
    const doc = "| a | b |\n|---|---|\n| 1 | 2 |\n\ntail"
    const { view, errors, count, cleanup } = makeInteractView(doc)
    try {
      openCellMenu(view, ".omd-table tbody td", 0)
      const before = count()
      clickMenuAction(view, "insert-row")
      expect(count() - before).toBe(1)
      expect(view.dom.querySelector(".omd-table-menu")).toBeNull()
      expect(view.state.doc.toString()).toContain("| 1 | 2 |\n|  |  |")
      expect(errors.map(String)).toEqual([])
    } finally {
      cleanup()
    }
  })

  it("inserts a column right of the right-clicked cell in one transaction", () => {
    const doc = "| a | b |\n|---|---|\n| 1 | 2 |\n\ntail"
    const { view, errors, count, cleanup } = makeInteractView(doc)
    try {
      openCellMenu(view, ".omd-table tbody td", 0)
      const before = count()
      clickMenuAction(view, "insert-col")
      expect(count() - before).toBe(1)
      expect(view.state.doc.toString()).toContain("| a |  | b |")
      expect(view.state.doc.toString()).toContain("| 1 |  | 2 |")
      expect(errors.map(String)).toEqual([])
    } finally {
      cleanup()
    }
  })

  it("deletes the right-clicked row and column in single transactions", () => {
    const doc = "| a | b |\n|---|---|\n| 1 | 2 |\n| 3 | 4 |\n\ntail"
    const { view, errors, count, cleanup } = makeInteractView(doc)
    try {
      openCellMenu(view, ".omd-table tbody td", 0)
      const beforeRow = count()
      clickMenuAction(view, "delete-row")
      expect(count() - beforeRow).toBe(1)
      expect(view.state.doc.toString()).toBe("| a | b |\n|---|---|\n| 3 | 4 |\n\ntail")

      openCellMenu(view, ".omd-table tbody td", 1)
      const beforeCol = count()
      clickMenuAction(view, "delete-col")
      expect(count() - beforeCol).toBe(1)
      expect(view.state.doc.toString()).toBe("| a |\n|---|\n| 3 |\n\ntail")
      expect(errors.map(String)).toEqual([])
    } finally {
      cleanup()
    }
  })

  it("applies menu actions only to the table that owns the right-clicked cell", () => {
    const doc = [
      "| a | b |",
      "|---|---|",
      "| 1 | 2 |",
      "| 3 | 4 |",
      "",
      "intro",
      "",
      "| c | d |",
      "|---|---|",
      "| 5 | 6 |",
      "",
      "tail",
    ].join("\n")
    const { view, errors, cleanup } = makeInteractView(doc)
    try {
      openCellMenu(view, ".omd-table tbody td", 0)
      clickMenuAction(view, "delete-row")
      const out = view.state.doc.toString()
      expect(out).toContain("| a | b |\n|---|---|\n| 3 | 4 |\n\nintro")
      expect(out).toContain("| c | d |\n|---|---|\n| 5 | 6 |")
      expect(errors.map(String)).toEqual([])
    } finally {
      cleanup()
    }
  })

  it("disables invalid structural actions on headers, single data rows, single columns, and empty cells", () => {
    const doc = "| a |   |\n|---|---|\n| 1 | 2 |\n\ntail"
    const { view, errors, cleanup } = makeInteractView(doc)
    try {
      openCellMenu(view, ".omd-table thead th", 1)
      expect((view.dom.querySelector("[data-act='insert-row-above']") as HTMLButtonElement).disabled).toBe(true)
      expect((view.dom.querySelector("[data-act='delete-row']") as HTMLButtonElement).disabled).toBe(true)
      expect((view.dom.querySelector("[data-act='clear-cell']") as HTMLButtonElement).disabled).toBe(true)
      expect((view.dom.querySelector("[data-act='insert-row']") as HTMLButtonElement).disabled).toBe(false)
      expect((view.dom.querySelector("[data-act='delete-col']") as HTMLButtonElement).disabled).toBe(false)

      openCellMenu(view, ".omd-table tbody td", 0)
      expect((view.dom.querySelector("[data-act='insert-row-above']") as HTMLButtonElement).disabled).toBe(false)
      expect((view.dom.querySelector("[data-act='delete-row']") as HTMLButtonElement).disabled).toBe(true)
      expect((view.dom.querySelector("[data-act='clear-cell']") as HTMLButtonElement).disabled).toBe(false)
      expect(errors.map(String)).toEqual([])
    } finally {
      cleanup()
    }
  })

  it("clears cell content, reveals source, exits source, and deletes the table cleanly", () => {
    const doc = "before\n\n| a | b |\n| :--: | --- |\n| 1 | 2 |\n\ntail"
    const { view, errors, cleanup } = makeInteractView(doc)
    try {
      openCellMenu(view, ".omd-table tbody td", 0)
      const centerBtn = view.dom.querySelector<HTMLButtonElement>("[data-act='align-center']")!
      expect(centerBtn.getAttribute("aria-checked")).toBe("true")
      clickMenuAction(view, "clear-cell")
      expect(view.state.doc.toString()).toContain("|  | 2 |")

      openCellMenu(view, ".omd-table tbody td", 1)
      clickMenuAction(view, "view-source")
      expect(isTableSourceRevealed(view.state)).toBe(true)
      expect(view.dom.querySelector(".omd-table")).toBeNull()
      expect(view.dom.querySelector(".omd-table-src")).toBeTruthy()

      const posInRevealed = view.state.doc.toString().indexOf("| 2 |") + 2
      vi.spyOn(view, "posAtCoords").mockReturnValue(posInRevealed)
      const srcLine = view.dom.querySelector<HTMLElement>(".omd-table-src")!
      srcLine.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 20, clientY: 20 }))
      clickMenuAction(view, "exit-source")
      drainPendingLiveBuild(view)
      expect(isTableSourceRevealed(view.state)).toBe(false)
      expect(view.dom.querySelector(".omd-table")).toBeTruthy()

      openCellMenu(view, ".omd-table tbody td", 0)
      clickMenuAction(view, "delete-table")
      expect(view.state.doc.toString()).toBe("before\n\ntail")
      expect(errors.map(String)).toEqual([])
    } finally {
      cleanup()
    }
  })

  it("lets Shift+Right-Click pass through to the native context menu and works in global Source mode", () => {
    const doc = "| a | b |\n|---|---|\n| 1 | 2 |\n"
    const { view, errors, cleanup } = makeInteractView(doc)
    try {
      const td = view.dom.querySelector<HTMLElement>(".omd-table tbody td")!
      const shifted = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, shiftKey: true })
      td.dispatchEvent(shifted)
      expect(shifted.defaultPrevented).toBe(false)
      expect(view.dom.querySelector(".omd-table-menu")).toBeNull()

      view.dispatch(setLivePreview(false))
      vi.spyOn(view, "posAtCoords").mockReturnValue(doc.indexOf("| 1 | 2 |") + 2)
      const line = view.contentDOM.querySelector<HTMLElement>(".cm-line")!
      const normal = new MouseEvent("contextmenu", { bubbles: true, cancelable: true })
      line.dispatchEvent(normal)
      expect(normal.defaultPrevented).toBe(true)
      expect(view.dom.querySelector(".omd-table-menu [data-act='view-source']")).toBeNull()
      clickMenuAction(view, "align-right")
      expect(view.state.doc.toString()).toContain("|---:|---|")
      expect(errors.map(String)).toEqual([])
    } finally {
      cleanup()
    }
  })

  it("closes an active cell session cleanly when revealing source from the context menu", () => {
    const doc = "intro\n\n| a |\n|---|\n| 1 |\n\ntail"
    const { view, errors, cleanup } = makeInteractView(doc)
    try {
      const td = view.dom.querySelector<HTMLElement>(".omd-table tbody td")!
      td.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 }))
      expect(getTableEditSession(view.state)).not.toBeNull()
      openCellMenu(view, ".omd-table tbody td", 0)
      clickMenuAction(view, "view-source")
      expect(getTableEditSession(view.state)).toBeNull()
      expect(isTableSourceRevealed(view.state)).toBe(true)
      view.dispatch({ selection: { anchor: doc.length } })
      drainPendingLiveBuild(view)
      expect(view.dom.querySelector(".omd-table table")).toBeTruthy()
      expect(isTableSourceRevealed(view.state)).toBe(false)
      expect(errors.map(String)).toEqual([])
    } finally {
      cleanup()
    }
  })

  it("passes right-click through on full-table covering selections and lets modifier shortcuts bubble", () => {
    const doc = "intro\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\ntail"
    const { view, errors, cleanup } = makeInteractView(doc)
    try {
      view.dispatch({ selection: { anchor: 0, head: doc.length } })
      const td = view.dom.querySelector<HTMLElement>(".omd-table tbody td")!
      const coveredEv = new MouseEvent("contextmenu", { bubbles: true, cancelable: true })
      td.dispatchEvent(coveredEv)
      expect(coveredEv.defaultPrevented).toBe(false)
      expect(view.dom.querySelector(".omd-table-menu")).toBeNull()

      view.dispatch({ selection: { anchor: doc.length } })
      const menu = openCellMenu(view, ".omd-table tbody td", 0)
      let bubbled = false
      view.dom.addEventListener("keydown", () => { bubbled = true }, { once: true })
      const item = menu.querySelector<HTMLElement>("[role='menuitem']")!
      item.dispatchEvent(new KeyboardEvent("keydown", { key: "s", ctrlKey: true, bubbles: true, cancelable: true }))
      expect(bubbled).toBe(true)
      expect(view.dom.querySelector(".omd-table-menu")).toBeNull()
      expect(errors.map(String)).toEqual([])
    } finally {
      cleanup()
    }
  })

  it("clears outside-in and inside-out multi-cell selections even when right-clicking an empty covered cell", () => {
    const doc = "intro\n\n| a | b |\n|---|---|\n|   | 2 |\n\ntail"
    const { view, errors, cleanup } = makeInteractView(doc)
    try {
      const selFrom = doc.indexOf("intro") + 2
      const selTo = doc.indexOf("| 2 |") + 3
      view.dispatch({ selection: { anchor: selFrom, head: selTo } })
      openCellMenu(view, ".omd-table tbody td", 0)
      const clearBtn = view.dom.querySelector<HTMLButtonElement>("[data-act='clear-cell']")!
      expect(clearBtn.disabled).toBe(false)
      clickMenuAction(view, "clear-cell")
      expect(view.state.doc.toString()).toBe("in|  |  |\n|---|---|\n|   |  |\n\ntail")
      expect(errors.map(String)).toEqual([])
    } finally {
      cleanup()
    }
  })

  it("exposes menuitemradio aria-checked states, danger styling, viewport clamping, and undefined-safe label overrides", () => {
    expect(resolveTableLabels({ clearCell: undefined, deleteRow: "Remove row" })).toEqual({
      ...DEFAULT_TABLE_MENU_LABELS,
      deleteRow: "Remove row",
    })
    const doc = "| a | b |\n| :--- | ---: |\n| 1 | 2 |\n"
    const { view, errors, cleanup } = makeInteractView(doc)
    const prevWidth = window.innerWidth
    const prevHeight = window.innerHeight
    const rectSpy = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      if (this.classList.contains("omd-table-menu")) return new DOMRect(0, 0, 200, 180)
      return new DOMRect(0, 0, 40, 24)
    })
    try {
      Object.defineProperty(window, "innerWidth", { configurable: true, value: 300 })
      Object.defineProperty(window, "innerHeight", { configurable: true, value: 200 })
      const td = view.dom.querySelectorAll<HTMLElement>(".omd-table tbody td")[1]!
      td.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 280, clientY: 190 }))
      const menu = view.dom.querySelector<HTMLElement>(".omd-table-menu")!
      expect(menu.style.left).toBe("92px")
      expect(menu.style.top).toBe("12px")

      const radios = Array.from(menu.querySelectorAll<HTMLButtonElement>("[role='menuitemradio']"))
      expect(radios.map(btn => [btn.dataset.act, btn.getAttribute("aria-checked")])).toEqual([
        ["align-left", "false"],
        ["align-center", "false"],
        ["align-right", "true"],
      ])
      const deleteBtn = menu.querySelector<HTMLButtonElement>("[data-act='delete-table']")!
      expect(deleteBtn.classList.contains("is-danger")).toBe(true)
      expect(errors.map(String)).toEqual([])
    } finally {
      rectSpy.mockRestore()
      Object.defineProperty(window, "innerWidth", { configurable: true, value: prevWidth })
      Object.defineProperty(window, "innerHeight", { configurable: true, value: prevHeight })
      cleanup()
    }
  })
})
