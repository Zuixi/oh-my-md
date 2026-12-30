import { EditorState, EditorSelection } from "@codemirror/state"
import { EditorView } from "@codemirror/view"
import { editorExtensions } from "@omd/engine"
import { afterEach, describe, expect, it, vi } from "vitest"
import { clipboardPasteExtension, pasteFromSystemClipboard, type ClipboardPasteOptions } from "../src/clipboardPaste"
import { pasteBookmarkExtension } from "../src/pasteBookmark"
import { t } from "../src/i18n"
import type { SystemClipboardReader } from "../src/clipboardPayload"
import type { PasteAssetStore, PasteAssetWrite } from "../src/pasteAssets"

const views: EditorView[] = []
afterEach(() => { for (const view of views.splice(0)) view.destroy() })

function setup(doc = "", selection = EditorSelection.single(0), readOnly = false) {
  let documentId = 1
  let path: string | null = "/tmp/a.md"
  const notices: string[] = []
  const errors: string[] = []
  const options: ClipboardPasteOptions = {
    getTabId: () => 1,
    getDocumentId: () => documentId,
    getDocPath: () => path,
    onError: message => errors.push(message),
    onNotice: message => notices.push(message),
    onConvertingChange: vi.fn(),
  }
  const view = new EditorView({
    state: EditorState.create({
      doc,
      selection,
      extensions: [
        editorExtensions(),
        pasteBookmarkExtension,
        EditorState.allowMultipleSelections.of(true),
        readOnly ? EditorState.readOnly.of(true) : [],
        clipboardPasteExtension(options),
      ],
    }),
    parent: document.body.appendChild(document.createElement("div")),
  })
  views.push(view)
  return {
    view, options, notices, errors,
    setDocumentId: (value: number) => { documentId = value },
    setPath: (value: string | null) => { path = value },
  }
}

