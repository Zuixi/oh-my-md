#!/usr/bin/env python3
from __future__ import annotations

import io
import subprocess
import sys
import tempfile
import unittest
from contextlib import redirect_stdout
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from classify import (
    CONTRACT_ONLY_TESTS,
    DOMAIN_KEYS,
    classify_changes,
    cli_main,
    needed_checks,
)


def true_domains(paths: list[str]) -> set[str]:
    flags = classify_changes(paths)
    self_keys = set(flags.keys())
    assert self_keys == set(DOMAIN_KEYS)
    return {key for key, enabled in flags.items() if enabled}


class ClassifyChangesTests(unittest.TestCase):
    def test_docs_and_agents_guides_run_nothing(self) -> None:
        self.assertEqual(
            true_domains(
                [
                    "docs/manual-qa.md",
                    "AGENTS.md",
                    "packages/engine/AGENTS.md",
                    "packages/engine/src/parse/AGENTS.md",
                    "apps/desktop/AGENTS.md",
                    "apps/desktop/src-tauri/AGENTS.md",
                    "apps/desktop/README.md",
                ]
            ),
            set(),
        )
        self.assertEqual(needed_checks(["docs/manual-qa.md", "AGENTS.md"]), ())

    def test_windows_backslashes_normalize_to_posix(self) -> None:
        self.assertEqual(
            true_domains([r"packages\engine\src\parse\AGENTS.md"]),
            set(),
        )
        self.assertEqual(
            true_domains([r"apps\desktop\src\App.tsx"]),
            {"modules", "desktop", "e2e"},
        )

    def test_engine_paths_distinguish_source_tests_and_export_contracts(self) -> None:
        self.assertEqual(
            true_domains(["packages/engine/src/decorations/build.ts"]),
            {"modules", "engine", "desktop", "e2e"},
        )
        self.assertEqual(
            needed_checks(["packages/engine/src/decorations/build.ts"]),
            ("modules", "engine", "desktop"),
        )
        self.assertEqual(
            true_domains(["packages/engine/test/fixtures/lists.md"]),
            {"engine", "desktop"},
        )
        self.assertEqual(
            true_domains(["packages/engine/test/lists.test.ts"]),
            {"modules", "engine", "desktop"},
        )
        self.assertEqual(
            true_domains(["packages/engine/src/export/html.ts"]),
            {"modules", "engine", "desktop", "e2e", "export_smoke"},
        )
        for path, extra in [
            ("packages/engine/src/export/printContract.json", set()),
            ("packages/engine/src/export/printRules.css", set()),
            ("packages/engine/src/export/readyScript.ts", {"modules"}),
        ]:
            with self.subTest(path=path):
                self.assertEqual(
                    true_domains([path]),
                    {
                        "engine",
                        "desktop",
                        "e2e",
                        "export_smoke",
                        "rust",
                        "contracts",
                    }
                    | extra,
                )

    def test_tauri_paths_trigger_contracts_except_icons_and_flag_export_smoke(self) -> None:
        self.assertEqual(
            true_domains(["apps/desktop/src-tauri/src/lib.rs"]),
            {"modules", "rust", "contracts"},
        )
        self.assertEqual(
            needed_checks(["apps/desktop/src-tauri/src/lib.rs"]),
            ("modules", "contracts", "rust"),
        )
        self.assertEqual(
            true_domains(["apps/desktop/src-tauri/icons/icon.ico"]),
            {"rust"},
        )
        self.assertEqual(
            needed_checks(["apps/desktop/src-tauri/icons/icon.ico"]),
            ("rust",),
        )
        for path in [
            "apps/desktop/src-tauri/Cargo.toml",
            "apps/desktop/src-tauri/Cargo.lock",
        ]:
            with self.subTest(path=path):
                self.assertEqual(
                    true_domains([path]),
                    {"rust", "contracts", "rust_deps", "export_smoke"},
                )
                self.assertEqual(needed_checks([path]), ("contracts", "rust"))

        for path, extra in [
            ("apps/desktop/src-tauri/tauri.conf.json", set()),
            ("apps/desktop/src-tauri/src/fonts.rs", {"modules"}),
            ("apps/desktop/src-tauri/src/bin/export-smoke.rs", {"modules"}),
            ("apps/desktop/src-tauri/src/export.rs", {"modules"}),
            ("apps/desktop/src-tauri/src/export_page.rs", {"modules"}),
            ("apps/desktop/src-tauri/src/asset_protocol.rs", {"modules"}),
            ("apps/desktop/src-tauri/src/asset_protocol/token.rs", {"modules"}),
        ]:
            with self.subTest(path=path):
                self.assertEqual(
                    true_domains([path]),
                    {"rust", "contracts", "export_smoke"} | extra,
                )

    def test_desktop_paths_separate_contract_tests_unit_tests_e2e_and_src(self) -> None:
        for path in CONTRACT_ONLY_TESTS:
            with self.subTest(path=path):
                self.assertEqual(true_domains([path]), {"modules", "contracts"})
                self.assertEqual(needed_checks([path]), ("modules", "contracts"))

        self.assertEqual(
            true_domains(["apps/desktop/test/Editor.test.ts"]),
            {"modules", "desktop"},
        )
        self.assertEqual(
            needed_checks(["apps/desktop/test/Editor.test.ts"]),
            ("modules", "desktop"),
        )
        self.assertEqual(
            true_domains(["apps/desktop/src/App.tsx"]),
            {"modules", "desktop", "e2e"},
        )
        for path, extra in [
            ("apps/desktop/e2e/tableLayout.spec.ts", {"modules"}),
            ("apps/desktop/scripts/runE2eSupervised.mjs", {"modules"}),
            ("apps/desktop/playwright.config.ts", {"modules"}),
        ]:
            with self.subTest(path=path):
                self.assertEqual(true_domains([path]), {"e2e", "contracts"} | extra)
                self.assertEqual(
                    needed_checks([path]),
                    tuple(k for k in ("modules", "contracts") if k in ({"contracts"} | extra)),
                )

        for path, extra in [
            ("apps/desktop/package.json", set()),
            ("apps/desktop/index.html", set()),
            ("apps/desktop/tsconfig.json", set()),
            ("apps/desktop/vite.config.ts", {"modules"}),
            ("apps/desktop/viteChunks.ts", {"modules"}),
        ]:
            with self.subTest(path=path):
                self.assertEqual(true_domains([path]), {"desktop", "e2e"} | extra)

        self.assertEqual(true_domains(["apps/desktop/tsconfig.test.json"]), {"desktop"})
        self.assertEqual(
            true_domains(["apps/desktop/vitest.config.ts"]),
            {"modules", "desktop"},
        )

    def test_core_build_quality_and_workflow_paths(self) -> None:
        for path in [
            "pnpm-lock.yaml",
            "pnpm-workspace.yaml",
            ".github/actions/setup-pnpm/action.yml",
            "patches/mermaid@11.17.2.patch",
        ]:
            with self.subTest(path=path):
                self.assertEqual(
                    true_domains([path]),
                    {"engine", "desktop", "e2e", "contracts"},
                )

        self.assertEqual(
            true_domains(["scripts/task.mjs"]),
            {"modules", "quality", "engine", "desktop", "e2e", "contracts", "rust"},
        )
        self.assertEqual(
            needed_checks(["scripts/task.mjs"]),
            ("modules", "quality", "engine", "desktop", "rust"),
        )
        self.assertEqual(
            true_domains([".github/workflows/ci.yml"]),
            {
                "quality",
                "engine",
                "desktop",
                "e2e",
                "contracts",
                "rust",
                "export_smoke",
            },
        )
        self.assertEqual(
            true_domains([".github/actions/setup-rust/action.yml"]),
            {"rust", "rust_deps", "export_smoke", "contracts"},
        )
        self.assertEqual(
            true_domains([".github/actions/tauri-compile/action.yml"]),
            {"contracts"},
        )
        self.assertEqual(
            true_domains([".github/workflows/release.yml"]),
            {"rust_deps", "contracts"},
        )
        for path, expected in [
            ("scripts/check-module-size.mjs", ("modules", "quality")),
            ("scripts/module-size-baseline.json", ("modules", "quality")),
            (".githooks/precommit.py", ("modules", "quality")),
            ("package.json", ("quality", "contracts")),
            (".github/workflows/winget.yml", ("quality", "contracts")),
            (".github/dependabot.yml", ("contracts",)),
            (".github/workflows/promote-update.yml", ("contracts",)),
            (".github/workflows/withdraw-update.yml", ("contracts",)),
            (".github/workflows/export-smoke-manual.yml", ("contracts",)),
            (".github/workflows/cache-cleanup.yml", ("contracts",)),
        ]:
            with self.subTest(path=path):
                self.assertEqual(needed_checks([path]), expected)


