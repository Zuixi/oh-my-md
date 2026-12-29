import { describe, expect, it } from "vitest"
import { classifyUpdateError, UpdateSaveTimeoutError } from "../src/updateProgress"

describe("classifyUpdateError", () => {
  it("classifies readiness save timeouts and timeout throws as flushTimeout rather than network", () => {
    expect(classifyUpdateError(new UpdateSaveTimeoutError(), "readiness")).toBe("flushTimeout")
    expect(classifyUpdateError(new Error("save operation timed out"), "readiness")).toBe("flushTimeout")
    expect(classifyUpdateError(new Error("prepare_update_restart timeout"), "readiness")).toBe("flushTimeout")
  })

  it("never misclassifies non-timeout local readiness failures as network or download", () => {
    expect(
      classifyUpdateError(new Error("EACCES: C:\\Users\\me\\Downloads\\note.md"), "readiness"),
    ).toBe("unknown")
    expect(
      classifyUpdateError(new Error("connection dropped while saving local file"), "readiness"),
    ).toBe("unknown")
  })

  it("classifies check, download, signature, and install failures by error and stage", () => {
    expect(classifyUpdateError(new Error("request timed out"), "check")).toBe("network")
    expect(classifyUpdateError(new Error("request timed out"), "download")).toBe("network")
    expect(classifyUpdateError(new Error("invalid manifest json"), "check")).toBe("manifest")
    expect(classifyUpdateError(new Error("minisign verify failed"), "install")).toBe("signature")
    expect(classifyUpdateError(new Error("installer returned exit code 1"), "install")).toBe("install")
    expect(
      classifyUpdateError(new Error("an update download or install is already in progress"), "install"),
    ).toBe("install")
    expect(classifyUpdateError(new Error("update install failed: connection timeout"), "install")).toBe("install")
  })
})
