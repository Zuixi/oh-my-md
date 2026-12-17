# oh-my-md.app — Visual Design System

> **Thesis — *The Typesetter's Darkroom & Fine Press*.**
> `oh-my-md` is not a SaaS workspace or a second-brain startup; it is a precision writing instrument built for people who care about both classic typography and exact bytes on disk. The site inherits the stark, calm, monochrome prose of the real desktop app (`#161616`/`#1E1E1E` dark, `#F7F7F7`/`#FFFFFF` light, classic serif writing canvas, hairline dividers, tiny `H1` gutter badge) and pairs it with the single geometric **cobalt bridge** (`#0066FF`) from the `omd` wordmark. Think Swiss/Japanese typesetting specimen × darkroom contact sheet — the editorial authority of Stripe Press, the restraint of iA Writer and Zed, and zero borrowed SaaS templates.

**Bilingual & Theme Contract:** English at `/`, Simplified Chinese at `/zh/`. Follows `prefers-color-scheme` when unset, defaulting to Dark (`html[data-theme="dark"]`); Light (`html[data-theme="light"]`) renders as archival uncoated press paper. Theme persistence shares `localStorage["starlight-theme"]` with `/docs`.

---

## 1. Anti-Slop Ban List (Deleted from v1)

| Banned v1 Pattern | Location in v1 | Replacement Rule |
| --- | --- | --- |
| Dot-pill release badge (`v0.1.11 · Apache-2.0`) | `LandingPage.astro` `.release-chip` | Plain inline monospace metadata line separated by hairlines or em-dashes; zero rounded pills, zero glowing dots. |
| Radial-masked 48px CSS grid background | `.hero`, `.page-hero` (`::after`) | Flat ground + exposed continuous architectural hairline rules (`1px`) + subtle 2–3% `fractalNoise` grain. Delete `--site-grid-line`. |
| Cool blue-slate SaaS dark mode | `tokens.css` (`#111214`, `#181A1E`, `#B7BCC6`) | Pure achromatic graphite/carbon (`#0E0E0E`, `#131313`, `#161616`, `#1E1E1E`) with imperceptibly warm paper ink (`#EDEDEC`). |
| Uniform 3×2 feature card grid + mono tags | `LandingPage.astro` `.feature-grid` | Three bespoke asymmetric capability bands (Rust pipeline, PDF export specimen, numbered 2-col hairline index). |
| 3 fake gray traffic-light dots | `EditorPlayground.astro` `.pg-lights` | Real hairline tab bar anchored to the left edge, matching `hero-dark.png` (no fake macOS window chrome). |
| Blurred floating CTA pill over screenshot | `EditorPlayground.astro` `.pg-launch-pill` | Crisp bottom-right or inline-chrome solid action bar (`border-radius: 0`, zero `backdrop-filter`); keep the screenshot unobstructed. |
| Boxed 4-column spec strip | `LandingPage.astro` `.spec-strip` | Open borderless typographic ledger anchored directly between two continuous horizontal hairline rules. |
| Rounded boxy cards on scope / bottom CTA / diff | `.scope-col`, `.cta-band`, `.diff-card` | Flush, edge-to-edge architectural planes separated strictly by `1px` rules (`border-radius: 0px`–`2px`). |
| Frosted glassmorphism blur on surfaces/header | `SiteHeader.astro` `backdrop-filter: blur(12px)` | Solid opaque ground (`var(--site-bg)`) + crisp `1px` bottom rule. Zero `backdrop-filter` anywhere on the site. |
| Generic neo-grotesk display (`Instrument Sans`) | `BaseLayout.astro`, `tokens.css` | Editorial optical-size serif (`Newsreader`) for display headings and writing canvas, paired with `IBM Plex Sans` + `IBM Plex Mono`. |
| Pill buttons / oversized radii (`8px`–`999px`) | `global.css`, `EditorPlayground.astro` | Architectural radii: `0px` planes/rules/cards, `2px` buttons/inputs/tabs, `4px` max for inline `<kbd>` and editor frame. |
| Gratuitous gradients, glows, or drop-shadow bloat | `.hero::after`, `.pg-window` | Zero decorative gradients. At most a single flat `1px` hairline border + tight grounding shadow on the A4 PDF specimen only. |

