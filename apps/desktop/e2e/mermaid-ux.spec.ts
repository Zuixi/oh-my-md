import { expect, test } from "@playwright/test"

const WIDE_AND_NARROW_DOC = [
  "# Mermaid Width & Scroll QA",
  "",
  "```mermaid",
  "flowchart LR",
  "  S1[Client Request] -->|HTTPS + Auth Token| S2[API Gateway]",
  "  S2 -->|Rate Limit Check| S3[Auth Middleware]",
  "  S3 -->|Validated Claims| S4[Document Router]",
  "  S4 -->|Parse AST| S5[Markdown Engine]",
  "  S5 -->|Render Blocks| S6[Mermaid Pipeline]",
  "  S6 -->|Serialize SVG| S7[Export Bundler]",
  "  S7 -->|Write Artifact| S8[HTML / PDF Output]",
  "```",
  "",
  "```mermaid",
  "flowchart TD",
  "  A[Start] --> B[End]",
  "```",
  "",
  "Tail paragraph for resting cursor.",
].join("\n")

const STATES_DOC = [
  "# Mermaid States QA",
  "",
  "```mermaid",
  "```",
  "",
  "```mermaid",
  "flowchart LR",
  "  A[Start] -->",
  "  ??? invalid syntax ???",
  "```",
  "",
  "Tail paragraph for resting cursor.",
].join("\n")

const DARK_PALETTE_DOC = [
  "# Mermaid Dark Palette QA",
  "",
  "```mermaid",
  "flowchart LR",
  "  A[Alpha] -->|Edge Label| B[Beta]",
  "```",
  "",
  "```mermaid",
  "pie showData",
  "  title Split",
  '  "One" : 40',
  '  "Two" : 35',
  '  "Three" : 25',
  "```",
  "",
  "```mermaid",
  "mindmap",
  "  root((Root))",
  "    Branch A",
  "    Branch B",
  "```",
  "",
  "Tail paragraph for resting cursor.",
].join("\n")

function harnessUrl(doc: string, theme: "light" | "dark" = "light"): string {
  return `/e2e/media-lightbox-harness.html?theme=${theme}&doc=${encodeURIComponent(doc)}`
}

