#!/usr/bin/env python3
from __future__ import annotations

import argparse
import subprocess
import sys
from collections.abc import Iterable, Sequence
from pathlib import Path

DOMAIN_KEYS = (
    "modules",
    "quality",
    "contracts",
    "engine",
    "desktop",
    "e2e",
    "rust",
    "export_smoke",
    "rust_deps",
)
PRECOMMIT_ORDER = ("modules", "quality", "contracts", "engine", "desktop", "rust")
CI_OUTPUT_KEYS = (
    "engine",
    "desktop",
    "contracts",
    "e2e",
    "rust",
    "export_smoke",
    "rust_deps",
)

SOURCE_EXTENSIONS = frozenset(
    {"ts", "tsx", "mts", "cts", "js", "jsx", "mjs", "cjs", "rs", "py"}
)
MODULE_BASELINE_PATHS = frozenset({"scripts/module-size-baseline.json"})
QUALITY_TEST_PATHS = frozenset(
    {
        "scripts/module-size-baseline.json",
        "package.json",
        ".github/workflows/ci.yml",
        ".github/workflows/winget.yml",
    }
)
QUALITY_TEST_PREFIXES = ("scripts/", ".githooks/")

CORE_BUILD_PATHS = frozenset(
    {
        "pnpm-lock.yaml",
        "pnpm-workspace.yaml",
        "scripts/task.mjs",
        ".github/workflows/ci.yml",
    }
)
CORE_RUST_PATHS = frozenset({"scripts/task.mjs", ".github/workflows/ci.yml"})

CONTRACT_ONLY_TESTS = frozenset(
    {
        "apps/desktop/test/callbackBindingSourceGuard.test.ts",
        "apps/desktop/test/crossLayerConstants.test.ts",
        "apps/desktop/test/crossLayerMenu.test.ts",
        "apps/desktop/test/crossLayerNoFullTree.test.ts",
        "apps/desktop/test/logPathSourceGuard.test.ts",
        "apps/desktop/test/dependencyGuards.test.ts",
        "apps/desktop/test/e2eHarnessDeps.test.ts",
        "apps/desktop/test/updateManifest.test.ts",
        "apps/desktop/test/updateWorkflows.test.ts",
        "apps/desktop/test/ciWorkflow.test.ts",
        "apps/desktop/test/releaseWorkflow.test.ts",
    }
)

ENGINE_RUST_CONTRACT_PATHS = frozenset(
    {
        "packages/engine/src/export/printContract.json",
        "packages/engine/src/export/printRules.css",
        "packages/engine/src/export/readyScript.ts",
    }
)

CARGO_MANIFEST_PATHS = frozenset(
    {
        "apps/desktop/src-tauri/Cargo.toml",
        "apps/desktop/src-tauri/Cargo.lock",
    }
)
TAURI_EXPORT_SMOKE_PATHS = frozenset(
    {
        "apps/desktop/src-tauri/tauri.conf.json",
        "apps/desktop/src-tauri/src/fonts.rs",
        "apps/desktop/src-tauri/src/bin/export-smoke.rs",
    }
)
TAURI_EXPORT_SMOKE_PREFIXES = (
    "apps/desktop/src-tauri/src/export",
    "apps/desktop/src-tauri/src/asset_protocol",
)

DESKTOP_TEST_CONFIG_PATHS = frozenset(
    {
        "apps/desktop/tsconfig.test.json",
        "apps/desktop/vitest.config.ts",
    }
)

CONTRACT_WORKFLOW_AND_MANIFEST_PATHS = frozenset(
    {
        "package.json",
        "scripts/update-manifest.mjs",
        "scripts/generate-winget-manifests.mjs",
        "scripts/extract-release-notes.mjs",
        ".github/dependabot.yml",
        ".github/workflows/promote-update.yml",
        ".github/workflows/withdraw-update.yml",
        ".github/workflows/winget.yml",
        ".github/workflows/export-smoke-manual.yml",
        ".github/workflows/cache-cleanup.yml",
    }
)
DESKTOP_TESTED_SCRIPT_PATHS = frozenset(
    {
        "scripts/prepare-updater-key.mjs",
        "scripts/sync-version.sh",
    }
)

FULL_RUST_OS_JSON = '["macos-15","ubuntu-latest","windows-2022"]'
DRAFT_RUST_OS_JSON = '["ubuntu-latest"]'


def _has_source_extension(path: str) -> bool:
    leaf = path.rsplit("/", 1)[-1]
    if "." not in leaf:
        return False
    return leaf.rsplit(".", 1)[-1] in SOURCE_EXTENSIONS


def _all_flags(value: bool) -> dict[str, bool]:
    return {key: value for key in DOMAIN_KEYS}


