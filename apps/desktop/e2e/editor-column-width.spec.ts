import { expect, test, type Locator, type Page } from "@playwright/test"

// Real-Chromium geometry and wrapping regression suite for the adaptive editor
// column (#121). All assertions compare relative layout bounds rather than pixel
// snapshots so they remain portable across font metrics and platforms.
const HARNESS = "/e2e/app-harness.html?scenario=column-width"
const ACTIVE_HOST = ".editor-host:not([hidden])"
const ACTIVE_SCROLLER = `${ACTIVE_HOST} .cm-editor > .cm-scroller`
const ACTIVE_CONTENT = `${ACTIVE_SCROLLER} > .cm-content`
const STORAGE_KEY_SIDEBAR_OPEN = "omd-sidebar-open"
const STORAGE_KEY_OUTLINE_OPEN = "omd-outline-open"
// 2 × 24px inline padding on `.cm-content` (`padding: 16px 24px max(16px, 50vh)`).
const INLINE_PADDING_PX = 48
const MEASURE_TOLERANCE_PX = 2
const EDGE_TOLERANCE_PX = 1
const MIN_MEASURE_EM = 54
const MAX_MEASURE_EM = 76
const FLUID_CANVAS_RATIO = 0.76
const SIDEBAR_GROWTH_MIN_PX = 100
const SAME_LINE_TOLERANCE_PX = 2
const SINGLE_LINE_HEIGHT_RATIO = 1.5
const FALLBACK_TABLE_LINE_HEIGHT = 1.6

interface ScenarioOptions {
  readonly width: number
  readonly height: number
  readonly sidebar: boolean
  readonly outline: boolean
}

interface ColumnMetrics {
  readonly canvas: number
  readonly text: number
  readonly fontPx: number
  readonly contentLeft: number
  readonly contentRight: number
  readonly scrollWidth: number
  readonly clientWidth: number
}

interface AppTestWindow {
  readonly __omdAppTest: {
    runMenuCommand(id: string): void
  }
}

/** Seed sidebar/outline visibility, open the fixture, and wait for tables to mount. */
async function openScenario(page: Page, options: ScenarioOptions): Promise<void> {
  await page.setViewportSize({ width: options.width, height: options.height })
  await page.addInitScript(
    ({ sidebarKey, outlineKey, sidebar, outline }) => {
      localStorage.setItem(sidebarKey, sidebar ? "1" : "0")
      localStorage.setItem(outlineKey, outline ? "1" : "0")
    },
    {
      sidebarKey: STORAGE_KEY_SIDEBAR_OPEN,
      outlineKey: STORAGE_KEY_OUTLINE_OPEN,
      sidebar: options.sidebar,
      outline: options.outline,
    },
  )
  await page.goto(HARNESS)
  await expect(page.locator(`${ACTIVE_HOST} .omd-table table`).first()).toBeVisible()
  // Blur the editor so no block enters source mode; initial caret sits on the H1.
  await page.evaluate(() => {
    const active = document.activeElement
    if (active instanceof HTMLElement) active.blur()
  })
  await waitAnimationFrames(page, 2)
}

async function waitAnimationFrames(page: Page, count: number): Promise<void> {
  await page.evaluate(
    frames =>
      new Promise<void>(resolve => {
        let remaining = frames
        const step = () => {
          remaining -= 1
          if (remaining <= 0) resolve()
          else requestAnimationFrame(step)
        }
        requestAnimationFrame(step)
      }),
    count,
  )
}

async function columnMetrics(page: Page): Promise<ColumnMetrics> {
  return page.evaluate(
    ({ scrollerSel, contentSel }) => {
      const scroller = document.querySelector(scrollerSel)
      const content = document.querySelector(contentSel)
      if (!(scroller instanceof HTMLElement) || !(content instanceof HTMLElement)) {
        throw new Error(`Editor layout nodes missing: ${scrollerSel} / ${contentSel}`)
      }
      const style = getComputedStyle(content)
      const paddingLeft = parseFloat(style.paddingLeft)
      const paddingRight = parseFloat(style.paddingRight)
      const rect = content.getBoundingClientRect()
      return {
        canvas: scroller.clientWidth,
        text: rect.width - paddingLeft - paddingRight,
        fontPx: parseFloat(style.fontSize),
        contentLeft: rect.left + paddingLeft,
        contentRight: rect.right - paddingRight,
        scrollWidth: scroller.scrollWidth,
        clientWidth: scroller.clientWidth,
      }
    },
    { scrollerSel: ACTIVE_SCROLLER, contentSel: ACTIVE_CONTENT },
  )
}

