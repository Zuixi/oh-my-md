# Engine Domain

> **Parent:** [`../../AGENTS.md`](../../AGENTS.md)
> **Scope:** Markdown parsing, CodeMirror live-preview state, decorations, block widgets, HTML export, and engine tests (`packages/engine/**`). Framework-independent (no React/Tauri), browser-DOM-aware.

## Subdomain Guides (Proximity Scoped)

Read the applicable subdomain guides for source changes and the tests exercising them; `test/**` does not inherit guides under `src/**`. Table work spans parsing, formatting, and widgets: read the tables guide as well as each file's ancestor guides.

| Subdirectory | Guide | Covers |
| --- | --- | --- |
| `src/decorations/**` | [`src/decorations/AGENTS.md`](./src/decorations/AGENTS.md) | `StateField` progressive/windowed build, `atomicRanges`, Route A folding, `BlockWidget` 5 contracts |
| `src/format/**` | [`src/format/AGENTS.md`](./src/format/AGENTS.md) | `Prec.highest` Enter/Tab/Backspace chain, `blockPrefixOf`, `autoPair`, shortcut derivation |
| `src/tables/**` | [`src/tables/AGENTS.md`](./src/tables/AGENTS.md) | Three-state table model (rendered / in-cell / source), Lezer-range edits, right-click context menu, `parseCell` |
| `src/parse/**` | [`src/parse/AGENTS.md`](./src/parse/AGENTS.md) | Lezer extensions, `chars.ts`, `isEscaped`/`skipInlineCode`, `inVerbatim`, no full-tree parses |

## Local Structure

```text
packages/engine/
├── src/
│   ├── index.ts                 # Public barrel: editorExtensions, collectOutline, exportHtml, shortcuts, nav/table APIs
│   ├── documentIndex/           # Worker-safe whole-doc incremental index (headings, refs, anchors, footnotes, stats)
│   ├── outline.ts · stats.ts    # Read-only heading outline and word/character counts (rope-aware)
│   ├── docText.ts               # Streamed-chunk → CM Text assembly (LARGE-tier open ingest)
│   ├── safeModeRendering.ts · performancePolicy.ts · performancePolicyDiagnostics.ts
│   ├── links.ts · footnotesNav.ts · fenceInfo.ts
│   ├── lists/ordered.ts         # Ordered-list display labels and reversible normalization StateField
│   ├── modes/livePreview.ts     # Live/source compartment, Mod-e keymap, toggleShortcutLabels
│   ├── navigation/              # caretClamp.ts (lineContentStart clamp) + blockEntry.ts (ArrowUp/Down into blocks)
│   ├── parse/                   # Lezer Markdown + dialect extensions + complexTable.ts (see src/parse/AGENTS.md)
│   ├── semantic/                # imageLayout, linkParts, imageParts/imageParagraph, htmlImg (parseSafeHtmlImgTag/Block), escapeParts, hardBreakParts, referenceIndexExtension
│   ├── decorations/             # StateField live preview + widgets (see src/decorations/AGENTS.md)
│   │   ├── specIndex.ts         # O(n) spec algebra: fast change mapping, partition, dedup, merge
│   │   └── ranges.ts            # Closed-interval algebra: merge/subtract/intersect/specKept
│   ├── format/                  # Editing commands + keymaps (see src/format/AGENTS.md)
│   ├── tables/                  # Lezer-range table model + edits (see src/tables/AGENTS.md)
│   ├── paste/                   # Semantic clipboard importer (prepareSmartPaste, planSmartPaste, serializeComplexTable, blockBoundaries)
│   ├── export/                  # html.ts (document walkers + document assembly), tableHtml.ts, primitives.ts (escaping + link/image emitters), sanitize.ts (export URL gate), richRenderers.ts, exportDoc.ts (structure-only detached parse + fail-fast concurrency limiter), katexAssets.ts, readyScript.ts, styles.ts, printSetup.ts, printContract.json, printRules.css, shikiExport.ts
│   ├── math/                    # service.ts (CM6-free KaTeX render, lazy CSS loader, deferred height capture), htmlCache.ts (shared 512/8 MiB LRU), popupEditor.ts (inner CM6 popup + lazy stex Compartment)
│   ├── shared/                  # renderScheduler.ts (microtask-batched priority/coalescing/abort queue + ScrollerVisibilityTracker shared by Mermaid & Shiki)
│   ├── mermaid/                 # renderer.ts (facade + fontFamily:"inherit" init + persistent cache), scratchHost.ts (typography-matched left:0 inert off-screen scratch host), keywordCompat.ts (parse-failure reserved-keyword identifier disambiguation), scheduler.ts (re-export of shared/renderScheduler.ts), cache.ts (SVG LRU + dimension table + version pin + host adapter), svgSafety.ts (structural DOM SVG trust validator), sha256.ts (sync SHA-256), theme.ts (shared data-theme observer), palette.ts (WCAG light/dark base theme + opaque .labelBkg + self-contained foreignObject wrap/overflow themeCSS), svgSize.ts (intrinsic viewBox normalization)
│   ├── shiki/ · highlight/      # service.ts (shared codeHtmlCache + idle-reclaiming off-thread shiki.worker.ts with in-process fallback), workerCore.ts (single lazy HighlighterCore + single-flight grammar loads), workerClient.ts, languages.ts (null-prototype ES2020-safe resolver) + code syntax highlighting
│   └── cache/boundedLru.ts      # Bounded LRU cache
└── test/                        # Vitest suite + fixtures/
```

