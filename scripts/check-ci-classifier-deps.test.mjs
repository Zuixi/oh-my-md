import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs"
import { dirname, join, relative, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { test } from "node:test"

const ROOT = fileURLToPath(new URL("..", import.meta.url))
const DESKTOP_DIR = join(ROOT, "apps", "desktop")
const DESKTOP_TEST_DIR = join(DESKTOP_DIR, "test")
const TAURI_SRC_DIR = join(DESKTOP_DIR, "src-tauri", "src")

function walkFiles(dir, suffix) {
  const found = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) found.push(...walkFiles(full, suffix))
    else if (entry.isFile() && entry.name.endsWith(suffix)) found.push(full)
  }
  return found
}

function toRepoPosix(absPath) {
  return relative(ROOT, absPath).replace(/\\/g, "/")
}

export function extractRustExternalIncludes(rsSource, rsFileDir, repoRoot = ROOT) {
  const external = []
  for (const match of rsSource.matchAll(/include_(?:str|bytes)!\s*\(\s*"([^"]+)"\s*\)/g)) {
    const resolved = resolve(rsFileDir, match[1])
    const rel = relative(repoRoot, resolved).replace(/\\/g, "/")
    if (!rel.startsWith("..") && !rel.startsWith("apps/desktop/src-tauri/")) {
      external.push(rel)
    }
  }
  return external
}

export function extractTsCrossLayerPaths(tsSource, testFileDir = DESKTOP_TEST_DIR, repoRoot = ROOT) {
  const desktopDir = resolve(testFileDir, "..")
  const candidates = new Set()

  for (const match of tsSource.matchAll(/readRepo\(\s*["']([^"']+)["']\s*\)/g)) {
    candidates.add(match[1])
  }

  for (const match of tsSource.matchAll(/(?:resolve|join)\(\s*process\.cwd\(\)\s*,\s*([^)]+)\)/g)) {
    const segments = parseStringLiteralArgs(match[1])
    if (segments !== null) {
      candidates.add(relative(repoRoot, resolve(desktopDir, ...segments)).replace(/\\/g, "/"))
    }
  }

  for (const match of tsSource.matchAll(/(?:resolve|join)\(\s*import\.meta\.dirname\s*,\s*([^)]+)\)/g)) {
    const segments = parseStringLiteralArgs(match[1])
    if (segments !== null) {
      candidates.add(relative(repoRoot, resolve(testFileDir, ...segments)).replace(/\\/g, "/"))
    }
  }

  for (const match of tsSource.matchAll(
    /["']((?:\.github|packages\/engine|scripts|apps\/desktop\/src-tauri|src-tauri|\.\.\/src-tauri)\/[A-Za-z0-9_./@-]+)["']/g,
  )) {
    const raw = match[1]
    if (raw.startsWith("../src-tauri/")) {
      candidates.add(`apps/desktop/${raw.slice(3)}`)
    } else if (raw.startsWith("src-tauri/")) {
      candidates.add(`apps/desktop/${raw}`)
    } else {
      candidates.add(raw)
    }
  }

  const verified = []
  for (const rel of candidates) {
    if (!rel || rel.startsWith("..") || rel.startsWith("docs/") || rel.startsWith("apps/desktop/src-tauri/icons/")) {
      continue
    }
    const isCrossLayer =
      !rel.startsWith("apps/desktop/") || rel.startsWith("apps/desktop/src-tauri/")
    if (!isCrossLayer) continue

    const full = join(repoRoot, rel)
    if (!existsSync(full)) continue
    if (statSync(full).isDirectory()) {
      const sample = firstRegularFile(full)
      if (sample !== null) verified.push(relative(repoRoot, sample).replace(/\\/g, "/"))
    } else {
      verified.push(rel)
    }
  }
  return verified
}

function parseStringLiteralArgs(argList) {
  const parts = argList
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part.length > 0)
  if (parts.length === 0) return null
  const values = []
  for (const part of parts) {
    const match = /^["']([^"']+)["']$/.exec(part)
    if (!match) return null
    values.push(match[1])
  }
  return values
}

function firstRegularFile(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isFile() && entry.name !== "AGENTS.md") return full
    if (entry.isDirectory()) {
      const nested = firstRegularFile(full)
      if (nested !== null) return nested
    }
  }
  return null
}

function classifyPathsBatch(paths) {
  const script = [
    "import json, sys",
    "sys.path.insert(0, '.githooks')",
    "from classify import classify_changes",
    "items = json.loads(sys.stdin.read())",
    "print(json.dumps({p: classify_changes([p]) for p in items}))",
  ].join("; ")

  for (const bin of ["python3", "python"]) {
    try {
      const stdout = execFileSync(bin, ["-c", script], {
        cwd: ROOT,
        input: JSON.stringify(paths),
        encoding: "utf8",
      })
      return JSON.parse(stdout)
    } catch (error) {
      if (error?.code === "ENOENT") continue
      throw error
    }
  }
  throw new Error("python3/python not found in PATH")
}

test("every Rust external include_str!/include_bytes! target triggers rust in classify.py", () => {
  const externalPaths = new Set()
  for (const rsFile of walkFiles(TAURI_SRC_DIR, ".rs")) {
    const source = readFileSync(rsFile, "utf8")
    for (const rel of extractRustExternalIncludes(source, dirname(rsFile))) {
      externalPaths.add(rel)
    }
  }

  assert.ok(externalPaths.size >= 2, `expected Rust external includes, found: ${[...externalPaths]}`)
  const results = classifyPathsBatch([...externalPaths])
  const missed = [...externalPaths].filter((path) => results[path]?.rust !== true)
  assert.deepEqual(missed, [], `Rust external includes missing rust=True in classify.py: ${missed.join(", ")}`)
})

test("every cross-layer file inspected by desktop tests triggers contracts or desktop in classify.py", () => {
  const inspected = new Set()
  for (const testFile of walkFiles(DESKTOP_TEST_DIR, ".test.ts")) {
    const source = readFileSync(testFile, "utf8")
    for (const rel of extractTsCrossLayerPaths(source, dirname(testFile))) {
      inspected.add(rel)
    }
  }

  assert.ok(inspected.size >= 25, `expected >= 25 cross-layer files, found ${inspected.size}`)
  const results = classifyPathsBatch([...inspected])
  const missed = [...inspected].filter(
    (path) => results[path]?.contracts !== true && results[path]?.desktop !== true,
  )
  assert.deepEqual(
    missed,
    [],
    `TS-inspected cross-layer files missing contracts/desktop in classify.py: ${missed.join(", ")}`,
  )
})

test("extractors resolve external Rust includes and ignore intra-crate includes", () => {
  const rsDir = join(TAURI_SRC_DIR)
  const found = extractRustExternalIncludes(
    [
      'const A: &str = include_str!("lib.rs");',
      'const B: &str = include_str!("../../../../packages/engine/src/export/printRules.css");',
    ].join("\n"),
    rsDir,
  )
  assert.deepEqual(found, ["packages/engine/src/export/printRules.css"])
  assert.equal(toRepoPosix(join(ROOT, found[0])), "packages/engine/src/export/printRules.css")
})
