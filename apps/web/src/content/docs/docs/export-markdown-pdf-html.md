---
title: Export Markdown to PDF, HTML & PNG
description: How to export Markdown files from oh-my-md to self-contained HTML, paginated native PDF, and 1x/2x/3x PNG identically across macOS, Windows, and Linux.
---

One common frustration with cross-platform Markdown editors is that PDF export works differently on every operating system—or requires installing separate command-line toolchains just to share a formatted draft.

oh-my-md enforces a strict export invariant: **HTML, paginated native PDF, and PNG ship out of the box on macOS, Windows, and Linux**, matching the live preview 1:1.

## Supported export formats

| Format | Best for | Key details |
| --- | --- | --- |
| **HTML** | Sharing via email, Slack, or archival | Single self-contained `.html` file with styles and inlined local images |
| **PDF** | Printing, reviews, formal handoffs | Paginated native PDF with configurable page size, margins, headers, and page numbers |
| **PNG** | Slides, social posts, chat previews | Crisp `1x`, `2x`, or `3x` raster exports with full syntax highlighting, math, and diagrams |

## Try HTML export in your browser

If you just need to convert a quick Markdown snippet into a clean `<body>` fragment or standalone `.html` file without installing anything, open the free [online Markdown to HTML Converter](/tools/markdown-to-html). It runs 100% locally in your browser using the same rendering engine.

## What is included in every export

- CommonMark & GFM typography, tables, and task lists
- Shiki syntax-highlighted fenced code blocks
- KaTeX inline and block math formulas
- Mermaid diagrams
- Highlights (`==text==`), underline (`<u>text</u>`), and footnotes
- Your active theme colors (including any [Custom CSS Themes](/docs/custom-themes) tokens)

## Tips for cleaner PDFs

- **Preview tables before printing:** Very wide tables benefit from landscape orientation or narrower column copy.
- **Avoid hard-coded giant widths on images** so they scale cleanly within your chosen page margins.
- **Need DOCX, EPUB, or LaTeX?** oh-my-md focuses on HTML, PDF, and PNG; for Pandoc-driven publishing pipelines, you can run Pandoc directly against your clean `.md` source files.

## Related pages

- [Online Markdown to HTML Converter](/tools/markdown-to-html)
- [Custom CSS Themes](/docs/custom-themes)
- [Download oh-my-md](/download)
