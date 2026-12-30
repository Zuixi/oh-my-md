// @vitest-environment happy-dom
import { StrictMode } from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"

const mockRenderMermaidSvg = vi.fn()
const mockPeekMermaidSvg = vi.fn()

vi.mock("@omd/engine", async () => {
  const actual = await vi.importActual<typeof import("@omd/engine")>("@omd/engine")
  return {
    ...actual,
    peekMermaidSvg: (...args: Parameters<typeof actual.peekMermaidSvg>) => mockPeekMermaidSvg(...args),
    renderMermaidSvg: (...args: Parameters<typeof actual.renderMermaidSvg>) => mockRenderMermaidSvg(...args),
  }
})

const { MediaLightbox, useMediaLightbox } = await import("../src/MediaLightbox")

const MERMAID_TARGET = {
  kind: "mermaid" as const,
  source: "graph LR\n  A[Line 1<br>Line 2] --> B[Done]",
}

beforeEach(() => {
  document.documentElement.removeAttribute("data-theme")
  mockPeekMermaidSvg.mockReset().mockReturnValue(null)
  mockRenderMermaidSvg.mockReset().mockImplementation(async (source: string, opts?: { id?: string; theme?: string }) => ({
    id: opts?.id ?? "omd-lb-1",
    svg: `<svg id="${opts?.id ?? "omd-lb-1"}" data-theme="${opts?.theme ?? "light"}" style="max-width: 600px;" viewBox="0 0 800 300"><foreignObject><div><span>${source}</span><br><hr></div></foreignObject></svg>`,
  }))
})

afterEach(() => cleanup())

