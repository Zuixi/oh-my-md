#!/usr/bin/env node
import { execFileSync, spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs"
import { basename, dirname, join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { parseArgs } from "node:util"

const WORKTREES_DIRNAME = ".worktrees"
const LOCKFILE_NAME = "pnpm-lock.yaml"
const LOCK_STAMP_REL = join("node_modules", ".omd-lock-sha256")
const DESKTOP_MODULES_REL = join("apps", "desktop", "node_modules")
const DEFAULT_SLOTS = ["slot-1", "slot-2", "slot-3"]
const DEFAULT_BASE = "origin/main"
const SLOT_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/
const IS_WINDOWS = process.platform === "win32"

export class WorktreeError extends Error {}

export function resolvePrimaryRoot(cwd = process.cwd()) {
  const commonDir = git(cwd, ["rev-parse", "--path-format=absolute", "--git-common-dir"]).trim()
  if (basename(commonDir) === ".git") {
    return realpathSync(dirname(commonDir))
  }
  return realpathSync(git(cwd, ["rev-parse", "--show-toplevel"]).trim())
}

export function listWorktreeStatus({ root = resolvePrimaryRoot() } = {}) {
  const canonicalRoot = realpathSync(root)
  const worktreesDir = join(canonicalRoot, WORKTREES_DIRNAME)
  const records = parseWorktreePorcelain(git(canonicalRoot, ["worktree", "list", "--porcelain"]))
  const prefix = normalizeComparePath(worktreesDir) + "/"
  const slots = []

  for (const record of records) {
    if (!existsSync(record.path)) continue
    const realSlotPath = realpathSync(record.path)
    const normalized = normalizeComparePath(realSlotPath)
    if (!normalized.startsWith(prefix)) continue
    const rest = normalized.slice(prefix.length)
    if (!rest || rest.includes("/")) continue

    const slot = basename(realSlotPath)
    const dirty = git(realSlotPath, ["status", "--porcelain"]).trim().length > 0
    const warm = isSlotWarm(realSlotPath)
    slots.push({
      slot,
      path: realSlotPath,
      branch: record.branch,
      detached: record.branch === null,
      dirty,
      warm,
      idle: record.branch === null && !dirty,
    })
  }

  return slots.sort((left, right) => left.slot.localeCompare(right.slot))
}

export function acquireWorktree(
  branch,
  {
    root = resolvePrimaryRoot(),
    base = DEFAULT_BASE,
    slot: requestedSlot,
    noInstall = false,
    installer = defaultInstaller,
  } = {},
) {
  const startedAt = Date.now()
  if (!branch || branch.startsWith("-")) {
    throw new WorktreeError(`invalid branch name "${branch ?? ""}"`)
  }
  if (requestedSlot !== undefined && !SLOT_NAME_RE.test(requestedSlot)) {
    throw new WorktreeError(`invalid slot name "${requestedSlot}"`)
  }

  const canonicalRoot = realpathSync(root)
  const allWorktrees = parseWorktreePorcelain(git(canonicalRoot, ["worktree", "list", "--porcelain"]))
  const existingBranchHolder = allWorktrees.find((entry) => entry.branch === branch)
  if (existingBranchHolder !== undefined) {
    throw new WorktreeError(`branch "${branch}" is already checked out at ${existingBranchHolder.path}`)
  }

  const slots = listWorktreeStatus({ root: canonicalRoot })
  const byName = new Map(slots.map((entry) => [entry.slot, entry]))
  const worktreesDir = join(canonicalRoot, WORKTREES_DIRNAME)
  mkdirSync(worktreesDir, { recursive: true })

  let chosenName
  let slotPath
  if (requestedSlot !== undefined) {
    const existing = byName.get(requestedSlot)
    if (existing !== undefined) {
      if (!existing.idle) {
        throw new WorktreeError(
          `slot "${requestedSlot}" is not idle (branch=${existing.branch ?? "detached"}, dirty=${existing.dirty})`,
        )
      }
      chosenName = existing.slot
      slotPath = existing.path
    } else {
      chosenName = requestedSlot
      slotPath = createSlotWorktree(canonicalRoot, join(worktreesDir, chosenName), base)
    }
  } else {
    const idleSlots = slots.filter((entry) => entry.idle)
    const warmIdle = idleSlots.find((entry) => entry.warm) ?? idleSlots[0]
    if (warmIdle !== undefined) {
      chosenName = warmIdle.slot
      slotPath = warmIdle.path
    } else {
      chosenName = pickNextNewSlotName(worktreesDir, byName)
      slotPath = createSlotWorktree(canonicalRoot, join(worktreesDir, chosenName), base)
    }
  }

  git(slotPath, ["checkout", "-B", branch, base])

  let installSkipped = true
  if (!noInstall) {
    const lockPath = join(slotPath, LOCKFILE_NAME)
    if (!existsSync(lockPath)) {
      throw new WorktreeError(`missing ${LOCKFILE_NAME} in ${slotPath}`)
    }
    const lockSha = sha256File(lockPath)
    if (!isSlotWarm(slotPath, lockSha)) {
      installSkipped = false
      installer(slotPath)
      const stampPath = join(slotPath, LOCK_STAMP_REL)
      mkdirSync(dirname(stampPath), { recursive: true })
      writeFileSync(stampPath, `${lockSha}\n`, "utf8")
    }
  }

  return {
    slot: chosenName,
    branch,
    path: slotPath,
    installSkipped,
    elapsedMs: Date.now() - startedAt,
  }
}

export function releaseWorktree(
  target,
  {
    root = resolvePrimaryRoot(),
    deleteBranch = false,
    force = false,
  } = {},
) {
  if (!target) {
    throw new WorktreeError("missing slot name or branch to release")
  }
  const canonicalRoot = realpathSync(root)
  const slots = listWorktreeStatus({ root: canonicalRoot })
  const match = slots.find((entry) => entry.slot === target || entry.branch === target)
  if (match === undefined) {
    throw new WorktreeError(`no worktree slot matches "${target}"`)
  }

  const statusOutput = git(match.path, ["status", "--porcelain"]).trim()
  if (statusOutput.length > 0 && !force) {
    throw new WorktreeError(
      `refusing to release dirty worktree "${match.slot}"; commit, stash, or pass --force`,
    )
  }

  if (statusOutput.length > 0 && force) {
    git(match.path, ["reset", "--hard"])
  }
  git(match.path, ["checkout", "--detach"])
  git(match.path, ["clean", "-fd"])

  const previousBranch = match.branch
  if (deleteBranch && previousBranch !== null) {
    git(canonicalRoot, ["branch", force ? "-D" : "-d", previousBranch])
  }

  return {
    slot: match.slot,
    path: match.path,
    previousBranch,
    branchDeleted: Boolean(deleteBranch && previousBranch !== null),
  }
}

function createSlotWorktree(root, targetPath, base) {
  if (existsSync(targetPath)) {
    throw new WorktreeError(`path already exists but is not a registered worktree: ${targetPath}`)
  }
  git(root, ["worktree", "add", "--detach", targetPath, base])
  return realpathSync(targetPath)
}

function pickNextNewSlotName(worktreesDir, byName) {
  for (const candidate of DEFAULT_SLOTS) {
    if (!byName.has(candidate) && !existsSync(join(worktreesDir, candidate))) {
      return candidate
    }
  }
  let index = DEFAULT_SLOTS.length + 1
  while (byName.has(`slot-${index}`) || existsSync(join(worktreesDir, `slot-${index}`))) {
    index += 1
  }
  return `slot-${index}`
}

function isSlotWarm(slotPath, precomputedSha) {
  const lockPath = join(slotPath, LOCKFILE_NAME)
  const stampPath = join(slotPath, LOCK_STAMP_REL)
  const desktopModulesPath = join(slotPath, DESKTOP_MODULES_REL)
  if (!existsSync(lockPath) || !existsSync(stampPath) || !existsSync(desktopModulesPath)) {
    return false
  }
  const expected = precomputedSha ?? sha256File(lockPath)
  const actual = readFileSync(stampPath, "utf8").trim()
  return actual === expected
}

function sha256File(filePath) {
  return createHash("sha256").update(readFileSync(filePath)).digest("hex")
}

function parseWorktreePorcelain(output) {
  const records = []
  let current = null
  for (const line of output.split(/\r?\n/)) {
    if (line.startsWith("worktree ")) {
      if (current !== null) records.push(current)
      current = { path: resolve(line.slice("worktree ".length)), branch: null }
    } else if (current !== null && line.startsWith("branch refs/heads/")) {
      current.branch = line.slice("branch refs/heads/".length)
    } else if (line === "" && current !== null) {
      records.push(current)
      current = null
    }
  }
  if (current !== null) records.push(current)
  return records
}

function normalizeComparePath(p) {
  const forward = resolve(p).replace(/\\/g, "/").replace(/\/+$/, "")
  return IS_WINDOWS ? forward.toLowerCase() : forward
}

function git(cwd, args) {
  try {
    return execFileSync("git", args, {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    })
  } catch (error) {
    const detail = (error.stderr?.toString() ?? error.message ?? "").trim()
    throw new WorktreeError(`git ${args.join(" ")} failed: ${detail}`)
  }
}

function quoteWindowsArg(arg) {
  if (arg === "") return '""'
  if (!/[\s"&|<>^()]/.test(arg)) return arg
  return `"${arg.replace(/"/g, '""')}"`
}

function defaultInstaller(slotPath) {
  const args = ["--dir", slotPath, "install", "--prefer-offline", "--frozen-lockfile"]
  const result = IS_WINDOWS
    ? spawnSync(
        process.env.ComSpec ?? "cmd.exe",
        ["/d", "/s", "/c", ["pnpm", ...args].map(quoteWindowsArg).join(" ")],
        { cwd: slotPath, stdio: "inherit", windowsHide: true },
      )
    : spawnSync("pnpm", args, { cwd: slotPath, stdio: "inherit" })
  if (result.status !== 0) {
    throw new WorktreeError(`pnpm install failed in ${slotPath} (exit ${result.status ?? 1})`)
  }
}

export function runCli(argv, { root, installer, stdout = console.log, stderr = console.error } = {}) {
  const [subcommand, ...rest] = argv
  if (!subcommand || subcommand === "--help" || subcommand === "-h") {
    stdout(usageText())
    return subcommand ? 0 : 2
  }

  try {
    if (subcommand === "acquire") {
      const parsed = parseArgs({
        args: rest,
        allowPositionals: true,
        options: {
          base: { type: "string", default: DEFAULT_BASE },
          slot: { type: "string" },
          "no-install": { type: "boolean", default: false },
        },
      })
      const [branch, ...extra] = parsed.positionals
      if (!branch || extra.length > 0) {
        throw new WorktreeError("usage: worktree acquire <branch> [--base <ref>] [--slot <name>] [--no-install]")
      }
      const res = acquireWorktree(branch, {
        root,
        base: parsed.values.base,
        slot: parsed.values.slot,
        noInstall: parsed.values["no-install"],
        installer,
      })
      stdout(
        `[worktree] acquired slot=${res.slot} branch=${res.branch} path=${res.path} installSkipped=${res.installSkipped} elapsedMs=${res.elapsedMs}`,
      )
      return 0
    }

    if (subcommand === "release") {
      const parsed = parseArgs({
        args: rest,
        allowPositionals: true,
        options: {
          "delete-branch": { type: "boolean", default: false },
          force: { type: "boolean", default: false },
        },
      })
      const [target, ...extra] = parsed.positionals
      if (!target || extra.length > 0) {
        throw new WorktreeError("usage: worktree release <slot-or-branch> [--delete-branch] [--force]")
      }
      const res = releaseWorktree(target, {
        root,
        deleteBranch: parsed.values["delete-branch"],
        force: parsed.values.force,
      })
      stdout(
        `[worktree] released slot=${res.slot} path=${res.path} branchDeleted=${res.branchDeleted}`,
      )
      return 0
    }

    if (subcommand === "status") {
      if (rest.length > 0) {
        throw new WorktreeError("usage: worktree status")
      }
      const slots = listWorktreeStatus({ root })
      if (slots.length === 0) {
        stdout("[worktree] no slots under .worktrees/")
        return 0
      }
      for (const entry of slots) {
        const ref = entry.branch ?? "detached"
        const cleanliness = entry.dirty ? "dirty" : "clean"
        const warmth = entry.warm ? "warm" : "cold"
        stdout(`${entry.slot}\t${ref}\t${cleanliness}\t${warmth}\t${entry.path}`)
      }
      return 0
    }

    throw new WorktreeError(`unknown subcommand "${subcommand}" (expected acquire | release | status)`)
  } catch (error) {
    stderr(`[worktree] ${error instanceof Error ? error.message : String(error)}`)
    return 1
  }
}

function usageText() {
  return [
    "Usage:",
    "  node scripts/worktree.mjs acquire <branch> [--base origin/main] [--slot <name>] [--no-install]",
    "  node scripts/worktree.mjs release <slot-or-branch> [--delete-branch] [--force]",
    "  node scripts/worktree.mjs status",
  ].join("\n")
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = runCli(process.argv.slice(2))
}
