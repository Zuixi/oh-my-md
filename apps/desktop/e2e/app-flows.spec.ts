import AxeBuilder from "@axe-core/playwright"
import { expect, test, type Page } from "@playwright/test"

const HARNESS = "/e2e/app-harness.html"
const ROADMAP_PATH = "/notes/roadmap.md"
const CONTENT_SELECTOR = ".editor-host:not([hidden]) .cm-content"

interface AppTestHandle {
  readDisk(path: string): string | null
  setDiskExternal(path: string, contents: string): void
  notifyWorkspaceChange(): void
  savedHistory(): readonly { readonly path: string; readonly contents: string }[]
  exportedHtmlHistory(): readonly { readonly path: string; readonly contents: string }[]
  runMenuCommand(id: string): void
  errors(): readonly string[]
}

type AppTestWindow = Window & { readonly __omdAppTest: AppTestHandle }

const activeEditor = (page: Page) => page.locator(CONTENT_SELECTOR)
const roadmapTreeItem = (page: Page) => page.locator(`[role="treeitem"][data-tree-path="${ROADMAP_PATH}"]`)

const readDisk = (page: Page, path: string): Promise<string | null> =>
  page.evaluate(p => (window as unknown as AppTestWindow).__omdAppTest.readDisk(p), path)

const setDiskExternal = (page: Page, path: string, contents: string): Promise<void> =>
  page.evaluate(
    ([p, c]) => (window as unknown as AppTestWindow).__omdAppTest.setDiskExternal(p, c),
    [path, contents] as const,
  )

const notifyWorkspaceChange = (page: Page): Promise<void> =>
  page.evaluate(() => (window as unknown as AppTestWindow).__omdAppTest.notifyWorkspaceChange())

const runMenuCommand = (page: Page, id: string): Promise<void> =>
  page.evaluate(
    commandId => (window as unknown as AppTestWindow).__omdAppTest.runMenuCommand(commandId),
    id,
  )

const appErrors = (page: Page): Promise<readonly string[]> =>
  page.evaluate(() => (window as unknown as AppTestWindow).__omdAppTest.errors())

const exportedHtmlHistory = (page: Page): Promise<readonly { readonly path: string; readonly contents: string }[]> =>
  page.evaluate(() => (window as unknown as AppTestWindow).__omdAppTest.exportedHtmlHistory())

type AxeResults = Awaited<ReturnType<AxeBuilder["analyze"]>>
const wcagScan = (builder: AxeBuilder): Promise<AxeResults> =>
  builder.withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze()
const violationSummary = (violations: AxeResults["violations"]): string =>
  violations
    .map(v => `${v.id}: ${v.help} (${v.nodes.map(n => n.html).join(" | ")})`)
    .join("\n")

async function openHarness(page: Page): Promise<void> {
  await page.goto(HARNESS)
  await expect(page.locator(".editor-host:not([hidden]) .cm-editor")).toBeVisible()
  await expect(activeEditor(page)).toContainText("Welcome")
  await expect(roadmapTreeItem(page)).toBeVisible()
}

async function openRoadmap(page: Page): Promise<void> {
  await roadmapTreeItem(page).click()
  await expect(page.locator(".topbar-file")).toHaveText("roadmap.md")
  await expect(activeEditor(page)).toContainText("Initial roadmap plan.")
}

async function appendParagraph(page: Page, text: string): Promise<void> {
  await activeEditor(page).locator(".cm-line").last().click()
  await page.keyboard.press("End")
  await page.keyboard.press("Enter")
  await page.keyboard.type(text)
  await expect(activeEditor(page)).toContainText(text)
}

test("opens workspace file from sidebar, edits in live preview, and saves cleanly", async ({ page }) => {
  await openHarness(page)
  await openRoadmap(page)

  await appendParagraph(page, "Added E2E item.")
  await expect(page.locator('[aria-label="Unsaved"]')).toBeVisible()

  await runMenuCommand(page, "save")

  await expect.poll(() => readDisk(page, ROADMAP_PATH)).toContain("Added E2E item.")
  await expect(page.locator('[aria-label="Unsaved"]')).toHaveCount(0)
  expect(await appErrors(page)).toEqual([])
})

