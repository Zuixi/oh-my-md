import { forceParsing } from "@codemirror/language"
import { EditorSelection, EditorState } from "@codemirror/state"
import { EditorView } from "@codemirror/view"
import { editorExtensions, inVerbatim, setLivePreview } from "@omd/engine"
import { afterEach, describe, expect, it, vi } from "vitest"
import { OMD_INTERNAL_COPY_ATTR } from "../src/clipboardCopy"
import {
  clipboardPasteExtension,
  pasteFromSystemClipboard,
  type ClipboardPasteOptions,
} from "../src/clipboardPaste"
import type { SystemClipboardReader } from "../src/clipboardPayload"
import {
  handleImageDrop,
  pasteImage,
  pickAndInsertImage,
  type ImagePasteOptions,
} from "../src/imagePaste"
import type { PasteAssetBatch, PasteAssetStore, PasteAssetWrite } from "../src/pasteAssets"
import { pasteBookmarkExtension } from "../src/pasteBookmark"
import { pastePlainText } from "../src/pastePlainText"
import { t } from "../src/i18n"

const TABLE_DOC = [
  "intro",
  "",
  "| Name | Value |",
  "| --- | --- |",
  "| alpha | beta |",
  "| gamma | delta |",
  "",
  "tail",
].join("\n")

const originalClipboard = navigator.clipboard
const cleanups: Array<() => void> = []

afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup()
  Object.defineProperty(navigator, "clipboard", { value: originalClipboard, configurable: true })
  vi.restoreAllMocks()
})

function setupEditor(
  doc = TABLE_DOC,
  selection = EditorSelection.single(0),
  defaultLivePreview = true,
) {
  const notices: string[] = []
  const errors: string[] = []
  const options: ClipboardPasteOptions = {
    getTabId: () => 1,
    getDocumentId: () => 1,
    getDocPath: () => "/tmp/table.md",
    onError: message => errors.push(message),
    onNotice: message => notices.push(message),
    onConvertingChange: vi.fn(),
  }
  const parent = document.body.appendChild(document.createElement("div"))
  const view = new EditorView({
    state: EditorState.create({
      doc,
      selection,
      extensions: [
        editorExtensions({ defaultLivePreview }),
        pasteBookmarkExtension,
        EditorState.allowMultipleSelections.of(true),
        clipboardPasteExtension(options),
      ],
    }),
    parent,
  })
  forceParsing(view, view.state.doc.length, 10_000)
  cleanups.push(() => {
    view.destroy()
    parent.remove()
  })
  return { view, options, notices, errors }
}

function makeReader(html: string | null, text: string): SystemClipboardReader {
  const entries: Record<string, Blob> = {
    "text/plain": new Blob([text], { type: "text/plain" }),
  }
  if (html !== null) entries["text/html"] = new Blob([html], { type: "text/html" })
  const item: ClipboardItem = {
    types: Object.keys(entries),
    presentationStyle: "unspecified",
    getType: vi.fn(async type => entries[type]),
  }
  return { read: vi.fn(async () => [item]), readText: vi.fn(async () => text) }
}

function makeMultiImageReader(count: number): SystemClipboardReader {
  const items: ClipboardItem[] = Array.from({ length: count }, (_, index) => ({
    types: ["image/png"],
    presentationStyle: "unspecified",
    getType: vi.fn(async () => new Blob([new Uint8Array([index + 1])], { type: "image/png" })),
  }))
  return {
    read: vi.fn(async () => items),
    readText: vi.fn(async () => ""),
  }
}

function makeAssetStore(): PasteAssetStore {
  return {
    write: vi.fn(async (_path: string, assets: readonly PasteAssetWrite[]) => ({
      batchId: "batch-table",
      items: assets.map((asset, index) => ({
        key: asset.key,
        relativePath: `assets/pasted-${index}.png`,
      })),
      failures: [],
    })),
    commit: vi.fn(async () => undefined),
    discard: vi.fn(async () => undefined),
  }
}

function stubNavigatorClipboard(text: string): void {
  Object.defineProperty(navigator, "clipboard", {
    value: { readText: vi.fn(async () => text) },
    configurable: true,
  })
}

