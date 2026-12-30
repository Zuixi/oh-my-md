# Korean and Japanese Localization Design

> **Status:** Implemented (feat/ko-ja-i18n)
> **Scope:** `apps/desktop/src/i18n` (registry, catalogs, lazy loading), `apps/desktop/src/main.tsx`, `apps/desktop/src/App.tsx`, `apps/desktop/src/useAppLifecycleEffects.ts`, `apps/desktop/src/desktopServices.ts`, `apps/desktop/src/settings.ts`, `apps/desktop/viteChunks.ts`, `apps/desktop/src-tauri/src` (menu, link dialog, overwrite prompt, locale module), `packages/engine/src/semantic/heading.ts`, `apps/desktop/src/currentDocumentSearch.ts` + `searchFold.ts` + `findReplace.ts`, `packages/engine/src/stats.ts`, `packages/engine/src/export`, `apps/desktop/src/styles.css`, `apps/desktop/src-tauri/windows`, `scripts/generate-winget-manifests.mjs`
> **Related:** [`2026-08-16-17-i18n-design.md`](./2026-08-16-17-i18n-design.md), [`apps/desktop/AGENTS.md`](../../../apps/desktop/AGENTS.md), [`apps/desktop/src-tauri/AGENTS.md`](../../../apps/desktop/src-tauri/AGENTS.md), [`packages/engine/AGENTS.md`](../../../packages/engine/AGENTS.md)

## Problem

The app ships English and Chinese. Adding Korean and Japanese runs into five things.

1. **The locale set is hardcoded in eight places.** `Locale` is a two-value union in `i18n/index.ts`, compared against literals in `settings.ts:186`, `SettingsUpdatesSection.tsx:23`, cast in `SettingsModal.tsx:262`, matched in Rust `menu/labels.rs:82` and `document_links.rs:58`, and pinned in three test files. Every new locale edits all of them.
2. **Eager catalogs do not fit the bundle budget.** The entry chunk is 798,729 bytes against Vite's decimal 800 kB (`size / 1e3 > 800`, i.e. 800,000 bytes) warning limit, which leaves only 1,271 bytes (measured on HEAD `c531993`, `apps/desktop/dist/assets/index-CS5qDONF.js`). A minified catalog is about 24 kB (measured, esbuild, UTF-8: `en` 23,996 bytes, `zh` 23,966 bytes). Two more eager catalogs would add roughly 48 kB, and even the ~2–4 kB of new eager code in this design (registry, lazy loader, `searchFold.ts`, new `en` keys) will exceed the remaining 1,271 bytes and fail the zero-warning build gate unless `zh` is also moved out of the entry chunk. Raising the limit is what `apps/desktop/viteChunks.ts` was written to prevent.
3. **Korean and Japanese text exposes three text defects that English and Chinese do not.**
   - Find treats a voiced kana as its unvoiced base. が matches か, ぱ matches は, ガ matches カ, 한 matches 하, ﾊﾟ matches ハ, ｶﾞ matches カ, and a lone jamo ᆫ matches inside 국 (measured, 17 wrong results out of 58 hand cases, all false positives).
   - `headingSlug` strips kana voicing and leaves Hangul decomposed. がきぐ slugs to `かきく` and 한국어 slugs to a jamo sequence (measured). Exported HTML heading ids collide across voiced and unvoiced headings.
   - Word count counts every Hangul syllable as a word. 한국어 문장입니다 counts 8, where a Korean reader sees 2 words (measured).
