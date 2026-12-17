---
title: Editing Large Markdown Files Smoothly
description: How oh-my-md handles 10 MB live-preview documents and 20 MB source-mode files without freezing your editor, plus practical tips for multi-megabyte Markdown.
---

Most Markdown editors feel snappy on a two-page note and grind to a halt the moment you open a 5 MB changelog, a generated API reference, or a book manuscript.

## Why large Markdown files slow editors down

Rendering an entire document into the DOM at once forces the browser to parse, lay out, and paint tens of thousands of nodes on every keystroke—even though you can only see about 40 lines on screen. Heavy blocks such as syntax-highlighted code fences, math formulas, and Mermaid diagrams amplify that cost.

## How oh-my-md stays responsive

oh-my-md scales smoothly by matching rendering work to what is actually visible:

- **Viewport-windowed live preview (up to 10 MB).** Decorations and preview widgets are built around the visible viewport and nearby buffer lines instead of eagerly decorating the entire file. In practice, typing stays around **~2.5 ms p95** on 10 MB documents.
- **High-speed source tier (up to 20 MB / 750k lines).** Above the live-preview threshold, oh-my-md automatically opens files in lightweight source mode so navigation and typing remain fast (around **~2 ms**) without memory spikes.
- **Progressive rich-block rendering.** Heavy widgets such as Shiki code highlighting, KaTeX math, and Mermaid diagrams load asynchronously so initial file open stays responsive.
- **Streaming saves.** Hashing and guarded writes stream over the document without stalling the UI thread on routine saves.

## Practical tips for multi-megabyte files

1. **Toggle to source mode (`⌘E` / `Ctrl+E`)** when doing bulk find-and-replace or scanning huge logs.
2. **Use the document outline** to jump straight to headings instead of scrolling across thousands of lines.
3. **Keep images as external relative paths** rather than embedding multi-megabyte base64 data URIs directly inside `.md` files—when you need a single shareable file, use [Export to HTML](/docs/export-markdown-pdf-html) to inline local images only in the exported copy.

## Related pages

- [Export Markdown to PDF, HTML & PNG](/docs/export-markdown-pdf-html)
- [oh-my-md vs Obsidian](/alternatives/obsidian)
- [Download oh-my-md](/download)
