import { EditorState, Text } from "@codemirror/state"
import type { EditorView } from "@codemirror/view"
import { describe, expect, it, vi } from "vitest"
import {
  editorPerformancePolicy, performancePolicyExtension,
  SAFE_PERFORMANCE_POLICY, STANDARD_PERFORMANCE_POLICY,
  WINDOWED_LIVE_MIN_LINES, WINDOWED_PERFORMANCE_POLICY,
} from "@omd/engine"
import { createDocumentScaleRegistry } from "../src/documentScaleRegistry"
import {
  createEditorScalePolicyApplier,
  type LargeDocNotice,
} from "../src/editorScalePolicy"

const THRESHOLDS = { safeModeLines: 50_000, safeModeBytes: 8_000_000 }

interface FakeView {
  state: EditorState
  dispatch(spec: Parameters<EditorState["update"]>[0]): void
}

/** A view whose state is a real `EditorState`, mounted the way `Editor.ts`
 *  mounts it, so the compartment reconfigure lands in the state. */
function makeView(doc: string | Text): FakeView {
  const view: FakeView = {
    state: EditorState.create({ doc, extensions: [performancePolicyExtension(null)] }),
    dispatch(spec) {
      view.state = view.state.update(spec).state
    },
  }
  return view
}

function makeApplier() {
  const registry = createDocumentScaleRegistry(THRESHOLDS)
  const notices: Array<LargeDocNotice | null> = []
  const requestStats = vi.fn()
  const apply = createEditorScalePolicyApplier({
    registry,
    setNotice: notice => notices.push(notice),
    requestStats,
  })
  return { registry, apply, notices, requestStats }
}

function bigDoc(lines: number): string {
  return Array.from({ length: lines }, (_, i) => `line ${i}`).join("\n")
}

