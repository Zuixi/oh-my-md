import { expect, test, type Page } from "@playwright/test"

const DOC = "| Name | Value |\n| --- | --- |\n| input | **bold** text |\n| alpha | end |\n\nafter"
const url = `/e2e/harness.html?tableDirectEdit=1&doc=${encodeURIComponent(DOC)}`
const docText = (page: Page) => page.evaluate(() => (window as unknown as { __docText: () => string }).__docText())
const cell = (page: Page, row: number, col: number) =>
  page.locator(".omd-table tbody tr").nth(row).locator("td").nth(col)

async function drag(page: Page, from: [number, number], to: [number, number], toX: number) {
  const a = (await cell(page, ...from).boundingBox())!
  const b = (await cell(page, ...to).boundingBox())!
  await page.mouse.move(a.x + 8, a.y + a.height / 2)
  await page.mouse.down()
  await page.mouse.move(b.x + toX, b.y + b.height / 2, { steps: 8 })
  await page.mouse.up()
}

test("typing over a cross-cell drag selection keeps the table shape", async ({ page }) => {
  await page.goto(url)
  await drag(page, [0, 0], [1, 1], 20)
  await page.keyboard.type("Q")
  const doc = await docText(page)
  expect(doc.split("\n").slice(0, 4).map(line => (line.match(/\|/g) ?? []).length)).toEqual([3, 3, 3, 3])
  expect(doc).toContain("Q")
  expect(doc.endsWith("\n\nafter")).toBe(true)
})

test("Delete over a cross-cell drag selection clears cell text but keeps every pipe", async ({ page }) => {
  await page.goto(url)
  await drag(page, [0, 0], [1, 1], 20)
  await page.keyboard.press("Delete")
  const doc = await docText(page)
  expect(doc.split("\n").slice(0, 4).map(line => (line.match(/\|/g) ?? []).length)).toEqual([3, 3, 3, 3])
  expect(doc.endsWith("\n\nafter")).toBe(true)
})

test("typing over a drag selection inside one cell replaces just that text", async ({ page }) => {
  await page.goto(url)
  await drag(page, [0, 0], [0, 0], 30)
  await page.keyboard.type("Q")
  const doc = await docText(page)
  expect(doc).toContain("Q")
  expect(doc.split("\n")[2]).toMatch(/^\| .*Q.* \| \*\*bold\*\* text \|$/)
  expect(doc.endsWith("\n\nafter")).toBe(true)
})

test("Ctrl+A then Backspace still deletes the whole document including the table", async ({ page }) => {
  await page.goto(url)
  await page.locator(".cm-content").click()
  await page.keyboard.press("ControlOrMeta+a")
  await page.keyboard.press("Backspace")
  expect(await docText(page)).toBe("")
})
