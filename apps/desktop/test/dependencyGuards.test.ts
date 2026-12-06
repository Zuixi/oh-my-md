import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { describe, expect, it } from "vitest"

/**
 * Dependency health and governance drift guards.
 *
 * These checks prevent the recurring Dependabot failure classes seen in
 * PR #89, #92, #93, and #96:
 *  - Duplicate AST/editor instances in pnpm-lock.yaml (`@lezer/common`, CM6)
 *  - Duplicate native FFI/host crates in Cargo.lock (`webview2-com`, `windows`, etc.)
 *  - Tauri JS <-> Rust cross-layer wire version drift
 *  - Split Rust toolchain pins across CI/Release workflows vs Cargo MSRV
 *  - Exact version pins in manifests that lack a matching Dependabot `ignore`
 */

const REPO_ROOT = resolve(process.cwd(), "..", "..")

const readRepo = (relative: string) =>
  readFileSync(resolve(REPO_ROOT, relative), "utf8").replace(/\r\n/g, "\n")

const PNPM_SINGLETON_PACKAGES = [
  "@lezer/common",
  "@codemirror/state",
  "@codemirror/view",
  "@codemirror/language",
] as const

const CARGO_SINGLETON_CRATES = [
  "tauri",
  "tauri-runtime-wry",
  "wry",
  "tao",
  "muda",
  "webview2-com",
  "webview2-com-sys",
  "windows",
  "windows-core",
  "webkit2gtk",
  "gtk",
  "objc2",
] as const

const TAURI_CROSS_LAYER_PAIRS = [
  ["@tauri-apps/api", "tauri"],
  ["@tauri-apps/plugin-dialog", "tauri-plugin-dialog"],
  ["@tauri-apps/plugin-opener", "tauri-plugin-opener"],
  ["@tauri-apps/plugin-process", "tauri-plugin-process"],
  ["@tauri-apps/plugin-updater", "tauri-plugin-updater"],
] as const

const RUST_WORKFLOW_FILES = [
  ".github/workflows/ci.yml",
  ".github/workflows/release.yml",
  ".github/workflows/export-smoke-manual.yml",
] as const

const WORKSPACE_PACKAGE_JSONS = [
  "package.json",
  "apps/desktop/package.json",
  "packages/engine/package.json",
] as const

const EXACT_SEMVER_RE = /^\d+\.\d+\.\d+(?:[-+].+)?$/

function parsePnpmLockPackages(lockfile: string): Map<string, string[]> {
  const result = new Map<string, Set<string>>()
  let inPackages = false
  for (const line of lockfile.split("\n")) {
    if (line === "packages:") {
      inPackages = true
      continue
    }
    if (inPackages && line.length > 0 && !line.startsWith(" ")) break
    if (!inPackages) continue
    const match = /^ {2}'?(@?[^@':\s]+)@([^':\s(]+)'?:$/.exec(line)
    if (!match) continue
    const [, name, version] = match
    let set = result.get(name!)
    if (!set) {
      set = new Set()
      result.set(name!, set)
    }
    set.add(version!)
  }
  return new Map([...result.entries()].map(([k, v]) => [k, [...v].sort()]))
}

function parseCargoLockPackages(lockfile: string): Map<string, string[]> {
  const result = new Map<string, Set<string>>()
  let currentName: string | null = null
  for (const line of lockfile.split("\n")) {
    if (line === "[[package]]") {
      currentName = null
      continue
    }
    const nameMatch = /^name = "([^"]+)"$/.exec(line)
    if (nameMatch) {
      currentName = nameMatch[1]!
      continue
    }
    const versionMatch = /^version = "([^"]+)"$/.exec(line)
    if (versionMatch && currentName) {
      let set = result.get(currentName)
      if (!set) {
        set = new Set()
        result.set(currentName, set)
      }
      set.add(versionMatch[1]!)
      currentName = null
    }
  }
  return new Map([...result.entries()].map(([k, v]) => [k, [...v].sort()]))
}

function majorMinor(version: string): string {
  const match = /^(\d+\.\d+)/.exec(version)
  if (!match) throw new Error(`unexpected semver string: ${version}`)
  return match[1]!
}

function compareMajorMinor(left: string, right: string): number {
  const [lMaj, lMin] = majorMinor(left).split(".").map(Number)
  const [rMaj, rMin] = majorMinor(right).split(".").map(Number)
  if (lMaj !== rMaj) return lMaj! - rMaj!
  return lMin! - rMin!
}

function dependabotEcosystemBlock(yaml: string, ecosystem: string): string {
  const marker = `- package-ecosystem: ${ecosystem}\n`
  const start = yaml.indexOf(marker)
  if (start < 0) throw new Error(`missing dependabot ecosystem: ${ecosystem}`)
  const end = yaml.indexOf("- package-ecosystem:", start + marker.length)
  return yaml.slice(start, end < 0 ? yaml.length : end)
}

