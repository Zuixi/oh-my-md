#!/usr/bin/env python3
from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
import threading
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from classify import needed_checks

VERIFY_CACHE_FILENAME = "omd-verify-cache.json"
VERIFY_CACHE_MAX_ENTRIES = 16
VERIFY_CACHEABLE_CHECKS = frozenset(
    {"quality", "contracts", "engine", "desktop", "rust"}
)
HEAVY_MAX_WORKERS = 2
VITEST_MAX_WORKERS = "2"
CARGO_BUILD_JOBS = "4"

RUST_FMT_COMMAND = [
    "cargo",
    "fmt",
    "--all",
    "--manifest-path",
    "apps/desktop/src-tauri/Cargo.toml",
    "--",
    "--check",
]
RUST_TEST_COMMAND = [
    "cargo",
    "test",
    "--manifest-path",
    "apps/desktop/src-tauri/Cargo.toml",
    "--lib",
    "--bins",
    "--tests",
]

COMMANDS = {
    "modules": [["pnpm", "check:modules", "--staged"]],
    "quality": [["pnpm", "test:quality"]],
    "contracts": [["pnpm", "test:contracts"]],
    "engine": [["pnpm", "test:engine"]],
    "desktop": [["pnpm", "test:desktop"]],
    "rust": [RUST_FMT_COMMAND, RUST_TEST_COMMAND],
}

CommandRunner = Callable[..., subprocess.CompletedProcess[str]]


def staged_paths() -> list[str]:
    output = subprocess.check_output(
        ["git", "diff", "--cached", "--name-only", "-z"],
        text=True,
    )
    return [path for path in output.split("\0") if path != ""]


def resolve_verify_state(cwd: Path) -> tuple[Path, str, str, bool] | None:
    try:
        git_dir_raw = subprocess.check_output(
            ["git", "rev-parse", "--git-dir"],
            cwd=cwd,
            stderr=subprocess.DEVNULL,
            text=True,
        ).strip()
        head_sha = subprocess.check_output(
            ["git", "rev-parse", "--verify", "HEAD"],
            cwd=cwd,
            stderr=subprocess.DEVNULL,
            text=True,
        ).strip()
        tree_sha = subprocess.check_output(
            ["git", "write-tree"],
            cwd=cwd,
            stderr=subprocess.DEVNULL,
            text=True,
        ).strip()
        clean_unstaged = (
            subprocess.run(
                ["git", "diff", "--quiet"],
                cwd=cwd,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                check=False,
            ).returncode
            == 0
        )
    except (OSError, subprocess.CalledProcessError):
        return None
    if not git_dir_raw or not head_sha or not tree_sha:
        return None
    git_dir = (cwd / Path(git_dir_raw)).resolve()
    return git_dir / VERIFY_CACHE_FILENAME, head_sha, tree_sha, clean_unstaged