test("surfaces external disk conflict banner and opens diff comparison without losing local edits", async ({ page }) => {
  await openHarness(page)
  await openRoadmap(page)

  await setDiskExternal(page, ROADMAP_PATH, "# Roadmap\n\nTheirs from disk.\n")
  await appendParagraph(page, "Mine in editor.")
  await runMenuCommand(page, "save")

  const banner = page.locator(".save-conflict-banner")
  await expect(banner).toBeVisible()
  await expect(banner).toContainText("changed on disk")
  await banner.getByRole("button", { name: "Compare" }).click()

  const diff = page.getByRole("region", { name: "Document differences" })
  await expect(diff).toBeVisible()
  await expect(diff).toContainText("Theirs from disk.")
  await expect(diff).toContainText("Mine in editor.")
  await expect.poll(() => readDisk(page, ROADMAP_PATH)).toContain("Theirs from disk.")
  await expect(activeEditor(page)).toContainText("Mine in editor.")
})

test("auto-merges a disjoint external write while typing and keeps undo scoped to user edits", async ({ page }) => {
  await openHarness(page)
  await openRoadmap(page)

  await appendParagraph(page, "User note.")
  await setDiskExternal(page, ROADMAP_PATH, "# Roadmap — Agent Updated\n\nInitial roadmap plan.\n")
  await notifyWorkspaceChange(page)

  await expect(activeEditor(page)).toContainText("Roadmap — Agent Updated")
  await expect(activeEditor(page)).toContainText("User note.")
  await expect(page.locator(".save-conflict-banner")).toHaveCount(0)
  await expect(page.locator(".save-transient-status")).toHaveText("Merged external changes.")

  await page.keyboard.type(" Still typing.")
  await expect(activeEditor(page)).toContainText("User note. Still typing.")

  await page.keyboard.press("ControlOrMeta+z")
  await expect(activeEditor(page)).toContainText("Roadmap — Agent Updated")
  await expect(activeEditor(page)).not.toContainText("User note.")

  const reviewEntry = page.locator(".statusbar-merge-review")
  await expect(reviewEntry).toBeVisible()
  await reviewEntry.click()
  const reviewDiff = page.getByRole("region", { name: "Document differences" })
  await expect(reviewDiff).toBeVisible()
  await expect(reviewDiff).toContainText("Roadmap — Agent Updated")

  await reviewDiff.getByRole("button", { name: /Go to line/ }).click()
  await expect(reviewDiff).toHaveCount(0)
  await expect(activeEditor(page)).toBeFocused()
  expect(await appErrors(page)).toEqual([])
})

test("flags a stale whole-file write that dropped the user's saved paragraph", async ({ page }) => {
  await openHarness(page)
  await openRoadmap(page)

  await appendParagraph(page, "User saved paragraph.")
  await runMenuCommand(page, "save")
  await expect.poll(() => readDisk(page, ROADMAP_PATH)).toContain("User saved paragraph.")

  await setDiskExternal(page, ROADMAP_PATH, "# Roadmap — Agent Updated\n\nInitial roadmap plan.\n")
  await notifyWorkspaceChange(page)

  await expect(activeEditor(page)).toContainText("Roadmap — Agent Updated")
  await expect(activeEditor(page)).toContainText("User saved paragraph.")
  await expect(page.locator(".save-conflict-banner")).toHaveCount(0)
  await expect(page.locator(".statusbar-merge-review"))
    .toContainText("Kept your saved text the external write left out")
  expect(await appErrors(page)).toEqual([])
})

test("restores a version history snapshot into a new tab via command palette", async ({ page }) => {
  await openHarness(page)
  await openRoadmap(page)

  await page.keyboard.press("ControlOrMeta+Shift+P")
  const paletteInput = page.getByRole("combobox")
  await expect(paletteInput).toBeVisible()
  await paletteInput.fill("Version History")
  await paletteInput.press("Enter")

  const history = page.getByRole("dialog", { name: "Version History" })
  await expect(history).toBeVisible()
  await history.getByRole("button", { name: /2 KB/ }).click()

  await expect(history).toHaveCount(0)
  await expect(activeEditor(page)).toContainText("Restored snapshot milestone.")
  expect(await appErrors(page)).toEqual([])
})

