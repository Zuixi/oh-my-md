import { fireEvent, render } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"
import { SIDEBAR_DEFAULT_WIDTH, SIDEBAR_MIN_WIDTH } from "../src/constants"
import { SidebarResizer } from "../src/SidebarResizer"

const VIEWPORT_MAX = Math.floor(window.innerWidth * 0.6)

function renderSash(width = SIDEBAR_DEFAULT_WIDTH) {
  const onResize = vi.fn()
  const onCommit = vi.fn()
  const onReset = vi.fn()
  const rendered = render(
    <>
      <aside id="primary-sidebar" style={{ "--omd-sidebar-width": `${width}px` } as React.CSSProperties} />
      <SidebarResizer width={width} onResize={onResize} onCommit={onCommit} onReset={onReset} />
    </>,
  )
  const sidebar = rendered.container.querySelector<HTMLElement>("#primary-sidebar")
  const sash = rendered.container.querySelector<HTMLElement>(".sidebar-resizer")
  if (!sidebar || !sash) throw new Error("sidebar or sash is not mounted")
  return { ...rendered, sidebar, sash, onResize, onCommit, onReset }
}

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  document.body.classList.remove("omd-resizing-sidebar")
})

describe("SidebarResizer", () => {
  it("coalesces pointer moves via rAF onto --omd-sidebar-width without calling onResize and commits once on release", () => {
    vi.useFakeTimers()
    const { sidebar, sash, onResize, onCommit } = renderSash(230)

    fireEvent.pointerDown(sash, { pointerId: 7, clientX: 230 })
    expect(document.body.classList.contains("omd-resizing-sidebar")).toBe(true)

    fireEvent.pointerMove(sash, { pointerId: 7, clientX: 300 })
    expect(onResize).not.toHaveBeenCalled()
    expect(sidebar.style.getPropertyValue("--omd-sidebar-width")).toBe("230px")

    vi.advanceTimersByTime(16)
    expect(sidebar.style.getPropertyValue("--omd-sidebar-width")).toBe("300px")
    expect(onResize).not.toHaveBeenCalled()

    // Multiple moves within one frame coalesce into a single rAF update.
    fireEvent.pointerMove(sash, { pointerId: 7, clientX: 280 })
    fireEvent.pointerMove(sash, { pointerId: 7, clientX: -500 })
    expect(onResize).not.toHaveBeenCalled()
    vi.advanceTimersByTime(16)
    expect(sidebar.style.getPropertyValue("--omd-sidebar-width")).toBe(`${SIDEBAR_MIN_WIDTH}px`)
    expect(onResize).not.toHaveBeenCalled()

    fireEvent.pointerUp(sash, { pointerId: 7, clientX: -500 })
    expect(onResize).not.toHaveBeenCalled()
    expect(onCommit).toHaveBeenCalledTimes(1)
    expect(onCommit).toHaveBeenLastCalledWith(SIDEBAR_MIN_WIDTH)
    expect(document.body.classList.contains("omd-resizing-sidebar")).toBe(false)
  })

  it("cancels pending rAF and commits once on pointercancel", () => {
    vi.useFakeTimers()
    const cancelSpy = vi.spyOn(window, "cancelAnimationFrame")
    const { sidebar, sash, onResize, onCommit } = renderSash(230)

    fireEvent.pointerDown(sash, { pointerId: 7, clientX: 230 })
    fireEvent.pointerMove(sash, { pointerId: 7, clientX: 310 })
    fireEvent.pointerCancel(sash, { pointerId: 7, clientX: 310 })

    expect(cancelSpy).toHaveBeenCalled()
    expect(onResize).not.toHaveBeenCalled()
    expect(onCommit).toHaveBeenCalledTimes(1)
    expect(onCommit).toHaveBeenLastCalledWith(310)
    expect(sidebar.style.getPropertyValue("--omd-sidebar-width")).toBe("310px")
    expect(document.body.classList.contains("omd-resizing-sidebar")).toBe(false)
  })

  it("cancels any pending rAF and restores startWidth on unmount mid-drag without committing", () => {
    vi.useFakeTimers()
    const cancelSpy = vi.spyOn(window, "cancelAnimationFrame")
    const { sidebar, sash, onCommit, rerender } = renderSash(230)

    fireEvent.pointerDown(sash, { pointerId: 7, clientX: 230 })
    fireEvent.pointerMove(sash, { pointerId: 7, clientX: 320 })
    // Advance one frame so `#primary-sidebar` already has inline width 320px.
    vi.advanceTimersByTime(16)
    expect(sidebar.style.getPropertyValue("--omd-sidebar-width")).toBe("320px")

    // Queue another frame then collapse the sidebar mid-drag (unmounting only
    // SidebarResizer while `#primary-sidebar` remains in the DOM, matching AppSidebar).
    fireEvent.pointerMove(sash, { pointerId: 7, clientX: 350 })
    rerender(
      <aside id="primary-sidebar" style={{ "--omd-sidebar-width": "230px" } as React.CSSProperties} />,
    )

    expect(cancelSpy).toHaveBeenCalled()
    expect(onCommit).not.toHaveBeenCalled()
    expect(document.body.classList.contains("omd-resizing-sidebar")).toBe(false)
    expect(sidebar.style.getPropertyValue("--omd-sidebar-width")).toBe("230px")
  })

  it("clamps drag widths to 60% of the window", () => {
    vi.useFakeTimers()
    const { sidebar, sash, onResize, onCommit } = renderSash(230)
    fireEvent.pointerDown(sash, { pointerId: 1, clientX: 230 })
    fireEvent.pointerMove(sash, { pointerId: 1, clientX: 5000 })
    vi.advanceTimersByTime(16)
    expect(sidebar.style.getPropertyValue("--omd-sidebar-width")).toBe(`${VIEWPORT_MAX}px`)
    expect(onResize).not.toHaveBeenCalled()
    fireEvent.pointerUp(sash, { pointerId: 1, clientX: 5000 })
    expect(onCommit).toHaveBeenLastCalledWith(VIEWPORT_MAX)
  })

  it("ignores moves from other pointers", () => {
    vi.useFakeTimers()
    const { sidebar, sash, onResize } = renderSash(230)
    fireEvent.pointerDown(sash, { pointerId: 7, clientX: 230 })
    fireEvent.pointerMove(sash, { pointerId: 9, clientX: 800 })
    vi.advanceTimersByTime(16)
    expect(sidebar.style.getPropertyValue("--omd-sidebar-width")).toBe("230px")
    expect(onResize).not.toHaveBeenCalled()
    fireEvent.pointerUp(sash, { pointerId: 7, clientX: 230 })
  })

  it("resets to the default width on double-click", () => {
    const { sash, onReset } = renderSash(400)
    fireEvent.doubleClick(sash)
    expect(onReset).toHaveBeenCalledOnce()
  })

  it("adjusts by keyboard steps", () => {
    const { sash, onResize, onCommit } = renderSash(230)
    fireEvent.keyDown(sash, { key: "ArrowRight" })
    expect(onResize).toHaveBeenLastCalledWith(240)
    expect(onCommit).toHaveBeenLastCalledWith(240)
    // The width prop stays 230 in this test (no parent feedback), so each
    // keypress is one step away from 230, not from the previous keystroke.
    fireEvent.keyDown(sash, { key: "ArrowLeft" })
    expect(onResize).toHaveBeenLastCalledWith(220)
  })

  it("exposes separator semantics", () => {
    const { sash } = renderSash(230)
    expect(sash.getAttribute("role")).toBe("separator")
    expect(sash.getAttribute("aria-orientation")).toBe("vertical")
    expect(sash.getAttribute("aria-label")).toBeTruthy()
  })
})
