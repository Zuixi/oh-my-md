import { describe, expect, it } from "vitest"
import { createFileSession, createSession } from "../src/session"
import { addTab, createWorkspace, openFolder } from "../src/workspace"
import { createReadingPositionStore } from "../src/readingPosition"
import { extractSessionState, parseSessionState } from "../src/sessionRestore"

describe("sessionRestore model", () => {
  it("extracts session state from workspace with pathed tabs", () => {
    let ws = createWorkspace()
    ws = openFolder(ws, "/workspace/notes")
    const version = { resolvedPath: "/workspace/notes/a.md", fingerprint: "v1:a" }
    ws = addTab(ws, createFileSession(1, "/workspace/notes/a.md", "a", version))
    ws = addTab(ws, createSession(2))
    const versionB = { resolvedPath: "/workspace/notes/b.md", fingerprint: "v1:b" }
    ws = addTab(ws, createFileSession(3, "/workspace/notes/b.md", "b", versionB))
    ws = { ...ws, activeId: 3 }

    const extracted = extractSessionState(ws)
    expect(extracted).toEqual({
      folder: "/workspace/notes",
      openPaths: ["/workspace/notes/a.md", "/workspace/notes/b.md"],
      activePath: "/workspace/notes/b.md",
    })
  })

  it("parses valid JSON session state", () => {
    const json = JSON.stringify({
      folder: "/my/folder",
      openPaths: ["/my/folder/doc1.md", "/my/folder/doc2.md"],
      activePath: "/my/folder/doc1.md",
    })

    const parsed = parseSessionState(json)
    expect(parsed).toEqual({
      folder: "/my/folder",
      openPaths: ["/my/folder/doc1.md", "/my/folder/doc2.md"],
      activePath: "/my/folder/doc1.md",
    })
  })

  it("handles corrupted or empty session state JSON gracefully", () => {
    expect(parseSessionState("bad json")).toBeNull()
    expect(parseSessionState("{}")).toEqual({
      folder: null,
      openPaths: [],
      activePath: null,
    })
  })

  it("keeps the legacy shape when no dirty buffers are passed", () => {
    let ws = createWorkspace()
    ws = addTab(ws, createFileSession(2, "/notes/a.md", "a", {
      resolvedPath: "/notes/a.md", fingerprint: "v1:a",
    }))
    ws = addTab(ws, createSession(3))
    ws = { ...ws, activeId: 2 }
    // A clean untitled tab adds nothing to the legacy projection…
    const legacy = extractSessionState(ws)
    expect(Object.keys(legacy).sort()).toEqual(["activePath", "folder", "openPaths"])
    expect(legacy).toEqual({ folder: null, openPaths: ["/notes/a.md"], activePath: "/notes/a.md" })
    // …while a hot-exit projection records the untitled tab once it is dirty.
    const keys = new Map<number, string>([[3, "draft_key"]])
    const hotExit = extractSessionState({ ...ws, activeId: 3 }, keys)
    expect(hotExit.hotExitTabs).toEqual([
      { kind: "file", path: "/notes/a.md", recoveryKey: null },
      { kind: "untitled", path: null, recoveryKey: "draft_key" },
    ])
    expect(hotExit.activeTabIndex).toBe(1)
  })

  it("records the active tab's index rather than its path", () => {
    let ws = createWorkspace()
    ws = addTab(ws, createFileSession(2, "/notes/a.md", "a", {
      resolvedPath: "/notes/a.md", fingerprint: "v1:a",
    }))
    ws = addTab(ws, createFileSession(3, "/notes/b.md", "b", {
      resolvedPath: "/notes/b.md", fingerprint: "v1:b",
    }))
    ws = { ...ws, activeId: 2 }
    const state = extractSessionState(ws, new Map([[2, "dirty_a"]]))
    expect(state.hotExitTabs?.map(entry => entry.recoveryKey)).toEqual(["dirty_a", null])
    expect(state.activeTabIndex).toBe(0)
  })

  it("round-trips hot exit tabs through JSON", () => {
    const json = JSON.stringify({
      folder: "/notes",
      openPaths: ["/notes/a.md"],
      activePath: "/notes/a.md",
      hotExitTabs: [
        { kind: "file", path: "/notes/a.md", recoveryKey: "dirty_a" },
        { kind: "untitled", path: null, recoveryKey: "draft" },
      ],
      activeTabIndex: 1,
    })
    expect(parseSessionState(json)).toEqual({
      folder: "/notes",
      openPaths: ["/notes/a.md"],
      activePath: "/notes/a.md",
      hotExitTabs: [
        { kind: "file", path: "/notes/a.md", recoveryKey: "dirty_a" },
        { kind: "untitled", path: null, recoveryKey: "draft" },
      ],
      activeTabIndex: 1,
    })
  })

  it("drops an unreadable hot exit list instead of trusting part of it", () => {
    const json = JSON.stringify({
      folder: null,
      openPaths: ["/notes/a.md"],
      activePath: "/notes/a.md",
      hotExitTabs: [{ kind: "file", path: "/notes/a.md", recoveryKey: null }, { kind: "bogus" }],
    })
    const parsed = parseSessionState(json)
    expect(parsed).not.toBeNull()
    expect(parsed?.openPaths).toEqual(["/notes/a.md"])
    expect(parsed?.hotExitTabs).toBeUndefined()
  })

  it("clamps an out-of-range active tab index to the tab list", () => {
    const json = JSON.stringify({
      folder: null,
      openPaths: [],
      activePath: null,
      hotExitTabs: [{ kind: "untitled", path: null, recoveryKey: "draft" }],
      activeTabIndex: 9,
    })
    expect(parseSessionState(json)?.activeTabIndex).toBe(0)
  })

  it("round-trips readingPositions and per-tab hot-exit positions while omitting origin/empty entries", () => {
    let ws = createWorkspace()
    ws = addTab(ws, createFileSession(2, "/notes/a.md", "a", {
      resolvedPath: "/notes/a.md", fingerprint: "v1:a",
    }))
    ws = addTab(ws, createFileSession(3, "/notes/b.md", "b", {
      resolvedPath: "/notes/b.md", fingerprint: "v1:b",
    }))
    ws = addTab(ws, createSession(4))
    ws = { ...ws, activeId: 4 }

    expect(Object.keys(extractSessionState(ws)).sort()).toEqual(["activePath", "folder", "openPaths"])
    expect(Object.keys(extractSessionState(ws, undefined, { readingPositions: {} })).sort()).toEqual([
      "activePath",
      "folder",
      "openPaths",
    ])

    const posA = { line: 24, col: 5, topLine: 20, topOffsetPx: 8 }
    const posOrigin = { line: 1, col: 0, topLine: 1, topOffsetPx: 0 }
    const posUntitled = { line: 12, col: 3, topLine: 9, topOffsetPx: 4 }
    const posClosed = { line: 50, col: 0, topLine: 45, topOffsetPx: 0 }

    const posStore = createReadingPositionStore()
    posStore.remember("/notes/a.md", posA)
    posStore.remember("/notes/closed.md", posClosed)
    const snapshot = posStore.snapshot()

    const extracted = extractSessionState(
      ws,
      new Map([[4, "draft_4"]]),
      {
        readingPositions: snapshot,
        tabPositions: new Map([
          [2, posA],
          [3, posOrigin],
          [4, posUntitled],
        ]),
      },
    )

    expect(extracted.readingPositions).toEqual(snapshot)
    expect(extracted.hotExitTabs).toEqual([
      { kind: "file", path: "/notes/a.md", recoveryKey: null, position: posA },
      { kind: "file", path: "/notes/b.md", recoveryKey: null },
      { kind: "untitled", path: null, recoveryKey: "draft_4", position: posUntitled },
    ])
    expect("position" in (extracted.hotExitTabs?.[1] ?? {})).toBe(false)

    const reparsed = parseSessionState(JSON.stringify(extracted))
    expect(reparsed).toEqual(extracted)
    const restoredStore = createReadingPositionStore(reparsed?.readingPositions)
    expect(restoredStore.lookup("/notes/a.md")).toEqual(posA)
    expect(restoredStore.lookup("/notes/closed.md")).toEqual(posClosed)
  })

  it("ignores malformed readingPositions and hot-exit tab positions without dropping hotExitTabs", () => {
    const validPos = { line: 15, col: 2, topLine: 10, topOffsetPx: 6 }
    const store = createReadingPositionStore()
    store.remember("/notes/a.md", validPos)
    const validSnapshot = store.snapshot()

    const jsonWithBadEntries = JSON.stringify({
      folder: "/notes",
      openPaths: ["/notes/a.md", "/notes/b.md"],
      activePath: "/notes/a.md",
      readingPositions: {
        ...validSnapshot,
        "not-a-valid-key": validPos,
        "0000000000000000": { line: -3, col: "nope" },
      },
      hotExitTabs: [
        { kind: "file", path: "/notes/a.md", recoveryKey: null, position: { line: "invalid" } },
        { kind: "untitled", path: null, recoveryKey: "draft_u", position: validPos },
      ],
      activeTabIndex: 1,
    })

    const parsed = parseSessionState(jsonWithBadEntries)
    expect(parsed).toEqual({
      folder: "/notes",
      openPaths: ["/notes/a.md", "/notes/b.md"],
      activePath: "/notes/a.md",
      readingPositions: validSnapshot,
      hotExitTabs: [
        { kind: "file", path: "/notes/a.md", recoveryKey: null },
        { kind: "untitled", path: null, recoveryKey: "draft_u", position: validPos },
      ],
      activeTabIndex: 1,
    })
    expect("position" in (parsed?.hotExitTabs?.[0] ?? {})).toBe(false)

    const jsonNonObjectMap = JSON.stringify({
      folder: "/notes",
      openPaths: ["/notes/a.md"],
      activePath: "/notes/a.md",
      readingPositions: "corrupted",
      hotExitTabs: [
        { kind: "file", path: "/notes/a.md", recoveryKey: null, position: { line: 1, col: 0, topLine: 1, topOffsetPx: 0 } },
      ],
      activeTabIndex: 0,
    })
    const parsedNonObject = parseSessionState(jsonNonObjectMap)
    expect(parsedNonObject).toEqual({
      folder: "/notes",
      openPaths: ["/notes/a.md"],
      activePath: "/notes/a.md",
      hotExitTabs: [
        { kind: "file", path: "/notes/a.md", recoveryKey: null },
      ],
      activeTabIndex: 0,
    })
    expect("readingPositions" in (parsedNonObject ?? {})).toBe(false)
  })
})
