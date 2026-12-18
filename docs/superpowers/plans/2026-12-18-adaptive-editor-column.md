# Adaptive Editor Column Implementation Plan (#121)

> **For agentic workers:** execute task by task in order. Steps use checkbox (`- [ ]`) syntax. Each task ends in one conventional commit (`.githooks/commit-msg` enforces the type prefix).

**Goal:** Replace the fixed 900px editor column with one adaptive column for all content, sized `clamp(54em, 76%, 76em)` plus 24px inline padding. Stop table cells from splitting words or wrapping short CJK headers.

**Spec:** [2026-12-18-adaptive-editor-column-design.md](../specs/2026-12-18-adaptive-editor-column-design.md)

**Issue:** #121 (正文两侧留白太多)

**Tech stack:** CodeMirror 6 theme (`Editor.ts`), desktop CSS (`styles.css`), Vitest (CSS/source contracts), Playwright real-Chromium geometry (`e2e/`).

## Global constraints

- **One column.** No block may be wider than `.cm-content`'s content box. No breakout, no negative inline margins, no per-block width rules.
- **No user setting.** Do not touch `UserSettings`, `SettingsModal`, menus, commands, or Rust.
- **Desktop owns this.** All width and wrapping rules live in `apps/desktop/src/styles.css` and the `Editor.ts` theme. The engine changes only an estimate constant (Task 5); no engine DOM or class changes.
- **Keep existing invariants.**
  - `.cm-content` padding stays exactly `16px 24px max(16px, 50vh)`. `tightSelection.ts` reads it with `parseInt`, and the heading badge (`.omd-h-active::before`) needs the 24px left padding.
  - No vertical margins on `.omd-block`.
  - `.editor-host .omd-table.omd-table-editing table { table-layout: fixed; }` stays.
  - Selectors inside `.editor-host` do not use `:has()`.
- **Custom CSS still wins.** The measure is exposed as `--omd-content-width`, so `load-css` users can override it.
- **Test first.** Per root `AGENTS.md`, write the regression tests first and watch them fail against the current code before changing production CSS.
- **Parallel work.** If other work is in flight, do this in `.worktrees/adaptive-column`. Never stash or reset someone else's WIP in the main checkout.

## File map

| File | Change |
| --- | --- |
| `apps/desktop/src/constants.ts` | Replace `CONTENT_MAX_WIDTH = 900` with `CONTENT_MEASURE = "clamp(54em, 76%, 76em)"` |
| `apps/desktop/src/Editor.ts` | `.cm-content` `maxWidth` → `min(100%, calc(var(--omd-content-width, CONTENT_MEASURE) + 48px))` |
| `apps/desktop/src/styles.css` | One `--omd-content-width` declaration in `:root` (drop the dark duplicate); table cell wrapping rules |
| `apps/desktop/test/crossLayerConstants.test.ts` | Replace the 900px drift test |
| `apps/desktop/test/Editor.test.ts` | Guard the new `maxWidth` declaration |
| `apps/desktop/test/blockWidgetLayout.test.ts` | Guard the table wrapping contract |
| `apps/desktop/e2e/fixtures/columnWidthDoc.ts` (new) | Comparison document: mixed CJK/English prose, a 9-column table, a URL/code table, a code block |
| `apps/desktop/e2e/app-harness.tsx` | `?scenario=column-width` seeds `welcome.md` with the fixture (+~6 lines; the file is 428 lines) |
| `apps/desktop/e2e/editor-column-width.spec.ts` (new) | Geometry and wrapping regression tests |
| `packages/engine/src/decorations/widgetHeights.ts` | Recalibrate `TABLE_CONTENT_WIDTH_PX` (Task 5) |
| Docs | Spec note, `docs/manual-qa.md`, `apps/desktop/AGENTS.md`, gotchas (Task 6) |

---

### Task 1: Column-width fixture and failing geometry tests

**Files:**
- Create: `apps/desktop/e2e/fixtures/columnWidthDoc.ts`
- Modify: `apps/desktop/e2e/app-harness.tsx`
- Create: `apps/desktop/e2e/editor-column-width.spec.ts`

**Interfaces:**
- Produces: `COLUMN_WIDTH_DOC: string`, exported from the fixture module.
- Produces: harness URL `/e2e/app-harness.html?scenario=column-width`. Without the parameter, the harness behaves exactly as today.

- [ ] **Step 1: Fixture.** Write `COLUMN_WIDTH_DOC` based on the prototype document (`width-proto.mjs`):
  - an H1 and a mixed CJK/English paragraph that is long enough to wrap;
  - the 9-column service table (服务名称 … 备注说明), with `PostgreSQL` and `Elasticsearch` cells and the headers `负责人` and `日均请求量`;
  - a second table with one cell holding a long bare URL link (`https://example.com/` + ~120 characters), and one cell holding a ~90-character unbroken inline-code token;
  - a short TypeScript code block;
  - a closing paragraph.
