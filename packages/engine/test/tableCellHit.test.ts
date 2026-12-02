import { describe, expect, it } from "vitest"
import { cellEdgeOffsetAt, spanOffsetAtPoint } from "../src/decorations/widgets/tableCellHit"
import { focusEditableCell, mountEditableCell, renderEditableCell } from "../src/decorations/widgets/tableCellEdit"

// Layout is faked: happy-dom has none. Each projected span is a 10px-wide box per character
// on one 20px line starting at x=100, which is enough to pin the edge-snapping contract.
function mount(source: string): HTMLElement {
  const root = document.createElement("div")
  document.body.appendChild(root)
  renderEditableCell(root, source, -1)
  let x = 100
  for (const span of root.querySelectorAll<HTMLElement>("[data-from]")) {
    const width = (span.textContent ?? "").length * 10
    span.getBoundingClientRect = () => new DOMRect(x, 0, width, 20)
    x += width
  }
  return root
}

describe("cellEdgeOffsetAt", () => {
  it("lands at the end of the cell when the press is right of the last glyph", () => {
    const root = mount("input")
    expect(cellEdgeOffsetAt(root, 400, 10, "input")).toBe(5)
    root.remove()
  })

  it("lands at the start of the cell when the press is left of the first glyph", () => {
    const root = mount("input")
    expect(cellEdgeOffsetAt(root, 90, 10, "input")).toBe(0)
    root.remove()
  })

  it("keeps folded markup outside the caret when pressing past formatted text", () => {
    const source = "**bold** text"
    const root = mount(source)
    expect(cellEdgeOffsetAt(root, 400, 10, source)).toBe(source.length)
    expect(cellEdgeOffsetAt(root, 90, 10, source)).toBe(0)
    root.remove()
  })

  it("ignores source padding on both ends", () => {
    const root = mount("  input  ")
    expect(cellEdgeOffsetAt(root, 400, 10, "  input  ")).toBe(7)
    expect(cellEdgeOffsetAt(root, 90, 10, "  input  ")).toBe(2)
    root.remove()
  })

  it("keeps a press inside the first span on the glyph side", () => {
    const root = mount("ab**cd**")
    const first = cellEdgeOffsetAt(root, 104, 10, "ab**cd**")
    expect(first).toBe(0)
    root.remove()
  })

  it("returns null when nothing has layout so the caller keeps its own fallback", () => {
    const root = document.createElement("div")
    document.body.appendChild(root)
    renderEditableCell(root, "input", -1)
    expect(cellEdgeOffsetAt(root, 400, 10, "input")).toBeNull()
    root.remove()
  })

  it("lands at the end when pressing below the last line (e.g. empty line after trailing <br>)", () => {
    const source = "hello<br>"
    const root = mount(source)
    // Even with clientX near the left edge of line 1, clientY is below line 1's bottom (y=20).
    expect(cellEdgeOffsetAt(root, 102, 30, source)).toBe(source.length)
    root.remove()
  })

  it("lands at trimmed start when pressing above the first line", () => {
    const root = mount("  input")
    expect(cellEdgeOffsetAt(root, 400, -10, "  input")).toBe(2)
    root.remove()
  })

  it("uses per-line getClientRects boxes for wrapped spans instead of the union bounding rect", () => {
    const source = "first line wrapped"
    const root = document.createElement("div")
    document.body.appendChild(root)
    renderEditableCell(root, source, -1)
    const span = root.querySelector<HTMLElement>("[data-from]")!
    // Union rect spans full width x=100..250, y=0..40; line 2 only reaches x=140.
    span.getBoundingClientRect = () => new DOMRect(100, 0, 150, 40)
    span.getClientRects = () => [new DOMRect(100, 0, 150, 20), new DOMRect(100, 20, 40, 20)] as unknown as DOMRectList
    // Press on line 2 to the right of line 2's text (x=180, y=30): still inside union rect, past line 2!
    expect(cellEdgeOffsetAt(root, 180, 30, source)).toBe(source.length)
    root.remove()
  })
})

describe("spanOffsetAtPoint", () => {
  it("prefers native caretPositionFromPoint for exact proportional-font glyph offsets", () => {
    const span = document.createElement("span")
    span.textContent = "iiiWWW"
    document.body.appendChild(span)
    const doc = document as Document & {
      caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null
    }
    const original = doc.caretPositionFromPoint
    doc.caretPositionFromPoint = () => ({ offsetNode: span.firstChild!, offset: 3, getClientRect: () => null })
    try {
      // Even though x is near the left edge of the box (ratio ~0.15), native caret returns offset 3.
      span.getBoundingClientRect = () => new DOMRect(0, 0, 100, 20)
      expect(spanOffsetAtPoint(span, 10, 16, 15, 10)).toBe(13)
    } finally {
      doc.caretPositionFromPoint = original
      span.remove()
    }
  })
})

describe("focusEditableCell trailing-space press", () => {
  function press(source: string, clientX: number): number {
    const cell = document.createElement("td")
    document.body.appendChild(cell)
    const input = document.createElement("input")
    input.value = source
    const projection = mountEditableCell(cell, input)
    const proto = HTMLElement.prototype
    const originalRect = proto.getBoundingClientRect
    const originalHit = document.elementFromPoint
    proto.getBoundingClientRect = function (this: HTMLElement) {
      if (!this.dataset.from) return new DOMRect(0, 0, 0, 0)
      const from = Number(this.dataset.from)
      return new DOMRect(100 + from * 10, 0, (this.textContent ?? "").length * 10, 20)
    }
    // The press lands on the projection container itself, not on a glyph span.
    document.elementFromPoint = () => projection
    try {
      focusEditableCell(projection, cell, input, clientX, 10)
      return input.selectionStart ?? -1
    } finally {
      proto.getBoundingClientRect = originalRect
      document.elementFromPoint = originalHit
      cell.remove()
    }
  }

  it("puts the caret at the end when pressing right of the text", () => {
    expect(press("input", 400)).toBe(5)
  })

  it("puts the caret at the start when pressing left of the text", () => {
    expect(press("input", 90)).toBe(0)
  })
})