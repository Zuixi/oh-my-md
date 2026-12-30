import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { EditorState } from "@codemirror/state"
import { EditorView } from "@codemirror/view"
import {
  handleImageDrop,
  insertImageFile,
  pasteImage,
  pickAndInsertImage,
  type ImagePasteOptions,
} from "../src/imagePaste"
import { pasteBookmarkExtension } from "../src/pasteBookmark"
import { runPasteJob } from "../src/pasteJob"
import { initLocale } from "../src/i18n"

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(res => {
    resolve = res
  })
  return { promise, resolve }
}

const cleanups: Array<() => void> = []

function makeView(options: { doc?: string; selection?: { anchor: number; head?: number }; readOnly?: boolean } = {}) {
  const parent = document.createElement("div")
  document.body.appendChild(parent)
  const doc = options.doc ?? "0123456789abcdef"
  const selection = options.selection ?? { anchor: 2, head: 4 }
  const view = new EditorView({
    state: EditorState.create({
      doc,
      selection,
      extensions: [
        pasteBookmarkExtension,
        options.readOnly ? EditorState.readOnly.of(true) : [],
      ],
    }),
    parent,
  })
  const posAtCoords = vi.fn(() => 0)
  view.posAtCoords = posAtCoords as typeof view.posAtCoords
  const dispatchSpy = vi.spyOn(view, "dispatch")
  cleanups.push(() => {
    view.destroy()
    parent.remove()
  })

  return {
    view,
    dispatch: dispatchSpy,
    posAtCoords,
    setSelection: (from: number, to: number) => {
      view.dispatch({ selection: { anchor: from, head: to } })
    },
    editRange: (from: number, to: number, insert: string) => {
      view.dispatch({ changes: { from, to, insert } })
    },
  }
}

type TestOverrides = Partial<ImagePasteOptions> & {
  writeImage?: (path: string, base64: string, documentPath: string) => Promise<void>
  batchId?: string | null
}

function makeOptions(overrides: TestOverrides = {}) {
  const writeImage = overrides.writeImage ?? vi.fn(async () => undefined)
  const commit = vi.fn(async () => undefined)
  const discard = vi.fn(async () => undefined)
  const assetStore = overrides.assetStore ?? {
    write: vi.fn(async (documentPath: string, assets: readonly { key: string; mime: string; base64: string }[]) => {
      const asset = assets[0]
      const extension = asset.mime === "image/jpeg" ? "jpg" : asset.mime.split("/")[1]
      const relativePath = `assets/pasted-${asset.key}.${extension}`
      const directory = documentPath.replace(/\\/g, "/").replace(/[^/]+$/, "")
      await writeImage(`${directory}${relativePath}`, asset.base64, documentPath)
      return {
        batchId: overrides.batchId ?? null,
        items: [{ key: asset.key, relativePath }],
        failures: [],
      }
    }),
    commit,
    discard,
  }
  const { writeImage: _writeImage, batchId: _batchId, ...rest } = overrides
  return {
    getTabId: () => 1,
    getDocPath: () => "/notes/doc.md",
    getDocumentId: () => 7,
    onError: vi.fn(),
    readFile: vi.fn(async () => "base64"),
    assetStore,
    ...rest,
    writeImage,
    commit,
    discard,
  }
}

function makeDropEvent(
  files: File[],
  overrides: Partial<{ clientX: number; clientY: number; target: EventTarget | null }> = {},
) {
  const preventDefault = vi.fn()
  const event = {
    clientX: overrides.clientX ?? 30,
    clientY: overrides.clientY ?? 12,
    target: overrides.target ?? null,
    dataTransfer: { files },
    preventDefault,
  } as unknown as DragEvent
  return { event, preventDefault }
}