---

## 2. Color System

**90 / 9 / 1 Ratio:** ≥90% neutral monochrome ink and paper, ~9% muted hairline/secondary structure, ≤1% disciplined cobalt signal. Cobalt is reserved strictly for: the `omd` logo bridge, the primary CTA button fill, active focus rings, the caliper live-preview bar, active tab underline, and inline links. Never color whole headlines or decorative backgrounds in cobalt.

### Dark Default — *Darkroom* (`html[data-theme="dark"]`)

| Token | Value | Role & Verified Contrast (WCAG 2.1) |
| --- | --- | --- |
| `--site-bg` | `#0E0E0E` | Primary page ground (deep carbon, zero blue tint) |
| `--site-bg-subtle` | `#131313` | Recessed bands, ruler tracks, footer ground |
| `--site-bg-elevated` | `#161616` | Structural chrome — mirrors `--omd-chrome` 1:1 |
| `--site-bg-canvas` | `#1E1E1E` | Editor stage & proof sheet — mirrors `--omd-bg` 1:1 |
| `--site-fg` | `#EDEDEC` | Primary ink — **16.48:1** on `#0E0E0E`, **15.45:1** on `#161616` |
| `--site-fg-secondary` | `#A8A8A6` | Body prose & secondary copy — **8.10:1** on `#0E0E0E`, **7.60:1** on `#161616` |
| `--site-muted` | `#858583` | Captions, gutter labels, ticks — **5.22:1** on `#0E0E0E`, **4.89:1** on `#161616` |
| `--site-border` | `rgba(255, 255, 255, 0.10)` | Continuous Swiss hairline rules & column seams |
| `--site-border-strong` | `rgba(255, 255, 255, 0.22)` | Active frames, registration marks, major caliper ticks |
| `--site-accent` | `#0066FF` | Solid primary button fill (`#FFFFFF` ink = **4.83:1** AA) |
| `--site-accent-hover` | `#0052CC` | Primary button hover fill (`#FFFFFF` ink = **6.82:1** AA) |
| `--site-accent-signal` | `#2E7DFF` | Logo bridge on dark, live ruler bar, focus ring (**5.05:1** on `#0E0E0E`) |
| `--site-accent-text` | `#5B9BFF` | Inline links & mono status text (**6.97:1** on `#0E0E0E`, **6.53:1** on `#161616`) |
| `--site-accent-soft` | `rgba(46, 125, 255, 0.12)` | Active row/tab subtle wash |
| `--site-accent-fg` | `#FFFFFF` | Ink on solid `--site-accent` buttons |
| `--site-diff-add-bg` / `-fg` | `rgba(63,185,80,0.14)` / `#7CE095` | Proof-sheet insertion — **8.97:1** over blended `#161616` |
| `--site-diff-del-bg` / `-fg` | `rgba(248,81,73,0.14)` / `#FF9B93` | Proof-sheet deletion & pipeline `Conflict` — **7.62:1** |
| `--site-warn-bg` / `-border` / `-fg` | `rgba(232,176,75,0.10)` / `0.42` / `#E8B04B` | Notice rule (e.g. SmartScreen) — **9.88:1** on `#0E0E0E` |

### Light — *Fine Press* (`html[data-theme="light"]`)

