// @vitest-environment happy-dom
import { describe, expect, it } from "vitest"
import {
  IDENTITY_TRANSFORM,
  LIGHTBOX_MAX_SCALE,
  LIGHTBOX_MIN_SCALE,
  LIGHTBOX_MIN_VISIBLE_PX,
  LIGHTBOX_MOUSE_WHEEL_MIN_DELTA_PX,
  LIGHTBOX_PINCH_SENSITIVITY,
  LIGHTBOX_WHEEL_FINE_MULTIPLIER,
  LIGHTBOX_WHEEL_SENSITIVITY,
  LIGHTBOX_ZOOM_STEP,
  applyWheelGesture,
  clampPan,
  clampScale,
  fitScale,
  fitWidthScale,
  fitWidthTransform,
  normalizeLightboxSvgElement,
  panBy,
  serializeSvgForClipboard,
  wheelZoomScale,
  zoomAtPoint,
} from "../src/lightboxTransform"

describe("lightboxTransform", () => {
  it("clamps scale to configured min/max bounds and handles non-finite inputs", () => {
    expect(clampScale(0.01)).toBe(LIGHTBOX_MIN_SCALE)
    expect(clampScale(99)).toBe(LIGHTBOX_MAX_SCALE)
    expect(clampScale(2.5)).toBe(2.5)
    expect(clampScale(Number.NaN)).toBe(1)
    expect(clampScale(Number.POSITIVE_INFINITY)).toBe(1)
  })

  it("keeps the focal point anchored during zoomAtPoint", () => {
    const start = { scale: 1, x: 0, y: 0 }
    const zoomed = zoomAtPoint(start, 2, 100, -50)
    // A point at (100, -50) in stage coordinates maps to content coord (100, -50) at scale 1.
    // After scaling to 2x with translation (-100, 50), 2 * 100 + (-100) = 100, 2 * (-50) + 50 = -50.
    expect(zoomed).toEqual({ scale: 2, x: -100, y: 50 })

    // Zooming again around the same focal point preserves it
    const zoomedAgain = zoomAtPoint(zoomed, 4, 100, -50)
    expect(zoomedAgain.scale).toBe(4)
    expect(100 * 4 + zoomedAgain.x).toBeCloseTo(100)
    expect(-50 * 4 + zoomedAgain.y).toBeCloseTo(-50)
  })

  it("returns the same transform reference when scale is unchanged", () => {
    const atMax = { scale: LIGHTBOX_MAX_SCALE, x: 10, y: 20 }
    expect(zoomAtPoint(atMax, LIGHTBOX_MAX_SCALE + 2, 0, 0)).toBe(atMax)
  })

  it("pans by delta offsets and returns same reference on zero delta", () => {
    expect(panBy(IDENTITY_TRANSFORM, 0, 0)).toBe(IDENTITY_TRANSFORM)
    expect(panBy({ scale: 2, x: 10, y: -5 }, 15, 25)).toEqual({ scale: 2, x: 25, y: 20 })
  })

  it("zooms gradually on standard wheel notches and finely with Shift (including OS axis swap)", () => {
    expect(LIGHTBOX_ZOOM_STEP).toBeCloseTo(1.1)
    // Standard 100 px notch changes scale by <= 10% (~8.3% in, ~7.7% out).
    const zoomOut100 = wheelZoomScale(1, 100)
    const zoomIn100 = wheelZoomScale(1, -100)
    expect(zoomOut100).toBeGreaterThanOrEqual(0.9)
    expect(zoomOut100).toBeLessThan(0.95)
    expect(zoomIn100).toBeGreaterThan(1.05)
    expect(zoomIn100).toBeLessThanOrEqual(1.1)

    // Shift+wheel fine mode (~2% per 100 px notch), both normal deltaY and OS-swapped deltaX.
    const fineY = applyWheelGesture(
      IDENTITY_TRANSFORM,
      { deltaX: 0, deltaY: -100, ctrlKey: false, shiftKey: true, deltaMode: 0 },
      40,
      -20,
    )
    const expectedFine = wheelZoomScale(1, -100, LIGHTBOX_WHEEL_SENSITIVITY * LIGHTBOX_WHEEL_FINE_MULTIPLIER)
    expect(fineY.scale).toBeCloseTo(expectedFine)
    expect(fineY.scale).toBeGreaterThan(1.01)
    expect(fineY.scale).toBeLessThan(1.035)
    // Focal point stays anchored under pointer.
    expect(40 * fineY.scale + fineY.x).toBeCloseTo(40)
    expect(-20 * fineY.scale + fineY.y).toBeCloseTo(-20)

    const fineSwappedX = applyWheelGesture(
      IDENTITY_TRANSFORM,
      { deltaX: -100, deltaY: 0, ctrlKey: false, shiftKey: true, deltaMode: 0 },
      0,
      0,
    )
    expect(fineSwappedX.scale).toBeCloseTo(expectedFine)

    // Line-mode Shift-swapped wheel (deltaMode === 1, deltaY === 0, deltaX !== 0).
    const fineLineSwappedX = applyWheelGesture(
      IDENTITY_TRANSFORM,
      { deltaX: -3, deltaY: 0, ctrlKey: false, shiftKey: true, deltaMode: 1 },
      0,
      0,
    )
    expect(fineLineSwappedX.scale).toBeCloseTo(
      wheelZoomScale(1, -3 * 16, LIGHTBOX_WHEEL_SENSITIVITY * LIGHTBOX_WHEEL_FINE_MULTIPLIER),
    )

    // Clamps prevent overshoot at both bounds.
    expect(wheelZoomScale(LIGHTBOX_MAX_SCALE, -1000)).toBe(LIGHTBOX_MAX_SCALE)
    expect(wheelZoomScale(LIGHTBOX_MIN_SCALE, 1000)).toBe(LIGHTBOX_MIN_SCALE)
  })

  it("computes fitWidthScale and fitWidthTransform respecting padding, top alignment, and clamps", () => {
    // Wide 2000px diagram in 1096px viewport -> avail 1000px -> scale 0.5
    expect(fitWidthScale(2000, 1096)).toBeCloseTo(0.5)
    // Narrow 50px diagram in 1096px viewport -> 1000/50 = 20 -> clamped to LIGHTBOX_MAX_SCALE
    expect(fitWidthScale(50, 1096)).toBe(LIGHTBOX_MAX_SCALE)
    // Very wide 10000px diagram -> clamped to LIGHTBOX_MIN_SCALE
    expect(fitWidthScale(10000, 1096)).toBe(LIGHTBOX_MIN_SCALE)
    // Zero dimensions degrade safely to 1
    expect(fitWidthScale(0, 1096)).toBe(1)

    // Short wide diagram stays vertically centered (y === 0).
    expect(fitWidthTransform({ width: 2000, height: 400 }, { width: 1096, height: 796 }))
      .toEqual({ scale: 0.5, x: 0, y: 0 })

    // Tall vertical diagram aligns its top edge to the stage padding instead of landing mid-diagram.
    // availW = 1000 -> scale = 2; scaledH = 1000 * 2 = 2000; availH = 700 -> y = (2000 - 700) / 2 = 650.
    expect(fitWidthTransform({ width: 500, height: 1000 }, { width: 1096, height: 796 }))
      .toEqual({ scale: 2, x: 0, y: 650 })
  })

  it("pans a whole trackpad swipe and zooms pinch, mouse wheel, and Cmd+scroll", () => {
    // One continuous two-finger swipe reports `deltaX: 0` on some frames and a
    // fractional `deltaX` on others. Both frames must pan, or the modal
    // oscillates between zoom and pan mid-gesture.
    const swipeStart = applyWheelGesture(
      IDENTITY_TRANSFORM,
      { deltaX: 0, deltaY: -10, ctrlKey: false, deltaMode: 0 },
      0,
      0,
    )
    expect(swipeStart).toEqual({ scale: 1, x: 0, y: 10 })
    const swipeNext = applyWheelGesture(
      swipeStart,
      { deltaX: 1.5, deltaY: -10, ctrlKey: false, deltaMode: 0 },
      0,
      0,
    )
    expect(swipeNext).toEqual({ scale: 1, x: -1.5, y: 20 })

    // Notched mouse wheel: integer pixel delta at/above the threshold, no deltaX.
    const wheel = applyWheelGesture(
      IDENTITY_TRANSFORM,
      { deltaX: 0, deltaY: -120, ctrlKey: false, deltaMode: 0 },
      0,
      0,
    )
    expect(wheel.scale).toBeCloseTo(wheelZoomScale(1, -120))
    expect(wheel.scale).toBeGreaterThan(1)

    // One notch below the threshold, and fractional pixel deltas, stay pans.
    const belowThreshold = applyWheelGesture(
      IDENTITY_TRANSFORM,
      { deltaX: 0, deltaY: -(LIGHTBOX_MOUSE_WHEEL_MIN_DELTA_PX - 1), ctrlKey: false, deltaMode: 0 },
      0,
      0,
    )
    expect(belowThreshold.scale).toBe(1)
    const fractional = applyWheelGesture(
      IDENTITY_TRANSFORM,
      { deltaX: 0, deltaY: -120.5, ctrlKey: false, deltaMode: 0 },
      0,
      0,
    )
    expect(fractional.scale).toBe(1)

    // Line-mode wheel zooms even with a small line delta.
    const lineWheel = applyWheelGesture(
      IDENTITY_TRANSFORM,
      { deltaX: 0, deltaY: -3, ctrlKey: false, deltaMode: 1 },
      0,
      0,
    )
    expect(lineWheel.scale).toBeGreaterThan(1)

    // Trackpad pinch and Cmd+scroll zoom with pinch sensitivity.
    const pinch = applyWheelGesture(
      IDENTITY_TRANSFORM,
      { deltaX: 0, deltaY: -10, ctrlKey: true, deltaMode: 0 },
      0,
      0,
    )
    expect(pinch.scale).toBeCloseTo(wheelZoomScale(1, -10, LIGHTBOX_PINCH_SENSITIVITY))
    expect(pinch.scale).toBeGreaterThan(wheelZoomScale(1, -10, LIGHTBOX_WHEEL_SENSITIVITY))
    const cmdScroll = applyWheelGesture(
      IDENTITY_TRANSFORM,
      { deltaX: 0, deltaY: -10, ctrlKey: false, metaKey: true, deltaMode: 0 },
      0,
      0,
    )
    expect(cmdScroll.scale).toBeCloseTo(pinch.scale)
  })

  it("clamps pan so at least LIGHTBOX_MIN_VISIBLE_PX stays reachable in viewport", () => {
    const content = { width: 400, height: 200 }
    const viewport = { width: 1000, height: 800 }
    const maxX = viewport.width / 2 + content.width / 2 - LIGHTBOX_MIN_VISIBLE_PX
    const maxY = viewport.height / 2 + content.height / 2 - LIGHTBOX_MIN_VISIBLE_PX

    expect(clampPan({ scale: 1, x: 9999, y: -9999 }, content, viewport)).toEqual({
      scale: 1,
      x: maxX,
      y: -maxY,
    })
    const inside = { scale: 1, x: 50, y: -30 }
    expect(clampPan(inside, content, viewport)).toBe(inside)
  })

  it("computes fitScale respecting viewport padding and maxAutoScale", () => {
    // Wide 2000x500 diagram in 1096x896 viewport -> available 1000x800 -> scale 0.5
    expect(fitScale(2000, 500, 1096, 896, 1)).toBeCloseTo(0.5)
    // Small 200x100 image does not upscale past 1
    expect(fitScale(200, 100, 1096, 896, 1)).toBe(1)
    // Vector diagram may auto-scale up to 1.5
    expect(fitScale(200, 100, 1096, 896, 1.5)).toBe(1.5)
    // Zero dimensions degrade safely to 1
    expect(fitScale(0, 100, 1096, 896)).toBe(1)
  })

  it("normalizes a live Mermaid SVG element by stripping max-width and applying viewBox dimensions", () => {
    const host = document.createElement("div")
    host.innerHTML = '<svg id="omd-lb-1" style="max-width: 600px; background: transparent;" viewBox="0 0 1200 400"><foreignObject><div>Line 1<br>Line 2<hr></div></foreignObject></svg>'
    const svg = host.querySelector("svg")!

    const size = normalizeLightboxSvgElement(svg)
    expect(size).toEqual({ width: 1200, height: 400 })
    expect(svg.getAttribute("width")).toBe("1200")
    expect(svg.getAttribute("height")).toBe("400")
    expect(svg.getAttribute("style")).not.toContain("max-width")
    expect(svg.getAttribute("style")).toContain("background: transparent")

    // Clipboard export produces standalone XML with self-closing XHTML void tags.
    const exported = serializeSvgForClipboard(svg)
    expect(exported).toContain('width="1200"')
    expect(exported).toContain('height="400"')
    expect(exported).not.toContain("max-width")
  })

  it("returns null intrinsic size when viewBox and numeric dimensions are missing", () => {
    const host = document.createElement("div")
    host.innerHTML = '<svg width="100%" height="100%"></svg>'
    const svg = host.querySelector("svg")!
    expect(normalizeLightboxSvgElement(svg)).toBeNull()
  })
})
