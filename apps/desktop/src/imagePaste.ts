import { EditorView } from "@codemirror/view"
import { pasteTextIntoActiveTableCell } from "@omd/engine"
import { MAX_IMAGE_BYTES } from "./constants"
import { t } from "./i18n"
import {
  fileToPasteAsset,
  nativePasteAssetStore,
  type PasteAssetStore,
} from "./pasteAssets"
import { runPasteJob, type PasteJobOptions } from "./pasteJob"

const ACCEPTED_IMAGE_MIMES = ["image/png", "image/jpeg", "image/webp"] as const
const EXTENSION_BY_MIME: Readonly<Record<string, string>> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
}
const BYTES_PER_MIB = 1024 * 1024

export interface ImagePasteOptions {
  getTabId?: () => number
  getDocPath: () => string | null
  getDocumentId: () => number
  onError: (message: string) => void
  readFile?: (file: File) => Promise<string>
  assetStore?: PasteAssetStore
}

function defaultPickImage(): Promise<File | null> {
  return new Promise(resolve => {
    const input = document.createElement("input")
    input.type = "file"
    input.accept = ACCEPTED_IMAGE_MIMES.join(",")
    input.hidden = true
    let settled = false

    const cleanup = () => {
      input.removeEventListener("change", handleChange)
      input.removeEventListener("cancel", handleCancel)
      window.removeEventListener("focus", handleWindowFocus)
      input.remove()
    }

    const finish = (file: File | null) => {
      if (settled) return
      settled = true
      cleanup()
      resolve(file)
    }

    const handleChange = () => finish(input.files?.[0] ?? null)
    const handleCancel = () => finish(null)
    const handleWindowFocus = () => {
      window.setTimeout(() => finish(input.files?.[0] ?? null), 0)
    }

    input.addEventListener("change", handleChange, { once: true })
    input.addEventListener("cancel", handleCancel, { once: true })
    window.addEventListener("focus", handleWindowFocus, { once: true })
    ;(document.body ?? document.documentElement).append(input)
    input.click()
  })
}

function droppedImageFile(event: DragEvent): File | null {
  const files = Array.from(event.dataTransfer?.files ?? [])
  return files.find(file => file.type in EXTENSION_BY_MIME) ?? null
}

function isNestedEditorEvent(event: Event, view: EditorView): boolean {
  if (!(event.target instanceof Element) || !view.dom) return false
  return event.target.closest(".cm-editor") !== view.dom
}

export function imagePasteHandler(options: ImagePasteOptions) {
  return [
    EditorView.domEventHandlers({
      drop(event, view) {
        return handleImageDrop(event, view, options)
      },
    }),
  ]
}

export function handleImageDrop(
  event: DragEvent,
  view: EditorView,
  options: ImagePasteOptions,
): boolean {
  if (isNestedEditorEvent(event, view)) return false
  const file = droppedImageFile(event)
  if (!file) return false

  event.preventDefault()
  // Block built-in drop handling on read-only views silently without writing assets or alerting.
  if (view.state.readOnly) return true
  const pos = view.posAtCoords({ x: event.clientX, y: event.clientY })
  const range = pos === null ? undefined : { from: pos, to: pos }
  void insertImageFile(file, view, options, file.type, range, "input.drop")
  return true
}