test("opens MediaLightbox on rendered image click and restores focus on Escape", async ({ page }) => {
  await openHarness(page)

  const image = page.locator('.editor-host:not([hidden]) img.omd-image[alt="Sample diagram"]')
  await expect(image).toBeVisible()
  await image.click()

  const lightbox = page.locator("dialog.media-lightbox")
  await expect(lightbox).toBeVisible()
  await expect(lightbox).toHaveAttribute("open", "")
  expect(await lightbox.evaluate(dialog => dialog.matches(":modal"))).toBe(true)
  await expect(lightbox.locator(".media-lightbox-zoom-readout")).toContainText("%")

  await page.keyboard.press("Escape")
  await expect(lightbox).toHaveCount(0)
  await expect(image).toHaveCount(1)
  expect(await appErrors(page)).toEqual([])
})

test("renders sequenceDiagram with reserved-keyword actor Par and opens MediaLightbox on first zoom click under StrictMode", async ({ page }) => {
  await openHarness(page)
  const parSequenceDoc = [
    "# Sequence Flow",
    "",
    "```mermaid",
    "sequenceDiagram",
    "    participant Ar as attempt_runner（子侧）",
    "    participant Par as 父 SessionActor（updates.rs）",
    "    Ar->>Par: RecordSubagentUsage",
    "    alt apply 成功",
    "        Par-->>Ar: ack",
    "        Note over Par: 可归因 → prompt + session",
    "    else apply 失败",
    "        Ar->>Par: MarkSubagentUsageNotApplied",
    "    end",
    "```",
    "",
    "Tail paragraph.",
  ].join("\n")
  await setDiskExternal(page, ROADMAP_PATH, parSequenceDoc)
  await roadmapTreeItem(page).click()
  await expect(page.locator(".topbar-file")).toHaveText("roadmap.md")

  const mermaidBody = page.locator('.editor-host:not([hidden]) .omd-mermaid .omd-block-body[data-omd-render="svg"]')
  await expect(mermaidBody).toBeVisible({ timeout: 10000 })
  await expect(mermaidBody.locator("svg")).toContainText("父 SessionActor（updates.rs）")
  await expect(mermaidBody.locator("svg")).not.toContainText("__omd_kw_")

  const expandBtn = page.locator(".editor-host:not([hidden]) .omd-mermaid .omd-mermaid-expand")
  await expandBtn.click()

  const lightbox = page.locator("dialog.media-lightbox.media-lightbox--mermaid")
  await expect(lightbox).toBeVisible()
  await expect(lightbox).toHaveAttribute("open", "")
  expect(await lightbox.evaluate(dialog => dialog.matches(":modal"))).toBe(true)
  await expect(lightbox.locator(".media-lightbox-svg-frame svg")).toContainText("父 SessionActor（updates.rs）")

  await page.keyboard.press("Escape")
  await expect(lightbox).toHaveCount(0)
  expect(await appErrors(page)).toEqual([])
})

