import { syntaxTree } from "@codemirror/language"
import type { SyntaxNode } from "@lezer/common"
import { describe, expect, it } from "vitest"
import {
  deleteTableColumn,
  insertTableColumn,
  insertTableColumnBefore,
  insertTableRow,
  type TableSourceChange,
} from "../src/tables/edit"
import { tableDataFromNode, type TableData } from "../src/tables/model"
import { makeState } from "./helpers"

interface TableRecord {
  readonly data: TableData
  readonly text: string
  readonly start: number
}

function tableRecord(source: string): TableRecord {
  const state = makeState(source)
  let table: SyntaxNode | null = null
  const cursor = syntaxTree(state).cursor()
  do {
    if (cursor.name === "Table") {
      table = cursor.node
      break
    }
  } while (cursor.next())
  if (!table) throw new Error(`expected a Table node in ${JSON.stringify(source)}`)
  const data = tableDataFromNode(table, state)
  if (!data) throw new Error(`expected table data in ${JSON.stringify(source)}`)
  return { data, text: source.slice(table.from, table.to), start: table.from }
}

function applyChanges(source: string, changes: readonly TableSourceChange[]): string {
  let out = source
  for (const change of [...changes].sort((a, b) => b.from - a.from)) {
    out = out.slice(0, change.from) + change.insert + out.slice(change.to)
  }
  return out
}

type PipeStyle = "both" | "leading" | "trailing" | "none"

function frameRow(cells: readonly string[], style: PipeStyle): string {
  const inner = cells.join(" | ")
  switch (style) {
    case "both": return `| ${inner} |`
    case "leading": return `| ${inner}`
    case "trailing": return `${inner} |`
    case "none": return inner
  }
}

function buildTable(style: PipeStyle, columns: number, bodyRows: number): string {
  const header = Array.from({ length: columns }, (_, c) => `H${c + 1}`)
  const delimiter = Array.from({ length: columns }, () => "---")
  const lines = [frameRow(header, style), frameRow(delimiter, style)]
  for (let r = 0; r < bodyRows; r++) {
    lines.push(frameRow(Array.from({ length: columns }, (_, c) => `R${r}C${c}`), style))
  }
  return lines.join("\n")
}

interface OpCase {
  readonly name: string
  readonly rows: (bodyRows: number) => number
  readonly columns: (columns: number) => number
  readonly run: (record: TableRecord) => readonly TableSourceChange[] | null
}

function opsFor(style: PipeStyle, columns: number, bodyRows: number): OpCase[] {
  const ops: OpCase[] = []
  for (let afterRow = 0; afterRow <= bodyRows; afterRow++) {
    ops.push({
      name: `insert row after ${afterRow}`,
      rows: n => n + 1,
      columns: c => c,
      run: record => insertTableRow(record.text, record.data, afterRow),
    })
  }
  for (let column = 0; column < columns; column++) {
    ops.push({
      name: `insert column after ${column}`,
      rows: n => n,
      columns: c => c + 1,
      run: record => insertTableColumn(record.text, record.data, column),
    })
    ops.push({
      name: `insert column before ${column}`,
      rows: n => n,
      columns: c => c + 1,
      run: record => insertTableColumnBefore(record.text, record.data, column),
    })
  }
  if (columns > 1) {
    for (let column = 0; column < columns; column++) {
      ops.push({
        name: `delete column ${column}`,
        rows: n => n,
        columns: c => c - 1,
        run: record => deleteTableColumn(record.text, record.data, column),
      })
    }
  }
  return ops
}

const STYLES: readonly PipeStyle[] = ["both", "leading", "trailing", "none"]

describe("table structural edits preserve GFM pipe framing", () => {
  for (const style of STYLES) {
    for (const columns of [2, 3] as const) {
      for (const bodyRows of [0, 1, 2] as const) {
        const header = `H1..H${columns}`, rows = `${bodyRows} body rows`
        it(`${style} style, ${columns} columns, ${rows}`, () => {
          const source = buildTable(style, columns, bodyRows)
          const initial = tableRecord(source)
          expect(initial.data.rows).toHaveLength(bodyRows)
          for (const op of opsFor(style, columns, bodyRows)) {
            const changes = op.run(initial)
            expect(changes, `${op.name} returned null`).not.toBeNull()
            const sorted = [...changes!].sort((a, b) => a.from - b.from)
            for (let index = 1; index < sorted.length; index++) {
              expect(
                sorted[index].from,
                `${op.name} changes overlap at ${sorted[index].from}`,
              ).toBeGreaterThanOrEqual(sorted[index - 1].to)
            }
            const out = applyChanges(initial.text, changes!)
            let record: TableRecord
            try {
              record = tableRecord(out)
            } catch (error) {
              throw new Error(`${op.name} destroyed the table: ${(error as Error).message}\nsource:\n${out}`)
            }
            const expectedRows = op.rows(bodyRows)
            const expectedColumns = op.columns(columns)
            expect(record.data.rows, `${op.name} row count`).toHaveLength(expectedRows)
            expect(record.data.header.cells, `${op.name} header columns`).toHaveLength(expectedColumns)
            expect(record.data.delimiter.cells, `${op.name} delimiter columns`).toHaveLength(expectedColumns)
            for (const [r, row] of record.data.rows.entries()) {
              expect(row.cells, `${op.name} row ${r} width`).toHaveLength(expectedColumns)
              expect(row.cells.some(cell => cell === null), `${op.name} row ${r} has null cells`).toBe(false)
            }
            expect(record.data.header.cells.some(cell => cell === null)).toBe(false)
          }
        })
      }
    }
  }
})

describe("issue #127 table structural edits", () => {
  const SOURCE = "head1|head2-|\n|---|-"

  it("keeps the typed header-only table valid after row and column tools", () => {
    const initial = tableRecord(SOURCE)
    expect(initial.data.rows).toHaveLength(0)
    expect(initial.data.header.cells.map(cell => cell?.source)).toEqual(["head1", "head2-"])

    const row = insertTableRow(initial.text, initial.data, 0)
    expect(row).not.toBeNull()
    const withRow = tableRecord(applyChanges(initial.text, row!))
    expect(withRow.data.rows).toHaveLength(1)
    expect(withRow.data.rows[0].cells.map(cell => cell?.source.trim())).toEqual(["", ""])
    expect(withRow.data.header.cells.map(cell => cell?.source)).toEqual(["head1", "head2-"])

    for (const column of [0, 1]) {
      const after = insertTableColumn(initial.text, initial.data, column)
      expect(after).not.toBeNull()
      const record = tableRecord(applyChanges(initial.text, after!))
      expect(record.data.header.cells).toHaveLength(3)
      expect(record.data.header.cells.some(cell => cell === null)).toBe(false)
      expect(record.data.delimiter.cells).toHaveLength(3)

      const before = insertTableColumnBefore(initial.text, initial.data, column)
      expect(before).not.toBeNull()
      const beforeRecord = tableRecord(applyChanges(initial.text, before!))
      expect(beforeRecord.data.header.cells).toHaveLength(3)
      expect(beforeRecord.data.header.cells.some(cell => cell === null)).toBe(false)
    }

    const deleted = deleteTableColumn(initial.text, initial.data, 0)
    expect(deleted).not.toBeNull()
    const afterDelete = tableRecord(applyChanges(initial.text, deleted!))
    expect(afterDelete.data.header.cells).toHaveLength(1)
    expect(afterDelete.data.delimiter.cells).toHaveLength(1)
    expect(afterDelete.data.header.cells[0]?.source).toBe("head2-")
  })
})
