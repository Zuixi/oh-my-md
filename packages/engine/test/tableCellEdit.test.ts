import { describe, expect, it, vi } from "vitest"
import {
  cellSourceOffsetAt,
  focusEditableCell,
  mountEditableCell,
  renderEditableCell,
  syncEditableCell,
} from "../src/decorations/widgets/tableCellEdit"

const CODE = "use `code` here"
const LINK = "see [a](https://e.test)"

function mount(): HTMLElement {
  const root = document.createElement("div")
  document.body.appendChild(root)
  return root
}

describe("renderEditableCell", () => {
  it("keeps inline code folded at the node's start and inside the code text", () => {
    const source = "`journal/`"
    const root = mount()
    const middle = source.indexOf("journal/") + Math.floor("journal/".length / 2)
    for (const caret of [0, middle]) {
      renderEditableCell(root, source, caret)
      expect(root.querySelector("code")?.textContent).toBe("journal/")
      expect(root.textContent).not.toContain("`")
    }
    root.remove()
  })

  it("returns the folded code content offset when the hit has no layout", () => {
    const source = "use `code` here"
    const root = mount()
    renderEditableCell(root, source, 0)
    const span = root.querySelector<HTMLElement>("code [data-from]")
    const contentFrom = source.indexOf("`") + 1
    expect(span?.textContent).toBe("code")
    expect(Number(span?.dataset.from)).toBe(contentFrom)
    const original = document.elementFromPoint.bind(document)
    document.elementFromPoint = () => span
    span!.getBoundingClientRect = () => new DOMRect(0, 0, 0, 0)
    expect(cellSourceOffsetAt(root, 4, 4)).toBe(contentFrom)
    document.elementFromPoint = original
    root.remove()
  })

  it("keeps inline code folded when the caret is in the surrounding text", () => {
    const root = mount()
    renderEditableCell(root, CODE, CODE.indexOf("use") + 1)
    expect(root.querySelectorAll("code")).toHaveLength(1)
    expect(root.querySelector("code")?.textContent).toBe("code")
    root.remove()
  })

  it("projects <br>/<hr> tags as elements while editing on either side, and reveals raw source only strictly inside the tag", () => {
    const root = mount()
    const source = "a<br>b<hr>c"
    // At boundary offsets (`a|<br>b` = 1 and `a<br>|b` = 5), `<br>`/`<hr>` remain elements.
    for (const caret of [0, 1, 5, 6, 10, source.length]) {
      renderEditableCell(root, source, caret)
      expect(root.querySelector("br")).toBeTruthy()
      expect(root.querySelector("hr")).toBeTruthy()
      expect(root.querySelector(".omd-table-caret")).toBeTruthy()
      expect(root.textContent).toBe("abc")
    }
    // Stepping strictly inside `<br>` (`a<|br>b` = 2) unfolds `<br>` into editable text
    // with the caret placed inside it instead of destroying the `<br>` void element.
    renderEditableCell(root, source, 2)
    expect(root.querySelector("br")).toBeNull()
    expect(root.querySelector("hr")).toBeTruthy()
    expect(root.textContent).toBe("a<br>bc")
    expect(root.querySelector(".omd-table-caret")?.previousSibling?.textContent).toBe("<")
    expect(root.querySelector(".omd-table-caret")?.nextSibling?.textContent).toBe("br>")
    root.remove()
  })

  it("keeps emphasis folded with the markers hidden", () => {
    const root = mount()
    renderEditableCell(root, "**bold**", 3)
    expect(root.querySelector("strong")?.textContent).toBe("bold")
    expect(root.textContent).not.toContain("*")
    root.remove()
  })

  it("reveals the whole link when the caret is inside it", () => {
    const root = mount()
    renderEditableCell(root, LINK, LINK.indexOf("[a]") + 1)
    expect(root.textContent).toContain("[a](https://e.test)")
    expect(root.querySelector("a")).toBeNull()
    root.remove()
  })

  it("renders a folded link when the caret is in the surrounding text", () => {
    const root = mount()
    renderEditableCell(root, LINK, LINK.indexOf("see") + 1)
    expect(root.querySelectorAll("a.omd-link")).toHaveLength(1)
    expect(root.querySelector("a.omd-link")?.textContent).toBe("a")
    root.remove()
  })

  it("paints .omd-table-cell-selected spans and hides the caret when a cell selection is active", () => {
    const root = mount()
    renderEditableCell(root, "hello **world**", -1, undefined, { from: 2, to: 13 })
    expect(root.querySelector(".omd-table-caret")).toBeNull()
    const selectedText = [...root.querySelectorAll(".omd-table-cell-selected")]
      .map(el => el.textContent)
      .join("")
    expect(selectedText).toBe("llo world")
    root.remove()
  })

  it("resolves local/relative image src via options.resolveSrc inside an editable cell", () => {
    const root = mount()
    const resolveSrc = (src: string) => `https://resolved.local/${src}`
    renderEditableCell(
      root,
      "before ![pic](images/a.png)",
      0,
      { pipeEscapes: "gfm-table", resolveSrc } as Parameters<typeof renderEditableCell>[3],
    )
    const img = root.querySelector("img")
    expect(img).toBeTruthy()
    expect(img?.getAttribute("src")).toBe("https://resolved.local/images/a.png")
    root.remove()
  })

  it("syncEditableCell skips DOM rebuild when inputs are unchanged and rebuilds when any input changes", () => {
    const cell = mount()
    const input = document.createElement("input")
    input.value = "hello **world**"
    const projection = mountEditableCell(cell, input)
    input.setSelectionRange(2, 2)
    const resolveSrc = (src: string) => src
    const opts = { pipeEscapes: "gfm-table" as const, resolveSrc }

    syncEditableCell(projection, cell, input, opts)
    const firstChild = projection.firstChild
    expect(firstChild).toBeTruthy()

    // Identical state must skip rebuilding the DOM.
    syncEditableCell(projection, cell, input, opts)
    expect(projection.firstChild).toBe(firstChild)

    // Changing selection offset rebuilds.
    input.setSelectionRange(3, 3)
    syncEditableCell(projection, cell, input, opts)
    expect(projection.firstChild).not.toBe(firstChild)
    cell.remove()
  })

  it("positions input synchronously on initial entry and skips redundant style writes when geometry is unchanged", () => {
    const cell = mount()
    cell.getBoundingClientRect = () => new DOMRect(10, 20, 100, 30)
    const input = document.createElement("input")
    input.value = "hello"
    const projection = mountEditableCell(cell, input)

    let anchorX = 24
    const origGetRect = HTMLElement.prototype.getBoundingClientRect
    const rectSpy = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      if (this === cell) return new DOMRect(10, 20, 100, 30)
      if (this.classList.contains("omd-table-caret")) return new DOMRect(anchorX, 26, 1, 16)
      return origGetRect.call(this)
    })
    const leftSpy = vi.spyOn(input.style, "left", "set")
    const topSpy = vi.spyOn(input.style, "top", "set")

    try {
      // Initial entry anchors synchronously.
      focusEditableCell(projection, cell, input, undefined, undefined, { pipeEscapes: "gfm-table" }, 1)
      expect(input.style.left).toBe("14px")
      expect(input.style.top).toBe("6px")
      const writesAfterEntry = leftSpy.mock.calls.length
      expect(writesAfterEntry).toBeGreaterThanOrEqual(1)

      // Typing with unchanged geometry must not rewrite left/top styles.
      input.value = "hellox"
      input.setSelectionRange(6, 6)
      syncEditableCell(projection, cell, input, { pipeEscapes: "gfm-table" })
      expect(leftSpy.mock.calls.length).toBe(writesAfterEntry)
      expect(topSpy.mock.calls.length).toBe(writesAfterEntry)

      // When anchor geometry moves, left/top update synchronously.
      anchorX = 36
      input.value = "helloxy"
      input.setSelectionRange(7, 7)
      syncEditableCell(projection, cell, input, { pipeEscapes: "gfm-table" })
      expect(input.style.left).toBe("26px")
      expect(leftSpy.mock.calls.length).toBe(writesAfterEntry + 1)
    } finally {
      leftSpy.mockRestore()
      topSpy.mockRestore()
      rectSpy.mockRestore()
      cell.remove()
    }
  })
})