| Token | Value | Role & Verified Contrast (WCAG 2.1) |
| --- | --- | --- |
| `--site-bg` | `#F8F7F4` | Uncoated archival cotton paper ground |
| `--site-bg-subtle` | `#EFECE6` | Recessed folio bands, ruler tracks, footer ground |
| `--site-bg-elevated` | `#F7F7F7` | Structural chrome — mirrors `--omd-chrome` 1:1 |
| `--site-bg-canvas` | `#FFFFFF` | Editor stage, proof sheet, PDF specimen — mirrors `--omd-bg` 1:1 |
| `--site-fg` | `#111111` | Letterpress ink — **17.63:1** on `#F8F7F4` |
| `--site-fg-secondary` | `#424240` | Body prose — **9.40:1** on `#F8F7F4` |
| `--site-muted` | `#5E5E5B` | Captions, gutter labels, ticks — **6.07:1** on `#F8F7F4`, **5.52:1** on `#EFECE6` |
| `--site-border` | `rgba(17, 17, 17, 0.11)` | Continuous hairline rules |
| `--site-border-strong` | `rgba(17, 17, 17, 0.24)` | Active frames, registration marks, major ticks |
| `--site-accent` | `#0066FF` | Logo bridge, solid CTA fill (`#FFFFFF` = **4.83:1**; on `#F8F7F4` = **4.51:1**) |
| `--site-accent-hover` | `#0052CC` | Primary button hover fill (`#FFFFFF` = **6.82:1**) |
| `--site-accent-signal` | `#0066FF` | Live ruler bar, active underline, focus ring |
| `--site-accent-text` | `#0055D4` | Inline links & mono status text — **6.03:1** on `#F8F7F4` |
| `--site-accent-soft` | `rgba(0, 102, 255, 0.08)` | Active row/tab subtle wash |
| `--site-accent-fg` | `#FFFFFF` | Ink on solid `--site-accent` buttons |
| `--site-diff-add-bg` / `-fg` | `rgba(26,127,55,0.09)` / `#116329` | Proof-sheet insertion — **6.53:1** over blended `#FFFFFF` |
| `--site-diff-del-bg` / `-fg` | `rgba(207,34,46,0.09)` / `#A40E26` | Proof-sheet deletion & pipeline `Conflict` — **6.82:1** |
| `--site-warn-bg` / `-border` / `-fg` | `rgba(180,105,0,0.08)` / `0.38` / `#8A5300` | Notice rule — **5.91:1** on `#F8F7F4` |

### 1:1 Desktop `--omd-*` Parity Contract

Embedded `@omd/engine` views MUST mirror `apps/desktop/src/styles.css` identically. Fix these five v1 drifts during implementation:
1. Dark `--omd-code-block-bg`: `#2D2D2D` (was `#26272B`).
2. Light `--omd-border`: `#EEEEEE` (was `#E5E5E5`).
3. Light `--omd-code-block-bg`: `#F8F8F8` (was `#F6F7F9`).
4. Light `--omd-chrome`: `#F7F7F7` (was `#F5F5F3`).
5. Both `--omd-font-family`: `var(--font-serif)` (was `var(--font-sans)` — restores the classic serif canvas in `hero-dark.png` / `hero-light.png`; `data-mode="source"` stays `var(--font-mono)`).
6. Update `<meta name="theme-color">` to `#0E0E0E` (dark) and `#F8F7F4` (light), and update `starlight-custom.css` grays to pure achromatic values matching the tables above.

---

## 3. Typography System

**3 Families Only** (drop `Instrument Sans` and `JetBrains Mono` to tighten foundry cohesion and save a font request):
- **Display & Editorial Serif (`--font-serif`):** `"Newsreader", "Source Serif 4", Georgia, "Songti SC", "Noto Serif CJK SC", "STSong", serif` — variable optical size `opsz` 6–72, loaded upright `400;500;600` + italic `400;500`. Honors the desktop app's serif writing canvas and gives headlines timeless letterpress gravitas.
- **Swiss UI Sans (`--font-sans`):** `"IBM Plex Sans", -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif` (`400;500;600`).
- **Tabular Spec Mono (`--font-mono`):** `"IBM Plex Mono", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace` (`400;500;600`). Use `font-variant-numeric: tabular-nums` on every metric, diff line number, timestamp, and file size.