- [ ] **Step 2: Harness scenario.** In `app-harness.tsx`, read `params.get("scenario") === "column-width"` next to `isWindowsNestedScenario`. In the default branch, seed `WELCOME_PATH` with `COLUMN_WIDTH_DOC` instead of `WELCOME_DOC` when the scenario is active. Change nothing else.
- [ ] **Step 3: Spec helpers.** In `editor-column-width.spec.ts`, add:
  - `openScenario(page, { width, height, sidebar, outline })`: seeds `omd-sidebar-open` / `omd-outline-open` through `page.addInitScript`, then waits for `.omd-table table`.
  - `columnMetrics(page)`: returns `{ canvas, text, fontPx, contentLeft, contentRight }`. `canvas` is the active `.cm-scroller` `clientWidth`. `text` is the `.cm-content` width minus its computed inline padding.
  - `expectedText(canvas, fontPx) = Math.min(canvas - 48, Math.max(54 * fontPx, Math.min(0.76 * canvas, 76 * fontPx)))`.
- [ ] **Step 4: Write these tests.** All assertions are relative geometry with ±2px tolerance; no pixel snapshots.
  1. **Fluid middle.** At 1536×1000, file tree open, outline closed: `text ≈ expectedText(canvas, fontPx)`, and `text > 900`.
  2. **Sidebar response.** From the same start, `window.__omdAppTest.runMenuCommand("view-sidebar")`. The column grows by more than 100px, and `text ≈ expectedText` again.
  3. **Cap.** At 2560×1200, both sidebars hidden: `text ≈ 76 * fontPx`.
  4. **Narrow window.** At 900×800, sidebars hidden: `text ≈ canvas - 48`, and the scroller has no horizontal overflow (`scrollWidth <= clientWidth`).
  5. **Font size.** At 1920×1000, sidebars hidden, set `--omd-font-size: 20px` on `documentElement`: `text ≈ expectedText(canvas, 20)`, and `text / 20 >= 54`.
  6. **One column.** At 1536×1000: the 9-column table's `.omd-block-body` left and right edges equal the `.cm-content` content-box edges (±1px). The code block's `.omd-code` edges match as well. The scroller has no horizontal overflow.
  7. **No mid-word split.** At 1280×1000, file tree open: for each of `PostgreSQL` and `Elasticsearch` in the 9-column table, a `Range` over the word yields client rects on a single line (one distinct `top`).
  8. **CJK headers.** Same viewport: the `th` cells for `负责人` and `日均请求量` each render on one line (content height < 1.5 × line height).
  9. **Long tokens.** At 1280×1000: the URL link cell's `scrollWidth <= clientWidth`, so the URL wraps. The table that holds the long code token scrolls inside its own `.omd-block-body` (`scrollWidth > clientWidth`). The editor scroller still has no horizontal overflow.
  10. **Edit stability.** Click a body cell of the 9-column table. Every `thead th` width stays within 1px of its pre-click value.
- [ ] **Step 5: Watch them fail.** Run `PW_PORT=9431 pnpm --filter @omd/desktop test:e2e e2e/editor-column-width.spec.ts`. Expected against current code:
  - fail: 1, 2, 3, 5, 7, 8, and 9 (the URL part);
  - pass: 4, 6, and 10 (guards for invariants that already hold).
  Record the actual results in the PR description. If any of 7–9 passes on the current code, tighten the viewport or fixture until it fails for the real reason.
- [ ] **Step 6: Commit.** `test(desktop): add adaptive column and table wrapping geometry specs`

---

### Task 2: Adaptive column

**Files:**
- Modify: `apps/desktop/src/constants.ts`
- Modify: `apps/desktop/src/Editor.ts`
- Modify: `apps/desktop/src/styles.css`
- Modify: `apps/desktop/test/crossLayerConstants.test.ts`
- Modify: `apps/desktop/test/Editor.test.ts`

**Interfaces:**
- Produces: `export const CONTENT_MEASURE = "clamp(54em, 76%, 76em)"`. Its doc comment states:
  - it is the text measure, excluding inline padding;
  - `%` resolves against `.cm-scroller` because `.cm-content` is its flex item;
  - it must match `--omd-content-width` in `styles.css`.
- Removes: `CONTENT_MAX_WIDTH`. After this task, nothing outside `widgetHeights.ts` comments refers to it.

