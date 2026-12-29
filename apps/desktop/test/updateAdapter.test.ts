import { beforeEach, describe, expect, it, vi } from "vitest"
import {
  createTauriUpdateAdapter,
  type AdapterDownloadEvent,
  type RustUpdateDownloadEvent,
  type UpdateCheckInfo,
} from "../src/updateAdapter"

const { invokeMock, createdChannels } = vi.hoisted(() => ({
  invokeMock: vi.fn(),
  createdChannels: [] as Array<{ onmessage?: (event: RustUpdateDownloadEvent) => void }>,
}))

vi.mock("@tauri-apps/api/core", () => ({
  invoke: invokeMock,
  Channel: class MockChannel {
    onmessage?: (event: RustUpdateDownloadEvent) => void
    constructor() {
      createdChannels.push(this)
    }
  },
}))

function fakeCheckInfo(overrides: Partial<UpdateCheckInfo> = {}): UpdateCheckInfo {
  return {
    currentVersion: "0.0.1",
    version: "0.1.1",
    notes: "Bug fixes and reliability improvements.",
    publishedAt: "2026-09-10T10:00:00Z",
    cachedBytes: 0,
    ...overrides,
  }
}

beforeEach(() => {
  invokeMock.mockReset()
  createdChannels.length = 0
})

describe("createTauriUpdateAdapter", () => {
  it("resolves null when update_check reports no update", async () => {
    invokeMock.mockResolvedValueOnce(null)

    await expect(createTauriUpdateAdapter().check()).resolves.toBeNull()
    expect(invokeMock).toHaveBeenCalledWith("update_check")
  })

  it("projects Rust UpdateCheckInfo metadata, cachedBytes, and alreadyDownloaded onto AdapterUpdate", async () => {
    invokeMock.mockResolvedValueOnce(fakeCheckInfo({ cachedBytes: 4096, alreadyDownloaded: true }))

    const update = await createTauriUpdateAdapter().check()

    expect(update).not.toBeNull()
    expect(update!.currentVersion).toBe("0.0.1")
    expect(update!.version).toBe("0.1.1")
    expect(update!.notes).toBe("Bug fixes and reliability improvements.")
    expect(update!.publishedAt).toBe("2026-09-10T10:00:00Z")
    expect(update!.cachedBytes).toBe(4096)
    expect(update!.alreadyDownloaded).toBe(true)
  })

  it("defaults notes to an empty string when omitted", async () => {
    invokeMock.mockResolvedValueOnce(
      fakeCheckInfo({ notes: undefined as unknown as string, publishedAt: undefined }),
    )

    const update = await createTauriUpdateAdapter().check()

    expect(update!.notes).toBe("")
    expect(update!.publishedAt).toBeUndefined()
  })

  it("maps connecting Channel events", async () => {
    const events = await driveDownloadEvents([
      { kind: "connecting", downloaded: 1024 },
    ])

    expect(events).toEqual([{ kind: "connecting", downloaded: 1024 }])
  })

  it("maps progress Channel events to snapshot events with resumed flag", async () => {
    const events = await driveDownloadEvents([
      { kind: "progress", downloaded: 2048, total: 4096, resumed: true },
    ])

    expect(events).toEqual([
      { kind: "snapshot", downloaded: 2048, total: 4096, resumed: true },
    ])
  })

  it("maps verifying and finished Channel events", async () => {
    const events = await driveDownloadEvents([
      { kind: "verifying", downloaded: 4096, total: 4096 },
      { kind: "finished", downloaded: 4096, total: 4096 },
    ])

    expect(events).toEqual([
      { kind: "verifying", downloaded: 4096, total: 4096 },
      { kind: "finished" },
    ])
  })

  it("passes the Channel as onEvent to update_download and forwards generation when present", async () => {
    invokeMock
      .mockResolvedValueOnce(fakeCheckInfo({ generation: 9 }))
      .mockResolvedValueOnce(undefined)

    const update = await createTauriUpdateAdapter().check()
    await update!.download(() => {})

    expect(invokeMock).toHaveBeenLastCalledWith("update_download", {
      onEvent: createdChannels[0],
      generation: 9,
    })
  })

  it("omits generation on update_download and update_install when the check info omits it", async () => {
    invokeMock
      .mockResolvedValueOnce(fakeCheckInfo({ generation: undefined }))
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce(undefined)

    const update = await createTauriUpdateAdapter().check()
    await update!.download(() => {})
    await update!.install()

    expect(invokeMock).toHaveBeenNthCalledWith(2, "update_download", {
      onEvent: createdChannels[0],
    })
    expect(invokeMock).toHaveBeenNthCalledWith(3, "update_install")
  })

  it("delegates cancelDownload, install, and close (with generation) to narrow Rust commands", async () => {
    invokeMock
      .mockResolvedValueOnce(fakeCheckInfo({ generation: 7 }))
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce(undefined)

    const update = await createTauriUpdateAdapter().check()
    await update!.cancelDownload?.()
    await update!.install()
    await update!.close()

    expect(invokeMock).toHaveBeenNthCalledWith(2, "update_cancel_download")
    expect(invokeMock).toHaveBeenNthCalledWith(3, "update_install", { generation: 7 })
    expect(invokeMock).toHaveBeenNthCalledWith(4, "update_discard", { generation: 7 })
  })

  it("calls update_discard without generation when the check info omits it", async () => {
    invokeMock
      .mockResolvedValueOnce(fakeCheckInfo({ generation: undefined }))
      .mockResolvedValueOnce(undefined)

    const update = await createTauriUpdateAdapter().check()
    await update!.close()

    expect(invokeMock).toHaveBeenNthCalledWith(2, "update_discard")
  })

  it("exposes adapter-level getStatus and cancelDownload", async () => {
    const status = { checking: false, lastCheckedAtMs: 1700000000000 }
    invokeMock
      .mockResolvedValueOnce(status)
      .mockResolvedValueOnce(undefined)

    const adapter = createTauriUpdateAdapter()
    await expect(adapter.getStatus?.()).resolves.toEqual(status)
    await expect(adapter.cancelDownload?.()).resolves.toBeUndefined()

    expect(invokeMock).toHaveBeenNthCalledWith(1, "update_status")
    expect(invokeMock).toHaveBeenNthCalledWith(2, "update_cancel_download")
  })

  it("relaunches through restart_app so clean-exit markers are written", async () => {
    invokeMock.mockResolvedValueOnce(undefined)

    await expect(createTauriUpdateAdapter().relaunch()).resolves.toBeUndefined()
    expect(invokeMock).toHaveBeenCalledWith("restart_app")
  })
})

async function driveDownloadEvents(
  rustEvents: readonly RustUpdateDownloadEvent[],
): Promise<AdapterDownloadEvent[]> {
  const received: AdapterDownloadEvent[] = []
  invokeMock
    .mockResolvedValueOnce(fakeCheckInfo())
    .mockImplementationOnce(async () => {
      const channel = createdChannels[createdChannels.length - 1]
      for (const event of rustEvents) {
        channel?.onmessage?.(event)
      }
    })

  const update = await createTauriUpdateAdapter().check()
  if (update === null) throw new Error("expected an available update")
  await update.download(event => received.push(event))
  return received
}
