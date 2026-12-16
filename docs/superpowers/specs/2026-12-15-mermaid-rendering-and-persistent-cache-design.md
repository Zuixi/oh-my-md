# Mermaid Rendering Pipeline Optimization & Persistent SVG Cache

> **Status:** Approved for implementation (Issue #108)
> **Scope:** `@omd/engine` Mermaid pipeline & live-preview widget, desktop host adapter & `MediaLightbox`, and Rust `app_cache_dir()` content-addressed SVG cache.

## 1. Problem & Constraints

Mermaid rendering in `oh-my-md` had two distinct latency sources:

1. **In-session waste:**
   - Redundant `mermaid.parse(src)` immediately before `mermaid.render(id, src)` on every cache miss.
   - Strict FIFO queue with no cancellation, no visibility/interactive priority, and no coalescing of concurrent identical diagrams.
   - `MediaLightbox` and `exportRichHtml` bypassed the SVG cache (`useCache: false`), re-rendering already-displayed diagrams from scratch.
   - Calling `mermaid.render(id, src)` without a scratch host appended temporary `#d<id>` nodes directly to `document.body`, invalidating layout on the app shell.
   - Cold `estimatedHeight` always fell back to a static 200 px constant, causing heightmap jumps on windowed prune/remount cycles.
2. **Cold-start & reopen cost:**
   - The in-memory LRU died on app exit. Reopening a Mermaid-heavy document forced lazy-loading Mermaid (~2.7 MB across 65 chunks) and re-running DOM-bound `getBBox()` layout for every diagram.

**Hard architectural constraints:**
- `@omd/engine` must remain framework- and Tauri-free (host capabilities injected via narrow interfaces, enabling future native UI hosts such as a dedicated macOS shell).
- Cross-platform parity on macOS (WKWebView), Windows (WebView2), and Linux (WebKitGTK). WebView-managed `IndexedDB` and `Cache API` have inconsistent persistence, custom-scheme restrictions, and multi-window locking quirks under WKWebView/WebKitGTK; Rust-owned `app_cache_dir()` storage avoids all WebView storage inconsistencies with zero new Cargo crates.
- Strict trust boundary: no renderer-supplied paths (opaque validated 64-char hex keys only), atomic writes, bounded disk quotas, and structural SVG validation before persisting or mounting cached markup.

## 2. Deep Module Architecture

### 2.1 Engine Layer (`packages/engine/src/mermaid/` & `decorations/`)

| Module | Single Responsibility |
| --- | --- |
| `mermaid/theme.ts` | `MermaidTheme`, `resolveDocumentMermaidTheme`, ref-counted `MutationObserver` for `data-theme`. |
| `mermaid/svgSafety.ts` | Structural inert-`<template>` DOM-tree SVG trust validator (tag denylist, delimiter-agnostic `on*`/`srcdoc` rejection, fragment-only URL check, CSS comment/escape-normalized `url(#...)` & `@import`/`expression`/`image-set` guard, UTF-8 byte counter, and entry ID validator). |
| `mermaid/cache.ts` | Bounded SVG LRU (64 entries / 8 MiB), non-promoting 1024-entry intrinsic dimension table, pure-TS synchronous SHA-256 content key hashing, `$`-safe SVG ID rewriter, `MERMAID_RUNTIME_VERSION` pin, and `MermaidPersistentCache` host-adapter interface. |
| `mermaid/scheduler.ts` | Serial priority queue (`interactive > visible > background`) with microtask-batched drain start, identical-key flight coalescing, pre-execution abort eviction, per-job error isolation (waiters always settle and `inFlightByKey` never orphans), render-only 16 ms frame-budget yielding, and clean `MessageChannel` port closure. |
| `mermaid/renderer.ts` | Thin public facade: `peekMermaidSvg`, `peekMermaidDimensions`, `renderMermaidSvg`, `warmupMermaid`, `setMermaidPersistentCache`, `hydrateMermaidDimensions`, `setMermaidFontKey`, `subscribeMermaidFontKey`, `clearMermaidSvgCache`. Executes persistent-cache reads in parallel *before* entering the serial Mermaid queue or loading `mermaid.js`, applies editor typography CSS variables to the isolated off-screen `contain: layout style` scratch host, and relies on `suppressErrorRendering: true` without redundant `mermaid.parse()`. |
| `mermaid/svgSize.ts` | Single-pass `<svg>` opening-tag intrinsic dimension extraction and normalization. |
| `decorations/widgets/mermaid.ts` + `mermaidDom.ts` | Widget lifecycle, same-turn batched 32 ms settle window, zero-reflow priority (`[hidden]` tab check + ref-counted per-scroller `IntersectionObserver` + `visibleRanges`), theme + typography subscription with Safe Mode `renderBudget` guard, tile-scoped cleanup, and pure DOM builders. |
| `decorations/mermaidWarmup.ts` | Standalone `ViewPlugin` (keeping `buildDriver.ts` widget-agnostic) that idle-warms Mermaid when structural block updates introduce a Mermaid fence (including same-count replacements) and no persistent cache is suppressing eager load. |
| `decorations/blockWidget.ts` | Allows `renderInto()` to return `false` when aborted/inactive to skip redundant `measureBlockWidget` transactions. |

> **Note on `bindFunctions`:** All diagrams render under Mermaid `securityLevel: "strict"`, where interactive click callbacks are disabled by design. Cached and coalesced hits therefore intentionally omit `bindFunctions`; only the live primary render pass returns Mermaid's callback if present.

### 2.2 Cache Key & Persistence Protocol

Every diagram's canonical identity is:

```text
keyMaterial = `${MERMAID_CACHE_SCHEMA_VERSION}\0${MERMAID_RUNTIME_VERSION}\0${MERMAID_PALETTE_VERSION}\0${theme}\0${fontKey}\0${src}`
diskKey     = sha256Hex(keyMaterial)   // 64 lowercase hex chars [0-9a-f]{64}
```

- Including `MERMAID_CACHE_SCHEMA_VERSION`, `MERMAID_RUNTIME_VERSION` (verified in unit tests against installed `mermaid/package.json`), `MERMAID_PALETTE_VERSION`, `theme`, and `fontKey` (`${fontFamily}|${fontSize}|${lineHeight}`) guarantees automatic invalidation when Mermaid upgrades, palette rules, theme, or editor typography change.
- **Lookup sequence in `renderMermaidSvg()`:**
  1. Synchronous in-memory `svgCache.get(keyMaterial)` → 0 ms.
  2. Coalesced async `persistentCache.get(diskKey)` (runs outside the serial Mermaid queue, never loads `mermaid.js`, and skips SHA-256 hashing when `useCache: false` or no persistent cache is installed). On hit: verify cache epoch was not cleared mid-flight, validate `raw.id` + structural SVG safety, normalize and prefer normalized SVG dimensions, store in memory LRU + dimension cache, instantiate with caller's `targetId`, return in ~0.5–1 ms.
  3. On miss/failure: enter `scheduler.schedule(...)`, load `mermaid.js`, initialize only on theme change, render inside the typography-matched off-screen scratch host, normalize, write to memory LRU + dimension cache, and fire-and-forget `persistentCache.set(diskKey, entry)`.
- **Startup dimension hydration:** Desktop calls `hydrateMermaidDimensions()` once at boot (`mermaid_cache_dimensions`), seeding the 1024-entry in-memory dimension table keyed by `diskKey` so `MermaidWidget.estimatedHeight` is accurate before the first render (skipping SHA-256 completely when the table is empty).

### 2.3 Rust Persistent Cache (`apps/desktop/src-tauri/src/mermaid_cache.rs` + `mermaid_svg_safety.rs`)

- **Storage root:** `app.path().app_cache_dir()?.join("mermaid-svg-v1")`.
  - `entries/<64-hex>.json`: versioned envelope `{ schemaVersion: 1, id, svg, dimensions }`, written via `crate::atomic_write` (safe under multi-window concurrency).
  - `dimensions.json`: compact `HashMap<String, { width, height, updatedAtMs }>` capped at `MERMAID_DISK_CACHE_MAX_DIMENSIONS = 1024` (projected to `{ width, height }` over IPC and backward-compatible with legacy records without `updatedAtMs`), deterministically evicting oldest entries and pruned on quota eviction or self-heal unlink.
  - Startup housekeeping (`lib.rs`) runs `mermaid_cache::sweep_stale_staging(app.handle())` via `temp_sweep` on both the cache root and `entries/`.
- **Tauri commands (all `async fn` + `spawn_blocking`, classified `"internal"` in `security/command-inventory.toml`):**
  - `mermaid_cache::mermaid_cache_get(app, key) -> Result<Option<MermaidCacheEntry>, String>`
  - `mermaid_cache::mermaid_cache_put(app, key, entry) -> Result<(), String>`
  - `mermaid_cache::mermaid_cache_dimensions(app) -> Result<HashMap<String, MermaidCachedDimensions>, String>`
  - `mermaid_cache::mermaid_cache_clear(app) -> Result<(), String>`
- **Bounds & eviction (cross-layer drift-guarded across Engine ↔ Desktop ↔ Rust):**
  - `MERMAID_DISK_CACHE_KEY_HEX_LEN = 64` (strict lowercase hex validation; rejects any non-hex or wrong-length key before constructing a path).
  - `MERMAID_DISK_CACHE_MAX_SVG_BYTES = 1 * 1024 * 1024` (1 MiB raw UTF-8 SVG cap).
  - `MERMAID_DISK_CACHE_MAX_ENVELOPE_BYTES = 1536 * 1024` (1.5 MiB serialized JSON envelope cap, giving headroom for JSON quote escaping and metadata).
  - `MERMAID_DISK_CACHE_MAX_TOTAL_BYTES = 32 * 1024 * 1024` (32 MiB total ceiling).
  - `MERMAID_DISK_CACHE_MAX_ENTRIES = 512` (file count ceiling; oldest-mtime with deterministic filename tie-breaking evicted on write, pruning `dimensions.json`).
  - `MERMAID_DISK_CACHE_MAX_DIMENSIONS = 1024`.
  - `MERMAID_DISK_CACHE_MAX_ID_BYTES = 128`.
  - `MERMAID_DISK_CACHE_MAX_DIMENSION_PX = 100_000`.
- **Trust boundary validation (both Rust write/read and Engine read):**
  - Reject symlinks (`symlink_metadata`) and non-regular files/FIFOs via `open_regular_file_nofollow` (`O_NONBLOCK | O_NOFOLLOW` + `fstat` on Unix, delegating to `scoped_io::open_regular_file` on non-Unix), with a strict post-read byte cap via `Read::take(max + 1)`.
  - Structural SVG scanner (`mermaid_svg_safety.rs` ↔ `svgSafety.ts`) rejects forbidden tags, delimiter-agnostic `on*` / `srcdoc` attributes, non-`#fragment` URL attributes (after HTML entity decoding), dangerous CSS (`@import`, `expression(`, `image-set(`, `-moz-binding`, `behavior:`, non-`#` `url(...)` after comment/escape/entity normalization), `<!DOCTYPE`/`<!ENTITY`/`<?`, and extra root elements, while allowing legitimate Mermaid text labels.
  - Corrupt or untrusted disk entries return `None`, unlink themselves, and prune their key from `dimensions.json` so rendering self-heals transparently via Mermaid.
  - Trust assumption: disk entries are treated as untrusted against external tampering; `mermaid_cache_*` commands are `internal` webview IPCs bounded by strict key/size/SVG validation and quotas.

### 2.4 Desktop Integration

- `apps/desktop/src/mermaidCacheAdapter.ts`: narrow IPC wrapper validating full 64-hex keys and UTF-8 byte lengths, logging failures via `getGlobalLogger().debug("mermaid.cache", ...)` and failing open to cache misses; installed once at startup in `main.tsx` (gracefully degrades to no-op outside Tauri webviews).
- `apps/desktop/src/useShellEffects.ts`: updates editor typography CSS variables and pushes `${settings.fontFamily}|${settings.fontSize}|${settings.lineHeight}` via `setMermaidFontKey(...)` inside `useLayoutEffect` so initial Mermaid renders already carry the final typography key.
- `apps/desktop/src/MediaLightbox.tsx`: mounts warm cached diagrams synchronously via `peekMermaidSvg` (0 ms, zero loading flash), falling back to `interactive`-priority `renderMermaidSvg` with `AbortController` on close.

## 3. Verification Plan

- **Engine unit & regression tests:** pure-TS SHA-256 vectors, `MERMAID_RUNTIME_VERSION` lockstep with `mermaid/package.json`, full structural SVG bypass & false-positive matrix, UTF-8 multibyte size cap, throwing `mermaid.initialize` scheduler recovery, typography scratch-host + mounted widget rerender, persistent cache epoch/id/dimension hardening, warmup same-count replacement, copy-timer tile ownership, and `PERF-01`/`PERF-03` perf gate.
- **Rust unit tests (`mermaid_cache_tests.rs`):** key validation rejection, atomic put/get round-trip, camelCase `serde_json::to_string` assertions, full SVG bypass & false-positive matrix, raw SVG vs serialized envelope size boundaries, wrong `schemaVersion`, corrupt/oversize `dimensions.json`, Unix symlink rejection, deterministic `File::set_modified` entry-cap and total-byte eviction with `dimensions.json` pruning, deterministic dimensions-cap eviction, concurrent put/read threads, `sweep_stale_staging`, and `command_inventory_tests`.
- **Desktop & real-browser tests:** `crossLayerConstants.test.ts` (Engine ↔ Desktop ↔ Rust drift assertions), `mermaidCacheAdapter.test.ts`, `MediaLightbox.test.tsx`, `pnpm build:web` (zero Rollup warnings), `cargo fmt`/`clippy`/`test`/`build --no-default-features`, and Playwright real-Chrome `mermaid-ux.spec.ts` + `media-lightbox.spec.ts`.
