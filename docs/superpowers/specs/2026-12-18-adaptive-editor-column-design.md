# Adaptive Editor Column Design (#121)

Date: 2026-12-18

Status: Approved (direction and constants chosen from the real-browser prototype)

Supersedes: §3.4 "Widen the default readable column to 900px" of
[2026-09-01-editor-interaction-layout-reliability-design.md](./2026-09-01-editor-interaction-layout-reliability-design.md).

## 1. Problem

Issue #121 (Windows, v0.1.11): the body column leaves too much empty space on
both sides, and tables look squeezed. Investigation confirmed four causes:

1. **Fixed column.** `.cm-content` is capped at `900px` (`852px` of text after
   the `24px` inline padding) regardless of window size or sidebar state. Hiding
   the file tree and outline frees 460px of canvas, and none of it reaches the
   column. On a 1920px window with both sidebars hidden, each side is ~519px
   empty; on 2560px it is ~839px.
2. **Column ignores font size.** The cap is in `px`, so raising the font size
   from 16px to 20px drops a line from ~53 to ~43 CJK characters.
3. **Cells split words.** Table cells use `overflow-wrap: anywhere`. That value
   also lowers each cell's min-content size, so the auto table layout splits
   ordinary words mid-way ("PostgreSQ/L", "Elasticsear/ch") instead of giving the
   column more room.
4. **CJK headers wrap.** Short CJK headers such as 负责人 or 日均请求量 break
   between characters into two lines.

## 2. Decision

### 2.1 One column for all content

Prose, tables, code blocks, diagrams, and images share one column. Tables do
**not** break out wider than the prose. A breakout variant was prototyped and
rejected: a table much wider than the surrounding text looks disjointed.

### 2.2 The system decides the width; no user setting

No width preference, menu item, or command is added. Users who want something
else can still override `--omd-content-width` with custom CSS (`load-css`).

### 2.3 Column formula

The text measure (excluding the inline padding) is:

```css
clamp(54em, 76%, 76em)
```

- `54em` is the floor: 864px at 16px. This is never narrower than today's 852px.
- `76%` is the fluid part. Because `.cm-content` is a flex item of `.cm-scroller`,
  the percentage resolves against the editor canvas width, which already excludes
  any open sidebars. Hiding a sidebar widens the column immediately.
- `76em` is the cap: 1216px at 16px, about 76 CJK characters per line. The owner
  accepted this cap.
- `em` resolves against `.cm-content`'s own font size, so the whole column scales
  with the Font Size setting.
- `.cm-content` keeps `padding: 16px 24px max(16px, 50vh)`. Its `max-width` becomes
  `min(100%, calc(<measure> + 48px))`, so narrow windows still fill the canvas.

Prototype measurements (16px unless noted):

| Scenario | Today | New |
| --- | --- | --- |
| 1280 window, file tree open | 852px | 864px |
| 1536 window, file tree open | 852px | 970px |
| 1536 window, sidebars hidden | 852px | 1145px |
| 1920 window, tree + outline open | 852px | 1087px |
| 1920 / 2560 window, sidebars hidden | 852px | 1216px |
| 1920 window, sidebars hidden, 20px font | 852px (43 chars) | 1436px (72 chars) |

### 2.4 Tables wrap at word boundaries

- Cells use `overflow-wrap: break-word`. Words stay whole. A word is still broken
  if it cannot fit on a line by itself, but `break-word` does not shrink
  min-content, so the auto layout gives the column room first.
- Links inside cells keep `overflow-wrap: anywhere`, so a long URL wraps instead
  of forcing horizontal scroll.
- Header cells add `word-break: keep-all`, so short CJK headers stay on one line.
- If a table's min-content still exceeds the column, the existing
  `.omd-block-body { overflow-x: auto }` scrolls inside the table. The page itself
  never scrolls horizontally.
- While a cell is being edited, the existing `table-layout: fixed` plus the frozen
  `<colgroup>` from `freezeEditableTableColumns` keep the column widths stable.

## 3. Out of scope

- Table breakout and responsive font scaling. Both were prototyped and rejected
  for this release.
- HTML/PDF/PNG export widths. Export keeps its own stylesheet and settings.
- Code-block, Mermaid, and image sizing rules. These blocks already fit the column.

## 4. Platform notes

The formula uses only `clamp()`, `min()`, `calc()`, `%`, and `em`. Container query
units are not required, because `%` on a flex item of `.cm-scroller` resolves to the
same canvas width that `cqi` would. `Editor.ts` already ships `max()` in the same
declaration, so no new CSS capability is introduced for WebView2, WKWebView, or
WebKitGTK.

## 5. Verification summary

The implementation plan is
[2026-12-18-adaptive-editor-column.md](../plans/2026-12-18-adaptive-editor-column.md).
Width and wrapping are layout behaviors. They are proven in real Chromium (Playwright)
with relative geometry assertions, plus focused CSS-contract unit tests and a manual
QA pass on Windows, macOS, and Linux.
