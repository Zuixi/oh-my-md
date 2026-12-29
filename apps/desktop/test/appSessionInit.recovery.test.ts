import { describe, expect, it, vi } from "vitest"
import { restoreDrafts, type AppSessionInitHost } from "../src/appSessionInit"
import type { DesktopServices } from "../src/desktopServices"
import { createFileSession, createSession, recoveryKey } from "../src/session"
import { DEFAULT_SETTINGS } from "../src/settings"
import { addTab, createWorkspace, type Workspace } from "../src/workspace"
import { versionFor } from "./fakeDisk"

const KEY_2 = recoveryKey(createSession(2))
const KEY_3 = recoveryKey(createSession(3))

function makeHost(
  services: Partial<DesktopServices>,
  options: {
    adopt?: ReturnType<typeof vi.fn>
    workspace?: Workspace
    ensureDraftTarget?: ReturnType<typeof vi.fn>
  } = {},
) {
  const ensureDraftTarget = options.ensureDraftTarget ?? vi.fn(async () => {})
  const adopt = options.adopt ?? vi.fn(() => null)
  const workspace = options.workspace ?? createWorkspace()
  const host = {
    services: services as DesktopServices,
    documentScaleRegistry: {} as unknown as AppSessionInitHost["documentScaleRegistry"],
    isMounted: () => true,
    applySpellcheck: () => {},
    applyAutoPair: () => {},
    getSettingsState: () => DEFAULT_SETTINGS,
    commitSettings: () => {},
    commitTheme: () => {},
    getWorkspace: () => workspace,
    commitWorkspace: () => {},
    getContents: () => "",
    setContents: () => {},
    resetTabDocument: () => true,
    ensureDraftTarget,
    adoptRecovery: adopt,
    syncDoc: () => {},
    markSessionRestored: () => {},
  } satisfies AppSessionInitHost
  return { host, adopt, ensureDraftTarget }
}

