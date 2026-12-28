import { expect, test, type Locator, type Page } from "@playwright/test"

const HARNESS = "/e2e/app-harness.html"
const ROADMAP_PATH = "/notes/roadmap.md"
const ATX_LEVELS = [1, 2, 3, 4, 5, 6] as const
const EXPECTED_ATX_INDENTS_PX = [8, 18, 28, 38, 48, 58] as const
const EXPECTED_ALL_INDENTS_PX = [...EXPECTED_ATX_INDENTS_PX, 8, 18] as const
const EXPECTED_HEADINGS = [
  ...ATX_LEVELS.map(level => `Level ${level} heading`),
  "Setext level 1",
  "Setext level 2",
] as const
const MIN_TEXT_WIDTH_PX = 120

interface AppTestHandle {
  setDiskExternal(path: string, contents: string): void
  errors(): readonly string[]
}
type AppTestWindow = Window & { readonly __omdAppTest: AppTestHandle }

const ALL_LEVELS_DOC = [
  ...ATX_LEVELS.map(level => `${"#".repeat(level)} Level ${level} heading\n\nBody ${level}.`),
  "Setext level 1\n===\n\nBody setext 1.",
  "Setext level 2\n---\n\nBody setext 2.",
].join("\n\n")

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
  for (const heading of EXPECTED_HEADINGS) {
    await expect(container.getByRole("button", { name: heading })).toBeVisible()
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
  expect(rows.map(row => row.paddingLeft)).toEqual([...EXPECTED_ALL_INDENTS_PX])
  for (let i = 1; i < ATX_LEVELS.length; i++) {
    expect(rows[i].textLeft).toBeGreaterThan(rows[i - 1].textLeft)
  }
  expect(rows[ATX_LEVELS.length - 1].textWidth).toBeGreaterThanOrEqual(MIN_TEXT_WIDTH_PX)
}

test("the outline panel indents H1-H6, Setext H1/H2, and clamps out-of-range levels", async ({ page }) => {
  await openAllLevelsDoc(page)
  await page.locator(".outline-toggle-btn").click()
  const panel = page.locator("#outline-panel")
  await expect(panel).not.toHaveClass(/is-hidden/)

  expectLadder(await rowGeometry(panel))

  const clamped = await panel.locator(".outline-item").first().evaluate(row => {
    const el = row as HTMLElement
    const original = el.style.getPropertyValue("--omd-outline-level")
    el.style.setProperty("--omd-outline-level", "0")
    const low = parseFloat(getComputedStyle(el).paddingLeft)
    el.style.setProperty("--omd-outline-level", "9")
    const high = parseFloat(getComputedStyle(el).paddingLeft)
    el.style.setProperty("--omd-outline-level", original)
    return { low, high }
  })
  expect(clamped).toEqual({ low: 8, high: 58 })
  expect(await page.evaluate(() => (window as unknown as AppTestWindow).__omdAppTest.errors())).toEqual([])
})

test("the collapsed hover peek uses the same H1-H6 and Setext indent ladder", async ({ page }) => {
  await openAllLevelsDoc(page)
  await page.locator(".outline-toggle-btn").hover()
  const peek = page.locator(".outline-hover-popover")
  await expect(peek).toBeVisible()

  expectLadder(await rowGeometry(peek))
  expect(await page.evaluate(() => (window as unknown as AppTestWindow).__omdAppTest.errors())).toEqual([])
})
