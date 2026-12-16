import { Text } from "@codemirror/state"
import { describe, expect, it, vi } from "vitest"
import {
  handleRegexWorkerMessage,
  type RegexWorkerRequest,
  type RegexWorkerResponse,
} from "../src/searchRegex.worker"
import { createSearchWorkerClient, type WorkerLike } from "../src/searchWorkerClient"

function makeFakeWorkerFactory(options?: {
  readonly hangTypes?: ReadonlySet<string>
}) {
  const posted: RegexWorkerRequest[] = []
  const terminateSpies: ReturnType<typeof vi.fn>[] = []
  const createWorker = (): WorkerLike => {
    const state = { docKey: -1, chunks: [] as string[], text: "" }
    const terminate = vi.fn()
    terminateSpies.push(terminate)
    const worker: WorkerLike = {
      onmessage: null,
      onerror: null,
      terminate,
      postMessage(msg: RegexWorkerRequest) {
        posted.push(msg)
        if (options?.hangTypes?.has(msg.type)) return
        const response = handleRegexWorkerMessage(state, msg)
        if (response) {
          queueMicrotask(() => {
            worker.onmessage?.({ data: response } as MessageEvent<RegexWorkerResponse>)
          })
        }
      },
    }
    return worker
  }
  return { createWorker, posted, terminateSpies }
}

describe("createSearchWorkerClient", () => {
  it("runs replaceAll in the worker with capture expansion and maxMatches cap", async () => {
    const { createWorker, posted } = makeFakeWorkerFactory()
    const client = createSearchWorkerClient({ createWorker, timeoutMs: 100 })
    try {
      const doc = Text.of(["a1 a2 a3"])
      const res = await client.replaceAll({
        doc,
        revision: 3,
        source: "a(\\d)",
        caseSensitive: true,
        replacement: "b$1",
        maxMatches: 2,
      })
      expect(res.kind).toBe("replaceAll")
      if (res.kind !== "replaceAll") return
      expect(res.capped).toBe(true)
      expect(res.edits).toEqual([
        { from: 0, to: 2, insert: "b1" },
        { from: 3, to: 5, insert: "b2" },
      ])
      expect(posted.some(m => m.type === "replaceAll")).toBe(true)
    } finally {
      client.dispose()
    }
  })

  it("terminates the worker on supersede, timeout, and dispose", async () => {
    const { createWorker, terminateSpies } = makeFakeWorkerFactory({
      hangTypes: new Set(["find", "replaceAll"]),
    })
    const client = createSearchWorkerClient({ createWorker, timeoutMs: 25 })
    const doc = Text.of(["alpha beta"])

    // Superseding a hanging find cancels it and terminates the hung worker.
    const first = client.find({
      doc,
      revision: 1,
      source: "alpha",
      caseSensitive: true,
      direction: "next",
      anchor: 0,
    })
    const second = client.replaceAll({
      doc,
      revision: 2,
      source: "alpha",
      caseSensitive: true,
      replacement: "omega",
      maxMatches: 10,
    })
    expect(await first).toEqual({ kind: "cancelled", revision: 1 })
    expect(terminateSpies[0]).toHaveBeenCalledTimes(1)

    // The hanging replaceAll times out cleanly and terminates its worker.
    expect(await second).toEqual({ kind: "timeout", revision: 2 })
    expect(terminateSpies[1]).toHaveBeenCalledTimes(1)

    // Dispose cancels an active in-flight search and terminates its worker.
    const third = client.find({
      doc,
      revision: 3,
      source: "beta",
      caseSensitive: true,
      direction: "next",
      anchor: 0,
    })
    client.dispose()
    expect(await third).toEqual({ kind: "cancelled", revision: 3 })
    expect(terminateSpies[2]).toHaveBeenCalledTimes(1)
  })

  it("releaseDoc clears idle worker state and forces re-sync on next search", async () => {
    const { createWorker, posted, terminateSpies } = makeFakeWorkerFactory()
    const client = createSearchWorkerClient({ createWorker, timeoutMs: 100 })
    try {
      // Calling releaseDoc before any worker exists is a no-op.
      client.releaseDoc()
      expect(terminateSpies).toHaveLength(0)

      const doc = Text.of(["alpha beta"])
      const first = await client.find({
        doc,
        revision: 1,
        source: "alpha",
        caseSensitive: true,
        direction: "next",
        anchor: 0,
      })
      expect(first.kind).toBe("match")
      expect(posted.filter(m => m.type === "syncStart")).toHaveLength(1)

      client.releaseDoc()
      expect(posted.some(m => m.type === "clear")).toBe(true)
      expect(terminateSpies[0]).not.toHaveBeenCalled()

      // Same Text instance re-syncs because releaseDoc cleared syncedDoc.
      const second = await client.find({
        doc,
        revision: 2,
        source: "beta",
        caseSensitive: true,
        direction: "next",
        anchor: 0,
      })
      expect(second.kind).toBe("match")
      expect(posted.filter(m => m.type === "syncStart")).toHaveLength(2)
    } finally {
      client.dispose()
    }
  })

  it("releaseDoc supersedes and terminates an in-flight worker", async () => {
    const { createWorker, terminateSpies } = makeFakeWorkerFactory({
      hangTypes: new Set(["find"]),
    })
    const client = createSearchWorkerClient({ createWorker, timeoutMs: 100 })
    try {
      const doc = Text.of(["alpha beta"])
      const pending = client.find({
        doc,
        revision: 1,
        source: "alpha",
        caseSensitive: true,
        direction: "next",
        anchor: 0,
      })
      client.releaseDoc()
      expect(await pending).toEqual({ kind: "cancelled", revision: 1 })
      expect(terminateSpies[0]).toHaveBeenCalledTimes(1)
    } finally {
      client.dispose()
    }
  })

  it("handleRegexWorkerMessage clear resets cached docKey, chunks, and text", () => {
    const state = { docKey: 3, chunks: ["stale"], text: "large cached body" }
    expect(handleRegexWorkerMessage(state, { type: "clear" })).toBeNull()
    expect(state).toEqual({ docKey: -1, chunks: [], text: "" })
  })
})
