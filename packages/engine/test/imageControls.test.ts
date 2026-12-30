import { history, undo } from "@codemirror/commands"
import { EditorState, type Extension } from "@codemirror/state"
import { EditorView } from "@codemirror/view"
import { describe, expect, it } from "vitest"
import {
  drainPendingLiveBuild,
  liveDecorationCollectStats,
  livePreviewField,
} from "../src/decorations/build"
import {
  editorExtensions,
  setImageAlignDefault,
  type EngineOptions,
  type MediaInspectTarget,
} from "../src/index"

interface MountedEditor {
  readonly view: EditorView
  readonly errors: unknown[]
  readonly cleanup: () => void
}

function mountEditor(
  doc: string,
  options: {
    readonly cursor?: number
    readonly readOnly?: boolean
    readonly engine?: EngineOptions
    readonly extra?: Extension[]
  } = {},
): MountedEditor {
  const parent = document.createElement("div")
  document.body.appendChild(parent)
  const errors: unknown[] = []
  const view = new EditorView({
    state: EditorState.create({
      doc,
      selection: { anchor: options.cursor ?? doc.length },
      extensions: [
        EditorView.exceptionSink.of(error => errors.push(error)),
        options.readOnly ? EditorState.readOnly.of(true) : [],
        ...(options.extra ?? []),
        editorExtensions(options.engine),
      ],
    }),
    parent,
  })
  drainPendingLiveBuild(view)
  return {
    view,
    errors,
    cleanup: () => {
      view.destroy()
      parent.remove()
    },
  }
}

function makeRect(width: number, height = 200, left = 40, top = 20): DOMRect {
  return {
    x: left,
    y: top,
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
    toJSON: () => ({}),
  } as DOMRect
}

function mockBox(el: Element, width: number, height = 200, left = 40, top = 20): void {
  Object.defineProperty(el, "getBoundingClientRect", {
    configurable: true,
    value: () => makeRect(width, height, left, top),
  })
}

function hoverImage(img: HTMLImageElement): void {
  img.dispatchEvent(new MouseEvent("mouseover", { bubbles: true, cancelable: true }))
  img.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, cancelable: true }))
}

function openImageMenu(img: HTMLImageElement, clientX = 120, clientY = 80): MouseEvent {
  const event = new MouseEvent("contextmenu", {
    bubbles: true,
    cancelable: true,
    clientX,
    clientY,
  })
  img.dispatchEvent(event)
  return event
}

function dispatchPointer(
  target: EventTarget,
  type: "pointerdown" | "pointermove" | "pointerup" | "pointercancel",
  init: {
    readonly clientX?: number
    readonly button?: number
    readonly shiftKey?: boolean
    readonly pointerId?: number
  } = {},
): void {
  const pointerId = init.pointerId ?? 1
  const event = typeof PointerEvent === "function"
    ? new PointerEvent(type, {
        bubbles: true,
        cancelable: true,
        button: init.button ?? 0,
        clientX: init.clientX ?? 0,
        shiftKey: init.shiftKey ?? false,
        pointerId,
      })
    : new MouseEvent(type, {
        bubbles: true,
        cancelable: true,
        button: init.button ?? 0,
        clientX: init.clientX ?? 0,
        shiftKey: init.shiftKey ?? false,
      })
  if ((event as PointerEvent).pointerId !== pointerId) {
    Object.defineProperty(event, "pointerId", { value: pointerId })
  }
  target.dispatchEvent(event)
}

function nextFrame(): Promise<void> {
  return new Promise(resolve => {
    requestAnimationFrame(() => resolve())
  })
}

function queryHandles(view: EditorView) {
  const overlay = view.scrollDOM.querySelector<HTMLElement>(".omd-image-overlay")
  const left = overlay?.querySelector<HTMLElement>('[data-omd-resize="left"]') ?? null
  const right = overlay?.querySelector<HTMLElement>('[data-omd-resize="right"]') ?? null
  const badge = overlay?.querySelector<HTMLElement>(".omd-image-size-badge") ?? null
  return { overlay, left, right, badge }
}

