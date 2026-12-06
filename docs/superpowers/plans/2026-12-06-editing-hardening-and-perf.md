# Editing Engine & Desktop Host Hardening and Performance Plan

> **For agentic workers:** Execute batches in strict order (Batch 1 → Batch 2 → Batch 3 → Batch 4). Each task follows TDD: add or update the targeted regression test first, observe it fail, implement the smallest clean change, and verify green before advancing. Do not skip a batch's Stop/Go gate. Steps use checkbox (`- [ ]`) syntax.

**Goal:** Make oh-my-md's Markdown editing experience extraordinarily fast, rock-solid stable, and zero-burden for users—eliminating silent data-loss/read-only bugs, layout thrashing, per-keystroke O(N) churn, large-document search freezes, and oversized widget hotspots without rewriting the core architecture.

**Architecture:** Preserve OMD's single-parser (`@lezer/markdown`), StateField windowed Live Preview, O(n) `specIndex`, three-state GFM table, and React-isolated `DocumentStore` architecture. Deliver improvements in four ordered batches:
1. **Batch 1 (Stability):** P0 correctness, read-only guards, tile/listener lifecycle safety, and parser/decoration boundary fixes.
2. **Batch 2 (Performance & Memory):** Eliminate CodeWidget layout thrashing, pure-caret O(N) decoration rebuilds, `blockSelectionOverlay` O(57k) scans, React store fan-out, and large-tab eviction heap bloat.
3. **Batch 3 (Zero-Burden Search & Editing UX):** Unify current-document search on the `Text`-rope engine with chunked async counting, viewport highlighting, and regex Worker isolation; polish `caretClamp`, `autoPair`, `tightSelection`, tab scroll preservation, `tabSize` hot-swap, and math-popup undo alignment.
4. **Batch 4 (Table Polish & Module Consolidation):** Per-`EditorView` state isolation first, shared block drag controller, cohesive splits of `table.ts` / `tableCellEdit.ts` / `ordered.ts`, table cell UX fixes, and unified image-paste queueing with i18n.

**Tech Stack:** TypeScript, CodeMirror 6, Lezer Markdown, React 19, Vite, Vitest, Playwright Chromium, Tauri 2 (no Rust IPC changes expected).

---

## Global Constraints

- **Module size gate:** Target `<= 500` physical lines; hard limit `800` (`pnpm check:quality`, CI `pnpm check:modules --base "$BASE_SHA"`). Never add or raise any entry in `scripts/module-size-baseline.json`. Watch growth-frozen / near-cap files:
  - `apps/desktop/test/App.test.tsx` is **1384** lines in `HEAD` (effective limit `Math.min(1422, 1384) = 1384` — **zero net line growth**; put new integration tests in `FindBarHost.test.tsx` / `useFindReplace.test.ts`).
  - `packages/engine/test/snapshot.test.ts` is **944 / 944** lines (**in-place snapshot updates only**; zero added lines).
  - `apps/desktop/test/Editor.test.ts` is **795 / 800** lines and `apps/desktop/test/tightSelection.test.ts` is **746 / 800** lines (put new `searchHighlight` / `tabSize` tests in dedicated `*.test.ts` files).
  - `apps/desktop/src/App.tsx` is **497 / 500** lines (add zero new props or orchestration in `App.tsx`).
