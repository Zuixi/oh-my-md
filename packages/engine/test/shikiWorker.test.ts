// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  createShikiWorkerClient,
  ShikiWorkerTransportError,
} from "../src/shiki/workerClient"
import { createShikiWorkerHandler } from "../src/shiki/workerCore"
import type {
  ShikiWorkerLike,
  ShikiWorkerRequest,
  ShikiWorkerResponse,
} from "../src/shiki/workerProtocol"

const createHighlighterCore = vi.fn()
const createJavaScriptRegexEngine = vi.fn()

vi.mock("shiki/core", () => ({ createHighlighterCore }))
vi.mock("shiki/engine/javascript", () => ({ createJavaScriptRegexEngine }))
vi.mock("shiki/themes/github-light.mjs", () => ({ default: { name: "github-light" } }))
vi.mock("shiki/themes/github-dark.mjs", () => ({ default: { name: "github-dark" } }))

interface FakeWorker extends ShikiWorkerLike {
  readonly posted: ShikiWorkerRequest[]
  readonly terminated: { count: number }
  emitMessage: (response: ShikiWorkerResponse) => void
  emitError: () => void
}

function createFakeWorker(autoRespond?: (req: ShikiWorkerRequest, w: FakeWorker) => void): FakeWorker {
  const posted: ShikiWorkerRequest[] = []
  const terminated = { count: 0 }
  const fake: FakeWorker = {
    onmessage: null,
    onerror: null,
    onmessageerror: null,
    posted,
    terminated,
    postMessage(message) {
      posted.push(message)
      autoRespond?.(message, fake)
    },
    terminate() {
      terminated.count += 1
    },
    emitMessage(response) {
      fake.onmessage?.({ data: response } as MessageEvent<ShikiWorkerResponse>)
    },
    emitError() {
      fake.onerror?.(new Event("error"))
    },
  }
  return fake
}