- [ ] **Step 1: Unit tests first.**
  - `crossLayerConstants.test.ts`: replace "uses the approved 900px readable column width" with "editor column measure matches styles.css". It asserts that `CONTENT_MEASURE === "clamp(54em, 76%, 76em)"`, and that `STYLES_CSS` contains exactly one `--omd-content-width: clamp(54em, 76%, 76em);` declaration, located in the `:root, html[data-theme="light"]` block.
  - `Editor.test.ts`: next to the padding test, assert that the source contains `` maxWidth: `min(100%, calc(var(--omd-content-width, ${CONTENT_MEASURE}) + 48px))` ``. Keep the existing literal `padding` and `margin` assertions unchanged.
  - Run `pnpm test desktop` and confirm the two new assertions fail.
- [ ] **Step 2: `constants.ts`.** Replace the constant and its comment, as defined above.
- [ ] **Step 3: `Editor.ts` theme.** Import `CONTENT_MEASURE`. Set:
  ```ts
  maxWidth: `min(100%, calc(var(--omd-content-width, ${CONTENT_MEASURE}) + 48px))`,
  ```
  Add a one-line comment: `48px` is the 2 × 24px inline padding from the `padding` value above, which is `box-sizing: border-box`.
- [ ] **Step 4: `styles.css`.** In `:root, html[data-theme="light"]`, change the declaration to `--omd-content-width: clamp(54em, 76%, 76em);` and add a comment pointing to `CONTENT_MEASURE`. Delete the duplicate declaration in `html[data-theme="dark"]`. The width does not depend on the theme, and the dark element still matches `:root`.
- [ ] **Step 5: Verify.**
  - `pnpm test desktop`: all green, including `tightSelection.test.ts` and `blockWidgetLayout.test.ts`.
  - The e2e spec: tests 1–6 pass. Tests 7–9 still fail; Task 3 fixes them.
- [ ] **Step 6: Commit.** `fix(desktop): size the editor column adaptively from canvas and font size (#121)`

---

### Task 3: Table cells wrap at word boundaries

**Files:**
- Modify: `apps/desktop/src/styles.css` (the `.editor-host .omd-table th, .editor-host .omd-table td` block, around line 470)
- Modify: `apps/desktop/test/blockWidgetLayout.test.ts`

- [ ] **Step 1: Contract test first.** In `blockWidgetLayout.test.ts`, use `declarationBlocks(...)` to assert:
  - `.editor-host .omd-table th, .editor-host .omd-table td` declares `overflow-wrap: break-word` and does **not** declare `overflow-wrap: anywhere`;
  - `.editor-host .omd-table th` declares `word-break: keep-all`;
  - a link rule inside cells (`.editor-host .omd-table th a, .editor-host .omd-table td a`) declares `overflow-wrap: anywhere`;
  - the existing `table-layout: fixed` editing assertion is unchanged.

  Watch it fail.
- [ ] **Step 2: CSS.**
  - In the cell block, replace `overflow-wrap: anywhere;` with `overflow-wrap: break-word;`. Keep `word-break: normal`, `white-space: normal`, and `min-width: 0`.
  - Add `.editor-host .omd-table th { word-break: keep-all; }` next to the existing `th` rule.
  - Add `overflow-wrap: anywhere;` to the existing `.editor-host .omd-table th a, .editor-host .omd-table td a` rule.
  - Add a short English comment explaining why: `anywhere` lowers min-content, so the auto table layout splits words; `break-word` keeps them whole and still breaks a word that cannot fit on a line by itself.
- [ ] **Step 3: Verify.**
  - `pnpm test desktop`.
  - The full `editor-column-width.spec.ts`: all 10 pass.
  - The existing table e2e specs still pass: `table-cell-click`, `table-navigation`, `table-selection`, `table-selection-edit`, `table-source`, `table-toolbar`, `complex-table`, `list-depth`.
- [ ] **Step 4: Commit.** `fix(desktop): keep table words and CJK headers intact when wrapping (#121)`

---

### Task 4: Full verification and visual check

- [ ] `pnpm test`: quality, engine, desktop, and rust suites.
- [ ] `pnpm build:web`: zero Rollup warnings.
- [ ] `PW_PORT=9431 pnpm test:e2e`: full Playwright suite through the supervisor.
- [ ] Visual pass. Re-run the prototype screenshot script against the branch, with the variant CSS removed, at 1280 / 1536 / 1920 / 2560 and the sidebar states from the spec. Compare with the approved variant G sheets: same widths ±2px, and no visual regressions in headings, lists, quotes, code blocks, Mermaid, math, or images.
- [ ] No commit unless something had to be fixed.

---

### Task 5: Recalibrate the table height estimate (engine)

The estimator spreads the nominal column width across table columns to predict wrapped rows. It hardcodes `TABLE_CONTENT_WIDTH_PX = 850` with a comment referencing `CONTENT_MAX_WIDTH 900`. Estimates are replaced by measured heights after first paint, so this affects only scroll-thumb accuracy for unvisited tables.

**Files:**
- Modify: `packages/engine/src/decorations/widgetHeights.ts`
- Test: existing engine tests that use the table estimates

