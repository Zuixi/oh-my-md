import { expect, test, type Page } from "@playwright/test"

const IMG_A = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAYAAACp8Z5+AAAAEklEQVR42mNk+M9QzwAEjDAGACCcAwb3t2wGAAAAAElFTkSuQmCC"
const IMG_B = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNgYPj/HwADAgH/OSkZvgAAAABJRU5ErkJggg=="

async function openHarness(page: Page, doc: string): Promise<void> {
  await page.goto(`/e2e/harness.html?doc=${encodeURIComponent(doc)}`)
  await page.evaluate(() => {
    const view = (window as unknown as {
      __view: { state: { doc: { length: number } }; dispatch: (spec: unknown) => void }
    }).__view
    view.dispatch({ selection: { anchor: view.state.doc.length } })
  })
}

async function readDoc(page: Page): Promise<string> {
  return page.evaluate(() => {
    const view = (window as unknown as {
      __view: { state: { doc: { toString: () => string } } }
    }).__view
    return view.state.doc.toString()
  })
}

test.describe("Image sizing, alignment, and interactive controls", () => {
  test("resolves percentage widths against the line column and preserves WxH aspect ratio when clamped", async ({ page }) => {
    await page.setViewportSize({ width: 960, height: 800 })
    const doc = [
      `![pct|50%](${IMG_A})`,
      "",
      `![clamped|2000x1000](${IMG_A})`,
      "",
      "tail",
    ].join("\n")
    await openHarness(page, doc)

    const pctImg = page.locator('img.omd-image[alt="pct"]')
    const clampedImg = page.locator('img.omd-image[alt="clamped"]')
    await expect(pctImg).toBeVisible()
    await expect(clampedImg).toBeVisible()

    const metrics = await page.evaluate(() => {
      const pct = document.querySelector<HTMLImageElement>('img.omd-image[alt="pct"]')!
      const pctLine = pct.closest<HTMLElement>(".cm-line")!
      const pctLineStyle = getComputedStyle(pctLine)
      const pctLineContentWidth =
        pctLine.getBoundingClientRect().width
        - parseFloat(pctLineStyle.paddingLeft)
        - parseFloat(pctLineStyle.paddingRight)
      const pctRect = pct.getBoundingClientRect()

      const clamped = document.querySelector<HTMLImageElement>('img.omd-image[alt="clamped"]')!
      const clampedLine = clamped.closest<HTMLElement>(".cm-line")!
      const clampedLineStyle = getComputedStyle(clampedLine)
      const clampedLineContentWidth =
        clampedLine.getBoundingClientRect().width
        - parseFloat(clampedLineStyle.paddingLeft)
        - parseFloat(clampedLineStyle.paddingRight)
      const clampedRect = clamped.getBoundingClientRect()

      return {
        wrapDisplay: getComputedStyle(pct.parentElement!).display,
        pctWidth: pctRect.width,
        expectedPctWidth: pctLineContentWidth * 0.5,
        clampedWidth: clampedRect.width,
        clampedHeight: clampedRect.height,
        clampedMaxWidth: clampedLineContentWidth,
      }
    })

    expect(metrics.wrapDisplay).toBe("inline")
    expect(Math.abs(metrics.pctWidth - metrics.expectedPctWidth)).toBeLessThan(6)
    expect(metrics.clampedWidth).toBeLessThanOrEqual(metrics.clampedMaxWidth + 2)
    expect(Math.abs(metrics.clampedWidth / metrics.clampedHeight - 2)).toBeLessThan(0.05)
  })

  test("drag-resizes via free-edge handles, commits one undoable edit, and aligns via context menu", async ({ page }) => {
    await page.setViewportSize({ width: 1000, height: 800 })
    const doc = [
      `![sample|200](${IMG_A})`,
      "",
      "tail",
    ].join("\n")
    await openHarness(page, doc)

    const img = page.locator('img.omd-image[alt="sample"]')
    await expect(img).toBeVisible()
    const beforeBox = await img.boundingBox()
    expect(beforeBox).toBeTruthy()
    expect(Math.abs(beforeBox!.width - 200)).toBeLessThan(3)

    await img.hover()
    const leftHandle = page.locator(".omd-image-resize-handle--left")
    const rightHandle = page.locator(".omd-image-resize-handle--right")
    await expect(leftHandle).toBeHidden()
    await expect(rightHandle).toBeVisible()

    const handleBox = await rightHandle.boundingBox()
    expect(handleBox).toBeTruthy()
    const startX = handleBox!.x + handleBox!.width / 2
    const startY = handleBox!.y + handleBox!.height / 2
    await page.mouse.move(startX, startY)
    await page.mouse.down()
    await page.mouse.move(startX + 80, startY, { steps: 6 })
    await expect(page.locator(".omd-image-size-badge")).toBeVisible()
    await page.mouse.up()

    await expect.poll(() => readDoc(page)).toContain(`![sample|280](${IMG_A})`)
    const afterBox = await img.boundingBox()
    expect(Math.abs(afterBox!.width - 280)).toBeLessThan(4)

    await page.keyboard.press("ControlOrMeta+z")
    await expect.poll(() => readDoc(page)).toContain(`![sample|200](${IMG_A})`)

    await img.click({ button: "right" })
    const menu = page.locator(".omd-image-menu")
    await expect(menu).toBeVisible()
    await menu.locator('[data-act="align-center"]').click()

    await expect.poll(() => readDoc(page)).toContain(`![sample|center|200](${IMG_A})`)
    const centerMetrics = await page.evaluate(() => {
      const target = document.querySelector<HTMLImageElement>('img.omd-image[alt="sample"]')!
      const line = target.closest<HTMLElement>(".cm-line")!
      const lineStyle = getComputedStyle(line)
      const lineRect = line.getBoundingClientRect()
      const contentLeft = lineRect.left + parseFloat(lineStyle.paddingLeft)
      const contentRight = lineRect.right - parseFloat(lineStyle.paddingRight)
      const imgRect = target.getBoundingClientRect()
      return {
        hasClass: line.classList.contains("omd-image-line--center"),
        imgCenter: (imgRect.left + imgRect.right) / 2,
        lineCenter: (contentLeft + contentRight) / 2,
      }
    })
    expect(centerMetrics.hasClass).toBe(true)
    expect(Math.abs(centerMetrics.imgCenter - centerMetrics.lineCenter)).toBeLessThan(4)

    await img.hover()
    await expect(leftHandle).toBeVisible()
    await expect(rightHandle).toBeVisible()
  })

  test("renders a centered dual-image FA comparison HTML block side by side", async ({ page }) => {
    await page.setViewportSize({ width: 1000, height: 800 })
    const doc = [
      `<p align="center"><img src="${IMG_A}" alt="good" width="45%"> <img src="${IMG_B}" alt="failed" width="45%"></p>`,
      "",
      "tail",
    ].join("\n")
    await openHarness(page, doc)

    const block = page.locator(".omd-html-image.omd-image-line--center")
    await expect(block).toBeVisible()
    const imgs = block.locator("img.omd-image")
    await expect(imgs).toHaveCount(2)

    const metrics = await page.evaluate(() => {
      const body = document.querySelector<HTMLElement>(".omd-html-image .omd-block-body")!
      const bodyRect = body.getBoundingClientRect()
      const [first, second] = Array.from(body.querySelectorAll<HTMLImageElement>("img.omd-image"))
      const r1 = first.getBoundingClientRect()
      const r2 = second.getBoundingClientRect()
      return {
        bodyWidth: bodyRect.width,
        bodyCenter: (bodyRect.left + bodyRect.right) / 2,
        pairCenter: (r1.left + r2.right) / 2,
        firstWidth: r1.width,
        secondWidth: r2.width,
        sideBySide: r2.left >= r1.right - 2 && Math.abs(r1.top - r2.top) < 4,
      }
    })

    expect(metrics.sideBySide).toBe(true)
    expect(Math.abs(metrics.firstWidth - metrics.bodyWidth * 0.45)).toBeLessThan(6)
    expect(Math.abs(metrics.secondWidth - metrics.bodyWidth * 0.45)).toBeLessThan(6)
    expect(Math.abs(metrics.pairCenter - metrics.bodyCenter)).toBeLessThan(6)
  })
})
