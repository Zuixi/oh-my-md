import { parseCell, type CellNode, type CellParseOptions } from "../../parse/cell"
import { tableCellAt, type TableCellData, type TableData } from "../../tables/model"
import { applyCachedImageAttributes } from "./image"

export { tableCellAt }

export type ResolveSrc = (src: string) => string

function renderCellContainer(
  parent: HTMLElement,
  tag: string,
  children: readonly CellNode[],
  resolveSrc?: ResolveSrc,
): void {
  const el = document.createElement(tag)
  for (const child of children) renderCellNode(el, child, resolveSrc)
  parent.appendChild(el)
}

function renderCellNode(parent: HTMLElement, node: CellNode, resolveSrc?: ResolveSrc): void {
  switch (node.type) {
    case "text": parent.appendChild(document.createTextNode(node.text)); return
    case "code": {
      const el = document.createElement("code")
      el.textContent = node.text
      parent.appendChild(el)
      return
    }
    case "math": {
      const el = document.createElement("code")
      el.className = "omd-cell-math"
      el.textContent = node.text
      parent.appendChild(el)
      return
    }
    case "em": renderCellContainer(parent, "em", node.children, resolveSrc); return
    case "strong": renderCellContainer(parent, "strong", node.children, resolveSrc); return
    case "del": renderCellContainer(parent, "del", node.children, resolveSrc); return
    case "mark": renderCellContainer(parent, "mark", node.children, resolveSrc); return
    case "underline": renderCellContainer(parent, "u", node.children, resolveSrc); return
    case "kbd": renderCellContainer(parent, "kbd", node.children, resolveSrc); return
    case "sub": renderCellContainer(parent, "sub", node.children, resolveSrc); return
    case "sup": renderCellContainer(parent, "sup", node.children, resolveSrc); return
    case "link": {
      const a = document.createElement("a")
      a.href = node.href
      if (node.title !== null) a.title = node.title
      a.target = "_blank"
      a.rel = "noopener noreferrer"
      a.className = "omd-link"
      for (const child of node.children) renderCellNode(a, child, resolveSrc)
      parent.appendChild(a)
      return
    }
    case "image": {
      if (!node.src) {
        const rawEmpty = node.title !== null
          ? `![${node.alt}]( "${node.title}")`
          : `![${node.alt}]()`
        parent.appendChild(document.createTextNode(rawEmpty))
        return
      }
      const img = document.createElement("img")
      img.alt = node.alt
      if (node.title !== null) img.title = node.title
      img.className = "omd-image"
      img.dataset.omdSrc = node.src
      const resolved = resolveSrc ? resolveSrc(node.src) : node.src
      applyCachedImageAttributes(img, resolved, undefined, () => {
        img.replaceWith(Object.assign(document.createElement("span"), {
          className: "omd-image-broken",
          textContent: node.src,
        }))
      }, node.size)
      parent.appendChild(img)
      return
    }
    case "br": parent.appendChild(document.createElement("br")); return
    case "hr": parent.appendChild(document.createElement("hr")); return
  }
}

export function renderTableCellContent(
  parent: HTMLElement,
  source: string,
  resolveSrc?: ResolveSrc,
  options?: CellParseOptions,
): void {
  for (const node of parseCell(source, options)) renderCellNode(parent, node, resolveSrc)
}

const MISSING_CELL_TITLE = "Missing source cell; add a column or edit Markdown source"

export function renderCellSlot(
  el: HTMLElement,
  cell: TableCellData | null,
  resolveSrc?: ResolveSrc,
  resolveReference?: CellParseOptions["resolveReference"],
): void {
  if (el.hasAttribute("style")) el.style.removeProperty("position")
  if (el.childNodes.length > 0) el.replaceChildren()
  if (cell === null) {
    el.classList.add("omd-table-cell-missing")
    el.setAttribute("aria-disabled", "true")
    el.title = MISSING_CELL_TITLE
    return
  }
  if (el.classList.contains("omd-table-cell-missing")) {
    el.classList.remove("omd-table-cell-missing")
    el.removeAttribute("aria-disabled")
    el.removeAttribute("title")
  }
  renderTableCellContent(el, cell.text, resolveSrc, { pipeEscapes: "gfm-table", resolveReference })
}

export function tableEqualityKey(table: TableData): string {
  const parts: string[] = []
  const encode = (cells: readonly (TableCellData | null)[]) =>
    cells.map(cell => (cell === null ? "\u0002" : cell.source)).join("\u0000")
  parts.push(encode(table.header.cells))
  for (const row of table.rows) parts.push(encode(row.cells))
  parts.push(table.aligns.join(","))
  return parts.join("\u0001")
}

function findChildTable(root: HTMLElement): HTMLTableElement | null {
  if (root.tagName === "TABLE") return root as HTMLTableElement
  for (let child = root.firstElementChild; child; child = child.nextElementSibling) {
    if (child.tagName === "TABLE") return child as HTMLTableElement
  }
  return root.querySelector<HTMLTableElement>("table")
}

function sectionRows(section: HTMLTableSectionElement | null | undefined): ArrayLike<Element> | undefined {
  if (!section) return undefined
  return section.rows ?? section.children
}

function rowCells(row: Element | undefined): ArrayLike<HTMLElement> | undefined {
  if (!row) return undefined
  const cells = (row as HTMLTableRowElement).cells
  return (cells ?? row.children) as ArrayLike<HTMLElement>
}

export function tableRowCellCollections(root: HTMLElement): ArrayLike<HTMLElement>[] {
  const table = findChildTable(root)
  if (!table) return []
  const rows: ArrayLike<HTMLElement>[] = []
  const headRow = sectionRows(table.tHead)?.[0]
  const headCells = rowCells(headRow)
  if (headCells && headCells.length > 0) rows.push(headCells)
  const bodies = table.tBodies
  for (let b = 0; b < bodies.length; b++) {
    const bodyRows = sectionRows(bodies[b])
    if (!bodyRows) continue
    for (let r = 0; r < bodyRows.length; r++) {
      const cells = rowCells(bodyRows[r])
      if (cells) rows.push(cells)
    }
  }
  return rows
}

export function tableCellElements(body: HTMLElement): HTMLElement[][] {
  return tableRowCellCollections(body).map(cells => Array.from(cells))
}

export function sameTableShape(a: TableData, b: TableData): boolean {
  return a.header.cells.length === b.header.cells.length
    && a.rows.length === b.rows.length
    && a.aligns.length === b.aligns.length
    && a.rows.every((row, index) => row.cells.length === b.rows[index].cells.length)
}
