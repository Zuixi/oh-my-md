import { expect, test, type Page } from "@playwright/test"

const TABLE_DOC = [
  "intro",
  "",
  "| Name | Value |",
  "| --- | --- |",
  "| alpha | beta |",
  "| gamma | delta |",
  "",
  "tail",
].join("\n")

const QUOTED_TABLE_DOC = [
  "> | Name | Value |",
  "> | --- | --- |",
  "> | alpha | beta |",
  "> | gamma | delta |",
].join("\n")

type HarnessWindow = Window & {
  __docText: () => string
  __view: {
    contentDOM: HTMLElement
    state: { doc: { toString(): string } }
    dispatch: (spec: { selection: { anchor: number; head?: number } }) => void
  }
}

const docText = (page: Page) =>
  page.evaluate(() => (window as unknown as HarnessWindow).__docText())

async function selectSubstring(page: Page, target: string): Promise<void> {
  await page.evaluate(needle => {
    const view = (window as unknown as HarnessWindow).__view
    const text = view.state.doc.toString()
    const from = text.indexOf(needle)
    if (from < 0) throw new Error(`missing substring: ${needle}`)
    view.dispatch({ selection: { anchor: from, head: from + needle.length } })
  }, target)
}

async function pasteIntoContent(page: Page, plainText: string, html?: string): Promise<void> {
  await page.evaluate(({ plainText, html }) => {
    const view = (window as unknown as HarnessWindow).__view
    const data = new DataTransfer()
    data.setData("text/plain", plainText)
    if (html !== undefined) data.setData("text/html", html)
    view.contentDOM.dispatchEvent(new ClipboardEvent("paste", {
      bubbles: true,
      cancelable: true,
      clipboardData: data,
    }))
  }, { plainText, html })
}

async function pasteIntoActiveCellInput(page: Page, plainText: string, html?: string): Promise<void> {
  await page.evaluate(({ plainText, html }) => {
    const input = document.querySelector<HTMLInputElement>(".omd-table-cell-input")
    if (!input) throw new Error("missing .omd-table-cell-input")
    input.focus()
    input.setSelectionRange(0, input.value.length)
    const data = new DataTransfer()
    data.setData("text/plain", plainText)
    if (html !== undefined) data.setData("text/html", html)
    input.dispatchEvent(new ClipboardEvent("paste", {
      bubbles: true,
      cancelable: true,
      clipboardData: data,
    }))
  }, { plainText, html })
}

test("active cell input multiline and pipe paste renders <br> on one row and undoes cleanly", async ({ page }) => {
  await page.goto(`/e2e/harness.html?doc=${encodeURIComponent(TABLE_DOC)}`)
  await expect(page.locator(".omd-table tbody tr")).toHaveCount(2)

  await page.locator(".omd-table tbody tr").nth(0).locator("td").nth(0).click()
  await expect(page.locator(".omd-table-cell-input")).toHaveCount(1)

  await pasteIntoActiveCellInput(page, "line1\nline2|extra")

  await expect.poll(() => docText(page)).toContain("| line1<br>line2\\|extra | beta |")
  await expect(page.locator(".omd-table tbody tr")).toHaveCount(2)
  await expect(page.locator(".omd-table tbody tr").nth(0).locator("td").nth(0).locator("br")).toHaveCount(1)

  await page.keyboard.press("ControlOrMeta+z")
  await expect.poll(() => docText(page)).toBe(TABLE_DOC)
})

