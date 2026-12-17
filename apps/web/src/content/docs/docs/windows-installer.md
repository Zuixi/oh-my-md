---
title: Windows Installer Policy
description: Why oh-my-md ships a single NSIS setup.exe on Windows, how to migrate from legacy MSI installs, and how WinGet and auto-updates work.
editUrl: "https://github.com/Zuixi/oh-my-md/blob/main/docs/guides/windows-installer.md"
---

On Windows, oh-my-md publishes a **single NSIS installer**: `oh-my-md_<version>_x64-setup.exe`.

## Why one `-setup.exe`?

Earlier releases published both NSIS (per-user, `HKCU`) and WiX MSI (per-machine, `HKLM`) installers. Mixing the two on one machine can leave duplicate desktop shortcuts and duplicate entries in **Settings → Apps**. Standardizing on a single artifact eliminates that mismatch across all three distribution channels:

- **Manual downloads** from GitHub Releases and [oh-my-md.app/download](/download)
- **In-app Tauri updater** (verifies the exact same `-setup.exe` with the bundled minisign public key)
- **WinGet** (`winget install Zuixi.oh-my-md`, pinned to the matching SHA256)

## Migrating from an older MSI

Starting with `v0.1.11`, `bundle.publisher` is unified as **`Qing Zee`**. If you previously installed an older MSI published under `oh-my-md Contributors`, uninstall the old MSI from **Settings → Apps** first before running the new `-setup.exe`. The installer checks for legacy MSI remnants before writing files and guides you through removal if found.

## Building an MSI for managed environments

MSI packages are no longer attached to GitHub Releases, but enterprise or managed environments (Intune, SCCM, GPO) can still build one locally from source:

```sh
pnpm --filter @omd/desktop tauri build --bundles msi
```

For the full engineering policy and WebView2 bootstrapper rationale, see the [original Chinese policy document](/zh/docs/windows-installer).
