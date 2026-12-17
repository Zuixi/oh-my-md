---
title: Keeping Git Diffs Clean When Editing Markdown
description: Why some rich-text Markdown editors rewrite your entire file on save, and how oh-my-md keeps every Git diff minimal by treating live preview as a read-only projection over raw bytes.
---

If you maintain technical specs, RFCs, or repository READMEs in Git, you have likely opened a pull request after fixing one typo—only to see dozens of unrelated lines changed:

- `* item` silently turned into `- item`
- `_emphasis_` rewritten as `*emphasis*`
- Reference-style links `[spec][1]` expanded inline
- Table columns re-padded with extra spaces
- Escaped underscores or backslashes rearranged

## Why this happens

Many rich-text (WYSIWYG) Markdown editors parse your file into an in-memory document tree (AST), let you edit that tree, and then **serialize the entire tree back to Markdown** when you save. Even when you changed one character, the serializer emits its own canonical formatting for the whole document.

## How oh-my-md avoids noisy diffs

oh-my-md keeps your raw `.md` text as the single source of truth:

1. **Projection, not round-trip serialization.** Live preview renders styles and widgets directly over your original text ranges. When you save, the untouched parts of the file remain byte-for-byte identical.
2. **Instant source verification.** Press `⌘E` on macOS (`Ctrl+E` on Windows and Linux) at any time to toggle between live preview and raw Markdown without losing your cursor position.
3. **Byte-minimal table edits.** Editing a rendered table cell replaces only that cell's syntax range in the document rather than reformatting the entire table. You can test this right now in the [online Markdown Table Editor](/tools/markdown-table-editor).
4. **Conflict-safe atomic saves.** Before writing to disk, oh-my-md verifies the file's streaming blake3 hash so switching Git branches or editing the same file in another tool never silently overwrites your changes.

## Practical habits for Git repositories

- **Avoid running aggressive formatters on shared docs** unless your team enforces one exact formatter config in CI.
- **Keep one sentence or clause per line** in long specifications when reviewing diffs frequently.
- **Check raw syntax around edge cases** with `⌘E` / `Ctrl+E` before committing.

## Related pages

- [oh-my-md vs Typora](/alternatives/typora)
- [oh-my-md vs VS Code](/alternatives/vscode)
- [Markdown Cheat Sheet](/tools/markdown-cheat-sheet)
