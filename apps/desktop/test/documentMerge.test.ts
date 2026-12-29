import { describe, expect, it } from "vitest"
import { mergeDocuments, type MergeInput, type MergeResult } from "../src/documentMerge"

const BASE = ["a", "b", "c", "d", "e", "f", "g", "h", "i", "j"]

function doc(lines: readonly string[], eol = "\n"): string {
  return lines.map(line => `${line}${eol}`).join("")
}

function edit(lines: readonly string[], index: number, text: string): string[] {
  return lines.map((line, at) => (at === index ? text : line))
}

function remove(lines: readonly string[], index: number): string[] {
  return lines.filter((_, at) => at !== index)
}

function applyResult(local: string, result: MergeResult): string {
  if (result.kind === "conflict") return "CONFLICT"
  let out = local
  for (const change of [...result.changes].sort((x, y) => y.from - x.from)) {
    out = out.slice(0, change.from) + change.insert + out.slice(change.to)
  }
  return out
}

function merge(input: MergeInput): string {
  return applyResult(input.local, mergeDocuments(input))
}

describe("mergeDocuments: writer kinds", () => {
  it("fresh writer editing elsewhere merges", () => {
    const saved = edit(BASE, 1, "user")
    const disk = edit(saved, 5, "agent")
    expect(merge({ synced: doc(BASE), saved: doc(saved), local: doc(saved), disk: doc(disk) }))
      .toBe(doc(disk))
  })

  it("fresh writer appending right after the user's text merges", () => {
    const synced = doc(["a", "b"])
    const saved = doc(["a", "b", "user para"])
    const disk = doc(["a", "b", "user para", "agent para"])
    expect(merge({ synced, saved, local: saved, disk })).toBe(disk)
  })

  it("fresh writer rewriting the user's saved text conflicts", () => {
    const saved = edit(BASE, 1, "user")
    const disk = edit(saved, 1, "agent rewrite")
    expect(merge({ synced: doc(BASE), saved: doc(saved), local: doc(saved), disk: doc(disk) }))
      .toBe("CONFLICT")
  })

  it("fresh writer deleting the user's saved text conflicts", () => {
    const saved = edit(BASE, 1, "user")
    const disk = remove(saved, 1)
    expect(merge({ synced: doc(BASE), saved: doc(saved), local: doc(saved), disk: doc(disk) }))
      .toBe("CONFLICT")
  })

  it("stale writer keeps the user's saved and unsaved text", () => {
    const saved = edit(BASE, 1, "user")
    const local = edit(saved, 3, "typing")
    const disk = edit(BASE, 5, "agent")
    expect(merge({ synced: doc(BASE), saved: doc(saved), local: doc(local), disk: doc(disk) }))
      .toBe(doc(edit(local, 5, "agent")))
  })

  it("stale writer from an intermediate autosave never reverts newer saved text", () => {
    const intermediate = edit(BASE, 1, "user1")
    const saved = edit(intermediate, 3, "user2")
    const disk = edit(intermediate, 7, "agent")
    const merged = merge({ synced: doc(BASE), saved: doc(saved), local: doc(saved), disk: doc(disk) })
    expect([doc(edit(saved, 7, "agent")), "CONFLICT"]).toContain(merged)
  })

  it("stale writer from an intermediate autosave merges when the agent edit is far away", () => {
    const intermediate = edit(BASE, 1, "user1")
    const saved = edit(edit(intermediate, 3, "user2"), 4, "user3")
    const disk = edit(intermediate, 7, "agent")
    expect(merge({ synced: doc(BASE), saved: doc(saved), local: doc(saved), disk: doc(disk) }))
      .toBe(doc(edit(saved, 7, "agent")))
  })

  it("unsaved typing overlapping a disk change conflicts", () => {
    const local = edit(BASE, 3, "typing")
    const disk = edit(BASE, 3, "agent")
    expect(merge({ synced: doc(BASE), saved: doc(BASE), local: doc(local), disk: doc(disk) }))
      .toBe("CONFLICT")
  })

  it("stale intermediate writer resurrecting a line the user deleted conflicts", () => {
    const synced = doc(["a", "b", "c", "d"])
    const saved = doc(["a", "c", "D"])
    const disk = doc(["a", "b", "c", "D", "agent"])
    expect(merge({ synced, saved, local: saved, disk })).toBe("CONFLICT")
  })

  it("fresh writer inserting inside a multi-line user block conflicts", () => {
    const synced = doc(["a", "d"])
    const saved = doc(["a", "u1", "u2", "d"])
    const disk = doc(["a", "u1", "agent", "u2", "d"])
    expect(merge({ synced, saved, local: saved, disk })).toBe("CONFLICT")
  })
})