function expectedText(canvas: number, fontPx: number): number {
  return Math.min(
    canvas - INLINE_PADDING_PX,
    Math.max(
      MIN_MEASURE_EM * fontPx,
      Math.min(FLUID_CANVAS_RATIO * canvas, MAX_MEASURE_EM * fontPx),
    ),
  )
}

function expectWithin(actual: number, expected: number, tolerance: number, label: string): void {
  expect(
    Math.abs(actual - expected),
    `${label}: expected ${actual.toFixed(2)} to be within ±${tolerance}px of ${expected.toFixed(2)}`,
  ).toBeLessThanOrEqual(tolerance)
}

async function horizontalEdges(locator: Locator): Promise<{ readonly left: number; readonly right: number }> {
  return locator.evaluate(el => {
    const rect = el.getBoundingClientRect()
    return { left: rect.left, right: rect.right }
  })
}

async function wordLineSpreadPx(table: Locator, word: string): Promise<{ readonly rectCount: number; readonly spreadPx: number }> {
  return table.evaluate((root, needle) => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
    let node: Node | null
    while ((node = walker.nextNode())) {
      const value = node.textContent ?? ""
      const index = value.indexOf(needle)
      if (index < 0) continue
      const range = document.createRange()
      range.setStart(node, index)
      range.setEnd(node, index + needle.length)
      const rects = [...range.getClientRects()].filter(r => r.width > 0 && r.height > 0)
      if (rects.length === 0) return { rectCount: 0, spreadPx: Infinity }
      const tops = rects.map(r => r.top)
      return {
        rectCount: rects.length,
        spreadPx: Math.max(...tops) - Math.min(...tops),
      }
    }
    throw new Error(`Word not found in table: ${needle}`)
  }, word)
}

async function headerContentHeightRatio(
  table: Locator,
  label: string,
): Promise<{ readonly contentHeight: number; readonly lineHeight: number }> {
  return table.evaluate(
    (root, { text, fallbackRatio }) => {
      const header = [...root.querySelectorAll("thead th")].find(
        el => el.textContent?.trim() === text,
      )
      if (!(header instanceof HTMLElement)) {
        throw new Error(`Header cell not found: ${text}`)
      }
      const style = getComputedStyle(header)
      const rect = header.getBoundingClientRect()
      const verticalPadding = parseFloat(style.paddingTop) + parseFloat(style.paddingBottom)
      const verticalBorder = parseFloat(style.borderTopWidth) + parseFloat(style.borderBottomWidth)
      const parsedLineHeight = parseFloat(style.lineHeight)
      const lineHeight = Number.isFinite(parsedLineHeight)
        ? parsedLineHeight
        : parseFloat(style.fontSize) * fallbackRatio
      return {
        contentHeight: rect.height - verticalPadding - verticalBorder,
        lineHeight,
      }
    },
    { text: label, fallbackRatio: FALLBACK_TABLE_LINE_HEIGHT },
  )
}