describe("shiki off-main-thread worker lifecycle", () => {
  beforeEach(() => {
    vi.resetModules()
    createHighlighterCore.mockReset()
    createJavaScriptRegexEngine.mockReset().mockReturnValue({ kind: "js-engine" })
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it("reclaims the idle worker after idleMs and transparently respawns on the next miss", async () => {
    vi.useFakeTimers()
    const workers: FakeWorker[] = []
    const client = createShikiWorkerClient({
      idleMs: 1_000,
      requestTimeoutMs: 5_000,
      createWorker: () => {
        const w = createFakeWorker((req, self) => {
          if (req.type === "highlight") {
            queueMicrotask(() => {
              self.emitMessage({ type: "result", id: req.id, html: `<pre>${req.src}</pre>` })
            })
          }
        })
        workers.push(w)
        return w
      },
    })

    expect(client.isAlive()).toBe(false)
    const first = await client.highlight("javascript", "const a = 1")
    expect(first).toBe("<pre>const a = 1</pre>")
    expect(workers).toHaveLength(1)
    expect(client.isAlive()).toBe(true)

    await vi.advanceTimersByTimeAsync(1_000)
    expect(workers[0]!.terminated.count).toBe(1)
    expect(client.isAlive()).toBe(false)

    const second = await client.highlight("javascript", "const b = 2")
    expect(second).toBe("<pre>const b = 2</pre>")
    expect(workers).toHaveLength(2)
    expect(client.isAlive()).toBe(true)

    client.dispose()
    expect(workers[1]!.terminated.count).toBe(1)
    expect(client.isAlive()).toBe(false)
  })

  it("terminates and rejects with ShikiWorkerTransportError on timeout and disables after maxFailures", async () => {
    vi.useFakeTimers()
    const workers: FakeWorker[] = []
    const client = createShikiWorkerClient({
      idleMs: 30_000,
      requestTimeoutMs: 200,
      maxFailures: 2,
      createWorker: () => {
        const w = createFakeWorker()
        workers.push(w)
        return w
      },
    })

    const p1 = client.highlight("javascript", "hang1")
    const p1Assertion = expect(p1).rejects.toBeInstanceOf(ShikiWorkerTransportError)
    await vi.advanceTimersByTimeAsync(200)
    await p1Assertion
    expect(workers[0]!.terminated.count).toBe(1)
    expect(client.isAvailable()).toBe(true)

    const p2 = client.highlight("javascript", "hang2")
    const p2Assertion = expect(p2).rejects.toBeInstanceOf(ShikiWorkerTransportError)
    await vi.advanceTimersByTimeAsync(200)
    await p2Assertion
    expect(workers[1]!.terminated.count).toBe(1)
    expect(client.isAvailable()).toBe(false)
  })

  it("runs renderCodeHtml off-thread via worker and falls back seamlessly on worker crash", async () => {
    const loaded = new Set<string>()
    const mainHl = {
      getLoadedLanguages: vi.fn(() => [...loaded]),
      loadLanguage: vi.fn(async (grammar: { name?: string }) => {
        if (grammar?.name) loaded.add(grammar.name)
      }),
      codeToHtml: vi.fn((src: string) => `<pre class="shiki"><code>${src}</code></pre>`),
    }
    createHighlighterCore.mockResolvedValue(mainHl)

    const languages = await import("../src/shiki/languages")
    vi.spyOn(languages.LANGUAGE_LOADERS, "javascript").mockResolvedValue({
      default: { name: "javascript" },
    })

    const {
      clearCodeHtmlCache,
      configureShikiWorkerForTests,
      disposeShikiWorker,
      peekCodeHtml,
      renderCodeHtml,
    } = await import("../src/shiki/service")
    clearCodeHtmlCache()

    let shouldCrash = false
    const spawned: FakeWorker[] = []
    configureShikiWorkerForTests({
      idleMs: 30_000,
      maxFailures: 1,
      createWorker: () => {
        const w = createFakeWorker((req, self) => {
          if (req.type !== "highlight") return
          queueMicrotask(() => {
            if (shouldCrash) {
              self.emitError()
              return
            }
            self.emitMessage({
              type: "result",
              id: req.id,
              html: `<pre class="shiki" data-worker="1"><code>${req.src}</code></pre>`,
            })
          })
        })
        spawned.push(w)
        return w
      },
    })

    // Happy path executes exclusively inside the worker without touching main-thread Shiki.
    const workerHtml = await renderCodeHtml("js", "const offThread = true")
    expect(workerHtml).toContain('data-worker="1"')
    expect(createHighlighterCore).not.toHaveBeenCalled()
    expect(peekCodeHtml("js", "const offThread = true")).toBe(workerHtml)

    // Worker crash seamlessly falls back to in-process highlighting and disables broken worker.
    shouldCrash = true
    const fallbackHtml = await renderCodeHtml("js", "const recovered = 42")
    expect(fallbackHtml).toContain("const recovered = 42")
    expect(createHighlighterCore).toHaveBeenCalledTimes(1)
    expect(spawned[0]!.terminated.count).toBe(1)

    disposeShikiWorker()
  })

  it("handles workerCore highlight and warmup messages cleanly", async () => {
    const responses: ShikiWorkerResponse[] = []
    const handler = createShikiWorkerHandler(
      res => responses.push(res),
      {
        getHighlighter: vi.fn(async () => ({}) as never),
        isWarm: () => true,
        ensureLanguage: vi.fn(async () => {}),
        highlight: vi.fn(async (lang, src) => `<pre data-lang="${lang}">${src}</pre>`),
        reset: () => {},
      },
    )

    handler.handleMessage({ type: "warmup" })
    handler.handleMessage({ type: "highlight", id: 7, lang: "rust", src: "fn main() {}" })
    await vi.waitFor(() => expect(responses).toHaveLength(2))
    expect(responses).toContainEqual({ type: "ready" })
    expect(responses).toContainEqual({
      type: "result",
      id: 7,
      html: '<pre data-lang="rust">fn main() {}</pre>',
    })
  })
})