describe("mergeDocuments: edge cases", () => {
  it("clean tab takes the disk text", () => {
    const disk = edit(remove(BASE, 2), 6, "agent")
    expect(merge({ synced: doc(BASE), saved: doc(BASE), local: doc(BASE), disk: doc(disk) }))
      .toBe(doc(disk))
  })

  it("returns no changes when disk equals local or saved", () => {
    const local = edit(BASE, 2, "typing")
    expect(mergeDocuments({ synced: doc(BASE), saved: doc(BASE), local: doc(local), disk: doc(local) }))
      .toEqual({ kind: "merged", changes: [], restored: false })
    expect(mergeDocuments({ synced: doc(BASE), saved: doc(BASE), local: doc(local), disk: doc(BASE) }))
      .toEqual({ kind: "merged", changes: [], restored: false })
  })

  it("identical edits on both sides keep one copy", () => {
    const local = edit(BASE, 2, "same")
    const disk = edit(edit(BASE, 2, "same"), 7, "agent")
    expect(merge({ synced: doc(BASE), saved: doc(BASE), local: doc(local), disk: doc(disk) }))
      .toBe(doc(disk))
  })

  it("two inserts at the same point conflict instead of picking an order", () => {
    const base = doc(["a", "b"])
    expect(merge({ synced: base, saved: base, local: doc(["a", "mine", "b"]), disk: doc(["a", "theirs", "b"]) }))
      .toBe("CONFLICT")
  })

  it("deletion versus edit of the same line conflicts", () => {
    expect(merge({
      synced: doc(BASE), saved: doc(BASE), local: doc(remove(BASE, 4)), disk: doc(edit(BASE, 4, "agent")),
    })).toBe("CONFLICT")
  })

  it("inserts at document start and end merge", () => {
    const local = [...BASE, "tail"]
    const disk = ["head", ...BASE]
    expect(merge({ synced: doc(BASE), saved: doc(BASE), local: doc(local), disk: doc(disk) }))
      .toBe(doc(["head", ...BASE, "tail"]))
  })

  it("preserves CRLF line endings", () => {
    const local = edit(BASE, 0, "A")
    const disk = edit(BASE, 8, "I")
    expect(merge({
      synced: doc(BASE, "\r\n"), saved: doc(BASE, "\r\n"), local: doc(local, "\r\n"), disk: doc(disk, "\r\n"),
    })).toBe(doc(edit(local, 8, "I"), "\r\n"))
  })

  it("handles a missing final newline", () => {
    const base = "x\na\nb"
    expect(merge({ synced: base, saved: base, local: "X\na\nb", disk: "x\na\nb\nc" })).toBe("X\na\nb\nc")
  })

  it("handles empty documents", () => {
    expect(merge({ synced: "", saved: "", local: "", disk: "hello\n" })).toBe("hello\n")
    expect(merge({ synced: "a\n", saved: "a\n", local: "a\nmine\n", disk: "" })).toBe("CONFLICT")
  })

  it("emits ascending non-overlapping changes", () => {
    const local = edit(BASE, 4, "typing")
    const disk = edit(edit(BASE, 0, "A"), 9, "J")
    const result = mergeDocuments({ synced: doc(BASE), saved: doc(BASE), local: doc(local), disk: doc(disk) })
    if (result.kind !== "merged") throw new Error("expected a merge")
    expect(result.changes.map(change => change.from)).toEqual([0, doc(local).length - 2])
  })
})

describe("mergeDocuments: restored fact", () => {
  const userSaved = edit(BASE, 1, "user")

  const rows: readonly {
    readonly name: string
    readonly input: MergeInput
    readonly restored: boolean
  }[] = [
    {
      name: "stale writer merge",
      input: {
        synced: doc(BASE),
        saved: doc(userSaved),
        local: doc(edit(userSaved, 3, "typing")),
        disk: doc(edit(BASE, 5, "agent")),
      },
      restored: true,
    },
    {
      name: "fresh writer merge",
      input: {
        synced: doc(BASE),
        saved: doc(userSaved),
        local: doc(userSaved),
        disk: doc(edit(userSaved, 5, "agent")),
      },
      restored: false,
    },
    {
      name: "clean tab merge",
      input: {
        synced: doc(BASE),
        saved: doc(BASE),
        local: doc(BASE),
        disk: doc(edit(BASE, 5, "agent")),
      },
      restored: false,
    },
    {
      name: "disk equal to saved",
      input: {
        synced: doc(BASE),
        saved: doc(userSaved),
        local: doc(userSaved),
        disk: doc(userSaved),
      },
      restored: false,
    },
  ]

  it.each(rows)("$name reports restored $restored", ({ input, restored }) => {
    const result = mergeDocuments(input)
    if (result.kind !== "merged") throw new Error("expected a merge")
    expect(result.restored).toBe(restored)
  })
})

describe("mergeDocuments: size ceiling", () => {
  const big = Array.from({ length: 2500 }, (_, index) => `line ${index}`)
  const rewritten = big.map(line => `${line} agent`)

  it("replaces a clean document wholesale", () => {
    const result = mergeDocuments({ synced: doc(big), saved: doc(big), local: doc(big), disk: doc(rewritten) })
    expect(applyResult(doc(big), result)).toBe(doc(rewritten))
  })

  it("conflicts when the local side has edits", () => {
    const local = edit(big, 0, "typing")
    expect(merge({ synced: doc(big), saved: doc(big), local: doc(local), disk: doc(rewritten) })).toBe("CONFLICT")
  })
})
