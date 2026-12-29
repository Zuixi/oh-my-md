import { describe, expect, it } from "vitest"
import { t } from "../src/i18n"
import { projectStatusBarPill } from "../src/updatePresentation"

const UPDATE = { version: "0.2.0", notes: "" } as const

describe("updatePresentation StatusBar pill", () => {
  it("projects distinct labels for available, downloaded, blocked, saving, installed, and readiness failure", () => {
    expect(projectStatusBarPill({ kind: "idle" }, true, t)).toBeNull()
    expect(projectStatusBarPill({ kind: "available", update: UPDATE, installSupported: true }, false, t)).toBeNull()

    expect(projectStatusBarPill({ kind: "available", update: UPDATE, installSupported: true }, true, t)).toEqual({
      indicator: "dot",
      label: "Update v0.2.0",
      accent: true,
    })

    expect(projectStatusBarPill({ kind: "downloaded", update: UPDATE }, true, t)).toEqual({
      indicator: "dot",
      label: "Update v0.2.0 ready",
      accent: true,
    })

    expect(
      projectStatusBarPill(
        {
          kind: "blocked",
          update: UPDATE,
          reasons: [{ tabId: 1, displayName: "a.md", reason: "dirtyDocument" }],
        },
        true,
        t,
      ),
    ).toEqual({
      indicator: "dot",
      label: "Save to update v0.2.0",
      accent: true,
    })

    expect(
      projectStatusBarPill(
        {
          kind: "blocked",
          update: UPDATE,
          reasons: [{ tabId: 1, displayName: "a.md", reason: "dirtyDocument" }],
          saving: true,
        },
        true,
        t,
      ),
    ).toEqual({
      indicator: "spinner",
      label: "Saving…",
    })

    expect(
      projectStatusBarPill(
        {
          kind: "blocked",
          update: UPDATE,
          reasons: [{ tabId: 1, displayName: "a.md", reason: "dirtyDocument" }],
          afterInstall: true,
        },
        true,
        t,
      ),
    ).toEqual({
      indicator: "dot",
      label: "Save to restart v0.2.0",
      accent: true,
    })

    expect(
      projectStatusBarPill(
        { kind: "failed", stage: "readiness", failure: "flushTimeout", retryable: true },
        true,
        t,
      ),
    ).toEqual({
      indicator: "dot",
      label: "Update needs attention",
      accent: true,
    })

    expect(
      projectStatusBarPill(
        { kind: "failed", stage: "readiness", failure: "unknown", retryable: false },
        true,
        t,
      ),
    ).toBeNull()

    expect(
      projectStatusBarPill(
        { kind: "failed", stage: "install", failure: "install", retryable: true },
        true,
        t,
      ),
    ).toBeNull()

    expect(
      projectStatusBarPill(
        { kind: "failed", stage: "install", failure: "signature", retryable: false },
        true,
        t,
      ),
    ).toBeNull()
  })
})
