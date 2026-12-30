import { fireEvent, render, screen } from "@testing-library/react"
import type { EditorView } from "@codemirror/view"
import { afterEach, describe, expect, it, vi } from "vitest"
import { setImageAlignDefault } from "@omd/engine"
import { liveDecorationCollectStats } from "../../../packages/engine/src/decorations/build"
import { loadInitialSettings } from "../src/appSessionInit"
import { createDocumentScaleRegistry } from "../src/documentScaleRegistry"
import {
  applyEditorSettings,
  createEditor,
  setEditorImageAlign,
} from "../src/Editor"
import { initLocale } from "../src/i18n"
import {
  DEFAULT_SETTINGS,
  parseSettings,
  sanitizeSettings,
  type ImageAlignDefault,
  type UserSettings,
} from "../src/settings"
import { SettingsModal } from "../src/SettingsModal"
import { createWorkspace } from "../src/workspace"
import type { DesktopServices } from "../src/desktopServices"

const viewsToDestroy: EditorView[] = []

afterEach(() => {
  initLocale("en")
  for (const view of viewsToDestroy.splice(0)) {
    view.dom.parentElement?.remove()
    view.destroy()
  }
})

function mountEditor(doc: string, imageAlign?: ImageAlignDefault): EditorView {
  const host = document.createElement("div")
  document.body.appendChild(host)
  const view = createEditor(host, {
    doc,
    tabId: 1,
    documentId: 1,
    getDocPath: () => "/tmp/doc.md",
    getDocumentId: () => 1,
    onDocumentUpdate: () => {},
    onError: () => {},
    imageAlign,
  })
  viewsToDestroy.push(view)
  return view
}

describe("imageAlign settings", () => {
  it("defaults to left, accepts center, and rejects invalid values", () => {
    expect(DEFAULT_SETTINGS.imageAlign).toBe("left")
    expect(sanitizeSettings(undefined).imageAlign).toBe("left")
    expect(sanitizeSettings({}).imageAlign).toBe("left")
    expect(sanitizeSettings({ imageAlign: "left" }).imageAlign).toBe("left")
    expect(sanitizeSettings({ imageAlign: "center" }).imageAlign).toBe("center")
    for (const invalid of ["right", "auto", "", 0, true, null]) {
      expect(sanitizeSettings({ imageAlign: invalid as never }).imageAlign).toBe("left")
    }
    expect(parseSettings(JSON.stringify({ theme: "dark" })).imageAlign).toBe("left")
    expect(parseSettings(JSON.stringify({ imageAlign: "center" })).imageAlign).toBe("center")
  })
})

describe("SettingsModal standalone image alignment", () => {
  it("renders Left/Center segmented control under Editor and saves changes", () => {
    const onSave = vi.fn()
    render(
      <SettingsModal
        isOpen={true}
        settings={DEFAULT_SETTINGS}
        onSave={onSave}
        onClose={vi.fn()}
      />,
    )
    fireEvent.click(screen.getByRole("tab", { name: "Editor" }))

    expect(screen.getByRole("radiogroup", { name: "Standalone image alignment" })).toBeTruthy()
    expect(screen.getByRole("radio", { name: "Left" }).getAttribute("aria-checked")).toBe("true")
    expect(screen.getByRole("radio", { name: "Center" }).getAttribute("aria-checked")).toBe("false")

    fireEvent.click(screen.getByRole("radio", { name: "Center" }))
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ imageAlign: "center" }))
  })

  it("renders localized labels in Chinese", async () => {
    await initLocale("zh")
    render(
      <SettingsModal
        isOpen={true}
        settings={DEFAULT_SETTINGS}
        onSave={vi.fn()}
        onClose={vi.fn()}
      />,
    )
    fireEvent.click(screen.getByRole("tab", { name: "编辑器" }))
    expect(screen.getByRole("radiogroup", { name: "独立行图片默认对齐" })).toBeTruthy()
    expect(screen.getByRole("radio", { name: "左对齐" })).toBeTruthy()
    expect(screen.getByRole("radio", { name: "居中" })).toBeTruthy()
  })
})

describe("live editor imageAlign reconfiguration", () => {
  it("updates quoted, caret-revealed, and HTML block images in place without reseeding", () => {
    const proseView = mountEditor("# Heading\n\nPlain prose paragraph.")
    liveDecorationCollectStats.reset()
    setEditorImageAlign(proseView, "center")
    expect(liveDecorationCollectStats.calls).toBe(0)

    const doc = [
      "Intro paragraph",
      "",
      "> ![quoted](q.png)",
      "",
      "![caret](c.png)",
      "",
      '<img src="b.png">',
    ].join("\n")
    const view = mountEditor(doc, "left")
    const caretOffset = doc.indexOf("![caret](c.png)") + 2
    view.dispatch({ selection: { anchor: caretOffset } })

    expect(view.dom.querySelectorAll(".omd-image-line--center").length).toBe(0)

    applyEditorSettings(view, { imageAlign: "center" })
    expect(view.dom.querySelectorAll(".omd-image-line--center").length).toBe(3)

    const dispatchSpy = vi.spyOn(view, "dispatch")
    setEditorImageAlign(view, "center")
    expect(dispatchSpy).not.toHaveBeenCalled()

    setImageAlignDefault(view, "left")
    expect(view.dom.querySelectorAll(".omd-image-line--center").length).toBe(0)
    dispatchSpy.mockClear()

    setEditorImageAlign(view, "left")
    expect(dispatchSpy).not.toHaveBeenCalled()

    setEditorImageAlign(view, "center")
    expect(dispatchSpy).toHaveBeenCalledTimes(1)
    expect(view.dom.querySelectorAll(".omd-image-line--center").length).toBe(3)
    dispatchSpy.mockRestore()

    applyEditorSettings(view, { imageAlign: "left" })
    expect(view.dom.querySelectorAll(".omd-image-line--center").length).toBe(0)
  })

  it("pushes saved imageAlign from loadInitialSettings into applyEditorSettings", async () => {
    const saved: UserSettings = {
      ...DEFAULT_SETTINGS,
      imageAlign: "center",
    }
    const applySettings = vi.fn()
    await loadInitialSettings({
      services: {
        getSettings: vi.fn(async () => saved),
        reportError: vi.fn(),
      } as unknown as DesktopServices,
      documentScaleRegistry: createDocumentScaleRegistry({ safeModeLines: 50_000, safeModeBytes: 8_000_000 }),
      isMounted: () => true,
      applySpellcheck: vi.fn(),
      applyAutoPair: vi.fn(),
      applyEditorSettings: applySettings,
      getSettingsState: () => DEFAULT_SETTINGS,
      commitSettings: vi.fn(),
      commitTheme: vi.fn(),
      getWorkspace: () => createWorkspace(),
      commitWorkspace: vi.fn(),
      getContents: () => "",
      setContents: vi.fn(),
      resetTabDocument: () => true,
      ensureDraftTarget: async () => undefined,
      adoptRecovery: () => null,
      syncDoc: vi.fn(),
    })

    expect(applySettings).toHaveBeenCalledWith({ imageAlign: "center" })
  })
})
