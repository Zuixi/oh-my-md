import assert from "node:assert/strict"
import { execFile, execFileSync } from "node:child_process"
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { after, describe, test } from "node:test"
import { promisify } from "node:util"

const execFileAsync = promisify(execFile)
const SCRIPT = fileURLToPath(new URL("./check-module-size.mjs", import.meta.url))
const BASELINE = "scripts/module-size-baseline.json"

function fixtureGitEnv() {
  // Pre-commit exports GIT_DIR / GIT_INDEX_FILE. A fixture must not inherit them,
  // or `git init` and `git commit` rewrite the repository that invoked the hook.
  const env = { ...process.env }
  for (const key of Object.keys(env)) {
    if (key.startsWith("GIT_")) delete env[key]
  }
  return env
}

// Initialize one empty Git repo template once and copy `.git` per test to avoid
// paying 13 separate `git init` process spawns on Windows.
const TEMPLATE_ROOT = mkdtempSync(join(tmpdir(), "omd-module-size-tpl-"))
execFileSync("git", ["init", "--quiet"], { cwd: TEMPLATE_ROOT, env: fixtureGitEnv() })
execFileSync("git", ["config", "core.autocrlf", "false"], { cwd: TEMPLATE_ROOT, env: fixtureGitEnv() })
after(() => rmSync(TEMPLATE_ROOT, { recursive: true, force: true }))

async function fixture(t, files = {}, baseline = {}) {
  const root = mkdtempSync(join(tmpdir(), "omd-module-size-"))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  cpSync(join(TEMPLATE_ROOT, ".git"), join(root, ".git"), { recursive: true })
  const env = fixtureGitEnv()
  const git = async (...args) =>
    (await execFileAsync("git", args, { cwd: root, encoding: "utf8", env })).stdout.trim()
  const write = (path, text) => {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), text)
  }
  const budgets = (value) => write(BASELINE, JSON.stringify(value))
  const commit = async () => {
    await git("add", ".")
    await git("-c", "user.name=Module Size Test", "-c", "user.email=test@example.invalid",
      "commit", "--quiet", "--no-verify", "-m", "fixture")
  }
  write(".gitignore", "ignored/\n")
  for (const [path, text] of Object.entries(files)) write(path, text)
  if (baseline !== null) budgets(baseline)
  await commit()
  const check = async (...args) => {
    try {
      const { stdout, stderr } = await execFileAsync(process.execPath, [SCRIPT, ...args], {
        cwd: root,
        encoding: "utf8",
        env,
      })
      return { status: 0, stdout, stderr }
    } catch (error) {
      return { status: error.code ?? 1, stdout: error.stdout ?? "", stderr: error.stderr ?? "" }
    }
  }
  return { root, git, write, budgets, commit, check }
}

function lines(count) {
  return "// source\n".repeat(count)
}

function passes(result) {
  assert.equal(result.status, 0, result.stderr || result.stdout)
}

function fails(result, pattern) {
  assert.equal(result.status, 1, result.stderr || result.stdout)
  assert.match(result.stderr, pattern)
}