test.describe("Mermaid UX & Lightbox Ergonomics", () => {
  test("renders wide diagrams at intrinsic width with horizontal scroll and keeps narrow diagrams centered", async ({ page }) => {
    await page.setViewportSize({ width: 1024, height: 768 })
    await page.goto(harnessUrl(WIDE_AND_NARROW_DOC, "light"))

    const bodies = page.locator(".editor-host .omd-mermaid .omd-block-body[data-omd-render='svg']")
    await expect(bodies).toHaveCount(2, { timeout: 10000 })

    // Wide flowchart renders at intrinsic viewBox width and scrolls horizontally inside .omd-block-body.
    const wideMetrics = await bodies.nth(0).evaluate(body => {
      const svg = body.querySelector("svg")!
      const vb = (svg.getAttribute("viewBox") ?? "").trim().split(/[\s,]+/).map(Number)
      const rect = svg.getBoundingClientRect()
      const labelBkg = svg.querySelector<HTMLElement>(".labelBkg")
      const labelBgColor = labelBkg ? getComputedStyle(labelBkg).backgroundColor : null
      return {
        viewBoxWidth: vb[2] ?? 0,
        renderedWidth: rect.width,
        scrollWidth: body.scrollWidth,
        clientWidth: body.clientWidth,
        labelBgColor,
      }
    })

    expect(wideMetrics.viewBoxWidth).toBeGreaterThan(wideMetrics.clientWidth)
    expect(Math.abs(wideMetrics.renderedWidth - wideMetrics.viewBoxWidth)).toBeLessThan(8)
    expect(wideMetrics.scrollWidth).toBeGreaterThan(wideMetrics.clientWidth)
    // Edge label background must be fully opaque (rgb(...), never rgba(..., 0.5)).
    expect(wideMetrics.labelBgColor).toBe("rgb(255, 255, 255)")

    // Narrow control diagram fits without horizontal overflow.
    const narrowMetrics = await bodies.nth(1).evaluate(body => {
      const svg = body.querySelector("svg")!
      const rect = svg.getBoundingClientRect()
      return {
        renderedWidth: rect.width,
        scrollWidth: body.scrollWidth,
        clientWidth: body.clientWidth,
      }
    })
    expect(narrowMetrics.renderedWidth).toBeLessThan(narrowMetrics.clientWidth)
    expect(narrowMetrics.scrollWidth).toBeLessThanOrEqual(narrowMetrics.clientWidth + 1)

    // Select-all covers rendered Mermaid cards and tints `.omd-block-body[data-omd-render="svg"]`
    // with `--omd-selection-bg` instead of keeping the opaque `--omd-bg` card surface.
    const bgBeforeSelect = await bodies.nth(0).evaluate(el => getComputedStyle(el).backgroundColor)
    await page.locator(".editor-host .cm-content").click()
    await page.keyboard.press("ControlOrMeta+a")
    await expect(page.locator(".editor-host .omd-mermaid.omd-block-covered")).toHaveCount(2)
    const bgWhenCovered = await bodies.nth(0).evaluate(el => getComputedStyle(el).backgroundColor)
    expect(bgWhenCovered).not.toBe(bgBeforeSelect)
    expect(bgWhenCovered).toBe("rgb(215, 212, 240)")
    await page.keyboard.press("ArrowRight")
    await expect(page.locator(".editor-host .omd-mermaid.omd-block-covered")).toHaveCount(0)

    // Clicking the wide diagram body stays inline; clicking the top-right Expand button
    // switches into full-screen Mermaid zoom mode with 4 bottom-right controls.
    const wideWrap = page.locator(".editor-host .omd-mermaid").nth(0)
    await bodies.nth(0).click()
    await expect(page.locator("dialog.media-lightbox")).toHaveCount(0)

    // Inline figure card toolbar stays pinned in the top-right even when scrolling wide SVG.
    const wideToolbar = wideWrap.locator(".omd-mermaid-toolbar")
    await expect(wideToolbar).toBeVisible()
    const toolbarBeforeScroll = (await wideToolbar.boundingBox())!
    await bodies.nth(0).evaluate(el => { el.scrollLeft = 400 })
    const toolbarAfterScroll = (await wideToolbar.boundingBox())!
    expect(Math.abs(toolbarAfterScroll.x - toolbarBeforeScroll.x)).toBeLessThan(2)

    // Keyboard Enter on Expand opens full-screen Mermaid zoom mode without mutating the doc.
    const linesBeforeExpand = await page.locator(".cm-line").count()
    const expandBtn = wideWrap.getByRole("button", { name: "Zoom diagram" })
    await expandBtn.focus()
    await page.keyboard.press("Enter")
    const dialog = page.locator("dialog.media-lightbox.media-lightbox--mermaid")
    await expect(dialog).toBeVisible()
    expect(await page.locator(".cm-line").count()).toBe(linesBeforeExpand)
    await expect(dialog.locator(".media-lightbox-svg-frame svg")).toBeVisible({ timeout: 5000 })

    // Verify exactly 4 buttons in the bottom-right corner and zero top toolbar / hint bar.
    await expect(dialog.locator(".media-lightbox-toolbar")).toHaveCount(0)
    await expect(dialog.locator(".media-lightbox-hint")).toHaveCount(0)
    const controls = dialog.locator(".media-lightbox-floating-controls")
    await expect(controls.locator("button")).toHaveCount(4)
    const controlsBox = (await controls.boundingBox())!
    expect(controlsBox.x + controlsBox.width).toBeGreaterThan(1024 - 40)
    expect(controlsBox.y + controlsBox.height).toBeGreaterThan(768 - 40)

    // Reset to 100% then verify Zoom in button steps by 10% (110%).
    await page.keyboard.press("1")
    await expect(dialog).toHaveAttribute("data-zoom-percent", "100")
    await controls.getByRole("button", { name: "Zoom in (+)" }).click()
    await expect(dialog).toHaveAttribute("data-zoom-percent", "110")

    // Standard 100px wheel notch changes scale by <= 10%.
    await page.keyboard.press("1")
    await expect(dialog).toHaveAttribute("data-zoom-percent", "100")
    const stageBox = (await dialog.locator(".media-lightbox-stage").boundingBox())!
    await page.mouse.move(stageBox.x + stageBox.width / 2, stageBox.y + stageBox.height / 2)
    await page.mouse.wheel(0, -100)
    await expect(dialog).not.toHaveAttribute("data-zoom-percent", "100")
    const afterNotch = Number.parseInt((await dialog.getAttribute("data-zoom-percent")) ?? "0", 10)
    expect(afterNotch).toBeGreaterThanOrEqual(105)
    expect(afterNotch).toBeLessThanOrEqual(110)

    // Shift+wheel fine zoom changes scale by ~2%.
    await page.keyboard.press("1")
    await expect(dialog).toHaveAttribute("data-zoom-percent", "100")
    await page.keyboard.down("Shift")
    await page.mouse.wheel(0, -100)
    await page.keyboard.up("Shift")
    await expect(dialog).not.toHaveAttribute("data-zoom-percent", "100")
    const afterFine = Number.parseInt((await dialog.getAttribute("data-zoom-percent")) ?? "0", 10)
    expect(afterFine).toBeGreaterThanOrEqual(101)
    expect(afterFine).toBeLessThanOrEqual(104)

    // Fit width ('W') scales wide diagram to viewport width, and Reset button restores fit scale.
    await page.keyboard.press("w")
    const fitWidthPct = Number.parseInt((await dialog.getAttribute("data-zoom-percent")) ?? "0", 10)
    expect(fitWidthPct).toBeLessThan(100)
    expect(fitWidthPct).toBeGreaterThanOrEqual(25)
    await controls.getByRole("button", { name: "Reset zoom (0)" }).click()

    // Verify prefers-reduced-motion disables lightbox transitions in real Chromium.
    await page.emulateMedia({ reducedMotion: "reduce" })
    const reducedDurations = await dialog.evaluate(el => {
      const btn = el.querySelector<HTMLElement>(".media-lightbox-btn")!
      return {
        dialog: getComputedStyle(el).transitionDuration,
        btn: getComputedStyle(btn).transitionDuration,
      }
    })
    expect(reducedDurations.dialog).toBe("0s")
    expect(reducedDurations.btn).toBe("0s")

    await page.keyboard.press("Escape")
    await expect(dialog).toHaveCount(0)
  })

  test("keeps the lightbox open on a media click and toggles zoom on double click", async ({ page }) => {
    await page.setViewportSize({ width: 1024, height: 768 })
    await page.goto(harnessUrl(WIDE_AND_NARROW_DOC, "light"))

    const bodies = page.locator(".editor-host .omd-mermaid .omd-block-body[data-omd-render='svg']")
    await expect(bodies).toHaveCount(2, { timeout: 10000 })
    // Narrow control diagram opens via its Zoom diagram button and fits at the 1.5x auto-scale cap.
    const narrowWrap = page.locator(".editor-host .omd-mermaid").nth(1)
    await narrowWrap.getByRole("button", { name: "Zoom diagram" }).click()

    const dialog = page.locator("dialog.media-lightbox.media-lightbox--mermaid")
    await expect(dialog).toBeVisible()
    const svg = dialog.locator(".media-lightbox-svg-frame svg")
    await expect(svg).toBeVisible({ timeout: 5000 })

    // A plain media click must not be mistaken for a backdrop click. Pointer
    // capture previously retargeted pointerup to the stage and closed the viewer.
    await page.keyboard.press("1")
    await expect(dialog).toHaveAttribute("data-zoom-percent", "100")
    const box = (await svg.boundingBox())!
    const cx = box.x + box.width / 2
    const cy = box.y + box.height / 2
    await page.mouse.click(cx, cy)
    await expect(dialog).toBeVisible()
    await expect(dialog).toHaveAttribute("data-zoom-percent", "100")

    // Double click toggles between fit (150% for this diagram) and 2x zoom.
    await page.mouse.dblclick(cx, cy)
    await expect(dialog).toHaveAttribute("data-zoom-percent", "150")
    await page.mouse.dblclick(cx, cy)
    await expect(dialog).toHaveAttribute("data-zoom-percent", "300")
    await page.mouse.dblclick(cx, cy)
    await expect(dialog).toHaveAttribute("data-zoom-percent", "150")

    // Empty backdrop keeps closing the viewer.
    await page.mouse.click(20, 400)
    await expect(dialog).toHaveCount(0)
  })

  test("renders localized empty and syntax-error states with details disclosure and edit action", async ({ page }) => {
    await page.goto(harnessUrl(STATES_DOC, "light"))

    const emptyBody = page.locator(".editor-host .omd-mermaid .omd-block-body[data-omd-render='empty']")
    await expect(emptyBody).toBeVisible({ timeout: 5000 })
    await expect(emptyBody).toHaveAttribute("data-omd-error-kind", "empty")
    await expect(emptyBody).toContainText("Empty Mermaid diagram")
    await expect(emptyBody.getByRole("button", { name: "Edit source" })).toBeVisible()

    const errorBody = page.locator(".editor-host .omd-mermaid .omd-block-body[data-omd-render='error']")
    await expect(errorBody).toBeVisible({ timeout: 10000 })
    await expect(errorBody).toHaveAttribute("data-omd-error-kind", "syntax")
    await expect(errorBody.locator(".omd-mermaid-error-title")).toHaveText("Mermaid syntax error")
    await expect(errorBody.locator(".omd-mermaid-error-source")).toContainText("??? invalid syntax ???")
    await expect(errorBody).not.toContainText("[object Object]")

    // Outer floating `</>` button is hidden when the state card exposes its own Edit source button.
    const emptyOuterEditDisplay = await emptyBody.locator("..").locator("> .omd-block-edit").evaluate(
      el => getComputedStyle(el).display,
    )
    expect(emptyOuterEditDisplay).toBe("none")
    const errorOuterEditDisplay = await errorBody.locator("..").locator("> .omd-block-edit").evaluate(
      el => getComputedStyle(el).display,
    )
    expect(errorOuterEditDisplay).toBe("none")

    // Keyboard Enter on details summary toggles details without mutating the document.
    const details = errorBody.locator("details.omd-mermaid-error-details")
    await expect(details).not.toHaveAttribute("open", "")
    const linesBeforeKey = await page.locator(".cm-line").count()
    await details.locator("summary").focus()
    await page.keyboard.press("Enter")
    await expect(details).toHaveAttribute("open", "")
    await expect(errorBody).toBeVisible()
    expect(await page.locator(".cm-line").count()).toBe(linesBeforeKey)

    // Error details monospace text remains readable (no triple-compounded 0.85em shrink).
    const detailFontSize = await errorBody.locator(".omd-mermaid-error-detail-text").evaluate(
      el => Number.parseFloat(getComputedStyle(el).fontSize),
    )
    expect(detailFontSize).toBeGreaterThanOrEqual(11)

    // Clicking details summary toggles it closed natively without unfolding markdown source.
    await details.locator("summary").click()
    await expect(details).not.toHaveAttribute("open", "")
    await expect(errorBody).toBeVisible()

    // Keyboard Enter on Edit source unfolds the empty block without inserting a newline.
    await emptyBody.getByRole("button", { name: "Edit source" }).focus()
    await page.keyboard.press("Enter")
    await expect(emptyBody).toHaveCount(0)

    // Clicking Edit source unfolds the error block into editable source.
    await errorBody.getByRole("button", { name: "Edit source" }).click()
    await expect(errorBody).toHaveCount(0)
  })

  test("renders opaque dark edge labels, pie slices, and mindmap cleanly in dark mode", async ({ page }) => {
    await page.goto(harnessUrl(DARK_PALETTE_DOC, "dark"))

    const bodies = page.locator(".editor-host .omd-mermaid .omd-block-body[data-omd-render='svg']")
    await expect(bodies).toHaveCount(3, { timeout: 10000 })

    // Flowchart edge label background is opaque dark canvas (#1e1e1e -> rgb(30, 30, 30)).
    const edgeBg = await bodies.nth(0).evaluate(body => {
      const labelBkg = body.querySelector<HTMLElement>(".labelBkg")
      return labelBkg ? getComputedStyle(labelBkg).backgroundColor : null
    })
    expect(edgeBg).toBe("rgb(30, 30, 30)")

    // Pie slices have distinct non-black fills.
    const pieFills = await bodies.nth(1).evaluate(body =>
      [...body.querySelectorAll<SVGPathElement>("path.pieCircle")].map(el => getComputedStyle(el).fill),
    )
    expect(pieFills.length).toBeGreaterThanOrEqual(3)
    expect(new Set(pieFills).size).toBe(pieFills.length)
    for (const fill of pieFills) {
      expect(fill).not.toBe("rgb(0, 0, 0)")
    }

    // Mindmap renders with visible nodes, WCAG-compliant root contrast (>= 4.5:1),
    // and visible dark branch connectors (>= 3:1 on #1e1e1e).
    const mindmapMetrics = await bodies.nth(2).evaluate(body => {
      const parseRgb = (css: string | null) => {
        const m = /rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(css ?? "")
        return m ? [+m[1], +m[2], +m[3]] as const : null
      }
      const lum = ([r, g, b]: readonly [number, number, number]) => {
        const [lr, lg, lb] = [r, g, b].map(v => {
          const s = v / 255
          return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
        })
        return 0.2126 * lr + 0.7152 * lg + 0.0722 * lb
      }
      const contrast = (a: readonly [number, number, number], b: readonly [number, number, number]) => {
        const l1 = lum(a), l2 = lum(b)
        return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)
      }
      const svg = body.querySelector("svg")!
      const box = svg.getBoundingClientRect()
      const rootShape = svg.querySelector(".section-root circle, .section-root path, .section-root rect")
      const rootText = svg.querySelector(".section-root text, .section-root span, .section-root p")
      const edge0 = svg.querySelector(".section-edge-0")
      const rootFill = parseRgb(rootShape ? getComputedStyle(rootShape).fill : null)
      const rootFg = parseRgb(rootText
        ? (rootText.tagName.toLowerCase() === "text" ? getComputedStyle(rootText).fill : getComputedStyle(rootText).color)
        : null)
      const edgeStroke = parseRgb(edge0 ? getComputedStyle(edge0).stroke : null)
      const darkCanvas = [30, 30, 30] as const
      return {
        width: box.width,
        height: box.height,
        rootContrast: rootFill && rootFg ? contrast(rootFill, rootFg) : 0,
        rootCanvasContrast: rootFill ? contrast(rootFill, darkCanvas) : 0,
        edgeCanvasContrast: edgeStroke ? contrast(edgeStroke, darkCanvas) : 0,
      }
    })
    expect(mindmapMetrics.width).toBeGreaterThan(80)
    expect(mindmapMetrics.height).toBeGreaterThan(60)
    expect(mindmapMetrics.rootContrast).toBeGreaterThanOrEqual(4.5)
    expect(mindmapMetrics.rootCanvasContrast).toBeGreaterThanOrEqual(3)
    expect(mindmapMetrics.edgeCanvasContrast).toBeGreaterThanOrEqual(3)
  })

  test("exports standalone HTML with offline KaTeX fonts, wide scrolling Mermaid, PNG-safe fullWidth cap, and safe fallbacks", async ({ page, context }) => {
    const doc = [
      "# Export QA",
      "",
      "Inline math $E = mc^2$ and block:",
      "",
      "$$",
      "\\int_0^1 x^2 \\, dx = \\frac{1}{3}",
      "$$",
      "",
      "```mermaid",
      "flowchart LR",
      "  S1[Client Request] -->|HTTPS + Auth Token| S2[API Gateway]",
      "  S2 -->|Rate Limit Check| S3[Auth Middleware]",
      "  S3 -->|Validated Claims| S4[Document Router]",
      "  S4 -->|Parse AST| S5[Markdown Engine]",
      "  S5 -->|Render Blocks| S6[Mermaid Pipeline]",
      "  S6 -->|Serialize SVG| S7[Export Bundler]",
      "  S7 -->|Write Artifact| S8[HTML / PDF Output]",
      "```",
      "",
      "```mermaid",
      "```",
      "",
      "```mermaid",
      "flowchart LR",
      "  A -->",
      "  ??? broken ???",
      "```",
      "",
      "Tail paragraph.",
    ].join("\n")

    await page.goto(harnessUrl(doc, "light"))
    await page.waitForFunction(() => typeof (window as unknown as { __omdExportCurrentHtml?: unknown }).__omdExportCurrentHtml === "function")

    const standaloneHtml = await page.evaluate(async () => {
      const fn = (window as unknown as {
        __omdExportCurrentHtml: (opts?: { fullWidth?: boolean; theme?: "light" | "dark" }) => Promise<string>
      }).__omdExportCurrentHtml
      return fn({ fullWidth: false, theme: "light" })
    })

    // Verify M12 (offline KaTeX fonts) and M8 (fallback consistency) in real Vite-built output.
    expect(standaloneHtml).toContain("data:font/woff2;base64,")
    expect(standaloneHtml).not.toContain("/assets/KaTeX_")
    expect(standaloneHtml).not.toContain("fonts/KaTeX_")
    expect(standaloneHtml).not.toContain("```mermaid")
    expect(standaloneHtml).toContain('data-omd-mermaid-state="empty"')
    expect(standaloneHtml).toContain('data-omd-mermaid-state="error"')

    // Open standalone HTML in an isolated page and assert zero CSP/console errors and real layout geometry.
    const exportPage = await context.newPage()
    await exportPage.setViewportSize({ width: 1280, height: 800 })
    const consoleErrors: string[] = []
    exportPage.on("console", msg => {
      if (msg.type() === "error") consoleErrors.push(msg.text())
    })
    exportPage.on("pageerror", err => consoleErrors.push(String(err)))
    try {
      await exportPage.setContent(standaloneHtml, { waitUntil: "load" })
      const metrics = await exportPage.evaluate(() => {
        const wrapper = document.querySelector<HTMLElement>(".omd-mermaid")!
        const svg = wrapper.querySelector("svg")!
        const vb = (svg.getAttribute("viewBox") ?? "").trim().split(/[\s,]+/).map(Number)
        const svgRect = svg.getBoundingClientRect()
        const bodyWidth = document.body.getBoundingClientRect().width
        return {
          widthAttr: svg.getAttribute("width"),
          viewBoxWidth: vb[2] ?? 0,
          renderedWidth: svgRect.width,
          wrapperScrollWidth: wrapper.scrollWidth,
          wrapperClientWidth: wrapper.clientWidth,
          bodyWidth,
          hasKatex: Boolean(document.querySelector(".katex")),
        }
      })
      expect(metrics.hasKatex).toBe(true)
      expect(metrics.widthAttr).not.toBe("100%")
      expect(Math.abs(metrics.renderedWidth - metrics.viewBoxWidth)).toBeLessThan(8)
      expect(metrics.wrapperScrollWidth).toBeGreaterThan(metrics.wrapperClientWidth)
      // Prose column remains constrained (~720px + 48px padding = 768px).
      expect(metrics.bodyWidth).toBeLessThanOrEqual(770)
      expect(consoleErrors).toEqual([])
    } finally {
      await exportPage.close()
    }

    // Verify fullWidth (PNG export) caps wide Mermaid SVG to viewport so nothing is clipped.
    const pngHtml = await page.evaluate(async () => {
      const fn = (window as unknown as {
        __omdExportCurrentHtml: (opts?: { fullWidth?: boolean; theme?: "light" | "dark" }) => Promise<string>
      }).__omdExportCurrentHtml
      return fn({ fullWidth: true, theme: "light" })
    })
    const pngPage = await context.newPage()
    await pngPage.setViewportSize({ width: 800, height: 600 })
    try {
      await pngPage.setContent(pngHtml, { waitUntil: "load" })
      const pngSvgWidth = await pngPage.evaluate(() => {
        const svg = document.querySelector(".omd-mermaid svg")!
        return svg.getBoundingClientRect().width
      })
      expect(pngSvgWidth).toBeLessThanOrEqual(800)
    } finally {
      await pngPage.close()
    }
  })

  test("wraps >200px labels across real fractional-DPI Chromium contexts (1.5x & 1.75x) and preserves unbreakable tokens in export (#145)", async ({ browser }) => {
    const doc = [
      "# Fractional DPI & Export Parity Regression",
      "",
      "```mermaid",
      "flowchart TD",
      "  A[外部前置条件：设备已完成初始化并可正常访问]",
      "  B[新增外部连接通道：填写 AppId / AppSecret]",
      "  C[保存后自动执行首次同步]",
      "  D[Long English flowchart node label exceeding 200px also gets clipped at the right edge]",
      "  E[ExternalConnectionChannelInitializationService_TokenKey]",
      "  A --> B --> C -->|Long edge label exceeding 200px that must wrap instead of truncating| D --> E",
      "```",
      "",
      "```mermaid",
      "mindmap",
      "  root((中心节点))",
      "    外部前置条件：设备已完成初始化并可正常访问且不会在右侧被硬截断",
      "```",
      "",
      "Tail paragraph.",
    ].join("\n")

    for (const dsf of [1.5, 1.75]) {
      const context = await browser.newContext({
        viewport: { width: 1024, height: 768 },
        deviceScaleFactor: dsf,
      })
      const page = await context.newPage()
      try {
        await page.goto(harnessUrl(doc, "dark"))
        const bodies = page.locator(".editor-host .omd-mermaid .omd-block-body[data-omd-render='svg']")
        await expect(bodies).toHaveCount(2, { timeout: 10000 })

        const collectLabels = async (root: typeof bodies) => {
          return root.evaluateAll(els =>
            els.flatMap(el =>
              [...el.querySelectorAll("svg foreignObject")]
                .map(fo => {
                  const div = fo.querySelector<HTMLElement>("div")
                  const text = (fo.textContent ?? "").trim()
                  if (!div || !text) return null
                  return {
                    text,
                    whiteSpace: div.style.whiteSpace,
                    foWidth: Number.parseFloat(fo.getAttribute("width") ?? "0"),
                    foHeight: Number.parseFloat(fo.getAttribute("height") ?? "0"),
                    scrollWidth: div.scrollWidth,
                    clientWidth: div.clientWidth,
                    scrollHeight: div.scrollHeight,
                    clientHeight: div.clientHeight,
                  }
                })
                .filter((entry): entry is NonNullable<typeof entry> => entry !== null),
            ),
          )
        }

        const liveLabels = await collectLabels(bodies)
        const byPrefix = (prefix: string) => liveLabels.find(item => item.text.startsWith(prefix))!

        const nodeA = byPrefix("外部前置条件：设备已完成初始化并可正常访问")
        const nodeB = byPrefix("新增外部连接通道")
        const nodeC = byPrefix("保存后自动执行首次同步")
        const nodeD = byPrefix("Long English flowchart")
        const nodeE = byPrefix("ExternalConnectionChannelInitializationService")
        const edgeCD = byPrefix("Long edge label exceeding")
        const mindmapLeaf = liveLabels.find(item => item.text.includes("且不会在右侧被硬截断"))!

        for (const wrapped of [nodeA, nodeB, nodeD, edgeCD, mindmapLeaf]) {
          expect(wrapped, `dsf=${dsf} ${wrapped?.text}`).toBeTruthy()
          expect(wrapped.whiteSpace, `dsf=${dsf} ${wrapped.text}`).toBe("break-spaces")
          expect(wrapped.foHeight, `dsf=${dsf} ${wrapped.text}`).toBeGreaterThanOrEqual(40)
          expect(wrapped.scrollWidth, `dsf=${dsf} ${wrapped.text}`).toBeLessThanOrEqual(wrapped.clientWidth + 2)
          expect(wrapped.scrollHeight, `dsf=${dsf} ${wrapped.text}`).toBeLessThanOrEqual(wrapped.clientHeight + 2)
        }

        expect(nodeC, `dsf=${dsf} short`).toBeTruthy()
        expect(nodeC.whiteSpace).toBe("nowrap")
        expect(nodeC.foWidth).toBeGreaterThan(100)
        expect(nodeC.foWidth).toBeLessThan(198)

        expect(nodeE, `dsf=${dsf} unbreakable`).toBeTruthy()
        expect(nodeE.foWidth).toBeGreaterThan(200)
        expect(nodeE.scrollWidth).toBeLessThanOrEqual(nodeE.clientWidth + 2)
        expect(nodeE.scrollHeight).toBeLessThanOrEqual(nodeE.clientHeight + 2)

        await page.waitForFunction(() => typeof (window as unknown as { __omdExportCurrentHtml?: unknown }).__omdExportCurrentHtml === "function")
        const exportedHtml = await page.evaluate(async () => {
          const fn = (window as unknown as {
            __omdExportCurrentHtml: (opts?: { fullWidth?: boolean; theme?: "light" | "dark" }) => Promise<string>
          }).__omdExportCurrentHtml
          return fn({ fullWidth: false, theme: "dark" })
        })

        const exportPage = await context.newPage()
        await exportPage.setContent(exportedHtml, { waitUntil: "load" })
        const exportLabels = await collectLabels(exportPage.locator(".omd-mermaid"))
        for (const item of exportLabels) {
          expect(item.scrollWidth, `export dsf=${dsf} ${item.text}`).toBeLessThanOrEqual(item.clientWidth + 2)
          expect(item.scrollHeight, `export dsf=${dsf} ${item.text}`).toBeLessThanOrEqual(item.clientHeight + 2)
        }
        await exportPage.close()
      } finally {
        await context.close()
      }
    }
  })
})