function setupDragSurface(
  view: EditorView,
  img: HTMLImageElement,
  imgWidth: number,
  lineWidth: number,
): void {
  mockBox(view.scrollDOM, lineWidth + 80, 600, 0, 0)
  mockBox(view.contentDOM, lineWidth, 600, 40, 0)
  const container = img.closest<HTMLElement>(".omd-block-body, .cm-line")
  if (container) mockBox(container, lineWidth, 240, 40, 20)
  mockBox(img, imgWidth, 200, 40, 20)
}

describe("imageControls — free-edge handle visibility", () => {
  it("shows right handle on left/inline, left handle on right, and both handles on center", () => {
    const doc = [
      "![left](a.png)",
      "",
      "prose ![inline](b.png)",
      "",
      "![right|right](c.png)",
      "",
      "![center|center](d.png)",
      "",
      "tail",
    ].join("\n")
    const { view, errors, cleanup } = mountEditor(doc, {
      engine: { imageAlignDefault: "center" },
    })
    try {
      const imgs = [...view.dom.querySelectorAll<HTMLImageElement>("img.omd-image")]
      expect(imgs).toHaveLength(4)

      hoverImage(imgs[0]!)
      let h = queryHandles(view)
      expect(h.overlay?.hidden).toBe(false)
      expect(h.left?.hidden).toBe(false)
      expect(h.right?.hidden).toBe(false)

      hoverImage(imgs[1]!)
      h = queryHandles(view)
      expect(h.left?.hidden).toBe(true)
      expect(h.right?.hidden).toBe(false)

      hoverImage(imgs[2]!)
      h = queryHandles(view)
      expect(h.left?.hidden).toBe(false)
      expect(h.right?.hidden).toBe(true)

      hoverImage(imgs[3]!)
      h = queryHandles(view)
      expect(h.left?.hidden).toBe(false)
      expect(h.right?.hidden).toBe(false)

      view.scrollDOM.dispatchEvent(new MouseEvent("mouseleave"))
      expect(queryHandles(view).overlay?.hidden).toBe(true)
      expect(errors).toEqual([])
    } finally {
      cleanup()
    }
  })

  it("shows only right handle on default left-aligned paragraph image", () => {
    const { view, errors, cleanup } = mountEditor("![pic](a.png)\n\ntail")
    try {
      const img = view.dom.querySelector<HTMLImageElement>("img.omd-image")!
      hoverImage(img)
      const h = queryHandles(view)
      expect(h.overlay?.hidden).toBe(false)
      expect(h.left?.hidden).toBe(true)
      expect(h.right?.hidden).toBe(false)
      expect(errors).toEqual([])
    } finally {
      cleanup()
    }
  })
})