def read_cached_checks(cache_file: Path, cache_key: str) -> set[str]:
    try:
        payload = json.loads(cache_file.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return set()
    if not isinstance(payload, dict) or payload.get("version") != 1:
        return set()
    entries = payload.get("entries")
    if not isinstance(entries, dict):
        return set()
    recorded = entries.get(cache_key)
    if not isinstance(recorded, list):
        return set()
    passed = {
        item
        for item in recorded
        if isinstance(item, str) and item in VERIFY_CACHEABLE_CHECKS
    }
    if "desktop" in passed:
        passed.add("contracts")
    return passed


def write_cached_checks(
    cache_file: Path, cache_key: str, checks_to_add: set[str]
) -> None:
    valid = {item for item in checks_to_add if item in VERIFY_CACHEABLE_CHECKS}
    if not valid:
        return
    if "desktop" in valid:
        valid.add("contracts")
    try:
        existing_entries: dict[str, list[str]] = {}
        if cache_file.exists():
            try:
                raw = json.loads(cache_file.read_text(encoding="utf-8"))
                if isinstance(raw, dict) and raw.get("version") == 1 and isinstance(
                    raw.get("entries"), dict
                ):
                    for key, value in raw["entries"].items():
                        if isinstance(key, str) and isinstance(value, list):
                            existing_entries[key] = [
                                v
                                for v in value
                                if isinstance(v, str) and v in VERIFY_CACHEABLE_CHECKS
                            ]
            except (OSError, ValueError):
                existing_entries = {}
        merged = set(existing_entries.pop(cache_key, [])) | valid
        if "desktop" in merged:
            merged.add("contracts")
        existing_entries[cache_key] = sorted(merged)
        while len(existing_entries) > VERIFY_CACHE_MAX_ENTRIES:
            oldest = next(iter(existing_entries))
            del existing_entries[oldest]
        tmp_path = cache_file.with_name(f"{cache_file.name}.tmp.{os.getpid()}")
        tmp_path.write_text(
            json.dumps({"version": 1, "entries": existing_entries}, indent=2) + "\n",
            encoding="utf-8",
        )
        tmp_path.replace(cache_file)
    except OSError:
        return


def _default_runner(
    command: list[str],
    *,
    cwd: Path,
    env: dict[str, str],
    capture_output: bool,
) -> subprocess.CompletedProcess[str]:
    executable = shutil.which(command[0], path=env.get("PATH"))
    if executable is None:
        msg = f"[pre-commit] command not found: {command[0]}\n"
        if capture_output:
            return subprocess.CompletedProcess(command, 127, "", msg)
        sys.stderr.write(msg)
        return subprocess.CompletedProcess(command, 127)
    if capture_output:
        return subprocess.run(
            [executable, *command[1:]],
            cwd=cwd,
            env=env,
            text=True,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
        )
    return subprocess.run([executable, *command[1:]], cwd=cwd, env=env, text=True)


def _run_serial_command(
    check: str,
    command: list[str],
    *,
    cwd: Path,
    env: dict[str, str],
    runner: CommandRunner,
) -> int:
    printable = " ".join(command)
    print(f"[pre-commit] {check}: {printable}")
    completed = runner(command, cwd=cwd, env=env, capture_output=False)
    if completed.returncode != 0:
        if completed.returncode != 127:
            print(f"[pre-commit] {check} failed ({printable})", file=sys.stderr)
        return completed.returncode
    return 0


def run_checks(
    checks: tuple[str, ...],
    *,
    cwd: Path,
    runner: CommandRunner = _default_runner,
    base_env: dict[str, str] | None = None,
) -> int:
    if checks == ():
        print("[pre-commit] no domain test files staged; skipping")
        return 0

    env = dict(os.environ if base_env is None else base_env)

    if "modules" in checks:
        for command in COMMANDS["modules"]:
            code = _run_serial_command(
                "modules", command, cwd=cwd, env=env, runner=runner
            )
            if code != 0:
                return code

    non_module_checks = [check for check in checks if check != "modules"]
    if not non_module_checks:
        return 0

    state = resolve_verify_state(cwd)
    cache_lock = threading.Lock()
    cached: set[str] = set()
    cache_file: Path | None = None
    cache_key = ""
    tree_short = ""
    can_stamp = False
    if state is not None:
        cache_file, head_sha, tree_sha, can_stamp = state
        cache_key = f"{head_sha}:{tree_sha}"
        tree_short = tree_sha[:12]
        cached = read_cached_checks(cache_file, cache_key)

    def stamp(passed_check: str) -> None:
        if cache_file is None or not can_stamp:
            return
        with cache_lock:
            write_cached_checks(cache_file, cache_key, {passed_check})

    remaining: list[str] = []
    for check in non_module_checks:
        if check in cached:
            print(f"[pre-commit] {check}: cached ({tree_short})")
        else:
            remaining.append(check)

    if not remaining:
        return 0

    remaining_set = set(remaining)
    if "rust" in remaining_set:
        code = _run_serial_command(
            "rust", RUST_FMT_COMMAND, cwd=cwd, env=env, runner=runner
        )
        if code != 0:
            return code

    for fast_check in ("quality", "contracts"):
        if fast_check in remaining_set:
            for command in COMMANDS[fast_check]:
                code = _run_serial_command(
                    fast_check, command, cwd=cwd, env=env, runner=runner
                )
                if code != 0:
                    return code
            stamp(fast_check)

    heavy_plan: list[tuple[str, list[str]]] = []
    for heavy_check in ("engine", "desktop", "rust"):
        if heavy_check not in remaining_set:
            continue
        cmd = (
            RUST_TEST_COMMAND
            if heavy_check == "rust"
            else COMMANDS[heavy_check][0]
        )
        heavy_plan.append((heavy_check, cmd))

    if not heavy_plan:
        return 0

    heavy_env = {
        **env,
        "VITEST_MAX_WORKERS": VITEST_MAX_WORKERS,
        "CARGO_BUILD_JOBS": CARGO_BUILD_JOBS,
    }

    if len(heavy_plan) == 1:
        check, command = heavy_plan[0]
        code = _run_serial_command(
            check, command, cwd=cwd, env=heavy_env, runner=runner
        )
        if code == 0:
            stamp(check)
        return code

    def execute_heavy(
        item: tuple[str, list[str]],
    ) -> tuple[str, list[str], subprocess.CompletedProcess[str]]:
        check, command = item
        completed = runner(command, cwd=cwd, env=heavy_env, capture_output=True)
        if completed.returncode == 0:
            stamp(check)
        return check, command, completed

    with ThreadPoolExecutor(max_workers=HEAVY_MAX_WORKERS) as pool:
        results = list(pool.map(execute_heavy, heavy_plan))

    first_failure = 0
    for check, command, completed in results:
        printable = " ".join(command)
        print(f"[pre-commit] {check}: {printable}")
        if completed.stdout:
            sys.stdout.write(completed.stdout)
            if not completed.stdout.endswith("\n"):
                sys.stdout.write("\n")
        if completed.stderr:
            sys.stderr.write(completed.stderr)
            if not completed.stderr.endswith("\n"):
                sys.stderr.write("\n")
        if completed.returncode != 0:
            if completed.returncode != 127:
                print(f"[pre-commit] {check} failed ({printable})", file=sys.stderr)
            if first_failure == 0:
                first_failure = completed.returncode

    return first_failure


def main() -> int:
    root = Path(
        subprocess.check_output(
            ["git", "rev-parse", "--show-toplevel"],
            text=True,
        ).strip()
    )
    checks = needed_checks(staged_paths())
    return run_checks(checks, cwd=root)


if __name__ == "__main__":
    raise SystemExit(main())