function reader(html: string | null, text: string): SystemClipboardReader {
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

describe("clipboard paste controller", () => {
  it("imports system HTML through the semantic engine planner", async () => {
    const ctx = setup("hello world", EditorSelection.single(6))
    await pasteFromSystemClipboard(ctx.view, reader("<b>XY</b>", "XY"), ctx.options)
    expect(ctx.view.state.doc.toString()).toBe("hello **XY**world")
    expect(ctx.options.onConvertingChange).not.toHaveBeenCalled()
  })

  it("uses exact plain text for multiple selections", async () => {
    const ctx = setup("ab", EditorSelection.create([
      EditorSelection.cursor(0),
      EditorSelection.cursor(2),
    ]))
    await pasteFromSystemClipboard(ctx.view, reader("<b># x</b>", "# x"), ctx.options)
    expect(ctx.view.state.doc.toString()).toBe("# xab# x")
  })

  it("does not read or dispatch in readOnly state", async () => {
    const ctx = setup("locked", EditorSelection.single(0), true)
    const source = reader("<b>x</b>", "x")
    await pasteFromSystemClipboard(ctx.view, source, ctx.options)
    expect(source.read).not.toHaveBeenCalled()
    expect(ctx.view.state.doc.toString()).toBe("locked")
  })

  it("cancels when the document path changes during acquisition", async () => {
    const ctx = setup("")
    let release!: (items: readonly ClipboardItem[]) => void
    const read = new Promise<readonly ClipboardItem[]>(resolve => { release = resolve })
    const source: SystemClipboardReader = { read: vi.fn(() => read), readText: vi.fn(async () => "x") }
    const job = pasteFromSystemClipboard(ctx.view, source, ctx.options)
    ctx.setPath("/tmp/b.md")
    release([])
    await job
    expect(ctx.view.state.doc.toString()).toBe("")
  })

  it("keeps an ordinary plain-only clipboard exact", async () => {
    const ctx = setup("")
    const source = reader(null, "# title")
    await pasteFromSystemClipboard(ctx.view, source, ctx.options)
    expect(ctx.view.state.doc.toString()).toBe("# title")
  })

  it("publishes converting state around a large rich paste", async () => {
    const ctx = setup("")
    await pasteFromSystemClipboard(ctx.view, reader("x".repeat(262_145), "x"), ctx.options)
    expect(ctx.options.onConvertingChange).toHaveBeenNthCalledWith(1, true)
    expect(ctx.options.onConvertingChange).toHaveBeenLastCalledWith(false)
  })

  it("persists embedded data images before dispatch and commits the batch", async () => {
    const store: PasteAssetStore = {
      write: vi.fn(async () => ({
        batchId: "batch-1",
        items: [{ key: "paste-embedded-1", relativePath: "assets/pasted-safe.png" }],
        failures: [],
      })),
      commit: vi.fn(async () => undefined),
      discard: vi.fn(async () => undefined),
    }
    const ctx = setup("")
    ctx.options.assetStore = store
    await pasteFromSystemClipboard(
      ctx.view,
      reader('<img alt="pixel" src="data:image/png;base64,iVBORw0KGgo=">', "pixel"),
      ctx.options,
    )
    expect(store.write).toHaveBeenCalledWith("/tmp/a.md", [{
      key: "paste-embedded-1",
      mime: "image/png",
      base64: "iVBORw0KGgo=",
    }])
    expect(ctx.view.state.doc.toString()).toBe("![pixel](assets/pasted-safe.png)")
    expect(store.commit).toHaveBeenCalledWith("batch-1")
    expect(store.discard).not.toHaveBeenCalled()
  })

  it("keeps multiple clipboard images in one ordered asset batch", async () => {
    const store: PasteAssetStore = {
      write: vi.fn(async (_path: string, assets: readonly PasteAssetWrite[]) => ({
        batchId: "batch-2",
        items: assets.map((asset, index) => ({
          key: asset.key,
          relativePath: `assets/pasted-${index}.png`,
        })),
        failures: [],
      })),
      commit: vi.fn(async () => undefined),
      discard: vi.fn(async () => undefined),
    }
    const item = (byte: number): ClipboardItem => ({
      types: ["image/png"],
      presentationStyle: "unspecified",
      getType: vi.fn(async () => new Blob([new Uint8Array([byte])], { type: "image/png" })),
    })
    const source: SystemClipboardReader = {
      read: vi.fn(async () => [item(1), item(2)]),
      readText: vi.fn(async () => ""),
    }
    const ctx = setup("")
    ctx.options.assetStore = store
    await pasteFromSystemClipboard(ctx.view, source, ctx.options)
    expect(ctx.view.state.doc.toString()).toBe(
      "![](assets/pasted-0.png)\n\n![](assets/pasted-1.png)",
    )
    expect(store.write).toHaveBeenCalledOnce()
    expect(store.commit).toHaveBeenCalledWith("batch-2")
  })
})

describe("plain clipboard text with Windows line endings", () => {
  it("inserts CRLF text and leaves the caret right after it", async () => {
    const ctx = setup("tail", EditorSelection.single(0))
    await pasteFromSystemClipboard(ctx.view, reader(null, "a\r\nb\r\n"), ctx.options)
    expect(ctx.view.state.doc.toString()).toBe("a\nb\ntail")
    expect(ctx.view.state.selection.main.head).toBe(4)
    expect(ctx.errors).toEqual([])
  })

  it("maps multiple selections with CRLF text and keeps every cursor after its insertion", async () => {
    const ctx = setup("ab", EditorSelection.create([
      EditorSelection.cursor(0),
      EditorSelection.cursor(2),
    ]))
    await pasteFromSystemClipboard(ctx.view, reader(null, "x\r\ny"), ctx.options)
    expect(ctx.view.state.doc.toString()).toBe("x\nyabx\ny")
    expect(ctx.view.state.selection.ranges.map(r => r.head)).toEqual([3, 8])
    expect(ctx.errors).toEqual([])
  })
})

describe("clipboard paste edge cases", () => {
  it("honors shouldUsePlainText in pasteFromSystemClipboard and blocks image paste inside verbatim code", async () => {
    const store: PasteAssetStore = {
      write: vi.fn(async () => ({ batchId: "b", items: [], failures: [] })),
      commit: vi.fn(async () => undefined),
      discard: vi.fn(async () => undefined),
    }
    const ctx = setup("```js\n\n```", EditorSelection.single(6))
    ctx.options.assetStore = store
    await pasteFromSystemClipboard(ctx.view, reader("<b>bold</b>", "bold"), ctx.options)
    expect(ctx.view.state.doc.toString()).toBe("```js\nbold\n```")

    const imageItem: ClipboardItem = {
      types: ["image/png"],
      presentationStyle: "unspecified",
      getType: vi.fn(async () => new Blob([new Uint8Array([1])], { type: "image/png" })),
    }
    const imageReader: SystemClipboardReader = {
      read: vi.fn(async () => [imageItem]),
      readText: vi.fn(async () => ""),
    }
    await pasteFromSystemClipboard(ctx.view, imageReader, ctx.options)
    expect(store.write).not.toHaveBeenCalled()
    expect(ctx.view.state.doc.toString()).toBe("```js\nbold\n```")
  })

  it("surfaces clipboard read diagnostics even when falling back to plain text", async () => {
    const ctx = setup("")
    const failingReader: SystemClipboardReader = {
      read: vi.fn(async () => { throw new Error("rich blocked") }),
      readText: vi.fn(async () => "plain fallback"),
    }
    await pasteFromSystemClipboard(ctx.view, failingReader, ctx.options)
    expect(ctx.view.state.doc.toString()).toBe("plain fallback")
    expect(ctx.notices).toContain(t("paste.notice.richUnavailable"))
  })

  it("does not stall on a large rich paste when requestAnimationFrame never fires", async () => {
    const origRaf = window.requestAnimationFrame
    const origCancel = window.cancelAnimationFrame
    window.requestAnimationFrame = () => 123
    window.cancelAnimationFrame = vi.fn()
    try {
      const ctx = setup("")
      await pasteFromSystemClipboard(ctx.view, reader("x".repeat(262_145), "x"), ctx.options)
      expect(ctx.options.onConvertingChange).toHaveBeenNthCalledWith(1, true)
      expect(ctx.options.onConvertingChange).toHaveBeenLastCalledWith(false)
    } finally {
      window.requestAnimationFrame = origRaf
      window.cancelAnimationFrame = origCancel
    }
  })

  it("clears contextMenuTarget on docChanged so stale offsets are not restored on paste", () => {
    const ctx = setup("hello world", EditorSelection.single(0))
    vi.spyOn(ctx.view, "posAtCoords").mockReturnValue(10)
    ctx.view.contentDOM.dispatchEvent(new MouseEvent("contextmenu", { clientX: 50, clientY: 10, bubbles: true }))
    // Shrink the doc without emitting a separate selectionSet so offset 10 is now past EOF.
    ctx.view.dispatch({ changes: { from: 0, to: 11, insert: "hi" } })

    const paste = new Event("paste", { bubbles: true, cancelable: true }) as ClipboardEvent
    Object.defineProperty(paste, "clipboardData", {
      value: {
        getData: (type: string) => (type === "text/plain" ? "!" : ""),
        items: [],
        files: [],
      },
    })
    expect(() => ctx.view.contentDOM.dispatchEvent(paste)).not.toThrow()
  })

  it("localizes the save-before-inserting-image error on unsaved clipboard image paste", async () => {
    const ctx = setup("")
    ctx.setPath(null)
    const imageItem: ClipboardItem = {
      types: ["image/png"],
      presentationStyle: "unspecified",
      getType: vi.fn(async () => new Blob([new Uint8Array([1])], { type: "image/png" })),
    }
    const imageReader: SystemClipboardReader = {
      read: vi.fn(async () => [imageItem]),
      readText: vi.fn(async () => ""),
    }
    await pasteFromSystemClipboard(ctx.view, imageReader, ctx.options)
    expect(ctx.errors).toEqual([t("image.error.saveBeforeInsert")])
  })

  it("falls back to timeout cleanly in waitForNextFrame when requestAnimationFrame is unavailable", async () => {
    const ctx = setup("")
    const originalRaf = window.requestAnimationFrame
    const originalCancel = window.cancelAnimationFrame
    Object.defineProperty(window, "requestAnimationFrame", { value: undefined, configurable: true })
    Object.defineProperty(window, "cancelAnimationFrame", { value: undefined, configurable: true })
    try {
      const largeHtml = `<p>${"hello ".repeat(3_000)}</p>`
      const reader: SystemClipboardReader = {
        read: vi.fn(async () => [{
          types: ["text/html", "text/plain"],
          presentationStyle: "unspecified",
          getType: vi.fn(async (type: string) => new Blob([type === "text/html" ? largeHtml : "hello"], { type })),
        } as unknown as ClipboardItem]),
        readText: vi.fn(async () => "hello"),
      }
      await pasteFromSystemClipboard(ctx.view, reader, ctx.options)
      expect(ctx.errors).toEqual([])
      expect(ctx.view.state.doc.toString()).toContain("hello")
    } finally {
      Object.defineProperty(window, "requestAnimationFrame", { value: originalRaf, configurable: true })
      Object.defineProperty(window, "cancelAnimationFrame", { value: originalCancel, configurable: true })
    }
  })

  it("does not move editor selection when contextmenu fires inside a Mermaid widget", () => {
    const origUa = navigator.userAgent
    Object.defineProperty(window.navigator, "userAgent", {
      value: "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15",
      configurable: true,
    })
    try {
      const ctx = setup("first line\n\nsecond line", EditorSelection.single(20))
      const mermaidWrap = document.createElement("div")
      mermaidWrap.className = "omd-block omd-mermaid"
      const svgNode = document.createElement("div")
      mermaidWrap.appendChild(svgNode)
      ctx.view.contentDOM.appendChild(mermaidWrap)
      vi.spyOn(ctx.view, "posAtCoords").mockReturnValue(0)

      svgNode.dispatchEvent(new MouseEvent("contextmenu", { clientX: 40, clientY: 40, bubbles: true }))
      expect(ctx.view.state.selection.main.head).toBe(20)
      mermaidWrap.remove()
    } finally {
      Object.defineProperty(window.navigator, "userAgent", { value: origUa, configurable: true })
    }
  })
})
