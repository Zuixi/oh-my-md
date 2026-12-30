import { expect, test } from "@playwright/test"

test.describe("Image Lightbox & Mermaid Zoom/Pan", () => {
  test("clicking an image opens the full-screen lightbox with wheel zoom, drag pan, and Escape close", async ({ page }) => {
    await page.goto("/e2e/media-lightbox-harness.html")

    const img = page.locator(".editor-host img.omd-image")
    await expect(img).toBeVisible()
    await expect(img).toHaveCSS("cursor", "zoom-in")

    await img.click()

    const dialog = page.locator("dialog.media-lightbox")
    await expect(dialog).toBeVisible()
    await expect(dialog.locator(".media-lightbox-caption")).toHaveText("Sample caption")
    await expect(dialog.locator(".media-lightbox-img")).toBeVisible()

    // Image stays rendered in the editor behind the dialog
    await expect(img).toHaveCount(1)

    // Zoom in via toolbar button
    const readout = dialog.locator(".media-lightbox-zoom-readout")
    const beforeZoom = await readout.textContent()
    await dialog.getByRole("button", { name: "Zoom in (+)" }).click()
    const afterZoom = await readout.textContent()
    expect(afterZoom).not.toBe(beforeZoom)

    // Drag to pan changes transform translation without closing the dialog
    const stage = dialog.locator(".media-lightbox-stage")
    const content = dialog.locator(".media-lightbox-content")
    const box = await stage.boundingBox()
    expect(box).toBeTruthy()
    const cx = box!.x + box!.width / 2
    const cy = box!.y + box!.height / 2
    await page.mouse.move(cx, cy)
    await page.mouse.down()
    await page.mouse.move(cx + 80, cy + 40, { steps: 5 })
    await page.mouse.up()

    await expect(dialog).toBeVisible()
    const transform = await content.evaluate(el => el.style.transform)
    expect(transform).toContain("translate3d(80px, 40px, 0px)")

    // Escape closes the lightbox
    await page.keyboard.press("Escape")
    await expect(dialog).toHaveCount(0)
  })

  test("opens Mermaid zoom mode from the figure expand button with bottom-right controls, and View source enters source mode", async ({ page }) => {
    await page.goto("/e2e/media-lightbox-harness.html")

    const mermaidWrap = page.locator(".editor-host .omd-mermaid").first()
    const mermaidBody = mermaidWrap.locator(".omd-block-body[data-omd-render='svg']")
    await expect(mermaidBody).toBeVisible({ timeout: 5000 })

    // Clicking the diagram body stays inline (does not pop zoom overlay or unfold source)
    await mermaidBody.click()
    await expect(page.locator("dialog.media-lightbox")).toHaveCount(0)
    await expect(mermaidBody).toBeVisible()

    // Clicking the top-right Zoom diagram button opens full-screen Mermaid zoom mode
    await mermaidWrap.getByRole("button", { name: "Zoom diagram" }).click()

    const dialog = page.locator("dialog.media-lightbox.media-lightbox--mermaid")
    await expect(dialog).toBeVisible()
    const modalSvg = dialog.locator(".media-lightbox-svg-frame svg")
    await expect(modalSvg).toBeVisible({ timeout: 5000 })
    await expect(dialog.locator(".media-lightbox-broken")).toHaveCount(0)
    const svgBox = await modalSvg.boundingBox()
    expect(svgBox).toBeTruthy()
    expect(svgBox!.width).toBeGreaterThan(100)
    expect(svgBox!.height).toBeGreaterThan(40)

    // Floating control pill holds exactly 4 icon buttons anchored in the bottom-right corner
    const controls = dialog.locator(".media-lightbox-floating-controls")
    await expect(controls.locator("button")).toHaveCount(4)
    const controlsBox = (await controls.boundingBox())!
    const viewport = page.viewportSize()!
    expect(controlsBox.x + controlsBox.width).toBeGreaterThan(viewport.width - 40)
    expect(controlsBox.y + controlsBox.height).toBeGreaterThan(viewport.height - 40)

    // Wheel zoom changes scale
    const initialPct = await dialog.getAttribute("data-zoom-percent")
    const stageBox = await dialog.locator(".media-lightbox-stage").boundingBox()
    expect(stageBox).toBeTruthy()
    await page.mouse.move(stageBox!.x + stageBox!.width / 2, stageBox!.y + stageBox!.height / 2)
    await page.mouse.wheel(0, -240)
    await expect(dialog).not.toHaveAttribute("data-zoom-percent", initialPct!)

    // Close button returns to inline card, then View source button unfolds Mermaid markdown source
    await controls.getByRole("button", { name: "Close (Esc)" }).click()
    await expect(dialog).toHaveCount(0)
    await mermaidWrap.getByRole("button", { name: "View source" }).click()
    await expect(page.locator(".editor-host .omd-mermaid")).toHaveCount(0)
  })

  test("right-clicking a rendered Mermaid diagram neither moves the editor caret nor unfolds source or jumps scroll", async ({ page }) => {
    const doc = [
      "# Top Heading",
      "",
      "```mermaid",
      "sequenceDiagram",
      "  participant A as Alpha",
      "  participant B as Beta",
      "  A->>B: request",
      "  B-->>A: response",
      "```",
      "",
      "Middle paragraph.",
      "",
      "Tail paragraph for resting cursor.",
    ].join("\n")
    await page.setViewportSize({ width: 960, height: 760 })
    await page.goto(`/e2e/media-lightbox-harness.html?doc=${encodeURIComponent(doc)}`)

    const mermaidBody = page.locator(".editor-host .omd-mermaid .omd-block-body[data-omd-render='svg']")
    await expect(mermaidBody).toBeVisible({ timeout: 10000 })

    const tailLine = page.locator(".editor-host .cm-line", { hasText: "Tail paragraph for resting cursor." })
    await tailLine.click()
    await expect(page.locator(".editor-host .cm-activeLine")).toContainText("Tail paragraph for resting cursor.")

    const scrollBefore = await page.locator(".editor-host .cm-scroller").evaluate(el => el.scrollTop)

    const bodyBox = (await mermaidBody.boundingBox())!
    await page.mouse.click(bodyBox.x + 16, bodyBox.y + 16, { button: "right" })
    await page.waitForTimeout(80)

    await expect(mermaidBody).toBeVisible()
    await expect(page.locator(".editor-host .cm-activeLine")).toContainText("Tail paragraph for resting cursor.")
    const scrollAfterBlank = await page.locator(".editor-host .cm-scroller").evaluate(el => el.scrollTop)
    expect(Math.abs(scrollAfterBlank - scrollBefore)).toBeLessThan(2)

    const svgLabel = mermaidBody.locator("svg text, svg .nodeLabel").first()
    await svgLabel.click({ button: "right" })
    await page.waitForTimeout(80)

    await expect(mermaidBody).toBeVisible()
    await expect(page.locator(".editor-host .cm-activeLine")).toContainText("Tail paragraph for resting cursor.")
    const scrollAfterLabel = await page.locator(".editor-host .cm-scroller").evaluate(el => el.scrollTop)
    expect(Math.abs(scrollAfterLabel - scrollBefore)).toBeLessThan(2)

    const wrapBox = (await page.locator(".editor-host .omd-mermaid").first().boundingBox())!
    await page.mouse.click(wrapBox.x + 6, wrapBox.y + 2, { button: "right" })
    await page.waitForTimeout(80)
    await expect(mermaidBody).toBeVisible()
    await expect(page.locator(".editor-host .cm-activeLine")).toContainText("Tail paragraph for resting cursor.")
  })
})