export async function insertImageFile(
  file: File,
  view: EditorView,
  options: ImagePasteOptions,
  mime: string,
  range?: { from: number; to: number },
  userEvent: "input.paste" | "input.drop" = "input.paste",
): Promise<void> {
  // Pre-flight readOnly stays silent; drop/command paths must neither read files nor write assets.
  if (view.state.readOnly) return
  const docPath = options.getDocPath()
  if (!docPath) {
    options.onError(t("image.error.saveBeforeInsert"))
    return
  }

  const extension = EXTENSION_BY_MIME[mime]
  if (!extension) {
    options.onError(t("image.error.unsupportedType", { mime: mime || t("image.error.unknownType") }))
    return
  }
  if (file.size > MAX_IMAGE_BYTES) {
    const maxMib = String(Math.round(MAX_IMAGE_BYTES / BYTES_PER_MIB))
    options.onError(t("image.error.tooLarge", { maxMib }))
    return
  }

  const jobOptions: PasteJobOptions = {
    getTabId: options.getTabId ?? (() => 0),
    getDocumentId: options.getDocumentId,
    getDocPath: options.getDocPath,
    onError: detail => options.onError(t("image.error.insertFailed", { detail })),
  }

  const startedInTableCell =
    userEvent === "input.paste" && !range && pasteTextIntoActiveTableCell(view, "")

  await runPasteJob(
    view,
    jobOptions,
    () => (options.readFile ?? fileToBase64)(file),
    async (base64, currentTarget) => {
      const beforeWrite = currentTarget()
      if (
        beforeWrite.kind !== "active"
        || !beforeWrite.documentPath
        || (startedInTableCell && !pasteTextIntoActiveTableCell(view, ""))
      ) {
        options.onError(t("image.error.documentChangedBeforeInsert"))
        return
      }

      const store = options.assetStore ?? nativePasteAssetStore
      const batch = await store.write(beforeWrite.documentPath, [{
        key: crypto.randomUUID(),
        mime,
        base64,
      }])
      const batchId = batch.batchId
      const result = batch.items[0]
      if (!result) {
        if (batchId) await store.discard(batchId).catch(() => undefined)
        const failure = batch.failures[0]?.kind ?? "invalidData"
        options.onError(t("image.error.insertFailed", { detail: failure }))
        return
      }

      const afterWrite = currentTarget()
      const targetRange = afterWrite.kind === "active" ? afterWrite.ranges[0] : undefined
      if (afterWrite.kind !== "active" || !targetRange) {
        if (batchId) await store.discard(batchId)
        options.onError(t("image.error.documentChangedAfterSave"))
        return
      }

      const markdown = `![](${result.relativePath})`
      if (startedInTableCell) {
        if (!pasteTextIntoActiveTableCell(view, markdown)) {
          if (batchId) await store.discard(batchId)
          options.onError(t("image.error.documentChangedAfterSave"))
          return
        }
      } else {
        view.dispatch({
          changes: {
            from: targetRange.from,
            to: targetRange.to,
            insert: markdown,
          },
          selection: { anchor: targetRange.from + markdown.length },
          userEvent,
          scrollIntoView: true,
        })
      }
      if (batchId) {
        try {
          await store.commit(batchId)
        } catch (error) {
          const detail = error instanceof Error ? error.message : String(error)
          options.onError(t("image.error.commitMetadataFailed", { detail }))
        }
      }
    },
    range ? { ranges: [range] } : undefined,
  )
}

export function pasteImage(
  file: File,
  view: EditorView,
  options: ImagePasteOptions,
  clipboardMime = file.type,
): Promise<void> {
  return insertImageFile(file, view, options, file.type || clipboardMime)
}

export async function pickAndInsertImage(
  view: EditorView,
  options: ImagePasteOptions,
  pick: () => Promise<File | null> = defaultPickImage,
): Promise<void> {
  if (view.state.readOnly) return
  const docPath = options.getDocPath()
  if (!docPath) {
    options.onError(t("image.error.saveBeforeInsert"))
    return
  }
  const tabId = options.getTabId?.() ?? 0
  const documentId = options.getDocumentId()
  const document = view.state.doc
  const selection = view.state.selection.main
  // Keep `await pick()` outside `runPasteJob` so an open OS file picker never stalls
  // concurrent clipboard pastes or drops queued on `view`.
  const file = await pick()
  if (!file) return
  if (
    (options.getTabId?.() ?? 0) !== tabId ||
    options.getDocPath() !== docPath ||
    options.getDocumentId() !== documentId ||
    view.state.doc !== document
  ) {
    options.onError(t("image.error.documentChangedBeforeInsert"))
    return
  }
  await insertImageFile(file, view, options, file.type, {
    from: selection.from,
    to: selection.to,
  })
}

async function fileToBase64(file: File): Promise<string> {
  return (await fileToPasteAsset(file, "image")).base64
}
