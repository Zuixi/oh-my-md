import { expect, test, type Page } from "@playwright/test"

// 4x4 opaque PNG bytes served by Playwright's route interceptor for `omdasset`
// requests so Chromium decodes real raster dimensions (`naturalWidth === 4`).
const PNG_4X4 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAYAAACp8Z5+AAAAEklEQVR42mNk+M9QzwAEjDAGACCcAwb3t2wGAAAAAElFTkSuQmCC",
  "base64",
)

const HARNESS = "/e2e/app-harness.html?scenario=windows-nested"
const ACTIVE_HOST = ".editor-host:not([hidden])"
const ACTIVE_CONTENT = `${ACTIVE_HOST} .cm-content`
const ACTIVE_SCROLLER = `${ACTIVE_HOST} .cm-scroller`

interface RecordedLinkPrompt {
  readonly kind: "markdown" | "externalFile"
  readonly path: string
}

interface AppTestHandle {
  runMenuCommand(id: string): void
  errors(): readonly string[]
  allowAssetCalls(): readonly string[]
  revokedAssetCalls(): readonly { documentPath: string; activePaths: readonly string[] }[]
  setConfirmLinkResult(allow: boolean): void
  linkPrompts(): readonly RecordedLinkPrompt[]
  openedExternalFiles(): readonly string[]
}

type AppTestWindow = Window & { readonly __omdAppTest: AppTestHandle }

async function platformOpenModifier(page: Page): Promise<"Control" | "Meta"> {
  return page.evaluate(() =>
    /Windows|Linux|X11/i.test(navigator.userAgent) ? "Control" : "Meta",
  )
}

/**
 * Mirrors Rust's single-pass `omdasset` `?src=` decoder in Playwright E2E:
 * `token` arrives cleanly in the pathname (`convertFileSrc(token, "omdasset")`),
 * while `rawSrc` arrives untouched in `?src=<encodeURIComponent(rawSrc)>`.
 */
function decodeRustOmdAssetQuery(rawSrc: string): string {
  const hashIdx = rawSrc.indexOf("#")
  const beforeHash = hashIdx >= 0 ? rawSrc.slice(0, hashIdx) : rawSrc
  const queryIdx = beforeHash.indexOf("?")
  const clean = (queryIdx >= 0 ? beforeHash.slice(0, queryIdx) : beforeHash)
    .replace(/\\/g, "/")
  return clean
    .split("/")
    .filter(seg => seg.length > 0 && seg !== ".")
    .map(seg => decodeURIComponent(seg))
    .join("/")
}

