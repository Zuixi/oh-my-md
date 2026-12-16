import { EditorState } from "@codemirror/state"
import type { EditorView } from "@codemirror/view"
import { describe, expect, it, vi } from "vitest"
import {
  blockSelectionOverlay,
  blockWidgetRange,
  mountedBlockWidgets,
  registerBlockWidget,
  unregisterBlockWidget,
} from "../src/decorations/blockSelectionOverlay"
import { BlockWidget } from "../src/decorations/blockWidget"
import { livePreviewField } from "../src/decorations/build"
import { Decoration } from "@codemirror/view"

class StubBlock extends BlockWidget {
  protected get cssClass() {
    return "omd-stub-block"
  }
  protected renderInto(el: HTMLElement) {
    el.textContent = this.src
  }
}

function makeStubView(
  specs: { from: number; to: number; tag: string; widget: BlockWidget }[],
  selection: { anchor: number; head: number },
  dom: HTMLElement,
): EditorView {
  const state = EditorState.create({
    doc: "x".repeat(Math.max(100, (specs[specs.length - 1]?.to ?? 0) + 10)),
    selection,
  })
  const fakeField = {
    specs: specs.map(s => ({
      from: s.from,
      to: s.to,
      tag: s.tag,
      deco: Decoration.replace({ widget: s.widget, block: true }),
    })),
    blockSpecs: specs.map(s => ({
      from: s.from,
      to: s.to,
      tag: s.tag,
      deco: Decoration.replace({ widget: s.widget, block: true }),
    })),
  }
  return {
    state: {
      ...state,
      selection: state.selection,
      field: (f: unknown) => (f === livePreviewField ? fakeField : undefined),
    },
    dom,
    posAtDOM: (el: Node) => {
      const pos = (el as HTMLElement).dataset.pos
      return pos ? Number(pos) : 0
    },
  } as unknown as EditorView
}

describe("blockSelectionOverlay O(M) lookup and blockWidgetRange", () => {
  it("short-circuits mountedBlockWidgets and overlay refresh when no widgets are registered", () => {
    const viewDom = document.createElement("div")
    document.body.appendChild(viewDom)
    const specs = Array.from({ length: 120 }, (_, i) => ({
      from: i * 10,
      to: i * 10 + 5,
      tag: "widget:block:hr",
      widget: new StubBlock("---", i * 10),
    }))
    const eqSpies = specs.map(s => vi.spyOn(s.widget, "eq"))
    const containsSpy = vi.spyOn(viewDom, "contains")
    const view = makeStubView(specs, { anchor: 0, head: 200 }, viewDom)
    try {
      expect(mountedBlockWidgets(view)).toEqual([])
      const pluginSpec = (blockSelectionOverlay as unknown as {
        create: (view: EditorView) => { update: (u: unknown) => void }
      }).create(view)
      pluginSpec.update({ view, selectionSet: true, docChanged: false, viewportChanged: false })
      for (const spy of eqSpies) expect(spy).not.toHaveBeenCalled()
      expect(containsSpy).not.toHaveBeenCalled()
    } finally {
      viewDom.remove()
    }
  })

  it("skips eq() and contains() scans across unmounted blocks when only trailing widgets are mounted", () => {
    const viewDom = document.createElement("div")
    document.body.appendChild(viewDom)
    const specs = Array.from({ length: 200 }, (_, i) => ({
      from: i * 10,
      to: i * 10 + 5,
      tag: "widget:block:hr",
      widget: new StubBlock(`block-${i}`, i * 10),
    }))
    const mountedIdx = 195
    const mountedDom = document.createElement("div")
    mountedDom.dataset.pos = String(specs[mountedIdx].from)
    viewDom.appendChild(mountedDom)

    const staleInstance = new StubBlock(`block-${mountedIdx}`, specs[mountedIdx].from)
    registerBlockWidget(staleInstance, mountedDom)
    const view = makeStubView(specs, { anchor: 0, head: 2000 }, viewDom)
    // Re-register with the view so it lives in viewWraps.
    unregisterBlockWidget(staleInstance)
    registerBlockWidget(staleInstance, mountedDom, view)

    const unmountedEqSpies = specs
      .filter((_, i) => i !== mountedIdx)
      .map(s => vi.spyOn(s.widget, "eq"))
    const staleEqSpy = vi.spyOn(staleInstance, "eq")

    try {
      const mounted = mountedBlockWidgets(view)
      expect(mounted).toHaveLength(1)
      expect(mounted[0].dom).toBe(mountedDom)
      expect(mounted[0].from).toBe(specs[mountedIdx].from)

      // Zero eq() calls on any of the 199 unmounted specs!
      const totalUnmountedEq = unmountedEqSpies.reduce((sum, spy) => sum + spy.mock.calls.length, 0)
      expect(totalUnmountedEq).toBe(0)
      expect(staleEqSpy.mock.calls.length).toBeLessThanOrEqual(2)
    } finally {
      unregisterBlockWidget(staleInstance)
      mountedDom.remove()
      viewDom.remove()
    }
  })

  it("resolves blockWidgetRange via identity and posAtDOM/eq without intermediate allocations", () => {
    const viewDom = document.createElement("div")
    document.body.appendChild(viewDom)
    const w0 = new StubBlock("a", 0)
    const w1 = new StubBlock("b", 20)
    const w1Updated = new StubBlock("b", 20)
    const dom1 = document.createElement("div")
    dom1.dataset.pos = "20"
    viewDom.appendChild(dom1)
    const view = makeStubView(
      [
        { from: 0, to: 5, tag: "widget:block:hr", widget: w0 },
        { from: 20, to: 25, tag: "widget:block:hr", widget: w1Updated },
      ],
      { anchor: 0, head: 0 },
      viewDom,
    )
    try {
      expect(blockWidgetRange(w0, view)).toEqual({ from: 0, to: 5 })
      expect(blockWidgetRange(w1, view, dom1)).toEqual({ from: 20, to: 25 })
    } finally {
      dom1.remove()
      viewDom.remove()
    }
  })
})
