#!/usr/bin/env python3
"""Behavior tests for path-filtered pre-commit classification."""

from __future__ import annotations

import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from classify import needed_checks


class NeededChecksTests(unittest.TestCase):
    def test_docs_only_runs_nothing(self) -> None:
        self.assertEqual(needed_checks(["docs/manual-qa.md", "AGENTS.md"]), ())

    def test_engine_source_runs_engine_tests(self) -> None:
        self.assertEqual(
            needed_checks(["packages/engine/src/decorations/build.ts"]),
            ("modules", "engine", "desktop"),
        )

    def test_engine_fixture_markdown_runs_engine_tests(self) -> None:
        self.assertEqual(
            needed_checks(["packages/engine/test/fixtures/lists.md"]),
            ("engine", "desktop"),
        )

    def test_engine_agents_guide_runs_nothing(self) -> None:
        self.assertEqual(needed_checks(["packages/engine/AGENTS.md"]), ())

    def test_desktop_frontend_runs_desktop_tests(self) -> None:
        self.assertEqual(
            needed_checks(["apps/desktop/src/App.tsx"]), ("modules", "desktop")
        )

    def test_desktop_package_manifest_runs_desktop_tests(self) -> None:
        self.assertEqual(needed_checks(["apps/desktop/package.json"]), ("desktop",))

    def test_desktop_agents_guide_runs_nothing(self) -> None:
        self.assertEqual(needed_checks(["apps/desktop/AGENTS.md"]), ())

    def test_tauri_source_runs_rust_tests(self) -> None:
        self.assertEqual(
            needed_checks(["apps/desktop/src-tauri/src/lib.rs"]),
            ("modules", "rust"),
        )

    def test_tauri_does_not_also_select_desktop(self) -> None:
        self.assertEqual(
            needed_checks(["apps/desktop/src-tauri/tauri.conf.json"]),
            ("rust",),
        )

    def test_cross_layer_runs_each_matching_domain(self) -> None:
        self.assertEqual(
            needed_checks(
                [
                    "packages/engine/src/index.ts",
                    "apps/desktop/src/Editor.ts",
                    "apps/desktop/src-tauri/src/menu.rs",
                ]
            ),
            ("modules", "engine", "desktop", "rust"),
        )

    def test_nested_domain_guides_do_not_run_code_suites(self) -> None:
        self.assertEqual(
            needed_checks(
                [
                    "packages/engine/src/parse/AGENTS.md",
                    "apps/desktop/src-tauri/AGENTS.md",
                ]
            ),
            (),
        )

    def test_gate_policy_and_code_changes_run_quality_checks(self) -> None:
        for path, expected in [
            ("scripts/check-module-size.mjs", ("modules", "quality")),
            ("scripts/module-size-baseline.json", ("modules", "quality")),
            (".githooks/precommit.py", ("modules", "quality")),
            ("package.json", ("quality",)),
            (".github/workflows/ci.yml", ("quality", "desktop")),
            (".github/workflows/winget.yml", ("quality", "desktop")),
        ]:
            with self.subTest(path=path):
                self.assertEqual(needed_checks([path]), expected)

    def test_workflow_and_dependabot_changes_run_desktop_contract_tests(self) -> None:
        for path in [
            ".github/dependabot.yml",
            ".github/workflows/release.yml",
            ".github/workflows/promote-update.yml",
            ".github/workflows/withdraw-update.yml",
            ".github/workflows/export-smoke-manual.yml",
            ".github/workflows/cache-cleanup.yml",
            ".github/actions/setup-rust/action.yml",
            ".github/actions/tauri-compile/action.yml",
        ]:
            with self.subTest(path=path):
                self.assertEqual(needed_checks([path]), ("desktop",))

    def test_cargo_manifest_changes_run_both_desktop_contracts_and_rust(self) -> None:
        for path in [
            "apps/desktop/src-tauri/Cargo.toml",
            "apps/desktop/src-tauri/Cargo.lock",
        ]:
            with self.subTest(path=path):
                self.assertEqual(needed_checks([path]), ("desktop", "rust"))


if __name__ == "__main__":
    unittest.main()
