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
const INLINE_SIDE_PADDING_PX = 24
const CUSTOM_COLUMN_WIDTH_PX = 800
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
  readonly theme?: "light" | "dark"
}

interface ColumnMetrics {
  readonly canvas: number
  readonly text: number
  readonly fontPx: number
  readonly paddingLeft: number
  readonly paddingRight: number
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
  const url = options.theme ? `${HARNESS}&theme=${options.theme}` : HARNESS
  await page.goto(url)
  await expect(page.locator(`${ACTIVE_HOST} .omd-table table`).first()).toBeVisible()
  if (options.theme) {
    await expect(page.locator("html")).toHaveAttribute("data-theme", options.theme)
  }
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
        paddingLeft,
        paddingRight,
        contentLeft: rect.left + paddingLeft,
        contentRight: rect.right - paddingRight,
        scrollWidth: scroller.scrollWidth,
        clientWidth: scroller.clientWidth,
      }
    },
    { scrollerSel: ACTIVE_SCROLLER, contentSel: ACTIVE_CONTENT },
  )
}

function expectedText(canvas: number, fontPx: number, inlinePadding: number): number {
  return Math.min(
    canvas - inlinePadding,
    Math.max(
      MIN_MEASURE_EM * fontPx,
      Math.min(FLUID_CANVAS_RATIO * canvas, MAX_MEASURE_EM * fontPx),
    ),
  )
}

function inlinePadding(metrics: ColumnMetrics): number {
  return metrics.paddingLeft + metrics.paddingRight
}

