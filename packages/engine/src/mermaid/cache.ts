import { BoundedLru } from "../cache/boundedLru"
import { sha256Hex } from "./sha256"
import {
  MERMAID_MAX_CACHED_SVG_BYTES,
  MERMAID_MAX_ID_BYTES,
  isSafeCachedMermaidSvg,
  isValidMermaidEntryId,
  utf8ByteLength,
} from "./svgSafety"
import type { SvgDimensions } from "./svgSize"

export {
  MERMAID_MAX_CACHED_SVG_BYTES,
  MERMAID_MAX_ID_BYTES,
  isSafeCachedMermaidSvg,
  isValidMermaidEntryId,
  utf8ByteLength,
}

/** Bump whenever persistent SVG envelope format changes. */
export const MERMAID_CACHE_SCHEMA_VERSION = "omd-mmd-cache-v1"
/** Must match installed `mermaid` version (guarded in `test/mermaidRenderer.test.ts`). */
export const MERMAID_RUNTIME_VERSION = "11.17.2"
export const MERMAID_DIMENSION_CACHE_MAX_ENTRIES = 1024
export const MERMAID_MAX_DIMENSION_PX = 100_000

export interface CachedMermaidSvg {
  readonly id: string
  readonly svg: string
  readonly dimensions?: SvgDimensions | null
  readonly idPattern?: RegExp | null
}

/**
 * Narrow host-injected persistent cache contract. Desktop binds this to Rust's
 * `app_cache_dir()` content-addressed store; future native hosts (e.g. macOS)
 * or browser harnesses can supply their own backend or leave it unset.
 *
 * `key` is always a 64-character lowercase SHA-256 hex digest.
 */
export interface MermaidPersistentEntry {
  readonly id: string
  readonly svg: string
  readonly dimensions?: SvgDimensions | null
}

export interface MermaidPersistentCache {
  get(key: string): Promise<MermaidPersistentEntry | null>
  set(key: string, entry: MermaidPersistentEntry): Promise<void>
  loadDimensions?(): Promise<Readonly<Record<string, SvgDimensions>>>
  clear?(): Promise<void>
}

const MERMAID_SVG_CACHE_MAX_ENTRIES = 64
const MERMAID_SVG_CACHE_MAX_BYTES = 8 * 1024 * 1024
const HEX64_RE = /^[0-9a-f]{64}$/

export function createMermaidSvgCache() {
  return new BoundedLru<string, CachedMermaidSvg>({
    maxEntries: MERMAID_SVG_CACHE_MAX_ENTRIES,
    maxSize: MERMAID_SVG_CACHE_MAX_BYTES,
    sizeOf: entry => entry.svg.length * 2,
  })
}

export function createMermaidDimensionCache() {
  return new BoundedLru<string, SvgDimensions>({
    maxEntries: MERMAID_DIMENSION_CACHE_MAX_ENTRIES,
    maxSize: MERMAID_DIMENSION_CACHE_MAX_ENTRIES,
    sizeOf: () => 1,
  })
}

export function computeMermaidDiskKey(keyMaterial: string): string {
  return sha256Hex(keyMaterial)
}

export function isValidMermaidDiskKey(key: string): boolean {
  return HEX64_RE.test(key)
}

export function isValidSvgDimensions(dim: unknown): dim is SvgDimensions {
  if (!dim || typeof dim !== "object") return false
  const { width, height } = dim as { width?: unknown; height?: unknown }
  return (
    typeof width === "number"
    && typeof height === "number"
    && Number.isFinite(width)
    && Number.isFinite(height)
    && width > 0
    && height > 0
    && width <= MERMAID_MAX_DIMENSION_PX
    && height <= MERMAID_MAX_DIMENSION_PX
  )
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

function buildIdPattern(id: string): RegExp | null {
  return id ? new RegExp(`${escapeRegExp(id)}(?![0-9])`, "g") : null
}

export function createCachedMermaidEntry(
  id: string,
  svg: string,
  dimensions: SvgDimensions | null,
): CachedMermaidSvg {
  return {
    id,
    svg,
    dimensions,
    idPattern: buildIdPattern(id),
  }
}

/**
 * Rewrite the cached root SVG id to a fresh unique id so identical Mermaid
 * blocks in the same document (or inline preview + zoom lightbox) never collide
 * on `<style>` selectors or `url(#...)` defs.
 * Negative lookahead on digits ensures `omd-mmd-1` never rewrites `omd-mmd-10`.
 * A replacer function avoids `$` replacement pattern interpolation on custom ids.
 */
export function instantiateCachedMermaidSvg(
  entry: Pick<CachedMermaidSvg, "id" | "svg"> & { readonly idPattern?: RegExp | null },
  nextId: string,
): string {
  if (!entry.id || entry.id === nextId) return entry.svg
  const pattern = entry.idPattern ?? buildIdPattern(entry.id)
  return pattern ? entry.svg.replace(pattern, () => nextId) : entry.svg
}
