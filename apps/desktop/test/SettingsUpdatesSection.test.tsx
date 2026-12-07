import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"
import { SettingsModal } from "../src/SettingsModal"
import { DEFAULT_SETTINGS } from "../src/settings"
import { initLocale } from "../src/i18n"

describe("Settings > Updates section", () => {
  afterEach(() => initLocale("en"))

  it("renders current version, auto-check switch, last checked, and Check now button", async () => {
    const onSave = vi.fn()
    const onCheckForUpdates = vi.fn()
    render(
      <SettingsModal
        isOpen={true}
        settings={DEFAULT_SETTINGS}
        onSave={onSave}
        onClose={vi.fn()}
        getAppVersion={vi.fn(async () => "0.1.5")}
        updateStatus={{ bannerHidden: false, checking: false, busy: false, lastCheckedAtMs: null }}
        onCheckForUpdates={onCheckForUpdates}
      />,
    )

    expect(screen.getByRole("heading", { name: "Updates" })).toBeTruthy()
    await waitFor(() => expect(screen.getByText("v0.1.5")).toBeTruthy())
    expect(screen.getByText("Never")).toBeTruthy()

    const autoCheck = screen.getByLabelText("Check for updates automatically") as HTMLInputElement
    expect(autoCheck.checked).toBe(true)
    fireEvent.click(autoCheck)
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ autoCheckUpdates: false }))

    const checkBtn = screen.getByRole("button", { name: "Check now" }) as HTMLButtonElement
    expect(checkBtn.disabled).toBe(false)
    fireEvent.click(checkBtn)
    expect(onCheckForUpdates).toHaveBeenCalledTimes(1)
  })

  it("disables Check now and shows Checking… while a check is in flight", () => {
    render(
      <SettingsModal
        isOpen={true}
        settings={DEFAULT_SETTINGS}
        onSave={vi.fn()}
        onClose={vi.fn()}
        updateStatus={{ bannerHidden: false, checking: true, busy: true, lastCheckedAtMs: 1_700_000_000_000 }}
        onCheckForUpdates={vi.fn()}
      />,
    )

    const button = screen.getByRole("button", { name: "Checking…" }) as HTMLButtonElement
    expect(button.disabled).toBe(true)
    expect(screen.queryByText("Never")).toBeNull()
  })

  it("disables Check now when another update operation is busy (e.g. downloading)", () => {
    render(
      <SettingsModal
        isOpen={true}
        settings={DEFAULT_SETTINGS}
        onSave={vi.fn()}
        onClose={vi.fn()}
        updateStatus={{ bannerHidden: false, checking: false, busy: true, lastCheckedAtMs: 1_700_000_000_000 }}
        onCheckForUpdates={vi.fn()}
      />,
    )

    const button = screen.getByRole("button", { name: "Check now" }) as HTMLButtonElement
    expect(button.disabled).toBe(true)
  })
})