test("passes structural WCAG/ARIA ergonomics invariants across the live App shell", async ({ page }) => {
  await openHarness(page)

  const audit = await page.evaluate(() => {
    const failures: string[] = []
    const describe = (element: Element) => element.outerHTML.slice(0, 240)

    const isRendered = (element: Element): boolean => {
      if (element.closest('[inert], [aria-hidden="true"], [hidden]')) return false
      const style = getComputedStyle(element)
      return style.display !== "none"
        && style.visibility !== "hidden"
        && element.getClientRects().length > 0
    }

    const accessibleName = (element: HTMLElement): string => {
      const label = (element.getAttribute("aria-label") ?? "").trim()
      if (label) return label
      const labelledBy = (element.getAttribute("aria-labelledby") ?? "").trim()
      if (labelledBy) {
        const fromIds = labelledBy
          .split(/\s+/)
          .map(id => document.getElementById(id)?.textContent?.trim() ?? "")
          .join(" ")
          .trim()
        if (fromIds) return fromIds
      }
      return (element.textContent ?? "").trim() || (element.getAttribute("title") ?? "").trim()
    }

    const buttons = [...document.querySelectorAll("button")].filter(isRendered)
    for (const button of buttons) {
      if (!accessibleName(button)) {
        failures.push(`button without accessible name: ${describe(button)}`)
      }
    }

    const nested = document.querySelectorAll(
      'button button, a button, button a, [role="tab"] [role="tab"]',
    )
    for (const element of nested) {
      if (isRendered(element)) {
        failures.push(`nested interactive content: ${describe(element)}`)
      }
    }

    const tablists = [...document.querySelectorAll('[role="tablist"]')].filter(isRendered)
    if (tablists.length === 0) failures.push("no rendered tablist")
    let tabs = 0
    for (const list of tablists) {
      const ownedIds = list.getAttribute("aria-owns")?.split(/\s+/).filter(Boolean) ?? []
      const listTabs = ownedIds.length > 0
        ? ownedIds
            .map(id => document.getElementById(id))
            .filter((el): el is HTMLElement => el !== null && el.getAttribute("role") === "tab")
        : [...list.querySelectorAll('[role="tab"]')]
      for (const tab of listTabs) {
        tabs += 1
        const selected = tab.getAttribute("aria-selected")
        if (selected !== "true" && selected !== "false") {
          failures.push(`tab without aria-selected: ${describe(tab)}`)
        }
      }
    }
    if (tabs === 0) failures.push("tablist owns no tabs")

    const trees = [...document.querySelectorAll('[role="tree"]')].filter(isRendered)
    if (trees.length === 0) failures.push("no rendered file tree")
    let treeitems = 0
    for (const tree of trees) {
      for (const item of tree.querySelectorAll('[role="treeitem"]')) {
        treeitems += 1
        const selected = item.getAttribute("aria-selected")
        if (selected !== "true" && selected !== "false") {
          failures.push(`treeitem without aria-selected: ${describe(item)}`)
        }
      }
    }
    if (treeitems === 0) failures.push("tree owns no treeitems")

    const appWindow = window as unknown as AppTestWindow
    return {
      failures,
      errors: [...appWindow.__omdAppTest.errors()],
      buttons: buttons.length,
      tabs,
      treeitems,
    }
  })

  expect(audit.failures, JSON.stringify(audit, null, 2)).toEqual([])
  expect(audit.errors).toEqual([])
  expect(audit.buttons).toBeGreaterThan(0)
  expect(audit.tabs).toBeGreaterThan(0)
  expect(audit.treeitems).toBeGreaterThan(0)
})

test("passes axe-core WCAG 2.1 AA audit across light theme, dark theme, settings modal, and media lightbox", async ({ page, browser }) => {
  const settleAndScan = async (targetPage: Page, surface: string, builder: AxeBuilder) => {
    await targetPage.evaluate(() =>
      Promise.all(
        document
          .getAnimations()
          .filter(anim => anim.effect?.getComputedTiming().iterations !== Infinity)
          .map(anim => anim.finished.catch(() => undefined)),
      ))
    const { violations } = await wcagScan(builder)
    expect(violations, `${surface}\n${violationSummary(violations)}`).toEqual([])
  }
  const violationsOf = (surface: string, builder: AxeBuilder) => settleAndScan(page, surface, builder)

  await openHarness(page)
  await expect(page.locator(".app.theme-light")).toBeVisible()
  await violationsOf("light shell", new AxeBuilder({ page }).exclude(".cm-editor"))

  await runMenuCommand(page, "preferences")
  const settingsDialog = page.locator(".settings-modal")
  await expect(settingsDialog).toBeVisible()
  await violationsOf("settings modal", new AxeBuilder({ page }).include(".settings-modal"))
  await page.keyboard.press("Escape")
  await expect(settingsDialog).toHaveCount(0)

  await page.locator('.editor-host:not([hidden]) img.omd-image[alt="Sample diagram"]').click()
  const lightbox = page.locator("dialog.media-lightbox")
  await expect(lightbox).toBeVisible()
  await violationsOf("media lightbox", new AxeBuilder({ page }).include("dialog.media-lightbox"))
  await page.keyboard.press("Escape")
  await expect(lightbox).toHaveCount(0)

  await page.goto(`${HARNESS}?theme=dark`)
  await expect(page.locator(".editor-host:not([hidden]) .cm-editor")).toBeVisible()
  await expect(roadmapTreeItem(page)).toBeVisible()
  await expect(page.locator(".app.theme-dark")).toBeVisible()
  await violationsOf("dark shell", new AxeBuilder({ page }).exclude(".cm-editor"))

  await page.locator(".statusbar").getByRole("button", { name: "Preferences" }).click()
  await expect(page.getByRole("dialog", { name: "Preferences" })).toBeVisible()
  await violationsOf("dark settings modal", new AxeBuilder({ page }).include(".settings-modal"))

  const linuxContext = await browser.newContext({
    userAgent: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/128.0.0.0 Safari/537.36",
  })
  try {
    const linuxPage = await linuxContext.newPage()
    await openHarness(linuxPage)
    await expect(linuxPage.locator(".app-menubar")).toBeVisible()
    await linuxPage.locator(".app-menubar").getByRole("button", { name: "View" }).click()
    await expect(linuxPage.getByRole("menu", { name: "View" })).toBeVisible()
    await settleAndScan(linuxPage, "linux menubar + open menu", new AxeBuilder({ page: linuxPage }).exclude(".cm-editor"))
  } finally {
    await linuxContext.close()
  }
})

