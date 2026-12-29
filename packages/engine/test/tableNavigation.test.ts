import { describe, expect, it } from "vitest"
import { cellAt, cellBelow, cellBelowFromHit, nextCell, nextCellFromHit, tableAt } from "../src/tables/navigate"
import { makeState } from "./helpers"

const DOC = ["Intro.", "", "| A | B |", "| --- | --- |", "| a | b |", "", "Outro."].join("\n")
const at = (needle: string, from = 0) => DOC.indexOf(needle, from)

describe("tableAt", () => {
  it("finds the table node and its source slice", () => {
    const state = makeState(DOC)
    const table = tableAt(state, at("a"))
    expect(table).not.toBeNull()
    expect(table!.from).toBe(DOC.indexOf("| A"))
    expect(table!.source.startsWith("| A | B |")).toBe(true)
    expect(table!.data.rows.length).toBe(1)
  })

  it("returns null outside a table", () => {
    const state = makeState(DOC)
    expect(tableAt(state, at("Intro"))).toBeNull()
  })

  it("finds the table when the caret rests on its end boundary", () => {
    const state = makeState(DOC)
    const inside = tableAt(state, at("b"))!
    expect(inside).not.toBeNull()
    const boundary = tableAt(state, inside.to)
    expect(boundary).not.toBeNull()
    expect(boundary!.from).toBe(inside.from)
    expect(boundary!.to).toBe(inside.to)
    expect(tableAt(state, inside.to + 1)).toBeNull()
  })
})

describe("cellAt", () => {
  it("maps a caret in the header to row 0", () => {
    const state = makeState(DOC)
    const hit = cellAt(state, at("A"))
    expect(hit?.slot.row).toBe(0)
    expect(hit?.slot.col).toBe(0)
  })

  it("maps a caret in a body cell to its row and column", () => {
    const state = makeState(DOC)
    const hit = cellAt(state, at("b"))
    expect(hit?.slot.row).toBe(1)
    expect(hit?.slot.col).toBe(1)
  })

  it("maps a caret on the table end boundary to the last cell", () => {
    const state = makeState(DOC)
    const inside = tableAt(state, at("b"))!
    const hit = cellAt(state, inside.to)
    expect(hit?.slot.row).toBe(1)
    expect(hit?.slot.col).toBe(1)
  })

  it("maps a caret on a pipe to the cell on its left", () => {
    const state = makeState(DOC)
    const hit = cellAt(state, at("|", DOC.indexOf("| a")))
    expect(hit?.slot.row).toBe(1)
    expect(hit?.slot.col).toBe(0)
  })
})

describe("nextCell", () => {
  it("walks forward across the header into the first body row", () => {
    const state = makeState(DOC)
    const next = nextCell(state, at("B"), 1)
    expect(next?.row).toBe(1)
    expect(next?.col).toBe(0)
  })

  it("walks backward from the first body cell into the header", () => {
    const state = makeState(DOC)
    const prev = nextCell(state, at("a"), -1)
    expect(prev?.row).toBe(0)
    expect(prev?.col).toBe(1)
  })

  it("returns null past the last cell", () => {
    const state = makeState(DOC)
    expect(nextCell(state, at("b"), 1)).toBeNull()
  })

  it("handles header, first/last cell, and ragged rows without off-by-one", () => {
    const ragged = [
      "| H1 | H2 | H3 |",
      "| --- | --- | --- |",
      "| r1c1 | r1c2 |",
      "| r2c1 | r2c2 | r2c3 |",
    ].join("\n")
    const state = makeState(ragged)
    const posOf = (needle: string) => ragged.indexOf(needle)

    expect(nextCell(state, posOf("H1"), -1)).toBeNull()
    expect(nextCell(state, posOf("H3"), 1)).toMatchObject({ row: 1, col: 0 })

    expect(nextCell(state, posOf("r1c2"), 1)).toMatchObject({ row: 2, col: 0 })
    expect(nextCell(state, posOf("r2c1"), -1)).toMatchObject({ row: 1, col: 1 })
    expect(nextCell(state, posOf("r2c3"), 1)).toBeNull()

    const hit = cellAt(state, posOf("r1c2"))!
    expect(nextCellFromHit(hit, 1)).toMatchObject({ row: 2, col: 0 })
    expect(nextCellFromHit(hit, -1)).toMatchObject({ row: 1, col: 0 })
  })
})

describe("cellBelow", () => {
  it("moves vertically across header (row 0) and data rows (rows[row - 1]) including ragged rows", () => {
    const ragged = [
      "| H1 | H2 | H3 |",
      "| --- | --- | --- |",
      "| r1c1 | r1c2 |",
      "| r2c1 | r2c2 | r2c3 |",
    ].join("\n")
    const state = makeState(ragged)
    const posOf = (needle: string) => ragged.indexOf(needle)

    expect(cellBelow(state, posOf("H1"), -1)).toBeNull()
    expect(cellBelow(state, posOf("H1"), 1)).toMatchObject({ row: 1, col: 0 })
    expect(cellBelow(state, posOf("H3"), 1)).toBeNull()
    expect(cellBelow(state, posOf("r1c2"), -1)).toMatchObject({ row: 0, col: 1 })
    expect(cellBelow(state, posOf("r1c2"), 1)).toMatchObject({ row: 2, col: 1 })
    expect(cellBelow(state, posOf("r2c3"), -1)).toBeNull()
    expect(cellBelow(state, posOf("r2c2"), 1)).toBeNull()

    const hit = cellAt(state, posOf("r1c2"))!
    expect(cellBelowFromHit(hit, -1)).toMatchObject({ row: 0, col: 1 })
    expect(cellBelowFromHit(hit, 1)).toMatchObject({ row: 2, col: 1 })
  })
})
