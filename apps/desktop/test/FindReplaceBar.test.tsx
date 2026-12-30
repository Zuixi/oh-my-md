import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { describe, expect, it, vi, afterEach } from "vitest"
import { FindReplaceBar } from "../src/FindReplaceBar"
import { initLocale, setLocale } from "../src/i18n"

function renderBar(overrides: Partial<Parameters<typeof FindReplaceBar>[0]> = {}) {
  const props = {
    open: true,
    query: "",
    replacement: "",
    caseSensitive: false,
    regex: false,
    wholeWord: false,
    patternError: null,
    replaceOpen: false,
    matchCount: 0,
    activeIndex: 0,
    onQuery: vi.fn(),
    onReplacement: vi.fn(),
    onCaseSensitive: vi.fn(),
    onRegex: vi.fn(),
    onWholeWord: vi.fn(),
    onNext: vi.fn(),
    onPrev: vi.fn(),
    onReplace: vi.fn(),
    onReplaceAll: vi.fn(),
    onClose: vi.fn(),
    ...overrides,
  }
  render(<FindReplaceBar {...props} />)
  return props
}

describe("FindReplaceBar", () => {
  afterEach(() => { void initLocale("en") })

  it("calls onQuery when the find input changes", () => {
    const { onQuery } = renderBar()
    fireEvent.change(screen.getByLabelText("Find"), { target: { value: "foo" } })
    expect(onQuery).toHaveBeenCalledWith("foo")
  })

  it("invokes onNext once for meta+g when the find input is focused", () => {
    const onNext = vi.fn()
    const onWindowNext = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && (event.key === "g" || event.key === "G")) {
        onNext()
      }
    }
    window.addEventListener("keydown", onWindowNext)
    try {
      renderBar({ onNext })
      fireEvent.keyDown(screen.getByLabelText("Find"), { key: "g", metaKey: true })
      expect(onNext).toHaveBeenCalledOnce()
    } finally {
      window.removeEventListener("keydown", onWindowNext)
    }
  })

  it("renders Chinese placeholders and aria-labels when locale is zh", async () => {
    await setLocale("zh")
    renderBar({ matchCount: 2, activeIndex: 0 })
    expect(screen.getByPlaceholderText("在文档中查找…")).toBeTruthy()
    expect(screen.getByLabelText("查找")).toBeTruthy()
    expect(screen.getByText("1 / 2")).toBeTruthy()
  })

  it("renders English placeholders and aria-labels when locale is en", () => {
    setLocale("en")
    renderBar({ matchCount: 2, activeIndex: 0 })
    expect(screen.getByPlaceholderText("Find in document…")).toBeTruthy()
    expect(screen.getByLabelText("Find")).toBeTruthy()
    expect(screen.getByText("1 of 2")).toBeTruthy()
  })

  it("renders the zero-match status when there are no matches", () => {
    setLocale("en")
    renderBar({ matchCount: 0, activeIndex: 0 })
    expect(screen.getByText("0 matches")).toBeTruthy()
  })

  it("renders the em-dash placeholder when the count is unavailable", () => {
    // over-scale 安全模式 tab 不跑全文扫描：matchCount 为 null 时显示占位而非 0。
    setLocale("en")
    renderBar({ matchCount: null, activeIndex: -1 })
    expect(screen.getByText("—")).toBeTruthy()
    expect(screen.queryByText("0 matches")).toBeNull()
  })

  it("toggles regex and whole-word and disables whole-word in regex mode", () => {
    setLocale("en")
    const { onRegex, onWholeWord } = renderBar()
    fireEvent.click(screen.getByLabelText("Regular expression"))
    expect(onRegex).toHaveBeenCalledWith(true)
    fireEvent.click(screen.getByLabelText("Whole word"))
    expect(onWholeWord).toHaveBeenCalledWith(true)

    cleanup()
    renderBar({ regex: true, wholeWord: true })
    expect((screen.getByLabelText("Whole word") as HTMLInputElement).disabled).toBe(true)
  })

  it("announces invalid regex patterns", () => {
    setLocale("en")
    renderBar({ regex: true, patternError: "Invalid regular expression" })
    expect(screen.getByRole("alert").textContent).toContain("Invalid regex")
  })

  it("disables replace input and actions in read-only mode", () => {
    setLocale("en")
    renderBar({ replaceOpen: true, readOnly: true })
    expect((screen.getByLabelText("Replace") as HTMLInputElement).disabled).toBe(true)
    expect((screen.getByRole("button", { name: "Replace" }) as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByRole("button", { name: "Replace all" }) as HTMLButtonElement).disabled).toBe(true)
    expect(screen.getByText("Read-only")).toBeTruthy()
  })

  it("ignores Enter and Escape while IME composition is active (isComposing or keyCode 229)", () => {
    const { onNext, onClose } = renderBar()
    const input = screen.getByLabelText("Find")
    fireEvent.keyDown(input, { key: "Enter", isComposing: true })
    fireEvent.keyDown(input, { key: "Enter", keyCode: 229 })
    fireEvent.keyDown(input, { key: "Escape", isComposing: true })
    fireEvent.keyDown(input, { key: "Escape", keyCode: 229 })
    expect(onNext).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
  })
})