function openRenderedCell(view: EditorView, rowIndex: number, colIndex: number): HTMLInputElement {
  const rows = view.dom.querySelectorAll<HTMLTableRowElement>(".omd-table tbody tr")
  const cell = rows[rowIndex]?.querySelectorAll<HTMLTableCellElement>("td")[colIndex]
  if (!cell) throw new Error(`missing rendered cell (${rowIndex}, ${colIndex})`)
  cell.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 }))
  const input = view.dom.querySelector<HTMLInputElement>(".omd-table-cell-input")
  if (!input) throw new Error("expected active .omd-table-cell-input")
  input.setSelectionRange(input.value.length, input.value.length)
  return input
}

function revealTableViaContextMenu(view: EditorView): void {
  const cell = view.dom.querySelector<HTMLTableCellElement>(".omd-table tbody td")
  if (!cell) throw new Error("missing rendered table cell")
  cell.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 20, clientY: 20 }))
  const viewSourceBtn = view.dom.querySelector<HTMLButtonElement>('.omd-table-menu [data-act="view-source"]')
  if (!viewSourceBtn) throw new Error("missing view-source menu button")
  viewSourceBtn.blur()
  window.getSelection()?.removeAllRanges()
  viewSourceBtn.click()
  view.contentDOM.blur()
  forceParsing(view, view.state.doc.length, 10_000)
}

function dispatchDomPaste(target: EventTarget, plainText: string, html?: string): ClipboardEvent {
  const event = new Event("paste", { bubbles: true, cancelable: true }) as ClipboardEvent
  Object.defineProperty(event, "clipboardData", {
    value: {
      getData: (type: string) => {
        if (type === "text/plain") return plainText
        if (type === "text/html") return html ?? ""
        return ""
      },
      items: [],
      files: [],
    },
  })
  target.dispatchEvent(event)
  return event
}

function tableLinesOf(doc: string): string[] {
  return doc.split("\n").slice(2, 6)
}

describe("table cell active input routing for pastePlainText and pasteFromSystemClipboard", () => {
  it("routes pastePlainText into the active cell input without corrupting table.from or outer prose", async () => {
    const tableFrom = TABLE_DOC.indexOf("| Name")
    const ctx = setupEditor(TABLE_DOC, EditorSelection.single(tableFrom))
    const input = openRenderedCell(ctx.view, 0, 1)
    input.setSelectionRange(0, input.value.length)

    stubNavigatorClipboard("line1\nline2|extra")
    await pastePlainText(ctx.view, ctx.options)

    expect(ctx.errors).toEqual([])
    expect(ctx.view.state.doc.line(1).text).toBe("intro")
    expect(ctx.view.state.doc.line(3).text).toBe("| Name | Value |")
    expect(ctx.view.state.doc.line(5).text).toBe("| alpha | line1<br>line2\\|extra |")
    expect(ctx.view.state.doc.lines).toBe(8)
  })

  it("routes pastePlainText with CRLF into the active cell even when outer selection is parked in prose", async () => {
    const ctx = setupEditor(TABLE_DOC, EditorSelection.single(2))
    const input = openRenderedCell(ctx.view, 1, 0)
    input.setSelectionRange(input.value.length, input.value.length)

    stubNavigatorClipboard("a\r\nb")
    await pastePlainText(ctx.view, ctx.options)

    expect(ctx.view.state.doc.line(1).text).toBe("intro")
    expect(ctx.view.state.doc.line(3).text).toBe("| Name | Value |")
    expect(ctx.view.state.doc.line(6).text).toBe("| gammaa<br>b | delta |")
  })

  it("routes pasteFromSystemClipboard plain, external HTML, and internal HTML into the active cell", async () => {
    const tableFrom = TABLE_DOC.indexOf("| Name")
    const ctx = setupEditor(TABLE_DOC, EditorSelection.single(tableFrom))
    const input = openRenderedCell(ctx.view, 0, 0)
    input.setSelectionRange(0, input.value.length)

    await pasteFromSystemClipboard(ctx.view, makeReader(null, "p1\np2|p3"), ctx.options)
    expect(ctx.view.state.doc.line(3).text).toBe("| Name | Value |")
    expect(ctx.view.state.doc.line(5).text).toBe("| p1<br>p2\\|p3 | beta |")

    const input2 = openRenderedCell(ctx.view, 0, 1)
    input2.setSelectionRange(0, input2.value.length)
    await pasteFromSystemClipboard(
      ctx.view,
      makeReader("<p>first</p><p>second</p>", "first\nsecond"),
      ctx.options,
    )
    expect(ctx.view.state.doc.line(3).text).toBe("| Name | Value |")
    expect(ctx.view.state.doc.line(5).text).toBe("| p1<br>p2\\|p3 | first<br>second |")

    const input3 = openRenderedCell(ctx.view, 1, 1)
    input3.setSelectionRange(0, input3.value.length)
    const internalHtml = `<div ${OMD_INTERNAL_COPY_ATTR}="1"><p><strong>x</strong></p><p>y</p></div>`
    await pasteFromSystemClipboard(ctx.view, makeReader(internalHtml, "**x**\ny"), ctx.options)
    expect(ctx.view.state.doc.line(6).text).toBe("| gamma | **x**<br>y |")
    expect(ctx.view.state.doc.lines).toBe(8)
  })

  it("routes pasteFromSystemClipboard into the active cell even when outer caret sits in a code fence", async () => {
    const doc = "```\ncode\n```\n\n| A | B |\n| --- | --- |\n| 1 | 2 |"
    const codePos = doc.indexOf("code")
    const ctx = setupEditor(doc, EditorSelection.single(codePos))
    expect(inVerbatim(ctx.view.state, codePos)).toBe(true)
    const input = openRenderedCell(ctx.view, 0, 0)
    input.setSelectionRange(0, input.value.length)

    await pasteFromSystemClipboard(ctx.view, makeReader("<p>r1</p><p>r2</p>", "r1\nr2"), ctx.options)
    expect(ctx.view.state.doc.line(2).text).toBe("code")
    expect(ctx.view.state.doc.line(7).text).toBe("| r1<br>r2 | 2 |")
  })
})

