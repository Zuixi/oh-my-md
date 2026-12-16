import { ChangeSet, EditorState } from "@codemirror/state"
import { EditorView } from "@codemirror/view"
import { act, renderHook } from "@testing-library/react"
import { describe, expect, it, vi } from "vitest"
import * as currentDocumentSearch from "../src/currentDocumentSearch"
import { useFindReplace } from "../src/useFindReplace"
import { handleRegexWorkerMessage, type RegexWorkerRequest, type RegexWorkerResponse } from "../src/searchRegex.worker"
import type { WorkerLike } from "../src/searchWorkerClient"

function mountView(doc: string, readOnly: boolean): { view: EditorView; cleanup: () => void } {
  const parent = document.createElement("div")
  document.body.appendChild(parent)
  const view = new EditorView({
    state: EditorState.create({
      doc,
      extensions: readOnly ? [EditorState.readOnly.of(true)] : [],
    }),
    parent,
  })
  return {
    view,
    cleanup: () => {
      view.destroy()
      parent.remove()
    },
  }
}

describe("useFindReplace read-only guards", () => {
  for (const safeMode of [false, true]) {
    it(`blocks replaceCurrent and replaceEvery in readOnly state (safeMode=${safeMode})`, () => {
      const doc = "alpha beta alpha"
      const { view, cleanup } = mountView(doc, true)
      try {
        const { result } = renderHook(() =>
          useFindReplace({
            getView: () => view,
            getDoc: () => view.state.doc.toString(),
            isActiveSafeMode: () => safeMode,
          }),
        )
        act(() => {
          result.current.onQuery("alpha")
          result.current.onReplacement("omega")
        })
        act(() => {
          result.current.go("next")
        })
        act(() => {
          result.current.replaceCurrent()
        })
        expect(view.state.doc.toString()).toBe(doc)

        act(() => {
          result.current.replaceEvery()
        })
        expect(view.state.doc.toString()).toBe(doc)
      } finally {
        cleanup()
      }
    })
  }
})