- [ ] **Step 1.** Start Vite (`PW_PORT=9431`) and run `node e2e/calibrate-heights.mjs` (1200px viewport). Record the measured table height against the estimate.
- [ ] **Step 2.** Set `TABLE_CONTENT_WIDTH_PX` to the representative text width of the new column at the calibration viewport (≈ `0.76 × 1200 − padding`, i.e. ~910px). Re-run the calibration and confirm the estimate is within a few percent.
- [ ] **Step 3.** Rewrite the comment around this constant in English (root language rule: translate the section you edit). Reference `CONTENT_MEASURE` in `apps/desktop/src/constants.ts` instead of the removed `CONTENT_MAX_WIDTH`.
- [ ] **Step 4.**
  - `pnpm test engine`. If any estimate test pins the old value, update it with the new calibration numbers in the test comment.
  - `pnpm test desktop` (engine changes require the desktop contract tests).
  - Optionally `pnpm --filter @omd/engine bench` to compare scroll benchmarks.
- [ ] **Step 5: Commit.** `perf(engine): recalibrate table height estimate for the adaptive column`

---

### Task 6: Documentation

- [ ] **Old spec.** In `docs/superpowers/specs/2026-09-01-editor-interaction-layout-reliability-design.md` §3.4, add one line: "Superseded by 2026-12-18-adaptive-editor-column-design.md."
- [ ] **`docs/manual-qa.md`, Rendering section.** Replace "宽窗口中，居中的可读列可达到 900px…" with English items (root rule: edited text is English). Check each on Windows, macOS, and Linux:
  - The column grows when the file tree or outline is hidden, and shrinks back when it is shown, with no horizontal page scroll at any window size.
  - On a wide window, the column caps at about 76 CJK characters per line. At 20px font, the column widens proportionally.
  - Prose, tables, and code blocks share the same left and right edges.
  - Table cells never split a word mid-way. Short CJK headers stay on one line. Long URLs wrap inside the cell. An unbreakable long code token scrolls inside the table, not the page.
  - Clicking into a table cell does not shift column widths.
- [ ] **`apps/desktop/AGENTS.md`, CodeMirror Host & CSS Rules.** Add one bullet "**One adaptive column**":
  - `.cm-content` width is `--omd-content-width` (`CONTENT_MEASURE`, drift-tested) plus the 24px padding;
  - every block stays inside it, with no breakout;
  - guarded by `e2e/editor-column-width.spec.ts`.
- [ ] **`docs/memory/gotchas-desktop.md` + one index line in `known-gotchas.md`.** Add the trap: "`overflow-wrap: anywhere` in auto-layout table cells splits ordinary words." It lowers min-content, so the table layout shrinks columns below word width. Use `break-word` for cells and keep `anywhere` only for URLs. Reference the #121 screenshots ("PostgreSQ/L").
- [ ] **Commit.** `docs: record adaptive editor column decision and QA (#121)`

---

## Risks and mitigations

| Risk | Mitigation |
| --- | --- |
| `%` in `max-width` resolves differently from the prototype's `76cqi` | Test 1 asserts the exact formula against `clientWidth`. If WebKit differs, add `container-type: inline-size` to `.cm-scroller` and switch to `76cqi`. Container queries need Safari 16+, so first confirm against Tauri's minimum macOS. |
| A long unbreakable token (inline code, a long CJK header) makes a table scroll horizontally | This is intended: the table scrolls inside `.omd-block-body` and the page stays still. Test 9 and manual QA cover it. |
| `word-break: keep-all` on a very long CJK header widens its column | Headers are short in practice. If it shows up in QA, scope `keep-all` to headers below a length threshold via the engine, or drop it. That is a follow-up, not a blocker. |
| Users with custom CSS that sets `--omd-content-width: 900px` now get a 948px box, because the variable now means text width excluding padding | Mention this in the release notes / CHANGELOG at release time. The difference is 48px. |
| Very wide lines when the font size is huge on ultrawide windows | The `76em` cap bounds characters per line regardless of font size. The `100%` term bounds the column to the canvas. |
| Table height estimate drift | Task 5 recalibrates it; the first paint corrects the estimate anyway. |

## Out of scope

- Table breakout and responsive font scaling (rejected in the prototype).
- Width settings, menu items, or commands.
- HTML/PDF/PNG export layout.
- Lists or blockquotes containing tables beyond the shared wrapping rules (they already inherit the column).

## Prototype reference

- Comparison report (local artifact, not committed): first round A–E, second round A/B/F/G.
- Prototype script: `width-proto.mjs`, a standalone Playwright script that injects variant CSS into `app-harness.html`. It is not committed. If a reusable audit is wanted later, port it to `apps/desktop/e2e/column-width-audit.mjs` using `withManagedChromium`.
