import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import {
  WorktreeError,
  acquireWorktree,
  listWorktreeStatus,
  releaseWorktree,
  runCli,
} from "./worktree.mjs"

function createTempRepo(t) {
  const repo = mkdtempSync(join(tmpdir(), "omd-worktree-test-"))
  t.after(() => {
    try {
      execFileSync("git", ["worktree", "prune"], { cwd: repo, stdio: "ignore" })
    } catch {}
    rmSync(repo, { recursive: true, force: true })
  })

  const git = (...args) => execFileSync("git", args, { cwd: repo, encoding: "utf8" }).trim()
  git("init")
  git("config", "core.autocrlf", "false")
  git("config", "user.email", "test@example.com")
  git("config", "user.name", "Test")

  writeFileSync(
    join(repo, ".gitignore"),
    [".worktrees/", "node_modules/", "apps/desktop/node_modules/", "apps/desktop/src-tauri/target/", ""].join("\n"),
    "utf8",
  )
  writeFileSync(join(repo, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\npackages: {}\n", "utf8")
  mkdirSync(join(repo, "src"), { recursive: true })
  writeFileSync(join(repo, "src", "index.ts"), "export const ok = 1\n", "utf8")
  git("add", ".")
  git("commit", "-m", "chore: initial fixture")
  const head = git("rev-parse", "HEAD")
  git("update-ref", "refs/remotes/origin/main", head)

  return { repo, git }
}

test("acquire, warm release preserving ignored caches, instant second acquire, and status", (t) => {
  const { repo, git } = createTempRepo(t)
  let installCalls = 0
  const fakeInstaller = (slotPath) => {
    installCalls += 1
    mkdirSync(join(slotPath, "node_modules"), { recursive: true })
    mkdirSync(join(slotPath, "apps", "desktop", "node_modules", ".vite"), { recursive: true })
    writeFileSync(join(slotPath, "apps", "desktop", "node_modules", "marker.txt"), "installed\n", "utf8")
  }

  const first = acquireWorktree("feat/alpha", { root: repo, installer: fakeInstaller })
  assert.equal(first.slot, "slot-1")
  assert.equal(first.branch, "feat/alpha")
  assert.equal(first.installSkipped, false)
  assert.equal(installCalls, 1)

  const rustTargetArtifact = join(first.path, "apps", "desktop", "src-tauri", "target", "debug", "deps.bin")
  mkdirSync(join(first.path, "apps", "desktop", "src-tauri", "target", "debug"), { recursive: true })
  writeFileSync(rustTargetArtifact, "compiled-rlib", "utf8")

  let statuses = listWorktreeStatus({ root: repo })
  assert.equal(statuses.length, 1)
  assert.equal(statuses[0].slot, "slot-1")
  assert.equal(statuses[0].branch, "feat/alpha")
  assert.equal(statuses[0].dirty, false)
  assert.equal(statuses[0].warm, true)

  const untrackedSource = join(first.path, "src", "scratch.ts")
  writeFileSync(untrackedSource, "export const scratch = true\n", "utf8")

  assert.throws(
    () => releaseWorktree("feat/alpha", { root: repo }),
    (err) => err instanceof WorktreeError && /dirty worktree "slot-1"/.test(err.message),
  )

  const forcedRelease = releaseWorktree("feat/alpha", {
    root: repo,
    deleteBranch: true,
    force: true,
  })
  assert.equal(forcedRelease.slot, "slot-1")
  assert.equal(forcedRelease.branchDeleted, true)
  assert.equal(existsSync(untrackedSource), false)
  assert.equal(existsSync(rustTargetArtifact), true)
  assert.equal(existsSync(join(first.path, "apps", "desktop", "node_modules", "marker.txt")), true)
  assert.equal(git("branch", "--list", "feat/alpha"), "")

  statuses = listWorktreeStatus({ root: repo })
  assert.equal(statuses[0].detached, true)
  assert.equal(statuses[0].dirty, false)
  assert.equal(statuses[0].warm, true)
  assert.equal(statuses[0].idle, true)

  const second = acquireWorktree("feat/beta", { root: repo, installer: fakeInstaller })
  assert.equal(second.slot, "slot-1")
  assert.equal(second.installSkipped, true)
  assert.equal(installCalls, 1)
  assert.equal(existsSync(rustTargetArtifact), true)

  writeFileSync(join(repo, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\npackages:\n  foo@1.0.0: {}\n", "utf8")
  git("add", "pnpm-lock.yaml")
  git("commit", "-m", "chore: bump lockfile")
  git("update-ref", "refs/remotes/origin/main", git("rev-parse", "HEAD"))

  releaseWorktree("slot-1", { root: repo, deleteBranch: true })
  const third = acquireWorktree("feat/gamma", { root: repo, installer: fakeInstaller })
  assert.equal(third.slot, "slot-1")
  assert.equal(third.installSkipped, false)
  assert.equal(installCalls, 2)
})

test("runCli formats acquire, status, and release output and rejects invalid invocations", (t) => {
  const { repo } = createTempRepo(t)
  const out = []
  const err = []
  const fakeInstaller = (slotPath) => {
    mkdirSync(join(slotPath, "node_modules"), { recursive: true })
    mkdirSync(join(slotPath, "apps", "desktop", "node_modules"), { recursive: true })
  }

  assert.equal(
    runCli(["acquire", "feat/cli-test"], {
      root: repo,
      installer: fakeInstaller,
      stdout: (line) => out.push(line),
      stderr: (line) => err.push(line),
    }),
    0,
  )
  assert.match(out.at(-1), /slot=slot-1.*branch=feat\/cli-test.*installSkipped=false.*elapsedMs=\d+/)

  assert.equal(
    runCli(["status"], {
      root: repo,
      stdout: (line) => out.push(line),
      stderr: (line) => err.push(line),
    }),
    0,
  )
  assert.match(out.at(-1), /^slot-1\tfeat\/cli-test\tclean\twarm\t/)

  assert.equal(
    runCli(["release", "slot-1", "--delete-branch"], {
      root: repo,
      stdout: (line) => out.push(line),
      stderr: (line) => err.push(line),
    }),
    0,
  )
  assert.match(out.at(-1), /released slot=slot-1.*branchDeleted=true/)

  assert.equal(
    runCli(["acquire", "feat/no-install", "--slot", "../escape"], {
      root: repo,
      stdout: (line) => out.push(line),
      stderr: (line) => err.push(line),
    }),
    1,
  )
  assert.match(err.at(-1), /invalid slot name/)
})