describe("useFindReplace unified rope search & safe-mode regex worker", () => {
  it("uses minimal ChangeSet and zero doc.toString() on normal-mode replaceEvery", () => {
    const { view, cleanup } = mountView("foo bar foo baz foo", false)
    try {
      const toStringSpy = vi.spyOn(view.state.doc, "toString")
      const dispatchSpy = vi.spyOn(view, "dispatch")
      const { result } = renderHook(() =>
        useFindReplace({
          getView: () => view,
          getDoc: () => "",
          isActiveSafeMode: () => false,
        }),
      )
      act(() => {
        result.current.onQuery("foo")
        result.current.onReplacement("qux")
      })
      act(() => {
        result.current.replaceEvery()
      })
      expect(toStringSpy).not.toHaveBeenCalled()
      const spec = dispatchSpy.mock.calls[0]?.[0] as { changes?: unknown } | undefined
      expect(spec?.changes).toBeInstanceOf(ChangeSet)
      toStringSpy.mockRestore()
      expect(view.state.doc.toString()).toBe("qux bar qux baz qux")
    } finally {
      cleanup()
    }
  })

  it("routes safe-mode regex through the worker with chunked Text sync, wrap, groups, and timeout terminate", async () => {
    const { view, cleanup } = mountView("foo123 bar456 foo789", false)
    try {
      const toStringSpy = vi.spyOn(view.state.doc, "toString")
      const posted: RegexWorkerRequest[] = []
      let hangNext = false
      const terminateSpies: ReturnType<typeof vi.fn>[] = []

      const createRegexWorker = (): WorkerLike => {
        const state = { docKey: -1, chunks: [] as string[], text: "" }
        const terminate = vi.fn()
        terminateSpies.push(terminate)
        const worker: WorkerLike = {
          onmessage: null,
          onerror: null,
          terminate,
          postMessage(data: unknown) {
            const msg = data as RegexWorkerRequest
            posted.push(msg)
            if (msg.type === "find" && hangNext) return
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

      const { result } = renderHook(() =>
        useFindReplace({
          getView: () => view,
          getDoc: () => "",
          isActiveSafeMode: () => true,
          createRegexWorker,
          regexTimeoutMs: 25,
        }),
      )

      act(() => {
        result.current.onRegex(true)
        result.current.onQuery("(?<tag>foo)(?<num>\\d+)")
        result.current.onReplacement("$<num>-$<tag>")
      })

      await act(async () => {
        result.current.go("next")
        await new Promise(resolve => setTimeout(resolve, 10))
      })
      expect(toStringSpy).not.toHaveBeenCalled()
      expect(posted.some(m => m.type === "syncChunk")).toBe(true)
      expect(view.state.selection.main.from).toBe(0)
      expect(view.state.selection.main.to).toBe(6)
      expect(result.current.activeMatch).toMatchObject({ from: 0, to: 6 })

      // Next jumps to second match without re-syncing the same Text rope.
      const syncsBeforeSecond = posted.filter(m => m.type === "syncStart").length
      await act(async () => {
        result.current.go("next")
        await new Promise(resolve => setTimeout(resolve, 10))
      })
      expect(posted.filter(m => m.type === "syncStart").length).toBe(syncsBeforeSecond)
      expect(view.state.selection.main.from).toBe(14)
      expect(view.state.selection.main.to).toBe(20)

      // Prev jumps back to first match.
      await act(async () => {
        result.current.go("prev")
        await new Promise(resolve => setTimeout(resolve, 10))
      })
      expect(view.state.selection.main.from).toBe(0)
      expect(view.state.selection.main.to).toBe(6)

      // Replace current uses worker-captured named groups without main-thread regex.
      act(() => {
        result.current.replaceCurrent()
      })
      toStringSpy.mockRestore()
      expect(view.state.doc.toString()).toBe("123-foo bar456 foo789")

      // Timeout terminates the worker and surfaces a timeout message.
      hangNext = true
      await act(async () => {
        result.current.go("next")
        await new Promise(resolve => setTimeout(resolve, 60))
      })
      expect(terminateSpies.some(spy => spy.mock.calls.length > 0)).toBe(true)
      expect(result.current.workerError).toBeTruthy()
    } finally {
      cleanup()
    }
  })

  it("routes safe-mode regex replaceEvery through the worker and never calls main-thread buildReplaceAll", async () => {
    const { view, cleanup } = mountView("foo123 bar456 foo789", false)
    const buildSpy = vi.spyOn(currentDocumentSearch, "buildReplaceAll")
    const onNotice = vi.fn()
    try {
      const posted: RegexWorkerRequest[] = []
      let hangReplaceAll = false
      let forceCapped = false
      const terminateSpies: ReturnType<typeof vi.fn>[] = []

      const createRegexWorker = (): WorkerLike => {
        const state = { docKey: -1, chunks: [] as string[], text: "" }
        const terminate = vi.fn()
        terminateSpies.push(terminate)
        const worker: WorkerLike = {
          onmessage: null,
          onerror: null,
          terminate,
          postMessage(data: unknown) {
            const msg = data as RegexWorkerRequest
            posted.push(msg)
            if (msg.type === "replaceAll" && hangReplaceAll) return
            const response = handleRegexWorkerMessage(state, msg)
            if (response) {
              const finalResponse = forceCapped && response.type === "replaceAllResult"
                ? { ...response, capped: true }
                : response
              queueMicrotask(() => {
                worker.onmessage?.({ data: finalResponse } as MessageEvent<RegexWorkerResponse>)
              })
            }
          },
        }
        return worker
      }

      const dispatchSpy = vi.spyOn(view, "dispatch")
      const { result } = renderHook(() =>
        useFindReplace({
          getView: () => view,
          getDoc: () => "",
          isActiveSafeMode: () => true,
          createRegexWorker,
          regexTimeoutMs: 25,
          onNotice,
        }),
      )

      act(() => {
        result.current.onRegex(true)
        result.current.onQuery("(?<tag>foo)(?<num>\\d+)")
        result.current.onReplacement("$<num>-$<tag>")
      })

      forceCapped = true
      await act(async () => {
        result.current.replaceEvery()
        await new Promise(resolve => setTimeout(resolve, 15))
      })

      expect(buildSpy).not.toHaveBeenCalled()
      expect(posted.some(m => m.type === "replaceAll")).toBe(true)
      const spec = dispatchSpy.mock.calls[0]?.[0] as { changes?: unknown } | undefined
      expect(spec?.changes).toBeInstanceOf(ChangeSet)
      expect(view.state.doc.toString()).toBe("123-foo bar456 789-foo")
      expect(onNotice).toHaveBeenCalledTimes(1)

      // Timeout during safe-mode regex Replace All terminates the worker cleanly.
      forceCapped = false
      hangReplaceAll = true
      await act(async () => {
        result.current.onQuery("bar\\d+")
        result.current.onReplacement("X")
      })
      await act(async () => {
        result.current.replaceEvery()
        await new Promise(resolve => setTimeout(resolve, 60))
      })
      expect(buildSpy).not.toHaveBeenCalled()
      expect(terminateSpies.some(spy => spy.mock.calls.length > 0)).toBe(true)
      expect(result.current.workerError).toBeTruthy()
      expect(view.state.doc.toString()).toBe("123-foo bar456 789-foo")

      // Closing Find mid-flight cancels an in-flight safe-mode regex Replace All and never mutates the doc.
      let releaseDelayed: (() => void) | null = null
      const delayedWorkerFactory = (): WorkerLike => {
        const state = { docKey: -1, chunks: [] as string[], text: "" }
        const terminate = vi.fn()
        terminateSpies.push(terminate)
        const worker: WorkerLike = {
          onmessage: null,
          onerror: null,
          terminate,
          postMessage(data: unknown) {
            const msg = data as RegexWorkerRequest
            const response = handleRegexWorkerMessage(state, msg)
            if (!response) return
            releaseDelayed = () => {
              worker.onmessage?.({ data: response } as MessageEvent<RegexWorkerResponse>)
            }
          },
        }
        return worker
      }
      const { result: closeResult } = renderHook(() =>
        useFindReplace({
          getView: () => view,
          getDoc: () => "",
          isActiveSafeMode: () => true,
          createRegexWorker: delayedWorkerFactory,
          regexTimeoutMs: 500,
        }),
      )
      act(() => {
        closeResult.current.onRegex(true)
        closeResult.current.onQuery("bar\\d+")
        closeResult.current.onReplacement("LATE")
      })
      act(() => {
        closeResult.current.replaceEvery()
        closeResult.current.close()
      })
      await act(async () => {
        releaseDelayed?.()
        await new Promise(resolve => setTimeout(resolve, 10))
      })
      expect(view.state.doc.toString()).toBe("123-foo bar456 789-foo")
    } finally {
      buildSpy.mockRestore()
      cleanup()
    }
  })

  it("releases worker doc text on close and clearActiveMatch and re-syncs when searched again", async () => {
    const { view, cleanup } = mountView("alpha beta", false)
    try {
      const posted: RegexWorkerRequest[] = []
      const createRegexWorker = (): WorkerLike => {
        const state = { docKey: -1, chunks: [] as string[], text: "" }
        const worker: WorkerLike = {
          onmessage: null,
          onerror: null,
          terminate: vi.fn(),
          postMessage(data: unknown) {
            const msg = data as RegexWorkerRequest
            posted.push(msg)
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

      const { result } = renderHook(() =>
        useFindReplace({
          getView: () => view,
          getDoc: () => "",
          isActiveSafeMode: () => true,
          createRegexWorker,
          regexTimeoutMs: 50,
        }),
      )

      act(() => {
        result.current.onRegex(true)
        result.current.onQuery("alpha")
      })
      await act(async () => {
        result.current.go("next")
        await new Promise(resolve => setTimeout(resolve, 10))
      })
      expect(posted.filter(m => m.type === "syncStart")).toHaveLength(1)

      act(() => {
        result.current.close()
      })
      expect(posted.filter(m => m.type === "clear")).toHaveLength(1)
      // Closing must drop activeMatch (holding the Text rope) and reset index immediately.
      expect(result.current.activeMatch).toBeNull()
      expect(result.current.index).toBe(-1)

      // Searching again re-syncs the document.
      await act(async () => {
        result.current.go("next")
        await new Promise(resolve => setTimeout(resolve, 10))
      })
      expect(posted.filter(m => m.type === "syncStart")).toHaveLength(2)

      // Switching tabs calls clearActiveMatch(), which also clears the worker doc.
      act(() => {
        result.current.clearActiveMatch()
      })
      expect(posted.filter(m => m.type === "clear")).toHaveLength(2)
    } finally {
      cleanup()
    }
  })
})
