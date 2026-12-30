# Image Sizing and Alignment Design

> **Status:** Approved (revision 3)
> **Scope:** `packages/engine/src/semantic` (image model, Markdown and HTML readers), `packages/engine/src/format/imageEdit.ts` (source planner), `packages/engine/src/decorations` (paragraph alignment, `imageControls`), `packages/engine/src/export` (WYSIWYG output), `apps/desktop/src` (one setting, styles, i18n)
> **Related:** [`packages/engine/AGENTS.md`](../../../packages/engine/AGENTS.md) §Semantic Projection, [`packages/engine/src/decorations/AGENTS.md`](../../../packages/engine/src/decorations/AGENTS.md) §Widget-Specific Invariants, [`packages/engine/src/format/AGENTS.md`](../../../packages/engine/src/format/AGENTS.md) §Formatting Commands

## Problem

Image-heavy notes and failure-analysis (FA) reports cannot control image width or alignment:

1. Markdown `![]()` carries no size and no alignment. `ImageParts` is `{ alt, src, title }`.
2. HTML `<img width="…">` already sizes correctly, and no HTML centering idiom renders. `align`/`style` attributes and `<p align>`, `<div align>`, `<center>` wrappers all fall back to raw source.
3. The only way to change layout is editing raw source.
4. Existing bug: `<img width="W" height="H">` stretches vertically when the column is narrower than `W`, because the height is pinned in pixels while `max-width: 100%` shrinks the width.

### Root cause

Item 1 is a symptom. The cause is structural: one image passes through about 14 independent projection sites (four preview DOM builders, nine export branches, the cell and complex-table models), and each one copies `src`/`alt`/`title`/`size` field by field. Size is optional at the seams (`ImageWidget(..., size = null)`, `imageHtml(..., size?)`, `CellNode.size?`), so a site that never passes it still compiles. Every Markdown path dropped size this way, including `tableCellProjection.renderImage`. Adding fields to the same seams would repeat the bug.

## Design Rules

