import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { ChangeSet, Text } from "@codemirror/state"
import { activateLink, createEditor } from "../src/Editor"
import { isMacOS } from "../src/platform"
import {
  INDEX_CHANGE_COALESCE_MS,
  INDEX_EAGER_MAX_CHARS,
  INDEX_SYNC_CHUNK_CHARS,
  MAX_WORKER_RESTARTS,
  createDocumentIndexClient,
  type DocumentIndexWorkerLike,
} from "../src/documentIndexClient"
import {
  createDocumentIndexWorkerHandler,
  type DocumentIndexWorkerRequest,
  type DocumentIndexWorkerResponse,
} from "../src/documentIndex.worker"
import { createInProcessIndexWorker } from "../src/documentIndexFallback"

function makeControllableWorker(options?: { readonly maxDocs?: number; readonly sliceBudgetMs?: number }) {
  const sent: DocumentIndexWorkerRequest[] = []
  let disposed = false
  const worker: DocumentIndexWorkerLike = {
    onmessage: null,
    onerror: null,
    postMessage(message) {
      sent.push(message)
      handler.handleMessage(message)
    },
    terminate() {
      disposed = true
      handler.dispose()
      worker.onmessage = null
      worker.onerror = null
    },
  }
  const handler = createDocumentIndexWorkerHandler(
    response => {
      if (disposed) return
      worker.onmessage?.({ data: response } as MessageEvent<DocumentIndexWorkerResponse>)
    },
    options,
  )
  return { worker, sent }
}