## Public Surface & Domain Rules

1. **Expose host APIs only through `src/index.ts` (and `@omd/engine/document-index` for Workers):** Desktop code must consume `editorExtensions(options)` and exported pure helpers (`collectOutline`, `createDocumentIndexEngine`, `exportHtml`, `exportRichHtml`, `DEFAULT_PRINT_SETUP`, `renderPrintCss`, `sanitizePrintSetup`, `prepareSmartPaste`, `planSmartPaste`, `preparePlainTextFallback`, `normalizeBlockPaste`, semantic accessors/reference contexts, link/footnote nav, table range edits, ordered-list normalization commands) — never reach into internal engine submodules or re-parse Markdown. Worker entry points import from `@omd/engine/document-index` so `@codemirror/view` and nested code-language grammars stay out of the worker bundle.
2. **Pure command helpers:** Table edit helpers return range changes and formatting specs return `TransactionSpec | null`. Ordered-list accept/reject helpers return discriminated results: check `kind` before consuming `.transaction`; `stale` has no transaction. These helpers never dispatch.
3. **Host-injected capabilities:** Resolve image URLs via `EngineOptions.resolveImageSrc` (hot-swappable in place via `setImageResolver(view, resolveImageSrc)`) and localized fallback strings via `EngineOptions.imageBrokenLabel`, `EngineOptions.mermaidLabels`, and `EngineOptions.tableLabels` (never import desktop i18n or Tauri APIs).
4. **No stock completion/pairing:** Only the `:`-only `emojiCompletion` and `format/autoPair.ts` are permitted; never enable stock `closeBrackets`, `indentOnInput`, or generic `autocompletion`.
5. **Module boundaries:** Apply the root size policy. Keep parsing in `parse/`, projection in `decorations/`, and editing plans in `format/`/`tables/`; put new responsibilities in cohesive modules rather than growing the widget or block dispatchers.
6. **One export URL gate (`export/primitives.ts`, `export/sanitize.ts`):** Every export path — top-level `Link`/`Autolink`/`Image`, GFM cells, and Complex Tables — writes `href`/`src` only through `anchorHtml`/`imageHtml`, which delegate to `sanitize.ts` and then `paste/urlPolicy.ts::normalizePasteUrl`. Never emit a link or image tag by hand: a renderer that formats `href` itself re-opens the table-cell scheme bypass. Rich image sources are validated before the host resolver runs.

## Ordered-List Normalization Invariants (`lists/ordered.ts`)

1. Mount `orderedNormalizationState` directly in `editorExtensions()`, never inside `livePreviewCompartment`, so pending notices and post-reject suppression survive Source/Live toggles.
2. Classify batches via `normalizationTrigger(hasUserDocChange, treeLength, docLength)`: passes while `treeLength < docLength` merge into one `preview-entry` notice (keeping first `original` and latest `normalized`); complete-tree passes after a user edit are `user-followup` and only refresh already-pending markers.
3. `rejectOrderedListNormalization` restores unedited markers, suppresses further rewrites for that `EditorState` session, and keeps consecutive preview numbers via `widget:ordered-mark`. Compare notices by `.id`, not object reference.