**Google Fonts URL:**
`https://fonts.googleapis.com/css2?family=IBM+Plex+Mono:wght@400;500;600&family=IBM+Plex+Sans:wght@400;500;600&family=Newsreader:ital,opsz,wght@0,6..72,400;0,6..72,500;0,6..72,600;1,6..72,400;1,6..72,500&display=swap`

### Fluid Scale (`en` defaults)

| Role | Family | Size | Weight | Line-Height | Tracking | Notes |
| --- | --- | --- | --- | --- | --- | --- |
| `display` (Hero H1) | `--font-serif` | `clamp(2.85rem, 6.2vw, 5.15rem)` | `400` / `500` | `0.99` | `-0.03em` | `font-optical-sizing: auto`; italicize 1 focal word (`Untouched`) — in `--site-fg`, NOT cobalt. |
| `h1` (Subpage) | `--font-serif` | `clamp(2.2rem, 4.4vw, 3.5rem)` | `400` / `500` | `1.05` | `-0.025em` | Paired with `H1` mono gutter label on desktop. |
| `h2` (Section) | `--font-serif` | `clamp(1.85rem, 3.4vw, 2.75rem)` | `400` / `500` | `1.10` | `-0.02em` | Max measure `18ch`–`22ch` in split columns. |
| `h3` (Band / Row) | `--font-sans` | `clamp(1.06rem, 1.3vw, 1.2rem)` | `500` | `1.30` | `-0.01em` | Crisp engineering subheads against serif display. |
| `lead` | `--font-sans` | `clamp(1.02rem, 1.35vw, 1.15rem)` | `400` | `1.62` | `-0.005em` | Max measure `56ch`. |
| `body` | `--font-sans` | `0.9375rem` (15px) | `400` | `1.62` | `0` | Max measure `62ch`. |
| `gutter` / `eyebrow` | `--font-mono` | `0.6875rem` (11px) | `500` | `1.2` | `+0.08em` | Uppercase or `H1` / `§01`; color `--site-muted` (not cobalt). |
| `mono-sm` | `--font-mono` | `0.78rem` (12.5px) | `400` / `500` | `1.5` | `0` | Diffs, ruler ticks, CLI commands, tabs, status bar. |

### Simplified Chinese (`html[lang="zh-Hans"]`) Adjustments
- Set `letter-spacing: -0.01em` on `display`/`h1`/`h2` (never `-0.03em`, which crushes Songti/CJK glyphs) and bump `line-height` to `1.14` (`display`), `1.22` (`h2`), and `1.74` (`lead`/`body`).
- **Never apply `font-style: italic` to Chinese characters.** For the focal hero word in ZH, switch weight (`500` → `600`) or use a crisp `1px` bottom cobalt underline (`text-underline-offset: 0.14em`).
- Avoid `text-transform: uppercase` on mixed CJK labels; keep section markers crisp (`§01 · 源码忠实`).

---

## 4. Surface, Border, Radius & Texture Rules