describe("image paste pipeline", () => {
  beforeEach(() => {
    initLocale("en")
    vi.spyOn(crypto, "randomUUID").mockReturnValue("uuid" as ReturnType<typeof crypto.randomUUID>)
  })

  afterEach(() => {
    for (const cleanup of cleanups.splice(0)) cleanup()
    initLocale("en")
    vi.restoreAllMocks()
  })

  it("writes the image before inserting Markdown at the captured selection", async () => {
    const { view, dispatch } = makeView()
    const order: string[] = []
    const origDispatch = EditorView.prototype.dispatch.bind(view)
    dispatch.mockImplementation((...args) => {
      if (args[0] && typeof args[0] === "object" && "changes" in args[0]) order.push("dispatch")
      return origDispatch(...(args as Parameters<typeof origDispatch>))
    })
    const options = makeOptions({
      writeImage: vi.fn(async () => {
        order.push("write")
      }),
    })

    await pasteImage(new File(["png"], "clip.png", { type: "image/png" }), view, options)

    expect(options.writeImage).toHaveBeenCalledWith(
      "/notes/assets/pasted-uuid.png",
      "base64",
      "/notes/doc.md",
    )
    expect(view.state.doc.toString()).toBe("01![](assets/pasted-uuid.png)456789abcdef")
    expect(view.state.selection.main.anchor).toBe(29)
    expect(order).toEqual(["write", "dispatch"])
  })

  it.each([
    ["image/png", "png"],
    ["image/jpeg", "jpg"],
    ["image/webp", "webp"],
  ])("maps %s to a safe %s extension", async (mime, extension) => {
    const { view } = makeView()
    const options = makeOptions()

    await pasteImage(new File(["image"], "ignored.bin", { type: mime }), view, options)

    expect(options.writeImage).toHaveBeenCalledWith(
      `/notes/assets/pasted-uuid.${extension}`,
      "base64",
      "/notes/doc.md",
    )
  })

  it("does not paste when the document has no saved path", async () => {
    const { view } = makeView()
    const options = makeOptions({ getDocPath: () => null })

    await pasteImage(new File(["png"], "clip.png", { type: "image/png" }), view, options)

    expect(options.onError).toHaveBeenCalledWith("Save the file before inserting an image")
    expect(options.readFile).not.toHaveBeenCalled()
    expect(options.writeImage).not.toHaveBeenCalled()
    expect(view.state.doc.toString()).toBe("0123456789abcdef")
  })

  it("writes dropped images and inserts Markdown at the drop position", async () => {
    const { view, posAtCoords } = makeView()
    posAtCoords.mockReturnValue(9)
    const options = makeOptions()
    const { event, preventDefault } = makeDropEvent([new File(["png"], "drop.png", { type: "image/png" })])

    const handled = handleImageDrop(event, view, options)

    expect(handled).toBe(true)
    expect(preventDefault).toHaveBeenCalledOnce()
    await vi.waitFor(() => {
      expect(options.writeImage).toHaveBeenCalledWith(
        "/notes/assets/pasted-uuid.png",
        "base64",
        "/notes/doc.md",
      )
      expect(view.state.doc.toString()).toBe("012345678![](assets/pasted-uuid.png)9abcdef")
      expect(view.state.selection.main.anchor).toBe(36)
    })
  })

  it("inserts two consecutive image drops in order using pasteBookmark ranges", async () => {
    let seq = 0
    vi.spyOn(crypto, "randomUUID").mockImplementation(() => `img-${++seq}` as ReturnType<typeof crypto.randomUUID>)
    const { view, posAtCoords } = makeView()
    posAtCoords.mockReturnValue(9)
    const firstWrite = deferred<void>()
    const writeImage = vi.fn<(p: string, b: string, d: string) => Promise<void>>()
      .mockReturnValueOnce(firstWrite.promise)
      .mockResolvedValueOnce()
    const options = makeOptions({ writeImage })

    const drop1 = makeDropEvent([new File(["a"], "one.png", { type: "image/png" })])
    const drop2 = makeDropEvent([new File(["b"], "two.png", { type: "image/png" })])
    expect(handleImageDrop(drop1.event, view, options)).toBe(true)
    expect(handleImageDrop(drop2.event, view, options)).toBe(true)

    await vi.waitFor(() => expect(writeImage).toHaveBeenCalledTimes(1))
    firstWrite.resolve()

    await vi.waitFor(() => {
      expect(writeImage).toHaveBeenCalledTimes(2)
      expect(view.state.doc.toString()).toBe(
        "012345678![](assets/pasted-img-1.png)![](assets/pasted-img-2.png)9abcdef",
      )
    })
    expect(options.onError).not.toHaveBeenCalled()
  })

  it("ignores image drops targeting a nested .cm-editor without preventing the event", () => {
    const { view } = makeView()
    const nested = document.createElement("div")
    nested.className = "cm-editor"
    const nestedContent = document.createElement("div")
    nested.appendChild(nestedContent)
    view.dom.appendChild(nested)

    const options = makeOptions()
    const { event, preventDefault } = makeDropEvent(
      [new File(["png"], "drop.png", { type: "image/png" })],
      { target: nestedContent },
    )

    expect(handleImageDrop(event, view, options)).toBe(false)
    expect(preventDefault).not.toHaveBeenCalled()
    expect(options.readFile).not.toHaveBeenCalled()
    expect(options.writeImage).not.toHaveBeenCalled()
  })

  it("ignores non-image and unsupported image drops without preventing the event", () => {
    const { view } = makeView()
    const options = makeOptions()

    for (const file of [
      new File(["text"], "notes.txt", { type: "text/plain" }),
      new File(["gif"], "clip.gif", { type: "image/gif" }),
    ]) {
      const { event, preventDefault } = makeDropEvent([file])
      expect(handleImageDrop(event, view, options)).toBe(false)
      expect(preventDefault).not.toHaveBeenCalled()
    }
    expect(options.readFile).not.toHaveBeenCalled()
    expect(options.writeImage).not.toHaveBeenCalled()
  })

  it("does not open the picker for an untitled document", async () => {
    const { view } = makeView()
    const options = makeOptions({ getDocPath: () => null })
    const pick = vi.fn(async () => new File(["png"], "picked.png", { type: "image/png" }))

    await pickAndInsertImage(view, options, pick)

    expect(pick).not.toHaveBeenCalled()
    expect(options.onError).toHaveBeenCalledWith("Save the file before inserting an image")
  })

  it("picks an image file and inserts it at the current selection", async () => {
    const { view } = makeView()
    const options = makeOptions()
    const pick = vi.fn(async () => new File(["png"], "picked.png", { type: "image/png" }))

    await pickAndInsertImage(view, options, pick)

    expect(pick).toHaveBeenCalledOnce()
    expect(view.state.doc.toString()).toBe("01![](assets/pasted-uuid.png)456789abcdef")
    expect(view.state.selection.main.anchor).toBe(29)
  })

  it("keeps pick() outside the view paste queue so an open file picker never blocks concurrent pastes", async () => {
    const { view } = makeView({ selection: { anchor: 0, head: 0 } })
    const options = makeOptions()
    const picker = deferred<File | null>()
    const pickRun = pickAndInsertImage(view, options, () => picker.promise)

    let concurrentCompleted = false
    await runPasteJob(
      view,
      {
        getTabId: options.getTabId,
        getDocumentId: options.getDocumentId,
        getDocPath: options.getDocPath,
        onError: options.onError,
      },
      async () => "pasted",
      async (text, currentTarget) => {
        const target = currentTarget()
        expect(target.kind).toBe("active")
        if (target.kind === "active") {
          view.dispatch({ changes: { from: target.ranges[0].from, to: target.ranges[0].to, insert: text } })
        }
        concurrentCompleted = true
      },
    )

    expect(concurrentCompleted).toBe(true)
    expect(view.state.doc.toString().startsWith("pasted")).toBe(true)
    picker.resolve(null)
    await pickRun
  })

  it("aborts picking if the document changes while the picker is open", async () => {
    const { view, editRange } = makeView()
    const options = makeOptions()
    const pick = vi.fn(async () => {
      editRange(0, 1, "X")
      return new File(["png"], "picked.png", { type: "image/png" })
    })

    await pickAndInsertImage(view, options, pick)

    expect(options.onError).toHaveBeenCalledWith(
      "Document changed before the image could be inserted",
    )
    expect(options.writeImage).not.toHaveBeenCalled()
  })

  it("rejects unsupported MIME types and oversized images before reading or writing", async () => {
    const { view } = makeView()
    const options = makeOptions()

    await pasteImage(new File(["gif"], "clip.gif", { type: "image/gif" }), view, options)
    expect(options.onError).toHaveBeenLastCalledWith("Unsupported image type: image/gif")

    await pasteImage(new File(["svg"], "clip.svg", { type: "image/svg+xml" }), view, options)
    expect(options.onError).toHaveBeenLastCalledWith("Unsupported image type: image/svg+xml")

    const oversized = new File([new Uint8Array(10 * 1024 * 1024 + 1)], "large.png", { type: "image/png" })
    await pasteImage(oversized, view, options)
    expect(options.onError).toHaveBeenLastCalledWith("Image is too large (maximum 10 MiB)")

    expect(options.readFile).not.toHaveBeenCalled()
    expect(options.writeImage).not.toHaveBeenCalled()
  })

  it("uses the clipboard MIME when File.type is empty", async () => {
    const { view } = makeView()
    const options = makeOptions()

    await pasteImage(new File(["png"], "clipboard-image", { type: "" }), view, options, "image/png")

    expect(options.writeImage).toHaveBeenCalledWith("/notes/assets/pasted-uuid.png", "base64", "/notes/doc.md")
  })

  it("reports read and write failures without mutating the document", async () => {
    const { view } = makeView()
    const readFail = makeOptions({
      readFile: vi.fn(async () => { throw new Error("reader failed") }),
    })
    await pasteImage(new File(["png"], "clip.png", { type: "image/png" }), view, readFail)
    expect(readFail.onError).toHaveBeenCalledWith("Image insert failed: reader failed")

    const writeFail = makeOptions({
      writeImage: vi.fn(async () => { throw new Error("disk full") }),
    })
    await pasteImage(new File(["png"], "clip.png", { type: "image/png" }), view, writeFail)
    expect(writeFail.onError).toHaveBeenCalledWith("Image insert failed: disk full")
    expect(view.state.doc.toString()).toBe("0123456789abcdef")
  })

  it("uses the captured selection if only the cursor moves during the write", async () => {
    const { view, setSelection } = makeView()
    const write = deferred<void>()
    const options = makeOptions({ writeImage: vi.fn(() => write.promise) })

    const paste = pasteImage(new File(["png"], "clip.png", { type: "image/png" }), view, options)
    await vi.waitFor(() => expect(options.writeImage).toHaveBeenCalledOnce())
    setSelection(9, 9)
    write.resolve()
    await paste

    expect(view.state.doc.toString()).toBe("01![](assets/pasted-uuid.png)456789abcdef")
  })

  it("discards batchId and reports localized error when target is cancelled mid-flight", async () => {
    const { view, editRange } = makeView({ selection: { anchor: 2, head: 4 } })
    const write = deferred<void>()
    let path = "/notes/doc.md"
    const options = makeOptions({
      getDocPath: () => path,
      writeImage: vi.fn(() => write.promise),
      batchId: "batch-42",
    })

    const paste = pasteImage(new File(["png"], "clip.png", { type: "image/png" }), view, options)
    await vi.waitFor(() => expect(options.writeImage).toHaveBeenCalledOnce())
    path = "/notes/other.md"
    write.resolve()
    await paste

    expect(options.discard).toHaveBeenCalledWith("batch-42")
    expect(options.commit).not.toHaveBeenCalled()
    expect(options.onError).toHaveBeenCalledWith(
      "Document changed after the image was saved; reference was not inserted",
    )
    expect(view.state.doc.toString()).toBe("0123456789abcdef")

    // Also cancels when an overlapping edit invalidates a non-empty selection bookmark.
    path = "/notes/doc.md"
    const write2 = deferred<void>()
    const options2 = makeOptions({
      getDocPath: () => path,
      writeImage: vi.fn(() => write2.promise),
      batchId: "batch-43",
    })
    const paste2 = pasteImage(new File(["png"], "clip2.png", { type: "image/png" }), view, options2)
    await vi.waitFor(() => expect(options2.writeImage).toHaveBeenCalledOnce())
    editRange(2, 4, "ZZ")
    write2.resolve()
    await paste2

    expect(options2.discard).toHaveBeenCalledWith("batch-43")
    expect(options2.onError).toHaveBeenCalledWith(
      "Document changed after the image was saved; reference was not inserted",
    )
    expect(view.state.doc.toString()).toBe("01ZZ456789abcdef")
  })

  it("serializes concurrent pastes on a non-empty selection and rejects the invalidated second paste before writing", async () => {
    const { view } = makeView({ selection: { anchor: 2, head: 4 } })
    const firstWrite = deferred<void>()
    const writeImage = vi.fn<(p: string, b: string, d: string) => Promise<void>>()
      .mockReturnValueOnce(firstWrite.promise)
      .mockResolvedValueOnce()
    const options = makeOptions({ writeImage })

    const first = pasteImage(new File(["png"], "first.png", { type: "image/png" }), view, options)
    const second = pasteImage(new File(["png"], "second.png", { type: "image/png" }), view, options)
    await vi.waitFor(() => expect(writeImage).toHaveBeenCalledOnce())
    firstWrite.resolve()
    await Promise.all([first, second])

    expect(writeImage).toHaveBeenCalledOnce()
    expect(options.onError).toHaveBeenCalledWith(
      "Document changed before the image could be inserted",
    )
  })

  it("blocks image paste, drop, and picker on a read-only view silently without calling onError", async () => {
    const { view, posAtCoords } = makeView({ readOnly: true })
    posAtCoords.mockReturnValue(9)
    const options = makeOptions()

    await pasteImage(new File(["png"], "clip.png", { type: "image/png" }), view, options)
    const pick = vi.fn(async () => new File(["png"], "picked.png", { type: "image/png" }))
    await pickAndInsertImage(view, options, pick)
    const { event, preventDefault } = makeDropEvent([new File(["png"], "drop.png", { type: "image/png" })])
    expect(handleImageDrop(event, view, options)).toBe(true)
    expect(preventDefault).toHaveBeenCalledOnce()
    await new Promise(resolve => setTimeout(resolve, 0))

    expect(pick).not.toHaveBeenCalled()
    expect(options.onError).not.toHaveBeenCalled()
    expect(options.readFile).not.toHaveBeenCalled()
    expect(options.writeImage).not.toHaveBeenCalled()
    expect(view.state.doc.toString()).toBe("0123456789abcdef")
  })

  it("emits localized Chinese error messages when locale is zh", async () => {
    await initLocale("zh")
    const { view } = makeView()
    const untitled = makeOptions({ getDocPath: () => null })
    await insertImageFile(new File(["png"], "clip.png", { type: "image/png" }), view, untitled, "image/png")
    expect(untitled.onError).toHaveBeenCalledWith("请先保存文件再插入图片")

    const options = makeOptions()
    await pasteImage(new File(["gif"], "clip.gif", { type: "image/gif" }), view, options)
    expect(options.onError).toHaveBeenLastCalledWith("不支持的图片类型：image/gif")

    const oversized = new File([new Uint8Array(10 * 1024 * 1024 + 1)], "large.png", { type: "image/png" })
    await pasteImage(oversized, view, options)
    expect(options.onError).toHaveBeenLastCalledWith("图片过大（最大 10 MiB）")
  })
})
