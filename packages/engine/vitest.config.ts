import { availableParallelism } from "node:os"
import { defineConfig } from "vitest/config"

const MAX_WORKERS = process.env.CI
  ? 4
  : Math.max(2, Math.min(4, Math.floor(availableParallelism() / 2)))

export default defineConfig({
  test: {
    // Core-aware worker threads hit the throughput sweet spot without thrashing
    // V8/WASM initialization or starving 5s async Shiki/Mermaid timers. `threads`
    // (not `vmThreads`) keeps standard per-file isolation semantics.
    pool: "threads",
    maxWorkers: MAX_WORKERS,
    environment: "happy-dom",
    setupFiles: ["./test/setup.ts"],
    // Unit suite only: `bench/perfGate.test.ts` runs through vitest.perf.config.ts
    // (single worker) so timed wall-clock budgets are never measured under load.
    include: ["test/**/*.test.ts"],
  },
})