test.describe("Adaptive editor column and table wrapping (#121)", () => {
  test("1. fluid middle: 1536x1000 with file tree open tracks clamp formula above 900px", async ({ page }) => {
    await openScenario(page, { width: 1536, height: 1000, sidebar: true, outline: false })
    const metrics = await columnMetrics(page)
    const expected = expectedText(metrics.canvas, metrics.fontPx)

    expectWithin(metrics.text, expected, MEASURE_TOLERANCE_PX, "fluid middle text width")
    expect(metrics.text).toBeGreaterThan(900)
  })

  test("2. sidebar response: hiding file tree widens the column by >100px and matches formula", async ({ page }) => {
    await openScenario(page, { width: 1536, height: 1000, sidebar: true, outline: false })
    const before = await columnMetrics(page)

    await page.evaluate(() => {
      (window as unknown as AppTestWindow).__omdAppTest.runMenuCommand("view-sidebar")
    })
    await expect(page.locator(".sidebar-primary")).toHaveClass(/\bis-hidden\b/)
    await expect.poll(async () => (await columnMetrics(page)).canvas - before.canvas).toBeGreaterThan(SIDEBAR_GROWTH_MIN_PX)
    await waitAnimationFrames(page, 2)

    const after = await columnMetrics(page)
    expect(after.text - before.text).toBeGreaterThan(SIDEBAR_GROWTH_MIN_PX)
    expectWithin(
      after.text,
      expectedText(after.canvas, after.fontPx),
      MEASURE_TOLERANCE_PX,
      "post-sidebar-hide text width",
    )
  })

  test("3. cap: 2560x1200 with both sidebars hidden caps text width at 76em", async ({ page }) => {
    await openScenario(page, { width: 2560, height: 1200, sidebar: false, outline: false })
    const metrics = await columnMetrics(page)

    expectWithin(metrics.text, MAX_MEASURE_EM * metrics.fontPx, MEASURE_TOLERANCE_PX, "76em cap")
  })

  test("4. narrow window: 900x800 fills canvas minus inline padding with no horizontal overflow", async ({ page }) => {
    await openScenario(page, { width: 900, height: 800, sidebar: false, outline: false })
    const metrics = await columnMetrics(page)

    expectWithin(metrics.text, metrics.canvas - INLINE_PADDING_PX, MEASURE_TOLERANCE_PX, "narrow fill")
    expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.clientWidth)
  })

  test("5. font size: 20px font at 1920x1000 scales the column proportionally (>=54em)", async ({ page }) => {
    await openScenario(page, { width: 1920, height: 1000, sidebar: false, outline: false })
    await page.evaluate(() => {
      document.documentElement.style.setProperty("--omd-font-size", "20px")
    })
    await expect.poll(async () => (await columnMetrics(page)).fontPx).toBe(20)
    await waitAnimationFrames(page, 2)

    const metrics = await columnMetrics(page)
    expectWithin(metrics.text, expectedText(metrics.canvas, 20), MEASURE_TOLERANCE_PX, "20px font width")
    expect(metrics.text / 20).toBeGreaterThanOrEqual(MIN_MEASURE_EM)
  })

  test("6. one column: 9-column table and code block match content-box edges with no scroller overflow", async ({ page }) => {
    await openScenario(page, { width: 1536, height: 1000, sidebar: true, outline: false })
    const tableBody = page.locator(`${ACTIVE_HOST} .omd-table .omd-block-body`).first()
    const topMetrics = await columnMetrics(page)
    const tableEdges = await horizontalEdges(tableBody)
    expectWithin(tableEdges.left, topMetrics.contentLeft, EDGE_TOLERANCE_PX, "table left edge")
    expectWithin(tableEdges.right, topMetrics.contentRight, EDGE_TOLERANCE_PX, "table right edge")

    const codeBlock = page.locator(`${ACTIVE_HOST} .omd-code`).first()
    await codeBlock.scrollIntoViewIfNeeded()
    await expect(codeBlock).toBeVisible()
    await waitAnimationFrames(page, 2)

    const codeMetrics = await columnMetrics(page)
    const codeEdges = await horizontalEdges(codeBlock)
    expectWithin(codeEdges.left, codeMetrics.contentLeft, EDGE_TOLERANCE_PX, "code block left edge")
    expectWithin(codeEdges.right, codeMetrics.contentRight, EDGE_TOLERANCE_PX, "code block right edge")

    expect(codeMetrics.scrollWidth).toBeLessThanOrEqual(codeMetrics.clientWidth)
  })

  test("7. no mid-word split: PostgreSQL and Elasticsearch stay on one line at 1280x1000", async ({ page }) => {
    await openScenario(page, { width: 1280, height: 1000, sidebar: true, outline: false })
    const firstTable = page.locator(`${ACTIVE_HOST} .omd-table table`).first()

    for (const word of ["PostgreSQL", "Elasticsearch"]) {
      const result = await wordLineSpreadPx(firstTable, word)
      expect(result.rectCount, `${word} should produce client rects`).toBeGreaterThan(0)
      expect(
        result.spreadPx,
        `${word} wrapped across lines (vertical rect top spread: ${result.spreadPx.toFixed(2)}px)`,
      ).toBeLessThan(SAME_LINE_TOLERANCE_PX)
    }
  })

  test("8. CJK headers: 负责人 and 日均请求量 stay on one line at 1280x1000", async ({ page }) => {
    await openScenario(page, { width: 1280, height: 1000, sidebar: true, outline: false })
    const firstTable = page.locator(`${ACTIVE_HOST} .omd-table table`).first()

    for (const label of ["负责人", "日均请求量"]) {
      const { contentHeight, lineHeight } = await headerContentHeightRatio(firstTable, label)
      expect(
        contentHeight,
        `${label} header height ${contentHeight.toFixed(2)}px exceeds 1.5x line-height ${lineHeight.toFixed(2)}px`,
      ).toBeLessThan(SINGLE_LINE_HEIGHT_RATIO * lineHeight)
    }
  })

  test("9. long tokens: URL wraps inside cell while unbroken inline code scrolls inside its table", async ({ page }) => {
    await openScenario(page, { width: 1280, height: 1000, sidebar: true, outline: false })
    const tokenTableWrap = page.locator(`${ACTIVE_HOST} .omd-table`).nth(1)
    await expect(tokenTableWrap).toHaveCount(1)
    await tokenTableWrap.scrollIntoViewIfNeeded()
    await expect(tokenTableWrap.locator("table")).toBeVisible()
    await waitAnimationFrames(page, 2)

    const tokenMetrics = await tokenTableWrap.evaluate(wrap => {
      const body = wrap.querySelector(".omd-block-body")
      const link = wrap.querySelector('td a[href^="https://example.com/"]')
      const urlCell = link?.closest("td")
      if (!(body instanceof HTMLElement) || !(urlCell instanceof HTMLElement)) {
        throw new Error("Long-token table body or URL cell missing")
      }
      return {
        urlScrollWidth: urlCell.scrollWidth,
        urlClientWidth: urlCell.clientWidth,
        bodyScrollWidth: body.scrollWidth,
        bodyClientWidth: body.clientWidth,
      }
    })

    expect(
      tokenMetrics.urlScrollWidth,
      `URL cell overflowed (${tokenMetrics.urlScrollWidth} > ${tokenMetrics.urlClientWidth})`,
    ).toBeLessThanOrEqual(tokenMetrics.urlClientWidth)
    expect(
      tokenMetrics.bodyScrollWidth,
      `Code-token table did not scroll internally (${tokenMetrics.bodyScrollWidth} <= ${tokenMetrics.bodyClientWidth})`,
    ).toBeGreaterThan(tokenMetrics.bodyClientWidth)

    const scroller = await columnMetrics(page)
    expect(scroller.scrollWidth).toBeLessThanOrEqual(scroller.clientWidth)
  })

  test("10. edit stability: clicking a body cell keeps every thead th width within 1px", async ({ page }) => {
    await openScenario(page, { width: 1280, height: 1000, sidebar: true, outline: false })
    const firstWrap = page.locator(`${ACTIVE_HOST} .omd-table`).first()
    const headerWidths = () =>
      firstWrap.locator("thead th").evaluateAll(cells =>
        cells.map(cell => cell.getBoundingClientRect().width),
      )

    const before = await headerWidths()
    expect(before.length).toBe(9)

    await firstWrap.locator("tbody tr").first().locator("td").first().click()
    await expect(firstWrap).toHaveClass(/\bomd-table-editing\b/)
    await waitAnimationFrames(page, 2)

    const after = await headerWidths()
    expect(after.length).toBe(before.length)
    for (let i = 0; i < before.length; i += 1) {
      expectWithin(after[i]!, before[i]!, EDGE_TOLERANCE_PX, `thead th[${i}] width`)
    }
  })
})