describe("imageControls — drag resize, badge, cancel, and undo", () => {
  it("computes +dx for right handle, -dx for left handle, and 2*dx for centered handles with clamping", async () => {
    const doc = "![a](1.png)\n\n![b|right](2.png)\n\n![c|center](3.png)\n\ntail"
    const { view, errors, cleanup } = mountEditor(doc)
    try {
      let imgs = [...view.dom.querySelectorAll<HTMLImageElement>("img.omd-image")]
      setupDragSurface(view, imgs[0]!, 200, 600)
      hoverImage(imgs[0]!)
      dispatchPointer(queryHandles(view).right!, "pointerdown", { clientX: 240 })
      dispatchPointer(window, "pointermove", { clientX: 315 })
      await nextFrame()
      expect(queryHandles(view).badge?.hidden).toBe(false)
      expect(queryHandles(view).badge?.textContent).toBe("275px")
      expect(imgs[0]!.style.width).toBe("275px")
      dispatchPointer(window, "pointerup", { clientX: 315 })
      expect(view.state.doc.toString()).toContain("![a|275](1.png)")
      expect(queryHandles(view).badge?.hidden).toBe(true)

      imgs = [...view.dom.querySelectorAll<HTMLImageElement>("img.omd-image")]
      setupDragSurface(view, imgs[1]!, 300, 600)
      hoverImage(imgs[1]!)
      dispatchPointer(queryHandles(view).left!, "pointerdown", { clientX: 200 })
      dispatchPointer(window, "pointermove", { clientX: 140 })
      dispatchPointer(window, "pointerup", { clientX: 140 })
      expect(view.state.doc.toString()).toContain("![b|right|360](2.png)")

      imgs = [...view.dom.querySelectorAll<HTMLImageElement>("img.omd-image")]
      setupDragSurface(view, imgs[2]!, 200, 600)
      hoverImage(imgs[2]!)
      dispatchPointer(queryHandles(view).right!, "pointerdown", { clientX: 300 })
      dispatchPointer(window, "pointermove", { clientX: 350 })
      dispatchPointer(window, "pointerup", { clientX: 350 })
      expect(view.state.doc.toString()).toContain("![c|center|300](3.png)")

      imgs = [...view.dom.querySelectorAll<HTMLImageElement>("img.omd-image")]
      setupDragSurface(view, imgs[0]!, 275, 500)
      hoverImage(imgs[0]!)
      dispatchPointer(queryHandles(view).right!, "pointerdown", { clientX: 300 })
      dispatchPointer(window, "pointermove", { clientX: -200 })
      dispatchPointer(window, "pointerup", { clientX: -200 })
      expect(view.state.doc.toString()).toContain("![a|32](1.png)")

      imgs = [...view.dom.querySelectorAll<HTMLImageElement>("img.omd-image")]
      setupDragSurface(view, imgs[0]!, 32, 500)
      hoverImage(imgs[0]!)
      dispatchPointer(queryHandles(view).right!, "pointerdown", { clientX: 100 })
      dispatchPointer(window, "pointermove", { clientX: 900 })
      dispatchPointer(window, "pointerup", { clientX: 900 })
      expect(view.state.doc.toString()).toContain("![a|500](1.png)")
      expect(errors).toEqual([])
    } finally {
      cleanup()
    }
  })

  it("writes percent when Shift is held or image already uses percent, and edits HtmlImageBlockWidget items by offset", async () => {
    const doc = '![px](a.png)\n\n![pct|50%](b.png)\n\n<p align="center"><img src="1.png" width="200"><img src="2.png" width="200"></p>\n\ntail'
    const { view, errors, cleanup } = mountEditor(doc)
    try {
      let imgs = [...view.dom.querySelectorAll<HTMLImageElement>("img.omd-image")]
      setupDragSurface(view, imgs[0]!, 200, 800)
      hoverImage(imgs[0]!)
      dispatchPointer(queryHandles(view).right!, "pointerdown", { clientX: 200 })
      dispatchPointer(window, "pointermove", { clientX: 400, shiftKey: true })
      await nextFrame()
      expect(queryHandles(view).badge?.textContent).toBe("50%")
      dispatchPointer(window, "pointerup", { clientX: 400 })
      expect(view.state.doc.toString()).toContain("![px|50%](a.png)")

      imgs = [...view.dom.querySelectorAll<HTMLImageElement>("img.omd-image")]
      setupDragSurface(view, imgs[1]!, 400, 800)
      hoverImage(imgs[1]!)
      dispatchPointer(queryHandles(view).right!, "pointerdown", { clientX: 400 })
      dispatchPointer(window, "pointermove", { clientX: 600 })
      dispatchPointer(window, "pointerup", { clientX: 600 })
      expect(view.state.doc.toString()).toContain("![pct|75%](b.png)")

      imgs = [...view.dom.querySelectorAll<HTMLImageElement>("img.omd-image")]
      const secondBlockImg = imgs[3]!
      setupDragSurface(view, secondBlockImg, 200, 800)
      hoverImage(secondBlockImg)
      dispatchPointer(queryHandles(view).right!, "pointerdown", { clientX: 200 })
      dispatchPointer(window, "pointermove", { clientX: 250 })
      dispatchPointer(window, "pointerup", { clientX: 250 })
      expect(view.state.doc.toString()).toContain(
        '<p align="center"><img src="1.png" width="200"><img src="2.png" width="300"></p>',
      )
      expect(errors).toEqual([])
    } finally {
      cleanup()
    }
  })

  it("cancels drag on Escape and pointercancel restoring original inline styles with zero doc changes", async () => {
    const doc = "![fig|300x200](a.png)\n\ntail"
    const { view, errors, cleanup } = mountEditor(doc)
    try {
      const img = view.dom.querySelector<HTMLImageElement>("img.omd-image")!
      const savedWidth = img.style.width
      const savedHeight = img.style.height
      const savedAspect = img.style.aspectRatio
      setupDragSurface(view, img, 300, 800)

      hoverImage(img)
      dispatchPointer(queryHandles(view).right!, "pointerdown", { clientX: 300 })
      dispatchPointer(window, "pointermove", { clientX: 420 })
      await nextFrame()
      expect(img.style.width).toBe("420px")
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }))
      expect(view.state.doc.toString()).toBe(doc)
      expect(img.style.width).toBe(savedWidth)
      expect(img.style.height).toBe(savedHeight)
      expect(img.style.aspectRatio).toBe(savedAspect)
      expect(queryHandles(view).badge?.hidden).toBe(true)

      hoverImage(img)
      dispatchPointer(queryHandles(view).right!, "pointerdown", { clientX: 300 })
      dispatchPointer(window, "pointermove", { clientX: 460 })
      await nextFrame()
      dispatchPointer(window, "pointercancel", { clientX: 460 })
      expect(view.state.doc.toString()).toBe(doc)
      expect(img.style.width).toBe(savedWidth)
      expect(img.style.aspectRatio).toBe(savedAspect)
      expect(errors).toEqual([])
    } finally {
      cleanup()
    }
  })

  it("reverts an entire drag commit with a single undo", () => {
    const doc = "![fig](a.png)\n\ntail"
    const { view, errors, cleanup } = mountEditor(doc, { extra: [history()] })
    try {
      const img = view.dom.querySelector<HTMLImageElement>("img.omd-image")!
      setupDragSurface(view, img, 200, 800)
      hoverImage(img)
      dispatchPointer(queryHandles(view).right!, "pointerdown", { clientX: 200 })
      dispatchPointer(window, "pointermove", { clientX: 260 })
      dispatchPointer(window, "pointermove", { clientX: 340 })
      dispatchPointer(window, "pointerup", { clientX: 340 })
      expect(view.state.doc.toString()).toBe("![fig|340](a.png)\n\ntail")

      expect(undo(view)).toBe(true)
      expect(view.state.doc.toString()).toBe(doc)
      expect(errors).toEqual([])
    } finally {
      cleanup()
    }
  })
})

