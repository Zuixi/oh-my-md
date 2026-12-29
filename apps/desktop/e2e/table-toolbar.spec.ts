import { expect, test } from "@playwright/test"

const DOC = ["| A | B |", "| --- | --- |", "| a | b |", "", "after"].join("\n")

test("renders tables with zero floating toolbars or edit buttons and edits via right-click menu", async ({ page }) => {
  await page.goto(`/e2e/harness.html?doc=${encodeURIComponent(DOC)}`)
  await expect(page.locator(".omd-table table")).toBeVisible()
  await expect(page.locator(".omd-table-toolbar")).toHaveCount(0)
  await expect(page.locator(".omd-table-toolbar-floating")).toHaveCount(0)
  await expect(page.locator(".omd-table .omd-block-edit")).toHaveCount(0)

  const firstTd = page.locator(".omd-table tbody td").first()
  await firstTd.click({ button: "right" })
  const menu = page.locator(".omd-table-menu")
  await expect(menu).toBeVisible()
  await menu.locator("[data-act='insert-row']").click()
  await expect(menu).toHaveCount(0)

  const rows = await page.evaluate(() =>
    (window as any).__view.state.doc.toString().split("\n").filter((l: string) => l.startsWith("|")).length)
  expect(rows).toBe(4)
})

test("right-click menu switches between rendered table and source view cleanly", async ({ page }) => {
  await page.goto(`/e2e/harness.html?doc=${encodeURIComponent(DOC)}`)
  await page.locator(".omd-table tbody td").first().click({ button: "right" })
  await page.locator(".omd-table-menu [data-act='view-source']").click()
  await expect(page.locator(".omd-table")).toHaveCount(0)
  await expect(page.locator(".omd-table-src")).toHaveCount(3)

  await page.locator(".omd-table-src").last().click({ button: "right" })
  const menu = page.locator(".omd-table-menu")
  await expect(menu).toBeVisible()
  await menu.locator("[data-act='exit-source']").click()
  await expect(page.locator(".omd-table table")).toBeVisible()
})

test("right-click menu clears cell content and works in global Source mode", async ({ page }) => {
  await page.goto(`/e2e/harness.html?doc=${encodeURIComponent(DOC)}`)
  await page.locator(".omd-table tbody td").first().click({ button: "right" })
  await page.locator(".omd-table-menu [data-act='clear-cell']").click()
  expect(await page.evaluate(() => (window as any).__view.state.doc.toString())).toContain("|  | b |")

  await page.evaluate(() => (window as any).__setLivePreview(false))
  await expect(page.locator(".omd-table")).toHaveCount(0)
  await page.locator(".cm-line").first().click({ button: "right", position: { x: 12, y: 8 } })
  const menu = page.locator(".omd-table-menu")
  await expect(menu).toBeVisible()
  await expect(menu.locator("[data-act='view-source']")).toHaveCount(0)
  await menu.locator("[data-act='align-center']").click()
  expect(await page.evaluate(() => (window as any).__view.state.doc.toString())).toContain("| :---: | --- |")
})

