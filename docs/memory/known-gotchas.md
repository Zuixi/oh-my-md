# Known Gotchas — Index

> **How to use this file.** Before non-trivial work in a domain, read the matching,
> targeted domain file end to end: engine →
> [`gotchas-engine.md`](./gotchas-engine.md), desktop → [`gotchas-desktop.md`](./gotchas-desktop.md),
> Rust/IPC → [`gotchas-rust.md`](./gotchas-rust.md). Come back here to find a trap by symptom.
> A new trap gets a full entry in the domain file plus one index line; delete entries that
> stop being true. Tooling/process notes live inline below.

## Engine — rendering, parsing, widgets ([full file](./gotchas-engine.md))

- **Decoration ranges can invalidate the whole preview** — replaces must not overlap; a block widget suppresses its subtree's decorations and any enclosed outer decorations.
- **Editing state depends on selection, not only document text** — Route A: decorative marks fold unconditionally; link/image/math/footnote reveal via node-level `cursorInside`; `blockSelected` is inclusive and a fully-covering selection keeps the widget.
- **Engine is React-free, not DOM-free** — happy-dom misses DOM APIs and the widget error boundary can mask a broken render as a passing test.
- **Block decorations are illegal in ViewPlugins** — `block: true` decorations must come from a StateField; spec-only tests stay green while the app crashes, so every widget needs a `view.test.ts` smoke.
- **Unclosed fences run to document end** — decide "unterminated" by counting CodeMark children; never treat `lineAt(node.to)` as the closing fence.
- **atomicRanges: three rules** — no `mark:`/`line:` tags, no `widget:block:*`, no line-start or cross-line atoms.
- **Selection is visual, the caret is editing** — a non-empty selection reveals nothing; mid-drag reveal relayouts shift `posAtCoords`.
- **Rendered widget text is not a CodeMirror selection** — native code/table drags can copy an old caret; map gestures to source offsets and tint covered blocks behind their glyphs.
- **Tests may need to force the syntax tree** — use `makeState`; for large docs mount a temp view + `forceParsing`; compare incremental against `buildLiveDecorations` on the same state.
- **Block widget geometry can desync CM's heightmap** — async widgets need a sync placeholder plus a field refresh; no vertical margins on block DOM; identity before `eq()`; opaque replaces quantize `posAtCoords`.
- **Block widgets must declare `estimatedHeight`** — CM estimates unknown-height blocks at one line, over-drawing the viewport on scroll (table-doc jank); estimates live in `widgetHeights.ts` with a test + bench guard.
- **Incremental spec mapping must mirror `RangeSet.map`'s collapse rule** — a collapsed `mark:`/`replace:` spec must be dropped, or `deco.size !== specs.length` forever and the next rebuild throws; only `line:` decorations survive zero length.
- **The document end needs an inclusive dirty boundary** — `expandRange`'s half-open `endLine.to + 1` is clamped to `doc.length`, so without `ranges.ts::docEndOwned` a zero-length spec at the very end (a collapsed closing fence whose lines were deleted) never enters a removal range and survives every rebuild.
- **A blank-line edit must not widen the rebuild to the whole document** — `expandRange` resolves a gap position to the `Document` node, so climbing "to the enclosing block" rebuilt every spec on every keystroke (66–81 ms on 4 800 paragraphs); skip root widening, the line range already covers a gap.
- **Per-keystroke spec bookkeeping must stay O(n)** — `decorations/specIndex.ts` (prefix/suffix fast map, cursor partition, binary-search dedup, two-pointer merge) plus a dirty-envelope bound on `RangeSet.update`'s filter; keying/sorting all 57 000 specs per keystroke is the ~10x regression `perfGate.test.ts` blocks.
- **Windowing is scale-based, not always-on** — `WINDOWED_PERFORMANCE_POLICY` (above 2 000 lines or 100 KiB) shrinks the build window to ±32 768 chars; `SAFE_PERFORMANCE_POLICY` keeps the legacy 262 144 / 32 768 radii plus the block budget. Never read the legacy constants when a per-view policy exists.
- **Decoration rebuilds must preserve equivalent widget identity** — CM's heightmap treats a Decoration identity change as height-relevant and resets measured heights to the estimate (scroll rollback/thumb drift); `build.ts` reuses `eq`-equal dropped specs, guarded by `specIdentity.test.ts`.
- **Structure and appearance live in different packages** — a green engine test does not prove the desktop looks right.
- **Ordered-list preview numbers are written back to the source** — the rewrite must stay revertible; never gate reversibility on a "first pass" flag; merge rules per batch kind.
- **Underscore emphasis next to CJK is not CommonMark** — `parse/cjkUnderscore.ts` exists for a reason; do not remove it to "simplify".
- **Horizontal rules are block widgets when unselected** — keep `HorizontalRule` in `SELECTION_BLOCKS`.
- **Table cells are a single-line Markdown mini-document** — only `parse/cell.ts` parses cells; never a second inline parser; Live Preview uses the three-state model (rendered / in-cell `TableEditSession` via `tableCellEdit.ts` / context-menu `View source`), with zero floating toolbars or hover `</>` chrome on GFM tables, and cell clicks open a cell session rather than flipping to raw source.
- **Table edits are Lezer-range-based, validated at dispatch** — no whole-table serialize/parse revival; context-menu targets pass `applyTableToolAt`'s live-doc `(from, source)` check in `tables/tools.ts`; real-`EditorView` tests are mandatory.
- **A focused table must skip its subtree** — after emitting `line:omd-table-src*` the `Table` branch must `return true`, or `inlineRules` folds `**` inside cells and source mode renders "half a preview".
- **Table Tab must not fall through to indentation when the tree is unresolved** — 树未覆盖光标时 `tableAt` 返回 null，放行 Tab 会让 `indentMore` 把空白写进表格行首；按行首形状吞键，Enter 不套这条兜底。
- **Table Enter moves down or exits on the final row; only final-cell Tab appends** — `Enter` moves to the same column in the next row and reuses `exitTableSpec` on the final row (never adding endless rows); only `Tab` on the final cell appends a new row focusing column 0.
- **Table keymap only sees non-composing keydown** — CM6 calls `ignoreDuringComposition` before the keymap; do not add a second `isComposing` guard (it drops the IME candidate confirm on Windows).
- **CM widget reuse keeps the NEW instance with the OLD DOM** — pass-1 `updateDOM` gets the old widget as its third argument; resolve DOM ownership through a WeakMap (wrap + block body), never `this` or a captured position.
- **Fenced code splits by state, not location** — rendered language blocks are widgets inside quotes too; language-less rendered stays line styles; the editing state always uses the opening-line chrome.
- **A line-start regex cannot see the real block prefix** — `>x`, `  > x`, `- > x`, `> - [x]` need the tree-driven `blockPrefixOf`; remove a mark plus exactly one space.
- **List editing columns, container transitions, and deletion are engine-owned structure** — `listFrameAt`/`itemMarkAt`/`listContentColumn` over line regexes; same-line `ListItem`s, adjacent ordered↔bullet containers, new ordered children reset to `1`, innermost non-task owner, 4-column tab stops, 1–4 padding with a one-column fallback, 9-digit ordered cap, single-cursor fail-closed. Empty top-level list Backspace must beat lang-markdown's marker-to-indent behavior or replacing `2. ` with `- ` silently nests; a no-op list Tab must still consume native focus navigation.
- **List depth is one stable class + `--omd-list-depth`, not `omd-li-N`** — unbounded `BlockEmbed.listDepth`; `applyBlockEmbed` must re-sync (and clear first) on every successful `updateDOM`; widget padding shorthands silently zeroed the offset, so desktop re-declares left padding after them and adds it exactly once.
- **Resolve a fence's parent from the line END** — `line.from` lands on `QuoteMark`/`QuoteIndent` and the parent walk never reaches `FencedCode`/`ListItem`.
- **Fence tokens must resolve on both highlight paths** — a Shiki-only token loses its highlight when the caret enters the block; the alias-parity test guards the gap list.
- **`markdown()` bundles its own `Prec.high` Enter/Backspace keymap** — engine structural Enter and empty top-level list Backspace commands need `Prec.highest`; assert ownership signatures (exit-one-level, caret placement, no marker-to-indent conversion), not outcomes both implementations share.
- **A continuation command must set an explicit selection** — inserting at a collapsed caret leaves the caret on the previous line (`assoc = -1`).
- **Line block prefixes are structural** — clamp clicks/Home/↑↓ to the content start; never make line-start marks atomic; prefix = mark + exactly one space.
- **There is no indentation service inside a fence** — `getIndentation` is always null there; `{`-style auto-indent is the engine's job.
- **`alive` is instance-scoped, CM's `destroy` is tile-scoped** — a re-tiled widget gets a second `toDOM` on the same instance and may receive the old tile's `destroy` afterwards; `toDOM` must reactivate and `destroy` must only retire the current DOM.
- **Async widgets need an observable degrade marker** — a silent `catch {}` / early return turned "render never landed" into an invisible placeholder; emit `data-omd-highlight` / `data-omd-render` and assert it in e2e.
- **Block tiles are rebuilt during mount settling** — the selection-adjacent rebuild can intersect a widget's replace range, so the same instance gets `destroy` + a second `toDOM`; this is by design, and both "skip the measure rebuild" and "keep equivalent specs" were measured not to change it.
- **Narrowing the selection rebuild ranges is a measured no-op** — the mount-time rebuild comes from CM's `DocTile.sync` reacting to the caret line's own decoration change, not from the block being in the dirty range.
- **Block widgets leak on repeated mount/unmount** — flipping the caret in and out of a table/fence rebuilds the DOM each time and the heap keeps growing even after forced GC (2000 flips ≈ +1.8GB, not released by `view.destroy()`); engine-side state and the block registry are provably bounded, so the retention is elsewhere.
- **Async widgets can outlive their original DOM** — check `isConnected` after awaits; `eq` compares `src`+`embed` (plus `lang`/cells/resolver when they feed rendering).
- **Lezer has runtime-only internals missing from the typings** — cast with a comment; `tsc --noEmit` catches what vitest silently accepts.
- **Desktop `defaultKeymap` is registered before engine keymaps** — `Prec.high` beats it, but every structural Enter and list Tab/Shift-Tab needs `Prec.highest` to beat `markdown()`'s bundled `Prec.high` Enter; list Tab must return true even when no rewrite applies, or the browser moves focus; arrow/caret-clamp bindings stay at `Prec.high`.
- **Parser character codes are named, not magic** — use `parse/chars.ts` constants.
- **Doc-start `---` is front matter, not a thematic rule** — unclosed front matter swallows to EOF.
- **`syntaxTree().length` is not contiguous parse coverage** — lazy nested languages can leave fragment holes; commands without local semantic proof must gate on `syntaxTreeAvailable`. Inline toggles use a resolved local container/node plus a revocable repeat plan, so an unrelated earlier hole cannot break consecutive shortcuts. Toggles remain semantic, all-or-nothing, one transaction, and one isolated undo step; never append raw marker pairs.
- **Bold/italic stacking is semantic, not raw delimiter append** — a delimiter-merge guard must still allow the missing opposite emphasis around a proved whole node (`**text**` + italic → `***text***`); same-kind presses toggle off and never create `****text****`.
- **Inline formatting composition must respect node ownership** — underline markers are asymmetric (`<u>` / `</u>`), and formatting added around `InlineCode` must wrap the whole resolved node rather than enter its literal content.
- **Wrap commands must keep the caret inside** — a collapsed caret at a word or paragraph end needs an explicit post-wrap selection before the closing marker/fence. Right-biased mapping puts it after the closing insertion, so the next shortcut stacks another wrapper instead of toggling it off.
- **The complete-tree trap** — production code must never `forceParsing`/`ensureSyntaxTree` to `doc.length` (`crossLayerNoFullTree.test.ts` guards it).
- **Decorations are seeded and windowed** — never assume a decoration exists outside the viewport window; `drainPendingLiveBuild` is test-only.
- **Multi-line link constructs leave a dangling empty preview row** — cosmetic, accepted.
- **Link/Image/cell semantics are one shared projection** — `semantic/{link,image,inlineText}.ts` is the only node interpretation; Preview, sync export, rich export, and `parseCell` must consume it, never re-derive a destination/alt from `getChild("URL")`.
- **Reference definitions are one incremental index** — `referenceIndexExtension` sits outside the live/source compartment; never rescan the document per new `Tree`, and never call `snapshotReferenceContext` from an update path.
- **Current-state slice, stable resolver** — reuse the resolver while definitions are unchanged, but rebuild `sliceString` from the state at hand; a cached context silently reads stale label/alt text.
- **Escape/HardBreak fold only the marker** — `\` and the line-end space run fold; the escaped character and the newline never do, and `replace:HardBreakMark` is explicitly non-atomic (Rule 4).
- **Raw table-cell source stays raw; GFM pipe shielding is a separate pass** — `parseCell(..., { pipeEscapes: "gfm-table" })` strips exactly one shielding backslash per odd run (inline code included); never `replace(/\\\|/g, "|")` a whole cell again.
- **Reference-dependent widgets invalidate by resolver identity** — `TableWidget.eq` + `build.ts::semanticProjections` rebuild already-built specs; whole-document reference definitions discovered off-thread by `DocumentIndex` flow back into `referenceIndexField` via `setExternalReferences` (preserving resolver identity when unchanged).
- **Never drive whole-document UI from CodeMirror's partial `syntaxTree`** — `LanguageState.init` parses only 3,000 chars synchronously and `ParseWorker` stops at `viewport.to + 100,000`; whole-document projections (outline, anchor/footnote nav, full reference definitions, stats) belong to the off-thread `DocumentIndex` (`@omd/engine/document-index` + `documentIndex.worker.ts`) keyed by `(tabId, documentId, version)`. Never fall back to synchronous full-document parsing on the UI thread: before the first Worker snapshot lands on a huge document, the outline/stats stay briefly empty (an intentional tradeoff for zero main-thread stalls and zero truncated-cache poisoning), and `setExternalReferences` validates `docLength` and maps offsets through `tr.changes`.
- **`Text.append` continues the last line** — batched assembly needs an empty junction line (`docText.ts`).
- **Pasted blocks normalize their own boundaries** — blank line before/after + opaque-end newline in `paste/blockBoundaries.ts`; never "fix" paste rendering with a decoration-layer boundary exception.
- **Rich paste inside verbatim syntax must preserve `text/plain`** — the desktop controller checks code/math/front matter before conversion; never run semantic HTML import inside literal syntax.
- **Pasted assets stay pending until Markdown dispatch** — Rust owns exact batch paths; stale targets discard, successful dispatch commits, and an ambiguous commit acknowledgement must never delete files already referenced by the document.
- **Complex Table `HTMLBlock` is a closed Type 6 contract, never general HTML** — serialized `<table>...</table>` must contain zero blank lines and end with `\n\n` (`boundary.end: "htmlBlock"`), downgrade inside lists/blockquotes, and pass `parseComplexTableBlock` (2D grid + `normalizePasteUrl`) before `ComplexTableWidget` or HTML export will render it; keep `HTMLBlock` in `SELECTION_BLOCKS`.
- **Code-line Enter needs an exit branch** — on the final blank content line immediately before the closing fence, move after the fence instead of inserting blank lines inside forever.
- **Paired `{}` needs its own Enter branch** — auto-pair and code-line continuation are separate handlers; `{|}` + Enter must align the existing `}`, not push it onto the indented inner line.
- **Code render→source transitions anchor the clicked row** — rendered and editing line heights can differ across fonts/WebKit; compensate in `requestMeasure`, not with fixed heights.
- **Auto pair: type-over before insertion** — checking insertion first turns a hand-typed `*bold*` closer into `*bold**`; the adapter's order is the contract.
- **Auto pair: a `Prec.high` Backspace binding must `return false` when it does not apply** — otherwise it steals `skipAtomic`'s whole-atom delete at folded marker boundaries.
- **Auto pair: line-start `*` and `$` are block structure** — the paired `* *` becomes a list item and `$$` becomes a MathBlock that swallows to EOF; rule 2b suppresses exactly those two, never `` ` ``/`_`.
- **`EditorView.inputHandler` returning `true` is `preventDefault`** — the facet already holds `lang-html`'s `autoCloseTags` at index 0, and `from`/`to` cover only the main range; intercept with `changeByRange` over every range or multi-cursor input is dropped.
- **`resolveInner` lies when the tree is not parsed to the caret** — marker gating must fail safe with `syntaxTreeAvailable` (suppress when unknown), never guess an ancestor.
- **`coordsAtPos` throws inside `ViewPlugin.update`** — layout reads are illegal during an update; position overlays in `requestMeasure` (read coords / write DOM separately) or the toolbar silently never appears while happy-dom tests stay green.
- **Empty `text/plain` is not an empty clipboard** — image-only HTML must take the structured path; `plainText === ""` is not `document.blocks.length === 0`.
- **Front-matter stats must mirror the parser's line rule** — `\n---` prefix matching miscounts `----`, `---text`, and unclosed blocks.
- **Fence language tokens keep the author's case** — compare `toLowerCase()` for `mermaid`, or preview and export disagree.
- **Engine and desktop tsconfigs disagree about dead code** — the engine has no `noUnusedLocals`/`noUnusedParameters` but the desktop build type-checks engine sources; a dead engine parameter passes `pnpm test:engine` and fails `pnpm build:web`.
- **Empty bullet items under paragraphs and single-dash Setext underlines** — CommonMark keeps `para\n- ` inside the paragraph and turns `para\n-` into `SetextHeading2`; `parse/emptyBulletItem.ts` (`endLeaf` on `[-+*]` + mandatory horizontal space), `semantic/heading.ts` (`MIN_SETEXT_UNDERLINE_CHARS = 2` across preview, outline, format, and export — never replace `DefaultLeafBlocks.SetextHeading` in Lezer), and skipping `DECO_REPLACE_BLOCK` when selection overlaps a Setext underline line (`SetextHeading1/2` in `SELECTION_BLOCKS`) prevent H2 hijacking, `0px` carets, and `inlineDOMNearPos` cursor jumps onto line 1.
- **Vite `?inline` on CSS rewrites font URLs before JS sees them** — `katex.min.css?inline` ran Vite's CSS asset pipeline, rewriting `url(fonts/...)` into `url(/assets/<hash>.woff2)` so `katexAssets.ts` missed every rewrite and exported HTML hit `file://` 404s / `font-src data:` CSP errors while Vitest's `readFileSync` mock stayed green. Load raw CSS with `?raw`, collapse each `@font-face` to one inlined woff2 `data:` URL, and reject any non-`data:` `url(...)` with a non-backtracking lookahead (`/url\(\s*(?!(?:['"]?\s*data:))/i`).
- **Mermaid 11 hardcodes `fade(edgeLabelBackground, 0.5)` on `.labelBkg`** — passing an opaque `themeVariables.edgeLabelBackground` still produces translucent edge-label boxes; use `theme: "base"` with `themeCSS` overriding `.labelBkg` and `.edgeLabel rect` to alpha 1.0, and normalize Mermaid's `width="100%"` / inline `max-width` via `mermaid/svgSize.ts`.
- **Never call `replaceWith()` on `WidgetType.toDOM()`'s root element** — detaches CodeMirror's `WidgetTile.dom`; wrap `<img>` inside `<span class="omd-image-wrap">` (`ImageWidget`) and swap children only.
- **Capturing `blur` and mid-drag remounts break block selection** — `blockDragController.ts` uses non-capturing window `blur` scoped per `EditorView`, and `codeSelection.ts` rebinds via `mountedBlockWidgets(view)` when a quoted `CodeWidget` remounts on the first selection dispatch.
- **`"input.type.compose"` bypasses `isolateHistory.of("before")`** — start a coalesced widget undo session (`MathBlockWidget`) with `"input.type"` + `isolateHistory("before")`, use `"input.type.compose"` only on follow-up edits, and pop via `undo(view)` on return to baseline.
- **Outer Markdown block resolution must not gate on `syntaxTreeAvailable` + `resolveInner`** — a lazy nested code-language fragment hole makes `syntaxTreeAvailable` false even when the outer `FencedCode` node is parsed; both `ranges.ts::expandRange` and `codeReveal.ts::fencedCodeAt` check `tree.length < pos` and walk outer Markdown nodes via `tree.resolve`.
- **Untrusted Markdown token lookups must be prototype-safe (and ES2020-compatible)** — never index plain `{}` objects with `&toString;` (`parse/entities.ts`) or ```` ```constructor ```` (`shiki/languages.ts`); use `ReadonlyMap` or `Object.create(null)` + `Object.prototype.hasOwnProperty.call` (desktop `tsconfig.json` targets ES2020, rejecting `Object.hasOwn`).
- **Never cache raw `data:` URIs in dimension caches or read layout synchronously after `innerHTML`** — `imageDimensionsCache` skips `data:` URIs and long keys (`MAX_IMAGE_CACHE_KEY_CHARS`), and `math/service.ts::scheduleMathHeightCapture` peeks first and defers DOM measurement to `view.requestMeasure({ read })`.
- **Never mount `@lezer/markdown`'s `GFM` bundle alongside `BareAutolink`, assume `node.getChild("URL")` is a link destination, or let `[docs]()` fall through to shortcut references** — `GFM` includes `@lezer/markdown`'s `Autolink`, which ignores `cx.hasOpenLink` and injects bare `URL` children inside `[https://...](https://...)` labels, causing `foldLink` to hide the visible text and `getChild("URL")` to pick the label as `href`; meanwhile `[docs]()` has `(` `)` `LinkMark`s past `label.to` with no `URL` child and must resolve to inline `href: ""` (`inlineTarget`), never `resolveReference`. Mount `[Table, TaskList, Strikethrough]` individually and resolve inline tails strictly at `>= label.to`.
- **Mermaid 11 Jison `INITIAL`-state reserved keywords collide with user actor/node/entity/class/state IDs** — `participant Par as ...` parses in `"ID"` state, while `Ar->>Par:` / `Note over Par:` lex in `INITIAL` where `/^(?:par\b)/i` matches ahead of `ACTOR` (likewise `end`, `par-1`, `opt`, and bare `end`/`style`/`class`/`state` IDs across `flowchart`/`erDiagram`/`classDiagram`/`stateDiagram`); `mermaid/keywordCompat.ts::renderMermaidWithCompat` runs untouched `mermaid.render` first and retries `disambiguateMermaidKeywords` only on throw, rethrowing `primaryError` on retry failure and preserving Markdown source.
- **Mermaid 11 HTML labels use strict `bbox.width === width` float equality, clobber scratch `font-family` unless top-level `fontFamily: "inherit"` is set, and re-wrap unbreakable tokens under host `word-wrap: break-word`** — under fractional DPI scaling, Blink's `float32` `getBoundingClientRect()` returns `200.00001525878906` or `199.97` for `max-width: 200px` `table-cell` boxes (#145); `patches/mermaid@11.17.2.patch` (`pnpm.patchedDependencies`) replaces `addHtmlSpan`'s `bbox.width === width` with `Number.isFinite(width) && (bbox.width >= width - 0.5 || bbox.scrollWidth > width + 0.5)` (never monkey-patching `Element.prototype.getBoundingClientRect`), `renderer.ts` passes top-level `fontFamily: "inherit"` so `#d<id>` does not clobber `scratchHost` (`left: 0; opacity: 0; inert`) with Trebuchet MS, `palette.ts::buildMermaidThemeCss` (`MERMAID_PALETTE_VERSION`) embeds `word-break: normal; overflow-wrap: normal;` and `foreignObject { overflow: visible; }` inside every SVG, and layout fixes bump `MERMAID_CACHE_SCHEMA_VERSION` / `MERMAID_PALETTE_VERSION` (never `MERMAID_RUNTIME_VERSION`).
- **Table cell `<input>` isolation, single-cell rendered paste guard, and Smart Paste `tableCell` hosts** — isolate active `.omd-table-cell-input` events by target identity in `TableWidget.ignoreEvent` (never an event-type whitelist, or `copy`/`cut` leaks to CM6's empty-selection linewise copy), route in-table Smart Paste through `serializePasteForTableCell` (`INLINE` boundary + host-table preservation in `validatePasteCandidate`), and guard single-cell rendered `input.paste`/`input.drop`/non-empty edits in `tableSelectionGuard` while excluding `input.format`/`input.image`/`input.complete`.

## Desktop — React host, CSS, IPC callers ([full file](./gotchas-desktop.md))
- **An unassigned no-op ref silently drops a side effect** — `expandToPathRef` was never wired; assign coordinator refs next to the other `*Ref.current = …` lines.
- **The live-view budget is enforced after every `ensureViews`** — eviction in `activateTab` alone lets new/open/restore tabs grow the live set.
- **A once-per-mount controller must survive StrictMode cleanup** — give it `reset()` (outline) like the materializer's.
- **The React shell must not subscribe to document text** — `DocumentStore` + `dirtyTabIds` reference identity are what keep typing from re-rendering the shell; a rebuilt (equal) array re-renders everything. See [gotchas-desktop](./gotchas-desktop.md).
- **`App(props: AppProps = {})` breaks `createElement` typing** — a defaulted parameter makes React infer `{}`, so harness callers fail in `tsconfig.test.json` while `src` type-checks.
- **Hot Exit rides the session shard, not the crash prompt** — quit writes `hotExitTabs` + `activeTabIndex`; restore claims those recovery keys so `confirmRestore` only sees real orphans.
- **High-DPI export must self-contain images/KaTeX and scale at capture** — `asset:` URLs and `prefers-color-scheme` do not survive offscreen renderers; never upscale 1x bitmaps. See [gotchas-desktop](./gotchas-desktop.md).

- **Right-click paste on macOS deletes extra lines** — dispatch from a saved `posAtCoords` position, and register the desktop paste handler before engine rich paste so HTML-bearing clipboards cannot bypass it.
- **Dispatching changes without a selection leaves the caret before the insert** — always set an explicit anchor; never `replaceSelection` on async paths.
- **Normalization banner accessibility** — `aria-disabled`, never native `disabled`; the live-region host mounts on the first frame.
- **Relative image source and filesystem path are different concerns** — `SessionPersistence` (`kind: "file"`) owns `assetToken` (returned atomically by `readDocument`/`readDocumentStreaming`/`saveDocument` and released via `revokeDocumentAssets`), `Editor.ts` & `exportImages.ts` pass raw Markdown `src` untouched via `${convertFileSrc(token, "omdasset")}?src=${formatOmdAssetQuery(src)}` (never pass `/` to `convertFileSrc`, which runs `encodeURIComponent` on the entire path; zero client-side path normalization), `connect-src` includes `omdasset:` for export `fetch`, and `resolveDocumentLink` resolves local `.md` and attachment links in Rust with native OS consent when outside current scope.
- **Modifier link clicks use capture-phase AST+DOM hit-testing, block unmodified `a.omd-link` navigation, and keep tooltips outside `view.contentDOM`** — `editorLinks.ts` intercepts `view.dom` capture-phase `mousedown` (`stopPropagation()` inside `.omd-block`), uses `.omd-link` inside widgets and Lezer `linkAt`/`footnoteAt` (`posAtCoords(..., false)` + glyph box check) in editor text (working identically in Live Preview and Source Mode), unconditionally `preventDefault()`s plain `a.omd-link` clicks, and tracks modifier hover via one module-level `hoveredHost` listener on `.editor-host`.
- **Image paste is a two-step consistency operation** — bytes are written before the Markdown reference is inserted; operations are serialized per view.
- **Window listeners can capture stale React state** — keep handlers behind refs.
- **Tab identity and document identity are different** — stable `EditorSession.id`, incrementing `documentId`; native export goes through each platform's offscreen WebView (WKWebView on macOS, WebView2 on Windows, WebKitGTK on Linux), never iframe print or `html-to-image`.
- **Dirty state needs a saved-content baseline** — compare text against the last saved snapshot; a one-way boolean breaks on undo.
- **Cross-layer constants must stay in sync (TS ↔ Rust)** — named constants on both sides plus the drift test.
- **Shortcut sources: menu, window, keymap, palette** — change a binding in one entry point; never `PredefinedMenuItem` for window actions.
- **Statusbar word count is debounced** — wait out 250 ms (or fake timers) before asserting.
- **CodeMirror `readOnly` is advisory** — every dispatch site guards `state.readOnly` itself.
- **Editing hot path owns zero O(doc) work** — no doc string on the update path; materialize on the trailing cadence.
- **Open-path scale policy has one entry point** — `resetTabDocument` and `ensureViews`; per-view `performancePolicy` facet is authoritative for every tab (never mutate process-global `setBlockRenderBudget` / `setSafeModeRendering`).
- **Path identity normalizes separators and `\\?\` prefixes — for Windows forms only** — use `samePath`/`pathWithinDir`/`baseName`; keep the raw form in tree keys (native `parentDir`), rebase canonicalized create/rename results (`plainPath` + `rebaseToDir`; reuse only an *exactly spelled* parent, else rebuild from the caller's dir — also fixes macOS/Linux symlinks), and never treat POSIX backslash as a separator or feed a normalized dir into `childrenByPath`/`expanded`.
- **`revealItemInDir` fails on forward-slash Windows paths** — `\\?\C:\…` + UI `/` separators → `//?/C:/…`, which the plugin cannot simplify and the Shell cannot parse; restore `\` at the call site.
- **Bounded waits on the save queue** — `awaitWithTimeout`; the save chain keeps running after a timeout.
- **A React `autoFocus` inside a `Dialog` steals the opener** — capture-at-effect then restores focus to an unmounted input; the dialog owns initial focus, and every focusable-selector clause needs `:not([tabindex="-1"])`.
- **Chromium applies `inert` at style resolution** — a synchronous `opener.focus()` right after clearing it can be dropped; retry once on the next frame.
- **`manualChunks` must match resolved ids** — `shiki/langs/*` resolves to `shiki/dist/langs/*`; a specifier-based pattern misses it and collapses every grammar into one 3.4 MB chunk. See [gotchas-desktop](./gotchas-desktop.md).
- **Stock `drawSelection` extends line ends to the content edge** — the vendored `tightSelection.ts` is the only selection layer; re-diff it on every `@codemirror/view` bump (guard test enforces).
- **`highlightActiveLine` paints nothing but is load-bearing** — focus mode needs the class; overrides need more classes than the base theme (it is injected later); `.omd-codeblock.cm-activeLine` must repaint.
- **`contentRect` is the border box** — `.cm-content` padding (16/24) breaks borrowed geometry formulas; `documentTop` excludes padding; `defaultLineHeight` is a default, not a row pitch.
- **Selection colors are driven by `--omd-selection-bg`** — CM's dark flag is never set; the token stays translucent on purpose.
- **Font family names must be quoted** — route through `cssFamily`; presets pass through unchanged.
- **`html[data-theme]` only restyles the webview** — native chrome needs `color-scheme` plus `set_window_theme`, applied pre-paint from Rust; the frontend must not push before settings load.
- **CM base-theme `&dark` variants never apply** — theme via CSS variables, never `EditorView.theme(..., {dark: true})`.
- **Opaque `background` shorthands erase the quote bar** — the bar is a gradient painted by `--omd-bq-image`; `.omd-code` / `.omd-code-header` use the `background` shorthand and must repaint it.
- **JS `listen()` defaults to Any — `emit_to` alone does not scope delivery** — targeted listeners pin `{ kind: "AnyLabel", label }` via `listenTarget()` (session-flush, menu, open-file); broadcast `emit` still reaches AnyLabel.
- **Non-`main` windows must never call `restoreDraft()`** — the mount-flow `windowScope.isMainWindow()` branch keeps a fresh editor window from hijacking the main window's recovery record.
- **File-tree rename moves a draft's recovery key** — content-only dedup can skip the new write; keep the old record until the new-key draft is durable, including when a directory rename retargets open tabs.
- **`localStorage` is shared across same-origin webviews** — `STORAGE_KEY_SESSION` is a last-writer-wins fallback only; the Rust per-window shard is the truth.
- **A piped-out E2E driver orphans Chromium process groups** — `pnpm test:e2e | head`, Ctrl-C or a kill ends Node before Playwright's teardown; the browser owns its own PGID and `chrome_crashpad_handler` sits in a third one, so only a run-tagged/temp-dir-matched reaper finds them. See [gotchas-desktop](./gotchas-desktop.md).
- **`display: none` (`hidden={true}`) zeroes `scrollDOM.scrollTop`** — capture outgoing `scrollTop` synchronously before hiding a tab and restore it in `useLayoutEffect` after clearing `hidden` (`editorRegistry.ts`, `useShellEffects.ts`).
- **Search match staleness binds to `SearchMatch.doc: Text` identity + `findRevisionRef`** — a per-state counter resets to `0` across tabs/reloads; `useFindReplace.ts` revalidates `match.doc === view.state.doc` and `findRevisionRef` instead of mounting `searchRevisionField` or `useDocVersion`.
- **Eviction above `MAX_DETACHED_STATE_CHARS` drops Undo history, not the rope or mode** — keeps `detachedDoc`, `liveMode`, caret, and `scrollTop` without retaining heavy `EditorState` history.
- **Unloaded `lazyFile` tabs never own a mounted view, and deferred revive never re-renders `App`** — Hot Exit must never reuse `firstTabId`'s scratch view for a lazy entry (or `activateTab` clears `activeViewId` permanently), and live-view consumers (`FindBarHost` `readOnly`, `ConflictSaveRegion` diff jump) subscribe via `registry.subscribeActiveView` / `getActiveView()` instead of reading render-time `activeView` props.
- **Lazy modals opened from `CommandPalette` must capture `openerRef`, `inert`, and `Escape` outside `<Suspense>`** — otherwise `CommandPalette` unmounts while the chunk suspends, leaving the new `Dialog` capturing `document.body` as its opener.
- **`overflow-wrap: anywhere` in auto-layout table cells splits ordinary words** — `anywhere` lowers min-content width so `table-layout: auto` shrinks columns below word width (e.g. `PostgreSQ/L`, `Elasticsear/ch` in #121); use `break-word` on `th`/`td`, keep `anywhere` only on `th a, td a`, add `word-break: keep-all` on `th`, and let `.omd-block-body { overflow-x: auto }` scroll genuinely wide tables. See [gotchas-desktop](./gotchas-desktop.md).
- **Unstyled CSS inputs fail silently** — a `level-N` class with no rule, a token in only one theme block, or an undefined `var(--omd-x, fallback)` renders without any error (#130: H5/H6 outline rows snapped back to the H1 inset); pass ordinal depth as one clamped custom property and let `test/themeTokens.test.ts` gate token parity/definitions. See [gotchas-desktop](./gotchas-desktop.md).
- **`HTMLDialogElement.close()` queues an async `"close"` event across `StrictMode` remounts, and `App` must derive `session` from `workspace` rather than `sessionRef`** — under `<StrictMode>`, cleanup's `dialog.close()` fires its queued `"close"` task after remount's `dialog.showModal()` (`dialog.open === true`), closing `MediaLightbox` unless `handleClose` ignores events while `dialog.open` is true; meanwhile updating `store.setWorkspace` outside React batching before `sessionRef.current` left `useMediaLightbox(session.id, session.documentId)` one render behind and dismissed the first lightbox click after opening a file. See [gotchas-desktop](./gotchas-desktop.md).
- **Windows `CF_HTML` wraps `text/html` in `<html><body><!--StartFragment-->`** — never anchor internal clipboard HTML detection with `^<div data-omd-markdown-copy="1">`; strip optional HTML/fragment envelopes in `isInternalMarkdownCopyHtml` so internal copies on Windows do not re-enter `SmartPaste`. See [gotchas-desktop](./gotchas-desktop.md).

## Rust & IPC wire contracts ([full file](./gotchas-rust.md))

- **Path parameters are not authorization** — check `auth_scope` before IO, never add a new raw-path IO command outside the interim API, and keep auxiliary sinks pinned to an existing grant.
- **Non-regular files must fail before a buffered read** — `/dev/zero`/FIFOs need `is_file()` after canonicalization.
- **A completed window-close flush round can poison the next quit** — clear the stale `flushed` flag when editor windows survive.
- **Diagnostics/export artifacts need their own path contract** — absolute, extension, symlink, atomic staging, `spawn_blocking`.
- **Snapshot stamp + write is one critical section** — otherwise concurrent snapshots clobber a restore point.
- **One readiness deadline per export host** — macOS's 5 s literal diverged from the shared 20 s constant.
- **Guarded save is double-compare + atomic replace, not strict CAS** — document the residual race, never "CAS".
- **Expected version binds to the resolved path** — a retargeted symlink is `PathChangedConflict`, never a silent identity switch.
- **Missing-file publish uses a same-filesystem hard link** — crash can leave a temp alias; directory-fsync failure is a durability warning, not an error.
- **macOS metadata and xattr expectations** — FinderInfo/user tags must copy on overwrite; quarantine and ACLs intentionally do not.
- **Watcher fingerprints are hints** — probe all open tabs; never trust event paths; the version probe is stat-first with a fingerprint cache.
- **serde enum-level `rename_all` does not rename variant fields** — put it on each struct variant; assert serialized JSON in Rust tests for every multi-word IPC field.
- **Folder search IPC is `SearchResponse` with UTF-16 offsets** — slice with UTF-16 code units in tests.
- **Tauri, `wry`, and Windows FFI crates must upgrade in lockstep** — `webview2-com`/`windows` `0.x` bumps are semver-major while `tauri` `2.x` bumps are minor; keep them single-version and JS↔Rust aligned (`dependencyGuards.test.ts`).
- **Tauri 2 sync commands run on the Rust main thread** — IO-bound commands must be `async` + `spawn_blocking`; menu mutation stays sync.
- **A debounced save cannot persist quit-time state** — Rust gates all three exit paths; register the ack round before emitting; ack even when persistence throws.
- **Rust `line_count` must match CM's DefaultSplit** — lone `\r` is a separator too (`count_line_separators`).
- **Tauri plugin commands are wire contracts** — prefer official JS bindings; never fire-and-forget a plugin invoke.
- **macOS font enumeration must use CoreText** — NSFontManager is main-thread-confined; the enumeration body runs under `spawn_blocking`.
- **Capability `windows` is label-matched with glob support** — a new window label not covered by any pattern (e.g. `editor-*`) fails every invoke at runtime while TS tests stay green.
- **Menu events carry no window identity** — route through the registry MRU (`menu.rs` `focused_label`); zero windows means the command is dropped.
- **FlushGate rounds are counting** — one global deadline over the target set; `ack` carries the calling window label and non-target acks are ignored; empty targets complete immediately.
- **Only editor windows may join window bookkeeping** — export render hosts (`omd-export-*`) have no IPC capability and no flush listener; classifying them as editor windows let `CloseRequested` `prevent_close()` a window whose flush could never be acked (2 s stall per export, plus a bogus `remove_session_shard`). Filter with `windows::is_editor_window_label` in flush targets, `ExitRequested`, menu routing, and focus/destroyed handlers.
- **A prevented close must be queued, not dropped** — `FlushGate` records mid-round window closes and app exits (`queue_window_close` / `queue_app_exit`) and every round's finish drains them; a restart stages `mark_restart_flushed` so its `ExitRequested` is not re-flushed and re-exited.
- **Restored window bounds are logical, not physical** — `outer_position`/`inner_size` report physical pixels while builder `position`/`inner_size` take logical ones; persisting the raw numbers doubled every window on 2x displays. `window_bounds.rs` records the unit (`logical`), migrates legacy shards, and clamps an offscreen placement back onto a connected monitor.
- **Filesystem authorization belongs to a window, not the process** — `auth_scope.rs` keys grants by window label and revokes on `Destroyed`; listing/search/quick-open/mutations require a workspace root grant, while version history accepts a workspace root **or** that window's grant on the single document it opened/saved.
- **Export documents are hash-pinned, never `'unsafe-inline'`** — the only allowed script is `EXPORT_READY_SCRIPT`, pinned by its SHA-256 in `export_host.rs` and in `EXPORT_NATIVE_CSP_META`; `crossLayerConstants.test.ts` recomputes the digest, so editing the script without updating both hosts fails the build.
- **Session shards drop on window close, survive app exit** — removal runs in the CloseRequested finisher under `SessionFileLock`; a crash may restore a window closed after its last flush (accepted).
- **A restart can outrun an async settings write** — settings persist fire-and-forget; a "restart to apply" path must await the latest save (`trackSettingsSave`) and treat a fallback-only write as failure, or the new process reads the old file and the toggle silently does nothing.
- **`AppHandle::restart()` skips exit events** — use `request_restart()`; the bare form skips `ExitRequested`/`Exit`, so `session end clean=true` is never written and the next launch reports an abnormal exit.
- **`t()` threw before `initLocale`** — `messages[undefined]` is `undefined`; the error boundary can render first, so `t` falls back to the English table instead of indexing it.
- **Never `JSON.stringify` a thrown value into a log** — it carries whatever the object holds (document text, tokens) and defeats the export promise; describe structure (type, key names, message/stack) instead.
- **`String(structuredError)` is `[object Object]`** — render a typed command error from its `message`, or the log loses the only explanation of a failed operation.
- **A support bundle must survive a corrupt log** — decode lossily and list unreadable files in the manifest; aborting the export fails exactly when it is needed.
- **`{stem}_` prefix matching is not ownership** — in the shared temp dir it picks up another tool's file; match the plugin's `{stem}_YYYY-MM-DD_HH-MM-SS.log` shape.
- **A stale `session start` can outlive its opt-in epoch** — the scan must compare the marker's `generation=` token with the current settings generation and answer `unknown` on mismatch, or a pre-off-period clean exit masks a later crash.
- **`tauri-plugin-log` defaults destroy evidence** — `Builder::default()` is `LevelFilter::Trace` in release too, and `KeepOne` calls `fs::remove_file` at 40 KB; set level, `max_file_size`, and `KeepSome`.
- **A plugin `setup` failure panics before any window appears** — a file-open error propagates out of `build()`'s `initialize_plugins(handle)?`; never let a filesystem-touching plugin `setup` be load-bearing for startup.
- **The app `.setup()` hook runs on the event loop's `Ready` event, and a non-`Ok` return becomes `panic!("Failed to setup app: {e}")`** — that is what makes late plugin registration possible *and* what makes an error from setup fatal.
- **Never call `WebviewWindowBuilder::build()` synchronously in a command or event handler on Windows** — a sync `#[tauri::command]` runs inside WebView2's non-reentrant `WebMessageReceived` callback, deadlocking `wait_with_pump` with a permanently blank uncloseable window (`wry#583`); make window-creating commands `async` + `spawn_blocking`, spawn off-thread from event callbacks (`spawn_editor_window`), and reserve labels/grants/pending opens before `build()` with rollback on error.
- **Apple's `CGPDFPage::drawing_transform` caps scale at `<= 1.0`** — macOS 2x/3x CoreGraphics PNG rasterization must compute explicit `scale_ctm` + `translate_ctm` from `CGPDFPage::box_rect(MediaBox)`, never `drawing_transform` (which shrinks Retina exports to a 1x page centered inside white margins).
- **`WindowEvent::Destroyed` must synchronously retire window state before async teardown** — `WatcherState` and `workspace::SEARCH_GENERATIONS` mark/remove the window synchronously on destroy so in-flight `watch_paths` or `WalkParallel` threads cannot re-insert watches or keep running after close.
- **Watcher noise filters must preserve dot-named directory deletes and strip Windows `\\?\` prefixes case-insensitively** — `watcher::should_forward_path` forwards `Remove(Any)`/`Modify(Name)` regardless of extension (e.g. `v1.0`) and normalizes Windows prefixes before checking hidden segments (e.g. `.worktrees` ancestors).
- **Never leak Windows `\\?\` paths across IPC or rely on Tauri's global `assetProtocol` for local images** — normalize all Rust→JS display/persisted paths via `dunce::simplified` (`auth_scope/path_eval.rs::display_path_string`) while keeping internal `auth_scope` canonical `PathBuf`s, and serve local images exclusively through `asset_protocol.rs` (`register_asynchronous_uri_scheme_protocol("omdasset", ...)` + `spawn_blocking`, 128-bit CSPRNG per-window LRU tokens, zero-oracle containment, and `infer` / `mermaid_svg_safety` image-only validation).

## Tooling and process

## Build/test sequences have exactly one home

`scripts/task.mjs` declares every `dev`/`build`/`test`/`verify`/`package` step; the
`scripts/*.sh` and `scripts/*.ps1` files are shims that only delegate to it. Adding a
command to a shim re-forks the contract and the pair drifts (the pre-runner
`package.ps1` already collected more artifacts than `package.sh`, and CI only ever ran
the bash side). Two traps were paid for once:

- **Windows cannot spawn `pnpm` directly.** Node refuses `.cmd`/`.bat` with
  `shell: false`, so Windows goes through `cmd.exe /d /s /c` with every argument quoted
  by `quoteWindowsArg`. POSIX spawns the binary directly.
- **Interrupting only the direct child orphans the dev server.** `pnpm -> tauri ->
  cargo/vite` keeps port 9420 and the `target/` lock. `descendantsOf` walks `ps` and
  signals the subtree deepest-first (`taskkill /t /f` on Windows), and a grace timer
  guarantees the runner exits even if a child ignores the signal. `kill -0` on a reaped
  process still succeeds, so "is it hung?" must be answered with `ps -o stat=`.

## Never recurse a whole-repo grep from the root

`apps/desktop/src-tauri/target/`, `node_modules/`, and `.worktrees/` hold hundreds of
thousands of files; `grep -rn <pat> .` takes minutes and gets killed. Use `git grep`
(tracked files only) or scope with `--include` plus an explicit path list.

## Playwright only cleans up processes it owns

Local e2e used to set `reuseExistingServer: true`. When port 9420 was already
occupied, Playwright reused that Vite process instead of starting it, so it did
not own or stop the process after the suite. A concurrent worktree could also
silently test the other worktree's served `src/`. Separately,
`scroll-audit.mjs` and `calibrate-heights.mjs` put `browser.close()` at the end
of the happy path; any earlier exception left system-Chrome children running.

The ownership contract is now:

- `test:e2e` runs in the foreground and lets Playwright own Vite. The config
  uses `url`, `--strictPort`, and defaults `reuseExistingServer` to false.
- Human-managed reuse is explicit: `PW_REUSE_SERVER=1`. Whoever starts that
  server also owns stopping it.
- Concurrent worktrees use different `PW_PORT` values. An occupied port is a
  useful failure, not a reason to reuse an unknown server.
- Standalone browser audits launch through `withManagedChromium()`
  (`apps/desktop/e2e/browserLifecycle.mjs`), which closes the browser in a
  `finally` *and* reaps the run on signal, exit and broken pipe.

Ownership of the process tree needs one more layer, because a `finally` block
never runs when the driver itself is ended: `pnpm test:e2e | head` (SIGPIPE →
EPIPE), Ctrl-C, `kill`, or an IDE stop button leave the Chromium process group,
`chrome_crashpad_handler` (reparented to PID 1 in its own group) and the Vite
child alive. `apps/desktop/scripts/runE2eSupervised.mjs` now runs the Playwright
CLI in its own process group with an `--omd-e2e-run=<uuid>` tag and a private
temp dir, and reaps that group synchronously on every exit path
(`apps/desktop/e2e/processReaper.mjs`); `test/e2eProcessSupervisor.test.ts`
proves it with real processes for SIGTERM (143) and a closed stdout pipe (141).

No in-process cleanup can run after an unconditional kill (SIGKILL) or an IDE
crash. In that case, inspect listeners and command lines, then stop only the
confirmed PID. On Windows, use `Get-NetTCPConnection` and `Get-CimInstance
Win32_Process`; on macOS/Linux, use `lsof -i :<port>` and `ps`. Never kill all
`chrome`/`node` processes by name: e2e deliberately uses the installed Chrome
channel, and automation flags are also used by legitimate MCP browser
sessions. The reaper matches only the run tag, the run temp directory and the
root PID/PGID — never an executable name.

## Tauri updater signing keys and macOS targets are exact contracts

`tauri signer generate` already writes a single-line Base64 private key. Do not Base64 it again. More subtly, Tauri's strict decoder rejects any whitespace after the final `=` padding: a valid 348-byte key ends with `==` at offsets 346–347, but a trailing space/CRLF makes the error misleadingly point at offset 346 (`Invalid symbol 61`). Release jobs therefore pass the repository secret only to `scripts/prepare-updater-key.mjs`, which trims surrounding whitespace, validates/canonicalizes the Base64, writes a mode-0600 runner-temp key file, and exports that file path as `TAURI_SIGNING_PRIVATE_KEY`. The workflow runs a small signer probe before the multi-minute package build. Never print the secret while debugging.

`bundle.createUpdaterArtifacts: true` is not enough by itself: the build must include an updater-enabled target. On macOS, `--bundles dmg` creates only the DMG and emits `no updater-enabled targets were built`; use `--bundles app,dmg` so Tauri creates `.app.tar.gz` and `.app.tar.gz.sig`. Windows release builds use `--bundles nsis` (MSI is self-build only via `--bundles msi`; `wix` is a config section, not a CLI bundle name); Linux uses `deb,appimage`.

Release jobs compile Rust with `RUSTFLAGS=-D warnings`, so platform-only helpers need matching `cfg` gates instead of tolerated dead code. The frontend equivalent is not to suppress Vite warnings: CodeMirror's HTML/Markdown dependency chain already loads CSS/HTML/JavaScript language packages, so `parse/codeLanguages.ts` imports those three statically and only lazily imports languages that can actually split into separate chunks.

## Manual QA baselines can become stale

`docs/manual-qa.md` is valuable for IME, undo/redo, scrolling, and file workflows, but embedded test counts and milestone labels are snapshots of the time they were written.

Treat its interaction checklist as guidance and obtain current automated counts from command output. Update the document when supported behavior changes.

## Cursor hook `permission: ask` is not enforced

As of Cursor 3.15, `beforeShellExecution` returning `permission: "ask"` does not prompt; the command still runs (sandbox and autorun included). Only `deny` reliably blocks. The project guard in `.cursor/hooks/guard-dangerous.sh` therefore denies dangerous commands. Commands typed in the integrated terminal do not go through hooks.

## `.githooks/` does nothing until `core.hooksPath` is set

The repo stores hooks in `.githooks/`, not `.git/hooks`. Git ignores that directory unless `core.hooksPath=.githooks`. The root `prepare` script sets this on `pnpm install`. A clone that never ran install still uses the sample hooks under `.git/hooks`, so `commit-msg` will not strip Cursor co-author trailers.

## Stale Rust target artifacts break the link after a toolchain upgrade

After upgrading the Rust toolchain (e.g. Homebrew `brew upgrade rust`), `pnpm dev` / `cargo build` can fail at the final link with:

```
Undefined symbols for architecture arm64:
  "alloc::slice::stable_sort::hcaebff4dcd0e3274", referenced from:
      alloc::slice::...::sort_by::... in libappsdesktop_lib.rlib
ld: warning: object file ... was built for newer 'macOS' version (15.0) than being linked (11.0)
```

Cause: `src-tauri/target/` holds `.rlib`s compiled against the previous toolchain's std; mixing them with the new std leaves the shared `stable_sort` instantiation unresolved. `cargo test` can still pass from cached test artifacts, so a green test run does not prove the bin links.

Fix: `cargo clean --manifest-path apps/desktop/src-tauri/Cargo.toml` and rebuild. A minimal `rustc` program using `sort_by` links fine on a fresh build, so this is stale-state, not a code or std defect. If `pnpm dev` reports `Port 9420 is already in use` instead, a stale dev server holds the Vite port — kill the leftover `pnpm dev`/`tauri dev`/`vite.js` processes.

Prevention: the repo-wide `pnpm verify` gate links the app binary (`cargo build --no-default-features`) before `cargo test`, so a toolchain-upgrade breakage surfaces there instead of at `pnpm dev`.

Related trap: hand-declared C functions that are actually macros do not link. `dispatch_get_main_queue` is a macro expanding to `(&_dispatch_main_q)`; declaring `extern "C" { fn dispatch_get_main_queue() -> ... }` compiles but the symbol does not exist in libdispatch, so the bin link fails with `Undefined symbols: "_dispatch_get_main_queue"`. `cargo test` misses it when the calling code is dead-code-eliminated (its tests only assert the timeout constants). Reference the exported global object instead: `extern "C" { static _dispatch_main_q: c_void }` then take its address (`&raw const _dispatch_main_q`). Verify FFI additions with `cargo build`, not just `cargo test`.

## happy-dom test env needs explicit globals (Node 25 + KaTeX)

Two environment gaps produce stray warnings in `pnpm verify` if you break their setup files:

- **Node 25 shadows `localStorage`.** Node 25 ships an experimental file-backed `globalThis.localStorage` that warns `--localstorage-file was provided without a valid path` on any access, and the happy-dom vitest env wires `window.localStorage` to that same Node object — so a bare `localStorage.getItem()` in app code (recents, outline toggle) warns in every desktop worker. Fix: `apps/desktop/test/setup.ts` installs an in-memory `Storage` on both `globalThis.localStorage` and `window.localStorage`. If you drop that override, the warning returns and tests still pass.
- **happy-dom leaves `document.compatMode` undefined.** KaTeX checks `document.compatMode !== "CSS1Compat"` at module load and warns "doesn't work in quirks mode" (rendering still works because `renderToString` bypasses the disabled DOM `render`). Fix: `packages/engine/test/setup.ts` pins `compatMode` to `"CSS1Compat"` via `Object.defineProperty`. Keep the engine's `setupFiles` entry in `vitest.config.ts`.
- **happy-dom's default user agent advertises `X11`, so `isMacOS()` is false in every desktop test.** The default agent is `Mozilla/5.0 (X11; Darwin arm64) …` and `detectPlatform` maps `X11` to linux — even on a Mac dev machine. Any test exercising macOS-only behavior (e.g. the per-platform export gating in `exportGating.test.ts`, `App.test.tsx`'s native export tests) must stub the agent with `Object.defineProperty(window.navigator, "userAgent", { value: <mac UA>, configurable: true })` before `renderApp()` and restore it in `afterEach`. Tests that don't care about platform run as "linux" — do not assert mac glyphs or mac-only commands in them. When restoring, note the stub may be the *only own* property on `navigator` (the real `userAgent` lives on the prototype): if `getOwnPropertyDescriptor` returned `undefined` before the stub, restore with `delete (window.navigator as { userAgent?: string }).userAgent` — skipping the restore leaves the stub active and silently breaks every later test in the file (a mac stub makes `AppMenu` render `null`).

## Chromium editor E2E proves the projection, not the clipboard

`apps/desktop/e2e/*.spec.ts` runs in system Chrome against `e2e/harness.html`. It can assert decorations, inline widget DOM, table-cell DOM, and the source text a synthetic paste produces — but Playwright/CDP clipboard emulation never exercises the native path: NSPasteboard flavors, the WebKitGTK right-click workaround, WebView2 differences, and the Rust-side image write are all outside it. A green paste spec therefore means "the engine projects these bytes correctly", never "pasting from Finder/Safari/Word works". Those conclusions belong in `manual-qa.md` with a real `pnpm dev` window.

## Benchmark jitter is real — budgets warn, they never gate

CI runner and local numbers differ by multiples; any machine under load can
double a p95. That is why `bench/typing.bench.ts` logs budget verdicts
(`budgetLine` prints `OK` / `OVER BUDGET (> Nms)` for `TYPING_P95_BUDGET_MS =
16` and `STATS_BUDGET_MS = 8`) instead of using `expect`, and the CI bench job
sets `continue-on-error: true`. Never convert these to hard assertions;
regressions are judged by comparing runs on the same machine (same
`makeBenchmarkDoc` input, which is deterministic by design — do not introduce
randomness into the generator).

## Windows installer branding must use fixed-aspect BMPs

NSIS and WiX do not letterbox arbitrary PNG/ICO assets. A square app icon forced into the NSIS header slot (150×57) or the WiX banner (493×58) stretches the logo horizontally, which is the squashed `omd` seen in setup wizards.

Use the generated assets referenced from `tauri.conf.json`:

- NSIS `sidebarImage` → `icons/nsis-sidebar.bmp` (164×314) — **only** welcome/finish brand panel; do not set `headerImage` (inner pages stay clean without a top-right logo).
- WiX `bannerPath` → `icons/wix-banner.bmp` (493×58)
- WiX `dialogImagePath` → `icons/wix-dialog.bmp` (493×312)

### WiX banner: WixUI paints transparent page titles over its left strip

Tauri's MSI uses `WixUI_InstallDir`, which draws a transparent black page title — "Installing oh-my-md", "Ready to install oh-my-md", … — over X=15..215 dialog units at the top of **every inner page**, on top of `WixUIBannerBmp`. Anything baked into that strip of `wix-banner.bmp` collides with the live title and renders as overlapping, unreadable glyphs (spotted 2026-08-28: a baked left-aligned logo + wordmark under "Installing oh-my-md" at 150% DPI). The failure is invisible on macOS dev machines; it only appears when the MSI is actually installed on Windows, so the pixel drift test is the only dev-time guard.

Rule: `render_wix_banner()` keeps `x < WIX_BANNER_TITLE_SAFE_W` (220) flat `BANNER_BG`; branding goes only at the banner's right end, with the icon's baked white backdrop keyed out (`strip_white_background`) so no white tile shows on the gray strip. `apps/desktop/test/tauriConfig.test.ts` asserts both the strip's pixels and every BMP's dimensions — run it after any regeneration. Positions are dialog units scaled by DPI (150% scaling turns a 40-unit tile into ~60px), never pixels.

Related traps in the same generator:

- `wix-dialog.bmp` (Welcome/Exit background) is safe with branding on its left 164px because those dialogs draw their title at x=135 **over the flat right area** — the inverse of the banner rule.
- `nsis-sidebar.bmp` bakes the version string from `tauri.conf.json`; rerun `scripts/generate-installer-images.sh` after `pnpm release:version` or the wizard shows a stale version.

Regenerate from `apps/desktop/app-icon.png` with `scripts/generate-installer-images.sh` after changing the master icon. `installerIcon` stays the `.ico` for the exe/setup file icon only — it is not the wizard header bitmap.

### `installerHooks` are included before `MUI_LANGUAGE`

Tauri inserts `bundle.windows.nsis.installerHooks` near the top of the generated script, while `!insertmacro MUI_LANGUAGE` runs much later (the hook must be able to define `MUI_*PAGE_*` macros). At hook-include time no language is selected yet, so `LangString X ${LANG_ENGLISH} …` / `${LANG_SIMPCHINESE}` are "not a valid language id" and **both** entries collapse into language 1033, last one winning: makensis warns `7025` + `6030` ("set multiple times for 1033") and `6040` ("not set in language table of language SimpChinese"). Reproduce with a compile-only harness (include the hook, then insert the languages) or read the build log; a green installer build does not prove the localized text is right. Rule: keep oh-my-md's 6 `LangString`s (`OMD_WELCOME_TITLE`, `OMD_WELCOME_TEXT`, `OMD_FINISH_TITLE`, `OMD_FINISH_TEXT`, `OMD_MSI_REMNANT_BLOCK`, `OMD_SILENT_MSI_BLOCK`) in `apps/desktop/src-tauri/windows/nsis-languages/*.nsh` wired via `bundle.windows.nsis.customLanguageFiles` (included after `MUI_LANGUAGE`), and reference them as `$(...)` from `installer-text.nsh` without declaring `LangString`s in the hook; `scripts/check-nsis-languages.test.mjs` enforces cross-language key parity and rejects pre-`MUI_LANGUAGE` `LangString`s.

## CM keymap tests under happy-dom: `Mod` means Ctrl, not Cmd

happy-dom reports `navigator.platform` as `"X11; Darwin arm64"` — it does not contain "Mac", so `@codemirror/keymap`'s platform detection resolves `Mod` to **Ctrl** in the test environment even when the host is macOS. Tests that dispatch keymap-bound keys (e.g. popup inner-editor `Mod-z` undo in `packages/engine/test/mathPopup.test.ts`) must mirror the detection instead of hardcoding `metaKey`:

```ts
const mod = /Mac|iPhone|iPad|iPod/i.test(navigator.platform) ? { metaKey: true } : { ctrlKey: true }
```

Real WKWebView (macOS) and WebView2 (Windows) report proper platforms, so runtime bindings are unaffected — this is test-only. Symptom of getting it wrong: the dispatched key does nothing and the keymap "silently" never matches.

## Dependabot ignores manifest exact pins and does not run `pnpm dedupe`

Writing `"happy-dom": "16.0.0"` in `package.json` or `ignore = "=0.4.22"` in `Cargo.toml` blocks local `pnpm update` / `cargo update`, **not** Dependabot — Dependabot rewrites exact pins directly unless the dependency is also unconditionally listed under `ignore:` in `.github/dependabot.yml`. Similarly, Dependabot's targeted pnpm lockfile edits do not deduplicate unchanged transitive edges (leaving `@codemirror/language` on `@lezer/common@1.5.6` while direct deps moved to `1.5.7`, breaking TypeScript on `TreeCursor`'s private `stack` field).

Rules (enforced by `apps/desktop/test/dependencyGuards.test.ts`):

- Every exact pin in any `package.json` or `Cargo.toml` must have a matching unconditional `ignore` entry in `.github/dependabot.yml`.
- `@lezer/common`, `@codemirror/state`, `@codemirror/view`, and `@codemirror/language` must each resolve to a single version in `pnpm-lock.yaml` (run `pnpm dedupe` after upgrading the `codemirror-lezer` group, and re-diff `tightSelection.ts` on `@codemirror/view` bumps).
- Tauri JS (`@tauri-apps/*`) and Rust (`tauri*`/`wry`/`tao`/`muda`/`webview2-com`/`windows`) are ignored in Dependabot and upgraded manually as one cross-layer pair; `setup-rust/action.yml` is the single source of truth for the CI/Release Rust toolchain (`Cargo.toml` declares `rust-version`).

## GitHub Actions tag runs cannot read caches saved by earlier tags

A workflow triggered on `refs/tags/v0.1.12` can restore caches only from that exact ref or from the default branch (`refs/heads/main`) — never from `refs/tags/v0.1.11`. Any cache uploaded at the end of a tag release is write-only dead weight (costing ~3 minutes on `macos-15-intel`). Keep `save-if` disabled on tag refs and PR branches (`setup-rust/action.yml`), share cache namespaces explicitly (`shared-key: ci-rust` for debug tests, `shared-key: release` warmed on `main` when `rust_deps` change and refreshed weekly on `schedule` against GitHub's 7-day eviction), and install extra targets (`aarch64-apple-darwin, x86_64-apple-darwin`) inside `setup-rust` *before* `Swatinem/rust-cache` computes its key.

Warming the `release` cache must run the **exact same `tauri build` wrapper** (`.github/actions/tauri-compile`, using `--no-bundle` on `release-cache`) rather than raw `cargo build`: `tauri build` injects `MACOSX_DEPLOYMENT_TARGET`, `TAURI_ENV_*`, and `TAURI_CONFIG`, which enter Cargo dependency fingerprints and silently invalidate every cached crate if omitted. Keep `RUSTFLAGS: -D warnings` identical across warmer and builders, clean closed PR caches via `.github/workflows/cache-cleanup.yml` so the 10 GB LRU cap does not evict `release`, and set `retention-days: 7` on `frontend-dist` so retried release builders can still download it. In `src-tauri/build.rs`, `PROFILE == "debug"` auto-creates an empty `../dist` when absent (failing loudly on I/O errors) and omits `rerun-if-changed=../dist` so fresh clones/worktrees and `pnpm verify` never block or recompile `omd_lib` on `vite build`, while `release` builds strictly track `../dist`.

## Vitest `vmThreads` and Playwright sharding vs Docker container in CI

- **Avoid `vmThreads` in Vitest (`apps/desktop`, `packages/engine`):** Vitest documents global/`instanceof` mismatches and memory retention in VM contexts, and the desktop suite flaked under `vmThreads`. Use `pool: "threads"` with bounded `maxWorkers` (and shard `desktop` 2 ways in CI to keep wall time under 90s).
- **Shard Playwright on native `ubuntu-latest`, not in Docker (`e2e` job):** On GitHub-hosted `ubuntu-latest`, `playwright install chromium --with-deps` takes ~17s, whereas `mcr.microsoft.com/playwright` container setup/teardown + root-container pnpm store mismatch adds ~91s of overhead and omits `git` (breaking `package.json`'s `prepare` hook during `pnpm install`). Sharding `test:e2e --shard=N/3` on native `ubuntu-latest` keeps `workers: 1` per runner while cutting E2E wall time from ~190s to ~80s.
