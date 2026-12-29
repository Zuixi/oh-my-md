import { act, fireEvent, render, screen } from "@testing-library/react"
import { describe, expect, it, vi } from "vitest"
import { MergeReviewStatus } from "../src/MergeReviewStatus"
import { createDocumentStore } from "../src/documentStore"
import { createFileSession } from "../src/session"
import { createWorkspace, replaceTabs } from "../src/workspace"
import { versionFor } from "./fakeDisk"

function seededStore() {
  return createDocumentStore(replaceTabs(createWorkspace(), [
    createFileSession(1, "/a.md", "disk a", versionFor("/a.md", "disk a")),
  ]))
}

describe("MergeReviewStatus", () => {
  it("renders nothing until a merge is recorded", () => {
    render(<MergeReviewStatus store={seededStore()} />)

    expect(screen.queryByRole("button")).toBeNull()
  })

  it("shows the recorded merge with its wording", () => {
    const store = seededStore()
    render(<MergeReviewStatus store={store} />)

    act(() => {
      store.setMergeReview(1, { before: "a\n", after: "a\nagent\n", kind: "merged" })
    })
    expect(screen.getByRole("button", { name: "Merged external changes View" })).toBeTruthy()

    act(() => {
      store.setMergeReview(1, { before: "a\n", after: "a\nagent\n", kind: "restored" })
    })
    expect(screen.getByRole("button", {
      name: "Kept your saved text the external write left out View",
    })).toBeTruthy()

    act(() => {
      store.setMergeReview(1, { before: "a\nmine\n", after: "a\ntheirs\n", kind: "reloaded" })
    })
    expect(screen.getByRole("button", { name: "Loaded disk contents View" })).toBeTruthy()
  })

  it("opens the diff of the recorded merge", async () => {
    const store = seededStore()
    render(<MergeReviewStatus store={store} />)
    act(() => {
      store.setMergeReview(1, { before: "a\n", after: "a\nagent\n", kind: "merged" })
    })

    fireEvent.click(screen.getByRole("button", { name: "Merged external changes View" }))

    const diff = await screen.findByRole("region", { name: "Document differences" })
    expect(diff.textContent).toContain("agent")
    const dialog = screen.getByRole("dialog", { name: "Document differences" })
    expect(dialog.contains(document.activeElement)).toBe(true)
  })

  it("closes the modal, scrolls to the jumped line, and focuses the editor on jump", async () => {
    const store = seededStore()
    const dispatch = vi.fn()
    const focus = vi.fn()
    const fakeView = {
      state: {
        doc: {
          lines: 3,
          line: (n: number) => ({ from: (n - 1) * 4 }),
        },
      },
      dispatch,
      focus,
    } as unknown as import("@codemirror/view").EditorView
    render(<MergeReviewStatus store={store} getActiveView={() => fakeView} />)
    act(() => {
      store.setMergeReview(1, { before: "a\n", after: "a\nagent\n", kind: "merged" })
    })

    fireEvent.click(screen.getByRole("button", { name: "Merged external changes View" }))
    const jumpBtn = await screen.findByRole("button", { name: /Go to line/ })
    fireEvent.click(jumpBtn)

    expect(screen.queryByRole("dialog")).toBeNull()
    expect(dispatch).toHaveBeenCalledWith({
      selection: { anchor: 4 },
      scrollIntoView: true,
    })
    expect(focus).toHaveBeenCalled()
  })

  it("drops the entry when the review is cleared", () => {
    const store = seededStore()
    render(<MergeReviewStatus store={store} />)
    act(() => {
      store.setMergeReview(1, { before: "a\n", after: "a\nagent\n", kind: "merged" })
    })
    expect(screen.getByRole("button", { name: "Merged external changes View" })).toBeTruthy()

    act(() => { store.clearMergeReview(1) })

    expect(screen.queryByRole("button")).toBeNull()
  })
})