describe("module-size gate", { concurrency: 4 }, () => {
test("counts physical lines, including comments and blanks, at the exact limit", async (t) => {
  const repo = await fixture(t, {
    "src/with spaces.ts": lines(800),
    "src/no-newline.rs": lines(800).trimEnd(),
    "test/crlf.test.tsx": lines(800).replaceAll("\n", "\r\n"),
    "src/empty.py": "",
  })
  passes(await repo.check())
  repo.write("src/with spaces.ts", `${lines(800)}\n`)
  fails(await repo.check(), /src\/with spaces\.ts.*801.*800/)
})

test("rejects a new oversized module even when Git has not staged it", async (t) => {
  const repo = await fixture(t)
  repo.write("scripts/new.mjs", lines(801))
  fails(await repo.check(), /scripts\/new\.mjs.*801.*800/)
})

test("permits legacy size but rejects growth beyond its explicit cap", async (t) => {
  const repo = await fixture(t, { "src/legacy.ts": lines(850) }, { "src/legacy.ts": 850 })
  passes(await repo.check())
  repo.write("src/legacy.ts", lines(851))
  fails(await repo.check(), /src\/legacy\.ts.*851.*850/)
})

test("cannot reclaim a legacy reduction after it is committed", async (t) => {
  const repo = await fixture(t, { "src/legacy.ts": lines(850) }, { "src/legacy.ts": 850 })
  repo.write("src/legacy.ts", lines(840))
  passes(await repo.check())
  await repo.commit()
  repo.write("src/legacy.ts", lines(841))
  fails(await repo.check(), /src\/legacy\.ts.*841.*840/)
})

test("rejects adding or increasing legacy allowances", async (t) => {
  const repo = await fixture(t, { "src/legacy.ts": lines(850) }, { "src/legacy.ts": 850 })
  repo.budgets({ "src/legacy.ts": 851 })
  fails(await repo.check(), /allowance.*src\/legacy\.ts/i)
  repo.budgets({ "src/legacy.ts": 850, "src/new.ts": 900 })
  repo.write("src/new.ts", lines(900))
  fails(await repo.check(), /allowance.*src\/new\.ts/i)
})

test("bootstraps only existing oversized files at or below their base size", async (t) => {
  const repo = await fixture(t, { "src/legacy.ts": lines(850) }, null)
  repo.budgets({ "src/legacy.ts": 850 })
  passes(await repo.check())
  repo.budgets({ "src/legacy.ts": 851 })
  fails(await repo.check(), /allowance.*src\/legacy\.ts/i)
  repo.budgets({ "src/legacy.ts": 850, "src/new.ts": 900 })
  repo.write("src/new.ts", lines(900))
  fails(await repo.check(), /allowance.*src\/new\.ts/i)
})

test("requires removing obsolete allowances after deletion or reaching the limit", async (t) => {
  const repo = await fixture(t, { "src/legacy.ts": lines(850) }, { "src/legacy.ts": 850 })
  repo.write("src/legacy.ts", lines(800))
  fails(await repo.check(), /remove.*src\/legacy\.ts/i)
  repo.budgets({})
  passes(await repo.check())
  rmSync(join(repo.root, "src/legacy.ts"))
  passes(await repo.check())
})

test("checks staged content rather than hiding violations behind worktree edits", async (t) => {
  const repo = await fixture(t, { "src/main.ts": lines(800) })
  repo.write("src/main.ts", lines(801))
  await repo.git("add", "src/main.ts")
  repo.write("src/main.ts", lines(800))
  fails(await repo.check("--staged"), /src\/main\.ts.*801.*800/)
  await repo.git("add", "src/main.ts")
  repo.write("src/main.ts", lines(801))
  passes(await repo.check("--staged"))
})

test("checks the staged baseline and accepts staged deletion with allowance cleanup", async (t) => {
  const repo = await fixture(t, { "src/legacy.ts": lines(850) }, { "src/legacy.ts": 850 })
  repo.budgets({ "src/legacy.ts": 900 })
  await repo.git("add", BASELINE)
  repo.budgets({ "src/legacy.ts": 850 })
  fails(await repo.check("--staged"), /allowance.*src\/legacy\.ts/i)
  await repo.git("rm", "src/legacy.ts")
  repo.budgets({})
  await repo.git("add", BASELINE)
  passes(await repo.check("--staged"))
})

test("respects Git ignores without excluding tracked files in ignored directories", async (t) => {
  const repo = await fixture(t)
  repo.write("ignored/generated.ts", lines(801))
  passes(await repo.check())
  await repo.git("add", "--force", "ignored/generated.ts")
  fails(await repo.check(), /ignored\/generated\.ts.*801.*800/)
})

test("uses the requested base revision, falls back to HEAD on empty/zero SHA, and fails on an invalid revision", async (t) => {
  const repo = await fixture(t, { "src/legacy.ts": lines(850) }, { "src/legacy.ts": 850 })
  const base = await repo.git("rev-parse", "HEAD")
  repo.write("src/legacy.ts", lines(840))
  await repo.commit()
  repo.write("src/legacy.ts", lines(845))
  fails(await repo.check(), /src\/legacy\.ts.*845.*840/)
  passes(await repo.check("--base", base))
  fails(await repo.check("--base", "0000000000000000000000000000000000000000"), /src\/legacy\.ts.*845.*840/)
  fails(await repo.check("--base", ""), /src\/legacy\.ts.*845.*840/)
  fails(await repo.check("--base", "missing-ref"), /missing-ref/)
})

test("fails explicitly for missing, malformed, or invalid baseline configuration", async (t) => {
  const repo = await fixture(t)
  rmSync(join(repo.root, BASELINE))
  fails(await repo.check(), /module-size-baseline\.json/)
  repo.write(BASELINE, "{")
  fails(await repo.check(), /JSON|baseline/i)
  for (const invalid of [[], { "../escape.ts": 900 }, { "src/a.ts": "900" }, { "src/a.ts": 800 }]) {
    repo.budgets(invalid)
    fails(await repo.check(), /baseline|allowance/i)
  }
})
})