test.describe("Live Preview links, Source Mode AST links, resolve_document_link, and ?src= tokenized assets", () => {
  test("loads ?src= tokenized C%23 & CJK images without %2F token corruption, navigates table links, and scrolls/focuses cross-doc anchors", async ({
    page,
  }) => {
    const requestedAssetPayloads: string[] = []
    await page.route("**/__omd_e2e_protocol__/**", async route => {
      const url = new URL(route.request().url())
      const prefix = "/__omd_e2e_protocol__/"
      const tail = url.pathname.slice(url.pathname.indexOf(prefix) + prefix.length)
      const slash = tail.indexOf("/")
      const protocol = tail.slice(0, slash)
      const tokenSegment = tail.slice(slash + 1)
      const rawSrc = url.searchParams.get("src") ?? ""
      const decodedRel = decodeRustOmdAssetQuery(rawSrc)
      requestedAssetPayloads.push(`${protocol}:${tokenSegment}?src=${rawSrc}=>${decodedRel}`)

      if (
        protocol === "omdasset"
        && tokenSegment === "0123456789abcdef0123456789abcdef"
        && (
          decodedRel === "dd.png"
          || decodedRel === "images/OTA升级.png"
          || decodedRel === "images/C#-logo.png"
        )
      ) {
        await route.fulfill({
          status: 200,
          contentType: "image/png",
          headers: { "cache-control": "no-store" },
          body: PNG_4X4,
        })
        return
      }
      await route.fulfill({ status: 404, body: "" })
    })

    await page.goto(HARNESS)
    await expect(page.locator(`${ACTIVE_HOST} .cm-editor`)).toBeVisible()
    await expect(page.locator(".topbar-file")).toHaveText("chapter1.md")

    // Atomic assetToken from read_document: zero separate allow_document_assets IPC calls!
    const initialAllowCalls = await page.evaluate(() =>
      (window as unknown as AppTestWindow).__omdAppTest.allowAssetCalls(),
    )
    expect(initialAllowCalls).toEqual([])

    // #114: URL-labeled link inside a nested task-list item remains visibly rendered.
    const nestedUrlLink = page.locator(`${ACTIVE_CONTENT} .omd-link`, {
      hasText: "https://roadmap.sh/full-stack",
    })
    await expect(nestedUrlLink).toBeVisible()
    const linkBox = await nestedUrlLink.boundingBox()
    expect(linkBox).not.toBeNull()
    expect(linkBox!.width).toBeGreaterThan(60)
    expect(linkBox!.height).toBeGreaterThan(10)

    // Zero-JS-Path-Math `?src=`: `./dd.png`, `images/OTA升级.png`, and `images/C%23-logo.png#badge`
    // keep `token` untouched in pathname (no `%2F`) and pass raw `src` in `?src=`.
    const images = page.locator(`${ACTIVE_CONTENT} img.omd-image`)
    await expect(images).toHaveCount(3)
    await expect(page.locator(`${ACTIVE_CONTENT} .omd-image-broken`)).toHaveCount(0)
    await expect
      .poll(async () =>
        images.evaluateAll(els =>
          els.map(el => {
            const img = el as HTMLImageElement
            return img.complete && img.naturalWidth === 4 && img.naturalHeight === 4
          }),
        ),
      )
      .toEqual([true, true, true])

    expect(requestedAssetPayloads).toContain(
      "omdasset:0123456789abcdef0123456789abcdef?src=./dd.png=>dd.png",
    )
    expect(requestedAssetPayloads).toContain(
      "omdasset:0123456789abcdef0123456789abcdef?src=images/OTA升级.png=>images/OTA升级.png",
    )
    expect(requestedAssetPayloads).toContain(
      "omdasset:0123456789abcdef0123456789abcdef?src=images/C%23-logo.png#badge=>images/C#-logo.png",
    )
    for (const payload of requestedAssetPayloads) {
      expect(payload).not.toContain("C:")
      expect(payload).not.toContain("%2F0123456789")
    }

    // Table cell `<a.omd-link>` modifier-click navigates to `README.md#directory`
    // without unfolding the table in `chapter1.md`, scrolls `README.md`, and focuses `.cm-content`!
    const tableLink = page.locator(`${ACTIVE_CONTENT} .omd-block a.omd-link`, {
      hasText: "Table Directory",
    })
    await expect(tableLink).toBeVisible()
    const tableBox = await tableLink.boundingBox()
    expect(tableBox).not.toBeNull()

    const modifier = await platformOpenModifier(page)
    await page.mouse.move(tableBox!.x + tableBox!.width / 2, tableBox!.y + tableBox!.height / 2)
    await expect(page.locator(ACTIVE_HOST)).toHaveAttribute("title", /Click to open link/)
    await page.keyboard.down(modifier)
    await expect(page.locator(ACTIVE_HOST)).toHaveAttribute("data-omd-link-mod", "true")
    await page.mouse.down()
    await page.mouse.up()
    await page.keyboard.up(modifier)

    await expect(page.locator(".topbar-file")).toHaveText("README.md")
    await expect
      .poll(async () => page.locator(ACTIVE_SCROLLER).evaluate(el => el.scrollTop))
      .toBeGreaterThan(200)
    await expect
      .poll(async () =>
        page.locator(ACTIVE_CONTENT).evaluate(el => document.activeElement === el),
      )
      .toBe(true)

    // Scroll `README.md` back to top (scrollTop = 0), return to `chapter1.md`, verify table
    // never unfolded, and test cross-doc percent-encoded CJK anchor `#%E4%B8%AD%E6%96%87%E7%AB%A0%E8%8A%82`
    // into the ALREADY-OPEN `README.md` tab!
    await page.locator(ACTIVE_SCROLLER).evaluate(el => {
      el.scrollTop = 0
    })
    await page.getByRole("tab", { name: "chapter1.md" }).click()
    await expect(page.locator(".topbar-file")).toHaveText("chapter1.md")
    await expect(
      page.locator(`${ACTIVE_CONTENT} .omd-block a.omd-link`, { hasText: "Table Directory" }),
    ).toBeVisible()

    const cjkAnchorLink = page.locator(`${ACTIVE_CONTENT} .omd-link`, { hasText: "跳到中文" })
    await expect(cjkAnchorLink).toBeVisible()
    const cjkBox = await cjkAnchorLink.boundingBox()
    expect(cjkBox).not.toBeNull()
    await page.mouse.move(cjkBox!.x + cjkBox!.width / 2, cjkBox!.y + cjkBox!.height / 2)
    await page.keyboard.down(modifier)
    await page.mouse.down()
    await page.mouse.up()
    await page.keyboard.up(modifier)

    await expect(page.locator(".topbar-file")).toHaveText("README.md")
    await expect
      .poll(async () => page.locator(ACTIVE_SCROLLER).evaluate(el => el.scrollTop))
      .toBeGreaterThan(200)
    await expect
      .poll(async () =>
        page.locator(ACTIVE_CONTENT).evaluate(el => document.activeElement === el),
      )
      .toBe(true)
    await expect(page.locator(".statusbar")).toContainText("89:")

    const errors = await page.evaluate(() =>
      (window as unknown as AppTestWindow).__omdAppTest.errors(),
    )
    expect(errors).toEqual([])
  })

  test("hot-refreshes broken backslash#fragment relative images in an untitled draft via atomic save_document assetToken", async ({
    page,
  }) => {
    await page.route("**/__omd_e2e_protocol__/**", async route => {
      const url = new URL(route.request().url())
      const rawSrc = url.searchParams.get("src") ?? ""
      if (url.pathname.endsWith("/0123456789abcdef0123456789abcdef") && decodeRustOmdAssetQuery(rawSrc) === "images/dd.png") {
        await route.fulfill({ status: 200, contentType: "image/png", body: PNG_4X4 })
        return
      }
      await route.fulfill({ status: 404, body: "" })
    })

    await page.goto(HARNESS)
    await expect(page.locator(`${ACTIVE_HOST} .cm-editor`)).toBeVisible()

    await page.evaluate(() =>
      (window as unknown as AppTestWindow).__omdAppTest.runMenuCommand("new"),
    )
    const content = page.locator(ACTIVE_CONTENT)
    await content.click()
    await page.keyboard.type(
      '# Draft\n\n![](\\images\\dd.png#dark)\n\n<img src="images/dd.png" width="240" alt="HTML OTA">\n\n<img src="images/dd.png" onerror="window.__omdXss=1">',
    )
    await page.keyboard.press("ControlOrMeta+Home")
    await page.evaluate(() => {
      const view = document.querySelector(".editor-host:not([hidden]) .cm-content") as HTMLElement | null
      view?.focus()
    })
    await page.keyboard.press("Home")

    await expect(page.locator(`${ACTIVE_CONTENT} .omd-image-broken`)).toHaveCount(2)
    await expect(page.locator(ACTIVE_CONTENT)).toContainText('onerror="window.__omdXss=1"')

    await page.evaluate(() =>
      (window as unknown as AppTestWindow).__omdAppTest.runMenuCommand("save"),
    )
    await expect(page.locator(".topbar-file")).toHaveText("saved-draft.md")
    await expect(page.locator(`${ACTIVE_CONTENT} .omd-image-broken`)).toHaveCount(0)

    const savedImgs = page.locator(`${ACTIVE_CONTENT} img.omd-image`)
    await expect(savedImgs).toHaveCount(2)
    await expect
      .poll(async () =>
        savedImgs.evaluateAll(els =>
          els.map(el => {
            const img = el as HTMLImageElement
            return {
              complete: img.complete,
              naturalWidth: img.naturalWidth,
              widthAttr: img.width,
              styleWidth: img.style.width,
            }
          }),
        ),
      )
      .toEqual([
        { complete: true, naturalWidth: 4, widthAttr: 4, styleWidth: "" },
        { complete: true, naturalWidth: 4, widthAttr: 240, styleWidth: "240px" },
      ])

    const xssExecuted = await page.evaluate(
      () => Boolean((window as unknown as { __omdXss?: number }).__omdXss),
    )
    expect(xssExecuted).toBe(false)

    const allowCalls = await page.evaluate(() =>
      (window as unknown as AppTestWindow).__omdAppTest.allowAssetCalls(),
    )
    expect(allowCalls).toEqual([])
  })

  test("navigates raw links in Source Mode with pointer cursor, rejects blank right-margin clicks, and confirms out-of-folder & non-md links via resolveDocumentLink", async ({
    page,
  }) => {
    await page.route("**/__omd_e2e_protocol__/**", async route => {
      await route.fulfill({ status: 200, contentType: "image/png", body: PNG_4X4 })
    })

    await page.goto(HARNESS)
    await expect(page.locator(`${ACTIVE_HOST} .cm-editor`)).toBeVisible()
    await expect(page.locator(".topbar-file")).toHaveText("chapter1.md")

    // Switch to Source Mode (no `.omd-link` DOM decorations!)
    await page.evaluate(() =>
      (window as unknown as AppTestWindow).__omdAppTest.runMenuCommand("view-source"),
    )
    await expect(page.locator(`${ACTIVE_CONTENT} .omd-link`)).toHaveCount(0)

    const coords = await page
      .locator(`${ACTIVE_CONTENT} .cm-line`, { hasText: "../../outside/external-guide.md#details" })
      .evaluate(lineEl => {
        const walker = document.createTreeWalker(lineEl, NodeFilter.SHOW_TEXT)
        let node: Text | null = null
        let lastTextNode: Text | null = null
        let linkBox: DOMRect | null = null
        while ((node = walker.nextNode() as Text | null)) {
          if (node.data.length > 0) lastTextNode = node
          const idx = node.data.indexOf("external-guide.md")
          if (idx >= 0) {
            const r = document.createRange()
            r.setStart(node, idx)
            r.setEnd(node, idx + "external-guide.md".length)
            linkBox = r.getBoundingClientRect()
          }
        }
        if (!linkBox || !lastTextNode) throw new Error("source link text node not found")
        const endRange = document.createRange()
        endRange.setStart(lastTextNode, lastTextNode.data.length - 1)
        endRange.setEnd(lastTextNode, lastTextNode.data.length)
        const endBox = endRange.getBoundingClientRect()
        return {
          linkX: linkBox.left + linkBox.width / 2,
          linkY: linkBox.top + linkBox.height / 2,
          marginX: endBox.right + 80,
          marginY: endBox.top + endBox.height / 2,
        }
      })

    const modifier = await platformOpenModifier(page)

    // 1. Holding Ctrl/Cmd over raw Source Mode link activates pointer cursor and hover hint.
    await page.mouse.move(coords.linkX, coords.linkY)
    await page.keyboard.down(modifier)
    await expect(page.locator(ACTIVE_HOST)).toHaveAttribute("data-omd-link-mod", "true")
    await expect(page.locator(ACTIVE_HOST)).toHaveAttribute("data-omd-link-hover", "true")
    await expect(page.locator(ACTIVE_HOST)).toHaveAttribute("title", /Click to open link/)
    const linkCursor = await page
      .locator(ACTIVE_CONTENT)
      .evaluate(el => getComputedStyle(el).cursor)
    expect(linkCursor).toBe("pointer")

    // 2. Moving into blank right margin past end-of-line clears hover state and does NOT misfire on click!
    await page.mouse.move(coords.marginX, coords.marginY)
    await expect(page.locator(ACTIVE_HOST)).not.toHaveAttribute("data-omd-link-hover", "true")
    await page.mouse.down()
    await page.mouse.up()
    const promptsAfterMarginClick = await page.evaluate(() =>
      (window as unknown as AppTestWindow).__omdAppTest.linkPrompts(),
    )
    expect(promptsAfterMarginClick).toEqual([])

    // 3. Declining out-of-folder Markdown confirmation keeps current tab open.
    await page.evaluate(() =>
      (window as unknown as AppTestWindow).__omdAppTest.setConfirmLinkResult(false),
    )
    await page.mouse.move(coords.linkX, coords.linkY)
    await page.mouse.down()
    await page.mouse.up()
    await expect
      .poll(async () =>
        page.evaluate(() => (window as unknown as AppTestWindow).__omdAppTest.linkPrompts().length),
      )
      .toBe(1)
    await expect(page.locator(".topbar-file")).toHaveText("chapter1.md")

    // 4. Accepting out-of-folder Markdown confirmation opens external-guide.md and jumps to ## Details!
    await page.evaluate(() =>
      (window as unknown as AppTestWindow).__omdAppTest.setConfirmLinkResult(true),
    )
    await page.mouse.down()
    await page.mouse.up()
    await page.keyboard.up(modifier)

    await expect(page.locator(".topbar-file")).toHaveText("external-guide.md")
    await expect
      .poll(async () => page.locator(ACTIVE_SCROLLER).evaluate(el => el.scrollTop))
      .toBeGreaterThan(200)

    // 5. Return to chapter1.md (still in Source Mode!) and Ctrl/Cmd+Click non-md `./arch.pdf`!
    await page.getByRole("tab", { name: "chapter1.md" }).click()
    await expect(page.locator(".topbar-file")).toHaveText("chapter1.md")

    const pdfCoords = await page
      .locator(`${ACTIVE_CONTENT} .cm-line`, { hasText: "./arch.pdf" })
      .evaluate(lineEl => {
        const walker = document.createTreeWalker(lineEl, NodeFilter.SHOW_TEXT)
        let node: Text | null = null
        while ((node = walker.nextNode() as Text | null)) {
          const idx = node.data.indexOf("arch.pdf")
          if (idx >= 0) {
            const r = document.createRange()
            r.setStart(node, idx)
            r.setEnd(node, idx + "arch.pdf".length)
            const box = r.getBoundingClientRect()
            return { x: box.left + box.width / 2, y: box.top + box.height / 2 }
          }
        }
        throw new Error("pdf link text node not found")
      })

    await page.mouse.move(pdfCoords.x, pdfCoords.y)
    await page.keyboard.down(modifier)
    await page.mouse.down()
    await page.mouse.up()
    await page.keyboard.up(modifier)

    await expect
      .poll(async () =>
        page.evaluate(() =>
          (window as unknown as AppTestWindow).__omdAppTest.openedExternalFiles(),
        ),
      )
      .toEqual(["C:/project/docs/arch.pdf"])
  })
})
