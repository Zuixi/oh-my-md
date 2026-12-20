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

function parseLockedVersions(lockfile: string, pkgName: string): string[] {
  const versions = new Set<string>()
  let inPackages = false
  for (const line of lockfile.split("\n")) {
    if (line === "packages:") {
      inPackages = true
      continue
    }
    if (inPackages && line.length > 0 && !line.startsWith(" ")) break
    if (!inPackages) continue
    const match = /^ {2}'?(@?[^@':\s]+)@([^':\s(]+)'?:$/.exec(line)
    if (match && match[1] === pkgName) versions.add(match[2]!)
  }
  return [...versions].sort()
}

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

  it("runs the real-browser suite in the pinned Playwright container matching pnpm-lock.yaml", () => {
    const e2e = jobBlock("e2e", "audit")
    const imageMatch = /image:\s*mcr\.microsoft\.com\/playwright:v(\d+\.\d+\.\d+)-noble/.exec(e2e)
    expect(imageMatch, "e2e must use the pinned official Playwright container image").not.toBeNull()

    const locked = parseLockedVersions(readRepo("pnpm-lock.yaml"), "@playwright/test")
    expect(locked).toHaveLength(1)
    expect(imageMatch![1]).toBe(locked[0])

    expect(e2e).toContain("options: --init --ipc=host")
    expect(e2e).toContain("pnpm_config_store_dir: /home/runner/setup-pnpm/node_modules/.bin/store")
    expect(e2e).not.toContain("playwright install chromium")
    expect(e2e).toContain("test:e2e")
  })

  it("pins fixed macOS and Windows runners on the Rust matrix and tiers draft PRs with a fail-closed CI gate", () => {
    expect(WORKFLOW).toContain("ready_for_review")

    const changes = jobBlock("changes", "engine")
    expect(changes).toContain('os=["macos-15-intel","ubuntu-latest","windows-2022"]')
    expect(changes).toContain('os=["ubuntu-latest"]')
    expect(changes).not.toContain("macos-latest")
    expect(changes).not.toContain("windows-latest")
    expect(changes).toContain("tiered=true")
    expect(changes).toContain("tiered=false")

    const rust = jobBlock("rust", "bench")
    expect(rust).toContain("fromJSON(needs.changes.outputs.rust_os")

    const ciResult = jobBlock("ci-result")
    expect(ciResult).toContain("name: CI result")
    expect(ciResult).toContain("needs: [quality, changes, engine, perf, desktop, e2e, rust]")
    expect(ciResult).toContain("github.event_name != 'schedule'")
    expect(ciResult).toContain('RUST_TIERED: ${{ needs.changes.outputs.rust_tiered }}')
    expect(ciResult).toContain('if [ "$RUST_TIERED" = "true" ]')
  })

  it("runs desktop contract guards on release, Dependabot, cache-cleanup, and Cargo manifest changes without triggering E2E", () => {
    const changes = jobBlock("changes", "engine")
    for (const path of [
      ".github/workflows/release.yml",
      ".github/workflows/winget.yml",
      ".github/workflows/export-smoke-manual.yml",
      ".github/workflows/cache-cleanup.yml",
      ".github/dependabot.yml",
      "apps/desktop/src-tauri/Cargo.toml",
      "apps/desktop/src-tauri/Cargo.lock",
    ]) {
      expect(changes).toContain(`"${path}"`)
    }
    const desktop = jobBlock("desktop", "e2e")
    expect(desktop).toContain("needs.changes.outputs.contracts == 'true'")
    const e2e = jobBlock("e2e", "audit")
    expect(e2e).not.toContain("outputs.contracts")
  })

  it("avoids duplicate frontend builds and PR cache uploads in the Rust matrix and warms release caches via tauri-compile", () => {
    const rust = jobBlock("rust", "bench")
    expect(rust).toContain("shared-key: ci-rust")
    expect(rust).toContain("save-if: ${{ github.ref == 'refs/heads/main' }}")
    expect(rust).toContain("node scripts/task.mjs build rust")
    expect(rust).not.toContain("pnpm --filter @omd/desktop build")

    const bench = jobBlock("bench", "release-cache")
    expect(bench).toContain("github.event_name == 'push'")

    const releaseCache = jobBlock("release-cache", "ci-result")
    expect(releaseCache).toContain("!cancelled()")
    expect(releaseCache).toContain("github.event_name == 'schedule'")
    expect(releaseCache).toContain("needs.changes.outputs.rust_deps == 'true'")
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