def classify_changes(paths: Iterable[str]) -> dict[str, bool]:
    flags = _all_flags(False)
    for raw in paths:
        path = raw.replace("\\", "/")
        if path.startswith("./"):
            path = path[2:]
        if not path or path == "AGENTS.md" or path.endswith("/AGENTS.md"):
            continue

        if _has_source_extension(path) or path in MODULE_BASELINE_PATHS:
            flags["modules"] = True
        if path in QUALITY_TEST_PATHS or path.startswith(QUALITY_TEST_PREFIXES):
            flags["quality"] = True

        if path in CORE_BUILD_PATHS or path.startswith((".github/actions/setup-pnpm/", "patches/")):
            flags["engine"] = True
            flags["desktop"] = True
            flags["e2e"] = True
            flags["contracts"] = True
            if path in CORE_RUST_PATHS:
                flags["rust"] = True
            if path == ".github/workflows/ci.yml":
                flags["export_smoke"] = True

        if path in CONTRACT_WORKFLOW_AND_MANIFEST_PATHS:
            flags["contracts"] = True
        if path in DESKTOP_TESTED_SCRIPT_PATHS:
            flags["desktop"] = True

        if path == ".github/workflows/release.yml":
            flags["rust_deps"] = True
            flags["contracts"] = True
        elif path.startswith(".github/actions/setup-rust/"):
            flags["rust"] = True
            flags["rust_deps"] = True
            flags["export_smoke"] = True
            flags["contracts"] = True
        elif path.startswith(".github/actions/tauri-compile/"):
            flags["contracts"] = True

        if path.startswith("packages/engine/"):
            flags["engine"] = True
            flags["desktop"] = True
            if not path.startswith("packages/engine/test/"):
                flags["e2e"] = True
            if path.startswith("packages/engine/src/export/"):
                flags["export_smoke"] = True
            if path in ENGINE_RUST_CONTRACT_PATHS:
                flags["rust"] = True
                flags["contracts"] = True
        elif path.startswith("apps/desktop/src-tauri/"):
            flags["rust"] = True
            if not path.startswith("apps/desktop/src-tauri/icons/"):
                flags["contracts"] = True
            if path in CARGO_MANIFEST_PATHS:
                flags["rust_deps"] = True
                flags["export_smoke"] = True
                flags["contracts"] = True
            if path in TAURI_EXPORT_SMOKE_PATHS or path.startswith(
                TAURI_EXPORT_SMOKE_PREFIXES
            ):
                flags["export_smoke"] = True
        elif path.startswith("apps/desktop/") and path != "apps/desktop/README.md":
            if path.startswith("apps/desktop/src/"):
                flags["desktop"] = True
                flags["e2e"] = True
            elif path.startswith("apps/desktop/test/"):
                if path in CONTRACT_ONLY_TESTS:
                    flags["contracts"] = True
                else:
                    flags["desktop"] = True
            elif (
                path.startswith(("apps/desktop/e2e/", "apps/desktop/scripts/"))
                or path == "apps/desktop/playwright.config.ts"
            ):
                flags["e2e"] = True
                flags["contracts"] = True
            elif path in DESKTOP_TEST_CONFIG_PATHS or path.startswith(
                "apps/desktop/bench/"
            ):
                flags["desktop"] = True
            else:
                flags["desktop"] = True
                flags["e2e"] = True

    return flags


def needed_checks(paths: Iterable[str]) -> tuple[str, ...]:
    flags = classify_changes(paths)
    selected: list[str] = []
    for key in PRECOMMIT_ORDER:
        if key == "contracts":
            if flags["contracts"] and not flags["desktop"]:
                selected.append("contracts")
        elif flags[key]:
            selected.append(key)
    return tuple(selected)


def _diff_paths(base: str, head: str, *, cwd: Path | None = None) -> list[str] | None:
    clean_base = base.strip()
    clean_head = head.strip() or "HEAD"
    if (
        not clean_base
        or set(clean_base) == {"0"}
        or clean_base.startswith("-")
        or clean_head.startswith("-")
    ):
        return None
    for spec in (f"{clean_base}...{clean_head}", f"{clean_base}..{clean_head}"):
        try:
            proc = subprocess.run(
                ["git", "diff", "--name-only", "-z", spec],
                cwd=cwd,
                capture_output=True,
                text=True,
                check=False,
            )
        except OSError:
            return None
        if proc.returncode == 0:
            return [entry for entry in proc.stdout.split("\0") if entry != ""]
    return None


def compute_ci_outputs(
    flags: dict[str, bool], *, event_name: str = "", draft: str | bool = False
) -> dict[str, str]:
    is_draft = (
        draft if isinstance(draft, bool) else str(draft).strip().lower() == "true"
    )
    if event_name.strip() == "pull_request" and is_draft:
        rust_os = DRAFT_RUST_OS_JSON
        rust_tiered = "true" if flags["rust"] else "false"
    else:
        rust_os = FULL_RUST_OS_JSON
        rust_tiered = "false"
    outputs = {key: ("true" if flags[key] else "false") for key in CI_OUTPUT_KEYS}
    outputs["rust_os"] = rust_os
    outputs["rust_tiered"] = rust_tiered
    return outputs


def cli_main(argv: Sequence[str] | None = None, *, cwd: Path | None = None) -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--base", default="")
    parser.add_argument("--head", default="HEAD")
    parser.add_argument("--event-name", default="")
    parser.add_argument("--draft", default="false")
    parser.add_argument("--github-output", default="")
    args = parser.parse_args(argv)

    changed = _diff_paths(args.base, args.head, cwd=cwd)
    flags = _all_flags(True) if changed is None else classify_changes(changed)
    outputs = compute_ci_outputs(
        flags,
        event_name=args.event_name,
        draft=args.draft,
    )
    lines = "\n".join(f"{key}={value}" for key, value in outputs.items()) + "\n"
    if args.github_output:
        with Path(args.github_output).open("a", encoding="utf-8", newline="\n") as out:
            out.write(lines)
    else:
        sys.stdout.write(lines)
    return 0


if __name__ == "__main__":
    raise SystemExit(cli_main())