describe("editor scale policy applier", () => {
  it("pushes the safe policy into the view that is over the line threshold", () => {
    const { apply, notices, requestStats } = makeApplier()
    const view = makeView(bigDoc(THRESHOLDS.safeModeLines + 10))
    apply(view as unknown as EditorView, 1)
    expect(editorPerformancePolicy(view.state)).toEqual(SAFE_PERFORMANCE_POLICY)
    expect(notices[notices.length - 1]).toMatchObject({ sessionId: 1, safeMode: true })
    expect(requestStats).toHaveBeenCalled()
  })

  it("pushes the standard policy into a small view and clears the notice", () => {
    const { apply, notices } = makeApplier()
    const view = makeView("small")
    apply(view as unknown as EditorView, 1)
    expect(editorPerformancePolicy(view.state)).toEqual(STANDARD_PERFORMANCE_POLICY)
    expect(notices[notices.length - 1]).toBeNull()
  })

  it("keeps each view's policy independent of the other views", () => {
    const { registry, apply } = makeApplier()
    const big = makeView(bigDoc(THRESHOLDS.safeModeLines + 10))
    const small = makeView("small")
    apply(big as unknown as EditorView, 1)
    apply(small as unknown as EditorView, 2)
    expect(registry.performancePolicy(1)).toEqual(SAFE_PERFORMANCE_POLICY)
    expect(registry.performancePolicy(2)).toEqual(STANDARD_PERFORMANCE_POLICY)
    expect(editorPerformancePolicy(big.state)).toEqual(SAFE_PERFORMANCE_POLICY)
    expect(editorPerformancePolicy(small.state)).toEqual(STANDARD_PERFORMANCE_POLICY)
  })

  it("treats a read-only tab as safe mode and reports the read-only notice", () => {
    const { registry, apply, notices } = makeApplier()
    registry.setReadOnly(3, true)
    const view = makeView("small")
    apply(view as unknown as EditorView, 3)
    expect(editorPerformancePolicy(view.state)).toEqual(SAFE_PERFORMANCE_POLICY)
    expect(notices[notices.length - 1]).toMatchObject({ sessionId: 3, safeMode: true, readonly: true })
  })

  it("does not dispatch when the view already carries the required policy", () => {
    const { apply } = makeApplier()
    const view = makeView("small")
    const baseline = view.state
    apply(view as unknown as EditorView, 1)
    const afterFirst = view.state
    apply(view as unknown as EditorView, 1)
    // Second application is a no-op: the facet already matches, so no reconfigure.
    expect(view.state).toBe(afterFirst)
    expect(afterFirst.doc).toBe(baseline.doc)
  })

  // The materialize tick uses `refresh`: a document that grows into the windowed
  // tier must pick up the tighter policy immediately, without a notice/stats
  // round trip (that would re-render the app on every 250 ms materialize).
  it("refreshes a view that grows into the windowed tier without notifying", () => {
    const { apply, notices, requestStats } = makeApplier()
    const view = makeView("small")
    apply(view as unknown as EditorView, 1)
    expect(editorPerformancePolicy(view.state)).toEqual(STANDARD_PERFORMANCE_POLICY)
    const noticeCount = notices.length
    const statsCalls = requestStats.mock.calls.length

    view.state = EditorState.create({
      doc: bigDoc(WINDOWED_LIVE_MIN_LINES + 1),
      extensions: [performancePolicyExtension(STANDARD_PERFORMANCE_POLICY)],
    })
    apply.refresh(view as unknown as EditorView, 1)

    expect(editorPerformancePolicy(view.state)).toEqual(WINDOWED_PERFORMANCE_POLICY)
    expect(notices.length).toBe(noticeCount)
    expect(requestStats.mock.calls.length).toBe(statsCalls)

    // Safe mode is user-visible: crossing it still reports the notice.
    view.state = EditorState.create({
      doc: bigDoc(THRESHOLDS.safeModeLines + 1),
      extensions: [performancePolicyExtension(WINDOWED_PERFORMANCE_POLICY)],
    })
    apply.refresh(view as unknown as EditorView, 1)
    expect(editorPerformancePolicy(view.state)).toEqual(SAFE_PERFORMANCE_POLICY)
    expect(notices[notices.length - 1]).toMatchObject({ sessionId: 1, safeMode: true })
    expect(requestStats.mock.calls.length).toBe(statsCalls + 1)
  })

  it("keeps an unchanged refresh render-free and tolerates a missing view", () => {
    const { apply, notices, requestStats } = makeApplier()
    const view = makeView(bigDoc(10))
    apply(view as unknown as EditorView, 1)
    const state = view.state
    const noticeCount = notices.length
    const statsCalls = requestStats.mock.calls.length

    apply.refresh(view as unknown as EditorView, 1)
    expect(view.state).toBe(state)
    expect(notices.length).toBe(noticeCount)
    expect(requestStats.mock.calls.length).toBe(statsCalls)

    apply.refresh(undefined, 1)
    expect(view.state).toBe(state)
    expect(notices.length).toBe(noticeCount)
  })

  it("emits largeDocNotice when typing crosses LARGE_DOC_LINES and keeps per-tab notices isolated", () => {
    const registry = createDocumentScaleRegistry(THRESHOLDS)
    const noticesByTab: Record<number, LargeDocNotice | null> = {}
    const requestStats = vi.fn()
    const apply = createEditorScalePolicyApplier({
      registry,
      setNotice: (notice, tabId) => {
        const key = tabId ?? notice?.sessionId
        if (key !== undefined) noticesByTab[key] = notice
      },
      requestStats,
    })

    const view1 = makeView(bigDoc(10))
    apply(view1 as unknown as EditorView, 1)
    expect(noticesByTab[1]).toBeNull()

    // Grow tab 1 past LARGE_DOC_LINES (30_000) while still below SAFE_MODE_LINES (50_000).
    view1.state = EditorState.create({
      doc: bigDoc(30_001),
      extensions: [performancePolicyExtension(STANDARD_PERFORMANCE_POLICY)],
    })
    apply.refresh(view1 as unknown as EditorView, 1)
    expect(noticesByTab[1]).toMatchObject({ sessionId: 1, lines: 30_001, safeMode: false })

    // Opening a small tab 2 must not wipe tab 1's largeDocNotice.
    const view2 = makeView("small")
    apply(view2 as unknown as EditorView, 2)
    expect(noticesByTab[2]).toBeNull()
    expect(noticesByTab[1]).toMatchObject({ sessionId: 1, lines: 30_001, safeMode: false })
  })
})
