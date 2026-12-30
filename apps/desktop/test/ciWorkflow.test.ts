import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { describe, expect, it } from "vitest"

// CI is the only place clippy and dependency advisories run; a silent removal
// would look exactly like a green build, so the workflow contract is tested
// like any other cross-layer contract.
const REPO_ROOT = resolve(process.cwd(), "..", "..")
const readRepo = (relative: string) =>
  readFileSync(resolve(REPO_ROOT, relative), "utf8").replace(/\r\n/g, "\n")

const WORKFLOW = readRepo(".github/workflows/ci.yml")
const TAURI_COMPILE_ACTION = readRepo(".github/actions/tauri-compile/action.yml")
const CACHE_CLEANUP_WORKFLOW = readRepo(".github/workflows/cache-cleanup.yml")

function jobBlock(name: string, nextName?: string): string {
  // Anchor on the newline: `  rust:` also occurs inside the indented
  // paths-filter YAML of the `changes` job.
  const start = WORKFLOW.indexOf(`\n  ${name}:\n`) + 1
  if (start <= 0) throw new Error(`missing ${name} job`)
  const end = nextName
    ? WORKFLOW.indexOf(`\n  ${nextName}:\n`, start + 1) + 1
    : WORKFLOW.length
  return WORKFLOW.slice(start, end < 0 ? WORKFLOW.length : end)
}