test("opens the About dialog with icon, build date, and project link", async ({ page }) => {
  await openHarness(page)
  await runMenuCommand(page, "about")

  const dialog = page.getByRole("dialog", { name: "About oh-my-md" })
  await expect(dialog).toBeVisible()
  await expect(dialog.locator(".about-icon")).toBeVisible()
  await expect(dialog).toContainText("Version 0.1.5")
  await expect(dialog).toContainText("Built 2026-11-24")
  await expect(
    dialog.getByRole("button", { name: "github.com/Zuixi/oh-my-md" }),
  ).toBeVisible()
  await expect(dialog.getByRole("button", { name: "Close" })).toBeFocused()

  await dialog.getByRole("button", { name: "Close" }).click()
  await expect(dialog).toHaveCount(0)
})

test("preserves tab scrollTop across hidden host switches in a real browser", async ({ page }) => {
  await openHarness(page)
  const longDoc = `# Long Roadmap\n\n${Array.from({ length: 120 }, (_, i) => `Paragraph line ${i + 1} with enough content to scroll.`).join("\n\n")}\n`
  await setDiskExternal(page, ROADMAP_PATH, longDoc)
  await roadmapTreeItem(page).click()
  await expect(page.locator(".topbar-file")).toHaveText("roadmap.md")
  await expect(activeEditor(page)).toContainText("Paragraph line 1")

  const scroller = page.locator(".editor-host:not([hidden]) .cm-scroller")
  const scrolledTo = await scroller.evaluate(el => {
    el.scrollTop = 480
    return el.scrollTop
  })
  expect(scrolledTo).toBeGreaterThanOrEqual(300)

  await page.getByRole("tab", { name: /welcome\.md/i }).click()
  await expect(page.locator(".topbar-file")).toHaveText("welcome.md")

  await page.getByRole("tab", { name: /roadmap\.md/i }).click()
  await expect(page.locator(".topbar-file")).toHaveText("roadmap.md")
  await expect.poll(() => scroller.evaluate(el => el.scrollTop)).toBeGreaterThanOrEqual(scrolledTo - 2)
  expect(await appErrors(page)).toEqual([])
})

test("indexes complete outline off-thread beyond 3000-char init and 100KB MaxParseAhead in a real browser", async ({ page }) => {
  await openHarness(page)
  const chunk = "Writing clearly demands concrete evidence and disciplined editing across long sections. ".repeat(280)
  const hugeDoc = [
    chunk.slice(0, 2_400),
    "## Useful",
    chunk.slice(0, 3_200),
    "## Clear",
    chunk,
    "## Yours",
    chunk,
    "## Making it",
    chunk,
    "## Getting it on the page",
    chunk,
    "## Final Beyond 100KB",
  ].join("\n\n")
  expect(hugeDoc.length).toBeGreaterThan(100_000)

  await setDiskExternal(page, ROADMAP_PATH, hugeDoc)
  await roadmapTreeItem(page).click()
  await expect(page.locator(".topbar-file")).toHaveText("roadmap.md")

  await page.locator(".outline-toggle-btn").click()
  const outlinePanel = page.locator("#outline-panel")
  await expect(outlinePanel).not.toHaveClass(/is-hidden/)

  for (const heading of ["Useful", "Clear", "Yours", "Making it", "Getting it on the page", "Final Beyond 100KB"]) {
    await expect(outlinePanel.getByRole("button", { name: heading })).toBeVisible()
  }

  await outlinePanel.getByRole("button", { name: "Final Beyond 100KB" }).click()
  await expect(activeEditor(page)).toContainText("Final Beyond 100KB")
  expect(await appErrors(page)).toEqual([])
})