1. **KISS.** Ship the smallest syntax and behavior surface that fixes FA reports. Everything else is a Non-Goal.
2. **Deep modules.** Five modules with small interfaces own all of the complexity. Callers pass whole values, never field lists.
3. **Zero side effects.** Readers and the planner are pure. Exactly one controller dispatches. A document that uses none of the new syntax, under default settings, renders and exports identically to today, apart from the bug fix in Problem item 4 (see [Behavior Change Ledger](#behavior-change-ledger)).

## Module Map

| Module | Interface | Hides |
| --- | --- | --- |
| `semantic/imageLayout.ts` (new) | `ImageAlign`, `SafeHtmlImgSize` and the existing size parsers and constants (moved from `htmlImg.ts`, names unchanged), `splitImageLabel`, `formatImageModifiers` | Token grammar, numeric bounds, canonical write order |
| `semantic/image.ts` | `ImageParts`, `imageParts(node, refs)`, `imageParagraph(node, refs)` | Label tail stripping, reference resolution, image-only paragraph test |
| `semantic/htmlImg.ts` | `parseSafeHtmlImgTag(raw)`, `parseSafeHtmlImageBlock(raw)` | Closed attribute and `style` grammar, wrapper grammar, attribute source spans |
| `format/imageEdit.ts` (new) | `planImageEdit(state, pos, edit)` | Node lookup, every source shape, paragraph fan-out, `<center>` normalization |
| `decorations/imageControls.ts` (new) | `imageControls()` extension, mounted by `editorExtensions()` | Hover overlay, drag, size badge, context menu, dispatch |

There are two projections, one per output, and both take `ImageParts` whole: `imageElement(parts)` in `decorations/widgets/image.ts` and `imageHtml(parts)` in `export/primitives.ts`.

## 1. One Image Model

```ts
export type ImageAlign = "left" | "center" | "right"

export interface ImageParts {
  readonly src: string
  readonly alt: string
  readonly title: string | null
  readonly size: SafeHtmlImgSize | null
  readonly align: ImageAlign | null
}

export interface SafeHtmlImg extends ImageParts {
  readonly loading: SafeHtmlImgLoading | null
  readonly decoding: SafeHtmlImgDecoding | null
  readonly attrs: readonly SafeHtmlImgAttr[]
}
```

- Every field is required, with no defaults and no optional parameters.
- Every type that carries an image embeds the model instead of copying fields:
  - `CellNode` is `{ type: "image" } & ImageParts`.
  - `ComplexTableInline` is `{ type: "image" } & ImageParts`, with `align` always `null`.
  - The `ImageWidget` constructor is `(parts, resolvedSrc)`.

  A site that drops a field becomes a compile error. This is the root-cause fix.
- **Preview projection:** `imageElement(parts, loadOptions): HTMLImageElement` is the single DOM constructor and sole owner of `img.width`, `img.height`, `style.width`, `style.height`, and `style.aspectRatio`. It sets class `omd-image`, `alt`, `title`, `data-omd-src`, and size, and wires `loading`/`decoding` hints, cached natural-dimension fallback, and `onload`/`onerror` handlers before assigning `img.src`. Cached dimensions and `onload` `naturalWidth`/`naturalHeight` writebacks run **only when `parts.size === null`** (while still populating `imageDimensionsCache`), so explicit dimensions can never be overwritten on load. It is called by `ImageWidget`, `HtmlImageBlockWidget`, `tableCellProjection` (both `Image` and `HTMLTag`), and the complex-table widget; nobody outside `imageElement` mutates image dimensions.
- **Export projection:** `imageHtml(parts)` stays the single emitter behind `safeExportImageSrc`. The rich path passes `{ ...parts, src: resolved }`.
- **Size rules (shared by both projections):**
  - Pixel width sets `width` plus `style.width` in px.
  - Percent width sets `style.width` in %. It resolves against the line, because `.omd-image-wrap` stays `display: inline` (an invariant).
  - `W×H` sets the `width`/`height` attributes plus `aspect-ratio: W / H; height: auto`, which fixes Problem item 4.
  - Height only: unchanged.

## 2. Syntax

### Markdown pipe modifiers (`splitImageLabel`)

- **Separator:** `|`, optionally preceded by one `\`. The same rule applies everywhere, so GFM table cells (`![a\|50%](x)`) need no context flag.
- **Scan:** read trailing segments right to left, accepting at most one size token and one alignment token:
  - Size: `400` or `400px` (1–10000), `50%` (1–100), `400x300` (both 1–10000).
  - Alignment: `left`, `center`, `right` (ASCII case-insensitive).
- **Stop:** stop at the first segment that is not an unused token. The alt text is the raw label before the matched suffix, decoded by `visibleInlineText`. `visibleInlineText` uses the same range, so outline and heading text never show modifiers.
- **Scope:** inline images and full references (`![alt|400][id]`). Shortcut and collapsed references keep CommonMark semantics, because their label is the reference key.
- **Canonical write order:** `![alt|center|400](src)`, with size last, because Obsidian reads only the final segment as size. Alignment and `%` are omd extensions; other renderers show a plain image with a slightly longer alt.

Examples:

- `![chip|400](a.png)`: alt `chip`, width 400px.
- `![A|B sample|center|50%](a.png)`: alt `A|B sample`, center, 50%.
- `![|400x300](a.png)`: empty alt, 400×300, aspect-locked.
- `![figure|wide](a.png)`: not a token, so alt stays `figure|wide`.

### HTML (`htmlImg.ts`)

Single `<img>` additions:

- `align="left|center|right"`. Any other value (`middle`, `top`, …) still rejects the tag, exactly as today.
- A `style` attribute that contains only `width`, `height`, and `zoom` declarations. `zoom` (`1%`–`100%` or `0.01`–`1`) becomes a percent width when no width is given. Declarations in `style` override the attributes. Any other property, comment, `url(`, `calc(`, or `!important` rejects the tag.
- `attrs` records the source span of every attribute, so the planner can edit one attribute without touching the others.

`parseSafeHtmlImageBlock` (for `HTMLBlock` only) accepts:

- a bare `<img>` (today's case), or
- `<center>…</center>`, `<p>…</p>`, or `<div>…</div>`, where the wrapper carries at most one `align="left|center|right"` attribute.

The block content must be 1–16 valid `<img>` tags separated only by whitespace and `<br>`, with at most 16 KiB in total. Anything else returns `null`, and the block stays raw source (today's behavior). The result is `{ tag, align, items: { parts, from, to }[], open, close }`. It rejects cheaply when the raw text has no `<img`, so `blocks.ts` calls it for every `HTMLBlock` before the table probe.

## 3. Alignment Is a Paragraph Property

CSS aligns blocks, not images, so alignment belongs to the block:

- **Image paragraph:** a `Paragraph` whose content (ignoring whitespace, soft or hard breaks, and quote marks) consists only of resolved `Image` nodes and safe `<img>` `HTMLTag`s, and whose first line shares no line with a `ListMark` (checked by line overlap, never by rejecting `ListItem` ancestors, so standalone continuation paragraphs inside a list item still align while `- ![](a.png)` keeps its marker pinned left). `imageParagraph(node, refs)` decides, and preview and export both call it.
- **Image block:** an `HTMLBlock` accepted by `parseSafeHtmlImageBlock`. `HtmlImageBlockWidget(rawSrc, pos, block, resolvedSrcs, effectiveAlign, embed)` stores `effectiveAlign` and every item's `resolvedSrc`, comparing both in `eq()` and summing multi-image/`<br>` rows in `estimatedHeight` so alignment or resolver changes never stale-hit `WidgetType.eq`.
- **Effective alignment** is the explicit alignment, or else the `imageAlignDefault` facet. The explicit alignment is the first image in the paragraph that declares one, or the block's wrapper `align` or bare `<img align>`.
- Everything else (prose lines, list-marker lines, table cells) has no alignment. Size still applies.

Rendering:

- Only `center` and `right` produce output:
  - Preview: a line decoration `omd-image-line--center|right` (`text-align`) on each paragraph line.
  - Image blocks: the same class on the `HtmlImageBlockWidget` root.
  - Export: the same class on the `<p>`, or `<div class="omd-image-line--…">` around block images.

  Left emits nothing, so the markup stays identical to today. Editor CSS and export CSS share this one class vocabulary.
- Alignment does not depend on selection. Revealing source on caret entry does not flip alignment, and `SELECTION_BLOCKS` is unchanged.
- Export reads the facet from the exported state. Desktop exports `view.state`, so output matches the editor with no new parameter. Bare states (Copy as HTML) get the `left` default, which is unchanged.
- **Default setting:**
  - Engine: `EngineOptions.imageAlignDefault` (default `"left"`). `setImageAlignDefault(view, align)` reconfigures with the existing `imageResolverReconfigure` annotation and registers `imageAlignDefault` in `build.ts::semanticProjections` on `"widget:image"`, `"widget:block:html-image"`, `"line:omd-image-line--center"`, and `"line:omd-image-line--right"`. `staleProjectionRanges` widens matched specs to full line bounds `[doc.lineAt(from).from, doc.lineAt(to).to]` (so line-start `omd-image-line--*` decorations on quoted or indented lines are never stranded outside an inline widget's `[from, to]`) and, when `imageAlignDefault` changes, also includes the `Paragraph` enclosing `tr.state.selection.main` (so a caret-revealed image paragraph with neither `widget:image` nor a `"left"` line spec refreshes in place without reseeding the document).
  - Desktop: `UserSettings.imageAlign: "left" | "center"`, shown as one segmented row under Settings → Editor.

## 4. Editing: One Pure Planner

```ts
export type ImageEdit =
  | { readonly size: SafeHtmlImgSize | null }
  | { readonly align: ImageAlign | null }

export function planImageEdit(state: EditorState, pos: number, edit: ImageEdit): TransactionSpec | null
```

`pos` is the source offset where the image starts (`!` or `<img`). The planner returns one transaction annotated with `isolateHistory.of("full")` and `userEvent: "input.image"`. It returns `null` (fail closed, per the format guide) when `pos` lies inside a `Table` ancestor (preventing unescaped `|` edits from splitting GFM columns), when `syntaxTreeAvailable` cannot prove the enclosing target node (`Paragraph` for paragraph alignment fan-out, `HTMLBlock` / `HTMLTag` / `Image` otherwise), or when the shape is unknown.

- **Size edit** (target image only):
  - Markdown: the label becomes the alt source plus `formatImageModifiers(align, size)`. `null` clears the size; setting a width drops any previous height.
  - `<img>`: delete the `width`/`height` attributes and the `style` attribute (it can only hold dimensions), then insert `width="…"`. All other attributes stay byte-identical.
- **Alignment edit:**
  - Image paragraph: write the same alignment, or remove it, on every image in the paragraph. Documents edited through the UI therefore never hit the "first declared" rule.
  - Wrapped block: rewrite only the opening and closing tags. `<p>`/`<div>` set or remove `align`. `<center>` stays for `center`, and becomes `<p align="left|right">` or plain `<p>` otherwise.
  - Bare `<img>` block: set or remove its `align` attribute.
  - Anything else returns `null`.

## 5. Interaction: One Controller

`imageControls()` is a `ViewPlugin`, active only in Live Preview. It does nothing when the state is `readOnly`, or when the image is inside a table or complex table (tables own their own UI).

- **No widget DOM changes:** the handles and the size badge live in one per-view overlay inside `scrollDOM` (like tooltips), positioned over the hovered `.omd-image`.
- **Target:** `pos = view.posAtDOM(widgetRoot) + offset`. Block-widget images carry `data-omd-image-offset` (the item's `from`); inline images use 0.
- **Primary click:** unchanged, it opens `MediaLightbox`. The handles sit outside the `<img>`.
- **Drag (free-edge handles only):**
  - Only edges that actually move in flow layout expose a handle: the **right** handle when left-aligned or inline, the **left** handle when right-aligned, and **both** handles when centered. Every visible handle therefore tracks the pointer 1:1 with no pinned-edge inversion.
  - The width is `startWidth + sign × dx × (center ? 2 : 1)`, where `sign` is +1 for the right handle and −1 for the left, clamped to the range from 32px to the line's content width.
  - During the drag, the preview only sets `img.style.width` in a `requestAnimationFrame`, and the badge shows px or %.
  - `pointerup` calls `planImageEdit({ size })`. The unit is `%` when the image already used `%` or `Shift` is held, and rounded px otherwise.
  - `Escape`, `pointercancel`, or window `blur` restores the saved style with no transaction.
  - One drag is one undo step.
- **Right-click** on `.omd-image` opens a menu:
  - Width: `25%`, `50%`, `75%`, `100%`, `Original size`.
  - Alignment: `Align left`, `Align center`, `Align right`. An item shows as checked only when that alignment is explicit, and clicking the checked item clears it. The group is disabled outside image paragraphs and image blocks.
  - `View source`: places the selection at `pos + 1`.

  The menu follows the table menu's focus and dismiss conventions. Labels come from `EngineOptions.imageMenuLabels` (desktop i18n). There is no shared-menu refactor.

## Behavior Change Ledger

Under default settings, a document that uses none of the new syntax renders, exports, pastes, and copies exactly as today, except for one bug fix:

1. `<img width height>` no longer stretches vertically when the column is narrower than its width, in both the editor and export. It looks identical when it fits.

New behavior appears only when a document opts in, or when the user acts:

2. Markdown labels that end in valid tokens become sized or aligned, and their alt text (and the outline or heading slug for such images) is stripped.
3. `<img align>`, `<img style="width|height|zoom">`, and wrapper blocks render instead of showing raw source.
4. Hovering a rendered image shows resize handles. Right-click opens the image menu instead of the native menu. The document changes only on an explicit drag or menu action.

Unchanged: Smart Paste, clipboard copy, table UI, widget DOM structure, selection and rebuild rules, the image loading policy, and `MediaLightbox`.

## Invariants

1. `ImageParts` is the only image model, and both projections take it whole.
2. The readers never use `innerHTML`. Only parsed numbers and enums are re-emitted, never raw `style` text.
3. Every image, including each image inside a wrapper block, passes the single export URL gate.
4. `planImageEdit` is pure, and `imageControls` is the only dispatcher.
5. There are no full-tree parses: `imageParagraph` and the planner inspect only the node at hand.
6. `.omd-image-wrap` stays `display: inline`.

## Testing

| Suite | Cases |
| --- | --- |
| `semanticImage.test.ts` | Every token form and order; prose pipes kept (`A\|B`); `\\|` in cells; non-token stop; full versus shortcut references; heading text without modifiers |
| `htmlImg.test.ts` | `align` values; `style` width/height/zoom; rejection of other CSS; wrapper blocks with 1 and 2 images plus `<br>`; rejection of text, extra tags, or wrapper `style` |
| `imageEdit.test.ts` | Size and alignment round trips for Markdown, bare `<img>`, `<p align>` with 2 images, `<center>` normalization; paragraph fan-out; byte-identical untouched attributes; `null` inside `Table` ancestors and on unproved trees |
| `imageControls.test.ts` (real `EditorView`) | Free-edge handle visibility (`right` on left/inline, `left` on right, both on center) and drag math (side, centered ×2, clamp, unit); `Escape` cancel leaves the doc untouched; one `undo` per drag; `readOnly` and tables inactive; click still opens the lightbox; menu 3-state alignment and `View source` |
| Projection and export | Every former site renders size and preserves explicit width past `img.onload` (compile-enforced plus one DOM test per builder); `HtmlImageBlockWidget.eq` invalidates on `effectiveAlign` and per-item `resolvedSrc`; `W×H` aspect lock; list continuation paragraph aligns while `- ![](a)` stays left; `center`/`right` classes in preview and export; `left` output byte-identical to the pre-change snapshot |
| Desktop | Setting persistence; `setImageAlignDefault` refreshes quoted (`> ![](a)`), caret-revealed, and `HtmlImageBlockWidget` images (`left` ↔ `center`) in place without reseeding decorations |
| `e2e` (Chromium) | `%` resolves against the column; a clamped `W×H` image keeps its aspect ratio; drag commits; a centered two-image FA block matches between editor and PDF |

## Non-Goals

- Retaining size or alignment on Smart Paste. This was dropped from revision 1 to keep paste unchanged.
- Markdown inside `<div align>` separated by blank lines (three separate blocks). It stays raw.
- Batch resize of several images.
- `float` text wrapping.
- Centering through CSS (`margin: auto`, `display: block`, wrapper `style`).
- Modifiers on shortcut or collapsed references.
- Image controls inside tables.
- A default width for inserted images.
- `<figure>` and `<figcaption>`.

## Known Ceilings

- An existing alt that ends in a valid token (`![Fig|100](x)`) is now read as a modifier.
- The default alignment is a per-user setting, so a document that relies on it can look different on another machine. Write an explicit `|center` for portable layout.
- Obsidian honors only the final size token, so alignment and `%` are omd-only.

## Documentation Follow-Up

With the implementation: list `imageLayout.ts`, `ImageParts`, and `parseSafeHtmlImageBlock` as single owners in `packages/engine/AGENTS.md`; add `imageControls` and image-paragraph line decorations to `packages/engine/src/decorations/AGENTS.md`; add `planImageEdit` to `packages/engine/src/format/AGENTS.md`; add the image checklist (syntax, drag, menu, setting, export) to `docs/manual-qa.md`.