test("source-revealed table multiline paste converts newlines to <br> and re-renders intact", async ({ page }) => {
  await page.goto(`/e2e/harness.html?doc=${encodeURIComponent(TABLE_DOC)}`)
  await expect(page.locator(".omd-table tbody tr")).toHaveCount(2)

  await page.locator(".omd-table tbody tr").nth(0).locator("td").nth(0).click({ button: "right" })
  await page.locator('.omd-table-menu [data-act="view-source"]').click()
  await expect(page.locator(".omd-table")).toHaveCount(0)
  await expect(page.locator(".omd-table-src").first()).toBeVisible()

  await selectSubstring(page, "alpha")
  await pasteIntoContent(page, "first\nsecond|pipe")

  await expect.poll(() => docText(page)).toContain("| first<br>second\\|pipe | beta |")
  expect((await docText(page)).split("\n")).toHaveLength(8)

  await page.evaluate(() => {
    const view = (window as unknown as HarnessWindow).__view
    view.dispatch({ selection: { anchor: 0 } })
  })
  await expect(page.locator(".omd-table tbody tr")).toHaveCount(2)
  await expect(page.locator(".omd-table tbody tr").nth(0).locator("td").nth(0).locator("br")).toHaveCount(1)
  await expect(page.locator(".omd-table tbody tr").nth(0).locator("td").nth(0)).toContainText("second|pipe")
})

test("Global Source Mode multiline paste converts newlines to <br> and returns to intact Live Preview", async ({ page }) => {
  await page.goto(`/e2e/harness.html?doc=${encodeURIComponent(TABLE_DOC)}`)
  await expect(page.locator(".omd-table tbody tr")).toHaveCount(2)

  await page.keyboard.press("ControlOrMeta+e")
  await expect(page.locator(".omd-table")).toHaveCount(0)

  await selectSubstring(page, "beta")
  await pasteIntoContent(page, "row1\nrow2|col")

  await expect.poll(() => docText(page)).toContain("| alpha | row1<br>row2\\|col |")
  expect((await docText(page)).split("\n")).toHaveLength(8)

  await page.keyboard.press("ControlOrMeta+e")
  await expect(page.locator(".omd-table tbody tr")).toHaveCount(2)
  await expect(page.locator(".omd-table tbody tr").nth(0).locator("td").nth(1).locator("br")).toHaveCount(1)
  await expect(page.locator(".omd-table tbody tr").nth(0).locator("td").nth(1)).toContainText("row2|col")
})

test("external HTML multiline paste stays intact in Source Mode and blockquote-nested tables", async ({ page }) => {
  await page.goto(`/e2e/harness.html?doc=${encodeURIComponent(TABLE_DOC)}`)
  await expect(page.locator(".omd-table tbody tr")).toHaveCount(2)

  await page.keyboard.press("ControlOrMeta+e")
  await expect(page.locator(".omd-table")).toHaveCount(0)

  await selectSubstring(page, "gamma")
  await pasteIntoContent(page, "first\nsecond", "<p>first</p><p>second</p>")

  await expect.poll(() => docText(page)).toContain("| first<br>second | delta |")
  expect((await docText(page)).split("\n")).toHaveLength(8)

  await page.keyboard.press("ControlOrMeta+e")
  await expect(page.locator(".omd-table tbody tr")).toHaveCount(2)
  await expect(page.locator(".omd-table tbody tr").nth(1).locator("td").nth(0).locator("br")).toHaveCount(1)

  await page.goto(`/e2e/harness.html?doc=${encodeURIComponent(QUOTED_TABLE_DOC)}`)
  await expect(page.locator(".omd-table tbody tr")).toHaveCount(2)

  await page.keyboard.press("ControlOrMeta+e")
  await expect(page.locator(".omd-table")).toHaveCount(0)

  await selectSubstring(page, "alpha")
  await pasteIntoContent(page, "first\nsecond", "<p>first</p><p>second</p>")

  await expect.poll(() => docText(page)).toContain("> | first<br>second | beta |")
  expect((await docText(page)).split("\n")).toHaveLength(4)

  await page.keyboard.press("ControlOrMeta+e")
  await expect(page.locator(".omd-table tbody tr")).toHaveCount(2)
  await expect(page.locator(".omd-table tbody tr").nth(0).locator("td").nth(0).locator("br")).toHaveCount(1)
})