describe("DocumentIndexClient and worker protocol", () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  it("indexes >15KB documents completely and coalesces rapid ChangeSet deltas", () => {
    const filler = "Body paragraph sentence for testing incremental indexing. ".repeat(60)
    const doc = `${filler}\n\n## First\n\n${filler}\n\n## Second\n\n${filler}\n\n## Third\n`
    const { worker, sent } = makeControllableWorker()
    const client = createDocumentIndexClient({ createWorker: () => worker })

    let currentDoc = Text.of(doc.split("\n"))
    client.openDocument({
      tabId: 1,
      documentId: 1,
      version: 0,
      doc: currentDoc,
      active: true,
      readDoc: () => currentDoc,
    })
    vi.advanceTimersByTime(10)

    const initial = client.getSnapshot(1)
    expect(initial?.snapshot.headings.map(h => h.text)).toEqual(["First", "Second", "Third"])

    const c1 = ChangeSet.of({ from: currentDoc.length, insert: "\n## Fou" }, currentDoc.length)
    currentDoc = c1.apply(currentDoc)
    client.applyChanges({
      tabId: 1,
      documentId: 1,
      version: 1,
      changes: c1,
      active: true,
      readDoc: () => currentDoc,
    })

    const c2 = ChangeSet.of({ from: currentDoc.length, insert: "rth\n" }, currentDoc.length)
    currentDoc = c2.apply(currentDoc)
    client.applyChanges({
      tabId: 1,
      documentId: 1,
      version: 2,
      changes: c2,
      active: true,
      readDoc: () => currentDoc,
    })

    expect(sent.filter(msg => msg.type === "change")).toHaveLength(0)
    vi.advanceTimersByTime(INDEX_CHANGE_COALESCE_MS + 10)
    expect(sent.filter(msg => msg.type === "change")).toHaveLength(1)

    const updated = client.getSnapshot(1)
    expect(updated?.version).toBe(2)
    expect(updated?.snapshot.headings.map(h => h.text)).toEqual(["First", "Second", "Third", "Fourth"])

    client.dispose()
  })

  it("chunks documents larger than INDEX_SYNC_CHUNK_CHARS cleanly", () => {
    const { worker, sent } = makeControllableWorker()
    const client = createDocumentIndexClient({ createWorker: () => worker })
    const body = "a".repeat(INDEX_SYNC_CHUNK_CHARS + 128)
    const doc = `# Top\n\n${body}\n\n## Tail\n`

    client.openDocument({
      tabId: 1,
      documentId: 1,
      version: 0,
      doc,
      active: true,
    })
    vi.advanceTimersByTime(50)

    expect(sent.some(msg => msg.type === "openStart")).toBe(true)
    expect(sent.filter(msg => msg.type === "openChunk").length).toBeGreaterThanOrEqual(2)
    expect(sent.some(msg => msg.type === "openEnd")).toBe(true)
    expect(client.getSnapshot(1)?.snapshot.headings.map(h => h.text)).toEqual(["Top", "Tail"])

    client.dispose()
  })

  it("discards stale documentId responses and resyncs automatically after worker LRU eviction", () => {
    const { worker } = makeControllableWorker({ maxDocs: 1 })
    const client = createDocumentIndexClient({ createWorker: () => worker, coalesceMs: 0 })

    let doc1 = Text.of(["# One"])
    client.openDocument({ tabId: 1, documentId: 1, version: 0, doc: doc1, active: true, readDoc: () => doc1 })
    vi.advanceTimersByTime(10)
    expect(client.getSnapshot(1)?.snapshot.headings.map(h => h.text)).toEqual(["One"])

    // Opening tab 2 evicts tab 1 from the worker's maxDocs=1 LRU.
    client.openDocument({ tabId: 2, documentId: 1, version: 0, doc: "# Two", active: true })
    vi.advanceTimersByTime(10)

    // Editing tab 1 triggers resyncNeeded -> automatic open resync -> updated snapshot.
    const change = ChangeSet.of({ from: doc1.length, insert: "\n## Added" }, doc1.length)
    doc1 = change.apply(doc1)
    client.applyChanges({
      tabId: 1,
      documentId: 1,
      version: 1,
      changes: change,
      active: true,
      readDoc: () => doc1,
    })
    vi.advanceTimersByTime(20)
    expect(client.getSnapshot(1)?.snapshot.headings.map(h => h.text)).toEqual(["One", "Added"])

    // Simulate a late response from an older documentId after reload: must be ignored.
    client.openDocument({ tabId: 1, documentId: 2, version: 0, doc: "# Fresh", active: true })
    worker.onmessage?.(new MessageEvent("message", {
      data: {
        type: "snapshot",
        tabId: 1,
        documentId: 1,
        version: 99,
        snapshot: {
          docLength: 7,
          headings: [{ level: 1, text: "Stale", from: 0, to: 7, slug: "stale" }],
          references: [],
          htmlAnchors: [],
          footnoteDefs: [],
          footnoteRefs: [],
          stats: { words: 1, chars: 7 },
        },
      },
    }))
    expect(client.getSnapshot(1)).toBeNull()

    vi.advanceTimersByTime(10)
    expect(client.getSnapshot(1)?.snapshot.headings.map(h => h.text)).toEqual(["Fresh"])
    client.dispose()
  })

  it("recovers from a worker crash and notifies references only for the current revision", () => {
    let instances = 0
    let activeWorker: DocumentIndexWorkerLike | null = null
    const refsSpy = vi.fn()
    const client = createDocumentIndexClient({
      coalesceMs: 0,
      createWorker: () => {
        instances += 1
        const { worker } = makeControllableWorker()
        activeWorker = worker
        return worker
      },
    })
    client.onReferencesReady(refsSpy)

    const doc = "# Title\n\n[logo]: https://example.com/logo.png\n"
    client.openDocument({
      tabId: 1,
      documentId: 1,
      version: 0,
      doc,
      active: true,
      readDoc: () => doc,
    })
    vi.advanceTimersByTime(10)
    expect(instances).toBe(1)
    expect(refsSpy).toHaveBeenCalledTimes(1)
    expect(refsSpy.mock.calls[0]?.[0].references[0]?.label).toBe("logo")

    // Crash the worker: client respawns and re-indexes the active tab.
    activeWorker!.onerror?.(new Event("error"))
    vi.advanceTimersByTime(10)
    expect(instances).toBe(2)
    expect(client.getSnapshot(1)?.snapshot.headings.map(h => h.text)).toEqual(["Title"])

    client.dispose()
  })

  it("defers Worker creation for empty documents and preserves headings reference identity across prose edits", () => {
    const createWorker = vi.fn(() => makeControllableWorker().worker)
    const client = createDocumentIndexClient({ createWorker, coalesceMs: 0 })

    client.openDocument({ tabId: 1, documentId: 1, version: 0, doc: "", active: true })
    expect(createWorker).not.toHaveBeenCalled()
    expect(client.getSnapshot(1)?.snapshot.headings).toEqual([])

    let doc = Text.of(["# Heading", "", "Body"])
    client.openDocument({ tabId: 1, documentId: 2, version: 0, doc, active: true, readDoc: () => doc })
    vi.advanceTimersByTime(10)
    expect(createWorker).toHaveBeenCalledTimes(1)
    const firstHeadings = client.getSnapshot(1)!.snapshot.headings

    const edit = ChangeSet.of({ from: doc.length, insert: " more words" }, doc.length)
    doc = edit.apply(doc)
    client.applyChanges({ tabId: 1, documentId: 2, version: 1, changes: edit, active: true, readDoc: () => doc })
    vi.advanceTimersByTime(10)
    expect(client.getSnapshot(1)!.snapshot.headings).toBe(firstHeadings)
    expect(client.getSnapshot(1)!.snapshot.stats.words).toBe(4)

    client.dispose()
  })

  it("bounds repeated worker crashes to MAX_WORKER_RESTARTS and degrades to in-process fallback", () => {
    let createdWorkers = 0
    const crashingWorker = (): DocumentIndexWorkerLike => {
      createdWorkers += 1
      const adapter: DocumentIndexWorkerLike = {
        onmessage: null,
        onerror: null,
        postMessage() {
          setTimeout(() => { adapter.onerror?.(new Event("error")) }, 0)
        },
        terminate() {
          adapter.onmessage = null
          adapter.onerror = null
        },
      }
      return adapter
    }

    const client = createDocumentIndexClient({ createWorker: crashingWorker, coalesceMs: 0 })
    const doc = "# Survives Crash\n\nBody"
    client.openDocument({ tabId: 1, documentId: 1, version: 0, doc, active: true, readDoc: () => doc })
    vi.advanceTimersByTime(50)

    expect(createdWorkers).toBe(MAX_WORKER_RESTARTS + 1)
    expect(client.getSnapshot(1)?.snapshot.headings.map(h => h.text)).toEqual(["Survives Crash"])
    client.dispose()
  })

  it("recovers real stats when includeStats transitions from false to true via change or setIncludeStats", () => {
    const { worker } = makeControllableWorker()
    const client = createDocumentIndexClient({ createWorker: () => worker, coalesceMs: 0 })

    let doc = Text.of(["# Big", "", "one two three"])
    client.openDocument({
      tabId: 1,
      documentId: 1,
      version: 0,
      doc,
      active: true,
      includeStats: false,
      readDoc: () => doc,
    })
    vi.advanceTimersByTime(10)
    expect(client.getSnapshot(1)?.snapshot.stats).toEqual({ words: 0, chars: 0 })

    // Shrinking out of Safe Mode via an edit that flips includeStats false -> true.
    const del = ChangeSet.of({ from: doc.length - 6, to: doc.length }, doc.length)
    doc = del.apply(doc)
    client.applyChanges({
      tabId: 1,
      documentId: 1,
      version: 1,
      changes: del,
      active: true,
      includeStats: true,
      readDoc: () => doc,
    })
    vi.advanceTimersByTime(10)
    expect(client.getSnapshot(1)?.snapshot.stats).toEqual({ words: 3, chars: doc.length })

    // Flipping back to false and then true via setIncludeStats (as syncDoc does after materialization).
    client.setIncludeStats(1, false)
    vi.advanceTimersByTime(10)
    expect(client.getSnapshot(1)?.snapshot.stats).toEqual({ words: 0, chars: 0 })

    client.setIncludeStats(1, true)
    vi.advanceTimersByTime(10)
    expect(client.getSnapshot(1)?.snapshot.stats).toEqual({ words: 3, chars: doc.length })
    client.dispose()
  })

  it("resyncs background tabs when activated after a worker crash or StrictMode reset", () => {
    let activeWorker: DocumentIndexWorkerLike | null = null
    const client = createDocumentIndexClient({
      coalesceMs: 0,
      createWorker: () => {
        const { worker } = makeControllableWorker()
        activeWorker = worker
        return worker
      },
    })

    let doc1 = Text.of(["# Tab 1"])
    let doc2 = Text.of(["# Tab 2"])
    client.openDocument({ tabId: 1, documentId: 1, version: 0, doc: doc1, active: true, readDoc: () => doc1 })
    client.openDocument({ tabId: 2, documentId: 1, version: 0, doc: doc2, active: false, readDoc: () => doc2 })
    vi.advanceTimersByTime(10)
    expect(client.getSnapshot(2)?.snapshot.headings.map(h => h.text)).toEqual(["Tab 2"])

    // Edit background tab 2, then crash the worker before tab 2's snapshot arrives.
    const bgEdit = ChangeSet.of({ from: doc2.length, insert: "\n\n## Added Before Crash" }, doc2.length)
    doc2 = bgEdit.apply(doc2)
    client.applyChanges({
      tabId: 2,
      documentId: 1,
      version: 1,
      changes: bgEdit,
      active: false,
      readDoc: () => doc2,
    })
    activeWorker!.onerror?.(new Event("error"))
    vi.advanceTimersByTime(10)

    // Activating background tab 2 must resync it on the respawned worker and show the new heading.
    client.setActiveTab(2)
    vi.advanceTimersByTime(10)
    expect(client.getSnapshot(2)?.snapshot.headings.map(h => h.text)).toEqual([
      "Tab 2",
      "Added Before Crash",
    ])

    // StrictMode dispose -> reset: switching back to tab 1 also resyncs it cleanly on the new worker.
    client.dispose()
    client.reset()
    vi.advanceTimersByTime(10)
    client.setActiveTab(1)
    vi.advanceTimersByTime(10)
    const edit1 = ChangeSet.of({ from: doc1.length, insert: "\n\n## After Reset" }, doc1.length)
    doc1 = edit1.apply(doc1)
    client.applyChanges({
      tabId: 1,
      documentId: 1,
      version: 1,
      changes: edit1,
      active: true,
      readDoc: () => doc1,
    })
    vi.advanceTimersByTime(10)
    expect(client.getSnapshot(1)?.snapshot.headings.map(h => h.text)).toEqual([
      "Tab 1",
      "After Reset",
    ])
    client.dispose()
  })

  it("defers indexing above INDEX_EAGER_MAX_CHARS, resumes on ensureIndexed, and auto-indexes when shrunk below threshold", () => {
    const { worker, sent } = makeControllableWorker()
    const client = createDocumentIndexClient({ createWorker: () => worker, coalesceMs: 0 })

    const hugeFiller = `${"a".repeat(999)}\n`.repeat(Math.ceil((INDEX_EAGER_MAX_CHARS + 2_000) / 1_000))
    let doc1 = Text.of(`# Huge Top\n\n${hugeFiller}\n## Huge Tail\n`.split("\n"))
    expect(doc1.length).toBeGreaterThan(INDEX_EAGER_MAX_CHARS)

    client.openDocument({
      tabId: 1,
      documentId: 1,
      version: 0,
      doc: doc1,
      active: true,
      readDoc: () => doc1,
    })
    vi.advanceTimersByTime(20)
    expect(sent).toHaveLength(0)
    expect(client.getSnapshot(1)).toBeNull()

    // Explicit ensureIndexed wakes up indexing and delivers all headings.
    client.ensureIndexed(1)
    vi.advanceTimersByTime(500)
    expect(client.getSnapshot(1)?.snapshot.headings.map(h => h.text)).toEqual([
      "Huge Top",
      "Huge Tail",
    ])

    // Tab 2 starts deferred, then shrinks below INDEX_EAGER_MAX_CHARS via edit -> auto-indexes.
    let doc2 = Text.of(`# Tab Two\n\n${hugeFiller}`.split("\n"))
    client.openDocument({
      tabId: 2,
      documentId: 1,
      version: 0,
      doc: doc2,
      active: false,
      readDoc: () => doc2,
    })
    expect(client.getSnapshot(2)).toBeNull()

    const trim = ChangeSet.of({ from: "# Tab Two".length, to: doc2.length, insert: "\n\n## Small" }, doc2.length)
    doc2 = trim.apply(doc2)
    expect(doc2.length).toBeLessThan(INDEX_EAGER_MAX_CHARS)
    client.applyChanges({
      tabId: 2,
      documentId: 1,
      version: 1,
      changes: trim,
      active: false,
      readDoc: () => doc2,
    })
    vi.advanceTimersByTime(50)
    expect(client.getSnapshot(2)?.snapshot.headings.map(h => h.text)).toEqual(["Tab Two", "Small"])
    client.dispose()
  })

  it("recovers from transient worker errors quietly without invoking onError", () => {
    const onError = vi.fn()
    const { worker, sent } = makeControllableWorker()
    const client = createDocumentIndexClient({
      createWorker: () => worker,
      coalesceMs: 0,
      onError,
    })

    const doc = "# Recoverable"
    client.openDocument({
      tabId: 1,
      documentId: 1,
      version: 0,
      doc,
      active: true,
      readDoc: () => doc,
    })
    vi.advanceTimersByTime(10)
    const opensBefore = sent.filter(m => m.type === "open").length

    // First worker error resyncs quietly on the worker without notifying onError.
    worker.onmessage?.(new MessageEvent("message", {
      data: { type: "error", tabId: 1, documentId: 1, version: 0, message: "boom" },
    }))
    vi.advanceTimersByTime(10)
    expect(onError).not.toHaveBeenCalled()
    expect(sent.filter(m => m.type === "open").length).toBe(opensBefore + 1)

    // Second error for the same version switches to in-process fallback and recovers cleanly with zero error noise.
    worker.onmessage?.(new MessageEvent("message", {
      data: { type: "error", tabId: 1, documentId: 1, version: 0, message: "boom-2" },
    }))
    vi.advanceTimersByTime(20)
    expect(onError).not.toHaveBeenCalled()
    expect(sent.filter(m => m.type === "open").length).toBe(opensBefore + 1)
    expect(client.getError(1)).toBeNull()
    expect(client.getSnapshot(1)?.snapshot.headings.map(h => h.text)).toEqual(["Recoverable"])
    client.dispose()
  })

  it("isolates exceptions inside in-process fallback step and postMessage and settles error once", () => {
    const stepThrowEngine = {
      open: vi.fn(),
      applyChanges: vi.fn(() => { throw new Error("apply boom") }),
      setIncludeStats: vi.fn(() => false),
      setMarkdownSyntax: vi.fn(() => false),
      step: vi.fn(() => { throw new Error("step boom") }),
      computeSync: vi.fn(() => null),
      has: vi.fn(() => true),
      remove: vi.fn(),
      clear: vi.fn(),
      size: vi.fn(() => 1),
    }

    // Direct fallback worker test: neither postMessage nor timer slices throw uncaught exceptions.
    const fallback = createInProcessIndexWorker({ engine: stepThrowEngine })
    const received: DocumentIndexWorkerResponse[] = []
    fallback.onmessage = event => { received.push(event.data) }

    expect(() => {
      fallback.postMessage({
        type: "open",
        tabId: 1,
        documentId: 1,
        version: 0,
        text: "# Hello",
        priority: true,
        includeStats: true,
      })
    }).not.toThrow()
    vi.advanceTimersByTime(10)
    expect(received).toEqual([
      { type: "error", tabId: 1, documentId: 1, version: 0, message: "step boom" },
    ])

    // Synchronous throw inside applyChanges must not escape postMessage and delivers error asynchronously.
    received.length = 0
    expect(() => {
      fallback.postMessage({
        type: "change",
        tabId: 1,
        documentId: 1,
        version: 1,
        changesJson: [7, [0, "x"]],
        priority: true,
        includeStats: true,
      })
    }).not.toThrow()
    expect(received).toEqual([])
    vi.advanceTimersByTime(10)
    expect(received).toEqual([
      { type: "error", tabId: 1, documentId: 1, version: 1, message: "apply boom" },
    ])
    fallback.terminate()

    // Full client chain: worker fails deterministically -> switches to fallback -> fallback also throws ->
    // settles track.error and notifies onError exactly once (never silently stuck).
    const onError = vi.fn()
    const { worker } = makeControllableWorker()
    const client = createDocumentIndexClient({
      createWorker: () => worker,
      createFallbackWorker: () => createInProcessIndexWorker({ engine: stepThrowEngine }),
      coalesceMs: 0,
      onError,
    })
    client.openDocument({
      tabId: 1,
      documentId: 1,
      version: 0,
      doc: "# Deterministic",
      active: true,
      readDoc: () => "# Deterministic",
    })
    vi.advanceTimersByTime(10)
    worker.onmessage?.(new MessageEvent("message", {
      data: { type: "error", tabId: 1, documentId: 1, version: 0, message: "worker boom" },
    }))
    worker.onmessage?.(new MessageEvent("message", {
      data: { type: "error", tabId: 1, documentId: 1, version: 0, message: "worker boom" },
    }))
    vi.advanceTimersByTime(20)
    expect(client.getError(1)).toBe("step boom")
    expect(onError).toHaveBeenCalledTimes(1)
    expect(onError).toHaveBeenCalledWith({
      tabId: 1,
      documentId: 1,
      version: 0,
      message: "step boom",
    })
    client.dispose()
  })

  it("surfaces persistent indexing failure via getError once and clears/recovers on retryTab", () => {
    const onError = vi.fn()
    const { worker } = makeControllableWorker()
    const client = createDocumentIndexClient({
      createWorker: () => worker,
      coalesceMs: 0,
      onError,
    })

    // Open without readDoc so neither resync nor fallback can reconstruct the document.
    client.openDocument({ tabId: 1, documentId: 1, version: 0, doc: "# Unreadable", active: true })
    vi.advanceTimersByTime(10)
    worker.onmessage?.(new MessageEvent("message", {
      data: { type: "error", tabId: 1, documentId: 1, version: 0, message: "fatal parse error" },
    }))
    // Duplicate error for the same version must not re-fire onError.
    worker.onmessage?.(new MessageEvent("message", {
      data: { type: "error", tabId: 1, documentId: 1, version: 0, message: "fatal parse error" },
    }))
    expect(client.getError(1)).toBe("fatal parse error")
    expect(onError).toHaveBeenCalledTimes(1)

    // Provide a readable source on replace + retryTab to verify recovery clears the surfaced error.
    client.openDocument({
      tabId: 1,
      documentId: 2,
      version: 0,
      doc: "# Recovered",
      active: true,
      readDoc: () => "# Recovered",
    })
    worker.onmessage?.(new MessageEvent("message", {
      data: { type: "error", tabId: 1, documentId: 2, version: 0, message: "transient" },
    }))
    client.retryTab(1)
    vi.advanceTimersByTime(20)
    expect(client.getError(1)).toBeNull()
    expect(client.getSnapshot(1)?.snapshot.headings.map(h => h.text)).toEqual(["Recovered"])
    client.dispose()
  })

  it("maps snapshot anchor positions across pending edits during the coalesce window", () => {
    const filler = "Long prose paragraph exceeding CodeMirror's 3000-char init window. ".repeat(70)
    const initialDoc = `[go](#tail)\n\n${filler}\n\n## Tail\n`
    const { worker } = makeControllableWorker()
    const client = createDocumentIndexClient({ createWorker: () => worker })

    let view!: ReturnType<typeof createEditor>
    let version = 0
    view = createEditor(document.createElement("div"), {
      doc: initialDoc,
      tabId: 1,
      documentId: 1,
      getDocPath: () => null,
      getDocumentId: () => 1,
      onDocumentUpdate: update => {
        if (!update.docChanged || !update.changeSet) return
        version += 1
        client.applyChanges({
          tabId: 1,
          documentId: 1,
          version,
          changes: update.changeSet,
          active: true,
          readDoc: () => view.state.doc,
        })
      },
      onError: vi.fn(),
      getDocumentIndexSnapshot: () => client.getSnapshot(1)?.snapshot ?? null,
      mapDocumentIndexPosition: pos => client.mapSnapshotPosition(1, pos),
    })

    client.openDocument({
      tabId: 1,
      documentId: 1,
      version: 0,
      doc: view.state.doc,
      active: true,
      readDoc: () => view.state.doc,
    })
    vi.advanceTimersByTime(20)
    expect(client.getSnapshot(1)?.snapshot.headings.map(h => h.text)).toEqual(["Tail"])

    // Insert text at doc start without waiting for the 80ms worker coalesce window.
    const prefix = "Inserted line\n\n"
    view.dispatch({ changes: { from: 0, insert: prefix } })
    expect(client.getSnapshot(1)?.version).toBe(0)

    const link = view.dom.querySelector(".omd-link")
    expect(link).not.toBeNull()
    vi.spyOn(view, "posAtCoords").mockReturnValue(prefix.length + 2)
    const modifiers = isMacOS() ? { metaKey: true } : { ctrlKey: true }
    const event = new MouseEvent("click", { button: 0, ...modifiers, cancelable: true })
    Object.defineProperty(event, "target", { value: link })

    expect(activateLink(view, event)).toBe(true)
    expect(view.state.selection.main.head).toBe(view.state.doc.toString().indexOf("## Tail"))

    view.destroy()
    client.dispose()
  })

  it("flips to deferred and closes worker entry when an open document grows past INDEX_EAGER_MAX_CHARS", () => {
    const { worker, sent } = makeControllableWorker()
    const client = createDocumentIndexClient({ createWorker: () => worker, coalesceMs: 0 })

    let doc = Text.of(["# Small"])
    client.openDocument({ tabId: 1, documentId: 1, version: 0, doc, active: true, readDoc: () => doc })
    vi.advanceTimersByTime(10)
    expect(client.isDeferred(1)).toBe(false)

    const hugePaste = ChangeSet.of({ from: doc.length, insert: "x".repeat(INDEX_EAGER_MAX_CHARS + 100) }, doc.length)
    doc = hugePaste.apply(doc)
    client.applyChanges({ tabId: 1, documentId: 1, version: 1, changes: hugePaste, active: true, readDoc: () => doc })
    expect(client.isDeferred(1)).toBe(true)
    expect(sent.some(msg => msg.type === "close" && msg.tabId === 1)).toBe(true)
    client.dispose()
  })

  it("resyncs an LRU-evicted tab on setIncludeStats and prioritize instead of silently dropping it", () => {
    const { worker } = makeControllableWorker({ maxDocs: 1 })
    const client = createDocumentIndexClient({ createWorker: () => worker, coalesceMs: 0 })

    const doc1 = "# Evicted Tab\n\none two three"
    client.openDocument({
      tabId: 1,
      documentId: 1,
      version: 0,
      doc: doc1,
      active: true,
      includeStats: false,
      readDoc: () => doc1,
    })
    vi.advanceTimersByTime(10)
    expect(client.getSnapshot(1)?.snapshot.stats).toEqual({ words: 0, chars: 0 })

    // Opening tab 2 evicts tab 1 from the engine's maxDocs=1 LRU while worker meta still holds tab 1.
    client.openDocument({ tabId: 2, documentId: 1, version: 0, doc: "# Tab 2", active: true })
    vi.advanceTimersByTime(10)

    // Calling setIncludeStats(1, true) on the evicted tab must trigger resyncNeeded -> recompute stats.
    client.setIncludeStats(1, true)
    vi.advanceTimersByTime(20)
    expect(client.getSnapshot(1)?.snapshot.stats).toEqual({ words: 5, chars: doc1.length })

    // Evict tab 1 again, then prioritize tab 1 via setActiveTab -> worker detects missing engine entry and resyncs.
    client.openDocument({ tabId: 2, documentId: 2, version: 0, doc: "# Tab 2 Reloaded", active: true })
    vi.advanceTimersByTime(10)
    client.setActiveTab(1)
    vi.advanceTimersByTime(20)
    expect(client.getSnapshot(1)?.snapshot.headings.map(h => h.text)).toEqual(["Evicted Tab"])
    client.dispose()
  })

  it("ignores stale DocumentIndexSnapshot offsets on anchor jump when docLength drifted", () => {
    const doc = "[go](#target)\n\n# Target\n"
    const staleSnapshot = {
      docLength: doc.length + 10,
      headings: [{ level: 1, text: "Target", from: 999, to: 1007, slug: "target" }],
      references: [],
      htmlAnchors: [],
      footnoteDefs: [],
      footnoteRefs: [],
      stats: { words: 2, chars: doc.length },
    }
    const view = createEditor(document.createElement("div"), {
      doc,
      tabId: 1,
      documentId: 1,
      getDocPath: () => null,
      getDocumentId: () => 1,
      onDocumentUpdate: vi.fn(),
      onError: vi.fn(),
      getDocumentIndexSnapshot: () => staleSnapshot,
    })
    const link = view.dom.querySelector(".omd-link")
    expect(link).not.toBeNull()
    vi.spyOn(view, "posAtCoords").mockReturnValue(2)
    const modifiers = isMacOS() ? { metaKey: true } : { ctrlKey: true }
    const event = new MouseEvent("click", { button: 0, ...modifiers, cancelable: true })
    Object.defineProperty(event, "target", { value: link })

    expect(activateLink(view, event)).toBe(true)
    expect(view.state.selection.main.head).toBe(doc.indexOf("# Target"))
    view.destroy()
  })
})