describe("multiline and internal copy paste across table modes", () => {
  const internalHtml = `<div ${OMD_INTERNAL_COPY_ATTR}="1"><p>a|b</p><p>c|d</p></div>`

  it("sanitizes multiline and pipe plain paste inside a rendered cell input", () => {
    const ctx = setupEditor()
    const input = openRenderedCell(ctx.view, 0, 0)
    input.setSelectionRange(0, input.value.length)
    dispatchDomPaste(input, "a|b\nc|d", internalHtml)

    expect(ctx.view.state.doc.line(5).text).toBe("| a\\|b<br>c\\|d | beta |")
    expect(ctx.view.state.doc.lines).toBe(8)
  })

  it("sanitizes plain multiline and internal copy paste over a rendered painted selection", async () => {
    const from = TABLE_DOC.indexOf("alpha")
    const to = from + "alpha".length
    const ctx = setupEditor(TABLE_DOC, EditorSelection.single(from, to))

    await pasteFromSystemClipboard(ctx.view, makeReader(internalHtml, "a|b\nc|d"), ctx.options)
    expect(ctx.view.state.doc.line(5).text).toBe("| a\\|b<br>c\\|d | beta |")
    expect(tableLinesOf(ctx.view.state.doc.toString())).toHaveLength(4)

    const betaFrom = ctx.view.state.doc.toString().indexOf("beta")
    ctx.view.dispatch({ selection: { anchor: betaFrom, head: betaFrom + 4 } })
    await pasteFromSystemClipboard(ctx.view, makeReader(null, "l1\r\nl2"), ctx.options)
    expect(ctx.view.state.doc.line(5).text).toBe("| a\\|b<br>c\\|d | l1<br>l2 |")
    expect(ctx.view.state.doc.lines).toBe(8)
  })

  it("sanitizes plain multiline and internal copy paste in a source-revealed table", async () => {
    const ctx = setupEditor()
    revealTableViaContextMenu(ctx.view)
    expect(ctx.view.dom.querySelector(".omd-table")).toBeNull()

    const alphaFrom = ctx.view.state.doc.toString().indexOf("alpha")
    ctx.view.dispatch({ selection: { anchor: alphaFrom, head: alphaFrom + 5 } })
    await pasteFromSystemClipboard(ctx.view, makeReader(null, "line1\nline2"), ctx.options)
    expect(ctx.view.state.doc.line(5).text).toBe("| line1<br>line2 | beta |")

    const betaFrom = ctx.view.state.doc.toString().indexOf("beta")
    ctx.view.dispatch({ selection: { anchor: betaFrom, head: betaFrom + 4 } })
    await pasteFromSystemClipboard(ctx.view, makeReader(internalHtml, "a|b\nc|d"), ctx.options)
    expect(ctx.view.state.doc.line(5).text).toBe("| line1<br>line2 | a\\|b<br>c\\|d |")
    expect(ctx.view.state.doc.lines).toBe(8)
  })

  it("sanitizes plain multiline, CRLF, and internal copy paste in Global Source Mode", async () => {
    const ctx = setupEditor()
    ctx.view.dispatch(setLivePreview(false))
    forceParsing(ctx.view, ctx.view.state.doc.length, 10_000)

    const alphaFrom = ctx.view.state.doc.toString().indexOf("alpha")
    ctx.view.dispatch({ selection: { anchor: alphaFrom, head: alphaFrom + 5 } })
    await pasteFromSystemClipboard(ctx.view, makeReader(null, "a\r\nb"), ctx.options)
    expect(ctx.view.state.doc.line(5).text).toBe("| a<br>b | beta |")

    const gammaFrom = ctx.view.state.doc.toString().indexOf("gamma")
    ctx.view.dispatch({ selection: { anchor: gammaFrom, head: gammaFrom + 5 } })
    await pasteFromSystemClipboard(ctx.view, makeReader(internalHtml, "a|b\nc|d"), ctx.options)
    expect(ctx.view.state.doc.line(6).text).toBe("| a\\|b<br>c\\|d | delta |")
    expect(ctx.view.state.doc.lines).toBe(8)
  })
})