## Semantic Projection & Smart Paste Invariants

1. **One semantic reader per syntax family (`src/semantic/`, `parse/cell.ts`):** `imageLayout` (`ImageParts`, `splitImageLabel`, `formatImageModifiers`), `linkParts`, `imageParts`/`imageParagraph`, `parseSafeHtmlImgTag`/`parseSafeHtmlImageBlock` (`semantic/htmlImg.ts`, closed attribute/style/wrapper/URL/size whitelist with zero `innerHTML`), `escapeParts`/`hardBreakParts`, `headingPlainText` (via `visibleInlineText`), and `parseCell` are the sole owners of Link/Autolink, Image, safe HTML `<img ...>` / `<p|div|center>` image blocks, Escape/HardBreak, heading plain text (outline, anchor lookup, export heading IDs), and table-cell inline semantics. Both preview (`imageElement`) and export (`imageHtml`) consume `ImageParts` whole. `referenceIndexExtension` is mounted at top level in `editorExtensions()` (incremental over changed/newly covered blocks; never scans the full document or calls `ensureSyntaxTree`). `widgets/tableCell.ts` is the sole preview cell DOM projection; reference-, image-resolver-, and `imageAlignDefault`-dependent widgets/lines (`Image`, `HtmlImageBlock`, `omd-image-line--*`, `Table`, `ComplexTable`) invalidate via `build.ts::semanticProjections` and widget `eq`/`updateDOM`.
2. **One-parse validated Smart Paste (`src/paste/`):** `normalizeHtml.ts` (iterative DOM walk bounded by `MAX_PASTE_DOM_DEPTH`/`MAX_PASTE_DOM_NODES`), `urlPolicy.ts::normalizePasteUrl`, `triggerPolicy.ts::escapePasteText`, `serialize.ts`, `validate.ts::validatePasteCandidate`, and `smartPaste.ts::planSmartPaste` each have a single owner. Candidate validation performs at most one synthetic parse on `prefix + candidate + suffix` from the already-covered syntax tree; rejected or over-limit candidates degrade directly to whole-fragment strict literal.
3. **Closed Complex Table HTMLBlock (`parse/complexTable.ts`, `paste/serializeComplexTable.ts`, `decorations/widgets/complexTable.ts`):** Spanned/multi-block tables at top-level `Document`/`Paragraph` serialize to canonical CommonMark Type 6 `<table>...</table>` `HTMLBlock` (`boundary.end === "htmlBlock"`, no blank lines inside); inside lists/blockquotes they downgrade to GFM/plain text (`unsupportedTable`). `parseComplexTableBlock` is the closed-whitelist validator (2D occupancy grid, `normalizePasteUrl`, zero `innerHTML`) shared by `ComplexTableWidget` (`HTMLBlock` in `SELECTION_BLOCKS`) and `exportHtml`/`exportRichHtml`; non-conforming `HTMLBlock`s stay raw source in preview and escaped text in export.

## Testing

```sh
pnpm test:engine
pnpm test:desktop
pnpm --filter @omd/engine bench
pnpm --filter @omd/engine perf:gate   # blocking PERF-01/PERF-03 budget gate (own config, one worker)
```

- Use `test/helpers.ts::makeState` when a test requires a complete syntax tree (`ensureSyntaxTree`). Production code must **never** force full-document parsing (`apps/desktop/test/crossLayerNoFullTree.test.ts`).
- Use `drainPendingLiveBuild(view)` in tests that need all progressive decorations built synchronously.
- Every new widget type must have a real `EditorView` smoke test in `test/view.test.ts` asserting `EditorView.exceptionSink` stays empty.
- For decoration changes, compare incremental updates with a fresh rebuild and cover collapsed, partial, and fully covering selections. Async widgets need explicit completion/degradation assertions, not incidental microtask timing.
- Mock `mermaid` for happy-dom SVG success cases; keep the real library for invalid-syntax fallback tests.