class ClassifyCliTests(unittest.TestCase):
    def _git(self, repo: Path, *args: str) -> str:
        return subprocess.check_output(
            ["git", *args],
            cwd=repo,
            text=True,
        ).strip()

    def _parse_outputs(self, raw: str) -> dict[str, str]:
        result: dict[str, str] = {}
        for line in raw.strip().splitlines():
            key, value = line.split("=", 1)
            result[key] = value
        return result

    def test_cli_diffs_git_range_and_tiers_draft_pull_requests(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            repo = Path(tmp)
            self._git(repo, "init")
            self._git(repo, "config", "user.email", "test@example.com")
            self._git(repo, "config", "user.name", "Test")
            (repo / "README.md").write_text("init\n", encoding="utf-8")
            self._git(repo, "add", "README.md")
            self._git(repo, "commit", "-m", "chore: init")
            base_sha = self._git(repo, "rev-parse", "HEAD")

            rust_file = repo / "apps" / "desktop" / "src-tauri" / "src" / "lib.rs"
            rust_file.parent.mkdir(parents=True, exist_ok=True)
            rust_file.write_text("pub fn ok() {}\n", encoding="utf-8")
            self._git(repo, "add", ".")
            self._git(repo, "commit", "-m", "feat: touch rust")
            head_sha = self._git(repo, "rev-parse", "HEAD")

            output_file = repo / "github-output.txt"
            code = cli_main(
                [
                    "--base",
                    base_sha,
                    "--head",
                    head_sha,
                    "--event-name",
                    "pull_request",
                    "--draft",
                    "true",
                    "--github-output",
                    str(output_file),
                ],
                cwd=repo,
            )
            self.assertEqual(code, 0)
            draft_outputs = self._parse_outputs(output_file.read_text(encoding="utf-8"))
            self.assertEqual(
                draft_outputs,
                {
                    "engine": "false",
                    "desktop": "false",
                    "contracts": "true",
                    "e2e": "false",
                    "rust": "true",
                    "export_smoke": "false",
                    "rust_deps": "false",
                    "rust_os": '["ubuntu-latest"]',
                    "rust_tiered": "true",
                },
            )

            buf = io.StringIO()
            with redirect_stdout(buf):
                cli_main(
                    [
                        "--base",
                        base_sha,
                        "--head",
                        head_sha,
                        "--event-name",
                        "pull_request",
                        "--draft",
                        "false",
                    ],
                    cwd=repo,
                )
            ready_outputs = self._parse_outputs(buf.getvalue())
            self.assertEqual(
                ready_outputs["rust_os"],
                '["macos-15","ubuntu-latest","windows-2022"]',
            )
            self.assertEqual(ready_outputs["rust_tiered"], "false")

    def test_cli_draft_without_rust_keeps_rust_tiered_false(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            repo = Path(tmp)
            self._git(repo, "init")
            self._git(repo, "config", "user.email", "test@example.com")
            self._git(repo, "config", "user.name", "Test")
            (repo / "README.md").write_text("init\n", encoding="utf-8")
            self._git(repo, "add", "README.md")
            self._git(repo, "commit", "-m", "chore: init")
            base_sha = self._git(repo, "rev-parse", "HEAD")

            ts_file = repo / "apps" / "desktop" / "test" / "ciWorkflow.test.ts"
            ts_file.parent.mkdir(parents=True, exist_ok=True)
            ts_file.write_text("export {}\n", encoding="utf-8")
            self._git(repo, "add", ".")
            self._git(repo, "commit", "-m", "test: touch contract test")

            buf = io.StringIO()
            with redirect_stdout(buf):
                cli_main(
                    [
                        "--base",
                        base_sha,
                        "--event-name",
                        "pull_request",
                        "--draft",
                        "true",
                    ],
                    cwd=repo,
                )
            outputs = self._parse_outputs(buf.getvalue())
            self.assertEqual(outputs["contracts"], "true")
            self.assertEqual(outputs["desktop"], "false")
            self.assertEqual(outputs["e2e"], "false")
            self.assertEqual(outputs["rust"], "false")
            self.assertEqual(outputs["rust_os"], '["ubuntu-latest"]')
            self.assertEqual(outputs["rust_tiered"], "false")

    def test_cli_fails_safe_to_all_true_on_zero_empty_or_invalid_base(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            repo = Path(tmp)
            self._git(repo, "init")
            for bad_base in ("", "0" * 40, "deadbeef" * 5):
                with self.subTest(base=bad_base):
                    buf = io.StringIO()
                    with redirect_stdout(buf):
                        code = cli_main(["--base", bad_base], cwd=repo)
                    self.assertEqual(code, 0)
                    outputs = self._parse_outputs(buf.getvalue())
                    for key in (
                        "engine",
                        "desktop",
                        "contracts",
                        "e2e",
                        "rust",
                        "export_smoke",
                        "rust_deps",
                    ):
                        self.assertEqual(outputs[key], "true")
                    self.assertEqual(
                        outputs["rust_os"],
                        '["macos-15","ubuntu-latest","windows-2022"]',
                    )
                    self.assertEqual(outputs["rust_tiered"], "false")


if __name__ == "__main__":
    unittest.main()
