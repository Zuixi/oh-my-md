import { afterEach, describe, expect, it, vi } from "vitest"
import { t } from "../src/i18n"
import {
  createRecoveryWriter, RECOVERY_DEBOUNCE_MS,
  type RecoveryDraft, type RecoveryHost,
} from "../src/recoveryWriter"
import { useSpyLogger } from "./setup"

function draftFor(tabId: number, contents = "body"): RecoveryDraft {
  return { tabId, key: `notes_${tabId}_md`, path: `/notes/${tabId}.md`, contents }
}

function makeHost(write?: RecoveryHost["write"]) {
  const reportError = vi.fn()
  const host: RecoveryHost = { write, reportError }
  return { host, reportError }
}

async function settle() {
  await vi.advanceTimersByTimeAsync(RECOVERY_DEBOUNCE_MS)
}

async function loggedFailure(draft: RecoveryDraft): Promise<string> {
  const logged = vi.mocked(useSpyLogger().error)
  const { host } = makeHost(vi.fn().mockRejectedValue(new Error("disk full")))
  const writer = createRecoveryWriter()

  await writer.save(draft, host)
  await settle()
  await writer.save(draft, host)
  await settle()

  expect(logged).toHaveBeenCalledOnce()
  const [target, message] = logged.mock.calls[0]
  expect(target).toBe("recovery")
  return message
}

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe("recovery writer", () => {
  it("records one failure per outage instead of one per document change", async () => {
    vi.useFakeTimers()
    const logged = vi.mocked(useSpyLogger().error)
    const { host, reportError } = makeHost(vi.fn().mockRejectedValue(new Error("disk full")))
    const writer = createRecoveryWriter()
    const named = draftFor(1)

    await writer.save(named, host)
    await settle()
    await writer.save(named, host)
    await settle()
    await writer.save(named, host)
    await settle()

    expect(reportError).toHaveBeenCalledOnce()
    expect(reportError).toHaveBeenCalledWith(`${t("error.recoveryWriteFailed")}: disk full`)
    expect(logged).toHaveBeenCalledOnce()
    const [target, message] = logged.mock.calls[0]
    expect(target).toBe("recovery")
    expect(message).toBe(`${t("error.recoveryWriteFailed")}: disk full path=/notes/1.md`)
    expect(message).not.toContain("key=")
    expect(message).not.toContain(named.key)
  })

  it("keeps the key for an untitled tab, whose only identity is the key", async () => {
    vi.useFakeTimers()
    const message = await loggedFailure({
      tabId: 7,
      key: "untitled_7",
      path: null,
      contents: "body",
    })

    expect(message).toBe(
      `${t("error.recoveryWriteFailed")}: disk full path= key=untitled_7`,
    )
    expect(message).toContain("key=untitled_7")
  })

  it("re-arms reporting after a successful write and records the recovery", async () => {
    vi.useFakeTimers()
    const spy = useSpyLogger()
    const logged = vi.mocked(spy.error)
    const recovered = vi.mocked(spy.info)
    const write = vi.fn()
      .mockRejectedValueOnce(new Error("first outage"))
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("second outage"))
    const { host, reportError } = makeHost(write)
    const writer = createRecoveryWriter()

    await writer.save(draftFor(1, "a"), host)
    await settle()
    await writer.save(draftFor(1, "b"), host)
    await settle()
    await writer.save(draftFor(1, "c"), host)
    await settle()

    expect(reportError.mock.calls).toEqual([
      [`${t("error.recoveryWriteFailed")}: first outage`],
      [`${t("error.recoveryWriteFailed")}: second outage`],
    ])
    expect(logged).toHaveBeenCalledTimes(2)
    expect(logged.mock.calls[0][1]).toContain("first outage")
    expect(logged.mock.calls[1][1]).toContain("second outage")
    expect(recovered).toHaveBeenCalledOnce()
    expect(recovered.mock.calls[0][0]).toBe("recovery")
    expect(recovered.mock.calls[0][1]).toContain("recovered after 1 failed write(s)")
    expect(recovered.mock.calls[0][1]).toContain("path=/notes/1.md")
  })

  it("tracks tabs separately and re-arms a forgotten tab", async () => {
    vi.useFakeTimers()
    useSpyLogger()
    const { host, reportError } = makeHost(vi.fn().mockRejectedValue(new Error("disk full")))
    const writer = createRecoveryWriter()

    await writer.save(draftFor(1), host)
    await settle()
    await writer.save(draftFor(2), host)
    await settle()
    expect(reportError).toHaveBeenCalledTimes(2)

    writer.forget(1)
    await writer.save(draftFor(1), host)
    await settle()

    expect(reportError).toHaveBeenCalledTimes(3)
  })

  it("stays silent when the host cannot write recoveries", async () => {
    vi.useFakeTimers()
    const logged = vi.mocked(useSpyLogger().error)
    const { host, reportError } = makeHost(undefined)
    const writer = createRecoveryWriter()

    await writer.save(draftFor(1), host)
    await settle()

    expect(reportError).not.toHaveBeenCalled()
    expect(logged).not.toHaveBeenCalled()
  })

  it("debounces rapid saves into one trailing write", async () => {
    vi.useFakeTimers()
    const write = vi.fn(async () => undefined)
    const writer = createRecoveryWriter()
    const { host } = makeHost(write)
    writer.save(draftFor(1, "one"), host)
    writer.save(draftFor(1, "two"), host)
    writer.save(draftFor(1, "three"), host)
    expect(write).not.toHaveBeenCalled()
    await settle()
    expect(write).toHaveBeenCalledTimes(1)
    expect(write).toHaveBeenCalledWith("notes_1_md", "/notes/1.md", "three", null)
  })

  it("serializes a tab's writes so a slow stale write cannot land last", async () => {
    vi.useFakeTimers()
    const resolvers: Array<() => void> = []
    const write = vi.fn(
      (_key: string, _path: string | null, _contents: string) =>
        new Promise<void>(resolve => { resolvers.push(resolve) }),
    )
    const writer = createRecoveryWriter()
    const { host } = makeHost(write)

    await writer.save(draftFor(1, "slow"), host)
    await settle()
    expect(write).toHaveBeenCalledTimes(1)

    await writer.save(draftFor(1, "fresh"), host)
    await settle()
    expect(write).toHaveBeenCalledTimes(1)

    resolvers[0]!()
    await vi.advanceTimersByTimeAsync(0)
    expect(write).toHaveBeenCalledTimes(2)
    expect(write.mock.calls[1]).toEqual(["notes_1_md", "/notes/1.md", "fresh", null])
  })

  it("skips the write when contents are unchanged since the last write", async () => {
    vi.useFakeTimers()
    const write = vi.fn(async () => undefined)
    const writer = createRecoveryWriter()
    const { host } = makeHost(write)
    writer.save(draftFor(1, "same"), host)
    await settle()
    expect(write).toHaveBeenCalledTimes(1)
    writer.save(draftFor(1, "same"), host)
    await settle()
    expect(write).toHaveBeenCalledTimes(1)
  })

  it("writes again when a single character changes at the same length", async () => {
    vi.useFakeTimers()
    const write = vi.fn(async () => undefined)
    const writer = createRecoveryWriter()
    const { host } = makeHost(write)
    const base = `${"x".repeat(50_000)}a${"y".repeat(50_000)}`
    const changed = `${"x".repeat(50_000)}b${"y".repeat(50_000)}`

    await writer.save(draftFor(1, base), host)
    await settle()
    await writer.save(draftFor(1, changed), host)
    await settle()

    expect(write).toHaveBeenCalledTimes(2)
  })

  it("clearDedup drops cached fingerprint for one tab so identical content writes again", async () => {
    vi.useFakeTimers()
    const write = vi.fn(async () => undefined)
    const writer = createRecoveryWriter()
    const { host } = makeHost(write)

    await writer.save(draftFor(1, "same"), host)
    await writer.save(draftFor(2, "same"), host)
    await settle()
    expect(write).toHaveBeenCalledTimes(2)

    writer.clearDedup(1)

    await writer.save(draftFor(1, "same"), host)
    await writer.save(draftFor(2, "same"), host)
    await settle()
    expect(write).toHaveBeenCalledTimes(3)
    expect(write).toHaveBeenLastCalledWith("notes_1_md", "/notes/1.md", "same", null)
  })

  it("writes unchanged contents again when a tab's baseFingerprint changes", async () => {
    vi.useFakeTimers()
    const write = vi.fn(async () => undefined)
    const writer = createRecoveryWriter()
    const { host } = makeHost(write)
    await writer.save({ ...draftFor(1, "dirty"), baseFingerprint: "fp-1" }, host)
    await settle()

    await writer.save({ ...draftFor(1, "dirty"), baseFingerprint: "fp-2" }, host)
    await settle()

    expect(write).toHaveBeenCalledTimes(2)
    expect(write).toHaveBeenLastCalledWith("notes_1_md", "/notes/1.md", "dirty", "fp-2")
  })

  it("writes unchanged contents again when a tab's recovery key changes", async () => {
    vi.useFakeTimers()
    const write = vi.fn(async () => undefined)
    const writer = createRecoveryWriter()
    const { host } = makeHost(write)
    await writer.save(draftFor(1, "dirty"), host)
    await settle()

    await writer.save({ tabId: 1, key: "renamed", path: "/notes/renamed.md", contents: "dirty" }, host)
    await settle()

    expect(write).toHaveBeenLastCalledWith("renamed", "/notes/renamed.md", "dirty", null)
    expect(write).toHaveBeenCalledTimes(2)
  })

  it("does not leave a stale pending draft after content returns to its last written value", async () => {
    vi.useFakeTimers()
    const records = new Map<string, string>()
    const { host } = makeHost(async (key, _path, contents) => { records.set(key, contents) })
    const writer = createRecoveryWriter()
    await writer.save(draftFor(1, "original"), host)
    await settle()

    await writer.save(draftFor(1, "temporary"), host)
    await writer.save(draftFor(1, "original"), host)
    await settle()

    expect(records.get("notes_1_md")).toBe("original")
  })

  it("settles a pending write on the debounce and forget cancels it", async () => {
    vi.useFakeTimers()
    const write = vi.fn(async () => undefined)
    const writer = createRecoveryWriter()
    const { host } = makeHost(write)
    writer.save(draftFor(1, "x"), host)
    await settle()
    expect(write).toHaveBeenCalledWith("notes_1_md", "/notes/1.md", "x", null)
    writer.save(draftFor(2, "y"), host)
    writer.forget(2)
    await settle()
    expect(write).toHaveBeenCalledTimes(1)
  })
})