- **Radii:** `--radius-none: 0px` (page bands, diff planes, caliper, ledger, footer), `--radius-sm: 2px` (buttons, inputs, tabs, copy chips, pipeline nodes), `--radius-md: 4px` (outer editor folio frame & inline `<kbd>`). Never use `999px` pills.
- **Hairline Grid:** Container `max-width: 1280px`, fluid gutter `clamp(20px, 4vw, 48px)`. Inside `.container`, optional exposed vertical `1px` guide rules align to the 12-column grid seams (`gap: 0` with cell padding `24px`–`36px` where planes meet; `gap: 24px` for open typographic splits).
- **Registration Marks:** Tiny `7px × 7px` CSS crosshair/crop ticks (`--site-border-strong`) are permitted strictly on the four corners of the **Hero Editor Folio** and the **Miniature A4 PDF Specimen** — nowhere else.
- **Paper / Darkroom Grain:** A single `body::before` fixed overlay (`pointer-events: none; z-index: 9999`) using an inline SVG `<feTurbulence type="fractalNoise" baseFrequency="0.85" numOctaves="3" stitchTiles="stitch" />` at `opacity: 0.025` (dark) and `opacity: 0.03` (light), `mix-blend-mode: overlay`. Disabled under `prefers-reduced-transparency` or print.
- **Shadows:** `--shadow-none` on all UI. `--shadow-folio`: `0 24px 60px rgba(0, 0, 0, 0.42)` (dark) / `0 18px 48px rgba(17, 17, 17, 0.08)` (light) reserved solely for the A4 PDF specimen sheet.
- **Clean Heading Margins:** Do NOT render hanging `H1`/`H2` or `§01`–`§04` gutter markers next to headings anywhere on the site (including the embedded web editor). Headings sit cleanly on the grid with plain editorial eyebrows above them.

---

## 5. Spatial Architecture & Landing Page Blueprint

Every section sits inside the `1280px` 12-column grid, separated by full-bleed `1px` horizontal rules (`--site-border`). Vertical padding alternates purposefully (`clamp(72px, 9vw, 128px)`) with zero repeated card-grid silhouettes.

### 0. Header (`SiteHeader.astro`)
- Sticky, **opaque** `var(--site-bg)`, height `56px`, `1px` bottom hairline (`--site-border`), zero blur.
- **Left:** `BrandMark` (using `--site-accent-signal` for the `m` bridge) + `oh-my-md` in `IBM Plex Mono` `13px` `500`.
- **Center-left:** 5 crisp sans links (`Features`, `Performance`, `Editor`, `Docs`, `Changelog`) — `13.5px`, `--site-fg-secondary`, active state marked by a `1.5px` cobalt bottom rule flush with the header's bottom border.
- **Right:** Borderless mono controls separated by `1px` vertical hairline dividers (`height: 16px`): `中文`/`EN`, Theme toggle (text glyph or `15px` stroke icon), GitHub, and a sharp `2px`-radius solid `--site-accent` `Download` button (`height: 32px`).

### 1. Hero — Editorial Masthead & Precision Folio Stage
- **Asymmetric 12-column masthead** (above the fold):
  - **Cols 1–8:** Top hairline-separated mono colophon strip (`RELEASE v0.1.11  ·  APACHE-2.0  ·  LOCAL-FIRST`, clickable to `/changelog`, NO pill, NO dot). Below it, the `Newsreader` `display` `<h1>` with a hanging **`H1`** mono gutter badge echoing `hero-dark.png`: `Live preview.` / `*Untouched* bytes.` (no cobalt text; crisp white/ink).
  - **Cols 9–12 (bottom-aligned):** Short editorial `lead` paragraph (`<= 38ch`) + primary solid cobalt CTA (`Download for [OS]`) + secondary hairline-bordered CTA (`Try in Browser`) + quiet text link (`GitHub ↗`).
- **Open Spec Ledger:** Immediately beneath the masthead, a full-width 4-column horizontal band bounded top and bottom by `1px` hairlines (no outer side borders, no background box, `0px` radius), vertical hairlines between cells: `INSTALLER ~7 MB (Win)` | `TYPING P95 ~2.5 ms` | `PLATFORMS macOS · Win · Linux` | `TELEMETRY None · 0 accounts`.
- **Hero Stage (`EditorPlayground.astro` — Precision Folio):** Full 12-column width with subtle `7px` registration ticks at the four outer corners, `border: 1px solid var(--site-border-strong)`, `border-radius: 4px`.
  - **Top Chrome (`38px`, `--omd-chrome`):** **NO 3 gray dots.** Flush-left hairline tabs (`showcase.md`, etc.) with a `1.5px` top or bottom `--site-accent-signal` indicator on the active tab; right-aligned `[Live | Source ⌘E]` segmented switch (`2px` radius) and `Expand ↗` link.
  - **Canvas (`480px` desktop, `380px` mobile, `--omd-bg`):** Poster renders a static HTML typeset specimen of `overview.md` using `Newsreader` and `--omd-*` tokens (avoiding double-framed screenshots and eager PNG LCP fetches) with a sharp, opaque bottom-right action strip pinned flush to the canvas edge (`Launch interactive @omd/engine →`, `0px` radius, `1px` top/left border, zero blur).
  - **Status Bar (`28px`, `--omd-chrome`):** Mirrors `hero-dark.png`'s quiet right-aligned mono counter (`125 words · 888 chars   1:1   live`) plus left-aligned engine status.