describe("multi-image clipboard paste inside table cells", () => {
  it("joins two pasted images with <br><br> inside an active rendered cell input", async () => {
    const tableFrom = TABLE_DOC.indexOf("| Name")
    const ctx = setupEditor(TABLE_DOC, EditorSelection.single(tableFrom))
    ctx.options.assetStore = makeAssetStore()
    const input = openRenderedCell(ctx.view, 0, 0)
    input.setSelectionRange(0, input.value.length)

    await pasteFromSystemClipboard(ctx.view, makeMultiImageReader(2), ctx.options)

    expect(ctx.errors).toEqual([])
    expect(ctx.view.state.doc.line(3).text).toBe("| Name | Value |")
    expect(ctx.view.state.doc.line(5).text).toBe(
      "| ![](assets/pasted-0.png)<br><br>![](assets/pasted-1.png) | beta |",
    )
    expect(ctx.view.state.doc.lines).toBe(8)
  })

  it("joins two pasted images with <br><br> in rendered painted selection, source-revealed, and Global Source Mode", async () => {
    const from = TABLE_DOC.indexOf("alpha")
    const rendered = setupEditor(TABLE_DOC, EditorSelection.single(from, from + 5))
    rendered.options.assetStore = makeAssetStore()
    await pasteFromSystemClipboard(rendered.view, makeMultiImageReader(2), rendered.options)
    expect(rendered.view.state.doc.line(5).text).toBe(
      "| ![](assets/pasted-0.png)<br><br>![](assets/pasted-1.png) | beta |",
    )
    expect(rendered.view.state.doc.lines).toBe(8)

    const revealed = setupEditor()
    revealed.options.assetStore = makeAssetStore()
    revealTableViaContextMenu(revealed.view)
    const revPos = revealed.view.state.doc.toString().indexOf("beta")
    revealed.view.dispatch({ selection: { anchor: revPos, head: revPos + 4 } })
    await pasteFromSystemClipboard(revealed.view, makeMultiImageReader(2), revealed.options)
    expect(revealed.view.state.doc.line(5).text).toBe(
      "| alpha | ![](assets/pasted-0.png)<br><br>![](assets/pasted-1.png) |",
    )
    expect(revealed.view.state.doc.lines).toBe(8)

    const source = setupEditor(TABLE_DOC, EditorSelection.single(from, from + 5), false)
    source.options.assetStore = makeAssetStore()
    await pasteFromSystemClipboard(source.view, makeMultiImageReader(2), source.options)
    expect(source.view.state.doc.line(5).text).toBe(
      "| ![](assets/pasted-0.png)<br><br>![](assets/pasted-1.png) | beta |",
    )
    expect(source.view.state.doc.lines).toBe(8)
  })

  it("pastes browser Copy Image payload (HTML + image, empty plainText) into an active rendered cell input", async () => {
    const tableFrom = TABLE_DOC.indexOf("| Name")
    const ctx = setupEditor(TABLE_DOC, EditorSelection.single(tableFrom))
    ctx.options.assetStore = makeAssetStore()
    const input = openRenderedCell(ctx.view, 0, 1)
    input.setSelectionRange(0, input.value.length)

    const item: ClipboardItem = {
      types: ["text/html", "image/png"],
      presentationStyle: "unspecified",
      getType: vi.fn(async type => type === "text/html"
        ? new Blob(['<img src="https://example.com/x.png">'], { type: "text/html" })
        : new Blob([new Uint8Array([9])], { type: "image/png" })),
    }
    const browserImageReader: SystemClipboardReader = {
      read: vi.fn(async () => [item]),
      readText: vi.fn(async () => ""),
    }

    await pasteFromSystemClipboard(ctx.view, browserImageReader, ctx.options)

    expect(ctx.errors).toEqual([])
    expect(ctx.view.state.doc.line(3).text).toBe("| Name | Value |")
    expect(ctx.view.state.doc.line(5).text).toBe("| alpha | ![](assets/pasted-0.png) |")
  })

  it("discards batch without corrupting table.from when active cell closes during clipboard image store.write", async () => {
    const tableFrom = TABLE_DOC.indexOf("| Name")
    const ctx = setupEditor(TABLE_DOC, EditorSelection.single(tableFrom))
    let releaseWrite!: (batch: PasteAssetBatch) => void
    const writePromise = new Promise<PasteAssetBatch>(resolve => { releaseWrite = resolve })
    const store: PasteAssetStore = {
      write: vi.fn(() => writePromise),
      commit: vi.fn(async () => undefined),
      discard: vi.fn(async () => undefined),
    }
    ctx.options.assetStore = store
    const input = openRenderedCell(ctx.view, 0, 0)

    const job = pasteFromSystemClipboard(ctx.view, makeMultiImageReader(1), ctx.options)
    await vi.waitFor(() => expect(store.write).toHaveBeenCalledOnce())
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }))
    releaseWrite({
      batchId: "batch-stale-clip",
      items: [{ key: "clipboard-image-0", relativePath: "assets/pasted-0.png" }],
      failures: [],
    })
    await job

    expect(store.discard).toHaveBeenCalledWith("batch-stale-clip")
    expect(store.commit).not.toHaveBeenCalled()
    expect(ctx.view.state.doc.toString()).toBe(TABLE_DOC)
  })

  it("discards batch and reports stale error without corrupting table.from when active cell closes during pasteImage write", async () => {
    const tableFrom = TABLE_DOC.indexOf("| Name")
    const ctx = setupEditor(TABLE_DOC, EditorSelection.single(tableFrom))
    let releaseWrite!: (batch: PasteAssetBatch) => void
    const writePromise = new Promise<PasteAssetBatch>(resolve => { releaseWrite = resolve })
    const store: PasteAssetStore = {
      write: vi.fn(() => writePromise),
      commit: vi.fn(async () => undefined),
      discard: vi.fn(async () => undefined),
    }
    const imageOpts: ImagePasteOptions = {
      getTabId: () => 1,
      getDocumentId: () => 1,
      getDocPath: () => "/tmp/table.md",
      onError: message => ctx.errors.push(message),
      readFile: vi.fn(async () => "base64"),
      assetStore: store,
    }
    const input = openRenderedCell(ctx.view, 0, 0)

    const job = pasteImage(new File(["png"], "clip.png", { type: "image/png" }), ctx.view, imageOpts)
    await vi.waitFor(() => expect(store.write).toHaveBeenCalledOnce())
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }))
    releaseWrite({
      batchId: "batch-stale-img",
      items: [{ key: "k", relativePath: "assets/pasted-0.png" }],
      failures: [],
    })
    await job

    expect(store.discard).toHaveBeenCalledWith("batch-stale-img")
    expect(store.commit).not.toHaveBeenCalled()
    expect(ctx.errors).toEqual([t("image.error.documentChangedAfterSave")])
    expect(ctx.view.state.doc.toString()).toBe(TABLE_DOC)
  })
})

