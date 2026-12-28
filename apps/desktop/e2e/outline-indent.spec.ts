import { expect, test, type Locator, type Page } from "@playwright/test"

// Real-browser proof of the outline indent ladder (issue #130). happy-dom cannot
// resolve `clamp()` over a custom property, so the geometry lives here. Both
// outline surfaces (the docked panel and the collapsed hover peek) render the
// same list and must agree on every heading level the Markdown spec allows.
const HARNESS = "/e2e/app-harness.html"
const ROADMAP_PATH = "/notes/roadmap.md"
const HEADING_LEVELS = [1, 2, 3, 4, 5, 6] as const
// Pins the pre-#130 H1–H4 geometry so the fix cannot shift the levels that
// already rendered correctly; H5/H6 continue the same 10px ladder.
const EXPECTED_INDENT_PX = [8, 18, 28, 38, 48, 58] as const
// Deepest level must still leave room for a readable heading in the 220px peek.
const MIN_TEXT_WIDTH_PX = 120

interface AppTestHandle {
  setDiskExternal(path: string, contents: string): void
  errors(): readonly string[]
}
type AppTestWindow = Window & { readonly __omdAppTest: AppTestHandle }

const ALL_LEVELS_DOC = HEADING_LEVELS
  .map(level => `${"#".repeat(level)} Level ${level} heading\n\nBody ${level}.`)
  .join("\n\n")

interface RowGeometry {
  readonly paddingLeft: number
  readonly textLeft: number
  readonly textWidth: number
}

async function openAllLevelsDoc(page: Page): Promise<void> {
  await page.goto(HARNESS)
  const treeItem = page.locator(`[role="treeitem"][data-tree-path="${ROADMAP_PATH}"]`)
  await expect(treeItem).toBeVisible()
  await page.evaluate(
    ([path, contents]) => (window as unknown as AppTestWindow).__omdAppTest.setDiskExternal(path, contents),
    [ROADMAP_PATH, ALL_LEVELS_DOC] as const,
  )
  await treeItem.click()
  await expect(page.locator(".topbar-file")).toHaveText("roadmap.md")
}

async function rowGeometry(container: Locator): Promise<RowGeometry[]> {
  for (const level of HEADING_LEVELS) {
    await expect(container.getByRole("button", { name: `Level ${level} heading` })).toBeVisible()
  }
  return container.locator(".outline-item").evaluateAll(rows =>
    rows.map(row => {
      const style = getComputedStyle(row)
      const paddingLeft = parseFloat(style.paddingLeft)
      const box = row.getBoundingClientRect()
      return {
        paddingLeft,
        textLeft: box.left + paddingLeft,
        textWidth: row.clientWidth - paddingLeft - parseFloat(style.paddingRight),
      }
    }),
  )
}

function expectLadder(rows: readonly RowGeometry[]): void {
  expect(rows.map(row => row.paddingLeft)).toEqual([...EXPECTED_INDENT_PX])
  for (let i = 1; i < rows.length; i++) {
    expect(rows[i].textLeft).toBeGreaterThan(rows[i - 1].textLeft)
  }
  expect(rows[rows.length - 1].textWidth).toBeGreaterThanOrEqual(MIN_TEXT_WIDTH_PX)
}

test("the outline panel indents every heading level from H1 to H6", async ({ page }) => {
  await openAllLevelsDoc(page)
  await page.locator(".outline-toggle-btn").click()
  const panel = page.locator("#outline-panel")
  await expect(panel).not.toHaveClass(/is-hidden/)

  expectLadder(await rowGeometry(panel))
  expect(await page.evaluate(() => (window as unknown as AppTestWindow).__omdAppTest.errors())).toEqual([])
})

test("the collapsed hover peek uses the same H1 to H6 indent ladder", async ({ page }) => {
  await openAllLevelsDoc(page)
  await page.locator(".outline-toggle-btn").hover()
  const peek = page.locator(".outline-hover-popover")
  await expect(peek).toBeVisible()

  expectLadder(await rowGeometry(peek))
  expect(await page.evaluate(() => (window as unknown as AppTestWindow).__omdAppTest.errors())).toEqual([])
})