test("typing header and delimiter followed by Enter immediately renders the live HTML table and focuses cell (1, 0)", async ({ page }) => {
  await page.goto("/e2e/harness.html?doc=")
  await page.keyboard.type("|fdafds|fdasfs|")
  await page.keyboard.press("Enter")
  await page.keyboard.type("|---|---|")
  await page.keyboard.press("Enter")

  await expect(page.locator(".omd-table table")).toBeVisible()
  await expect(page.locator(".omd-table-src")).toHaveCount(0)
  await expect(page.locator(".omd-table-cell-input")).toBeFocused()

  await page.keyboard.type("fs1")
  await page.keyboard.press("Tab")
  await page.keyboard.type("fdfdd3")
  await page.keyboard.press("Tab")
  await page.keyboard.type("fdaf")
  await page.keyboard.press("Tab")
  await page.keyboard.type("fadf")
  await page.keyboard.press("Enter")
  await page.keyboard.type("below")

  await expect(page.locator(".omd-table table")).toBeVisible()
  await expect(page.locator(".omd-table-src")).toHaveCount(0)
  await expect(page.locator(".omd-table-cell-input")).toHaveCount(0)
  await expect(page.locator(".omd-table tbody tr")).toHaveCount(2)
  await expect(page.locator(".omd-table tbody td").nth(0)).toHaveText("fs1")
  await expect(page.locator(".omd-table tbody td").nth(1)).toHaveText("fdfdd3")
  await expect(page.locator(".omd-table tbody td").nth(2)).toHaveText("fdaf")
  await expect(page.locator(".omd-table tbody td").nth(3)).toHaveText("fadf")
  expect(await page.evaluate(() => (window as any).__view.state.doc.toString())).toContain(
    "| fdaf | fadf |\n\nbelow",
  )
})

test("clicking or exiting below a rendered table and typing ASCII or CJK IME creates prose outside the table, never a new table row", async ({ page }) => {
  const userTable = [
    "|fdafds|fdasfs |",
    "|---|--- |",
    "|fs1|fdfdd3 |",
    "| fasfd | fasfd |",
    "",
  ].join("\n")
  await page.goto(`/e2e/harness.html?doc=${encodeURIComponent(userTable)}`)
  const tableWrap = page.locator(".omd-table")
  await expect(tableWrap.locator("table")).toBeVisible()
  await expect(tableWrap.locator("tbody tr")).toHaveCount(2)

  const box = await tableWrap.boundingBox()
  expect(box).not.toBeNull()
  await page.mouse.click(box!.x + 24, box!.y + box!.height + 24)
  await expect(page.locator(".omd-table-cell-input")).toHaveCount(0)

  await page.keyboard.type("1.hhhs")
  await expect(tableWrap.locator("tbody tr")).toHaveCount(2)
  expect(await page.evaluate(() => (window as any).__view.state.doc.toString())).toBe(
    `${userTable}\n1.hhhs`,
  )

  const noNewlineEof = userTable.trimEnd()
  await page.goto(`/e2e/harness.html?doc=${encodeURIComponent(noNewlineEof)}`)
  await expect(tableWrap.locator("tbody tr")).toHaveCount(2)
  const box2 = await tableWrap.boundingBox()
  await page.mouse.click(box2!.x + 24, box2!.y + box2!.height + 24)
  await expect(page.locator(".omd-table-cell-input")).toHaveCount(0)

  const client = await page.context().newCDPSession(page)
  await client.send("Input.imeSetComposition", { text: "zhong", selectionStart: 5, selectionEnd: 5 })
  await client.send("Input.imeSetComposition", { text: "中文", selectionStart: 2, selectionEnd: 2 })
  await client.send("Input.insertText", { text: "中文" })
  await expect(tableWrap.locator("tbody tr")).toHaveCount(2)
  expect(await page.evaluate(() => (window as any).__view.state.doc.toString())).toBe(
    `${noNewlineEof}\n\n中文`,
  )

  await page.goto(`/e2e/harness.html?doc=${encodeURIComponent(DOC)}`)
  await page.locator(".omd-table tbody td").first().click()
  await page.keyboard.press("ControlOrMeta+Enter")
  await client.send("Input.imeSetComposition", { text: "zhong", selectionStart: 5, selectionEnd: 5 })
  await client.send("Input.imeSetComposition", { text: "中文", selectionStart: 2, selectionEnd: 2 })
  await client.send("Input.insertText", { text: "中文" })
  await page.keyboard.type("mid")
  await expect(page.locator(".omd-table tbody tr")).toHaveCount(1)
  expect(await page.evaluate(() => (window as any).__view.state.doc.toString())).toBe(
    "| A | B |\n| --- | --- |\n| a | b |\n\n中文mid\nafter",
  )
})
