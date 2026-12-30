#!/usr/bin/env python3
from __future__ import annotations

import io
import subprocess
import sys
import tempfile
import threading
import unittest
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from classify import needed_checks
from precommit import (
    COMMANDS,
    read_cached_checks,
    resolve_verify_state,
    run_checks,
    write_cached_checks,
)


def init_temp_repo(root: Path) -> None:
    subprocess.run(["git", "init"], cwd=root, check=True, capture_output=True)
    subprocess.run(
        ["git", "config", "user.email", "test@example.com"],
        cwd=root,
        check=True,
        capture_output=True,
    )
    subprocess.run(
        ["git", "config", "user.name", "Test"],
        cwd=root,
        check=True,
        capture_output=True,
    )
    (root / "tracked.txt").write_text("v1\n", encoding="utf-8")
    subprocess.run(["git", "add", "tracked.txt"], cwd=root, check=True)
    subprocess.run(
        ["git", "commit", "-m", "chore: init"],
        cwd=root,
        check=True,
        capture_output=True,
    )


class PrecommitDispatchTests(unittest.TestCase):
    def test_empty_checks_skip_without_running_commands(self) -> None:
        calls: list[list[str]] = []

        def fake_runner(
            command: list[str],
            *,
            cwd: Path,
            env: dict[str, str],
            capture_output: bool,
        ) -> subprocess.CompletedProcess[str]:
            calls.append(command)
            return subprocess.CompletedProcess(command, 0, "", "")

        buf = io.StringIO()
        with redirect_stdout(buf):
            code = run_checks((), cwd=Path("."), runner=fake_runner)
        self.assertEqual(code, 0)
        self.assertEqual(calls, [])

    def test_every_classified_check_has_commands(self) -> None:
        sample = (
            set(
                needed_checks(
                    [
                        "scripts/task.mjs",
                        "packages/engine/src/index.ts",
                        "apps/desktop/src/App.tsx",
                        "apps/desktop/src-tauri/src/lib.rs",
                    ]
                )
            )
            | set(needed_checks(["apps/desktop/test/ciWorkflow.test.ts"]))
        )
        self.assertEqual(
            sample,
            {"modules", "quality", "contracts", "engine", "desktop", "rust"},
        )
        for check in sample:
            self.assertIn(check, COMMANDS)
            self.assertTrue(COMMANDS[check])

    def test_cache_hits_skip_suites_and_desktop_satisfies_contracts_while_modules_always_runs(
        self,
    ) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            repo = Path(tmp)
            init_temp_repo(repo)
            state = resolve_verify_state(repo)
            assert state is not None
            cache_file, head_sha, tree_sha, _ = state
            cache_key = f"{head_sha}:{tree_sha}"
            write_cached_checks(cache_file, cache_key, {"quality", "desktop", "rust"})

            calls: list[list[str]] = []

            def fake_runner(
                command: list[str],
                *,
                cwd: Path,
                env: dict[str, str],
                capture_output: bool,
            ) -> subprocess.CompletedProcess[str]:
                calls.append(command)
                return subprocess.CompletedProcess(command, 0, "", "")

            out = io.StringIO()
            with redirect_stdout(out):
                code = run_checks(
                    ("modules", "quality", "contracts", "rust"),
                    cwd=repo,
                    runner=fake_runner,
                )
            self.assertEqual(code, 0)
            self.assertEqual(calls, [["pnpm", "check:modules", "--staged"]])
            printed = out.getvalue()
            self.assertIn(f"[pre-commit] quality: cached ({tree_sha[:12]})", printed)
            self.assertIn(f"[pre-commit] contracts: cached ({tree_sha[:12]})", printed)
            self.assertIn(f"[pre-commit] rust: cached ({tree_sha[:12]})", printed)

    def test_cache_invalidates_when_staged_tree_changes_and_restamps_on_pass(
        self,
    ) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            repo = Path(tmp)
            init_temp_repo(repo)
            first_state = resolve_verify_state(repo)
            assert first_state is not None
            cache_file, head_sha, old_tree_sha, _ = first_state
            write_cached_checks(
                cache_file, f"{head_sha}:{old_tree_sha}", {"contracts"}
            )

            (repo / "tracked.txt").write_text("v2\n", encoding="utf-8")
            subprocess.run(["git", "add", "tracked.txt"], cwd=repo, check=True)

            second_state = resolve_verify_state(repo)
            assert second_state is not None
            _, _, new_tree_sha, _ = second_state
            self.assertNotEqual(old_tree_sha, new_tree_sha)

            calls: list[list[str]] = []

            def fake_runner(
                command: list[str],
                *,
                cwd: Path,
                env: dict[str, str],
                capture_output: bool,
            ) -> subprocess.CompletedProcess[str]:
                calls.append(command)
                return subprocess.CompletedProcess(command, 0, "", "")

            with redirect_stdout(io.StringIO()):
                code = run_checks(("contracts",), cwd=repo, runner=fake_runner)
            self.assertEqual(code, 0)
            self.assertEqual(calls, [["pnpm", "test:contracts"]])
            self.assertIn(
                "contracts",
                read_cached_checks(cache_file, f"{head_sha}:{new_tree_sha}"),
            )

    def test_phase1_fast_fail_stops_before_heavy_suites(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            repo = Path(tmp)
            init_temp_repo(repo)
            calls: list[list[str]] = []

            def fake_runner(
                command: list[str],
                *,
                cwd: Path,
                env: dict[str, str],
                capture_output: bool,
            ) -> subprocess.CompletedProcess[str]:
                calls.append(command)
                if command == ["pnpm", "test:contracts"]:
                    return subprocess.CompletedProcess(command, 1, "", "")
                return subprocess.CompletedProcess(command, 0, "", "")

            with redirect_stdout(io.StringIO()), redirect_stderr(io.StringIO()):
                code = run_checks(
                    ("modules", "quality", "contracts", "engine", "rust"),
                    cwd=repo,
                    runner=fake_runner,
                )
            self.assertEqual(code, 1)
            self.assertEqual(
                calls,
                [
                    ["pnpm", "check:modules", "--staged"],
                    [
                        "cargo",
                        "fmt",
                        "--all",
                        "--manifest-path",
                        "apps/desktop/src-tauri/Cargo.toml",
                        "--",
                        "--check",
                    ],
                    ["pnpm", "test:quality"],
                    ["pnpm", "test:contracts"],
                ],
            )
            state = resolve_verify_state(repo)
            assert state is not None
            cache_file, head_sha, tree_sha, _ = state
            self.assertEqual(
                read_cached_checks(cache_file, f"{head_sha}:{tree_sha}"),
                {"quality"},
            )

    def test_phase2_runs_heavy_suites_in_parallel_with_bounded_env_and_clean_output(
        self,
    ) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            repo = Path(tmp)
            init_temp_repo(repo)
            barrier = threading.Barrier(2, timeout=5)
            lock = threading.Lock()
            recorded_envs: list[tuple[str, str, bool]] = []

            def fake_runner(
                command: list[str],
                *,
                cwd: Path,
                env: dict[str, str],
                capture_output: bool,
            ) -> subprocess.CompletedProcess[str]:
                label = " ".join(command)
                if command[0] in ("pnpm", "cargo") and (
                    "test:engine" in command or "test" in command
                ):
                    barrier.wait()
                    with lock:
                        recorded_envs.append(
                            (
                                env.get("VITEST_MAX_WORKERS", ""),
                                env.get("CARGO_BUILD_JOBS", ""),
                                capture_output,
                            )
                        )
                    return subprocess.CompletedProcess(
                        command, 0, f"LINE-A {label}\nLINE-B {label}\n", ""
                    )
                return subprocess.CompletedProcess(command, 0, "", "")

            out = io.StringIO()
            with redirect_stdout(out):
                code = run_checks(("engine", "rust"), cwd=repo, runner=fake_runner)
            self.assertEqual(code, 0)
            self.assertEqual(
                recorded_envs,
                [("2", "4", True), ("2", "4", True)],
            )
            text = out.getvalue()
            self.assertIn(
                "[pre-commit] engine: pnpm test:engine\n"
                "LINE-A pnpm test:engine\n"
                "LINE-B pnpm test:engine\n",
                text,
            )
            self.assertIn(
                "LINE-A cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml --lib --bins --tests\n"
                "LINE-B cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml --lib --bins --tests\n",
                text,
            )
            state = resolve_verify_state(repo)
            assert state is not None
            cache_file, head_sha, tree_sha, _ = state
            self.assertEqual(
                read_cached_checks(cache_file, f"{head_sha}:{tree_sha}"),
                {"engine", "rust"},
            )

    def test_single_heavy_suite_streams_directly_without_capture(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            repo = Path(tmp)
            init_temp_repo(repo)
            captures: list[bool] = []

            def fake_runner(
                command: list[str],
                *,
                cwd: Path,
                env: dict[str, str],
                capture_output: bool,
            ) -> subprocess.CompletedProcess[str]:
                captures.append(capture_output)
                return subprocess.CompletedProcess(command, 0, "", "")

            with redirect_stdout(io.StringIO()):
                code = run_checks(("engine",), cwd=repo, runner=fake_runner)
            self.assertEqual(code, 0)
            self.assertEqual(captures, [False])


if __name__ == "__main__":
    unittest.main()