4. **Several native surfaces are English only.** The overwrite prompt in `dialogs.rs:123`, the save-copy message in `conflictActions.ts:18`, the two save-copy status strings in `documentSaveRunner.ts:520,523`, the export dialog filter names in `exportPath.ts:12`, the NSIS installer (English and SimpChinese, where oh-my-md's own welcome, finish and MSI-block strings carry no language id and show one text to every locale, inferred), and the winget manifests (`en-US` and `zh-CN`). Three formatters follow the OS locale instead of the app locale.
5. **Auto detection is a bare prefix test.** `resolveLocale` reads `navigator.language` and tests `startsWith`, and `trusted_dialog_copy` does the same in Rust (`document_links.rs:59`). A prefix test matches inside a subtag, so `zha` gets Chinese today, and `jam` and `kok` would get Japanese and Korean (measured). English is not named as the fallback anywhere. It is the last `return` of the function.

## Principle

Every locale-dependent decision reads from one registry per layer. Nothing outside a registry compares a locale code to a literal. Copy stays in closed tables on the side that renders it, keyed by a locale code the renderer supplies and never a string it writes. One rule matches the system language against the registry, and the registry names English as the fallback.

## User-Facing Behavior

| Situation | What the user sees |
| --- | --- |
| Settings, language | Auto, English, 中文, 日本語, 한국어. Auto shows the system default language when it is supported and English when it is not. |
| First launch in Chinese, Japanese, or Korean | The window opens in the detected language, a few milliseconds later than today, and never shows a mix of two languages. English appears only when the catalog chunk fails or takes longer than one second, and the UI switches when it lands. |
| System language changes | The next launch follows the new system language, as long as the setting stays on Auto. |
| Switching language twice quickly | Only the latest choice applies. |
| Find, voiced kana | が no longer matches か. ｶﾞ matches ガ in both directions. |
| Find, Hangul | 한 matches 한 whether the document is composed or decomposed, and does not match 하. |
| Find, Latin | Unchanged. `e` still matches `é`. |
| Exported HTML | `<html lang>` carries the app language. Heading ids keep voicing and composed Hangul. |
| Word count | Korean counts space-separated runs, so 한국어 문장입니다 is 2 words. Chinese and Japanese keep per-character counting. |
| Overwrite prompt, save copy, export filters | Shown in the app language. |
| Dates and numbers | Formatted with the app language, not the OS language. |
| Windows installer | The language selector offers Japanese and Korean. |

## Module Design

### Locale registry (`apps/desktop/src/i18n/locales.ts`)

One dependency-free module owns the set and everything derived from it.

```ts
export const LOCALES = [
  { code: "en", tag: "en", labelKey: "settings.language.en", prefix: "en" },
  { code: "zh", tag: "zh-CN", labelKey: "settings.language.zh", prefix: "zh" },
  { code: "ja", tag: "ja", labelKey: "settings.language.ja", prefix: "ja" },
  { code: "ko", tag: "ko", labelKey: "settings.language.ko", prefix: "ko" },
] as const

export type Locale = (typeof LOCALES)[number]["code"]
export type StoredLocale = "auto" | Locale

export const FALLBACK_LOCALE: Locale = "en"

export function isLocale(value: unknown): value is Locale
export function isStoredLocale(value: unknown): value is StoredLocale
export function documentLang(locale: Locale): string
export function resolveLocale(stored: StoredLocale): Locale
export const localeOptions: readonly { value: StoredLocale; key: string }[]
```

`resolveLocale` keeps its current shape. It lowercases `navigator.language` and returns the code of the entry with the longest `prefix` that matches whole subtags, otherwise `FALLBACK_LOCALE`. A prefix matches when the tag equals it or continues with `-`, so `ja-JP` matches `ja` and `jam` does not.

| Consumer | Change |
| --- | --- |
| `i18n/index.ts` | `messages` is built from `LOCALES`; `syncDocumentLang` writes `documentLang(locale)` and `getDocumentLang()` exposes the active BCP 47 tag |
| `settings.ts:186` | The three-way literal comparison becomes `isStoredLocale(raw.locale) ? raw.locale : "auto"` |
| `SettingsModal.tsx:262` | The `as StoredLocale` cast at the trust boundary becomes `isStoredLocale(value) ? value : "auto"` |
| `SettingsUpdatesSection.tsx:23` | `getDocumentLang()` for `Intl.DateTimeFormat` |
| `useFindReplace.ts:428,453`, `VersionHistoryModal.tsx:46` | `toLocaleString(getDocumentLang())` |
| `App.tsx:77` | `documentIndex`'s `onError` callback uses module-level `t("outline.error")` instead of the initial render's `useT()` closure, so runtime locale switches apply |
| `entryName.ts:19` | The "keep in sync with `{en,zh}`" comment names the registry instead |

### System language detection

Auto reads one value, `navigator.language`. That is the language the WebView shows its own UI in, which follows the display language of the OS on each platform (inferred, not verified on macOS or Linux). Nothing else is consulted. `navigator.languages` is not read anywhere in the app (measured), and no Rust code queries an OS locale (measured, no hits for `GetUserDefaultUILanguage`, `LC_ALL`, `LC_MESSAGES` or `LANG` in `src-tauri`).

The ordered preference list is deliberately not walked. A system whose default language is unsupported shows English even when a supported language is listed second, because the default language is the one to detect.

Matching runs on whole subtags. A bare prefix test, which is what `resolveLocale` and `trusted_dialog_copy` use today, sends three real language codes to the wrong language (measured).

| Tag | `startsWith` | Whole subtag |
| --- | --- | --- |
| `jam` (Jamaican Patois) | `ja` | `en` |
| `kok` (Konkani) | `ko` | `en` |
| `zha` (Zhuang) | `zh` | `en` |
| `zho` (Chinese) | `zh` | `en` |

The `zho` row is right, because that code is Chinese. The other three are wrong, and two of them appear as soon as Japanese and Korean exist.

Auto resolves on every launch. Module init resolves it, and `initLocale` resolves it again once the stored setting loads, so a user who changes the OS language gets the new language at the next start without touching Settings. An unknown stored code becomes `auto` in the settings sanitizer and resolves the same way.

### Rust locale module (`apps/desktop/src-tauri/src/locale.rs`)

```rust
pub const LOCALE_TABLE: &[(&str, Locale)] = &[
    ("en", Locale::En),
    ("zh", Locale::Zh),
    ("ja", Locale::Ja),
    ("ko", Locale::Ko),
];

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Locale { En, Zh, Ja, Ko }

impl Locale {
    pub fn from_code(code: Option<&str>) -> Self
}
```

`from_code` applies the same rule as the renderer, lowercase then longest whole-subtag prefix. `zh-CN` maps to `Zh` as `trusted_dialog_copy` does today, while `jam`, `kok` and an unknown tag map to `En`. The renderer keeps sending a plain code over IPC. `set_menu_locale` and `resolve_document_link` keep their current signatures.

| Caller | Change |
| --- | --- |
| `menu/labels.rs:82` | `menu_strings` takes `Locale` and gains `Ja` and `Ko` arms, one struct literal per locale so a missing field is a compile error. `labels.rs` grows from 231 lines to about 380, under the 500 target (inferred from its two 73-line struct literals) |
| `menu.rs:34,177,328` | The menu state holds `Locale` instead of `String`, and `set_menu_locale` parses the IPC string with `from_code` at the boundary |
| `document_links.rs:39-64` | The two copy tables and `trusted_dialog_copy` move to `document_links/copy.rs`, declared with `mod copy;`, and gain two more tables. The function keeps its `Option<&str>` parameter, so `resolve_document_link` is unchanged |
| `dialogs.rs`, `dialogs/copy.rs` | A four-locale overwrite-copy table in `dialogs/copy.rs`, plus `locale: Option<String>` parsed via `Locale::from_code` on `pick_save_markdown` and `pick_export_path` |

Adding `locale` to the two picker commands follows root rule 6. The same change updates the Rust command, `desktopServices.ts` (including both `pick_export_path` call sites: `pickExportPath` at line 349 and `exportDiagnostics` at line 440), every TS consumer, and a Rust assertion that the prompt text comes from the closed table, mirroring `document_links_tests.rs:173`. Return types do not change, and no command is added or reclassified, so `security/command-inventory.toml` needs no edit.

`crossLayerConstants.test.ts` asserts that the locale codes in `LOCALE_TABLE` equal the TS registry codes, so the two sides cannot drift.

### Adding a language

Multilingual support is a goal, so a fifth language has to stay a data change. It adds one `LOCALES` entry, one lazy catalog pair, one `Locale` variant with its table arms, one NSIS language file and one winget locale. Detection, the store, the first-render gate and the bundle budget do not change. `LOCALE_TABLE` is a slice for that reason.

Two cases need more than data. A regional variant such as Traditional Chinese needs several prefixes, so `prefix` becomes a list inside the registry and the longest match still wins. A script with its own word boundary, such as Thai, needs a rule in `stats.ts`.

### Catalog delivery

Only `en` stays statically imported as the compiled-in fallback. Every non-English catalog (`zh`, `ja`, `ko`) loads lazily through dynamic `import()` (e.g. an explicit loader map or `import.meta.glob` excluding `en`), unifying all non-English locales onto a single delivery, race-guard, and error-recovery path. `i18n/index.ts:34-36` records the intent that module init resolves `auto` so a user renders in the correct locale on the first frame instead of briefly rendering English. Lazy catalogs keep that promise for Chinese, Japanese, and Korean by gating the first render instead of rendering English first.

```ts
export function initLocale(stored: StoredLocale, setMenuLocale?: MenuLocaleSetter): Promise<Locale>
export function setLocale(stored: StoredLocale): Promise<Locale>
```

Both resolve the target, take the next request sequence number, and await the catalog.

- When the catalog is already in memory (always true for `en`, and true for any other locale after its first load), the store flips synchronously and the returned promise is already resolved. This keeps the five e2e harnesses that call `setLocale("en")` at module top level working unchanged.
- When it is not, the store stays on the previous locale until the import settles, then flips, writes `<html lang>`, notifies subscribers, and calls the menu setter.
- A completion whose sequence number is stale is dropped. A rejected import keeps the previous locale, logs through `getGlobalLogger().warn("i18n", …)`, and resolves with the locale that is actually active. Failure never reads as success.
- Module init sets the current locale to `en` and applies `resolveLocale("auto")` only when that catalog is already in memory. `current` therefore always names a loaded catalog, which removes the missing English fallback in `useT` without adding one.
- The promise never rejects. Interactive locale changes (`useAppChrome.ts:228`) fire-and-forget with `void setLocale(...)`. Startup (`useAppLifecycleEffects.ts:194`) MUST `await initLocale(initial.locale, ...)` inside its existing `async` IIFE before running `openExternal`, `restoreSavedSession`, or `restoreDrafts`; otherwise, when the user's saved locale differs from the OS locale, synchronous `window.confirm(t(...))` prompts (`confirmRestore`, `confirmLargeOpen`, `confirmReadonlyOpen`) fire in English before the saved catalog settles.

`main.tsx` starts `initLocale("auto")` after the logger is installed and renders when it settles or after `INITIAL_CATALOG_TIMEOUT_MS = 1000` (guess), whichever comes first. The constant is single-use and lives next to the call. The window therefore opens in Chinese, Japanese, or Korean and never in English first. English shows only when the chunk fails or takes longer than the timeout, and the UI switches when it lands. The shorter alternative, rendering immediately and switching when the chunk lands, contradicts `i18n/index.ts:34-36`.

No global test preload. Because `zh`, `ja`, and `ko` load asynchronously and `initLocale`/`setLocale` return `Promise<Locale>`, existing tests that switch to `"zh"` synchronously (~11 files) are updated to `await initLocale("zh")` / `await setLocale("zh")`, `act(() => setLocale(...))` calls become `await act(async () => { await setLocale(...) })` so React 19 `act()` never receives an unawaited thenable, and `beforeEach(() => initLocale("en"))` / `afterEach(() => initLocale("en"))` hooks use block bodies (`{ void initLocale("en") }`) or `await` under strict TypeScript. The unloaded-catalog path gets its own dedicated tests instead of being hidden by a preload.

No `manualChunks` rule is needed, because dynamic imports split on their own. Each lazy catalog chunk (`zh`, `ja`, `ko`) will be about 24 kB (measured for `zh`: 23,966 bytes; inferred for `ja` and `ko`), far below the warning limit. `CHUNK_SIZE_WARNING_LIMIT` stays at 800. Moving `zh` out of the entry chunk frees 23,966 bytes immediately — dropping `index-*.js` from 798,729 bytes to roughly 775 kB — so after paying ~2–4 kB for the registry, lazy loader, `searchFold.ts`, and new `en` keys, the entry chunk keeps about 21–23 kB of headroom under the 800 kB gate. The three comments in `apps/desktop/viteChunks.ts` that claim the entry stays below 700 kB are false today (measured 798,729 bytes) and get corrected.

### Catalogs

`ja.ts`, `jaUpdates.ts`, `ko.ts` and `koUpdates.ts` mirror the existing pair. Each catalog has 533 keys, 84 of them with `{placeholder}` interpolation and 20 that are locale-neutral such as `settings.unit.px` and `about.platform.macos` (measured). The neutral keys stay as they are.

`i18nParity.test.ts` stops hardcoding the pair. It iterates every catalog module and checks the key set against `en`, the placeholder names per key, no empty values, and the `<html lang>` value for each locale against `documentLang`.

Two rules for whoever writes the copy (inferred). Japanese and Korean labels keep the `{name}` placeholders and the platform shortcut glyphs byte-identical, because `i18n.test.ts` pins those. Korean strings use spaces between words, and Japanese strings do not add spaces around Latin fragments.

### Remaining English-only copy in the renderer

| Location | Change |
| --- | --- |
| `conflictActions.ts:18` | `SAVE_COPY_SAME_PATH_MESSAGE` becomes a catalog key. `test/documentSaveRunner.saveCopy.test.ts:31` pins the new key |
| `documentSaveRunner.ts:520,523` | The two status strings become catalog keys |
| `exportPath.ts:12` | Stays pure. `desktopServices.ts` localizes the filter name at the call site instead of passing `format.toUpperCase()` |

### Engine: heading slugs

`headingSlug` gains one step, a recomposition after the combining marks are stripped.

```
NFKD → strip U+0300–U+036F → NFC → toLowerCase → strip everything outside \p{L}\p{N}\s- → trim → hyphenate
```

Measured results. がきぐ keeps its が, ぱぴぺ keeps its ぱ, ガギグ keeps its ガ, 한국어 comes out composed, ｶﾞｷﾞｸﾞ becomes ガギグ, and Latin, Chinese and ASCII are unchanged.

The blast radius is large and deliberate (measured over every code point that produces a slug). All 11,172 modern Hangul syllables change id, plus 164 other code points, 31 katakana and 27 hiragana, for 11,394 of 143,845. Today 8,718 code points share a slug with a different code point.

In-editor anchor navigation keeps working, because both sides of the comparison run through the same function. Exported HTML ids change for Hangul and voiced kana headings, and the `-1`, `-2` suffixes from `createHeadingIdGenerator` shift where two headings stop colliding.

### Find

The candidate generator stays as it is. `SearchCursor` already normalizes with NFKD, which makes it a superset matcher. The change is one accept step on every literal candidate.

```ts
fold(text, caseSensitive) =
  text.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").normalize("NFC")
  then toLowerCase() unless caseSensitive

accept(doc, request, match):
  reject when the character at match.from is a mark
  extend match.to over the marks that follow it, up to MAX_TRAILING_MARKS
  accept when the slice equals the query
  accept when fold(slice) === fold(request.query)
```

Marks are eight explicit ranges (484 code points total, measured), not `\p{M}`:

- `U+0300–U+036F` (Combining Diacritical Marks)
- `U+1AB0–U+1AFF` (Combining Diacritical Marks Extended)
- `U+1DC0–U+1DFF` (Combining Diacritical Marks Supplement)
- `U+20D0–U+20FF` (Combining Diacritical Marks for Symbols)
- `U+FE20–U+FE2F` (Combining Half Marks)
- `U+3099–U+309A` (Combining Katakana-Hiragana Voiced / Semi-Voiced Sound Marks)
- `U+FF9E–U+FF9F` (Halfwidth Katakana Voiced / Semi-Voiced Sound Marks)
- `U+1160–U+11FF` (Hangul Jamo medial V-jamo `U+1160–U+11A7` and trailing T-jamo `U+11A8–U+11FF`)

U+FF9E, U+FF9F, and Hangul V/T-jamo are not `\p{M}` in the JavaScript engine (measured), so a property escape would miss the cases this change exists for. Hangul leading L-jamo (`U+1100–U+115F`) is deliberately excluded: it starts an NFD Hangul syllable, so including it would cause the mark-start rejection rule to drop every NFD Hangul match. The fold strips U+0300–U+036F only, so が stays distinct from か while ｶﾞ still equals ガ. Stripping the accents is what keeps `e` matching `é`, which is today's behavior. The plain NFKD fold without stripping was measured too and rejected, because it turns `e` versus `é` from a match into a miss.

A fast path skips the fold when the cursor reports `precise`, the query's first NFKD unit is not a mark, and the character at `match.to` is not a mark. CodeMirror documents `precise` as the match starting and ending on source character boundaries, so with a case-sensitive search the source range normalizes to exactly the normalized query and the fold comparison holds by construction (inferred). The mark-start rejection holds as well, because all 484 characters in the mark ranges normalize to mark characters only (measured). With a case-insensitive search the fast path keeps today's cursor behavior wherever the Unicode lowercase mapping is context-dependent, such as Greek final sigma, or where a mark has a case mapping, such as U+0345.

Verification against a replica of the module (measured).

- The 58-case hand matrix gives 17 wrong results for the current code, all false positives, and none for the full rule or the fast path.
- A differential against an independent reference matcher over 16,000 seeded random cases built from Latin, kana, halfwidth kana, Hangul, jamo and combining marks, 702 of them with a match, gives 0 mismatches for next, previous and count, and 0 relocation failures, for both variants.
- Eleven window-boundary checks are right with the production `literalOverlap`, which does not change. They cover the pinned decomposed-literal expectation in `currentDocumentSearch.test.ts:328`, NFD Hangul, NFD hiragana and katakana, and halfwidth katakana, each with a voiced and an unvoiced query.

Behavior that changes with the step, besides the wrong matches going away.

- A match now ends after the whole cluster. Replacing `e` where the `e` carries a following U+0301 covers the mark too, where today it leaves a stray mark behind.
- The whole-word check runs on the accepted range, so a mark after a match no longer hides the following letter. Decomposed and precomposed text then agree on what a whole word is (inferred).
- A caret placed between a base character and its mark can get a previous match that ends past the caret.
- No match may start on a mark, so a query that is itself a lone mark never matches.

Everything that consumes a cursor goes through the one accept function, so `advance`, `firstMatch`, `lastMatch`, `scanBackward`, `matchStillValid`, `collectViewportMatches`, `replaceCurrentSpec` and `buildReplaceAll` cannot disagree. `advance` returns the accepted match (range plus regex groups) instead of a boolean, and the three callers that read `cursor.value` (`currentDocumentSearch.ts:101,133,313`) use the returned value. Regex requests skip the accept step, because their candidates are already exact.

The fold, the mark ranges, `MAX_TRAILING_MARKS = 8` (guess), the accept function, and `createLiteralMatcher` (which binds the precomputed folded query and leading-mark flag for cursor consumers) live in one new desktop module, `apps/desktop/src/searchFold.ts`.

Two other matchers stay out of scope and become documented ceilings.

- `findReplace.ts::collectMatches` and `replaceAll` run a plain `RegExp` with no normalization. They serve the non-`Text` fallback path and the fallback match count in `FindBarHost.tsx:328`, so their counts can disagree with the real path for decomposed or halfwidth text. Making them share the fold is a follow-up unit.
- Rust folder search in `workspace/search.rs:499` matches with `regex::escape` and no normalization. A Korean file name that macOS returns in NFD will not match a composed query (inferred). `unicode-normalization` is not in `Cargo.lock` (measured).

Cost of the accept step, on a synchronous full-document scan of the replica (measured, median of 7 alternating runs).

| Document | Current | Full rule | Fast path |
| --- | --- | --- | --- |
| Latin, 4 MB, 50,000 hits | 293 ms | 331 ms | 309 ms |
| Latin, 4 MB, 100 hits | 293 ms | 290 ms | 293 ms |
| Korean, 1.4 MB, 80,000 hits | 141 ms | 194 ms | 160 ms |
| Japanese, 4 MB, 200,000 hits | 147 ms | 310 ms | 204 ms |
| Dense, 256 KiB, 262,144 hits | 23 ms | 52 ms | 35 ms |

What limits the number is one `sliceString` call per candidate on the fast path and two more `normalize` calls on the full rule. At 100 hits the cost disappears into the scan. Every candidate in these five documents reports `precise` (measured), so the fast path applies to all of them. An ASCII fast path was measured and dropped because it changed nothing. A variant that normalized both sides inside the cursor was 2× to 5× slower and lost decomposed queries, so it was dropped as well.

Production reaches these numbers only through replace-all. `useFindReplace.ts:445` calls `buildReplaceAll` in one synchronous call on the main thread for every query that is not a Safe Mode regex, capped at `MAX_REPLACE_ALL_MATCHES = 100_000`. The count job runs in 4 ms slices and stops at 10,000 matches (`searchCountJob.ts:21,47`, `FindBarHost.tsx:248`), and the viewport highlighter stops at 1,000 (`currentDocumentSearch.ts:30`). The Korean row is therefore the realistic worst case, 19 ms over 141 ms. The two rows above 100,000 hits are beyond every production cap.

### Engine: word count

Hangul joins ASCII alphanumerics in a single contiguous run rule (`[\p{Script=Hangul}A-Za-z0-9]+`). Han, hiragana, and katakana keep per-character counting, which is the convention Japanese and Chinese readers expect (inferred). Combining Hangul and ASCII alphanumerics into one run matches Korean *eojeol* (어절) counting — particles attached to Latin words or numbers without spaces (such as `React로` or `3개`) count as 1 word rather than 2, matching standard Korean word processors.

| Text | Today | Run rule | `Intl.Segmenter` |
| --- | --- | --- | --- |
| 안녕하세요 | 5 | 1 | 1 |
| 한국어 문장입니다 | 8 | 2 | 2 |
| 한글 테스트 123 | 6 | 3 | 3 |
| React로 3개 작성 | 5 | 3 | 4 |
| ㅎㅏㄴㄱㅡㄹ | 6 | 1 | 1 |
| abc123 中文 한글 カナ | 7 | 6 | 4 |
| こんにちは 世界 | 7 | 7 | 2 |

The pinned `abc123 中文 한글 カナ` expectation of 7 becomes 6. `LEGACY_WORD` in `stats.test.ts` changes with `WORD` in `stats.ts`. The chunk-boundary dedupe in `countWordsInTextRange` (also consumed by `documentIndex/incrementalStats.ts`) currently checks `isAsciiAlnum` only (measured), so it is generalized to test the exact same `[\p{Script=Hangul}A-Za-z0-9]` class on the first and last character of each Rope chunk. Using the same predicate keeps `documentStats` and `countWordsInTextRange` identical even when a Rope chunk splits inside a Hangul run or between `React` and `로`.

### Export and fonts

`exportHtml` and `exportRichHtml` gain an optional host-supplied `lang` tag, validated against a BCP 47 shape and omitted when it does not match. The engine never imports desktop i18n, so the host passes `getDocumentLang()`. Callers are `appExportActions.ts:121` and `apps/web/src/scripts/mountEditor.ts:149` (`clipboardCopy.ts` does not pass `lang` because rich copy strips the `<html>` shell).

Appending Japanese and Korean families after Simplified Chinese in one flat stack is not enough: `"PingFang SC"` is preinstalled on macOS and `"Microsoft YaHei"` / `"Noto Sans CJK SC"` are common on multilingual Windows and Linux machines, so a SC-first stack intercepts Japanese Kanji (and Korean Hanja) and renders them with Simplified Chinese glyph shapes. Instead, `apps/desktop/src/styles.css` and `EXPORT_BODY_CSS` in `packages/engine/src/export/styles.ts` order the CJK fallback stack by `<html lang>` (via a `--omd-cjk-font-family` token on `:root` with SC first, overridden on `html[lang="ja"]` with `"Hiragino Sans", "Yu Gothic UI", "Meiryo", "Noto Sans CJK JP"` first, and on `html[lang="ko"]` with `"Apple SD Gothic Neo", "Malgun Gothic", "Noto Sans CJK KR"` first, keeping the remaining CJK families as fallbacks for mixed-script documents). On Windows, where `"Microsoft YaHei"` also covers kana poorly, a `unicode-range: U+3040-30FF, U+31F0-31FF, U+FF66-FF9F` `@font-face` targeting `"Yu Gothic UI"` / `"Meiryo"` (the pattern used in OpenIDEA's `tokens.css`) keeps kana crisp even when viewing Japanese text under a `zh-CN` UI locale. Note that `useDocumentAppearance` (`useShellEffects.ts:53`) sets `--omd-font-family` from `settings.fontFamily` (defaulting to `FONT_FAMILY_PRESETS[0]`, `"system-ui, -apple-system, 'Segoe UI', sans-serif"`), so mounted editor body text relies on OS `system-ui` honoring `<html lang>` while `--omd-ui-font-family`, pre-hydration `.cm-content`, and `EXPORT_BODY_CSS` use the explicit locale-ordered stacks. The Linux native PDF path already routes Korean, Japanese, and Simplified Chinese CIDFonts (`export_pdf_text.rs:130-156`), so it needs no change.

### IME

`e2e/ime-and-inline-boundaries.spec.ts` covers Chinese composition only (measured). It gains Japanese and Korean cases using the same CDP `Input.imeSetComposition` approach. Whether multi-segment Japanese conversion can be driven that way is a guess.

### Packaging

NSIS. The `installerHooks` file is included before `MUI_LANGUAGE`, so `LangString` calls there do not see the language ids. Two minimal four-language installers compiled with the local `makensis` show it (measured).

| Layout | Result |
| --- | --- |
| `LangString`s in the hook, before `MUI_LANGUAGE` | Warnings 7025 ×4, 6030 ×3, 6040 ×5, exit 0 |
| `LangString`s in per-language files included after `MUI_LANGUAGE` | No language warnings, exit 0 |

The hook today defines five `LangString` names in two languages, which are the welcome title and text, the finish title and text, and the silent MSI block. Without a language id they collapse into one entry per name, so every locale sees one of the two texts (inferred from the warnings and the hook's own comment at `installer-text.nsh:32-34`). A sixth string, `OMD_MSI_REMNANT_BLOCK`, is a `!define` that concatenates English and Chinese for the same reason. Tauri's own 28 built-in strings per language (Tauri 2.12.6) are fine, because its per-language files are included after `MUI_LANGUAGE`.

The fix moves oh-my-md's six strings into per-language files.

1. `bundle.windows.nsis.languages` gains `"Japanese"` and `"Korean"`.
2. One build emits the four per-language files next to the generated `installer.nsi`. The Tauri CLI binary contains the `LANG_JAPANESE` and `LANG_KOREAN` templates and Japanese and Korean installer copy (measured by token counts in the binary), so the two new files are expected (inferred).
3. Each emitted file is copied to `windows/nsis-languages/` and gets the six `LangString`s appended. A `customLanguageFiles` entry replaces the emitted file, so the copy has to keep Tauri's 28 built-in strings (Tauri 2.12.6; `28 + 6 = 34` `LangString`s per file). `SimpChinese.nsh` is updated with Tauri 2.12.6's full 28 built-in keys plus the six oh-my-md strings.
4. `customLanguageFiles` gains `English`, `Japanese` and `Korean`.
5. `installer-text.nsh` keeps its other `!define`s, the preinstall hook, `Var OMD_EXIT` and `.onInstFailed`, and reads the remnant message as `$(OMD_MSI_REMNANT_BLOCK)`.

The selector follows the same rule as the app. The template inserts `MUI_LANGDLL_DISPLAY` in `.onInit` when `displayLanguageSelector` is true (measured in the CLI binary). The LangDLL plugin preselects the system UI language when it is in the list and the first language otherwise (inferred), and English is first in `languages`. An unsupported system language therefore gets the English installer.

The custom files can drift from Tauri's table when the CLI is upgraded. Unit 11 adds a static parity check asserting that all four `windows/nsis-languages/*.nsh` files declare the exact same `LangString` key set (28 Tauri 2.12.6 keys plus the 6 oh-my-md keys, 34 total) so missing or mismatched keys fail CI immediately. Runtime display of the localized wizard was not verified, only compilation.

Winget. `scripts/generate-winget-manifests.mjs` gains `ja-JP` and `ko-KR` locale manifests next to `en-US` and `zh-CN`, and its pinned test at `generate-winget-manifests.test.mjs:36` covers all four.

## Delivery Sequence

Each unit ends in the check named in the last column. Units are independent pull requests, opened as drafts.

| Unit | Change | Check |
| --- | --- | --- |
| 1 | Locale registry, consumers (including `App.tsx:77` module-level `t`), Rust locale module, drift assertion | `pnpm test:desktop` |
| 2 | Lazy `zh`, `ja`, and `ko` catalogs, sequenced locale switch, first-render gate in `main.tsx`, `await initLocale` in `useAppLifecycleEffects.ts`, async `zh` test updates, false comment fix in `apps/desktop/viteChunks.ts` | `pnpm test:desktop`, `pnpm build:web` with zero warnings |
| 3 | `ja` and `ko` catalogs, generalized parity test | `pnpm test:desktop` |
| 4 | Rust menu, link dialog and overwrite copy, `locale` on the two picker commands (including both `pick_export_path` callers in `desktopServices.ts`) | `cargo fmt -- --check`, `cargo clippy --all-targets -- -D warnings`, `cargo test --lib --bins --tests`, `pnpm test:desktop` |
| 5 | Save-copy and export filter copy | `pnpm test:desktop` |
| 6 | Heading slug recomposition | `pnpm test:engine` |
| 7 | Find accept step, shared accept function, differential test in the repo | `pnpm test:desktop` |
| 8 | Hangul+ASCII run word count and generalized chunk-boundary dedupe | `pnpm test:engine` |
| 9 | Export `lang`, locale-ordered CJK font stacks, locale-aware formatters | `pnpm test:engine`, `pnpm test:desktop` |
| 10 | Japanese and Korean IME cases | `PW_PORT=9431 pnpm test:e2e` |
| 11 | NSIS languages + `LangString` parity test, winget locales | NSIS compile with no language warnings, `pnpm test quality` |
| 12 | Manual QA and docs | `pnpm verify` |

Units 4 and 5 can run beside each other, and so can 6, 7 and 8. Unit 3 needs 1 and 2. Everything else depends only on unit 1.

Per the root operational safety rule, isolate implementation work in `.worktrees/ko-ja-i18n` so concurrent changes in the main checkout stay untouched.

## Invariants

- No file outside a registry compares a locale code to a literal.
- Auto resolves the system default language through the registry on every launch, and an unsupported language resolves to English.
- The renderer supplies a locale code, never user-facing copy. Rust copy comes from closed tables.
- `t()` is total and synchronous, and English is always loaded.
- The store's current locale always names a loaded catalog.
- A stale catalog load never replaces a newer choice, and a failed load never reports the requested locale.
- The first render happens after the initial catalog resolves or the startup timeout elapses, whichever comes first.
- The engine never imports desktop i18n. Hosts pass tags and labels.
- Every search cursor consumer goes through the one accept function.

## Testing

| Layer | Cases |
| --- | --- |
| `test/locales.test.ts` (new file) | `resolveLocale` for `zh-CN`, `zh-TW`, `ja`, `ja-JP`, `ko`, `ko-KR`, `en-GB`, `fr-FR`, `jam`, `kok`, `zha`, `und` and an explicit code; guards accept and reject; `documentLang` per locale; `FALLBACK_LOCALE` is a registry code |
| `test/i18nParity.test.ts` | Every catalog against `en` for keys, placeholders and non-empty values; `<html lang>` per locale |
| `test/i18n.test.ts` | A locale switch to an unloaded catalog keeps the previous locale until it resolves; two quick switches apply only the second; a rejected import keeps the previous locale and logs; a loaded catalog applies synchronously |
| `test/settings.test.ts` | `ja` and `ko` survive the sanitizer, and an unknown code still becomes `auto` |
| `test/crossLayerConstants.test.ts` | `LOCALE_TABLE` codes equal the TS registry codes |
| Rust | `from_code` for `zh-CN`, `ja-JP`, `ko-KR`, `jam`, `kok` and an unknown tag; `menu_strings` for all four locales; link dialog copy for `ja`, `ko`, `zh-CN` and an unknown code; overwrite prompt copy per locale; `serde_json` casing assertions unchanged |
| `packages/engine/test/headingSlug.test.ts` (new file) | Voiced kana, decomposed kana, halfwidth kana, composed and decomposed Hangul, Latin with accents, Chinese, ASCII, and the collision count before and after |
| `apps/desktop/test/searchFold.test.ts` (new file) | The 58-case matrix as a table plus Hangul compatibility jamo (`ㄱ`, `ㅎ`, `ㅏ`, `ㅋㅋㅋ`); the seeded differential against the reference matcher; the eleven window-boundary cases; next, previous and count agree; a match re-located inside its own range is identical; whole-word on decomposed and precomposed text agree |
| `packages/engine/test/stats.test.ts` | The word-count table above (including `React로 3개 작성`); a Hangul run and a mixed `React로` run split across a Rope chunk boundary each count once (matching `incrementalStats`); the legacy comparison still holds |
| NSIS parity (quality / desktop test) | All four `windows/nsis-languages/*.nsh` files declare the exact same `LangString` key set |
| Real browser | Japanese and Korean composition in `e2e/ime-and-inline-boundaries.spec.ts`; language switch in `e2e/app-flows.spec.ts`; exported HTML carries `lang` |

## Non-Goals

- The website under `apps/web`. It has its own `Locale` union in `src/lib/site.ts`, its own `zh` checks in `src/data/samples.ts` and `src/scripts/mountEditor.ts`, its own `html[lang="zh-Hans"]` CSS, and a Starlight locale list. Localizing it is a separate decision.
- ICU MessageFormat or plural categories. The current keys need none for these four languages (inferred).
- Right-to-left layout.
- Locale-specific line breaking beyond what `styles.css` already does.
- Per-document language detection.
- Walking `navigator.languages` past the default language.
- A new runtime dependency.

## Known Ceilings

- Rust error text appended to toasts stays English.
- Detection reads the WebView's `navigator.language`, which follows the OS display language (inferred, not verified on macOS or Linux). A WebView that reports a different language is the one way Auto can show a language the OS does not use.
- A Traditional Chinese system (`zh-TW`, `zh-Hant`) gets the Simplified Chinese catalog, as today, until a variant entry exists.
- The native menu bar is macOS only (`menu.rs:183`) and starts in English (`menu.rs:49`) until the renderer reports the detected locale, so a Japanese or Korean user can see an English menu bar for a moment at startup, as Chinese users do today (inferred).
- Folder search has no Unicode normalization, so an NFD Korean file name may not match a composed query on macOS (inferred).
- The non-`Text` find fallback and the fallback match count do not fold, so they can disagree with the real path for decomposed or halfwidth text until that follow-up unit lands.
- The Windows font picker shows the en-US spelling of family names.
- Exported heading ids change for every Hangul heading and for voiced kana headings.
- The IME suite drives composition text, not a real input method, so multi-segment conversion is not covered.
- The find accept step costs nothing measurable at 100 hits and 1.05× to 1.52× at 50,000 hits or more with the fast path, and 1.13× to 2.26× with the full rule, on a synchronous full-document scan. Only replace-all pays it in one call.
- The fast path keeps today's cursor behavior for a case-insensitive search where the lowercase mapping is context-dependent, such as Greek final sigma.
- No match may start on a mark, so a lone combining mark cannot be searched for, and a match never extends over more than `MAX_TRAILING_MARKS` marks.
- A caret inside a cluster can get a previous match that ends past the caret.
- `wholeWordEdgesMatch` in `currentDocumentSearch.ts:60` checks ASCII `\w` only, so Whole Word mode does not enforce word boundaries around Hangul runs.
- `StatusBar.tsx:64` renders the raw editor mode string (`live` / `source`) without localization, as today.
- Already-mounted Mermaid and broken-image widgets keep the label text from when their DOM was built until re-rendered after a live locale switch (newly opened table/image context menus and newly rendered widgets follow the new locale immediately via dynamic label getters).
- The entry chunk keeps about 21–23 kB of headroom under the 800 kB warning limit once `zh` is lazy-loaded alongside `ja` and `ko` (inferred from 798,729 B minus 23,966 B `zh` plus ~2–4 kB new eager code).
- The startup timeout branch in `main.tsx` has no test, because making a local chunk hang is not something a test should do.
- A user whose stored language differs from the OS language sees the OS language until settings load, as English and Chinese users do today.

## Documentation Follow-Up

- `docs/manual-qa.md:444` claims conflict banner labels and durability banners are still English under Chinese. The `zh` catalog has `conflict.action.*` and `save.durabilityWarning` (measured), so that paragraph is stale and gets rewritten, and a Japanese and Korean section is added.
- `docs/memory/known-gotchas.md:353` records that `installerHooks` is included before `MUI_LANGUAGE`. The resolution in unit 11 changes the advice, so the entry is updated.
- `apps/desktop/AGENTS.md:31,130` lists `src/viteChunks.ts` (actual path: `apps/desktop/viteChunks.ts`) and says the eager graph stays under the 700 KiB budget (false today: measured 798,729 bytes before moving `zh` lazy). Both get corrected alongside the lazy catalog documentation.
- `docs/superpowers/specs/2026-08-16-17-i18n-design.md` §9 (`对后续规格提供的稳定接口`, line 171) already says that widening the `StoredLocale` union and adding a `t()` / `menu_strings` branch is the extension path. This design follows that path and adds a registry. An English pointer to this design is appended to that section.
- README and CHANGELOG at release time.