- **No full-tree parses in production:** Never call `ensureSyntaxTree(..., doc.length)` or `forceParsing` (`apps/desktop/test/crossLayerNoFullTree.test.ts`).
- **Platform boundary:** Platform checks live only in `apps/desktop/src/platform.ts` or Rust `cfg!(target_os = …)`. Keep `packages/engine` 100% platform-neutral.
- **CodeMirror host & CSP rules:** Never enable stock `drawSelection`, `closeBrackets`, `indentOnInput`, or generic `autocompletion`. Preserve `tightSelection.ts`'s `Ported from @codemirror/view 6.43.15` header and `view.documentTop` contract (`tightSelection.test.ts`). Bundle Web Workers via standard `new Worker(new URL("./searchRegex.worker.ts", import.meta.url), { type: "module" })` (never `?worker&inline` or `blob:` URLs, which violate `tauri.conf.json`'s `script-src 'self'` CSP). Never define a `StateEffect<boolean>` whose clear/off payload is `false` (`App.largeDoc.test.tsx`'s `forcedSourceOff` spy treats `effects[0].value === false` as disabling Live Preview; use `null` instead).
- **Zero shell renders on typing:** Keep `App.renderPerf.test.tsx` and `documentStore.test.ts` invariants green.
- **Performance gate:** Keep `pnpm --filter @omd/engine perf:gate` green (`FULL_TREE_BUDGET`, `WINDOWED_350K_BUDGET`, `WINDOWED_1MB_BUDGET`, `ORDERED_LIST_BUILD_BUDGET_MS`).
- **Source preservation & no silent data loss:** Never reject/drop user transactions in a `transactionFilter`, and never silently discard unmaterialized edits on tab eviction.
- **Language:** Write all new or modified documentation and source comments in English (per root `AGENTS.md`).
- **Git hygiene:** Preserve unrelated WIP in the working tree; never stash, reset, or revert someone else's files.

---

## Locked Architectural Decisions

These decisions were audited against the codebase, existing test contracts, and three independent strict code reviews:

1. **`inVerbatim` right-boundary semantics:** Add `inVerbatimRange(state, from, to)` for non-empty selection checks (start `side = 1`, end `side = -1`, plus interior verbatim overlap check; fail-closed on unavailable tree). Narrow `inVerbatim(state, pos)` for closed `InlineCode` / `InlineMath` to strict interior (`pos > node.from && pos < node.to`) while keeping block verbatim nodes closed-interval (`pos >= node.from && pos <= node.to`). When `pos` sits on an `InlineCode` / `InlineMath` boundary, **`continue` climbing `node.parent`** (never early-`return false`) so outer verbatim ancestors (`FencedCode`, `MathBlock`, etc.) are still detected. Update `packages/engine/test/autoPair.test.ts:387,390` from boundary `pos: 3` to interior `pos: 2`.
2. **Auto-pair single-delimiter backtick / `$` type-over:** Allow `typeOverSpec` to skip the closing delimiter of `InlineCode` / `InlineMath` **only when the closing mark is a single character** (closing `CodeMark` length `=== 1` or single-`$` `InlineMathMark` length `=== 1`). Never skip into a multi-backtick `CodeMark` (`len >= 2`): a single typed keystroke advances `+1` into the middle of ```` `` ````, where typing any non-backtick character (e.g., ```` ``a`b`` ````) would split the closing delimiter and corrupt the code span (`autoPair` never auto-pairs multi-backtick openers anyway). Keep `FencedCode`, `MathBlock`, `CodeBlock`, and `FrontMatter` blocked. Update `autoPair.test.ts:310-316` (D12) and add single-backtick, multi-backtick non-corruption, and `$` cases.
3. **`caretClamp` Source-mode isolation:** Gate `caretClamp.ts` handlers directly on `view.state.field(isLivePreview, false) === true` (matching `tables/selectionGuard.ts:133,161`). Keep `clampToContentStart` pure and leave `livePreviewExt()` / `incremental.test.ts:288-296` untouched. Place any macOS-specific `Mod-ArrowLeft` clamp in `apps/desktop/src/Editor.ts` behind `isMacOS()`.
4. **Unified rope-based search (three-tier, zero-freeze, honest UI):**
   - Route all real-`Text` documents (`realTextDoc(view) !== null`) through `currentDocumentSearch.ts`; keep the `collectMatches` string fallback **only** when `realTextDoc(view) === null` (fake-doc test harness in `App.test.tsx`; if wrapping fallback strings into `Text`, always split lines via `Text.of(text.split(/\r\n?|\n/))`, never `Text.of([text])`).
   - Key match validity on **`state.doc` object identity** (`doc: Text` stored on `SearchMatch`), expose reactive `activeMatch` state from `useFindReplace`, and clear active match on tab activation—never rely on per-state `searchRevisionField` for cross-tab/reload identity.
   - Extend `currentDocumentSearch.ts::expandReplacement` to support named capture groups (`$<name>` → `match.groups[name] ?? ""` when `match.groups !== undefined`, literal `"$<name>"` when `match.groups === undefined`), while keeping `` $` `` and `$'` literal so 100 MiB prefix/suffix slices never occur (updating `currentDocumentSearch.test.ts:499-505`).
   - **Small non-safe docs (`<= 64 KiB`):** Synchronous exact `N / M` ordinal derived from reactive `activeMatch` (`"0 of M"` before first jump, preserving `App.test.tsx:992/994`) + viewport highlights.
   - **Large docs (`> 64 KiB`) and Safe Mode (literal/whole-word):** Chunked async `searchCountJob.ts::startSearchCount` (16 KiB windows, 10,000 cap; measured 4.78 ms worst slice at 100 MiB) displaying dedicated total-only status (`…` → `"{total} matches"` / `"{cap}+"` / `"0 matches"`), never fake `"0 of N"`. Update `App.test.tsx:963` in-place (zero net added lines) and `FindBarHost.tsx`.
   - **Safe Mode regex:** Upgrade `searchRegex.worker.ts` behind an injectable worker client (compatible with Node/Vitest where `globalThis.Worker` is `undefined`) to sync chunked `Text` slices per `(tabId, doc)` **without calling `doc.toString()`**, supporting `anchor`, `direction: "next" | "prev"`, wrap-around, capture `groups`, and timeout `terminate()`. Show `"—"` for regex total count. In `searchHighlight.ts`, **never run main-thread `RegExpCursor` when `safeMode && regexp`** (paint only the worker-returned `activeMatch` so catastrophic regexes cannot freeze keystrokes).
   - **Viewport highlight & Replace-All bounds:** `searchHighlight.ts` must O(1) short-circuit to `Decoration.none` when Find is closed or `query === ""`, must **not** re-scan passive matches on `selectionSet` (only update active-match styling), must clamp scanned viewport ranges to `MAX_HIGHLIGHT_SCAN_CHARS = 256 * 1024` around selection head (protecting 20 MiB single-line files), and must clear outgoing tab highlights via a `null` effect on tab switch. Cap synchronous `buildReplaceAll` on writable Safe Mode docs (8–50 MiB) at `MAX_REPLACE_ALL_MATCHES = 100_000` (and route Safe Mode regex replace through the worker) so million-hit replacements cannot OOM or freeze the UI.
   - **HUGE read-only docs (`> 50 MiB`):** Disable Replace inputs/buttons in `FindReplaceBar` with a read-only indicator, backed by `view.state.readOnly` dispatch guards.
5. **Ordered-list cap & detached-state heap cap:**
   - Preserve `ordered-renumber.test.ts:170-183` (`user-followup` creates no notice). Export one shared `ORDERED_MARKER_MAX = 999_999_999` reused by `blockPrefix.ts`, `lists/ordered.ts`, and `paste/normalizeHtmlData.ts`; clamp at `999_999_999` and stop scheduling further normalization for that list.
   - Drop `detachedState` (releasing Lezer's `LanguageState` syntax tree and `historyField`) when evicting clean background tabs above **`MAX_DETACHED_STATE_CHARS = 2_000_000`** (~4 MiB UTF-16, ~400 pages), while retaining `detachedDoc?: Text` (avoiding a 50 MiB synchronous `contents.split(/\r\n?|\n/)` freeze on revive) and preserving `wasLive` (`if (state.wasLive === false) view.dispatch(setLivePreview(false))` in `restore`), selection, and `scrollTop`.
6. **Math popup session-bounded undo:** Never bind `Mod-z` inside `.omd-math-popup` directly to unrestricted `undo(outerView)` while the popup is open (which can undo outer prose behind the popup, misplace the inner caret, or restore an outer selection inside `MathBlock` that synchronously unmounts `MathBlockWidget` and destroys `inner` mid-keydown). Keep inner `history()` owning per-keystroke undo/redo and inner caret restoration while the popup is open, coalesce/isolate the popup session's `applyDraft` writes into one outer history step (syncing cleanly when reverting back to the popup-open baseline), so closing the popup and pressing `Mod-z` in the outer editor undoes the formula edit in one clean step without double-inverting undone LaTeX.

---

## Explicitly Excluded (Pruned After Review)

Do not implement these in this plan:
- **Returning `null` from `blockWidgetMouseSelection`:** CodeMirror queries `mouseSelectionStyle` once at `mousedown`; returning `null` in prose breaks outside-in drags into code/table widgets. Keep style creation and accelerate via `LiveDeco.blockSpecs`.
- **Auto-pair selection wrapping:** Explicitly marked out of v1 scope in `autoPair.ts`; treat as a separate feature proposal.
- **Emoji preceding-word-char rejection (`emoji.ts`) and `deletePairSpec` escape guard:** GitHub renders `foo:smile:`, `12:00` already does not parse, and `deleteBracketPair` is intentionally context-free.
- **`useDocVersion` version-channel rewiring:** Zero production callers; delete the dead hook instead (and update doc references in `apps/desktop/AGENTS.md` and `docs/memory/gotchas-desktop.md`).
- **Skipping prose-only edits heuristic in `orderedPlugin.ts`:** `STEADY_EDIT_SCAN_MARGIN_CHARS = 2_048` already bounds steady-state tree iteration to microseconds; skipping prose edits misses list merges when deleting a paragraph between two ordered lists. Split `ordered.ts` cleanly without adding the heuristic.
- **`adjacentChars` surrogate-pair micro-fix & speculative `CF_HTML` clipboard defect claim:** Defer unless backed by a reproduced failing fixture.

---

## Batch 1: Stability — P0 Correctness, Read-Only Safety & Lifecycle Fixes

### Task 1.1: Stop formatting shortcuts from falling through to `defaultKeymap`

**Files:**
- Modify: `packages/engine/src/format/commands.ts:18-37,109-116`
- Modify: `packages/engine/test/formatView.test.ts`

**Interfaces:** Keep exported `Command` functions (`toggleBold`, `toggleCodeBlock`, etc.) returning `false` on `readOnly` or `null` spec so all headless command tests (`formatBlock.test.ts`, `formatInline.test.ts`, `formatLink.test.ts`, `readonly-guards.test.ts`) stay green.

- [ ] **Step 1:** Add failing mounted-`EditorView` tests in `formatView.test.ts` with `defaultKeymap` mounted before `editorExtensions()`: press `Mod-Shift-k` inside a `Table`, `Blockquote`, and `readOnly` state (asserting the current line is NOT deleted), and `Mod-i` inside `FencedCode` / `readOnly` (asserting `selectParentSyntax` does NOT expand selection).
- [ ] **Step 2:** Run `pnpm --filter @omd/engine exec vitest run test/formatView.test.ts` and observe `deleteLine` / `selectParentSyntax` failures.
- [ ] **Step 3:** In `commands.ts:114-116`, wrap `markdownKeymap` bindings to consume owned shortcuts (`run: target => { run(target); return true }`) without changing `dispatchSpec`.
- [ ] **Step 4:** Re-run `formatView.test.ts`, `formatBlock.test.ts`, `formatInline.test.ts`, `formatLink.test.ts`, and `readonly-guards.test.ts`.

### Task 1.2: Fix `inVerbatim` right-boundary semantics and add `inVerbatimRange`

**Files:**
- Modify: `packages/engine/src/parse/verbatim.ts:1-28`
- Modify: `packages/engine/src/format/inlineCommands.ts:86-89`
- Modify: `packages/engine/src/format/linkCommand.ts:86-96`
- Modify: `packages/engine/test/autoPair.test.ts:386-406`, `packages/engine/test/formatInline.test.ts`, `packages/engine/test/formatLink.test.ts`

**Interfaces:** Export `inVerbatimRange(state: EditorState, from: number, to: number): boolean` from `parse/verbatim.ts`. Preserve fail-closed behavior when `!syntaxTreeAvailable`.

- [ ] **Step 1:** Add failing tests for formatting `word` in `` `code`word `` and `中文` in `$x$中文` with `toggleBold`/`toggleItalic`/`insertLink`, typing `*` immediately after closed `` `x` ``, and keeping `inVerbatim` `true` at an `InlineCode` boundary nested inside a block verbatim host.
- [ ] **Step 2:** Implement `inVerbatimRange` (start `side = 1`, end `side = -1`, bounded interior overlap check) and narrow `inVerbatim` for closed `InlineCode`/`InlineMath` to `pos > node.from && pos < node.to` (using `continue` on boundary misses so `node.parent` ancestors are still checked). Wire `safeInlineRange` and `unsafeInsertionRange` to `inVerbatimRange` and delete the duplicate `VERBATIM_NODES` list in `linkCommand.ts:89-96`.
- [ ] **Step 3:** Update `autoPair.test.ts:387,390` from boundary `pos: 3` to strict interior `pos: 2`.
- [ ] **Step 4:** Run engine format/autoPair/paste tests and desktop `clipboardCopy.test.ts` / `clipboardPaste*.test.ts`.

### Task 1.3: Close all three `EditorState.readOnly` write bypasses & fix table selection guard

**Files:**
- Modify: `apps/desktop/src/useFindReplace.ts:184-246`
- Modify: `apps/desktop/src/appCommands.ts:86-109`
- Modify: `packages/engine/src/tables/selectionGuard.ts:66-172`
- Modify: `packages/engine/src/tables/directEdit.ts:243-265`
- Create: `apps/desktop/test/appCommands.test.ts`
- Modify: `packages/engine/test/tableSelectionGuard.test.ts`, `packages/engine/test/tableDirectEditFidelity.test.ts`, `apps/desktop/test/useFindReplace.test.ts` (or create if absent)

**Interfaces:** Reuse `ctx.tabById(tabId)?.documentId` (`useDocumentCoordinators.ts:330`) and `pasteViewDestroyed(view)`. Never return `[]` from `tableSelectionGuard` `transactionFilter`.

- [ ] **Step 1:** Add failing tests for:
  - `replaceCurrent` and `replaceEvery` in `EditorState.readOnly.of(true)` (must not mutate doc);
  - `runClipboardCopy(true)` in read-only, empty selection (`sel.from === sel.to`; must not overwrite clipboard), and doc/selection/tab/view mutation while `navigator.clipboard.writeText` is pending;
  - `tableSelectionGuard` `beforeinput` in read-only, clearing outer cells of pipeless and ragged-pipeless rows (`A | B | C\n--- | --- | ---\n1 | 2`), and multi-change transactions touching rendered tables (two cursors in two cells; one in table + one in prose).
- [ ] **Step 2:** Add `if (view.state.readOnly) return` in `useFindReplace.ts` (`replaceCurrent`, `replaceEvery`) and `if (view.state.readOnly) return false` in `selectionGuard.ts::beforeinput`.
- [ ] **Step 3:** Harden `appCommands.ts::runClipboardCopy(cut)`: early-return on `sel.from === sel.to` (compatible with `appHarness.ts` fake views where `sel.empty` is `undefined`); refuse `cut` before clipboard writes when `view.state.readOnly`; keep `try/catch` for mock views; revalidate `!pasteViewDestroyed(view) && getView(tabId) === view && !view.state.readOnly && view.state.doc === docBefore && view.state.selection.main.from === from && view.state.selection.main.to === to && ctx.tabById(tabId)?.documentId === docId` after `await writeText`; dispatch with `{ userEvent: "delete.cut", scrollIntoView: true }`.
- [ ] **Step 4:** Extract shared `ensurePipelessBoundaryPipes` using each row's last non-`null` cell index (fixing `directEdit.ts:256` ragged rows too) with strictly disjoint `ChangeSpec` ranges and accurate caret calculation; handle `count > 1` transactions in `tableSelectionGuard` by planning each change in original-doc coordinates into one `ChangeSet` without dropping non-table edits.
- [ ] **Step 5:** Run targeted engine and desktop test suites.

### Task 1.4: Fix ImageWidget tile ownership, decoration/parser boundaries & Safe Mode latch

**Files:**
- Modify: `packages/engine/src/decorations/widgets/image.ts:49-106`
- Modify: `packages/engine/src/decorations/build.ts:168-207`, `packages/engine/src/decorations/ranges.ts`
- Modify: `packages/engine/src/decorations/codeReveal.ts:1-62`
- Modify: `packages/engine/src/decorations/widgets/codeSelection.ts:495-506`
- Modify: `packages/engine/src/decorations/inline.ts:116-159`
- Modify: `packages/engine/src/decorations/blocks.ts:295-330`
- Modify: `packages/engine/src/decorations/fencedCode.ts:70-85`
- Modify: `packages/engine/src/parse/rise.ts:13-27`
- Modify: `packages/engine/src/lists/ordered.ts:38-43`, `packages/engine/src/format/blockPrefix.ts:138-146`, `packages/engine/src/paste/normalizeHtmlData.ts:39`
- Modify: `apps/desktop/src/documentScaleRegistry.ts:119-125`, `apps/desktop/src/documentViews.ts:213-253`
- Modify: `packages/engine/test/imageWidget.test.ts`, `packages/engine/test/mathAndImageLifecycle.test.ts`, `packages/engine/test/view.test.ts`, `packages/engine/test/headings.test.ts`, `packages/engine/test/frontMatter.test.ts`, `packages/engine/test/codeChrome.test.ts`, `packages/engine/test/snapshot.test.ts:122-130` (in-place only; keep `<= 944` lines), `packages/engine/test/rise.test.ts` (or matching parse test), `packages/engine/test/ordered-renumber.test.ts`, `apps/desktop/test/documentScaleRegistry.test.ts`

**Interfaces:** Keep `build.ts <= 500` physical lines by placing the dual-side `expandRange` helper in `ranges.ts`.

- [ ] **Step 1:** Add failing regressions for:
  - `ImageWidget` `onerror` keeping `tile.dom` attached + late error on retired tile ignored + `view.test.ts` `exceptionSink` empty;
  - Moving caret to/from `FencedCode.to` and `SetextHeading.to` (`expandRange` boundary);
  - `Shift+ArrowRight` at `FencedCode.from` (`codeReveal.ts`) and `Shift+Click` with `pressedOffset === anchor` (`codeSelection.ts:499`);
  - `> # Title`, `- # Title`, `  # Title`, multi-line Setext (`.omd-h-active` only on line 1), selected `> ---` / `  ---`, and quoted editing codeblock indentation (`>     code`);
  - `~a\b~`, `` ~a `b~c` d~ ``, `^x\y^` in `rise.ts`;
  - Ordered list starting at `999_999_998` with 3 items (clamps at `999_999_999`, stays a valid list, converges without further renumbering);
  - Exiting Safe Mode both when re-opening a small file via `setBytes` AND when reloading/restoring via `resetTabDocument` (`Reload disk`, draft adoption, Version History restore) after a large paste latched `liveBytesByTab`.
- [ ] **Step 2:** Wrap `ImageWidget` in stable `<span class="omd-image-wrap">` with tile-scoped `currentDom` guard in `onerror` / `destroy(dom)`; verify `apps/desktop/src/styles.css` and e2e `.omd-image` selectors; update `imageWidget.test.ts:33-46` and `mathAndImageLifecycle.test.ts:207-225`.
- [ ] **Step 3:** Fix `expandRange` (union `resolve(pos, -1)` and `resolve(pos, 1)` on `SELECTION_BLOCKS` queries and raw `[from, to]` change endpoints—never re-widening the `+ 1` next-line `safeTo` boundary into an adjacent large list/blockquote, and preserving `if (node.parent === null) continue`), `fencedCodeAt` (`-1` then `1` fallback), `codeSelection.ts:499`, `inline.ts:127` + `blocks.ts:309` (`state.doc.lineAt(node.from).from`, updating `snapshot.test.ts:122-129` in-place), `fencedCode.ts:74-80` (fold `>` + at most 1 space), `rise.ts:16` (`i++` + `skipInlineCode`), shared `ORDERED_MARKER_MAX` clamp, and `documentScaleRegistry.ts::resetLiveBytes(tabId)` called from both `setBytes` and `documentViews.ts::resetTabDocument`.
- [ ] **Step 4:** Run all affected engine & desktop test files + `pnpm check:quality`.

### Task 1.5: Fix BlockWidget / CodeChrome / MathBlock / InlineMath tile lifecycles & listener leak

**Files:**
- Modify: `packages/engine/src/decorations/blockWidget.ts:301-311`
- Modify: `packages/engine/src/decorations/widgets/code.ts:100-120,340-360`
- Modify: `packages/engine/src/decorations/fencedCode.ts:60-68`
- Modify: `packages/engine/src/decorations/widgets/math.ts:182-233,385-429`
- Modify: `packages/engine/test/blockWidgetLifecycle.test.ts` (or `codeChrome.test.ts`), `packages/engine/test/mathWidget.test.ts`, `packages/engine/test/mathAndImageLifecycle.test.ts`

- [ ] **Step 1:** Add failing tests for:
  - `BlockWidget` out-of-order `toDOM#1 → toDOM#2 → destroy(#1)` preserving tile `#2` registration and pending render;
  - `CodeChromeWidget` opening language picker then destroying widget leaving zero leaked `document` `mousedown` listeners;
  - `MathBlockWidget.updateDOM` rotating `w1 → w2` updating `liveWraps` and `currentDom`, and `destroy(dom)` cancelling `__omdMathRaf`;
  - `InlineMathWidget` re-mount after tile destroy reactivating `alive`, calling `requestMeasure()` after cold render/catch, and returning `false` from `ignoreEvent` on Shift-click / `readOnly`.
- [ ] **Step 2:** Move `unregisterBlockWidget(this)` and `dropPendingBlockRender(this.pendingEntry)` inside `if (!dom || dom === this.currentDom)` in `blockWidget.ts:305-308`.
- [ ] **Step 3:** Give `CodeChromeWidget` an internal `private pickerDestroy: (() => void) | null = null` field (removing the broken callback parameter in `fencedCode.ts:65`) and guard `CodeWidget.destroy(dom)` with `!dom || dom === this.currentDom`.
- [ ] **Step 4:** Call `this.activateDom(dom)` + re-register `liveWraps` on `from !== this` in `MathBlockWidget.updateDOM` (keeping stub-view compatibility for `mathWidget.test.ts:86`), cancel `dom.__omdMathRaf` in `destroy`, check `body.isConnected` in `schedulePreview`, and harden `InlineMathWidget` with tile-scoped `currentDom` tracking.
- [ ] **Step 5:** Run Batch 1 Gate.

### Batch 1 Stop/Go Gate
```sh
pnpm check:quality
pnpm test engine
pnpm test desktop
pnpm build:web
```
All tests green, zero Rollup warnings, zero `module-size-baseline.json` additions.

---

## Batch 2: Performance & Memory — Hot-Path & Heap Hardening

### Task 2.1: Eliminate `CodeWidget` per-character layout thrashing

**Files:**
- Modify: `packages/engine/src/decorations/widgets/codeSelection.ts`
- Modify: `packages/engine/src/decorations/widgets/code.ts:200-235`
- Modify: `packages/engine/test/codeSelection.test.ts`

- [ ] **Step 1:** Add failing performance/geometry assertions in `codeSelection.test.ts` verifying: (a) a plain `mousedown` click inside `CodeWidget` executes zero `Range.getBoundingClientRect()` calls (while `Shift+Click` still resolves its target); (b) dragging across lines caches line rects across `mousemove` events and invalidates on scroll (`body.scrollLeft`, `body.scrollTop`, `view.scrollDOM.scrollTop`).
- [ ] **Step 2:** Defer geometry capture out of plain `mousedown` in `code.ts:210`; replace O(L × C) full-block `captureCodeGeometry` in `renderedCodeOffsetAtPoint` with O(log L) binary search over `span.line` rects + `domCaretPoint` (falling back to O(log C) binary `Range` search on that single line only); cache line rects per drag session; delete dead code at `codeSelection.ts:271-277`.
- [ ] **Step 3:** Run `codeSelection.test.ts` and `codeChrome.test.ts`.

### Task 2.2: Decoration short-circuit, `LiveDeco.blockSpecs` index & sync cache fast paths

**Files:**
- Modify: `packages/engine/src/decorations/build.ts` (keep `<= 500` lines; extract helpers to `specIndex.ts` / `ranges.ts`)
- Modify: `packages/engine/src/decorations/specIndex.ts`
- Modify: `packages/engine/src/decorations/blockSelectionOverlay.ts`
- Modify: `packages/engine/src/decorations/buildDriver.ts:224-260`
- Modify: `packages/engine/src/decorations/widgets.ts:50-56`
- Modify: `packages/engine/src/decorations/blocks.ts:115-125`
- Modify: `packages/engine/src/decorations/widgets/math.ts:141-152,355-370`
- Modify: `packages/engine/src/decorations/widgets/code.ts:255-285`
- Modify: `packages/engine/src/decorations/blockWidget.ts:249-291`
- Modify: `packages/engine/test/incremental.test.ts`, `packages/engine/test/buildDriver.test.ts`, `packages/engine/test/mathAndImageLifecycle.test.ts`, `packages/engine/test/renderBudget.test.ts`, `packages/engine/test/specIdentity.test.ts`

- [ ] **Step 1:** Add failing tests for:
  - Pure caret move in plain text preserving `livePreviewField` object identity in O(R log N + K) without calling `partitionSpecs` / `mergeSortedSpecs` when `treeLength`/`pending` are unchanged, AND returning `{ ...value, treeLength, pending }` (never dropping tree growth) when growth was absorbed into `pending`;
  - `LiveDeco.blockSpecs` matching `specs.filter(s => s.tag.startsWith("widget:block:"))` across seed, incremental update, chunk drain, and prune;
  - `buildDriver` not marking `windowDirty` on in-window caret moves, while still waking when programmatic selection jumps into an unbuilt `pending` region;
  - Warm-cache `MathBlockWidget` and `CodeWidget` completing synchronously in `toDOM` (zero `measureBlockWidget` transaction), while uncached `MathBlockWidget` renders outside `withinRenderBudget` still defer to placeholder even after `katexInstance` is loaded (`renderBudget.test.ts` and `specIdentity.test.ts` green);
  - `CheckboxWidget.eq` returning `true` after edits above the task list.
- [ ] **Step 2:** Implement `LiveDeco.blockSpecs` on all construction/update paths and switch `blockSelectionOverlay.ts` (`blockWidgetRange`, `mountedBlockWidgets`, `refresh`) to iterate `blockSpecs`.
- [ ] **Step 3:** Implement an **O(R log N + K) binary-search equality short-circuit** in `specIndex.ts` / `updateLiveDecorations` **before** `partitionSpecs` (gated on `!tr.docChanged && pruneWindows.length === 0 && chunkRanges.length === 0` so pre-change `deco` coordinates are never returned on `docChanged`), comparing existing specs in `removalRanges` against deduplicated `rebuilt` specs (`from`, `to`, `tag`, non-widget `deco` class/attributes identity, and `widget.eq`) while preserving `treeLength`/`pending`.
- [ ] **Step 4:** Throttle `buildDriver.ts:248-250` `windowDirty` on `selectionSet` to pending/window-edge crossings; gate `MathBlockWidget.renderPlaceholder` and `CodeWidget` sync rendering so out-of-budget blocks (`!withinRenderBudget(view, this.pos)`) only render synchronously on **true LRU cache hits** (`mathHtmlCache` / `codeHtmlCache`), never executing uncached `katexInstance.renderToString()` past the render budget; serve `HrWidget`/`FrontMatterWidget` and in-budget sync widgets synchronously; remove unused `this.pos` from `CheckboxWidget.eq` and cache `listDepthLine`.
- [ ] **Step 5:** Run `incremental.test.ts`, `buildDriver.test.ts`, `renderBudget.test.ts`, `specIdentity.test.ts`, `mathAndImageLifecycle.test.ts`, and `pnpm --filter @omd/engine perf:gate`.

### Task 2.3: Eliminate parser, paste & table query hot spots

**Files:**
- Modify: `packages/engine/src/parse/scan.ts:53-65`
- Modify: `packages/engine/src/paste/validate.ts:176-183`
- Modify: `packages/engine/src/tables/navigate.ts:60-120`
- Modify: `packages/engine/src/format/tableKeymap.ts:60-95`
- Modify: `packages/engine/src/tables/model.ts:95-115`
- Modify: `packages/engine/src/parse/emoji.ts:21-35`
- Modify: `packages/engine/test/tableNavigate.test.ts` (or matching table test), `packages/engine/test/pasteValidate.test.ts` (or matching paste test)

- [ ] **Step 1:** Add regressions covering header/first/last/ragged-row navigation in `navigate.ts` (`row = 0` header vs `rows[row - 1]` data rows) and `enclosingTopBlock` at doc start, middle, gap lines, and exact `child.to` / `doc.length` boundaries.
- [ ] **Step 2:** Replace `new RegExp` + tail slice in `parseHtmlPair` with case-insensitive `matchOpenTag` using `isTagSpace`; replace linear sibling scan in `enclosingTopBlock` with `tree.resolve(pos, 1)` climb to `node.parent === tree.topNode` while keeping exact half-open `node.from <= pos && pos < node.to` semantics (no `side = -1` EOF fallback that pulls `blockStart` across a preceding long block); reuse `hit.table` across `navigate.ts` / `tableKeymap.ts` using combined `[header, ...rows]` indexing (never off-by-one on `rows`); replace O(cols²) `cellNodes.find` in `model.ts:102` with a monotonic cursor; pre-cache sorted emoji entries with early-stop limit.
- [ ] **Step 3:** Run engine parse, paste, and table tests.

### Task 2.4: Desktop host hot-path deduplication & safe large-tab eviction cap

**Files:**
- Modify: `apps/desktop/src/documentStore.ts`
- Modify: `apps/desktop/src/Editor.ts:292-299`
- Modify: `apps/desktop/src/useDocumentStats.ts`
- Modify: `apps/desktop/src/normalizationCoordinator.ts:185-205`
- Modify: `apps/desktop/src/documentViews.ts:90-145,157-200`
- Modify: `apps/desktop/src/editorRegistry.ts:85-145,160-210`
- Modify: `apps/desktop/src/appTabs.ts:70-135,245-265`
- Modify: `apps/desktop/src/pasteBookmark.ts:16-45`
- Modify: `apps/desktop/test/documentStore.test.ts`, `apps/desktop/test/App.renderPerf.test.tsx`, `apps/desktop/test/editorRegistry.test.ts`, `apps/desktop/test/pasteBookmark.test.ts`

**Interfaces:** Keep `store.subscribe` firing on both channels (`documentStore.test.ts:82-96`, `outlineController.ts:185`) while React selector hooks (`useWorkspace`, `useDirtyTabIds`, `useActiveTabDoc`, etc.) subscribe strictly to `stateListeners`. Delete dead `useDocVersion`. Keep `store.docs().has(id)` instead of adding a redundant `hasTabDoc` method.

- [ ] **Step 1:** Add failing tests for:
  - `bumpDocVersion` waking zero React selector hooks (`useWorkspace`, `useDirtyTabIds`, `useActiveTabDoc`, etc.) while still notifying `store.subscribe`;
  - `useDocumentStats` attaching zero doc/version listeners during safe-mode edits when unrequested, and resetting `statsRequested` on tab switch (`workspace.activeId`);
  - Clean tab with pending unmaterialized edits (`materializer.hasPending(tabId) === true`) NOT being evictable;
  - Clean large tab (`doc.length > MAX_DETACHED_STATE_CHARS = 2_000_000`) dropping `detachedState` on eviction while retaining `detachedDoc`, `wasLive` (including `wasLive === false` Source mode!), selection, and `scrollTop` on revive;
  - `pasteBookmark` returning the identical `Map` reference on empty no-op transactions (zero `new Map` allocation) and surviving unrelated `transaction.reconfigured` (e.g., spellcheck/policy toggle).
- [ ] **Step 2:** Split `DocumentStore` internal React hook subscriptions onto `stateListeners` while keeping `store.subscribe` notified on both `stateListeners` and `versionListeners`, delete dead `useDocVersion`, and make `setTabDoc` update `dirtyTabSet` incrementally (guarding tabs not yet in `currentWorkspace.tabs`, preserving `workspace.tabs` order and `NO_TABS` identity, and keeping full recompute in `setWorkspace` and `deleteTabDoc`).
- [ ] **Step 3:** Gate `Editor.ts:298` `reportStatus` on `update.docChanged || update.selectionSet || modeChanged`; make `useDocumentStats` track `requestedForTabId === workspace.activeId` via `useWorkspace(store)` and pass `NOOP_SUBSCRIBE` when `safeMode && !statsRequested`; add a GC-safe `WeakMap<Text, string>()` flatten helper shared between `documentViews.ts` materializer and `normalizationCoordinator.ts:191` (never a strong single-slot reference that leaks 50 MiB strings after tab close).
- [ ] **Step 4:** Add `!materializer.hasPending(tabId)` to `appTabs.ts::isEvictable`; give `editorRegistry.evictOverBudget` a lazy flush check so clean already-stored tabs skip `doc.toString()` and redundant `bumpDocVersion`; drop `detachedState` above `MAX_DETACHED_STATE_CHARS = 2_000_000` while retaining `detachedDoc?: Text` (passed into `revive`'s `create` callback so 50 MiB tabs skip synchronous `split(/\r\n?|\n/)`) plus `wasLive`/`anchor`/`head`/`scrollTop`, and dispatch `setLivePreview(false)` in `editorRegistry.ts::restore` when `state.wasLive === false`; fix falsy `||` at `appTabs.ts:111,256` with `store.docs().has(id)`.
- [ ] **Step 5:** Short-circuit no-op `pasteBookmark.ts` updates before `new Map(value)` and remove the `transaction.reconfigured` clear (`setState` still resets via `create()`).
- [ ] **Step 6:** Run Batch 2 Gate.

### Batch 2 Stop/Go Gate
```sh
pnpm check:quality
pnpm test engine
pnpm --filter @omd/engine perf:gate
pnpm --filter @omd/engine bench
pnpm test desktop
pnpm build:web
```
All performance budgets, render-perf invariants, and eviction tests green.

---

## Batch 3: Zero-Burden Search & Editing Ergonomics

### Task 3.1: Unify search on `currentDocumentSearch` + chunked count + viewport highlights + regex Worker

**Files:**
- Modify: `apps/desktop/src/currentDocumentSearch.ts`
- Modify: `apps/desktop/src/searchRegex.worker.ts`
- Create: `apps/desktop/src/searchWorkerClient.ts`
- Modify: `apps/desktop/src/useFindReplace.ts`
- Modify: `apps/desktop/src/FindBarHost.tsx`
- Modify: `apps/desktop/src/FindReplaceBar.tsx`
- Modify: `apps/desktop/src/AppCanvas.tsx:105-125`
- Modify: `apps/desktop/src/Editor.ts`
- Create: `apps/desktop/src/searchHighlight.ts`
- Modify: `apps/desktop/src/styles.css` (add `--omd-search-*` tokens to both `html[data-theme="light"]` and `html[data-theme="dark"]` blocks, preserving `selectionTheme.test.ts` formatting)
- Modify: `apps/desktop/src/i18n/messages/en.ts`, `apps/desktop/src/i18n/messages/zh.ts`
- Create: `apps/desktop/test/searchHighlight.test.ts` (do NOT add tests to 795-line `Editor.test.ts`)
- Modify: `apps/desktop/test/currentDocumentSearch.test.ts` (including updating `:499-505` for `$<name>`), `apps/desktop/test/FindBarHost.test.tsx`, `apps/desktop/test/FindReplaceBar.test.tsx`, `apps/desktop/test/App.test.tsx:948-996` (**zero net added lines** — keep `<= 1384` lines!), `apps/desktop/test/i18nParity.test.ts`

**Interfaces:** Store `readonly doc: Text` on `SearchMatch` for cross-tab/reload identity and expose reactive `activeMatch` from `useFindReplace`. Keep `realTextDoc(view) === null` string fallback for fake-doc harness tests (if wrapping fallback strings in `Text`, split lines via `Text.of(text.split(/\r\n?|\n/))`, never `Text.of([text])`). Derive `getView` (`() => props.registry.getActiveView()`) and `isReadOnly` (`Boolean(props.activeView?.state?.readOnly)`) inside `AppCanvas.tsx` without adding props or lines to 497-line `App.tsx`.

- [ ] **Step 1:** Add failing tests (in `FindBarHost.test.tsx` / `searchHighlight.test.ts` / `currentDocumentSearch.test.ts`, keeping `App.test.tsx <= 1384` lines) for:
  - Named capture group `$<name>` in `currentDocumentSearch.ts::expandReplacement` (`match.groups[name] ?? ""` when `match.groups !== undefined`, literal `"$<name>"` when `match.groups === undefined`, while keeping `` $` `` and `$'` literal);
  - Cross-tab / post-reload match invalidation via `state.doc` identity;
  - Normal-mode `replaceEvery` producing a minimal `ChangeSet` (not `{ from: 0, to: doc.length }`), zero `doc.toString()` on real `Text`, and capping `buildReplaceAll` at `MAX_REPLACE_ALL_MATCHES = 100_000` on large writable docs;
  - `FindBarHost` small-doc (`<= 64 KiB` non-safe) exact reactive `N / M` ordinal (`"0 of M"` before first jump → `"1 of M"` on Next) vs large/safe-mode async `startSearchCount` (`…` → `"{total} matches"` / `"{cap}+"`, never `"0 of N"`), plus `App.test.tsx:963` updated in-place to the new Safe Mode async count contract while preserving fake-doc `App.test.tsx:992/994`;
  - Safe-mode regex routed through `searchWorkerClient.ts` + `searchRegex.worker.ts` (chunked `Text` transfer without `doc.toString()`, `next`/`prev`/`anchor`/wrap-around, capture `groups`, injectable worker factory for Vitest `happy-dom`, and timeout `terminate()`);
  - `searchHighlight.ts` skipping main-thread `RegExpCursor` in Safe Mode regex (never freezing on `(a+)+$`), skipping passive rescans on `selectionSet`, clamping viewport scans to `MAX_HIGHLIGHT_SCAN_CHARS = 256 * 1024`, and clearing outgoing tab highlights via a `null` effect (never boolean `false`);
  - HUGE read-only disabling Replace inputs/buttons in `FindReplaceBar`;
  - `FindReplaceBar` ignoring `Enter`/`Escape` while `isComposing || keyCode === 229`.
- [ ] **Step 2:** Extend `expandReplacement` for `$<name>`, add `doc: Text` identity validation on `SearchMatch`, cap `buildReplaceAll` at `MAX_REPLACE_ALL_MATCHES = 100_000`, expose reactive `activeMatch` state, and unify `useFindReplace.ts` (`goFind`, `replaceCurrent`, `replaceEvery`) onto `currentDocumentSearch.ts` whenever `realTextDoc(view) !== null`, resetting active match on tab switch.
- [ ] **Step 3:** Upgrade `searchRegex.worker.ts` + `searchWorkerClient.ts` (standard `new Worker(new URL("./searchRegex.worker.ts", import.meta.url), { type: "module" })`, never `?worker&inline` blob URLs; chunked per-`(tabId, doc)` text sync; `next`/`prev`/`anchor`/`groups` + timeout termination + injectable factory for Node tests); wire `searchCountJob.ts` and Safe Mode regex worker into `FindBarHost` / `useFindReplace`; add i18n keys (`find.status.counting`, `find.status.total`, `find.status.capped`, `find.status.regexTimeout`, `find.replaceAllCapped`, `find.readOnlyHint`) in `en.ts` and `zh.ts`.
- [ ] **Step 4:** Implement `searchHighlight.ts` (O(1) `Decoration.none` when closed/empty; `collectViewportMatches(..., limit = 1000)` clamped to `MAX_HIGHLIGHT_SCAN_CHARS = 256 * 1024` on `viewportChanged`/`docChanged`/query effect only—never on `selectionSet`, and never main-thread `RegExpCursor` when `safeMode && regexp`; `null` clear effect across tab switches), mount in `Editor.ts`, add light/dark `--omd-search-*` tokens in `styles.css`, and add the IME 229 guard + read-only Replace disable in `FindReplaceBar.tsx`.
- [ ] **Step 5:** Run all desktop search/App/i18n/`selectionTheme` tests and verify `apps/desktop/test/viteChunks.test.ts` + `pnpm check:quality` + `pnpm build:web` (confirming worker bundling has zero Rollup warnings).

### Task 3.2: Polish `caretClamp`, `autoPair`, formatting commands & paste boundaries

**Files:**
- Modify: `packages/engine/src/navigation/caretClamp.ts`
- Modify: `apps/desktop/src/Editor.ts` (optional macOS `Cmd+ArrowLeft` clamp via `isMacOS()`)
- Modify: `packages/engine/src/format/autoPair.ts`
- Modify: `packages/engine/src/format/inlineCommands.ts`, `packages/engine/src/format/blockCommands.ts`, `packages/engine/src/format/codeLines.ts`, `packages/engine/src/format/lists.ts`, `packages/engine/src/format/tableKeymap.ts`, `packages/engine/src/format/linkCommand.ts`
- Modify: `packages/engine/src/paste/blockBoundaries.ts:79-86`
- Modify: `packages/engine/test/caretClamp.test.ts`, `packages/engine/test/autoPair.test.ts`, `packages/engine/test/formatInline.test.ts`, `packages/engine/test/formatBlock.test.ts`, `packages/engine/test/codeLines.test.ts`, `packages/engine/test/enter-ownership.test.ts`, `packages/engine/test/formatLink.test.ts`, `packages/engine/test/pasteBlockBoundaries.test.ts` (or matching paste test)

- [ ] **Step 1:** Add failing tests for:
  - `caretClamp` doing nothing in Source mode (`isLivePreview === false`), allowing drag-selection starting in the left margin in Live mode, and preserving `goalColumn` without double-dispatch flicker;
  - `autoPair` skipping escaped closer (`\)`), typing over single-tick `InlineCode` (`closeMark` length `=== 1`) and single-`$` `InlineMath` (`InlineMathMark` length `=== 1`), **not** half-skipping into multi-backtick ```` ``a`` ```` closers (preventing ```` ``a`b` ```` corruption), and Unicode apostrophe (`l'été`);
  - `Shift-Tab` consuming focus at top-level list item, 0-indent code line, and table cell `(0, 0)` (while keeping `readOnly` returning `false`);
  - `stackInline` preserving collapsed caret and `wrapInside` validating `canWrapInline`;
  - `toggleUnorderedList` stripping `- [ ] ` cleanly, multi-line heading/list toggles skipping blank lines;
  - `outdentCodeLineSpec` stripping one `\t` (not two), `exitCodeBlockSpec` removing only an exit-created blank line (preserving pre-existing blank lines);
  - `insertLink` prefixing `https://` on `www.*` href only and escaping `[`/`]`/`\` in label;
  - `blockBoundaries.ts:79-86` avoiding triple newlines and ensuring blank line after opaque blocks.
- [ ] **Step 2:** Implement the targeted fixes above (keep `dispatchSpec` wrappers explicit where consume-on-null or `isolateHistory` semantics intentionally differ).
- [ ] **Step 3:** Run engine format, navigation, autoPair, and paste tests.

### Task 3.3: Fix `tightSelection.ts`, tab scroll restore, `tabSize` hot-swap, jumps & clipboard paste

**Files:**
- Modify: `apps/desktop/src/tightSelection.ts` (keep `<= 500` lines; extract small baseline helper if needed)
- Modify: `apps/desktop/src/Editor.ts`
- Modify: `apps/desktop/src/editorRegistry.ts`, `apps/desktop/src/appTabs.ts`, `apps/desktop/src/documentViews.ts`, `apps/desktop/src/useAppChrome.ts`, `apps/desktop/src/useShellEffects.ts`, `apps/desktop/src/appSessionInit.ts`, `apps/desktop/src/useAppLifecycleEffects.ts`, `apps/desktop/src/useDocumentCoordinators.ts`, `apps/desktop/src/documentScaleRegistry.ts`
- Modify: `apps/desktop/src/clipboardPaste.ts`
- Create: `apps/desktop/test/Editor.tabSize.test.ts` (keep `Editor.test.ts` at `<= 795` lines)
- Modify: `apps/desktop/test/tightSelection.test.ts` (keep `< 800` lines), `apps/desktop/test/editorRegistry.test.ts`, `apps/desktop/test/clipboardPaste.test.ts`, `apps/desktop/e2e/app-flows.spec.ts` (or dedicated tab-scroll e2e spec)

- [ ] **Step 1:** Add failing tests for:
  - `tightSelection` heterogeneous line padding (blockquote/list first line must not shift plain paragraph `leftSide`, while preserving bare `.cm-line` padding tests at `tightSelection.test.ts:450-495` and avoiding `.omd-li-\d` per `listDepthStyles.test.ts`) and mid-line hidden-range fallback starting at `start` (not `line.from`);
  - Saving outgoing `view.scrollDOM?.scrollTop` synchronously **before** `commitWorkspace` hides the tab, and restoring incoming `scrollTop` in a `useLayoutEffect` on `activeTabId` **after** React clears `host.hidden = false` (plus a real-browser Playwright assertion, since `happy-dom` does not clamp `scrollTop` on `display: none` hosts);
  - Hot-updating `tabSize` on initial startup settings load (`appSessionInit.ts` / `useAppLifecycleEffects.ts`), live settings save (`useAppChrome.ts`), and revived views (`documentViews.ts::syncEditorSettings`) via `tabSizeCompartment`;
  - Per-tab `largeDocNotice` surviving tab switch and triggering when typing past `LARGE_DOC_LINES`;
  - `jumpPending` carrying target tab/path + `scrollIntoView: true` + line clamp, and `resetTabDocument` committing full state and returning `true` on evicted (`!view && registry.isEvicted(id)`) tabs (with `advanceDocumentIdentity`, `resetLiveBytes`, and `docText` stashing) while still returning `false` on pre-mount startup tabs (`!view && !registry.isEvicted(id)`);
  - `clipboardPaste`: `pasteFromSystemClipboard` honoring `shouldUsePlainText`, blocking image paste when `forcePlain` is true, surfacing `diagnostics` before early return, rAF+timeout race for background windows, clearing `contextMenuTarget` on `docChanged`, and localizing L219.
- [ ] **Step 2:** Implement each fix cleanly: sample plain `.cm-line:not(.omd-li):not(.omd-quote-in-li):not([class*="omd-blockquote"])` in `tightSelection.ts` (keeping the `Ported from @codemirror/view 6.43.15` header, `view.documentTop`, and `<= 500` line target intact); mount `tabSizeCompartment` unconditionally in `Editor.ts` and sync on startup/save/revive; guard `view.scrollDOM?.scrollTop` for `appHarness` fake views and restore in `useLayoutEffect` after `hidden` clears.
- [ ] **Step 3:** Run desktop unit tests and `pnpm check:quality`.

### Task 3.4: Session-bounded math popup undo aligned with outer `EditorView` history

**Files:**
- Modify: `packages/engine/src/decorations/widgets/math.ts:1-87,182-214,255-343`
- Modify: `packages/engine/test/mathPopup.test.ts`

- [ ] **Step 1:** Add failing tests in `mathPopup.test.ts` with outer `history()` mounted:
  - Edit inside popup, press `Mod-z` inside popup, close popup, press `Mod-z` in outer editor—assert undo does NOT invert/re-apply the undone LaTeX;
  - Type prose in outer editor (or create `$$\nx\n$$` in source and move caret out), open popup, press `Mod-z` repeatedly inside popup—assert inner `Mod-z` stops at the popup-open baseline, NEVER undoes outer prose behind the popup, NEVER moves outer selection into `MathBlock` (which would synchronously unmount `MathBlockWidget` and destroy `inner`), and restores the inner caret accurately, while keeping the no-outer-history test green.
- [ ] **Step 2:** Keep inner `history()` owning per-edit undo/redo and inner caret restoration while the popup is open; isolate/coalesce the popup session's `applyDraft` writes into one session-scoped outer history group (and avoid redundant outer history entries when inner undo returns to the popup-open baseline `src`, using an annotation so `updateDOM` never clobbers inner selection during inner-driven syncs). Replace `setTimeout(50)` `pointerInPopup` with `pointerdown`/`pointerup` pairing; handle missing layout in `clickRatioOffset` cleanly.
- [ ] **Step 3:** Run Batch 3 Gate.

### Batch 3 Stop/Go Gate
```sh
pnpm check:quality
pnpm test engine
pnpm test desktop
pnpm build:web
PW_PORT=9431 pnpm test:e2e
```
Verify real-browser selection, tab `scrollTop` across `hidden` toggles, light/dark search match contrast, Safe Mode regex worker timeout, IME composition in Find bar, and math popup undo.

---

## Batch 4: Table Direct-Edit Polish & Module Consolidation

> **Strict internal order:** Task 4.1 (per-view isolation) MUST precede Task 4.2 (shared drag controller), which precedes Task 4.3 (table/ordered splits).

### Task 4.1: Move cross-view globals to per-`EditorView` `WeakMap`s

**Files:**
- Modify: `packages/engine/src/decorations/blockSelectionOverlay.ts`
- Modify: `packages/engine/src/decorations/blockWidget.ts`
- Modify: `packages/engine/src/decorations/widgets/tableCellEdit.ts`
- Modify: `packages/engine/test/view.test.ts` (or new `packages/engine/test/multiViewIsolation.test.ts`)

- [ ] **Step 1:** Add failing test mounting two live `EditorView` instances side-by-side with identical code/table Markdown, verifying covered overlays and active drag guards in View A never affect View B, while stub-view unit tests (`widget.toDOM({} as EditorView)` / `widget.destroy(dom)`) remain green.
- [ ] **Step 2:** Scope `liveWraps` (`WeakMap<EditorView, Map<BlockWidget, HTMLElement>>` paired with a `WeakMap<BlockWidget, EditorView>` reverse lookup so zero-arg `WidgetType.destroy(dom)` → `unregisterBlockWidget(this)` cleans up without a `view` parameter, falling back safely for stub views without `view.dom`) and `tableSelectionDragActive` (`WeakSet<EditorView>`); keep `liveRanges` as `WeakMap<HTMLElement, { from: number; to: number }>` (already DOM-scoped); pass `view` into `findWrap` and assert `w.constructor === widget.constructor && (!view.dom || view.dom.contains(dom))`. Keep `blockWidgetMouseSelection` creating its style at `mousedown` (do not return `null`).
- [ ] **Step 3:** Run engine widget & view tests.

### Task 4.2: Unify Code & Table drag state machines and deduplicate geometry helpers

**Files:**
- Create: `packages/engine/src/decorations/widgets/blockDragController.ts`
- Modify: `packages/engine/src/decorations/widgets/codeSelection.ts`, `packages/engine/src/decorations/widgets/tableSelection.ts`
- Modify: `packages/engine/src/decorations/widgets/codeSelectionRects.ts`, `packages/engine/src/decorations/widgets/tableSelectionRects.ts`, `packages/engine/src/decorations/widgets/tableCell.ts`, `packages/engine/src/decorations/widgets/tableCellHit.ts`
- Modify: `packages/engine/test/codeSelection.test.ts`, `packages/engine/test/tableSelection.test.ts`

- [ ] **Step 1:** Add failing test proving inner element `blur` does not abort an active `CodeWidget` drag (fixing `codeSelection.ts:474,502` capturing `blur` drift).
- [ ] **Step 2:** Extract per-view `startBlockSelectionDrag` using non-capturing `window.addEventListener("blur", ...)` while preserving code's no-collapsed-promotion guard and table's `onPromote`/`startImmediately` hooks.
- [ ] **Step 3:** Deduplicate `domCaretPoint`, `pointerOffset`, `clipRect`, `contentStart`, and `tableCellElements`/`tableCellDataRows`; replace `tableSelection.ts`'s full-flush `defaultAlignCache` with `cache/boundedLru.ts`.
- [ ] **Step 4:** Run code and table selection tests.

### Task 4.3: Split oversized modules (`table.ts`, `tableCellEdit.ts`, `ordered.ts`) & finish table cell UX

**Files:**
- Create: `packages/engine/src/decorations/widgets/tableDomRegistry.ts`, `packages/engine/src/decorations/widgets/tableInputController.ts`, `packages/engine/src/decorations/widgets/tableToolbar.ts`
- Create: `packages/engine/src/decorations/widgets/tableCellProjection.ts`, `packages/engine/src/decorations/widgets/tableCaretFollower.ts`
- Create: `packages/engine/src/lists/orderedPlugin.ts`
- Modify: `packages/engine/src/decorations/widgets/table.ts`, `packages/engine/src/decorations/widgets/tableCellEdit.ts`, `packages/engine/src/decorations/widgets/tableCellKeys.ts`, `packages/engine/src/navigation/blockEntry.ts`, `packages/engine/src/lists/ordered.ts`
- Modify: `packages/engine/test/tableDirectEdit.test.ts`, `packages/engine/test/tableCellEdit.test.ts`, `packages/engine/test/tableUpdateDOM.test.ts`, `packages/engine/test/blockEntry.test.ts`, `packages/engine/test/view.test.ts`, `packages/engine/test/orderedRenumberPerf.test.ts`

- [ ] **Step 1:** Add failing tests for:
  - Multiline paste inside table cell `<input>` converting newlines to `<br>` and escaping `|` via `escapeTableCellValue`/`sanitizeCellInsert`;
  - `onCompositionEnd` dispatching one combined transaction;
  - `Escape` leaving outer selection anchored at the table (no scroll jump on next keystroke);
  - `ArrowUp` from below a tall table scrolling to the bottom row and dispatching only one `beginTableEdit`;
  - Local/relative image inside editable cell using `owner.resolveSrc`;
  - `ArrowLeft`/`ArrowRight` in a cell with `**bold**` skipping zero-width hidden `*Mark` offsets (no dead keypresses);
  - `syncEditableCell` skipping DOM rebuild when `(source, selStart, selEnd, composing, resolveSrc, resolveReference, readOnly)` is unchanged;
  - `view.test.ts` `exceptionSink` smoke test for split modules.
- [ ] **Step 2:** Extract `tableDomRegistry.ts` first (preventing circular imports), then `tableInputController.ts` and `tableToolbar.ts` (preserving `activeTableInputControllerCountForTest` re-export in `table.ts`); bring `table.ts` down from 776 to `<= 500` lines.
- [ ] **Step 3:** Split `tableCellEdit.ts` (652 lines) into `tableCellProjection.ts` + `tableCaretFollower.ts` + slim `tableCellEdit.ts`, applying the `resolveSrc`, zero-width mark skip, and `syncEditableCell` cache fixes.
- [ ] **Step 4:** Split `ordered.ts` (543 lines) into `ordered.ts` (pure labels/state machine, `<= 380` lines) + `orderedPlugin.ts` (`orderedRenumber` ViewPlugin keeping its `STEADY_EDIT_SCAN_MARGIN_CHARS = 2_048` bounded scan so deleting prose between two ordered lists still renumbers the merged list), preserving all `lists/ordered.ts` and `index.ts` exports.
- [ ] **Step 5:** Run `pnpm check:quality` and full engine test suite.

### Task 4.4: Unify `imagePaste.ts` onto `pasteJob.ts` + i18n

**Files:**
- Modify: `apps/desktop/src/pasteJob.ts`
- Modify: `apps/desktop/src/imagePaste.ts`
- Modify: `apps/desktop/src/Editor.ts:256-260`
- Modify: `apps/desktop/src/documentViews.ts:139-146`
- Modify: `apps/desktop/src/i18n/messages/en.ts`, `apps/desktop/src/i18n/messages/zh.ts`
- Modify: `apps/desktop/test/imagePaste.test.ts`, `apps/desktop/test/i18nParity.test.ts`

- [ ] **Step 1:** Extend `runPasteJob` with optional `ranges` override (for drop coordinates) and safe fallback for `appHarness.ts` fake views lacking `selection.ranges` / `pasteBookmarkExtension`; wire `getTabId` in `Editor.ts:256-260` and `documentViews.ts:139-146`.
- [ ] **Step 2:** Upgrade `imagePaste.test.ts` to real `EditorState` (with `pasteBookmarkExtension`) and add failing tests for two consecutive image drops both succeeding in order, nested `.cm-editor` drop ignored, read-only drop returning `true` after `preventDefault` without calling `onError`, open file picker `pick()` not blocking concurrent pastes on the view queue, mid-flight cancellation discarding `batchId` and reporting localized errors, and localized error strings.
- [ ] **Step 3:** Remove `imagePaste.ts`'s private `pasteQueues`, keep `await pick()` outside `runPasteJob` in `pickAndInsertImage`, route `insertImageFile` through `runPasteJob` + `pasteBookmark.ts` (preserving `store.discard(batchId)` and localized `options.onError(...)` on mid-flight `cancelled` targets while keeping pre-flight `readOnly` silent), add nested `.cm-editor` guard in `handleImageDrop`, and move all 10 hardcoded English error messages to `en.ts`/`zh.ts` (interpolating `MAX_IMAGE_BYTES`).
- [ ] **Step 4:** Run `imagePaste.test.ts`, `i18nParity.test.ts`, and `crossLayerConstants.test.ts`.

### Task 4.5: Documentation Maintenance & Final Verification

**Files:**
- Modify: `packages/engine/src/decorations/AGENTS.md`, `packages/engine/src/format/AGENTS.md`, `apps/desktop/AGENTS.md`
- Modify: `docs/memory/gotchas-engine.md`, `docs/memory/gotchas-desktop.md`, `docs/memory/known-gotchas.md`
- Modify: `docs/manual-qa.md`

- [ ] **Step 1:** Update domain `AGENTS.md` files for new module layout (`tableDomRegistry`, `tableInputController`, `tableToolbar`, `tableCellProjection`, `tableCaretFollower`, `blockDragController`, `orderedPlugin`, `searchHighlight`, `searchWorkerClient`), removed `useDocVersion`, and updated invariants (`blockSpecs`, per-view isolation, unified search, `MAX_DETACHED_STATE_CHARS` Undo-history boundary + retained `detachedDoc`).
- [ ] **Step 2:** Record verified reusable traps in `gotchas-*.md` + `known-gotchas.md` (`img.replaceWith` detaching `WidgetTile.dom`, `display: none` zeroing `scrollTop` unless restored in `useLayoutEffect`, capturing `blur` breaking drag, per-state `searchRevisionField` cross-tab collision, removed `useDocVersion`).
- [ ] **Step 3:** Add manual QA checklist items for read-only Find/Replace/Cut, Source-mode `caretClamp`, large-doc regex Worker timeout, light/dark search highlights, and math popup undo.

---

## Module Size Budget

| File | Current Lines | Post-Plan Target | Status |
| --- | ---: | ---: | --- |
| `packages/engine/src/decorations/widgets/table.ts` | 776 | ~450 | `<= 500` |
| `packages/engine/src/decorations/widgets/tableCellEdit.ts` | 652 | ~210 | `<= 500` |
| `packages/engine/src/lists/ordered.ts` | 543 | ~360 | `<= 500` |
| `packages/engine/src/decorations/widgets/codeSelection.ts` | 506 | ~330 | `<= 500` |
| `apps/desktop/src/App.tsx` | 497 | 497 | `<= 500` (frozen) |
| `packages/engine/src/decorations/build.ts` | 494 | <= 500 | `<= 500` |
| `packages/engine/src/decorations/widgets/tableSelection.ts` | 493 | ~350 | `<= 500` |
| `apps/desktop/src/tightSelection.ts` | 489 | <= 495 | `<= 500` |
| `apps/desktop/test/Editor.test.ts` | 795 | 795 | `<= 800` (new tests in sibling files) |
| `packages/engine/test/snapshot.test.ts` | 944 | 944 | `<= 944` (baseline frozen; in-place only) |
| `apps/desktop/test/App.test.tsx` | 1384 | <= 1384 | `<= 1384` (`HEAD` base frozen) |

---

## Final Verification Gate

Run after all four batches complete:

```sh
pnpm check:quality
pnpm --filter @omd/engine perf:gate
pnpm --filter @omd/engine bench
pnpm verify
PW_PORT=9431 pnpm test:e2e
git diff --check
```

### Real-Window Manual Acceptance
1. **HUGE (>50 MiB) read-only protection:** Verify Replace UI is disabled, menu Cut and table selection typing do not mutate the buffer, and pathological regex queries time out cleanly without UI freeze.
2. **Code & table drag fidelity:** Click and drag inside a 200-line Shiki code block and drag outside-in from prose across code/table blocks; confirm smooth interaction and byte-exact Markdown copy.
3. **Multi-tab lifecycle & settings:** Open 10+ tabs including large files (and a >2M-char Source-mode tab), switch back and forth after background eviction, verify `scrollTop` + Source-mode restoration, bounded heap, live + startup `tabSize` (2 ↔ 4), and Safe Mode exit on `Cmd/Ctrl+O` small file or `Reload disk`.
4. **IME, Search, Math & Table editing:** Confirm CJK IME Enter/Escape in Find/Replace, light/dark viewport match contrast, session-bounded `Cmd/Ctrl+Z` inside/outside math popup (never undoing outer prose while open or double-inverting after close), and local image + multiline `<br>` paste + arrow navigation in table cells.