describe("rendered table contextmenu exemption and image insert guard", () => {
  it("does not overwrite selection or contextMenuTarget on Shift+Right-Click inside a rendered .omd-table", async () => {
    const origUa = navigator.userAgent
    Object.defineProperty(window.navigator, "userAgent", {
      value: "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15",
      configurable: true,
    })
    try {
      const tailPos = TABLE_DOC.indexOf("tail")
      const ctx = setupEditor(TABLE_DOC, EditorSelection.single(tailPos))
      const cell = ctx.view.dom.querySelector<HTMLTableCellElement>(".omd-table tbody td")
      if (!cell) throw new Error("missing rendered cell")
      const tableFrom = TABLE_DOC.indexOf("| Name")
      vi.spyOn(ctx.view, "posAtCoords").mockReturnValue(tableFrom)

      cell.dispatchEvent(new MouseEvent("contextmenu", {
        clientX: 30,
        clientY: 30,
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      }))

      expect(ctx.view.state.selection.main.head).toBe(tailPos)
      const pasteEvent = dispatchDomPaste(ctx.view.contentDOM, "X", "<p>X</p>")
      expect(pasteEvent.defaultPrevented).toBe(true)
      await vi.waitFor(() => {
        expect(ctx.view.state.doc.line(8).text).toBe("Xtail")
      })
      expect(ctx.view.state.doc.line(3).text).toBe("| Name | Value |")
    } finally {
      Object.defineProperty(window.navigator, "userAgent", { value: origUa, configurable: true })
    }
  })

  it("preserves rendered table pipes on pickAndInsertImage over a cross-cell selection and image drop on delimiter", async () => {
    const from = TABLE_DOC.indexOf("alpha")
    const to = TABLE_DOC.indexOf("beta") + 4
    const ctx = setupEditor(TABLE_DOC, EditorSelection.single(from, to))
    const imageOpts: ImagePasteOptions = {
      getTabId: () => 1,
      getDocumentId: () => 1,
      getDocPath: () => "/tmp/table.md",
      onError: message => ctx.errors.push(message),
      readFile: vi.fn(async () => "base64"),
      assetStore: makeAssetStore(),
    }

    await pickAndInsertImage(
      ctx.view,
      imageOpts,
      async () => new File(["png"], "pic.png", { type: "image/png" }),
    )

    expect(ctx.errors).toEqual([])
    expect(ctx.view.state.doc.line(5).text).toBe("| ![](assets/pasted-0.png) |  |")
    expect(ctx.view.state.doc.lines).toBe(8)

    const delimPos = ctx.view.state.doc.line(4).from + 3
    vi.spyOn(ctx.view, "posAtCoords").mockReturnValue(delimPos)
    const beforeDrop = ctx.view.state.doc.toString()
    const dropEvent = {
      clientX: 20,
      clientY: 20,
      target: ctx.view.contentDOM,
      dataTransfer: { files: [new File(["png"], "drop.png", { type: "image/png" })] },
      preventDefault: vi.fn(),
    } as unknown as DragEvent

    expect(handleImageDrop(dropEvent, ctx.view, imageOpts)).toBe(true)
    await vi.waitFor(() => {
      expect(imageOpts.assetStore?.commit).toHaveBeenCalled()
    })
    expect(ctx.view.state.doc.toString()).toBe(beforeDrop)
  })
})