test("auto-indexes a >2MiB deferred document when the outline panel is already open", async ({ page }) => {
  await openHarness(page)

  await page.locator(".outline-toggle-btn").click()
  const outlinePanel = page.locator("#outline-panel")
  await expect(outlinePanel).not.toHaveClass(/is-hidden/)

  const line = `${"word ".repeat(200)}\n`
  const deferredDoc = `# Deferred Opening\n\n${line.repeat(2_200)}\n## Deferred Ending\n`
  expect(deferredDoc.length).toBeGreaterThan(2 * 1024 * 1024)

  await setDiskExternal(page, ROADMAP_PATH, deferredDoc)
  await roadmapTreeItem(page).click()
  await expect(page.locator(".topbar-file")).toHaveText("roadmap.md")

  await expect(outlinePanel.getByRole("button", { name: "Deferred Opening" })).toBeVisible({ timeout: 15_000 })
  await expect(outlinePanel.getByRole("button", { name: "Deferred Ending" })).toBeVisible({ timeout: 15_000 })
  expect(await appErrors(page)).toEqual([])
})

test("switches language to Japanese and Korean in Settings, updates html lang and UI copy, and exports HTML with matching lang", async ({ page }) => {
  await openHarness(page)
  await openRoadmap(page)
  await expect(page.locator("html")).toHaveAttribute("lang", "en")

  await runMenuCommand(page, "preferences")
  const settingsDialog = page.locator(".settings-modal")
  await expect(settingsDialog).toBeVisible()
  const localeSelect = settingsDialog.locator("#setting-locale")
  await expect(localeSelect).toBeVisible()

  await localeSelect.selectOption("ja")
  await expect(page.locator("html")).toHaveAttribute("lang", "ja")
  await expect(settingsDialog.locator(".settings-title")).toHaveText("設定")
  await expect(settingsDialog.locator(".settings-section-title")).toHaveText("一般")
  await page.keyboard.press("Escape")
  await expect(settingsDialog).toHaveCount(0)

  await runMenuCommand(page, "export-html")
  await expect.poll(async () => (await exportedHtmlHistory(page)).length).toBe(1)
  const jaExport = (await exportedHtmlHistory(page))[0]!
  expect(jaExport.contents).toContain('<html lang="ja"')

  await runMenuCommand(page, "preferences")
  await expect(settingsDialog).toBeVisible()
  await localeSelect.selectOption("ko")
  await expect(page.locator("html")).toHaveAttribute("lang", "ko")
  await expect(settingsDialog.locator(".settings-title")).toHaveText("환경설정")
  await expect(settingsDialog.locator(".settings-section-title")).toHaveText("일반")
  await page.keyboard.press("Escape")
  await expect(settingsDialog).toHaveCount(0)

  await runMenuCommand(page, "export-html")
  await expect.poll(async () => (await exportedHtmlHistory(page)).length).toBe(2)
  const koExport = (await exportedHtmlHistory(page))[1]!
  expect(koExport.contents).toContain('<html lang="ko"')

  await runMenuCommand(page, "preferences")
  await expect(settingsDialog).toBeVisible()
  await localeSelect.selectOption("en")
  await expect(page.locator("html")).toHaveAttribute("lang", "en")
  await expect(settingsDialog.locator(".settings-title")).toHaveText("Preferences")
  await expect(settingsDialog.locator(".settings-section-title")).toHaveText("General")
  await page.keyboard.press("Escape")
  await expect(settingsDialog).toHaveCount(0)

  expect(await appErrors(page)).toEqual([])
})