### 2. Section §01 — Source Fidelity (Asymmetric Split + Typesetter's Proof Sheet)
- **Cols 1–4 (sticky on desktop `>= 1024px`):** Hanging `§01` gutter marker, mono label `SOURCE FIDELITY`, `Newsreader` `h2` (`Clean Git diffs, on every single save.`), concise prose, and an **editorial margin note** (left `2px` `--site-border-strong` rule, `IBM Plex Serif`/`Newsreader` italic `13.5px`) explaining that live preview is a projection over raw bytes, never an AST round-trip.
- **Cols 5–12 (`DiffShowcase.astro` — Proof Sheet):**
  - Top bar: underline tabs (`Edit a table cell`, `Append a list item`, `Fix a single typo`) separated by a single bottom hairline — active tab gets a `1.5px` `--site-accent-signal` bottom rule (delete filled blue pill tabs).
  - Action caption in mono (`Change "Beta" to "Stable" on row 2`).
  - Two flush, side-by-side (stacked on `< 860px`) proof panes separated by a single vertical `1px` hairline (`0px` radius, no gap, no green/red pill badges). Header shows plain title + right-aligned tabular line delta (`+1 / -1` in `--site-diff-add-fg` vs `--site-diff-del-fg`). Code rows include a faint mono line-number gutter (`01`, `02`…) and full-bleed tinted diff rows. *(Implementation note: reconcile `DiffShowcase.astro` line-delta counts with actual displayed lines.)*

### 3. Section §02 — Performance Ruler (Horizontal Precision Caliper)
- **Asymmetric header:** Cols 1–7 (`§02`, `h2`: `Never split a document up because of the editor.`), Cols 8–12 (explanatory prose about viewport windowing above 2,000 lines / 100 KB).
- **Caliper Instrument (full 12 cols, `0px` radius, `--site-bg-subtle` tracks, top/bottom `1px` rules):**
  - **Top Graduated Ruler Scale:** Crisp monospace ticks from `0 ms` → `4 ms` → `8 ms` → `12 ms` → `16.67 ms` (with a full-height vertical dashed hairline at `16.67 ms` labeled `60 FPS FRAME BUDGET`).
  - **4 Tier Rows (`350 KB`, `1.3 MB`, `10 MB`, `20 MB`):** Separated by `1px` hairlines. Left col (`220px`): bold tabular tier + inline mono tag (`windowed` / `source tier`, plain text — no pill) + line count. Center col: razor-thin `4px`–`6px` horizontal caliper bars (cobalt `--site-accent-signal` for Live Preview p95, `--site-fg-secondary` for Source Mode p95) with vertical end-cap ticks and tabular `~2.5 ms` readouts. For `20 MB`, honestly render a faint dotted track: `— source tier; live preview not claimed`. Right col (`110px`): tabular `OPEN ~10 ms`.
  - **Bottom Ledger Row:** Left: live `⌘E` mode-switch callout (`< 1 ms` typical · `~6 ms p95` at 20 MB) + M-series benchmark note. Right: sharp `2px`-radius copyable command (`pnpm --filter @omd/engine bench`).

