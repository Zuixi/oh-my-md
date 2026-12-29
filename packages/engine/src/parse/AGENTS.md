# Engine Parsing & Markdown Dialect

> **Parent:** [`../../AGENTS.md`](../../AGENTS.md)
> **Scope:** Lezer Markdown configuration, custom inline/block syntax extensions, character constants, and verbatim predicates (`src/parse/**`).

## Parser Rules

- **Single parser architecture (`markdown.ts`):** Extend `@lezer/markdown` via `markdownLanguageSupport()`. Never introduce a second document-level Markdown parser.
- **Never force full-document parses in production:** Steady-state CodeMirror parses only up to the viewport margin (`Work.MaxParseAhead`). Never call `ensureSyntaxTree(state, state.doc.length)` or `forceParsing` in production code (`apps/desktop/test/crossLayerNoFullTree.test.ts` guards this; see `gotchas-engine.md`).
- **Named character codes (`chars.ts`):** Always use `CHAR_*` constants (`CHAR_BACKSLASH`, `CHAR_UNDERSCORE`, `CHAR_DOLLAR`, …) when inspecting `cx.char(i)` — never bare numeric literals.
- **Escape & inline-code boundaries (`scan.ts`):** Preserve each extension's opener/closer escape and code-span behavior; reuse `isEscaped`/`skipInlineCode` where explicit scanning needs them instead of inventing a second policy. Check the relevant Lezer node-shape tests and Smart Paste's `MarkdownTriggerPolicy` when changing syntax.

## Dialect Specifics

- **Single verbatim predicate (`verbatim.ts`):** `inVerbatim(state, pos)` (covering `InlineCode`, `FencedCode`, `CodeBlock`, `InlineMath`, `MathBlock`, `FrontMatter`, and returning `true` when the syntax tree has not reached `pos + 1`) is the single source of truth for raw-text regions (used by Smart Paste, auto-pair, and emoji completion).
- **CJK underscore flanking (`cjkUnderscore.ts`):** Treats Han/Hiragana/Katakana/Hangul as punctuation for `_` / `__` flanking so `__粗体__` works while ASCII intra-word `foo_bar_` stays literal.
- **Front matter vs HR (`frontMatter.ts`):** Leading `---` at line 1 opens a `FrontMatter` block (unclosed swallows to EOF, matching `MathBlock`).
- **Paragraph-interrupting empty bullets (`emptyBulletItem.ts`):** CommonMark forbids an empty bullet item (`- `) from interrupting a tight paragraph, which would collapse live-typed or backspaced `- ` lines into the paragraph above. `EmptyBulletItem` ends a leaf block on `[-+*]` followed by mandatory horizontal whitespace (and only whitespace to EOL), handing off to Lezer's native `BulletList` parser while leaving bare `-`, `--`/`---` Setext underlines, and `- - -` thematic breaks untouched. Never replace `DefaultLeafBlocks.SetextHeading` in `parseBlock` (`@lezer/markdown`'s `isHorizontalRule` checks that parser reference by identity); minimum Setext underline length (`MIN_SETEXT_UNDERLINE_CHARS = 2`) is enforced in `semantic/heading.ts`.
- **Entities & Emoji (`entities.ts`, `emoji.ts`, `emojiComplete.ts`):** Decode numeric HTML entities with `String.fromCodePoint`. Emoji `:alias:` nodes resolve only known `emoji.json` aliases and never trigger inside code or after word characters (`12:00`). Completion fires only for an **unclosed** `:query` (`/:([a-z0-9_+-]*)$/`), refuses `inVerbatim` and existing `Emoji` nodes, and returns `validFor: /^:[a-z0-9_+-]+$/` so typing the closing `:` immediately invalidates the old result. A closed shortcode must leave Enter to normal newline handling.
- **Table cells (`cell.ts`):** `cellLanguage(options)` configures an inline-only GFM cell parser (removing block-structure parsers while keeping all inline dialect extensions) and `parseCell` is shared by Live Preview and HTML exports; also read [the table contracts](../tables/AGENTS.md) when changing it.
- **Subscript / Superscript dialect (`syntaxOptions.ts`, `rise.ts`, `markdown.ts`):** Fixed no-attribute HTML pairs (`<sub>...</sub>`, `<sup>...</sup>`, `RiseHtml`) are always enabled across Live Preview, table cells, and export. Shorthand `~x~` (`SubscriptTilde`) and `^x^` (`SuperscriptCaret`) are opt-in via `MarkdownSyntaxOptions` (both default `false`, exposed through `markdownSyntaxFacet` and reconfigured live via `setMarkdownSyntax`) and reject unescaped whitespace inside spans so tilde ranges like `4~6 ... 4~7` stay literal. Cache parser variants by the 2-bit `markdownSyntaxKey`.

## Verification

- Follow [engine verification](../../AGENTS.md#testing), including desktop cross-layer guards. Cover parser node shapes, escaped delimiters, and code-span boundaries; table-cell changes must exercise both rendered and export consumers.