describe("MediaLightbox", () => {
  it("renders nothing when target is null", () => {
    const { container } = render(<MediaLightbox target={null} onClose={() => {}} />)
    expect(container.querySelector("dialog")).toBeNull()
  })

  it("renders an image with caption, zoom controls, and edit-source action", () => {
    const onClose = vi.fn()
    const editSource = vi.fn()
    render(
      <MediaLightbox
        target={{
          kind: "image",
          src: "hero.png",
          resolvedSrc: "asset://hero.png",
          alt: "Hero banner",
          title: "Architecture overview",
          editSource,
        }}
        onClose={onClose}
      />,
    )

    const dialog = document.querySelector("dialog.media-lightbox")
    expect(dialog).toBeTruthy()
    expect(screen.getByText("Architecture overview")).toBeTruthy()
    const img = document.querySelector<HTMLImageElement>(".media-lightbox-img")!
    expect(img.src).toBe("asset://hero.png")
    expect(img.alt).toBe("Hero banner")
    expect(screen.getByText("100%")).toBeTruthy()

    // Zoom in via button (1.10x step)
    fireEvent.click(screen.getByLabelText("Zoom in (+)"))
    expect(screen.getByText("110%")).toBeTruthy()

    // Zoom out back to 100%
    fireEvent.click(screen.getByLabelText("Zoom out (-)"))
    expect(screen.getByText("100%")).toBeTruthy()

    // Edit source closes and calls editSource
    fireEvent.click(screen.getByLabelText("Edit source"))
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(editSource).toHaveBeenCalledTimes(1)
  })

  it("renders a Mermaid diagram in full-screen zoom mode with only the 4 bottom-right controls and supports zoom, pan, and Escape", async () => {
    const onClose = vi.fn()
    render(<MediaLightbox target={MERMAID_TARGET} onClose={onClose} />)

    const dialog = document.querySelector<HTMLDialogElement>("dialog.media-lightbox.media-lightbox--mermaid")!
    expect(dialog).toBeTruthy()
    await waitFor(() => {
      const frame = dialog.querySelector<HTMLElement>(".media-lightbox-svg-frame")
      expect(frame?.hidden).toBe(false)
      expect(frame?.querySelector("svg")).toBeTruthy()
    })

    const svg = dialog.querySelector(".media-lightbox-svg-frame svg")!
    expect(svg.id).toMatch(/^omd-lb-/)
    expect(svg.querySelector("foreignObject br")).toBeTruthy()
    expect(dialog.querySelector(".media-lightbox-broken")).toBeNull()

    // Mermaid zoom mode renders ONLY the 4 floating icon buttons (no top toolbar / hint bar).
    expect(dialog.querySelector(".media-lightbox-toolbar")).toBeNull()
    expect(dialog.querySelector(".media-lightbox-hint")).toBeNull()
    const floatingBtns = dialog.querySelectorAll(".media-lightbox-floating-controls button")
    expect(floatingBtns).toHaveLength(4)
    expect([...floatingBtns].map(btn => btn.getAttribute("aria-label"))).toEqual([
      "Zoom in (+)",
      "Zoom out (-)",
      "Reset zoom (0)",
      "Close (Esc)",
    ])

    // Keyboard zoom in (+) and Zoom in button use gradual 1.10x step
    fireEvent.keyDown(dialog, { key: "+" })
    expect(dialog.dataset.zoomPercent).toBe("110")
    fireEvent.click(screen.getByLabelText("Zoom out (-)"))
    expect(dialog.dataset.zoomPercent).toBe("100")

    // 'W' shortcut fits width cleanly even without a separate Fit Width toolbar button
    const stage = dialog.querySelector<HTMLElement>(".media-lightbox-stage")!
    vi.spyOn(stage, "getBoundingClientRect").mockReturnValue({
      x: 0, y: 0, left: 0, top: 0, right: 496, bottom: 400, width: 496, height: 400, toJSON: () => ({}),
    })
    fireEvent.keyDown(dialog, { key: "w" })
    // 496 - 96 padding = 400 available width / 800 SVG width = 50%
    expect(dialog.dataset.zoomPercent).toBe("50")

    // Reset button returns to fit scale
    fireEvent.click(screen.getByLabelText("Reset zoom (0)"))
    expect(dialog.dataset.zoomPercent).toBe("50")

    // Modifier chords like Ctrl+W, Cmd+W, Ctrl+1, Alt+1, Alt+0 must not accidentally trigger shortcuts.
    fireEvent.keyDown(dialog, { key: "1" })
    expect(dialog.dataset.zoomPercent).toBe("100")
    fireEvent.keyDown(dialog, { key: "+" })
    expect(dialog.dataset.zoomPercent).toBe("110")
    fireEvent.keyDown(dialog, { key: "w", ctrlKey: true })
    fireEvent.keyDown(dialog, { key: "w", metaKey: true })
    fireEvent.keyDown(dialog, { key: "1", ctrlKey: true })
    fireEvent.keyDown(dialog, { key: "1", altKey: true })
    fireEvent.keyDown(dialog, { key: "0", altKey: true })
    expect(dialog.dataset.zoomPercent).toBe("110")
    fireEvent.keyDown(dialog, { key: "1" })
    expect(dialog.dataset.zoomPercent).toBe("100")

    // Keyboard pan with ArrowRight shifts transform x
    fireEvent.keyDown(dialog, { key: "ArrowRight" })
    const content = dialog.querySelector<HTMLElement>(".media-lightbox-content")!
    expect(content.style.transform).toContain("translate3d(-60px, 0px, 0)")

    // Reset to 100% via '1'
    fireEvent.keyDown(dialog, { key: "1" })
    expect(dialog.dataset.zoomPercent).toBe("100")
    expect(content.style.transform).toContain("translate3d(0px, 0px, 0) scale(1)")

    // Keydown events inside the dialog must not bubble to global window shortcuts
    const windowKeys: string[] = []
    const onWindowKey = (e: KeyboardEvent) => windowKeys.push(e.key)
    window.addEventListener("keydown", onWindowKey)
    try {
      fireEvent.keyDown(dialog, { key: "Escape" })
      expect(onClose).toHaveBeenCalledTimes(1)
      expect(windowKeys).toEqual([])
    } finally {
      window.removeEventListener("keydown", onWindowKey)
    }
  })

  it("keeps the native modal open across parent re-renders with a fresh onClose", async () => {
    const showModal = vi.spyOn(HTMLDialogElement.prototype, "showModal")
    const close = vi.spyOn(HTMLDialogElement.prototype, "close")
    try {
      const { rerender } = render(<MediaLightbox target={MERMAID_TARGET} onClose={() => {}} />)
      expect(showModal).toHaveBeenCalledTimes(1)

      rerender(<MediaLightbox target={MERMAID_TARGET} onClose={() => {}} />)
      rerender(<MediaLightbox target={MERMAID_TARGET} onClose={() => {}} />)
      expect(showModal).toHaveBeenCalledTimes(1)
      expect(close).not.toHaveBeenCalled()
      expect(document.querySelector<HTMLDialogElement>("dialog.media-lightbox")!.open).toBe(true)
    } finally {
      showModal.mockRestore()
      close.mockRestore()
    }
  })

  it("moves focus into the dialog and restores it to the opener on close", () => {
    const opener = document.createElement("button")
    opener.textContent = "open lightbox"
    document.body.appendChild(opener)
    opener.focus()
    expect(document.activeElement).toBe(opener)

    const onClose = vi.fn()
    const View = (props: { open: boolean }) => (
      <MediaLightbox target={props.open ? MERMAID_TARGET : null} onClose={onClose} />
    )

    try {
      const { rerender } = render(<View open />)
      const closeBtn = screen.getByLabelText("Close (Esc)")
      expect(document.activeElement).toBe(closeBtn)

      fireEvent.keyDown(document.querySelector("dialog.media-lightbox")!, { key: "Escape" })
      expect(onClose).toHaveBeenCalledTimes(1)
      expect(document.activeElement).toBe(opener)

      rerender(<View open={false} />)
      expect(document.querySelector("dialog.media-lightbox")).toBeNull()
      expect(document.activeElement).toBe(opener)
    } finally {
      opener.remove()
    }
  })

  it("renders the broken state and hides the SVG frame when Mermaid rendering fails", async () => {
    mockRenderMermaidSvg.mockRejectedValueOnce(new Error("syntax error"))
    render(
      <MediaLightbox
        target={{ kind: "mermaid", source: "!!!bad mermaid!!!" }}
        onClose={() => {}}
      />,
    )
    await waitFor(() => {
      const broken = document.querySelector(".media-lightbox-broken")
      expect(broken?.getAttribute("role")).toBe("status")
    })
    expect(document.querySelectorAll(".media-lightbox-floating-controls button")).toHaveLength(4)
    expect(document.querySelector<HTMLElement>(".media-lightbox-svg-frame")?.hidden).toBe(true)
  })

  it("auto-dismisses when active tab or document identity changes (useMediaLightbox)", () => {
    function Host(props: { tabId: number; docId: number }) {
      const lb = useMediaLightbox(props.tabId, props.docId)
      return (
        <>
          <button
            type="button"
            onClick={() => lb.open({ kind: "image", src: "a.png", resolvedSrc: "a.png", alt: "A", title: null })}
          >
            open
          </button>
          <MediaLightbox target={lb.target} onClose={lb.close} />
        </>
      )
    }
    const { rerender } = render(<Host tabId={1} docId={1} />)
    fireEvent.click(screen.getByText("open"))
    expect(document.querySelector("dialog.media-lightbox")).toBeTruthy()

    rerender(<Host tabId={2} docId={1} />)
    expect(document.querySelector("dialog.media-lightbox")).toBeNull()
  })

  it("pans on a two-finger trackpad scroll and keeps Cmd+scroll as a zoom gesture", async () => {
    render(
      <MediaLightbox
        target={{ kind: "image", src: "photo.png", resolvedSrc: "asset://photo.png", alt: "Photo", title: null }}
        onClose={() => {}}
      />,
    )

    const stage = document.querySelector<HTMLElement>(".media-lightbox-stage")!
    const content = document.querySelector<HTMLElement>(".media-lightbox-content")!

    fireEvent.wheel(stage, { deltaX: 0, deltaY: -10, clientX: 0, clientY: 0 })
    await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
    expect(screen.getByText("100%")).toBeTruthy()
    expect(content.style.transform).toContain("translate3d(0px, 10px, 0)")

    const cmdScroll = new WheelEvent("wheel", { deltaY: -10, bubbles: true, cancelable: true })
    Object.defineProperty(cmdScroll, "metaKey", { value: true })
    fireEvent(stage, cmdScroll)
    expect(screen.queryByText("100%")).toBeNull()
  })

  it("supports wheel zoom, pointer-drag pan without closing, and backdrop click to close", () => {
    const onClose = vi.fn()
    render(
      <MediaLightbox
        target={{
          kind: "image",
          src: "photo.png",
          resolvedSrc: "https://example.com/photo.png",
          alt: "Photo",
          title: null,
        }}
        onClose={onClose}
      />,
    )

    const stage = document.querySelector<HTMLElement>(".media-lightbox-stage")!
    const content = document.querySelector<HTMLElement>(".media-lightbox-content")!

    fireEvent.wheel(stage, { deltaY: -120, clientX: 0, clientY: 0 })
    expect(screen.queryByText("100%")).toBeNull()

    fireEvent.pointerDown(stage, { button: 0, pointerId: 1, clientX: 100, clientY: 100 })
    fireEvent.pointerMove(stage, { pointerId: 1, clientX: 150, clientY: 130 })
    fireEvent.pointerUp(stage, { pointerId: 1, clientX: 150, clientY: 130 })
    expect(onClose).not.toHaveBeenCalled()
    expect(content.style.transform).toContain("translate3d(50px, 30px, 0)")

    fireEvent.pointerDown(stage, { button: 0, pointerId: 2, clientX: 10, clientY: 10 })
    fireEvent.pointerUp(stage, { pointerId: 2, clientX: 10, clientY: 10 })
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it("requests Mermaid renders with interactive priority, cache reuse, and aborts on close", () => {
    let capturedOptions: { useCache?: boolean; priority?: string; signal?: AbortSignal } | undefined
    mockRenderMermaidSvg.mockImplementationOnce((_src: string, opts?: typeof capturedOptions) => {
      capturedOptions = opts
      return new Promise(() => {})
    })

    const { unmount } = render(<MediaLightbox target={MERMAID_TARGET} onClose={() => {}} />)
    expect(capturedOptions?.priority).toBe("interactive")
    expect(capturedOptions?.useCache).not.toBe(false)
    expect(capturedOptions?.signal?.aborted).toBe(false)

    unmount()
    expect(capturedOptions?.signal?.aborted).toBe(true)
  })

  it("mounts warm cached Mermaid diagrams synchronously without calling renderMermaidSvg", () => {
    mockPeekMermaidSvg.mockImplementationOnce((_src: string, opts?: { id?: string }) => ({
      id: opts?.id ?? "omd-lb-cached",
      svg: `<svg id="${opts?.id ?? "omd-lb-cached"}" width="720" height="280" viewBox="0 0 720 280"><g/></svg>`,
      dimensions: { width: 720, height: 280 },
    }))

    render(<MediaLightbox target={MERMAID_TARGET} onClose={() => {}} />)
    const frame = document.querySelector<HTMLElement>(".media-lightbox-svg-frame")!
    expect(frame.hidden).toBe(false)
    expect(frame.querySelector("svg")?.getAttribute("width")).toBe("720")
    expect(mockRenderMermaidSvg).not.toHaveBeenCalled()
  })

  it("does not trigger a dragging re-render on plain click and reuses ResizeObserver cached stage rect", () => {
    const OriginalResizeObserver = globalThis.ResizeObserver
    let observerCallback: ResizeObserverCallback | null = null
    globalThis.ResizeObserver = class {
      constructor(cb: ResizeObserverCallback) {
        observerCallback = cb
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver

    const onClose = vi.fn()
    try {
      render(
        <MediaLightbox
          target={{
            kind: "image",
            src: "photo.png",
            resolvedSrc: "https://example.com/photo.png",
            alt: "Photo",
            title: null,
          }}
          onClose={onClose}
        />,
      )

      const stage = document.querySelector<HTMLElement>(".media-lightbox-stage")!
      const rectSpy = vi.spyOn(stage, "getBoundingClientRect").mockReturnValue({
        x: 0, y: 0, left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600, toJSON: () => ({}),
      })

      act(() => {
        observerCallback?.([], {} as ResizeObserver)
      })
      expect(rectSpy).toHaveBeenCalledTimes(1)
      rectSpy.mockClear()

      // Wheel zoom/pan and double-click must reuse the ResizeObserver cached rect (0 extra layout reads).
      fireEvent.wheel(stage, { deltaY: -120, clientX: 200, clientY: 150 })
      fireEvent.wheel(stage, { deltaX: 10, deltaY: 20, clientX: 200, clientY: 150 })
      expect(rectSpy).not.toHaveBeenCalled()

      // Plain click within threshold never toggles .is-dragging (no setDragging(true) re-render).
      const classMutations: boolean[] = []
      const classObserver = new MutationObserver(() => {
        classMutations.push(stage.classList.contains("is-dragging"))
      })
      classObserver.observe(stage, { attributes: true, attributeFilter: ["class"] })

      fireEvent.pointerDown(stage, { button: 0, pointerId: 1, clientX: 100, clientY: 100 })
      expect(stage.classList.contains("is-dragging")).toBe(false)
      fireEvent.pointerMove(stage, { pointerId: 1, clientX: 101, clientY: 101 })
      expect(stage.classList.contains("is-dragging")).toBe(false)
      fireEvent.pointerUp(stage, { pointerId: 1, clientX: 101, clientY: 101 })
      expect(onClose).toHaveBeenCalledTimes(1)
      expect(classMutations).toEqual([])

      // Dragging past threshold enables .is-dragging and cleans it up on pointerUp, still with 0 rect reads.
      fireEvent.pointerDown(stage, { button: 0, pointerId: 2, clientX: 100, clientY: 100 })
      fireEvent.pointerMove(stage, { pointerId: 2, clientX: 140, clientY: 120 })
      expect(stage.classList.contains("is-dragging")).toBe(true)
      fireEvent.pointerUp(stage, { pointerId: 2, clientX: 140, clientY: 120 })
      expect(stage.classList.contains("is-dragging")).toBe(false)
      expect(rectSpy).not.toHaveBeenCalled()

      classObserver.disconnect()
    } finally {
      globalThis.ResizeObserver = OriginalResizeObserver
    }
  })

  it("stays open under StrictMode when native dialog.close queues an asynchronous close event", async () => {
    const origShowModal = HTMLDialogElement.prototype.showModal
    const origClose = HTMLDialogElement.prototype.close
    HTMLDialogElement.prototype.showModal = function showModalSpec() {
      this.setAttribute("open", "")
    }
    HTMLDialogElement.prototype.close = function closeSpec() {
      if (!this.hasAttribute("open")) return
      this.removeAttribute("open")
      const el = this
      window.setTimeout(() => {
        el.dispatchEvent(new Event("close"))
      }, 0)
    }

    const onClose = vi.fn()
    try {
      render(
        <StrictMode>
          <MediaLightbox target={MERMAID_TARGET} onClose={onClose} />
        </StrictMode>,
      )

      await new Promise(resolve => window.setTimeout(resolve, 20))
      const dialog = document.querySelector<HTMLDialogElement>("dialog.media-lightbox.media-lightbox--mermaid")
      expect(dialog).toBeTruthy()
      expect(dialog?.open).toBe(true)
      expect(onClose).not.toHaveBeenCalled()

      fireEvent.keyDown(dialog!, { key: "Escape" })
      await waitFor(() => {
        expect(onClose).toHaveBeenCalledTimes(1)
      })
    } finally {
      HTMLDialogElement.prototype.showModal = origShowModal
      HTMLDialogElement.prototype.close = origClose
    }
  })
})