describe("CI workflow", () => {
  it("runs clippy with warnings denied on the Rust matrix", () => {
    const rust = jobBlock("rust", "bench")
    expect(rust).toContain("components: rustfmt, clippy")
    expect(rust).toContain(
      "cargo clippy --manifest-path apps/desktop/src-tauri/Cargo.toml --all-targets -- -D warnings",
    )
    // Warnings-as-errors must not be softened by a continue-on-error gate.
    expect(rust).not.toContain("continue-on-error")
  })

  it("keeps a dependency audit job that is visible but advisory and uses prebuilt cargo-audit", () => {
    const audit = jobBlock("audit", "rust")
    expect(audit).toContain("pnpm audit --prod --audit-level high")
    expect(audit).toContain("taiki-e/install-action@")
    expect(audit).not.toContain("cargo install cargo-audit")
    expect(audit).toContain("cargo audit --manifest-path apps/desktop/src-tauri/Cargo.toml")
    // Both audit steps must carry continue-on-error so a JS advisory never
    // short-circuits cargo audit.
    expect(audit.match(/continue-on-error:\s*true/g)?.length ?? 0).toBeGreaterThanOrEqual(2)
  })

  it("shards engine, desktop, and real-browser E2E suites with Playwright browser caching", () => {
    const engine = jobBlock("engine", "perf")
    expect(engine).toContain("needs.changes.outputs.engine == 'true'")
    expect(engine).toContain("shard: [1, 2]")
    expect(engine).toContain("if: matrix.shard == 1")
    expect(engine).toContain("pnpm --filter @omd/engine exec tsc --noEmit")
    expect(engine).toContain("pnpm --filter @omd/engine exec vitest run --shard=${{ matrix.shard }}/2")

    const desktop = jobBlock("desktop", "e2e")
    expect(desktop).toContain("if: ${{ needs.changes.outputs.desktop == 'true' }}")
    expect(desktop).toContain("shard: [1, 2]")
    expect(desktop).toContain("tsc -p tsconfig.test.json")
    expect(desktop).toContain("vitest run --shard=${{ matrix.shard }}/2")
    expect(desktop).toContain("pnpm build:web")

    const e2e = jobBlock("e2e", "audit")
    expect(e2e).toContain("if: ${{ needs.changes.outputs.e2e == 'true' }}")
    expect(e2e).toContain("shard: [1, 2, 3]")
    expect(e2e).toMatch(/uses: actions\/cache@[0-9a-f]{40}\b/)
    expect(e2e).toContain("path: ~/.cache/ms-playwright")
    expect(e2e).toContain("steps.playwright-cache.outputs.cache-hit != 'true'")
    expect(e2e).toContain("playwright install chromium --with-deps")
    expect(e2e).toContain("steps.playwright-cache.outputs.cache-hit == 'true'")
    expect(e2e).toContain("playwright install-deps chromium")
    expect(e2e).toContain("test:e2e --shard=${{ matrix.shard }}/3")
    expect(e2e).not.toContain("container:")
  })

  it("delegates change classification to .githooks/classify.py, pins fixed macOS and Windows runners, and gates ci-result fail-closed", () => {
    expect(WORKFLOW).toContain("ready_for_review")
    expect(WORKFLOW).not.toContain("dorny/paths-filter")
    expect(WORKFLOW).not.toContain("pull-requests: read")
    expect(WORKFLOW).not.toContain("macos-latest")
    expect(WORKFLOW).not.toContain("windows-latest")
    expect(WORKFLOW).not.toContain("macos-15-intel")

    const changes = jobBlock("changes", "contracts")
    expect(changes).toContain("fetch-depth: 0")
    expect(changes).toContain("python3 .githooks/classify.py")
    expect(changes).toContain('--base "$BASE_SHA"')
    expect(changes).toContain('--event-name "$EVENT_NAME"')
    expect(changes).toContain('--draft "$IS_DRAFT"')
    expect(changes).toContain('--github-output "$GITHUB_OUTPUT"')
    for (const output of [
      "engine: ${{ steps.classify.outputs.engine }}",
      "desktop: ${{ steps.classify.outputs.desktop }}",
      "contracts: ${{ steps.classify.outputs.contracts }}",
      "e2e: ${{ steps.classify.outputs.e2e }}",
      "rust: ${{ steps.classify.outputs.rust }}",
      "export_smoke: ${{ steps.classify.outputs.export_smoke }}",
      "rust_deps: ${{ steps.classify.outputs.rust_deps }}",
      "rust_os: ${{ steps.classify.outputs.rust_os }}",
      "rust_tiered: ${{ steps.classify.outputs.rust_tiered }}",
    ]) {
      expect(changes).toContain(output)
    }

    const rust = jobBlock("rust", "bench")
    expect(rust).toContain("if: ${{ needs.changes.outputs.rust == 'true' }}")
    expect(rust).toContain("fromJSON(needs.changes.outputs.rust_os")

    const ciResult = jobBlock("ci-result")
    expect(ciResult).toContain("name: CI result")
    expect(ciResult).toContain("needs: [quality, changes, contracts, engine, perf, desktop, e2e, rust]")
    expect(ciResult).toContain("github.event_name != 'schedule'")
    expect(ciResult).toContain("CONTRACTS: ${{ needs.contracts.result }}")
    expect(ciResult).toContain('"contracts:$CONTRACTS"')
    expect(ciResult).toContain("RUST_TIERED: ${{ needs.changes.outputs.rust_tiered }}")
    expect(ciResult).toContain('if [ "$RUST_TIERED" = "true" ]')
  })

  it("runs cross-layer contract guards in a lightweight job when desktop is skipped without triggering E2E", () => {
    const contracts = jobBlock("contracts", "engine")
    expect(contracts).toContain(
      "if: ${{ needs.changes.outputs.contracts == 'true' && needs.changes.outputs.desktop != 'true' }}",
    )
    expect(contracts).toContain("pnpm test:contracts")

    const desktop = jobBlock("desktop", "e2e")
    expect(desktop).not.toContain("outputs.contracts")

    const e2e = jobBlock("e2e", "audit")
    expect(e2e).not.toContain("outputs.contracts")

    const audit = jobBlock("audit", "rust")
    expect(audit).toContain("needs.changes.outputs.contracts == 'true'")
  })

  it("path-gates export-smoke with a single-pass dual-binary build in the Rust matrix and warms release caches on macos-15", () => {
    const rust = jobBlock("rust", "bench")
    expect(rust).toContain("shared-key: ci-rust")
    expect(rust).toContain("save-if: ${{ github.ref == 'refs/heads/main' }}")
    expect(rust).toContain("if: ${{ needs.changes.outputs.export_smoke != 'true' }}")
    expect(rust).toContain("node scripts/task.mjs build rust")
    expect(rust).toContain("if: ${{ needs.changes.outputs.export_smoke == 'true' }}")
    expect(rust).toContain(
      "cargo build --manifest-path apps/desktop/src-tauri/Cargo.toml --bins --features export-smoke",
    )
    expect(rust).toContain("./apps/desktop/src-tauri/target/debug/export-smoke")
    expect(rust).not.toContain("cargo run --manifest-path")
    expect(rust).not.toContain("pnpm --filter @omd/desktop build")

    const bench = jobBlock("bench", "release-cache")
    expect(bench).toContain("github.event_name == 'push' && needs.changes.outputs.engine == 'true'")

    const releaseCache = jobBlock("release-cache", "ci-result")
    expect(releaseCache).toContain("!cancelled()")
    expect(releaseCache).toContain("github.event_name == 'schedule'")
    expect(releaseCache).toContain("needs.changes.outputs.rust_deps == 'true'")
    expect(releaseCache).toContain("os: macos-15")
    expect(releaseCache).toContain("RUSTFLAGS: -D warnings")
    expect(releaseCache).toContain("shared-key: release")
    expect(releaseCache).toContain("uses: ./.github/actions/setup-pnpm")
    expect(releaseCache).toContain("uses: ./.github/actions/tauri-compile")
    expect(releaseCache).toContain("--target universal-apple-darwin --no-bundle")
    expect(releaseCache).toContain("bundle-args: --no-bundle")
    expect(releaseCache).toContain("aarch64-apple-darwin")
    expect(releaseCache).toContain("x86_64-apple-darwin")
    expect(releaseCache).not.toContain("cargo build --manifest-path")

    expect(TAURI_COMPILE_ACTION).toContain("pnpm --filter @omd/desktop tauri build")
    expect(TAURI_COMPILE_ACTION).toContain('{"build":{"beforeBuildCommand":""}}')
  })

  it("cleans up closed same-repo PR caches safely without touching the default branch", () => {
    expect(CACHE_CLEANUP_WORKFLOW).toContain("pull_request:")
    expect(CACHE_CLEANUP_WORKFLOW).toContain("- closed")
    expect(CACHE_CLEANUP_WORKFLOW).toContain("actions: write")
    expect(CACHE_CLEANUP_WORKFLOW).toContain("github.event.pull_request.head.repo.full_name == github.repository")
    expect(CACHE_CLEANUP_WORKFLOW).toContain('"$HEAD_REF" != "$DEFAULT_BRANCH"')
    expect(CACHE_CLEANUP_WORKFLOW).toContain('-f ref="$ref"')
    expect(CACHE_CLEANUP_WORKFLOW).toContain("gh api -X DELETE")
    // Untrusted branch names must flow through env vars, never inline in run:.
    const runBody = CACHE_CLEANUP_WORKFLOW.slice(CACHE_CLEANUP_WORKFLOW.indexOf("run: |"))
    expect(runBody).not.toContain("${{ github.event.pull_request.head.ref }}")
  })
})