/**
 * Returns dependency-name patterns that are unconditionally ignored (no
 * `update-types` restriction) inside a Dependabot ecosystem block.
 */
function dependabotFullIgnores(ecosystemBlock: string): string[] {
  const ignoreStart = ecosystemBlock.indexOf("\n    ignore:\n")
  if (ignoreStart < 0) return []
  const lines = ecosystemBlock.slice(ignoreStart + "\n    ignore:\n".length).split("\n")
  const entries: Array<{ name: string; restricted: boolean }> = []
  for (const line of lines) {
    if (/^\s{0,4}\S/.test(line) && !line.trimStart().startsWith("#")) break
    const nameMatch = /^\s+- dependency-name:\s*["']?([^"'\s]+)["']?/.exec(line)
    if (nameMatch) {
      entries.push({ name: nameMatch[1]!, restricted: false })
      continue
    }
    if (/^\s+update-types:/.test(line) && entries.length > 0) {
      entries[entries.length - 1]!.restricted = true
    }
  }
  return entries.filter(entry => !entry.restricted).map(entry => entry.name)
}

function matchesDependabotPattern(name: string, pattern: string): boolean {
  const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*")
  return new RegExp(`^${escaped}$`).test(name)
}

function cargoExactPins(cargoToml: string): Array<{ name: string; version: string }> {
  const pins: Array<{ name: string; version: string }> = []
  let inDeps = false
  for (const rawLine of cargoToml.split("\n")) {
    const line = rawLine.trim()
    if (line.startsWith("#") || line.length === 0) continue
    if (line.startsWith("[")) {
      inDeps = /dependencies\]$/.test(line)
      continue
    }
    if (!inDeps) continue
    const simple = /^([A-Za-z0-9_-]+)\s*=\s*"(=[^"]+)"/.exec(line)
    if (simple) {
      pins.push({ name: simple[1]!, version: simple[2]! })
      continue
    }
    const inlineTable = /^([A-Za-z0-9_-]+)\s*=\s*\{[^}]*version\s*=\s*"(=[^"]+)"/.exec(line)
    if (inlineTable) {
      pins.push({ name: inlineTable[1]!, version: inlineTable[2]! })
    }
  }
  return pins
}

describe("dependency lockfile singletons", () => {
  it("resolves shared CodeMirror and Lezer packages to a single version in pnpm-lock.yaml", () => {
    const packages = parsePnpmLockPackages(readRepo("pnpm-lock.yaml"))
    const duplicates = PNPM_SINGLETON_PACKAGES.flatMap(pkg => {
      const versions = packages.get(pkg) ?? []
      return versions.length === 1
        ? []
        : [`${pkg}: [${versions.join(", ")}] (run pnpm dedupe)`]
    })
    expect(duplicates).toEqual([])
  })

  it("resolves Tauri host and native FFI crates to a single version in Cargo.lock", () => {
    const crates = parseCargoLockPackages(readRepo("apps/desktop/src-tauri/Cargo.lock"))
    const issues = CARGO_SINGLETON_CRATES.flatMap(crate => {
      const versions = crates.get(crate) ?? []
      return versions.length === 1
        ? []
        : [`${crate}: [${versions.join(", ")}]`]
    })
    expect(issues).toEqual([])
  })
})

describe("Tauri JS <-> Rust version parity", () => {
  it("keeps @tauri-apps/* JS packages on the same major.minor as their Rust crates", () => {
    const pnpm = parsePnpmLockPackages(readRepo("pnpm-lock.yaml"))
    const cargo = parseCargoLockPackages(readRepo("apps/desktop/src-tauri/Cargo.lock"))

    const drift = TAURI_CROSS_LAYER_PAIRS.flatMap(([jsPkg, rustCrate]) => {
      const jsVersions = pnpm.get(jsPkg) ?? []
      const rustVersions = cargo.get(rustCrate) ?? []
      if (jsVersions.length !== 1 || rustVersions.length !== 1) {
        return [`${jsPkg}=[${jsVersions.join(",")}] vs ${rustCrate}=[${rustVersions.join(",")}]`]
      }
      return majorMinor(jsVersions[0]!) === majorMinor(rustVersions[0]!)
        ? []
        : [`${jsPkg}@${jsVersions[0]} vs ${rustCrate}@${rustVersions[0]}`]
    })
    expect(drift).toEqual([])
  })
})