describe("recovery writer forget", () => {
  it("waits for an in-flight write and ignores its late success", async () => {
    vi.useFakeTimers()
    let finish!: () => void
    const write = vi.fn(() => new Promise<void>(resolve => { finish = resolve }))
    const { host } = makeHost(write)
    const writer = createRecoveryWriter()
    const draft = draftFor(1)

    await writer.save(draft, host)
    await settle()
    expect(write).toHaveBeenCalledOnce()

    let forgotten = false
    const forgetting = writer.forget(1).then(() => { forgotten = true })
    await vi.advanceTimersByTimeAsync(0)
    expect(forgotten).toBe(false)

    finish()
    await forgetting
    expect(forgotten).toBe(true)

    await writer.save(draft, host)
    await settle()
    expect(write).toHaveBeenCalledTimes(2)
  })

  it("does not report a write that failed after its tab was forgotten", async () => {
    vi.useFakeTimers()
    let fail!: (error: Error) => void
    const write = vi.fn(() => new Promise<void>((_resolve, reject) => { fail = reject }))
    const { host, reportError } = makeHost(write)
    const writer = createRecoveryWriter()

    await writer.save(draftFor(1), host)
    await settle()

    const forgetting = writer.forget(1)
    await vi.advanceTimersByTimeAsync(0)
    fail(new Error("disk full"))
    await forgetting

    expect(reportError).not.toHaveBeenCalled()
  })
})

describe("recovery outage accounting", () => {
  it("reports the suppressed count when the outage ends", async () => {
    vi.useFakeTimers()
    const spy = useSpyLogger()
    const write = vi.fn()
      .mockRejectedValueOnce(new Error("disk full"))
      .mockRejectedValueOnce(new Error("disk full"))
      .mockRejectedValueOnce(new Error("disk full"))
      .mockResolvedValueOnce(undefined)
    const { host, reportError } = makeHost(write)
    const writer = createRecoveryWriter()

    for (const contents of ["a", "b", "c", "d"]) {
      await writer.save(draftFor(1, contents), host)
      await settle()
    }

    expect(reportError).toHaveBeenCalledOnce()
    expect(vi.mocked(spy.error)).toHaveBeenCalledOnce()
    const recovery = vi.mocked(spy.info).mock.calls[0]
    expect(recovery[0]).toBe("recovery")
    expect(recovery[1]).toContain("recovered after 3 failed write(s)")
  })
})