async function applyUserColumnOverride(page: Page, widthPx: number): Promise<void> {
  await page.evaluate(width => {
    let style = document.getElementById("omd-user-theme")
    if (!style) {
      style = document.createElement("style")
      style.id = "omd-user-theme"
      document.head.appendChild(style)
    }
    style.textContent = `:root { --omd-content-width: ${width}px; }`
  }, widthPx)
  await waitAnimationFrames(page, 2)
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
    expect(metrics.paddingLeft).toBe(INLINE_SIDE_PADDING_PX)
    expect(metrics.paddingRight).toBe(INLINE_SIDE_PADDING_PX)
    const expected = expectedText(metrics.canvas, metrics.fontPx, inlinePadding(metrics))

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
    expectWithin(
      after.text,
      expectedText(after.canvas, after.fontPx, inlinePadding(after)),
      MEASURE_TOLERANCE_PX,
      "post-sidebar-hide text width",
    )
    expect(after.text - before.text).toBeGreaterThan(SIDEBAR_GROWTH_MIN_PX)
  })

  test("3. cap: 2560x1200 with both sidebars hidden caps text width at 76em", async ({ page }) => {
    await openScenario(page, { width: 2560, height: 1200, sidebar: false, outline: false })
    const metrics = await columnMetrics(page)

    expectWithin(metrics.text, MAX_MEASURE_EM * metrics.fontPx, MEASURE_TOLERANCE_PX, "76em cap")
  })

  test("4. narrow window: 900x800 fills canvas minus inline padding with no horizontal overflow", async ({ page }) => {
    await openScenario(page, { width: 900, height: 800, sidebar: false, outline: false })
    const metrics = await columnMetrics(page)
    expect(metrics.paddingLeft).toBe(INLINE_SIDE_PADDING_PX)
    expect(metrics.paddingRight).toBe(INLINE_SIDE_PADDING_PX)

    expectWithin(metrics.text, metrics.canvas - inlinePadding(metrics), MEASURE_TOLERANCE_PX, "narrow fill")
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
    expectWithin(metrics.text, expectedText(metrics.canvas, 20, inlinePadding(metrics)), MEASURE_TOLERANCE_PX, "20px font width")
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

  test("9. long tokens: URL wraps with no table scroll while inline code scrolls inside its own table", async ({ page }) => {
    await openScenario(page, { width: 1280, height: 1000, sidebar: true, outline: false })
    await page.locator(ACTIVE_SCROLLER).evaluate(el => {
      el.scrollTop = el.scrollHeight
    })
    const urlTableWrap = page.locator(`${ACTIVE_HOST} .omd-table`).filter({ hasText: "长链接示例" })
    const codeTableWrap = page.locator(`${ACTIVE_HOST} .omd-table`).filter({ hasText: "长代码示例" })
    await expect(urlTableWrap.locator("table")).toBeVisible()
    await expect(codeTableWrap.locator("table")).toBeVisible()
    await waitAnimationFrames(page, 2)

    const urlMetrics = await urlTableWrap.evaluate(wrap => {
      const body = wrap.querySelector(".omd-block-body")
      const link = wrap.querySelector('td a[href^="https://example.com/"]')
      if (!(body instanceof HTMLElement) || !(link instanceof HTMLElement)) {
        throw new Error("URL-only table body or link missing")
      }
      const lineRects = [...link.getClientRects()].filter(r => r.width > 0 && r.height > 0)
      return {
        bodyScrollWidth: body.scrollWidth,
        bodyClientWidth: body.clientWidth,
        linkRectCount: lineRects.length,
      }
    })
    expect(
      urlMetrics.bodyScrollWidth,
      `URL table overflowed horizontally (${urlMetrics.bodyScrollWidth} > ${urlMetrics.bodyClientWidth})`,
    ).toBeLessThanOrEqual(urlMetrics.bodyClientWidth)
    expect(
      urlMetrics.linkRectCount,
      `URL link did not wrap across multiple lines (${urlMetrics.linkRectCount} rect(s))`,
    ).toBeGreaterThan(1)

    const codeMetrics = await codeTableWrap.evaluate(wrap => {
      const body = wrap.querySelector(".omd-block-body")
      if (!(body instanceof HTMLElement)) throw new Error("Code-token table body missing")
      return { bodyScrollWidth: body.scrollWidth, bodyClientWidth: body.clientWidth }
    })
    expect(
      codeMetrics.bodyScrollWidth,
      `Code-token table did not scroll internally (${codeMetrics.bodyScrollWidth} <= ${codeMetrics.bodyClientWidth})`,
    ).toBeGreaterThan(codeMetrics.bodyClientWidth)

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

  test("11. floor: 1280x1000 with sidebar open clamps to 54em when 76% of canvas is narrower", async ({ page }) => {
    await openScenario(page, { width: 1280, height: 1000, sidebar: true, outline: false })
    const metrics = await columnMetrics(page)
    const floorPx = MIN_MEASURE_EM * metrics.fontPx

    expect(FLUID_CANVAS_RATIO * metrics.canvas).toBeLessThan(floorPx)
    expectWithin(metrics.text, floorPx, MEASURE_TOLERANCE_PX, "54em floor")
  })

  test("12. theme parity: dark inherits column measure and :root override applies in light and dark", async ({ page }) => {
    await openScenario(page, { width: 1536, height: 1000, sidebar: true, outline: false, theme: "dark" })
    const darkBefore = await columnMetrics(page)
    expectWithin(
      darkBefore.text,
      expectedText(darkBefore.canvas, darkBefore.fontPx, inlinePadding(darkBefore)),
      MEASURE_TOLERANCE_PX,
      "dark inherited text width",
    )

    await applyUserColumnOverride(page, CUSTOM_COLUMN_WIDTH_PX)
    const darkAfter = await columnMetrics(page)
    expectWithin(darkAfter.text, CUSTOM_COLUMN_WIDTH_PX, MEASURE_TOLERANCE_PX, "dark :root override")

    await openScenario(page, { width: 1536, height: 1000, sidebar: true, outline: false, theme: "light" })
    const lightBefore = await columnMetrics(page)
    expectWithin(
      lightBefore.text,
      expectedText(lightBefore.canvas, lightBefore.fontPx, inlinePadding(lightBefore)),
      MEASURE_TOLERANCE_PX,
      "light inherited text width",
    )
    await applyUserColumnOverride(page, CUSTOM_COLUMN_WIDTH_PX)
    const lightAfter = await columnMetrics(page)
    expectWithin(lightAfter.text, CUSTOM_COLUMN_WIDTH_PX, MEASURE_TOLERANCE_PX, "light :root override")
  })

  test("13. scrolled table click: rightmost cell edits cleanly without shifting thead th widths", async ({ page }) => {
    await openScenario(page, { width: 1280, height: 1000, sidebar: true, outline: false })
    // Scroll to the bottom first so CodeMirror mounts the lower table widgets,
    // and match by header text instead of `.nth(2)` in case virtualization unmounts Table 1.
    await page.locator(ACTIVE_SCROLLER).evaluate(el => {
      el.scrollTop = el.scrollHeight
    })
    const codeTableWrap = page.locator(`${ACTIVE_HOST} .omd-table`).filter({ hasText: "长代码示例" })
    await expect(codeTableWrap.locator("table")).toBeVisible()
    await codeTableWrap.scrollIntoViewIfNeeded()

    const scrollLeft = await codeTableWrap.evaluate(wrap => {
      const body = wrap.querySelector(".omd-block-body")
      if (!(body instanceof HTMLElement)) throw new Error("Code-token table body missing")
      body.scrollLeft = body.scrollWidth - body.clientWidth
      return body.scrollLeft
    })
    expect(scrollLeft).toBeGreaterThan(0)
    await waitAnimationFrames(page, 2)

    const headerWidths = () =>
      codeTableWrap.locator("thead th").evaluateAll(cells =>
        cells.map(cell => cell.getBoundingClientRect().width),
      )
    const before = await headerWidths()
    await codeTableWrap.locator("tbody tr").first().locator("td").last().click()
    await expect(codeTableWrap).toHaveClass(/\bomd-table-editing\b/)
    await expect(codeTableWrap.locator(".omd-table-cell-input")).toBeVisible()
    await waitAnimationFrames(page, 2)

    const after = await headerWidths()
    expect(after.length).toBe(before.length)
    for (let i = 0; i < before.length; i += 1) {
      expectWithin(after[i]!, before[i]!, EDGE_TOLERANCE_PX, `scrolled thead th[${i}] width`)
    }
  })
})
