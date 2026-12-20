import { availableParallelism } from "node:os"
import { defineConfig } from "vitest/config"

const MAX_WORKERS = process.env.CI
  ? 4
  : Math.max(2, Math.min(6, Math.floor(availableParallelism() / 2)))

export default defineConfig({
  test: {
    // Vitest's `threads` pool keeps per-file isolation while avoiding `forks`'
    // process startup (verified 20/20 CI=1 soak runs, 0 flakes, ~70s avg).
    // `vmThreads` was rejected: Vitest documents global/`instanceof` mismatches
    // and memory leaks for VM contexts, and it flaked locally.
    pool: "threads",
    maxWorkers: MAX_WORKERS,
    environment: "happy-dom",
    setupFiles: ["./test/setup.ts"],
    // e2e/ is Playwright territory (real Chromium via e2e/harness.html); the
    // default glob would collect its *.spec.ts into happy-dom and fail.
    exclude: ["**/node_modules/**", "**/dist/**", "e2e/**"],
  },
})