### 4. Section §03 — Capabilities (3 Bespoke Asymmetric Bands — NO 3×2 Grid)
Brief section header (`§03 / CAPABILITIES`, `h2`: `The hard UX edges, actually solved.`), followed by three visually distinct horizontal bands separated by full-width `1px` rules:

- **Band A — Interactive Rust Guarded-Save Pipeline (Cols 1–5 copy, Cols 6–12 diagram):**
  - Copy explains streaming `blake3` double-compare saves, external-change & symlink conflict detection, crash recovery, Hot Exit, and local snapshots.
  - Interactive diagram (pure CSS + ~25 lines inline JS, accessible `radiogroup`/toggle `Simulate: Clean save | External edit`): sharp `2px`-radius mono nodes linked by `1px` hairline arrows (`open [hash₁]` → `edit [buffer]` → `blake3 re-read [hash₂]` → fork to `Saved (atomic rename)` in `--site-diff-add-fg` OR `Conflict (prompt · 0 bytes lost)` in `--site-diff-del-fg`). Active branch highlights cleanly; inactive dims to `opacity: 0.35`.
- **Band B — Editorial Export Specimen (Cols 1–7 visual specimen, Cols 8–12 copy — reversed rhythm):**
  - Overlapping/paired composition on a `--site-bg-subtle` drafting mat: left sits a flat dark/light **Live Preview fragment** (serif heading, inline KaTeX `E = mc²`, mini hairline table); right sits a crisp **white miniature A4 paginated PDF sheet** (`aspect-ratio: 210 / 297`, `max-width: 240px`, always pure `#FFFFFF` ink-on-paper even in dark mode!) framed by `7px` corner crop marks, `--shadow-folio`, tiny running header (`showcase.md`), hairline body lines, and footer folio (`Page 1 of 4`).
  - Right copy explains 1:1 HTML (inlined images), paginated native PDF (margins/headers), and 1x/2x/3x PNG on **macOS, Windows, and Linux**.
- **Band C — Compact Two-Column Engineering Index:**
  - Two-column desktop layout (`1fr 1fr`, separated by a single vertical hairline) containing **4 numbered hairline rows (`01`–`04`)** — NO boxes, NO background fills, NO uppercase mono eyebrow tags:
    - `01` **Tables & Smart Paste** — in-cell editing with byte-minimal patches; Notion/Feishu/Word/HTML paste including `rowspan`/`colspan`.
    - `02` **KaTeX, Mermaid & Shiki off-thread** — inline LaTeX popup, content-addressed Mermaid SVG disk cache, idle-reclaiming Shiki Web Worker.
    - `03` **Single-file first, folder ready** — zero mandatory vault; double-click any `.md`, or open a folder for virtualized tree, `⌘P`, outline, and regex search.
    - `04` **First-class CJK & writing polish** — tight selection geometry, Typewriter/Focus modes, tested CJK IME & `__粗体__` flanking.
  - Each row uses an oversized tabular `Newsreader` index numeral (`01` in `--site-muted`), sans `h3`, and crisp 2–3 line description.

### 5. Section §04 — Honest 1.0 Manifesto (Two-Column Typographic Ledger)
- Full-width header (`§04 / HONEST SCOPE`, `h2`: `What we intentionally leave out.`) paired with a brief intro.
- **Two flush columns** separated by a single vertical `1px` hairline (`0px` radius, NO card boxes, NO tinted backgrounds):
  - **Left (`In 1.0`):** `1.5px` top rule in `--site-fg`. Each item sits between horizontal `1px` hairlines, prefixed with a crisp tabular mono `+` (`--site-accent-text`).
  - **Right (`Deliberately omitted`):** `1.5px` top rule in `--site-border-strong`. Each item sits between horizontal `1px` hairlines, prefixed with a crisp mono `—` (`--site-muted`), text set in `--site-fg-secondary`.