describe("draft recovery startup", () => {
  it("keeps offering records when deleting one fails", async () => {
    const clearRecovery = vi.fn()
      .mockRejectedValueOnce(new Error("locked"))
      .mockResolvedValue(undefined)
    const writeRecovery = vi.fn().mockResolvedValue(undefined)
    const workspace = addTab(addTab(createWorkspace(), createSession(2)), createSession(3))
    const { host, adopt, ensureDraftTarget } = makeHost({
      listRecoveries: async () => [
        { key: "_a.md", label: "/a.md", path: "/a.md" },
        { key: "untitled_main_2", label: "untitled_main_2", path: null },
      ],
      confirmRestore: () => true,
      readRecovery: async key => ({ path: key === "_a.md" ? "/a.md" : null, contents: "draft" }),
      writeRecovery,
      clearRecovery,
    }, { adopt: vi.fn().mockReturnValueOnce(2).mockReturnValueOnce(3), workspace })

    await restoreDrafts(host)

    expect(adopt).toHaveBeenCalledTimes(2)
    expect(adopt).toHaveBeenCalledWith({ key: "_a.md", path: "/a.md", contents: "draft" })
    expect(ensureDraftTarget).toHaveBeenCalledTimes(1)
    expect(ensureDraftTarget).toHaveBeenCalledWith("/a.md")
    expect(writeRecovery).toHaveBeenCalledTimes(2)
    expect(writeRecovery).toHaveBeenNthCalledWith(1, KEY_2, "/a.md", "draft", null)
    expect(writeRecovery).toHaveBeenNthCalledWith(2, KEY_3, null, "draft", null)
    expect(clearRecovery).toHaveBeenCalledTimes(2)
    expect(clearRecovery).toHaveBeenNthCalledWith(1, "_a.md")
    expect(clearRecovery).toHaveBeenNthCalledWith(2, "untitled_main_2")
  })

  it("retains an unreadable record and continues with the next one", async () => {
    const clearRecovery = vi.fn().mockResolvedValue(undefined)
    const readRecovery = vi.fn(async (key: string) => {
      if (key === "broken") throw new Error("unreadable")
      return { path: null, contents: "draft" }
    })
    const { host, adopt } = makeHost({
      listRecoveries: async () => [
        { key: "broken", label: "broken", path: null },
        { key: "untitled_main_2", label: "untitled_main_2", path: null },
      ],
      confirmRestore: () => true,
      readRecovery,
      clearRecovery,
    })

    await restoreDrafts(host)

    expect(adopt).toHaveBeenCalledTimes(1)
    expect(clearRecovery).not.toHaveBeenCalledWith("broken")
  })

  it("keeps a record the adopted tab already points at", async () => {
    const clearRecovery = vi.fn().mockResolvedValue(undefined)
    const writeRecovery = vi.fn().mockResolvedValue(undefined)
    const workspace = addTab(createWorkspace(), createSession(2))
    const { host } = makeHost({
      listRecoveries: async () => [
        { key: KEY_2, label: KEY_2, path: null },
      ],
      confirmRestore: () => true,
      readRecovery: async () => ({ path: null, contents: "draft" }),
      writeRecovery,
      clearRecovery,
    }, { adopt: vi.fn(() => 2), workspace })

    await restoreDrafts(host)

    expect(writeRecovery).not.toHaveBeenCalled()
    expect(clearRecovery).not.toHaveBeenCalled()
  })

  it("keeps offering records when loading a lazy draft target fails", async () => {
    const clearRecovery = vi.fn().mockResolvedValue(undefined)
    const ensureDraftTarget = vi.fn()
      .mockRejectedValueOnce(new Error("stat failed"))
      .mockResolvedValue(undefined)
    const { host, adopt } = makeHost({
      listRecoveries: async () => [
        { key: "_a.md", label: "/a.md", path: "/a.md" },
        { key: "_b.md", label: "/b.md", path: "/b.md" },
      ],
      confirmRestore: () => true,
      readRecovery: async key => ({
        path: key === "_a.md" ? "/a.md" : "/b.md",
        contents: "draft",
      }),
      clearRecovery,
    }, { adopt: vi.fn(() => null), ensureDraftTarget })

    await restoreDrafts(host)

    expect(ensureDraftTarget).toHaveBeenCalledTimes(2)
    expect(adopt).toHaveBeenCalledTimes(2)
  })

  it("keeps the old record when re-arming under the new key fails", async () => {
    const clearRecovery = vi.fn().mockResolvedValue(undefined)
    const writeRecovery = vi.fn().mockRejectedValue(new Error("disk full"))
    const workspace = addTab(createWorkspace(), createSession(2))
    const { host } = makeHost({
      listRecoveries: async () => [
        { key: "_a.md", label: "/a.md", path: "/a.md" },
      ],
      confirmRestore: () => true,
      readRecovery: async () => ({ path: "/a.md", contents: "draft" }),
      writeRecovery,
      clearRecovery,
    }, { adopt: vi.fn(() => 2), workspace })

    await restoreDrafts(host)

    expect(writeRecovery).toHaveBeenCalledWith(KEY_2, "/a.md", "draft", null)
    expect(clearRecovery).not.toHaveBeenCalled()
  })

  it("flags a crash draft whose file moved on since the draft was written", async () => {
    const tab = createFileSession(2, "/a.md", "agent", versionFor("/a.md", "agent"))
    const markRestartConflict = vi.fn()
    const olderFp = versionFor("/a.md", "older").fingerprint
    const { host } = makeHost({
      listRecoveries: async () => [{ key: "_a.md", label: "/a.md", path: "/a.md" }],
      confirmRestore: () => true,
      readRecovery: async () => ({
        path: "/a.md", contents: "draft", baseFingerprint: olderFp,
      }),
      writeRecovery: vi.fn().mockResolvedValue(undefined),
      clearRecovery: vi.fn().mockResolvedValue(undefined),
    }, { adopt: vi.fn(() => 2), workspace: addTab(createWorkspace(), tab) })

    await restoreDrafts({ ...host, markRestartConflict })

    expect(markRestartConflict).toHaveBeenCalledWith(
      2,
      { requestedPath: "/a.md", contents: "agent", version: versionFor("/a.md", "agent") },
      "draft",
      olderFp,
    )
  })

  it("does not flag a crash draft whose base still matches the disk", async () => {
    const tab = createFileSession(2, "/a.md", "disk", versionFor("/a.md", "disk"))
    const markRestartConflict = vi.fn()
    const { host } = makeHost({
      listRecoveries: async () => [{ key: "_a.md", label: "/a.md", path: "/a.md" }],
      confirmRestore: () => true,
      readRecovery: async () => ({
        path: "/a.md", contents: "draft", baseFingerprint: versionFor("/a.md", "disk").fingerprint,
      }),
      writeRecovery: vi.fn().mockResolvedValue(undefined),
      clearRecovery: vi.fn().mockResolvedValue(undefined),
    }, { adopt: vi.fn(() => 2), workspace: addTab(createWorkspace(), tab) })

    await restoreDrafts({ ...host, markRestartConflict })

    expect(markRestartConflict).not.toHaveBeenCalled()
  })
})
