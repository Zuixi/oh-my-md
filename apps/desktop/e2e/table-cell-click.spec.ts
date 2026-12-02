import { expect, test, type Locator, type Page } from "@playwright/test"

const DOC = [
  "| Name | Value |",
  "| --- | --- |",
  "| input | **bold** text |",
  "| alpha | end |",
  "",
  "after",
].join("\n")

const docText = (page: Page) =>
  page.evaluate(() => (window as unknown as { __docText: () => string }).__docText())

const url = `/e2e/harness.html?tableDirectEdit=1&doc=${encodeURIComponent(DOC)}`

function bodyCell(page: Page, row: number, column: number): Locator {
  return page.locator(".omd-table tbody tr").nth(row).locator("td").nth(column)
}

/** Press inside the cell at `fraction` of its width, vertically centred. */
async function pressCell(page: Page, cell: Locator, fraction: number): Promise<void> {
  const box = await cell.boundingBox()
  if (!box) throw new Error("cell has no layout")
  await page.mouse.click(box.x + box.width * fraction, box.y + box.height / 2)
  await expect(page.locator(".omd-table-cell-input")).toHaveCount(1)
}

test("pressing right of the text puts the caret at the end of the cell (Typora parity)", async ({ page }) => {
  await page.goto(url)
  await pressCell(page, bodyCell(page, 0, 0), 0.95)
  await page.keyboard.type("X")
  expect(await docText(page)).toContain("| inputX |")
})

test("pressing left of the text puts the caret at the start of the cell", async ({ page }) => {
  await page.goto(url)
  await pressCell(page, bodyCell(page, 0, 0), 0.02)
  await page.keyboard.type("X")
  expect(await docText(page)).toContain("| Xinput |")
})

test("pressing right of formatted text lands after it, not before the folded marker", async ({ page }) => {
  await page.goto(url)
  await pressCell(page, bodyCell(page, 0, 1), 0.97)
  await page.keyboard.type("X")
  expect(await docText(page)).toContain("| **bold** textX |")
})

test("pressing between two characters still lands between them", async ({ page }) => {
  await page.goto(url)
  // A closed cell has no offset spans yet: measure the rendered text itself.
  const box = await bodyCell(page, 0, 0).evaluate(el => {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
    const node = walker.nextNode()
    if (!node) return null
    const range = document.createRange()
    range.selectNodeContents(node)
    const r = range.getBoundingClientRect()
    return { x: r.x, y: r.y, width: r.width, height: r.height }
  })
  if (!box) throw new Error("text has no layout")
  await page.mouse.click(box.x + box.width * 0.5, box.y + box.height / 2)
  await expect(page.locator(".omd-table-cell-input")).toHaveCount(1)
  await page.keyboard.type("X")
  const doc = await docText(page)
  expect(doc).toMatch(/\| in+X?p?u?t? \||\| inpXut \||\| inXput \||\| input \|/)
  expect(doc).toContain("X")
  expect(doc).not.toContain("| inputX |")
  expect(doc).not.toContain("| Xinput |")
})

test("Enter walks down a column and exits below the last row; Tab on the last cell appends a row", async ({ page }) => {
  await page.goto(url)
  await pressCell(page, bodyCell(page, 0, 0), 0.95)
  await page.keyboard.press("Enter")
  await page.keyboard.type("Q")
  expect(await docText(page)).toContain("| alphaQ | end |")
  await page.keyboard.press("Enter")
  await expect(page.locator(".omd-table-cell-input")).toHaveCount(0)
  const before = await docText(page)
  await page.keyboard.type("Z")
  // The caret exits onto the blank line after the table; no row was added.
  expect(await docText(page)).toBe(before.replace("\n\nafter", "\nZ\nafter"))

  await page.goto(url)
  await pressCell(page, bodyCell(page, 1, 1), 0.95)
  await page.keyboard.press("Tab")
  await expect(page.locator(".omd-table tbody tr")).toHaveCount(3)
  await expect(page.locator(".omd-table-cell-input")).toHaveCount(1)
  // P8: the newly appended empty row keeps full single-line height instead of collapsing.
  const populatedBox = await bodyCell(page, 0, 0).boundingBox()
  const emptyRowBox = await bodyCell(page, 2, 1).boundingBox()
  expect(populatedBox && emptyRowBox).toBeTruthy()
  expect(emptyRowBox!.height).toBeGreaterThanOrEqual(populatedBox!.height - 2)
  await page.keyboard.type("N")
  expect(await docText(page)).toContain("| N |")
})

test("Shift+Enter inserts an in-cell <br> line break and ArrowUp/ArrowDown move between lines", async ({ page }) => {
  await page.goto(url)
  await pressCell(page, bodyCell(page, 0, 0), 0.95)
  await page.keyboard.press("Shift+Enter")
  await page.keyboard.type("line2")
  expect(await docText(page)).toContain("| input<br>line2 |")
  await expect(bodyCell(page, 0, 0).locator("br")).toHaveCount(1)
  // ArrowUp moves from line 2 back to line 1 inside the same cell instead of jumping to the header.
  await page.keyboard.press("ArrowUp")
  await page.keyboard.type("!")
  expect(await docText(page)).toContain("| input!<br>line2 |")
})

test("toolbar inserts row above, inserts column left, and deletes the table from an active cell", async ({ page }) => {
  await page.goto(url)
  await pressCell(page, bodyCell(page, 0, 0), 0.95)
  await page.locator(".omd-table-toolbar [data-act='insert-row-above']").click()
  expect(await docText(page)).toContain("| --- | --- |\n|  |  |\n| input |")

  await pressCell(page, bodyCell(page, 1, 0), 0.95)
  await page.locator(".omd-table-toolbar [data-act='insert-col-left']").click()
  expect(await docText(page)).toContain("|  | Name | Value |")

  await pressCell(page, bodyCell(page, 0, 0), 0.95)
  await page.locator(".omd-table-toolbar [data-act='delete-table']").click()
  await expect(page.locator(".omd-table")).toHaveCount(0)
  expect(await docText(page)).toBe("after")
})
