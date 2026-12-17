---
title: Getting Started
description: Install oh-my-md, switch between live preview and source mode, and learn the core workflow for macOS, Windows, and Linux.
---

**oh-my-md** is a free, open-source (Apache-2.0), local-first desktop Markdown editor. Live preview is projected directly over your raw `.md` bytes so your files—and your Git diffs—stay untouched unless you edit them.

## Install

Grab the latest release for your OS on the [Download page](/download):

- **macOS:** Universal `.dmg` (Apple Silicon & Intel)
- **Windows:** NSIS `-setup.exe` (x64, ~7 MB) or `winget install Zuixi.oh-my-md`
- **Linux:** `.AppImage` (portable, with auto-updates) or `.deb` (Debian/Ubuntu)

> **Unsigned packages:** Current releases are not yet code-signed. See the [unsigned package steps](/download#unsigned) to allow the first launch safely without disabling Gatekeeper or SmartScreen globally. In-app updates on `0.1.0+` are verified with the project's bundled minisign public key.

## First steps

1. **Open a single file or a folder.** Double-click any `.md` file to edit immediately—no vault setup required. Open a folder to get a virtualized file tree, Quick Open (`⌘P` / `Ctrl+P`), folder search (`⇧⌘F` / `Ctrl+Shift+F`), outline panel, and tabs.
2. **Toggle Live ⇄ Source (`⌘E` / `Ctrl+E`).** Switch between inline live preview and plain Markdown source in under 1 ms on typical notes (~6 ms p95 at 20 MB).
3. **Edit directly inside tables.** Click any rendered cell to edit in place with byte-minimal patches. Paste rich HTML tables from Notion, Feishu, Word, or browsers using Smart Paste.
4. **Export 1:1 on every OS.** Export to self-contained HTML, paginated native PDF (custom margins, paper size, heading page breaks, headers/page numbers), or 1x/2x/3x PNG.

## Next guides

<div class="manual-index not-content">
  <a href="/docs/keyboard-shortcuts">
    <strong>Keyboard Shortcuts →</strong>
    <span>Formatting toggles and app-level key bindings for every OS.</span>
  </a>
  <a href="/docs/custom-themes">
    <strong>Custom CSS Themes →</strong>
    <span>Override public --omd-* tokens without breaking layout invariants.</span>
  </a>
  <a href="/docs/troubleshooting">
    <strong>Logging &amp; Troubleshooting →</strong>
    <span>Opt-in diagnostic logs, log paths, and redacted support bundles.</span>
  </a>
  <a href="/docs/windows-installer">
    <strong>Windows Installer Policy →</strong>
    <span>Single NSIS setup.exe, legacy MSI migration, and WinGet.</span>
  </a>
  <a href="/docs/git-diff-clean-markdown">
    <strong>Clean Git Diffs →</strong>
    <span>Why raw-byte projection keeps every pull request minimal.</span>
  </a>
  <a href="/docs/large-markdown-files">
    <strong>Large Markdown Files →</strong>
    <span>Windowed 10 MB live preview, 20 MB source tier, and practical tips.</span>
  </a>
  <a href="/docs/export-markdown-pdf-html">
    <strong>Export to PDF, HTML &amp; PNG →</strong>
    <span>1:1 cross-platform export details and printing tips.</span>
  </a>
  <a href="/tools/markdown-cheat-sheet">
    <strong>Markdown Cheat Sheet →</strong>
    <span>Interactive CommonMark, GFM, KaTeX, and Mermaid reference.</span>
  </a>
</div>
