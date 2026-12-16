import { invoke } from "@tauri-apps/api/core"
import {
  hydrateMermaidDimensions,
  isValidMermaidDiskKey,
  setMermaidPersistentCache,
  utf8ByteLength,
  type MermaidPersistentCache,
  type MermaidPersistentEntry,
  type SvgDimensions,
} from "@omd/engine"
import { MERMAID_DISK_CACHE_MAX_SVG_BYTES } from "./constants"
import { getGlobalLogger } from "./logger"

export type MermaidCacheInvoke = <T>(
  cmd: string,
  args?: Record<string, unknown>,
) => Promise<T>

function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window
}

function logCacheFailure(action: string, error: unknown): void {
  const detail = error instanceof Error ? error.message : String(error)
  getGlobalLogger().debug("mermaid.cache", `${action} failed: ${detail}`)
}

/**
 * Narrow IPC wrapper around the Rust `mermaid_cache` commands backed by
 * `app_cache_dir()/mermaid-svg-v1/`. Every operation fails open to a cache miss
 * so disk errors never interrupt diagram rendering.
 */
export function createTauriMermaidCacheAdapter(
  call: MermaidCacheInvoke = invoke,
): MermaidPersistentCache {
  return {
    async get(key: string): Promise<MermaidPersistentEntry | null> {
      if (!isValidMermaidDiskKey(key)) return null
      try {
        const entry = await call<MermaidPersistentEntry | null>("mermaid_cache_get", { key })
        return entry ?? null
      } catch (error) {
        logCacheFailure("get", error)
        return null
      }
    },

    async set(key: string, entry: MermaidPersistentEntry): Promise<void> {
      if (!isValidMermaidDiskKey(key)) return
      if (utf8ByteLength(entry.svg) > MERMAID_DISK_CACHE_MAX_SVG_BYTES) return
      try {
        await call<void>("mermaid_cache_put", {
          key,
          entry: {
            id: entry.id,
            svg: entry.svg,
            dimensions: entry.dimensions ?? null,
          },
        })
      } catch (error) {
        // Best-effort persistence: log via the rate-limited diagnostics channel
        // without surfacing background disk cache failures to the editor UI.
        logCacheFailure("put", error)
      }
    },

    async loadDimensions(): Promise<Readonly<Record<string, SvgDimensions>>> {
      try {
        const dims = await call<Record<string, SvgDimensions>>("mermaid_cache_dimensions")
        return dims && typeof dims === "object" ? dims : {}
      } catch (error) {
        logCacheFailure("loadDimensions", error)
        return {}
      }
    },

    async clear(): Promise<void> {
      try {
        await call<void>("mermaid_cache_clear")
      } catch (error) {
        logCacheFailure("clear", error)
      }
    },
  }
}

/**
 * Install the Rust-backed persistent Mermaid cache when running inside a Tauri
 * webview and kick off non-blocking startup hydration of cached SVG dimensions.
 */
export function installDesktopMermaidCache(): boolean {
  if (!isTauriRuntime()) return false
  setMermaidPersistentCache(createTauriMermaidCacheAdapter())
  void hydrateMermaidDimensions()
  return true
}