describe("imageControls — inactive surfaces and primary click lightbox", () => {
  it("stays inactive in readOnly views and inside GFM and complex tables", () => {
    const readOnlyDoc = "![pic](a.png)\n\ntail"
    const ro = mountEditor(readOnlyDoc, { readOnly: true })
    try {
      const img = ro.view.dom.querySelector<HTMLImageElement>("img.omd-image")!
      hoverImage(img)
      expect(queryHandles(ro.view).overlay).toBeNull()
      const ctx = openImageMenu(img)
      expect(ctx.defaultPrevented).toBe(false)
      expect(ro.view.dom.querySelector(".omd-image-menu")).toBeNull()
      expect(ro.errors).toEqual([])
    } finally {
      ro.cleanup()
    }

    const tableDoc = [
      "| Col |",
      "| --- |",
      "| ![cell](a.png) |",
      "",
      "<table>",
      "<tbody>",
      "<tr>",
      '<td rowspan="2"><img src="b.png"></td>',
      "<td>x</td>",
      "</tr>",
      "<tr>",
      "<td>y</td>",
      "</tr>",
      "</tbody>",
      "</table>",
      "",
      "tail",
    ].join("\n")
    const tbl = mountEditor(tableDoc)
    try {
      const gfmImg = tbl.view.dom.querySelector<HTMLImageElement>(".omd-table img.omd-image")!
      const complexImg = tbl.view.dom.querySelector<HTMLImageElement>(".omd-complex-table img.omd-image")!
      expect(gfmImg).toBeTruthy()
      expect(complexImg).toBeTruthy()

      hoverImage(gfmImg)
      expect(queryHandles(tbl.view).overlay).toBeNull()
      openImageMenu(gfmImg)
      expect(tbl.view.dom.querySelector(".omd-image-menu")).toBeNull()

      hoverImage(complexImg)
      expect(queryHandles(tbl.view).overlay).toBeNull()
      openImageMenu(complexImg)
      expect(tbl.view.dom.querySelector(".omd-image-menu")).toBeNull()
      expect(tbl.errors).toEqual([])
    } finally {
      tbl.cleanup()
    }
  })

  it("keeps primary left-click on img invoking onInspectMedia", () => {
    const inspected: MediaInspectTarget[] = []
    const { view, errors, cleanup } = mountEditor("![diagram](arch.png)\n\ntail", {
      engine: {
        resolveImageSrc: src => `resolved://${src}`,
        onInspectMedia: target => inspected.push(target),
      },
    })
    try {
      const img = view.dom.querySelector<HTMLImageElement>("img.omd-image")!
      hoverImage(img)
      expect(queryHandles(view).overlay?.hidden).toBe(false)
      img.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0, clientX: 20, clientY: 20 }))
      window.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true, button: 0, clientX: 20, clientY: 20 }))
      expect(inspected).toHaveLength(1)
      expect(inspected[0]).toMatchObject({ kind: "image", src: "arch.png", alt: "diagram" })
      expect(errors).toEqual([])
    } finally {
      cleanup()
    }
  })
})

