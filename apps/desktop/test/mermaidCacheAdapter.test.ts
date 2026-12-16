// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest"
import { createTauriMermaidCacheAdapter } from "../src/mermaidCacheAdapter"
import {
  MERMAID_DISK_CACHE_KEY_HEX_LEN,
  MERMAID_DISK_CACHE_MAX_SVG_BYTES,
} from "../src/constants"

const VALID_KEY = "a".repeat(MERMAID_DISK_CACHE_KEY_HEX_LEN)

describe("createTauriMermaidCacheAdapter", () => {
  it("invokes narrow Rust mermaid_cache commands with expected argument names and null dimensions", async () => {
    const calls: Array<{ cmd: string; args?: Record<string, unknown> }> = []
    const invoke = vi.fn(async (cmd: string, args?: Record<string, unknown>): Promise<unknown> => {
      calls.push({ cmd, args })
      if (cmd === "mermaid_cache_get") {
        return {
          id: "omd-mmd-1",
          svg: '<svg id="omd-mmd-1" width="300" height="120"></svg>',
          dimensions: { width: 300, height: 120 },
        }
      }
      if (cmd === "mermaid_cache_dimensions") {
        return { [VALID_KEY]: { width: 300, height: 120 } }
      }
      return undefined
    })

    const adapter = createTauriMermaidCacheAdapter(
      <T,>(cmd: string, args?: Record<string, unknown>) => invoke(cmd, args) as Promise<T>,
    )
    const entry = await adapter.get(VALID_KEY)
    expect(entry?.id).toBe("omd-mmd-1")
    await adapter.set(VALID_KEY, {
      id: "omd-mmd-1",
      svg: '<svg id="omd-mmd-1"></svg>',
      dimensions: { width: 300, height: 120 },
    })
    await adapter.set(VALID_KEY, {
      id: "omd-mmd-2",
      svg: '<svg id="omd-mmd-2"></svg>',
      dimensions: null,
    })
    const dims = await adapter.loadDimensions?.()
    expect(dims?.[VALID_KEY]).toEqual({ width: 300, height: 120 })
    await adapter.clear?.()

    expect(calls.map(c => c.cmd)).toEqual([
      "mermaid_cache_get",
      "mermaid_cache_put",
      "mermaid_cache_put",
      "mermaid_cache_dimensions",
      "mermaid_cache_clear",
    ])
    expect(calls[1].args).toEqual({
      key: VALID_KEY,
      entry: {
        id: "omd-mmd-1",
        svg: '<svg id="omd-mmd-1"></svg>',
        dimensions: { width: 300, height: 120 },
      },
    })
    expect(calls[2].args).toEqual({
      key: VALID_KEY,
      entry: {
        id: "omd-mmd-2",
        svg: '<svg id="omd-mmd-2"></svg>',
        dimensions: null,
      },
    })
  })

  it("short-circuits invalid keys (length + non-hex) and UTF-8 oversize entries, and fails open on IPC errors", async () => {
    const invoke = vi.fn(async () => {
      throw new Error("ipc unavailable")
    })
    const adapter = createTauriMermaidCacheAdapter(invoke)

    const nonHex64 = "g".repeat(MERMAID_DISK_CACHE_KEY_HEX_LEN)
    const upperHex64 = "A".repeat(MERMAID_DISK_CACHE_KEY_HEX_LEN)

    expect(await adapter.get("short-key")).toBeNull()
    expect(await adapter.get(nonHex64)).toBeNull()
    expect(await adapter.get(upperHex64)).toBeNull()
    await adapter.set("short-key", { id: "m1", svg: "<svg></svg>", dimensions: null })
    await adapter.set(nonHex64, { id: "m1", svg: "<svg></svg>", dimensions: null })
    await adapter.set(upperHex64, { id: "m1", svg: "<svg></svg>", dimensions: null })

    // UTF-16 `.length` is ~350k (< 1 MiB) while UTF-8 byte length exceeds 1 MiB.
    const multibyteOversize = `<svg><text>${"图".repeat(Math.floor(MERMAID_DISK_CACHE_MAX_SVG_BYTES / 3) + 10)}</text></svg>`
    expect(multibyteOversize.length).toBeLessThan(MERMAID_DISK_CACHE_MAX_SVG_BYTES)
    await adapter.set(VALID_KEY, { id: "m1", svg: multibyteOversize, dimensions: null })
    expect(invoke).not.toHaveBeenCalled()

    // Valid calls fail open without throwing when IPC rejects.
    expect(await adapter.get(VALID_KEY)).toBeNull()
    await expect(adapter.set(VALID_KEY, { id: "m1", svg: "<svg></svg>", dimensions: null })).resolves.toBeUndefined()
    expect(await adapter.loadDimensions?.()).toEqual({})
    await expect(adapter.clear?.()).resolves.toBeUndefined()
  })
})