describe("Rust toolchain single source of truth", () => {
  it("pins one Rust toolchain in setup-rust and keeps workflows and Cargo MSRV consistent", () => {
    const action = readRepo(".github/actions/setup-rust/action.yml")
    const defaultMatch = /^\s+default:\s*"(\d+\.\d+\.\d+)"/m.exec(action)
    const shaMatch = /dtolnay\/rust-toolchain@[0-9a-f]{40}\s+#\s*(\d+\.\d+\.\d+)/.exec(action)

    expect(defaultMatch, "setup-rust must declare a default toolchain version").not.toBeNull()
    expect(shaMatch, "setup-rust must pin dtolnay/rust-toolchain by SHA with a version comment").not.toBeNull()
    expect(defaultMatch![1]).toBe(shaMatch![1])

    const ciToolchain = defaultMatch![1]!

    // Callers inherit setup-rust's single default instead of scattering copies.
    for (const file of RUST_WORKFLOW_FILES) {
      const workflow = readRepo(file)
      expect(workflow, `${file} should inherit toolchain from setup-rust`).not.toMatch(/^\s+toolchain:/m)
    }

    const cargoToml = readRepo("apps/desktop/src-tauri/Cargo.toml")
    const msrvMatch = /^rust-version\s*=\s*"(\d+\.\d+(?:\.\d+)?)"/m.exec(cargoToml)
    expect(msrvMatch, "Cargo.toml must declare rust-version (MSRV)").not.toBeNull()
    expect(compareMajorMinor(msrvMatch![1]!, ciToolchain)).toBeLessThanOrEqual(0)
  })
})

describe("exact manifest pins have matching Dependabot ignores", () => {
  const dependabot = readRepo(".github/dependabot.yml")

  it("ignores every exact-pinned npm dependency in dependabot.yml", () => {
    const ignored = dependabotFullIgnores(dependabotEcosystemBlock(dependabot, "npm"))
    const unguarded: string[] = []
    for (const file of WORKSPACE_PACKAGE_JSONS) {
      const pkg = JSON.parse(readRepo(file)) as {
        dependencies?: Record<string, string>
        devDependencies?: Record<string, string>
      }
      for (const [name, spec] of Object.entries({ ...pkg.dependencies, ...pkg.devDependencies })) {
        if (!EXACT_SEMVER_RE.test(spec)) continue
        if (!ignored.some(pattern => matchesDependabotPattern(name, pattern))) {
          unguarded.push(`${file}: ${name}@${spec}`)
        }
      }
    }
    expect(unguarded).toEqual([])
  })

  it("ignores every '='-pinned Cargo dependency in dependabot.yml", () => {
    const ignored = dependabotFullIgnores(dependabotEcosystemBlock(dependabot, "cargo"))
    const pins = cargoExactPins(readRepo("apps/desktop/src-tauri/Cargo.toml"))
    const unguarded = pins
      .filter(({ name }) => !ignored.some(pattern => matchesDependabotPattern(name, pattern)))
      .map(({ name, version }) => `${name} = "${version}"`)
    expect(unguarded).toEqual([])
  })
})

describe("dependency guard parsers catch real regression shapes", () => {
  it("flags split @lezer/common versions in pnpm-lock.yaml", () => {
    const sample = [
      "packages:",
      "  '@lezer/common@1.5.6':",
      "    resolution: {integrity: sha512-aaa}",
      "  '@lezer/common@1.5.7':",
      "    resolution: {integrity: sha512-bbb}",
      "snapshots:",
      "  '@lezer/common@1.5.6': {}",
    ].join("\n")
    expect(parsePnpmLockPackages(sample).get("@lezer/common")).toEqual(["1.5.6", "1.5.7"])
  })

  it("flags split webview2-com versions in Cargo.lock", () => {
    const sample = [
      "[[package]]",
      'name = "webview2-com"',
      'version = "0.38.2"',
      "",
      "[[package]]",
      'name = "webview2-com"',
      'version = "0.39.1"',
    ].join("\n")
    expect(parseCargoLockPackages(sample).get("webview2-com")).toEqual(["0.38.2", "0.39.1"])
  })

  it("distinguishes unconditional Dependabot ignores from semver-major ignores", () => {
    const block = [
      "  - package-ecosystem: npm",
      "    ignore:",
      '      - dependency-name: "*"',
      "        update-types:",
      "          - version-update:semver-major",
      '      - dependency-name: "happy-dom"',
      '      - dependency-name: "@tauri-apps/*"',
    ].join("\n")
    expect(dependabotFullIgnores(block)).toEqual(["happy-dom", "@tauri-apps/*"])
  })

  it("detects both shorthand and inline-table Cargo exact pins", () => {
    const toml = [
      "[dependencies]",
      '# ignore = "=0.4.22"',
      'ignore = "=0.4.22"',
      'notify = "8"',
      'pinned-table = { version = "=1.2.3", features = ["foo"] }',
      "[package]",
      'version = "=0.1.0"',
    ].join("\n")
    expect(cargoExactPins(toml)).toEqual([
      { name: "ignore", version: "=0.4.22" },
      { name: "pinned-table", version: "=1.2.3" },
    ])
  })
})
