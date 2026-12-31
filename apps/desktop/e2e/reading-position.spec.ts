import { expect, test, type Page } from "@playwright/test"

const HARNESS = "/e2e/app-harness.html?persistSession=1"
const ROADMAP_PATH = "/notes/roadmap.md"

interface AppTestHandle {
  setDiskExternal(path: string, contents: string): void
  runMenuCommand(id: string): void
  flushSession(): Promise<void>
  errors(): readonly string[]
}

type AppTestWindow = Window & { readonly __omdAppTest: AppTestHandle }

function buildLongReport(): string {
  const sections: string[] = ["# Quarterly Architecture Report", ""]
  for (let i = 1; i <= 90; i++) {
    sections.push(`## Section ${i}: Subsystem Analysis`)
    sections.push("")
    sections.push(`Detailed findings for section ${i} covering latency, throughput, and memory bounds across desktop platforms.`)
    sections.push("")
    if (i % 10 === 0) {
      sections.push("| Metric | Baseline | Target |")
      sections.push("| --- | --- | --- |")
      sections.push(`| Latency ${i} | 12ms | 4ms |`)
      sections.push("")
    }
  }
  return sections.join("\n")
}

const activeScroller = (page: Page) => page.locator(".editor-host:not([hidden]) .cm-scroller")
const activeContent = (page: Page) => page.locator(".editor-host:not([hidden]) .cm-content")
const roadmapTreeItem = (page: Page) => page.locator(`[role="treeitem"][data-tree-path="${ROADMAP_PATH}"]`)

async function readTopVisibleLineAnchor(page: Page): Promise<{ text: string; offsetTopPx: number } | null> {
  return page.evaluate(() => {
    const scroller = document.querySelector<HTMLElement>(".editor-host:not([hidden]) .cm-scroller")
    if (!scroller) return null
    const scrollerTop = scroller.getBoundingClientRect().top
    const lines = scroller.querySelectorAll<HTMLElement>(".cm-content > .cm-line, .cm-content > .omd-block")
    for (const line of lines) {
      if (line.classList.contains("cm-gap")) continue
      const rect = line.getBoundingClientRect()
      if (rect.bottom > scrollerTop + 4 && (line.textContent ?? "").trim().length > 0) {
        return {
          text: (line.textContent ?? "").trim(),
          offsetTopPx: Math.round(rect.top - scrollerTop),
        }
      }
    }
    return null
  })
}

test("restores exact scroll viewport and cursor across tab close/reopen and app relaunch without paddingTop drift", async ({ page }) => {
  await page.goto(HARNESS)
  await expect(activeContent(page)).toContainText("Welcome")

  const report = buildLongReport()
  await page.evaluate(
    ([path, contents]) => (window as unknown as AppTestWindow).__omdAppTest.setDiskExternal(path, contents),
    [ROADMAP_PATH, report] as const,
  )

  await roadmapTreeItem(page).click()
  await expect(page.locator(".topbar-file")).toHaveText("roadmap.md")
  await expect(activeContent(page)).toContainText("Quarterly Architecture Report")

  await activeScroller(page).evaluate(el => { el.scrollTop = 1450 })
  await expect.poll(() => activeScroller(page).evaluate(el => Math.round(el.scrollTop))).toBeGreaterThan(1400)

  const targetParagraph = activeContent(page).locator(".cm-line", { hasText: "Detailed findings for section" }).first()
  await targetParagraph.click()
  await expect.poll(() => readTopVisibleLineAnchor(page)).not.toBeNull()
  const beforeCloseAnchor = (await readTopVisibleLineAnchor(page))!
  const beforeCloseCursor = (await page.locator(".statusbar-right").textContent()) ?? ""
  expect(beforeCloseCursor).not.toContain("1:1")

  await page.evaluate(() => (window as unknown as AppTestWindow).__omdAppTest.runMenuCommand("close"))
  await expect(page.locator(".topbar-file")).toHaveText("welcome.md")

  await roadmapTreeItem(page).click()
  await expect(page.locator(".topbar-file")).toHaveText("roadmap.md")
  await expect.poll(async () => {
    const after = await readTopVisibleLineAnchor(page)
    return Boolean(after && after.text === beforeCloseAnchor.text && Math.abs(after.offsetTopPx - beforeCloseAnchor.offsetTopPx) <= 2)
  }).toBe(true)
  await expect(page.locator(".statusbar-right")).toHaveText(beforeCloseCursor)

  await activeScroller(page).evaluate(el => { el.scrollTop = 2600 })
  await expect.poll(async () => {
    const anchor = await readTopVisibleLineAnchor(page)
    return Boolean(anchor && anchor.text !== beforeCloseAnchor.text)
  }).toBe(true)
  const beforeReloadAnchor = (await readTopVisibleLineAnchor(page))!
  await page.evaluate(() => (window as unknown as AppTestWindow).__omdAppTest.flushSession())

  await page.reload()
  await expect(page.locator(".topbar-file")).toHaveText("roadmap.md")
  await expect.poll(async () => {
    const after = await readTopVisibleLineAnchor(page)
    return Boolean(after && after.text === beforeReloadAnchor.text && Math.abs(after.offsetTopPx - beforeReloadAnchor.offsetTopPx) <= 2)
  }).toBe(true)
  await expect(page.locator(".statusbar-right")).toHaveText(beforeCloseCursor)

  const errors = await page.evaluate(() => (window as unknown as AppTestWindow).__omdAppTest.errors())
  expect(errors).toEqual([])
})