describe("imageControls — right-click context menu and setImageAlignDefault", () => {
  it("applies width presets, 3-state alignment toggle, disabled inline align, and View source", () => {
    const doc = "![fig](a.png)\n\nprose ![inline](b.png)\n\ntail"
    const { view, errors, cleanup } = mountEditor(doc, {
      engine: { imageAlignDefault: "center" },
    })
    try {
      let imgs = [...view.dom.querySelectorAll<HTMLImageElement>("img.omd-image")]
      const ctx = openImageMenu(imgs[0]!)
      expect(ctx.defaultPrevented).toBe(true)

      let menu = view.dom.querySelector<HTMLElement>(".omd-image-menu")!
      expect(menu).toBeTruthy()
      expect(menu.getAttribute("role")).toBe("menu")
      expect(menu.querySelector('[data-act="size-original"]')?.getAttribute("aria-checked")).toBe("true")
      expect(menu.querySelector('[data-act="size-original"]')?.classList.contains("is-checked")).toBe(true)
      expect(menu.querySelector('[data-act="align-center"]')?.getAttribute("aria-checked")).toBe("false")
      expect(menu.querySelector('[data-act="align-left"]')?.getAttribute("aria-checked")).toBe("false")

      menu.querySelector<HTMLButtonElement>('[data-act="width-50"]')!.click()
      expect(view.state.doc.toString()).toContain("![fig|50%](a.png)")
      expect(view.dom.querySelector(".omd-image-menu")).toBeNull()

      imgs = [...view.dom.querySelectorAll<HTMLImageElement>("img.omd-image")]
      openImageMenu(imgs[0]!)
      menu = view.dom.querySelector<HTMLElement>(".omd-image-menu")!
      expect(menu.querySelector('[data-act="width-50"]')?.getAttribute("aria-checked")).toBe("true")
      menu.querySelector<HTMLButtonElement>('[data-act="align-center"]')!.click()
      expect(view.state.doc.toString()).toContain("![fig|center|50%](a.png)")

      imgs = [...view.dom.querySelectorAll<HTMLImageElement>("img.omd-image")]
      openImageMenu(imgs[0]!)
      menu = view.dom.querySelector<HTMLElement>(".omd-image-menu")!
      const centerBtn = menu.querySelector<HTMLButtonElement>('[data-act="align-center"]')!
      expect(centerBtn.getAttribute("aria-checked")).toBe("true")
      expect(centerBtn.classList.contains("is-checked")).toBe(true)
      centerBtn.click()
      expect(view.state.doc.toString()).toContain("![fig|50%](a.png)")

      imgs = [...view.dom.querySelectorAll<HTMLImageElement>("img.omd-image")]
      openImageMenu(imgs[0]!)
      menu = view.dom.querySelector<HTMLElement>(".omd-image-menu")!
      menu.querySelector<HTMLButtonElement>('[data-act="align-left"]')!.click()
      expect(view.state.doc.toString()).toContain("![fig|left|50%](a.png)")

      imgs = [...view.dom.querySelectorAll<HTMLImageElement>("img.omd-image")]
      openImageMenu(imgs[0]!)
      menu = view.dom.querySelector<HTMLElement>(".omd-image-menu")!
      menu.querySelector<HTMLButtonElement>('[data-act="size-original"]')!.click()
      expect(view.state.doc.toString()).toContain("![fig|left](a.png)")

      imgs = [...view.dom.querySelectorAll<HTMLImageElement>("img.omd-image")]
      openImageMenu(imgs[1]!)
      menu = view.dom.querySelector<HTMLElement>(".omd-image-menu")!
      for (const act of ["align-left", "align-center", "align-right"]) {
        const btn = menu.querySelector<HTMLButtonElement>(`[data-act="${act}"]`)!
        expect(btn.disabled).toBe(true)
        expect(btn.getAttribute("aria-disabled")).toBe("true")
      }
      menu.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }))
      expect(view.dom.querySelector(".omd-image-menu")).toBeNull()

      imgs = [...view.dom.querySelectorAll<HTMLImageElement>("img.omd-image")]
      openImageMenu(imgs[0]!)
      menu = view.dom.querySelector<HTMLElement>(".omd-image-menu")!
      menu.querySelector<HTMLButtonElement>('[data-act="view-source"]')!.click()
      expect(view.state.selection.main.anchor).toBe(1)
      expect(view.dom.querySelectorAll("img.omd-image")).toHaveLength(1)
      expect(errors).toEqual([])
    } finally {
      cleanup()
    }
  })

  it("supports keyboard navigation and custom imageMenuLabels", () => {
    const { view, errors, cleanup } = mountEditor("![a](x.png)\n\ntail", {
      engine: {
        imageMenuLabels: () => ({ width25: "Quarter", viewSource: "Inspect source" }),
      },
    })
    try {
      const img = view.dom.querySelector<HTMLImageElement>("img.omd-image")!
      openImageMenu(img)
      const menu = view.dom.querySelector<HTMLElement>(".omd-image-menu")!
      const items = [...menu.querySelectorAll<HTMLButtonElement>('[role^="menuitem"]:not(:disabled)')]
      expect(items[0]!.textContent).toBe("Quarter")
      expect(items[items.length - 1]!.textContent).toBe("Inspect source")
      expect(document.activeElement).toBe(items[0])

      menu.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }))
      expect(document.activeElement).toBe(items[1])

      menu.dispatchEvent(new KeyboardEvent("keydown", { key: "End", bubbles: true, cancelable: true }))
      expect(document.activeElement).toBe(items[items.length - 1])

      menu.dispatchEvent(new KeyboardEvent("keydown", { key: "Home", bubbles: true, cancelable: true }))
      expect(document.activeElement).toBe(items[0])

      menu.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }))
      expect(view.state.doc.toString()).toBe("![a|25%](x.png)\n\ntail")
      expect(errors).toEqual([])
    } finally {
      cleanup()
    }
  })

  it("refreshes quoted, caret-revealed, and HtmlImageBlockWidget images via setImageAlignDefault without reseeding", () => {
    const tail = Array.from({ length: 420 }, (_, i) => `plain line ${i}`).join("\n")
    const doc = `> ![](a.png)\n\n![](b.png)\n\n<img src="c.png">\n\n${tail}`
    const revealPos = doc.indexOf("![](b.png)") + 2
    const { view, errors, cleanup } = mountEditor(doc, { cursor: revealPos })
    try {
      expect(view.state.field(livePreviewField).pending).toEqual([])
      liveDecorationCollectStats.reset()

      setImageAlignDefault(view, "center")
      expect(view.state.field(livePreviewField).pending).toEqual([])
      const centerCalls = liveDecorationCollectStats.calls
      expect(centerCalls).toBeGreaterThan(0)
      expect(centerCalls).toBeLessThanOrEqual(4)

      const lines = [...view.dom.querySelectorAll<HTMLElement>(".cm-line")]
      const quoteLine = lines.find(line => line.classList.contains("omd-blockquote-1"))
      const revealedLine = lines.find(line => line.textContent?.includes("![](b.png)"))
      const blockEl = view.dom.querySelector<HTMLElement>(".omd-html-image")
      expect(quoteLine?.classList.contains("omd-image-line--center")).toBe(true)
      expect(revealedLine?.classList.contains("omd-image-line--center")).toBe(true)
      expect(blockEl?.classList.contains("omd-image-line--center")).toBe(true)

      liveDecorationCollectStats.reset()
      setImageAlignDefault(view, "left")
      expect(view.state.field(livePreviewField).pending).toEqual([])
      expect(liveDecorationCollectStats.calls).toBeGreaterThan(0)
      expect(liveDecorationCollectStats.calls).toBeLessThanOrEqual(4)

      const linesAfter = [...view.dom.querySelectorAll<HTMLElement>(".cm-line")]
      const quoteLineAfter = linesAfter.find(line => line.classList.contains("omd-blockquote-1"))
      const revealedLineAfter = linesAfter.find(line => line.textContent?.includes("![](b.png)"))
      const blockElAfter = view.dom.querySelector<HTMLElement>(".omd-html-image")
      expect(quoteLineAfter?.classList.contains("omd-image-line--center")).toBe(false)
      expect(revealedLineAfter?.classList.contains("omd-image-line--center")).toBe(false)
      expect(blockElAfter?.classList.contains("omd-image-line--center")).toBe(false)
      expect(errors).toEqual([])
    } finally {
      cleanup()
    }
  })

  it("hides resize handles and disables width and alignment items on shortcut and collapsed reference images", () => {
    for (const doc of [
      "![photo]\n\n[photo]: a.png\n\ntail",
      "![photo][]\n\n[photo]: a.png\n\ntail",
    ]) {
      const { view, errors, cleanup } = mountEditor(doc)
      try {
        const img = view.dom.querySelector<HTMLImageElement>("img.omd-image")!
        expect(img).toBeTruthy()

        hoverImage(img)
        const handles = queryHandles(view)
        expect(handles.overlay === null || handles.overlay.hidden).toBe(true)

        const ctx = openImageMenu(img)
        expect(ctx.defaultPrevented).toBe(true)
        const menu = view.dom.querySelector<HTMLElement>(".omd-image-menu")!
        expect(menu).toBeTruthy()
        for (const act of [
          "width-25",
          "width-50",
          "width-75",
          "width-100",
          "size-original",
          "align-left",
          "align-center",
          "align-right",
        ]) {
          const btn = menu.querySelector<HTMLButtonElement>(`[data-act="${act}"]`)!
          expect(btn.disabled).toBe(true)
          expect(btn.getAttribute("aria-disabled")).toBe("true")
        }
        const viewSource = menu.querySelector<HTMLButtonElement>('[data-act="view-source"]')!
        expect(viewSource.disabled).toBe(false)
        expect(document.activeElement).toBe(viewSource)
        viewSource.click()
        expect(view.state.selection.main.anchor).toBe(1)
        expect(view.state.doc.toString()).toBe(doc)
        expect(errors).toEqual([])
      } finally {
        cleanup()
      }
    }
  })

  it("disables alignment items on inline image sharing a paragraph with a shortcut reference while keeping width presets enabled", () => {
    const doc = "![a](a.png) ![photo]\n\n[photo]: b.png\n\ntail"
    const { view, errors, cleanup } = mountEditor(doc)
    try {
      const imgs = [...view.dom.querySelectorAll<HTMLImageElement>("img.omd-image")]
      expect(imgs).toHaveLength(2)

      hoverImage(imgs[0]!)
      const handles = queryHandles(view)
      expect(handles.overlay?.hidden).toBe(false)
      expect(handles.left?.hidden).toBe(true)
      expect(handles.right?.hidden).toBe(false)

      openImageMenu(imgs[0]!)
      const menu = view.dom.querySelector<HTMLElement>(".omd-image-menu")!
      for (const act of ["align-left", "align-center", "align-right"]) {
        const btn = menu.querySelector<HTMLButtonElement>(`[data-act="${act}"]`)!
        expect(btn.disabled).toBe(true)
        expect(btn.getAttribute("aria-disabled")).toBe("true")
      }
      const width50 = menu.querySelector<HTMLButtonElement>('[data-act="width-50"]')!
      expect(width50.disabled).toBe(false)
      width50.click()
      expect(view.state.doc.toString()).toBe("![a|50%](a.png) ![photo]\n\n[photo]: b.png\n\ntail")
      expect(errors).toEqual([])
    } finally {
      cleanup()
    }
  })

  it("cancels an active drag and restores inline styles when right-clicking to open the menu", async () => {
    const doc = "![fig|300x200](a.png)\n\ntail"
    const { view, errors, cleanup } = mountEditor(doc)
    try {
      const img = view.dom.querySelector<HTMLImageElement>("img.omd-image")!
      const savedWidth = img.style.width
      const savedHeight = img.style.height
      const savedAspect = img.style.aspectRatio
      setupDragSurface(view, img, 300, 800)

      hoverImage(img)
      dispatchPointer(queryHandles(view).right!, "pointerdown", { clientX: 300, pointerId: 1 })
      dispatchPointer(window, "pointermove", { clientX: 440, pointerId: 1 })
      await nextFrame()
      expect(img.style.width).toBe("440px")
      expect(queryHandles(view).overlay?.classList.contains("is-dragging")).toBe(true)

      const ctx = openImageMenu(img)
      expect(ctx.defaultPrevented).toBe(true)
      expect(view.state.doc.toString()).toBe(doc)
      expect(img.style.width).toBe(savedWidth)
      expect(img.style.height).toBe(savedHeight)
      expect(img.style.aspectRatio).toBe(savedAspect)
      expect(queryHandles(view).overlay?.classList.contains("is-dragging")).toBe(false)
      expect(queryHandles(view).badge?.hidden).toBe(true)
      expect(view.dom.querySelector(".omd-image-menu")).toBeTruthy()

      dispatchPointer(window, "pointermove", { clientX: 520, pointerId: 1 })
      dispatchPointer(window, "pointerup", { clientX: 520, pointerId: 1 })
      expect(view.state.doc.toString()).toBe(doc)
      expect(errors).toEqual([])
    } finally {
      cleanup()
    }
  })

  it("ignores pointermove, pointerup, and pointercancel events with mismatched pointerId during drag", async () => {
    const doc = "![fig](a.png)\n\ntail"
    const { view, errors, cleanup } = mountEditor(doc)
    try {
      const img = view.dom.querySelector<HTMLImageElement>("img.omd-image")!
      setupDragSurface(view, img, 200, 800)

      hoverImage(img)
      dispatchPointer(queryHandles(view).right!, "pointerdown", { clientX: 200, pointerId: 1 })
      dispatchPointer(window, "pointermove", { clientX: 500, pointerId: 2 })
      await nextFrame()
      expect(queryHandles(view).badge?.hidden).toBe(true)
      expect(view.state.doc.toString()).toBe(doc)

      dispatchPointer(window, "pointerup", { clientX: 500, pointerId: 2 })
      dispatchPointer(window, "pointercancel", { clientX: 500, pointerId: 2 })
      expect(queryHandles(view).overlay?.classList.contains("is-dragging")).toBe(true)
      expect(view.state.doc.toString()).toBe(doc)

      dispatchPointer(window, "pointermove", { clientX: 280, pointerId: 1 })
      await nextFrame()
      expect(queryHandles(view).badge?.textContent).toBe("280px")
      dispatchPointer(window, "pointerup", { clientX: 280, pointerId: 1 })
      expect(view.state.doc.toString()).toBe("![fig|280](a.png)\n\ntail")
      expect(errors).toEqual([])
    } finally {
      cleanup()
    }
  })

  it("does not re-measure layout on repeated mousemove events over the same hovered image", () => {
    const { view, errors, cleanup } = mountEditor("![fig](a.png)\n\ntail")
    try {
      const img = view.dom.querySelector<HTMLImageElement>("img.omd-image")!
      hoverImage(img)
      expect(queryHandles(view).overlay?.hidden).toBe(false)

      let imgRectCalls = 0
      let scrollRectCalls = 0
      Object.defineProperty(img, "getBoundingClientRect", {
        configurable: true,
        value: () => {
          imgRectCalls += 1
          return makeRect(200, 120, 40, 20)
        },
      })
      Object.defineProperty(view.scrollDOM, "getBoundingClientRect", {
        configurable: true,
        value: () => {
          scrollRectCalls += 1
          return makeRect(680, 600, 0, 0)
        },
      })

      for (let i = 0; i < 5; i++) {
        img.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, cancelable: true }))
      }
      expect(imgRectCalls).toBe(0)
      expect(scrollRectCalls).toBe(0)
      expect(queryHandles(view).overlay?.hidden).toBe(false)
      expect(errors).toEqual([])
    } finally {
      cleanup()
    }
  })
})
