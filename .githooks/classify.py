"""Map staged paths to the domain checks pre-commit should run."""

from __future__ import annotations

from collections.abc import Iterable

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
DESKTOP_CONTRACT_PATHS = frozenset(
    {
        ".github/dependabot.yml",
        ".github/workflows/ci.yml",
        ".github/workflows/release.yml",
        ".github/workflows/promote-update.yml",
        ".github/workflows/withdraw-update.yml",
        ".github/workflows/winget.yml",
        ".github/workflows/export-smoke-manual.yml",
        ".github/workflows/cache-cleanup.yml",
        ".github/actions/setup-rust/action.yml",
        ".github/actions/tauri-compile/action.yml",
        "apps/desktop/src-tauri/Cargo.toml",
        "apps/desktop/src-tauri/Cargo.lock",
    }
)


def needed_checks(paths: Iterable[str]) -> tuple[str, ...]:
    modules = False
    quality = False
    engine = False
    desktop = False
    rust = False
    for raw in paths:
        path = raw.replace("\\", "/")
        if path == "AGENTS.md" or path.endswith("/AGENTS.md"):
            continue
        if path.rsplit(".", 1)[-1] in SOURCE_EXTENSIONS or path in MODULE_BASELINE_PATHS:
            modules = True
        if path in QUALITY_TEST_PATHS or path.startswith(QUALITY_TEST_PREFIXES):
            quality = True
        if path in DESKTOP_CONTRACT_PATHS:
            desktop = True
        if path.startswith("packages/engine/"):
            engine = True
            desktop = True
        elif path.startswith("apps/desktop/src-tauri/"):
            rust = True
        elif path.startswith("apps/desktop/") and path != "apps/desktop/README.md":
            desktop = True
    selected = []
    if modules:
        selected.append("modules")
    if quality:
        selected.append("quality")
    if engine:
        selected.append("engine")
    if desktop:
        selected.append("desktop")
    if rust:
        selected.append("rust")
    return tuple(selected)