### 6. Closing Colophon & Minimal Editorial Footer
- **Colophon Band (NOT a boxy gray card):** Generous vertical breathing room (`clamp(88px, 11vw, 148px)`), centered or asymmetric 8/4 split. Large `Newsreader` statement (`Write in peace. Keep your bytes.`), single-line mono metadata (`v0.1.11 · Apache-2.0 · macOS · Windows · Linux`), and two crisp actions (`Download oh-my-md` + `Compare with Typora →`).
- **Footer (`SiteFooter.astro`):** Ground `--site-bg-subtle`, `1px` top hairline. 4-column typographic index (Brand + 1-sentence colophon note, Product, Resources, Tools) with mono `11px` uppercase column headers, `0px` dividers, no version pill (plain inline mono `v0.1.11`). Bottom hairline row with copyright and `Security · Contributing · Apache-2.0`.

---

## 6. Subpage Visual Contract

- **`/download`:** Same masthead + `H1` gutter badge (no CSS grid). Primary detected-OS download ledger row at top (sharp, full-width, hairline-ruled), followed by a 3-column flush OS matrix (`macOS`, `Windows`, `Linux`) with tabular SHA-256 verification snippets and a left-accented `--site-warn-*` SmartScreen/Gatekeeper notice bar (`border-left: 2px solid var(--site-warn-border)`, `0px` radius).
- **`/alternatives/typora`:** Editorial essay header (`Newsreader` `h1`) + full-width hairline comparison ledger (zero rounded cards, sticky header row, crisp `Yes` / `No` / `Note` tabular mono cells) + honest "When Typora is still better" section.
- **`/editor` & `/tools/markdown-table-editor`:** `/editor` is a full-bleed instrument view (`100dvh - 56px`, `hideFooter`). `/tools/markdown-table-editor` pairs a compact flat SEO `.page-hero` with a flush 2-pane workbench and footer. Both use thin `--omd-chrome` utility bars (no fake traffic lights, no rounded floating toolbars), `1px` hairline borders, and `100%` desktop `--omd-*` fidelity.
- **`/changelog`:** Asymmetric 2-column ledger — sticky left date/tag rail (`200px`, mono tabular) + right editorial release notes (`Newsreader` headings for milestones, `IBM Plex Sans` bullets, hairline dividers between releases).
- **`/docs` (Starlight):** Framed `1280px` **2-column editorial user manual** (no right-hand `On this page` TOC/outline; `tableOfContents: false`), matching the main site's exact `56px` opaque header and `1280px` container spine. Left sticky sidebar (`248px`) shares `var(--site-bg)` separated by a `1px` vertical hairline, with active items marked by a quiet `2px` left cobalt rail + soft wash (never a solid blue block). Custom `PageTitle` displays the section kicker, `Newsreader` `h1`, and frontmatter `description` lead deck above a `1px` rule.

---

## 7. Motion & Interaction Rules

- **CSS-only choreography:** No animation libraries, zero bounce/spring physics, zero parallax scrolling, zero continuous ambient pulsing dots.
- **Easing & Durations:**
  - `--ease-press`: `cubic-bezier(0.22, 1, 0.36, 1)` (swift, decisive press-like settle).
  - `--dur-fast`: `120ms` (color, border, underline, focus).
  - `--dur-base`: `220ms` (tab indicator, poster fade-out, pipeline branch switch).
  - `--dur-enter`: `500ms` (above-the-fold masthead entrance only: `opacity: 0 → 1`, `translateY(8px → 0)`, max 4 staggered steps at `50ms` increments).
- **Hover Discipline:** Controls shift ink/border contrast cleanly — **no** `scale()` zoom on the hero screenshot (remove `.pg-poster:hover .pg-poster-img { transform: scale(1.008) }`), **no** `translateY(-2px)` card lifts.
- **Focus & Reduced Motion:** Global `:focus-visible { outline: 2px solid var(--site-accent-signal); outline-offset: 2px; }`. Under `@media (prefers-reduced-motion: reduce)`, set all animations/transitions to `none` and `scroll-behavior: auto`.
