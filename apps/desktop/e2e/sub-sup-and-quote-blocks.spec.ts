import { expect, test, type Page } from "@playwright/test"

const SUB_SUP_DOC = "Formula H~2~O and power 2^10^ here.\n\nnext line"

const QUOTE_BLOCKS_DOC = [
  "> | a | b |",
  "> |---|---|",
  "> | 1 | 2 |",
  "",
  "> > $$",
  "> > x = 1",
  "> > $$",
  "",
  "> ---",
  "",
  "> > ```js",
  "> > const x = 1",
  "> > ```",
  "",
  "tail",
].join("\n")

const open = (page: Page, doc: string) =>
  page.goto(`/e2e/harness.html?doc=${encodeURIComponent(doc)}`)

test("renders subscript and superscript with shifted baselines and smaller font", async ({ page }) => {
  await open(page, SUB_SUP_DOC)
  await page.evaluate(() => {
    const end = window.__view.state.doc.length
    window.__view.dispatch({ selection: { anchor: end } })
  })

  const sub = page.locator(".omd-sub")
  const sup = page.locator(".omd-sup")
  await expect(sub).toHaveText("2")
  await expect(sup).toHaveText("10")

  const metrics = await page.evaluate(() => {
    const line = document.querySelector(".cm-line") as HTMLElement
    const subEl = document.querySelector(".omd-sub") as HTMLElement
    const supEl = document.querySelector(".omd-sup") as HTMLElement
    const lineStyle = getComputedStyle(line)
    const subStyle = getComputedStyle(subEl)
    const supStyle = getComputedStyle(supEl)
    return {
      lineFont: parseFloat(lineStyle.fontSize),
      subFont: parseFloat(subStyle.fontSize),
      supFont: parseFloat(supStyle.fontSize),
      subAlign: subStyle.verticalAlign,
      supAlign: supStyle.verticalAlign,
      subTop: subEl.getBoundingClientRect().top,
      supTop: supEl.getBoundingClientRect().top,
    }
  })

  expect(metrics.subAlign).toBe("sub")
  expect(metrics.supAlign).toBe("super")
  expect(metrics.subFont).toBeLessThan(metrics.lineFont)
  expect(metrics.supFont).toBeLessThan(metrics.lineFont)
  expect(metrics.subTop).toBeGreaterThan(metrics.supTop)
  expect(await page.evaluate(() => window.__harnessErrors)).toEqual([])
})

test("indents block widgets inside plain blockquotes clear of the quote bars", async ({ page }) => {
  await open(page, QUOTE_BLOCKS_DOC)
  await page.evaluate(() => {
    const end = window.__view.state.doc.length
    window.__view.dispatch({ selection: { anchor: end } })
  })

  await expect(page.locator(".omd-table.omd-blockquote-1")).toBeVisible()
  await expect(page.locator(".omd-math.omd-blockquote-2")).toBeVisible()
  await expect(page.locator(".omd-hr-block.omd-blockquote-1")).toBeVisible()
  await expect(page.locator(".omd-code.omd-blockquote-2")).toBeVisible()

  const geometry = await page.evaluate(() => {
    const read = (selector: string) => {
      const el = document.querySelector(selector) as HTMLElement
      const style = getComputedStyle(el)
      return {
        fontSize: parseFloat(style.fontSize),
        paddingLeft: parseFloat(style.paddingLeft),
        paddingTop: parseFloat(style.paddingTop),
      }
    }
    return {
      table: read(".omd-table.omd-blockquote-1"),
      math: read(".omd-math.omd-blockquote-2"),
      hr: read(".omd-hr-block.omd-blockquote-1"),
      code: read(".omd-code.omd-blockquote-2"),
      codeHeader: read(".omd-code.omd-blockquote-2 > .omd-code-header"),
      codeBody: read(".omd-code.omd-blockquote-2 > .omd-code-body"),
    }
  })

  expect(geometry.table.paddingLeft).toBeCloseTo(geometry.table.fontSize, 1)
  expect(geometry.table.paddingTop).toBeCloseTo(0.8 * geometry.table.fontSize, 1)
  expect(geometry.math.paddingLeft).toBeCloseTo(2 * geometry.math.fontSize, 1)
  expect(geometry.math.paddingTop).toBeCloseTo(4, 1)
  expect(geometry.hr.paddingLeft).toBeCloseTo(geometry.hr.fontSize, 1)
  expect(geometry.hr.paddingTop).toBeCloseTo(0.4 * geometry.hr.fontSize, 1)
  expect(geometry.code.paddingLeft).toBe(0)
  expect(geometry.codeHeader.paddingLeft).toBeCloseTo(2 * geometry.codeHeader.fontSize + 10, 1)
  expect(geometry.codeBody.paddingLeft).toBeCloseTo(2 * geometry.codeBody.fontSize, 1)
  expect(await page.evaluate(() => window.__harnessErrors)).toEqual([])
})
