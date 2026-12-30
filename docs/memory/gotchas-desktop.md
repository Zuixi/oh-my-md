# Desktop Gotchas

Deep-dive traps for `apps/desktop/src` (React host, CodeMirror hosting, CSS, IPC callers,
paste, theme). Condensed rules live in [`apps/desktop/AGENTS.md`](../../apps/desktop/AGENTS.md).
One-line index: [`known-gotchas.md`](./known-gotchas.md).

## Right-click paste on macOS deletes extra lines (WebKit selectionchange + skipAtomsForSelection)

On macOS WKWebView (Tauri), right-clicking fires this synchronous chain **before** `contextmenu` fires:

```
mousedown (button=2)
  → CM's mousedown: setSelectionOrigin("select.pointer"), flush()
selectionchange (WebKit moves/extends native selection to the clicked line)
  → onSelectionChange → flush(false) → applyDOMChange
    → lastSelectionOrigin == "select.pointer" → skipAtomsForSelection(atomicRanges, newSel)
    → view.dispatch({ selection: expandedSel })   ← CM state is now corrupted
contextmenu fires
paste fires
  → CM's doPaste uses view.state.selection.main (the corrupted, expanded selection)
  → replaces 2 lines instead of inserting at cursor
```

The `skipAtomsForSelection` call expands the WebKit selection outward to the nearest atomic-range boundary, which can push `selection.to` past one or more newlines on empty lines.

**Fix**: `clipboardPasteExtension` captures `view.posAtCoords({ x, y })`, restores that mapped target before dispatch, and owns every rich paste event. Keyboard, menu, image-only, and right-click routes now share the same queued identity/path/range validation. An `updateListener` drops a saved right-click target as soon as the selection moves away.

## Dispatching changes without a selection leaves the caret before the insert

CodeMirror maps the old selection through a transaction's changes when the spec carries no `selection`: `Transaction.newSelection` falls back to `startState.selection.map(changes)`, which uses `assoc = -1` for empty ranges. A caret sitting exactly at an insertion boundary therefore stays **before** the inserted text instead of moving to its end.

Every custom insert path that bypasses CM's default commands must set the caret explicitly:

```ts
view.dispatch({
  changes: { from, to, insert },
  selection: { anchor: from + insert.length },  // matches CM doPaste / replaceSelection
  userEvent: "input.paste",
  scrollIntoView: true,
})
```

Do not "simplify" this to `view.state.replaceSelection(insert)` on async paths: it re-reads the selection after `await`. `pasteBookmark.ts` maps captured ranges and `pasteJob.ts` revalidates identity/path/readOnly immediately before effects and dispatch.

Related trap: `ViewUpdate` exposes `selectionSet`, not `selectionChanged` — the latter is `undefined` at runtime and vitest does not type-check, so the mistake only surfaces as a silently inert listener.

## Normalization banner accessibility traps

Native `disabled` on banner buttons drops keyboard focus to `document.body` the moment the button is clicked. Use `aria-disabled="true"` plus a handler guard so Tab focus stays on the control while save/reject runs.

The live region host must exist in the DOM from the first frame. Inserting `role="status"` together with its announcement text often stays silent in VoiceOver and NVDA. `NormalizationBanner` mounts an empty status region for the whole session; only the message `<span>` carries `role="status"`, keeping action button names out of the announced region.

## Relative image source and filesystem path are different concerns

Image paste writes bytes beside the document and inserts a relative Markdown path such as `assets/pasted-....png`. The engine deliberately does not guess how that path becomes a browser-loadable URL.

`editorExtensions({ resolveImageSrc })` is the host integration point. Its default is identity. In a Tauri WebView, leaving a document-relative filesystem path unresolved can make the image load relative to the application origin rather than the Markdown file.

Keep the Markdown source relative; resolve only for preview display.

## Image paste is a two-step consistency operation

Rust `write_paste_assets` validates bytes and creates collision-safe paths without accepting caller-selected destinations. The host dispatches Markdown while the returned batch is pending, then commits cleanup ownership; stale/error paths discard the exact registered files. Never discard after a successful document dispatch, even when the commit acknowledgement fails. Local preview URLs still require `allow_document_assets`; the static asset protocol scope stays empty.

## Window listeners can capture stale React state

Open/save shortcuts are registered once at window scope. The stable listener must call functions stored in refs so it sees the current document path and editor instance.

Adding changing React values to the listener effect can cause repeated registration; capturing them with an empty dependency array causes stale behavior.

## Tab identity and document identity are different

`EditorSession.id` is the stable tab key (one `EditorView` / host per tab). `documentId` increments when a file is opened or reloaded so in-flight image paste and save operations can detect a stale session. Do not increment `id` on open: React would remount the host and destroy undo history.

Cmd+O replaces the active tab. File-tree / search open in a new tab, or focus an existing tab with the same path. Switching tabs hides hosts; do not stuff multiple documents into one `EditorState`. The Files sidebar is always mounted; opening a file asks Rust (`allow_workspace_dir`) to promote its parent and commits `workspace.folder` only after a `granted` outcome (`notPromotable` for `$HOME`/filesystem roots leaves the file standalone with no toast; a rejected grant commits nothing and reports through `reportError`). Expanding a directory lists that folder in place and must not replace `workspace.folder`. Open / Open Folder / Save / Save As / Export live in the native File menu and Cmd+K, not in a chrome export panel.

PDF and image export cannot use a hidden iframe `print()` or `html-to-image`. Tauri on macOS is WKWebView/Safari: `display:none` iframes do not print, and `html-to-image` depends on SVG `foreignObject`, which WebKit does not rasterize. Load the HTML projection in an offscreen `WKWebView` and call `createPDFWithConfiguration`, then write the bytes in Rust. PNG is that PDF rasterized with `NSImage` — do not use `takeSnapshotWithConfiguration` with `afterScreenUpdates` on an offscreen window; WindowServer never presents it, the completion never fires, and no file is written. Save panels often omit the extension; append `.png`/`.pdf` when missing. Do not capture the live CodeMirror widget DOM.

Autosave (about 1.5s, pathed documents only) and Cmd+S share the same save queue. Untitled buffers go to recovery files only. Startup recovery must prompt; never silently overwrite. External file changes are detected by fingerprint polling: clean tabs get a non-modal external-changed notice; dirty tabs and conflict states keep local text and show the conflict/save banner — never silent overwrite. StatusBar path + dirty ` •` must stay one text node so session tests can `getByText` the exact path.

`services.reportError` is `window.alert` in production, so anything on a per-document-change path must not report every failure. Recovery writes run on every change: `recoveryWriter.ts` reports the first failure per tab, logs the rest with key and path, and re-arms after a successful write or when the tab closes. Swallowing the rejection instead hides a broken recovery directory; reporting each one makes the editor unusable.

## Dirty state needs a saved-content baseline

`App.tsx` receives every document change through `EditorView.updateListener` and compares the current text with the last successfully opened or saved snapshot. A one-way boolean ("a change happened") is insufficient because undo can return to the clean baseline.

Opening a document creates a new `EditorState` after synchronizing its path. This both resets undo history and lets relative-image resolution use the correct path during the first decoration build. Save completion may update the clean baseline only for the same document session; edits made during a pending save must remain dirty.

## Cross-layer constants must stay in sync (TS ↔ Rust)

Behavioral limits exist on both sides of the IPC boundary and nothing in the build connects them: `MAX_IMAGE_BYTES` (paste), `MAX_RECENT_FILES`, `MAX_SEARCH_HITS`, the markdown extension list, the `.md` create/rename requirement, and the `assets` directory name. TypeScript compiles fine against a stale value and desktop tests mock services at the TS boundary, so drift only shows at runtime — an oversized paste rejected by Rust after the frontend allowed it, or a search cap that stops matching the UI's "Results limited to N" text.

Both sides define named constants (`apps/desktop/src/constants.ts`; Rust `lib.rs`/`workspace.rs`), and `apps/desktop/test/crossLayerConstants.test.ts` parses the Rust `const` definitions and asserts they equal the TS values. When a shared limit changes or a new one is added, update the TS constant, the Rust constant, and the test together; do not leave one side as a bare literal.

## Shortcut sources: menu, window, keymap, palette

A shortcut can live in four places that must agree: the native menu accelerator (`menu.rs`), the window keydown handler (`App.tsx`, driven by `shortcuts.ts` `WINDOW_SHORTCUTS`), the CodeMirror keymap (engine `markdownKeyBindings`/`toggleKeyBindings`), and the command-palette display. Adding a second literal for the same shortcut is how they drift — e.g. the native menu shows `Cmd+N` while the palette shows another key, or a menu item id is renamed in `menu.rs` and `MENU_TO_COMMAND` no longer maps it, so the item silently does nothing.

Sources of truth and guards: window shortcuts and their display live only in `shortcuts.ts`; format/mode labels are derived in the engine and imported by the desktop (`markdownShortcutLabels`/`toggleShortcutLabels`); `packages/engine/test/shortcuts.test.ts` asserts each `display` matches its CM `key`; `apps/desktop/test/crossLayerMenu.test.ts` parses `menu.rs` (both `item(` and `check_item(`) and asserts every item id maps via `MENU_TO_COMMAND` and every accelerator matches the shortcut label — window or engine format. Change a shortcut in one binding entry, never in the consumer.

Since the menu gained Format/View items, macOS menu accelerators also bind engine-owned shortcuts (⌘B, ⌘E, …). The native menu intercepts the key before the webview, so on the desktop those toggles always route through `menu-command` → App command (and the engine keymap binding never fires there — it still works in browser/tests). The View menu checkboxes are mirrored by the frontend pushing `ViewMenuState` through `set_view_menu_state` (Rust `CheckMenuItem::set_checked` on stable ids); source mode is tracked in React (`sourceMode`) because every toggle path now funnels through the App "source" command.

**Do not use `PredefinedMenuItem` for window actions.** `minimize`/`maximize`/`fullscreen`/`bring_all_to_front` set macOS selectors (`performMiniaturize:`/`performZoom:`/…) that are sent through the responder chain and do not act on the Tauri window — the items render but clicking does nothing. Tauri itself does not handle predefined item events either (its docs show the app matching `event.id() == "quit"` manually), and on macOS muda assigns predefined items opaque counter ids, so they cannot be matched by a stable id anyway. Use regular `MenuItem`s with stable ids (`window-minimize`, …) and handle them in `handle_window_command` in `menu.rs`. Window items are exempt from the `MENU_TO_COMMAND`/shortcut drift guards; `crossLayerMenu.test.ts` skips ids prefixed `window-` and asserts the exact native set.

## Statusbar word count is debounced; find scans are memoized

`documentStats` is a full-document scan, so `App.tsx` computes it from `deferredDoc`, which lags `doc` by `STATS_DEBOUNCE_MS` (250 ms). A test that emits an edit and synchronously asserts the statusbar text (`"N words · M chars"`) will fail — wait out the window (`waitFor`) or advance fake timers past 250 ms (`test/App.stats.test.tsx` is the pattern). `collectMatches`/`validateFindPattern` run in `useMemo` keyed on the find inputs and `doc`, so they rerun only on real changes, not per render; assertions about match counts after typing are unaffected because `doc` changes on every edit.

## CodeMirror `readOnly` is advisory — every dispatch site must guard itself

`EditorState.readOnly.of(true)` only blocks typed input in the view layer.
Keymap commands (engine format/lists `dispatchSpec`s, `markdownKeymap`),
`orderedRenumber` normalization dispatches, widget interactions (checkbox
click, the rendered and floating table toolbars), and `domEventHandlers` all dispatch
transactions directly and sail past the view's readOnly interception. The
`domEventHandlers` family covers more than `htmlPaste` (which runs **before**
the builtin paste handler's readOnly branch; handlers are first-true-wins):
the image **drop** handler in `apps/desktop/src/imagePaste.ts` likewise runs
before the builtin drop branch, and the drop/paste/pick paths all funnel
through `insertImageFile` — which guards `state.readOnly` itself before any
asset read/write. The earlier desktop paste handler also guards `readOnly`
before its saved context-menu target dispatch; otherwise moving it ahead of
engine rich paste would let right-click plain text mutate a read-only document.
Belt and braces: `pickAndInsertImage` refuses to open the
file picker, the App insert-image command checks `readonlyTabsRef`, and App
autosave never schedules for a readonly tab, so no mutation path can persist
changes to the user's ≥50MiB HUGE file. Every doc-changing dispatch site must
still check `state.readOnly` itself. Guard suite:
`packages/engine/test/readonly-guards.test.ts` plus the desktop cases in
`apps/desktop/test/Editor.test.ts`, `apps/desktop/test/imagePaste.test.ts`, and
`apps/desktop/test/App.largeDocOpen.test.tsx` ("read-only tabs never mutate or
persist") — add a case there whenever a new mutation path lands.

## Editing hot path owns zero O(doc) work (Spec 05a)

The per-keystroke path must never materialize the document: `EditorDocumentUpdate`
carries no `doc` string (rope flattening cost 5-15ms at 10MB + GC churn), App
materializes content on a 250ms trailing cadence (`DOC_MATERIALIZE_MS`) by pulling
`view.state.doc.toString()`, and every consumer of `docsRef` flushes first — the
save bridges do it inside `getContents`, plus `runOpen`/`requestCloseTab`/
`deleteTreeEntry` (the tree-delete dirty check missed it once and could delete a
file whose edits were still inside the 250ms window; the regression test renders
`docMaterializeMs: 250` to keep the window real). Recovery
writes are an 800ms trailing debounce with same-content dedupe
(`RECOVERY_DEBOUNCE_MS`); a crash may lose at most ~1s of typing. When tests need
synchronous docsRef visibility after `emit`, render the harness with
`docMaterializeMs: 0` (the `autosaveMs`/`watchMs` seam precedent) — timing tests
pass the real 250.

## Open-path scale policy has one entry point; entry paths must not bypass it

`applyDocumentScalePolicy` (safe mode by lines OR bytes, render budget,
LargeDocBanner, on-demand stats) is applied by `resetTabDocument` **and**
`ensureViews` — the two places a view first holds real content. Before Spec 05b,
only the replace-tab path called it, so file-tree / search-panel new-tab opens
and session restore ran 50MB documents in full live preview with an infinite
render budget, and the restored active tab even kept its empty mount-time view
(no `resetTabDocument` at all — content lived only in `docsRef`). Line counts
come from `view.state.doc.lines`, never `contents.split("\n")` (a 1M-element
allocation just to count). Restore also persists non-primary tabs as
`lazyFile` sessions: `sessionDirty` is hardcoded false for them and
`saveFile` refuses to run until activation loads them, otherwise an explicit
save would write the empty placeholder over the on-disk file.

`resolveOpenTier` must return `"normal"` below `OPEN_STREAM_THRESHOLD_BYTES`.
A fall-through `return "large"` after the LARGE confirm block classified every
file as LARGE: tree/tab switches flashed `OpeningOverlay` and paid for
streaming + confirm. Overlay is only for LARGE/HUGE. Since the progressive
decoration build landed (2026-08-20), LARGE/HUGE views construct in Live mode
on purpose — the engine seeds decorations around the cursor (~0.3ms at 20MB)
and drains the rest in idle slices, so the old "construct with
`defaultLivePreview: false`, `setLivePreview(false)` after create is too late
on a 50MB live pass" freeze recipe is obsolete; do not reintroduce mode
forcing in `applyDocumentScalePolicy` (safe-mode budget/windowing is orthogonal
to mode). Streaming failures must fall back to `readDocument`.

**The budget/windowing globals are process-global; only the ACTIVE tab's tier
may drive them.** `setBlockRenderBudget`/`setSafeModeRendering` mutate engine
module state shared by every view, while the desktop app mounts one
`EditorView` per tab. `applyDocumentScalePolicy` therefore applies the globals
only when `tabId === workspaceRef.current.activeId` (per-tab marking always
runs), `ensureViews` re-applies for the current `activeId` after creating
views, and the `[workspace.activeId]` effect is the mid-session corrector.
This ordering is load-bearing: session restore reuses `tabs[0]`'s id for the
primary tab, so `activeId` never changes during restore and the corrector
effect never fires — letting a restored lazy placeholder's empty-view policy
application flip the globals silently disabled windowing on the active 50MB
tab (unbounded decoration memory, full-tree renumber scans, budget Infinity).
Regression: `App.largeDocOpen.test.tsx` "keeps the active over-scale tab's
safe mode when restore creates lazy placeholder views".

## Path containment checks must normalize separators (and extended-length prefixes)

`sessionPath` inputs carry native separators on Windows (`C:\a\b.md`) while
folder strings often use `/`. A plain `path.startsWith(folder + "/")` guard is
always false there, so every open file was watched twice (recursive folder
watch + the file itself), doubling watcher events into `pollFileTabs` — which
has no cross-round coalescing of its own and re-probes every tab per round.
Use `pathWithinDir`/`samePath` (workspace.ts); `runFileTabsPoll` adds the
in-flight dedupe. Both compare through `comparablePath` (strip a `\\?\` /
`\\?\UNC\` prefix with `plainPath`, then unify separators **only for Windows
forms**). On POSIX, backslash is an ordinary file-name character: blanket
`replace(/\\/g, "/")` merges distinct names (`/notes/a\b.md` ≠ `/notes/a/b.md`)
and sends `parentDir`/`baseName` to the wrong segment. Use `isWindowsPath` /
`pathSeparator` before any rewrite, `relativeToDir` for display prefixes
(QuickOpen), and `baseName` for labels (search hits, tabs).

Canonicalized parents leak because Rust `create_markdown`/`create_dir`/
`rename_path` return `fs::canonicalize(parent).join(name)`. Windows gets a
verbatim `\\?\C:\…` result; macOS/Linux resolve symlinks (`/tmp` →
`/private/tmp`, `/var` → `/private/var`, any symlinked workspace). Both forms
fail plain identity comparison, so `findTabByPath`, reveal, selection, and
rename retargeting all miss. Rules:

- Rebase at the IPC wire boundary: `desktopServices` runs those three results
  through `plainPath` **and** `rebaseToDir(result, dir, name)`. Reuse the
  returned result only when its parent is **spelled exactly** like the caller's
  `dir`; `samePath` identity is not enough. `C:/notes`, `C:\notes`, and
  `\\?\C:\notes` name the same directory, but tree keys keep whichever form
  `list_dir` returned for the caller's root, so an equivalent-but-different
  spelling still orphans the row. Otherwise rebuild `childPath(dir, name)`.
  `replaceTreePrefix` likewise appends to the target verbatim; it must not
  re-strip a verbatim prefix that the wire boundary preserved. Do not strip
  `\\?\` globally — it carries long-path semantics and native consumers may
  need it (see the reveal entry).
- Keep raw forms out of UI state. `parentDir` deliberately preserves the
  caller's separators (a native `C:\notes` parent stays `C:\notes`, a drive
  root keeps `C:\` instead of drive-relative `C:`), because tree model keys
  (`childrenByPath`, `expanded`) are exact strings that must match `list_dir`
  rows. Normalizing there orphaned the refreshed listing under `C:/notes`
  while the tree read `C:\notes`, so a newly created file never appeared, was
  never selected, and never opened.
- Subtree removal must use `pathWithinDir`, not a raw `` `${path}/` `` prefix:
  native Windows descendants (`C:\notes\drafts\a.md`) never match a
  forward-slash prefix, leaving stale listings/expansion after delete.
- Save Copy compares the picker path with Rust's canonical `resolvedPath`;
  use `samePath`, or the same-file guard never fires on Windows/macOS.

Regression: `workspace.test.ts` "native Windows path forms" + "POSIX path
semantics", `fileTreeState.test.ts` "tree path rewrites",
`desktopServices.test.ts` "tree edit IPC",
`documentSaveRunner.saveCopy.test.ts`, and `FileTree.menu.test.tsx`
"Windows 原生根目录新建文件".

## Markdown extensions differ between listing, create, and rename

`list_dir` shows `md`, `markdown`, and `mdx` (case-insensitive), but Rust's
`create_markdown` requires the extension to be exactly `md`, and `rename_path`
requires a literal `md` target only when the source extension is `md` in any
casing. Normalize typed names in `entryName.ts`: create collapses every
recognized extension to `.md` (`notes.markdown` → `notes.md`, `NOTES.MD` →
`NOTES.md`, otherwise Rust rejects the request after the row closes); rename
keeps `.markdown`/`.mdx` as typed but lowercases `.md` variants, or a base-name
edit of `NOTES.MD` fails the Rust target check. `TreeEditRow` selection uses
`markdownBaseNameEnd` so all three extensions stay unselected.

Rename collisions are not routable through `isDuplicateNameError`: create
returns the stable `"path already exists"`, but rename returns localized OS
errors (`File exists (os error 17)`, `The file exists. (os error 80)`). The
edit session therefore pre-checks visible siblings for rename as well,
excluding the entry itself so case-only renames still reach Rust.

## `revealItemInDir` fails on forward-slash Windows paths (Shell ITEMIDLIST)

"在文件管理器显示" reported `Failed to convert path //?/E:/… to ITEMIDLIST` on Windows
even though the file was there. Paths reaching the service mix two conventions:
Rust `canonicalize()` yields the verbatim form `\\?\E:\…`, and a forward-slash
spelling `//?/E:/…` appears whenever a normalized display string is later used
as a native source (older helpers rewrote `\` to `/`; `parentDir()` no longer
re-separators, and create/rename results are plain-normalized at the wire
boundary — the fix below is still required for verbatim inputs arriving by
other routes, e.g. persisted sessions or OS events).

The opener plugin normalizes in this order: `dunce::simplified()` **then** its own
`absolute()` (GetFullPathNameW, with a verbatim passthrough). Rust parses the
forward-slash spelling as `Prefix::UNC("?", "X:")`, **not** `VerbatimDisk`, and
`dunce::simplified` only strips the latter — so the prefix survives, `absolute()`
emits the backslash verbatim form `\\?\X:\…`, and `ILCreateFromPathW` rejects
**any** verbatim path (`FailedToConvertPathToItemIdList`). Existence checks stay
healthy because `std::fs` resolves it fine — which is why this looks like "the
file is right there but Explorer won't open".

Verified 2026-10-28 by replicating the plugin's exact pipeline (dunce + its
`absolute()`) against a real file:

| input | prefix parsed as | canonical | ITEMIDLIST |
| --- | --- | --- | --- |
| `F:\…\AGENTS.md` | `Disk` | `F:\…` | ok |
| `\\?\F:\…\AGENTS.md` | `VerbatimDisk` | `F:\…` (stripped) | ok |
| `//?/F:/…/AGENTS.md` | `UNC("?", "F:")` | `\\?\F:\…` | **fails** |
| `F:/…/AGENTS.md` | `Disk` | `F:\…` | ok |

Fix: `desktopServices.revealInFinder` restores `\` for Windows before the plugin
call, which turns the third row into the second (strip → reveal). Rows 1 and 4 are
unaffected, so no working case changes. Guarded by the Windows/macOS cases in
`test/desktopServices.test.ts` (the previous mock-only test asserted argument
forwarding and could not catch this). Do not delete `\\?\` globally — it carries
long-path and non-`MAX_PATH` semantics — and keep the path policy at this one
shared entry point rather than re-implementing an `explorer.exe /select` command
line.

Residual limitation (upstream, not introduced here): `dunce` refuses to strip a
verbatim path longer than `MAX_PATH`, so a >260-character target still reaches the
Shell as `\\?\…` and fails. The Shell cannot consume verbatim paths at all, so
"reveal" cannot be repaired from this side.

## Bounded waits on the save queue; a timed-out open races the save

`runOpen` awaits the active tab's in-flight save queue through
`awaitWithTimeout` (`OPEN_SAVE_QUEUE_TIMEOUT_MS` = 3s in constants.ts): a large
save (double probe + fsync) can run for minutes under Windows antivirus
scanning, and an unbounded await turned "reopen file" into a permanent silent
hang. The timeout **proceeds with the open while the save chain keeps running**
— the save promise is never cancelled. Two consequences to preserve: (1) the
guarded save still owns correctness (its own double-compare rejects stale
writes), so a timed-out open cannot corrupt anything; (2) reopening the *same*
path within the window can briefly read pre-save disk content, which the next
watcher poll then surfaces as an external-change banner. If you add another
waiter on `tabSaveQueues`, bound it the same way instead of awaiting bare.

## Stock drawSelection extends line ends to the content right edge (not configurable)

CM6's stock `drawSelection()` deliberately extends every open line end of a selection to the content-box right edge and covers the lines between the first and last selected line with one full-width band. That geometry is hard-coded — there is no config to clamp it (discuss.codemirror.net threads 9495/9735).

Selection drawing is therefore vendored in `apps/desktop/src/tightSelection.ts` (ported from `@codemirror/view` 6.43.8, `NUB_PX` = 2): open line ends stop at the text end + nub (Modification A); open line starts share one `leftSide` for every fully-selected row, matching VS Code / Typora even when live-preview list/heading folds hide leading syntax, and that edge sits flush with the text because it includes `.cm-content`'s own horizontal padding (Modification D); intermediate lines draw per-line bars (Modification B). Multi-row selections snap bars vertically outward onto estimated row boxes inside their own block (Modification C), so glyph-sized `coordsAtPos` rects abut under `line-height` > 1. **Do not apply that estimate when both endpoints resolve to the same visual row.** The row count comes from `block.height / defaultLineHeight`; WKWebView/font metrics can make that ratio differ from the actual wrap count, and outward snapping then turns one selected visual row into two. Same-row ranges keep their endpoint y coordinates, which are already exact. Rows of a soft-wrapped (or widget line-broken) start/end document line that fall outside the drawn top/bottom row are painted as full-width remainder bands — intentional, since soft-wrapped rows reach the wrap margin anyway; the start-block and end-block remainders are deduplicated because the selection background is translucent and a doubly-painted row reads darker than its neighbours. Block widgets fully covered by the selection keep the rendered widget and add `omd-block-covered` overlay (`blockSelectionOverlay.ts`) — that full-block tint is separate from per-line tight geometry. `Editor.ts` mounts `tightSelection()` — never re-add stock `drawSelection()`; `apps/desktop/test/Editor.test.ts` fails if it returns because stock's `RectangleMarker.forRange` entry point fires for every cursor/selection draw while the vendored layer never calls it.

Whenever `@codemirror/view` is bumped, re-diff the vendored geometry and the copied blink/cursor code against the new upstream `drawSelection.ts`/`cursor.ts` and port upstream changes — otherwise the vendored copy silently drifts from the installed version's layer semantics. A guard in `apps/desktop/test/tightSelection.test.ts` compares the installed package version against the version recorded in the vendored file header and fails on a bump, so this is no longer a convention someone has to remember. It matters: upstream 6.43.7 shipped *"Fix incorrectly drawn selection when a line wrap point lies between widgets"* to `drawSelection.ts`, and vendored code receives no such fix automatically.

## highlightActiveLine paints nothing but is still load-bearing

`styles.css` overrides `.cm-activeLine` to a transparent background. CodeMirror's base theme paints it `#cceeff44`, a blue tied to no palette here, and because `highlightActiveLine()` emits a **line** decoration the tint covers every soft-wrapped row of a paragraph and the whole of a rendered block widget — so clicking a code block or table lit the entire block, which reads as "the block is selected". CodeMirror also applies it at `lineBlockAt(range.head)` with no empty-selection check, so it stays lit while dragging a selection; a screenshot showing two differently-tinted paragraphs is usually the selection in one and this in the other, not a selection bug.

The extension must stay mounted anyway: focus mode is `html[data-focus="on"] .cm-line:not(.cm-activeLine) { opacity: 0.35 }`, so the class is the only thing marking the line to keep bright. Removing the now-invisible extension would dim the entire document. `apps/desktop/test/Editor.test.ts` asserts both halves — the decoration reaches the DOM, and the override neutralizes it.

The override needs three classes (`.editor-host .cm-content .cm-activeLine`) because CodeMirror injects its base theme into the head *after* this stylesheet, so an equally specific rule loses on order. This applies to any base-theme override, not just this one.

That transparent override also strips **any** line-level background on the caret line: `.omd-codeblock` paints `--omd-code-bg`, so the code-block line the caret sits on went white while every neighbouring block line stayed gray — users read it as "the caret is outside the code block" (reported 2026-08-28). `.editor-host .cm-content .cm-line.omd-codeblock.cm-activeLine { background: var(--omd-code-bg) }` repaints it (four classes needed for the same order reason); if a future line-level class gains a background, it needs the same exemption. `blockWidgetLayout.test.ts` guards the rule.

## contentRect is the border box, and the theme pads .cm-content on all four sides

Stock `.cm-content` has `padding: 4px 0` — no horizontal padding — and upstream selection geometry is written against that, so `leftSide`/`rightSide` in `drawSelection.ts` add only the `.cm-line` padding to `contentRect.left`/`.right`. Our theme (`Editor.ts`) sets `padding: 16px 24px`, so every borrowed formula that treats `contentRect` as the content box is off by that padding. Symptom: fully-selected rows started 24px left of the text, so the highlight had a visible left overhang instead of Typora's flush edge. The vendored copy adds the content's own padding back (Modification D).

The vertical half is the same mistake with a different API. `BlockInfo.top`/`.bottom`/`.height` (from `lineBlockAt`, `viewportLineBlocks`, `blockAt`) are measured from `view.documentTop`, documented as *"the top of the first line, **not above the padding**"* — i.e. `contentRect.top + paddingTop`. `elementAtHeight(h)` likewise takes an offset from `documentTop`, not a client y. Upstream's own `drawForWidget` conflates the two; do not carry that over.

The editor theme sets `.cm-content { padding: 16px 24px }`, so the two origins differ by 16px against a ~25.6px line box — 0.63 of a row. When Modification C snapped marker geometry onto a grid anchored at `contentRect.top`, every single-row bar became two line-heights tall and shifted a row up, so selecting inside one line visibly highlighted three. The symptom is diagnostic: the displacement was a constant 16px regardless of font size, DPI, or display, because it equalled a hard-coded CSS constant. Geometry errors that scale with font size or differ per monitor are a different class of bug; ones pinned to a constant are arithmetic.

Related: `view.defaultLineHeight` is a default, not a document row pitch. This editor's line boxes are non-uniform (`.omd-h1/h2/h3` are 1.8/1.5/1.25em; table, code, math, and image widgets have arbitrary heights), so any synthesized document-wide grid drifts and the error accumulates downward. Read each block's real box and clamp into it — that bounds the worst case to over-painting inside the same block instead of bleeding onto a neighbour.

The fake-view harness in `apps/desktop/test/tightSelection.test.ts` originally modeled zero content padding and one uniform line height, encoding exactly the assumptions the code got wrong, so the suite stayed green through the bug. A test double for layout must carry the properties that break naive geometry — non-zero padding and non-uniform line boxes — or it only re-asserts the implementation.

## Selection colors must be driven by `--omd-selection-bg`; CM's dark flag is never set

Selections are painted by two systems. Editor text is drawn by the vendored `tightSelection()` layer as `.cm-selectionLayer .cm-selectionBackground` rectangles behind the text; block-widget DOM (table cells, code blocks) and focused nested editors (the code-block title `<input>`, the math popup's CodeMirror) paint through the browser's native `::selection`. The two diverge the moment either stops consuming the theme token (verified 2026-08-28: dark mode painted light lavender behind light text; light mode painted native blue inside tables/code):

- CM's `&light`/`&dark` base-theme rules key off the editor's internal dark flag (`EditorView.theme(spec, {dark: true})` → `darkTheme` facet). Nothing in the app ever sets it, and `html[data-theme]` is CSS-only, so the editor is permanently "light" as far as CM is concerned: base `#d7d4f0` (focused layer) / `#d9d9d9` behind dark-mode text `#e8e8e8` is light-on-light, contrast ~1.2:1.
- `tightSelection.ts` vendors upstream's `.cm-content :focus ::selection → Highlight !important` rule for focused nested editors, and widget DOM outside `.cm-line` keeps native selection while dragging — both are native blue unless overridden.

`styles.css` therefore drives every surface from `--omd-selection-bg`: the full-chain `.editor-host .cm-editor.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground` override (6 class selectors must outrank the base theme's 5 — CM injects its styles after this stylesheet, so ties lose on order, same as the active-line gotcha above), an `.editor-host .cm-editor .cm-content :focus ::selection` `!important` override against the vendored Highlight rule, and `.editor-host .omd-block ::selection` for drag-selection inside widgets. `apps/desktop/test/selectionTheme.test.ts` guards the pairing — if you touch selection styling, keep the test and this file in sync. The token stays translucent (0.55 alpha) on purpose: tightSelection's remainder-band dedup assumes translucent backgrounds (a doubly-painted row reads darker than its neighbours).

## Font family names must be quoted before entering `--omd-font-family`

`App.tsx` copies `settings.fontFamily` verbatim into the `--omd-font-family`
custom property (`document.documentElement.style.setProperty`) and
`styles.css` consumes it as `font-family: var(--omd-font-family, …)`. A
multi-word family name written unquoted (`Microsoft YaHei`, `Times New
Roman`) degrades into a run of bare identifiers in the declaration: a name
that cannot form a CSS identifier (leading digit, dot-prefixed system names)
invalidates the whole `font-family` value, and a name colliding with a
keyword (`serif`) resolves to the wrong family — either way the picked font
silently does not apply.

Route every system family through `cssFamily`
(`apps/desktop/src/settings.ts`), which wraps the name into a single-quoted
token and escapes embedded single quotes; `familyFromCssValue` maps a stored
value back to a family through the same quoting, so an unquoted value also
breaks the round-trip and the trigger label falls back to "Custom".
`FONT_FAMILY_PRESETS` are the exception: they are hand-written multi-family
stacks that already carry their own quoting and must pass through unchanged.

## `html[data-theme]` only restyles the webview; native chrome needs `color-scheme` + window theme sync

The in-app theme toggle sets `document.documentElement.dataset.theme`, which
swaps `--omd-*` CSS variables — nothing else. Three families of UI ignore
those variables entirely and used to stay light in dark mode (verified
2026-08-21):

- **Native scrollbars** (editor `.cm-scroller`, modal bodies) follow the CSS
  `color-scheme` property, which defaults to `light` no matter what
  `data-theme` says.
- **Unstyled form controls** render in the `color-scheme` appearance: the
  settings footer buttons had drifted to `settings-btn-*` classes while
  `styles.css` still defined the old `.settings-done-btn`, so Reset/Done fell
  back to browser-default light buttons even in light mode.
- **The native title bar** follows the *window's* appearance, which only
  `WebviewWindow::set_theme` can change; the DOM cannot reach it at all.

Rules:

- Every theme block in `styles.css` declares `color-scheme` next to the
  `--omd-*` variables; `test/crossLayerConstants.test.ts` guards both blocks
  plus the settings footer class pair against TSX/CSS drift.
- The App theme effect pushes the resolved theme over IPC
  (`set_window_theme`, `null` for "system" so the window keeps following the
  OS); `desktopServices.setWindowTheme` owns the wire call.
- When renaming a CSS class in a TSX file, grep `styles.css` in the same
  change — dead selectors compile fine and read as styling at a glance.

Startup corollary (verified 2026-08-21): applying the theme only from the
webview still flashes — the window paints its first frame following the *OS*
appearance, because the saved theme reaches the frontend only after React
boots and `get_settings` resolves (tauri-apps/tauri#6027). The Rust `setup`
hook therefore reads `settings.json` and calls `set_theme` on the main window
before the event loop starts (`startup_window_theme` in `lib.rs`). Two rules
keep that fix honest:

- The frontend effect must not push `set_window_theme` until initial settings
  have loaded — the `"light"` default state would otherwise flip the title bar
  dark→light→dark right after the pre-paint application
  (`App.windowTheme.test.tsx` pins the no-push-before-load behavior).
- New startup-time native appearance must read the same persisted source Rust
  owns (`workspace::get_settings`), not a second copy of the theme state.

## CM base-theme `&dark` variants never apply — theme via CSS variables

No extension in the app ever passes `{dark: true}` to `EditorView.theme`, so every `&dark` rule in CodeMirror's built-in base theme is dead here: the caret stays `1.2px solid black`, the focused selection would be light `#d7d4f0`. On dark backgrounds this made the caret and selections invisible — the pre-fix dark selection token composited to 1.13:1 on `#1e1e1e` (spotted 2026-09-02).

This is deliberate architecture, not an oversight: all editor chrome colors flow through `html[data-theme]` CSS variables in `apps/desktop/src/styles.css` (the same tokens the "Load Custom CSS" feature overrides), and stylesheet rules outrank the base theme by selector specificity. Never fix dark mode by re-enabling the dark facet or adding a theme Compartment — that forks the color source and breaks single-token user theming.

- The caret is the vendored tightSelection overlay (`.cm-cursor` border-left boxes), not the native caret; `.cm-content`/`.cm-line` keep `caret-color: transparent` by design. Width/color overrides live in styles.css beside the selection rules.
- Focused vs unfocused selections are two separate rules: the 6-class focused chain must outrank CM's base 5-class focused rule; the plain 3-class rule carries the unfocused token.
- Nested editors inside `.cm-content` (the math popup's CodeMirror, the code-title input) draw **native** carets; the `caret-color: var(--omd-cursor) !important` rule on `.cm-content :focus` must keep `!important` to beat tightSelection's own `!important` restore. If a nested editor ever adopts overlay cursors, exclude its `.cm-content` there or carets double-paint.
- `apps/desktop/test/selectionTheme.test.ts` pins both the selector structure and WCAG contrast floors (computed with colord, alpha composited over `--omd-bg`) — update it together with any token change.

## JS `listen()` defaults to Any and receives every window's `emit_to` (tauri 2.11.5)

Rust `emit_to(label, …)` scopes the **emit**, not the delivery: verified in
the tauri 2.11.5 event source, a JS listener registered with the default
target (`EventTarget { kind: "Any" }`) receives **every** event — including
events other windows emitted with `emit_to(<their label>)`. The reasoning
trap is reading "targeted emit" as "only the target window's listeners fire";
it actually means "delivered to listeners matching the target", and `Any`
matches everything. With multiple webviews sharing one app, a default-
registered `menu-command` listener fires in **every** window for one menu
click, so the wrong window executes the command (and each window's
`session-flush` handler would run N times per quit round).

The fix pattern is pinning the listener's own label:
`listen(event, handler, { target: { kind: "AnyLabel", label: getCurrentWindow().label } })`
— wrapped as `listenTarget()` in `desktopServices.ts`. All four window-scoped
listeners must stay scoped: `listenSessionFlush`, `listenMenu`, `listenOpenFile`,
and `listenWorkspaceChange`, matching the four Rust `emit_to` sites
(`session-flush`, `menu-command`, `open-file`, `workspace-changed`). Any new Rust `emit_to` needs its JS
listener registered through `listenTarget()`, or it will work perfectly
with one window and cross-talk the moment a second one opens.

## Non-`main` windows must never call `restoreDraft()`

`restoreDraft()` (App.tsx) offers the most recent crash-recovery record, but
recovery files are app-global state with no window keying — whichever webview
runs it consumes the offer. A fresh `editor-N` window that ran it on mount
would hijack the main window's recovery record: the restore prompt appears in
the wrong window, and confirming/clearing there moves or destroys the
recovery key the main window's next launch was expecting.

The mount effect's branch order is the guard: explicit pending opens win
first (`takePendingOpenFiles` — a launch/open-with request beats any
restore), then EVERY window runs `restoreSavedSession()` — session shards
are per-window (`get_session_state` resolves the calling webview), so a
restored `editor-N` window reopens its own tabs/folder from its own shard —
and only `restoreDraft()` stays gated on `windowScope.isMainWindow()`. A
window without a session shard (empty payload — `get_session_state`
returns `"{}"`, which `restoreSavedSession` treats as nothing to restore)
keeps its fresh untitled tab and never drafts; that "without a shard"
clause is load-bearing, because an empty shard must fall through to a
fresh untitled tab, never to the app-global recovery offer. Do not
"share" recovery across windows later without first keying recovery records
per window — the gate exists because the data model is single-window.

## `localStorage` is shared across same-origin webviews; the session key is a fallback

Every editor window loads the same `index.html`, so all webviews see **one**
`localStorage` store — concurrent writes race and the last writer silently
wins. `STORAGE_KEY_SESSION` (`omd_saved_session`) therefore cannot carry
per-window state, and that is fine only because it is a degraded-mode
FALLBACK: `saveSessionState` writes it just when the Rust `save_session_state`
invoke fails, and `getSessionState` reads it just when the invoke fails. The
Rust per-window shard under `SessionFileLock` is the truth; two live windows
round-tripping through the same localStorage key would clobber each other.

Rule: never build per-window state on unsuffixed localStorage keys — key by
`currentWindowLabel()` or keep the state in Rust where it is already sharded.
The same shared-store caveat applies to any other same-origin persistence a
window touches (settings are safe: they are Rust-owned and identical across
windows by design).
## Opaque `background` shorthands erase the quote bar

The quote bar is a `background-image: linear-gradient(...)` on `.omd-blockquote`
/ `.omd-blockquote-1..4` (the gradient is the bar; there is no border element).
Any later rule that sets the `background` **shorthand** on an element that also
carries a quote class silently removes it — which is exactly what `.omd-code`
(`background: var(--omd-code-block-bg)`) and `.omd-code-header`
(`background: var(--omd-chrome)`) do, so an in-quote code block lost its bar and
the quote looked like it ended there. The fix keeps the composition explicit:
each depth registers its gradient as `--omd-bq-image`, one shared rule paints
`background-image: var(--omd-bq-image)` on the quote classes, and the
code-specific rules (`.omd-code.omd-blockquote*`, `.omd-code-header.omd-blockquote*`)
repaint the same variable after the shorthand. The editing chrome also needs the
quote `padding-left` restored (`calc(var(--omd-bq-pad, 0px) + 10px)`) or its
title stops lining up with the code below. When adding any new opaque background
to an element that can live inside a quote, repaint `--omd-bq-image` — a
`background-color` shorthand (`.omd-codeblock` uses one) is safe, `background` is
not.

The same shorthand family bites the caret's own line: `.editor-host .cm-content .cm-activeLine`
sets `background: transparent` (and `.cm-line.omd-codeblock.cm-activeLine` sets
`background: var(--omd-code-bg)`), which resets `background-image` and makes the quote bar
disappear exactly where the user is typing. Both are neutralized by a later rule at higher
specificity — `.editor-host .cm-content .cm-line.omd-blockquote.cm-activeLine { background-image:
var(--omd-bq-image) }` — and `e2e/quote-code.spec.ts` asserts the bar on every quoted line,
including the active one. Every quote line carries both `omd-blockquote` and `omd-blockquote-N`,
so the base class alone is enough to match; do not enumerate depths in new rules.

## happy-dom test traps: `scrollIntoView` identity and section-index guards (2026-11)

Two traps hit while building the outline current-item reveal (`OutlinePanel.tsx::useCurrentReveal`):

1. **happy-dom's `Element.prototype.scrollIntoView` does not pass the element as an argument.**
   A plain `vi.fn()` assigned onto the prototype captures only the options object; the scrolled
   element's identity lives on `this`. Tests must install a wrapper that captures `this` and
   forwards, otherwise "which element was scrolled" assertions compare against `undefined`.
2. **"Before the first heading" test data must actually precede the first heading.**
   With generated items `{ from: i * 10 }`, `head = 5` is *inside* section 0, not before it —
   the `current = -1` branch never runs. Guard-test data needs an explicit preamble (first
   `from` > head).

Related design note: index-based reveal guards (`lastRevealedRef`) must be **reset on document
identity change** — switching tabs can land both documents on the same section index while the
panel's scrollTop still shows the old document. `App.tsx` remounts `OutlinePanel` with
`key={workspace.activeId}` so the guard re-arms; a same-index new list must scroll again.

## Recovery keys are file names, not paths (2026-11)

`recoveryKey()` first sanitized the tab identity into a lossy name (`[/\: ]` → `_`). That
broke on all three platforms at once: two documents differing only in a replaced character
shared one draft, a long path exceeded the 255-byte component limit (so every keystroke's
write failed), and Windows reserves `<>:"|?*`, control characters, device names (`CON`,
`NUL`, `COM1`…), trailing dots/spaces, and treats `:` as an alternate data stream. The key is
now `slug + "_" + 64-bit hex hash` over the exact identity: bounded (≤65 bytes), ASCII-only
(also avoids macOS NFD normalization), collision-free in practice, and identical in shape on
every platform. Rust `valid_key` rejects empty, `.`/`..`, separators, NUL, `:`, and >255 bytes,
but must keep accepting embedded `..` — `a..b.md` is a legal document name.

Two follow-on traps: (1) a tab's recovery identity moves when save-as changes its path, so the
old record must be deleted too or the next launch offers an already-saved file as a draft;
(2) `recoveryWriter.forget` used to drop only timers, so an IPC already in flight could land
after close-tab deleted the record and recreate it. `forget` now bumps a per-tab epoch and
resolves only after the in-flight writes settle; a late success/failure must not touch
`lastWritten` or report. Writes are also serialized per tab: a slow IPC carrying old contents
must never land after the newer draft queued behind it.

File-tree rename has the same identity change as save-as. Deleting the old record
before the new one is durable loses a dirty draft if the editor crashes; even an
unchanged document needs a new write because writer dedup previously compared only
contents. `fileTreeActions.ts::migrateRecovery` waits for old writes, uses the writer's immediate
queued write for the new key, and retains the old record if that write fails.
Writer dedup must also leave an existing pending/in-flight write visible: if the
user undoes back to the last written text, that older pending content still has
to be replaced or it will overwrite the correct draft at the debounce edge.

Known limitation (deliberate, do not "fix" casually): adoption matches a draft's recorded
path to tabs by **exact string**. Spelling variants of the same file — case differences on
NTFS/APFS, macOS NFD, a symlinked or drive-letter-alias path — produce a separate key/record
and the draft falls back to a fresh tab instead of its file tab. Content is never lost; only
the association degrades. Platform-aware normalization was rejected: a wrong rule would mount
a draft into the *wrong* file's tab, which is strictly worse than an extra tab. Revisit only
on a real user report.

## High-DPI export: self-contained document, explicit theme, scale at capture (2026-11)

`exportRichHtml` feeds three different renderers (HTML file, macOS WKWebView, Windows
WebView2, Linux WebKitGTK), so the document must be self-contained and deterministic:

- Local images must become `data:` URLs at export time. `asset://` URLs work in the app
  webview, but not in an exported `.html` opened in a browser or in a raw/offscreen native
  export webview. The resolver lives in `exportImages.ts` and enforces per-image/total caps.
- KaTeX needs its stylesheet and woff2 fonts inside the document (`katexAssets.ts` uses
  Vite's `?inline`); `renderToString` alone produces unstyled spans. Embed the CSS before the
  base/custom CSS so themes can override it.
- Theme is explicit (`html[data-omd-theme="dark"][data-theme="dark"]`), never
  `prefers-color-scheme`: an offscreen webview does not necessarily share the app's theme.
- Never upscale a 1x bitmap. `ExportSpec` defines output as `width_css × scale`; macOS
  rasterizes a vector PDF through `NSBitmapImageRep`, Windows uses CDP
  `Page.captureScreenshot` `clip.scale`, and Linux sets `zoom = scale / gdkScale` while
  widening the window so the CSS layout width stays constant, then rejects a surface whose
  width is not `width_css × scale`.
- Verify sharpness with a 1 CSS px line: at 2x it must occupy exactly 2 device pixels, at 3x
  exactly 3. The macOS probe produced 1600/3840/2400-wide PNGs for 800×2 / 1920×2 / 800×3 and
  a 2/2/3 px line respectively.
- Height limits are reported (`height-clamped`), never silently truncated. PDF is bounded by
  the PDF page limit; PNG by the RGBA area budget and the 16383 px side ceiling.
- Custom CSS is interpolated into a `<style>` element in the exported document. Escape every
  case-insensitive `</style` as `<\/style`; otherwise user CSS can close the element and inject
  markup/script into the export webview (whose CSP currently allows inline scripts). Markdown
  content itself is escaped, but custom CSS is not Markdown.
- Windows WebView2 shares one user-data directory across all windows, so every webview must be
  created with the same `additionalBrowserArgs`. The main window sets them in `tauri.conf.json`
  (`HideCursorWhileTyping` etc.); `export_host.rs` passes the identical list through
  `WINDOWS_ADDITIONAL_BROWSER_ARGS`. Omit them and the second environment fails while Tauri
  still registers the window: `url()`/`size()`/`with_webview()` all return
  `FailedToReceiveMessage`, and a custom-protocol export page never reports ready.

## Zero-churn typing: the shell must not subscribe to document text (2026-11)

`App` used to keep `const [doc, setDoc] = useState("")` and update it from the 250 ms
materializer, so every keystroke re-rendered TopBar, FileTree, OutlinePanel, and every modal
even though only the status bar reads the text. The fix is architectural, not a `memo`:

- `documentStore.ts` owns `workspace`, `docs`, `docVersions`, `dirtyTabIds`,
  `saveStateByTab`, and `normalizationByTab` outside React. The shell subscribes only to
  workspace / dirty ids / save states / normalization; text is read by the components that
  render it (`useActiveTabDoc`, `useDocVersion`, `useDocumentStats`).
- `dirtyTabIds` must keep the **same array reference** while an already-dirty tab keeps
  changing. `useSyncExternalStore` bails out on `Object.is`, so a rebuilt array (even with
  equal contents) re-renders the whole shell. `test/documentStore.test.ts` asserts reference
  identity; `test/App.renderPerf.test.tsx` asserts zero TopBar renders across ten
  materialized edits on an already-dirty tab.
- Anything derived from the whole document (stats, find match count, the conflict diff) is
  computed inside its own component or through a getter polled while its panel is open. Put
  it back in `App` and the invariant silently dies — there is no runtime error, only jank.
- `App` must stay under the root 500-line target with **no** `module-size-baseline.json`
  entry; `check-module-size.mjs` fails on an obsolete allowance (`<= 800`), so shrinking the
  shell without removing its baseline line fails the quality gate.

## `export default function App(props: AppProps = {})` breaks `createElement` typing (2026-11)

`test/appHarness.ts` renders with `createElement(App, {...})`, not JSX. Giving the **parameter
a default** (`props: AppProps = {}`, or a defaulted destructuring pattern) makes React's
`createElement` overloads infer the props type as `{}`, and every caller fails with
`Object literal may only specify known properties, and 'services' does not exist in type
'Attributes'` — while `tsc -p tsconfig.json` (src only) stays green, so the failure only shows
up in `tsconfig.test.json`. Keep the parameter required and all fields optional: `<App />` and
`createElement(App, {...})` both work, and `App()` with no argument is not a supported call.

## Hot Exit is a normal quit, not a crash (2026-11)

The session shard is the window's own record of what was open; recovery records are crash
safety. Treating them as one flow produced two bugs: untitled dirty tabs vanished on quit, and
the next launch asked "restore unsaved drafts?" for work the user had simply closed — Cancel
then deleted it. Now a quit flush writes every dirty buffer and records `hotExitTabs`
(ordered `{kind, path, recoveryKey}`) plus `activeTabIndex` in the shard; restore rebuilds the
tabs in that exact order, adopts each buffer against its disk baseline, and returns the
recovery keys it claimed so the crash prompt only sees real orphans. Two traps:

- `extractSessionState(ws)` with no dirty-key map must keep emitting exactly
  `{ folder, openPaths, activePath }`; adding `hotExitTabs: []` breaks every legacy assertion
  and older readers. The map (`dirtyRecoveryKeysFor`) is passed only by the flush and the
  debounced shard write.
- A dirty buffer adopted onto a file tab whose file is missing must degrade to an untitled
  tab, never to a dropped buffer; and a claimed draft is re-armed under the tab's own
  `recoveryKey` before its source record is deleted, or a crash right after restore loses it.

## A React `autoFocus` inside a Dialog steals the opener (2026-11)

`Dialog` records `document.activeElement` when it opens so it can hand focus back on close.
React applies `autoFocus` during the commit phase — before any effect runs — so an input with
`autoFocus` inside the dialog is already focused when the opener is captured: the dialog then
"restores" focus to an unmounted input and the real trigger keeps nothing. The palette and
quick-open inputs therefore carry no `autoFocus`; initial focus belongs to `Dialog`
(`initialFocusRef` → `[autofocus]` → first focusable). Same class of bug exists in the Tab
trap: the focusable selector is OR-ed, so every clause needs its own
`:not([tabindex="-1"])` — `button:not(:disabled)` alone puts the palette's roving option rows
back into the Tab cycle.

## Chromium applies `inert` at style resolution, not synchronously (2026-11)

Background `inert` is the correct way to take the shell out of the tab/hit-test order while a
modal is open, but removing the attribute and calling `opener.focus()` in the same task can
drop the focus call when the opener lives inside the region that was inert (topbar, sidebar):
Blink recomputes inertness when styles are resolved, i.e. after the task. `Dialog` therefore
retries once on `requestAnimationFrame` when `document.activeElement` did not become the
opener, and skips the retry when the node is detached or still inside an `[inert]` subtree.
The happy-dom unit test still sees the synchronous restore (no layout engine, no retry).

## `manualChunks` patterns must match resolved ids, not export-map specifiers (2026-11)

`shiki/langs/cpp.mjs` resolves to `…/node_modules/shiki/dist/langs/cpp.mjs`, so a rule written
against `/shiki/langs/` never fires and every grammar lands in `vendor-shiki-core` — a 3.4 MB
chunk (verified by probing `manualChunks` ids during a build). Match both spellings
(`/shiki/(dist/)?langs/`, `@shikijs/langs`) and keep the same discipline for the other lazy
families: `@codemirror/lang-*`, `@codemirror/legacy-modes`, the per-language `@lezer/*`
grammars, and KaTeX's `?inline` fonts. `viteChunks.ts` is the single owner of that routing and
`test/viteChunks.test.ts` pins it; the eager chunks (`index`, `vendor-react`,
`vendor-codemirror`, `vendor-tauri`, `vendor-toastify`) stay under the 700 kB budget while the
lazy `cpp` grammar sits just under `chunkSizeWarningLimit`.

## E2E teardown: a piped-out driver leaves Chromium groups behind (2026-11)

`playwright test` owns browser and web-server teardown only while its own event loop is alive.
End the driver first — `pnpm test:e2e | head` (SIGPIPE → EPIPE), Ctrl-C, `kill`, an IDE stop
button — and `finally { await browser.close() }` never runs. The orphans are easy to miss
because none of them share one parent:

- the browser process is its own group leader (Playwright launches Chromium detached), so the
  terminal's process group kill misses it entirely;
- `chrome_crashpad_handler` reparents to PID 1 in a **different** PGID than the browser, so
  even a correct `kill(-browserPgid)` leaves it behind;
- GPU / network / renderer helpers and `vite` keep running, so the next run finds its port busy.

Evidence on 2026-11: a mid-run SIGTERM to an unsupervised driver left a `Google Chrome` group
plus `chrome_crashpad_handler --database=<tmp>/playwright_chromiumdev_profile-*/Crashpad` with
`PPID=1`.

Every run now carries two pieces of identity, created by `e2e/processReaper.mjs`:

1. `--omd-e2e-run=<uuid>` on the Chromium command line (`launchOptions.args` in
   `playwright.config.ts`, read from `OMD_PW_RUN_ID`; audits pass it through
   `withManagedChromium`).
2. A private `runTmpDir` exported as `TMPDIR`/`TMP`/`TEMP`, so Chromium's temp profile and the
   crashpad `--database=` path contain this exact string.

`reapRunProcessesSync` matches on those two plus the root PID/PGID, then walks the closure
(children of a matched process, members of a matched group). It is **synchronous** on purpose:
`process.on("exit")` cannot await, so the reaper must run ps → SIGTERM → poll → SIGKILL in one
turn (`Atomics.wait` for the poll delay, never a busy loop).

Traps this cost real debugging:

- **Never match by executable name.** `pkill chrome` / `pkill -f Chromium` kills the developer's
  system Chrome, `chrome-devtools` MCP sessions and unrelated Electron apps (WorkBuddy, Slack).
  The tag and the temp dir are the only safe identities; keep them machine-unique per run.
- **realpath the temp dir.** `mkdtempSync` returns `/var/folders/...` on macOS while `ps` and
  Chromium report `/private/var/folders/...`; the string comparison then silently never matches
  the crashpad row, which is exactly the process that leaks.
- **Do not signal the runner.** `selfPid`, `parentPid`, their PGIDs and PID 1 are protected
  inputs to `selectReapTargets`; without them the closure (a Vitest worker's group holds the
  reaper) can kill the test run itself. `/sbin/launchd` and the parent's PGID are also why
  `runE2eSupervised.mjs` never passes an unrelated group as `rootPid`.
- **Zombies look alive.** A synchronous reap blocks the event loop, so a child that already died
  is still listed as `<defunct>` until Node collects it; without filtering those rows every
  teardown burns the full grace period (1.5 s) and ends in a pointless SIGKILL.
- **`node -e <code> --flag` is not valid.** Node parses the flag as its own option (`bad
  option`); simulated Chrome command lines need `node -e <code> -- --flag`.
- **Vite must be started without a wrapper.** The `webServer` command is
  `node ./node_modules/vite/bin/vite.js …`; `pnpm dev` adds another process between Playwright
  and the server that a group kill has to infer.

`test/e2eProcessSupervisor.test.ts` is the guard: pure selection cases plus two real-OS cases
(SIGTERM → 143, closed stdout pipe → 141) that assert all spawned processes are gone and the
temp directory is removed. Keep them process-based — a mocked reaper proves nothing here.

## A ref initialized to a no-op must be assigned at the composition root

`App` passes many per-render functions to once-created coordinators through
`useRef`. `expandToPathRef` was created as `async () => {}` and never assigned,
so every open path silently skipped revealing its ancestors in the tree. An
unassigned ref is a success-shaped no-op: it type-checks, tests that don't
observe the side effect stay green, and the feature is simply absent. Assign it
next to the other `*Ref.current = …` lines and cover the observable effect
(`test/App.quickOpen.test.tsx` asserts the ancestor directory is listed).

## The live-view budget is enforced after every `ensureViews`, not only activation

`MAX_LIVE_EDITOR_VIEWS` is a property of the registry, but eviction used to run
only in `activateTab`. `newTab`, `openPath(..., inNewTab)`, recovery adoption
and Hot Exit restore all commit a new workspace and then `ensureViews()` mounts
a view, so opening N files kept N live CodeMirror views until an existing tab
was clicked. Call `tabs.evictOverBudget()` in the `[tabs]` effect right after
`ensureViews()` (the activation call stays). Regression:
`test/appTabsCloseAndSwitch.test.ts` — "evicts after non-activation mounts".

## A once-per-mount controller must survive StrictMode's cleanup

`outlineController` is created with `useState` and subscribes to the store at
construction. The mount-effect cleanup called `dispose()`, which unsubscribed;
React StrictMode's setup → cleanup → setup then left the panel updating only on
explicit refreshes. Give such controllers a `reset()` that re-subscribes (the
materializer already has one) and call it at the top of the mount effect.
Regression: `test/outlineController.test.ts`.

## Pointer capture on pointerdown retargets pointerup/click/dblclick

`MediaLightbox` captured the pointer on the stage at `pointerdown` to keep pan
drags alive outside the stage. Pointer capture retargets every subsequent
pointer event **and the derived compatibility mouse events** to the capture
element, so a pointerup after clicking the diagram arrived with
`event.target === stage`. The backdrop-close check (`target === stage &&
!moved`) therefore closed the viewer on the first left click, and `dblclick`
never reached `.media-lightbox-content` — double-click zoom was dead even though
the manual-QA checklist promised it. Only start capture once movement crosses
`LIGHTBOX_CLICK_DRAG_THRESHOLD_PX`; a plain click then keeps its real target and
the double-click handler fires. Regression:
`e2e/mermaid-ux.spec.ts` — "keeps the lightbox open on a media click and toggles
zoom on double click" (also asserts the empty backdrop still closes).

## `display: none` (`hidden={true}`) zeroes `scrollDOM.scrollTop` across tab switches (2026-12)

Hiding an inactive tab's editor host with `hidden={true}` (`display: none`) resets Chromium/WebKit `view.scrollDOM.scrollTop` to `0` synchronously during layout. Restoring `scrollTop` inside a passive `useEffect` causes a visible flash at scroll `0`, and reading `scrollDOM.scrollTop` after React hides the host records `0` instead of the pre-hide position. `editorRegistry.ts` therefore provides `saveScrollTop(id)` / `restoreScrollTop(id)`: `useAppWorkspaceRuntime.ts` captures the outgoing tab's `scrollTop` synchronously before `commitWorkspace` hides it (and `detachSnapshot` prefers that pre-hide reading if `scrollDOM.scrollTop` was already zeroed), while `useShellEffects.ts` restores the incoming tab's `scrollTop` inside `useLayoutEffect` right after React clears `hidden={false}`. Regression: `apps/desktop/test/editorRegistry.test.ts`, `apps/desktop/e2e/app-flows.spec.ts`.

## Search match staleness requires `SearchMatch.doc: Text` identity plus `findRevisionRef` (2026-12)

A per-state counter such as `searchRevisionField` starts at `0` on every fresh `EditorState`, so two different tabs or a reloaded buffer can share revision `0` and even identical text while belonging to different documents; meanwhile subscribing to `useDocVersion` forces unnecessary React renders on background edits. `useFindReplace.ts` therefore tracks query/flag/tab invalidations with hook-local `findRevisionRef` and pins every real-view `SearchMatch` to `doc: Text` (`currentDocumentSearch.ts`), revalidating `match.doc === view.state.doc` and `match.revision === request.revision` before acting on any cached match or async worker reply. The dead `useDocVersion` hook has been removed from `documentStore.ts`. Regression: `apps/desktop/test/currentDocumentSearch.test.ts`, `apps/desktop/test/useFindReplace.test.ts`.

## Evicting large background tabs must drop Undo history while keeping the rope and mode (2026-12)

Retaining a full `EditorState` on eviction preserves Undo history for ordinary tabs, but for multi-megabyte documents (`doc.length > MAX_DETACHED_STATE_CHARS`, 2M chars) retaining `EditorState` holds gigabyte-scale history snapshots across tab switches. `editorRegistry.ts` drops `EditorState` above `MAX_DETACHED_STATE_CHARS` while still preserving the lightweight CodeMirror `Text` rope (`detachedDoc`), `liveMode`, caret, and `scrollTop` — so reviving a huge Source-mode tab neither calls `doc.toString()` nor resets Source mode back to Live Preview. Regression: `apps/desktop/test/editorRegistry.test.ts`.

## Unloaded `lazyFile` tabs, deferred `reviveEvicted`, and stale `activeView` (2026-12)

Two subtle view-lifecycle races arose once unloaded tabs stopped mounting empty views and evicted tabs deferred revival until `useLayoutEffect`:

1. **Hot Exit must never assign `firstTabId` (whose scratch `EditorView` is already mounted) to a `lazyFile` entry.** If tab `1` keeps a live empty view while marked unloaded, clicking it makes `activateTab` call `registry.clearActiveView()`, after which `loadLazyTab` resets the existing view in place without calling `setActiveView(1)` and `ensureViews()` skips it — leaving `registry.getActiveView() === null` permanently. Likewise, if `entries[activeIndex]` was deleted on disk and `restored[0]` is lazy, promote/load the fallback active tab eagerly.
2. **Deferred `reviveEvicted` (`useShellEffects.ts`) and lazy `ensureViews` do not re-render `App.tsx`.** Consumers that read render-time `activeView` props (`FindBarHost` `readOnly`, `ConflictSaveRegion` diff jump) saw `null` after reviving an evicted HUGE read-only tab. Read live view state through `registry.subscribeActiveView` and `getActiveView()` callbacks instead of render-time `activeView` snapshots. Regression: `apps/desktop/test/appSessionInit.test.ts`, `apps/desktop/test/startupReviveCoalesce.test.tsx`, `apps/desktop/test/FindBarHost.test.tsx`, `apps/desktop/test/ConflictSaveRegion.test.tsx`.

## Gated `React.lazy` modals must own `openerRef`, `inert`, and `Escape` outside `<Suspense>` (2026-12)

When a lazy modal (`SettingsModal`, `AboutDialog`, `VersionHistoryModal`) opens for the first time from `CommandPalette`, `CommandPalette`'s `Dialog` unmounts synchronously while the new modal suspends on chunk load. Because Chromium drops `opener.focus()` until style recalc (retrying on `rAF`), the lazy `Dialog` can mount while `document.activeElement === document.body`, capturing `document.body` as its opener and re-applying `inert` before the `rAF` retry fires — losing focus to `<body>` on close and ignoring `Escape` while loading. Capture the opener, apply background `inert`, and handle `Escape` synchronously outside `<Suspense>` in `AppOverlays.tsx` / `Dialog.tsx`. Regression: `apps/desktop/test/Dialog.test.tsx`.


## Capture-phase link clicks (`Ctrl`/`⌘`+Click), single-owner `SessionPersistence.assetToken`, and post-reveal `#anchor` jumps (2026-12)

1. **Capture-phase Widget+AST link hit-testing (`editorLinks.ts`):** Binding `activateLink` only on bubble `click` or `.omd-link` DOM classes let CodeMirror unfold links/tables on `mousedown`, left `Ctrl`/`⌘`+Click dead in Source Mode and Table `</>` source rows, and let unmodified clicks on `<a class="omd-link">` in `readOnly` HUGE documents navigate the Tauri WebView. `editorLinks.ts` intercepts capture-phase `mousedown` (`stopPropagation()` inside `.omd-block`, exact primary modifier without `Shift`/`Alt` for links, unmodified for `.omd-footnote`), queries `.omd-link` inside `.omd-block` and Lezer `linkAt`/`footnoteAt` (`posAtCoords(..., false)` + character box check) in editor text, unconditionally `preventDefault()`s plain `click` on `a.omd-link`, tracks modifier hover via one module-level `hoveredHost` listener (`data-omd-link-mod` + `data-omd-link-hover` + `title` on `.editor-host`), and delegates local file links to Rust `resolveDocumentLink` (native OS consent for out-of-folder `../README.md` and safe non-`.md` attachments).
2. **Single-owner `SessionPersistence.assetToken` & `?src=` zero-JS-path-math (`session.ts`, `workspace.ts`, `Editor.ts`, `documentViews.ts`, `exportImages.ts`):** Tauri's runtime `convertFileSrc(filePath, protocol)` calls `encodeURIComponent(filePath)` on the entire string, turning `${token}/${rel}` into `${token}%2F...`. Always pass only the bare 32-hex `token` to `convertFileSrc(token, "omdasset")` and append `?src=${formatOmdAssetQuery(rawSrc)}` so raw Markdown `src` reaches Rust untouched with zero JS path splitting or double-decoding. `readDocument`, `readDocumentStreaming`, and `saveDocument` return `assetToken` atomically; when an `<img class="omd-image">` errors (or export hits HTTP `404`), a deduplicated `HEAD` check inspects `x-omd-token-status: expired` so LRU-evicted tokens re-mint and hot-refresh automatically without calling `allowDocumentAssets` on genuinely missing image files (surfacing authorization rejections via `reportError`). `revokeDocumentAssetsIfClosed` releases standalone grants on tab close / Save-As / Save-Copy (`finally`-guarded); `tauri.conf.json` includes `omdasset:` + `http://omdasset.localhost` in both `img-src` and `connect-src`.
3. **Post-reveal cross-document `#anchor` jumps (`documentViews.ts`, `useShellEffects.ts`):** `jumpPending` and `focusPendingEditor` run inside `useLayoutEffect` only after the target `.editor-host` is mounted and `!host.hidden` (skipping `restoreScrollTop` when `hasPendingJumpForTab` is true), falling back to `DocumentIndex.findAnchorPosition` and `subscribeTab` while `>100 KB` files finish worker indexing. Regression: `apps/desktop/test/editorLinks.test.ts`, `apps/desktop/test/assetTokenLifecycle.test.ts`, `apps/desktop/e2e/links-and-assets.spec.ts`.

## `overflow-wrap: anywhere` in auto-layout table cells splits ordinary words

Unlike `break-word`, `overflow-wrap: anywhere` includes soft wrap opportunities when calculating a cell's min-content width. Under `table-layout: auto`, the browser can therefore shrink a column below its word width instead of giving the column more room, splitting ordinary words mid-way (seen in #121: `PostgreSQ/L`, `Elasticsear/ch`).

Keep `.editor-host .omd-table th, .editor-host .omd-table td` on `overflow-wrap: break-word` so words stay whole unless a single word exceeds the full line, while keeping `overflow-wrap: anywhere` on `th a, td a` so long URLs wrap inside the cell instead of forcing horizontal scroll. Add `word-break: keep-all` on `th` so short CJK headers stay on one line, and let `.omd-block-body { overflow-x: auto }` handle genuinely wide tables (such as long unbroken inline-code tokens) without overflowing the page. Regression: `apps/desktop/test/blockWidgetLayout.test.ts`, `apps/desktop/e2e/editor-column-width.spec.ts`.

## Optional-parameter commands must not be bound directly to event handlers (2026-12)

`newTab(contents = "")` was passed as `onNewTab` to `TopBar`, whose button used `onClick={props.onNewTab}`. React passed the click `MouseEvent` as `contents`, and the editor crashed into `ErrorBoundary`. Keep the public tab command parameterless (`newTab()`); preloaded tabs (snapshot/history restore) use the explicitly named `newTabWithContents(contents)`, and bind event props through `onClick={() => props.onNewTab()}`. Guarded by `test/callbackBindingSourceGuard.test.ts` and the real-button click test in `test/App.newTabClick.test.tsx`.

## Reloaded webviews must re-establish Rust grants (2026-12)

`WindowEvent::Destroyed` never fires on a webview reload (ErrorBoundary reload/crash recovery), so per-window Rust grants survived while the renderer booted fresh, and opening a standalone file under stale roots failed with "workspace directory was not authorized by user selection". Rust's `Builder::on_page_load` (`page_load.rs`) exempts the first `Started` per editor label (setup/CLI grants survive) and resets later loads' transient state without tombstoning: auth grants, asset tokens, watcher sets (no closed tombstone), searches, paste batches, menu state, and update slots. The renderer never widens a workspace on its own: implicit reveal commits only a `granted` folder from `allow_workspace_dir` and treats `notPromotable` as "stay standalone".

## Unstyled CSS inputs fail silently (2026-12, #130)

The outline emitted `outline-item level-${item.level}` for every heading, but `styles.css` only styled `.level-2`..`.level-4` (the ladder grew by hand from the prototype's two levels). H5/H6 matched no rule and fell back to the base `padding-left: 8px` — the H1 inset — in both the docked panel and the hover peek. Nothing threw: TypeScript cannot see CSS, happy-dom component tests do not load `styles.css`, and every outline fixture used only H1/H2.

The same class of silent fallback showed up twice more while adding gates: `--omd-accent` was read with a `var()` fallback but never declared anywhere, and two theme-independent tokens sat only in the light palette block.

Rules:

- Ordinal depth crosses into CSS as one semantic custom property (`--omd-outline-level`, `--omd-list-depth`); one `calc()` derives the indent and `clamp()` bounds closed ranges. Never add a class per value.
- `test/themeTokens.test.ts` fails on a token declared in only one theme block and on a `var(--omd-*)` read with neither a declaration nor a runtime writer; runtime writers are derived from source writes (`setProperty`, inline style objects/templates), never from comments or a hand-kept allowlist.
- Test every value of a closed Markdown domain (H1–H6) on every surface that renders it, with real-browser geometry (`e2e/outline-indent.spec.ts`): happy-dom cannot resolve `clamp()` over a custom property.

## Native `HTMLDialogElement.close()` under `StrictMode` and synchronous `activeSession(workspace)` derivation (2026-12)

Two independent lifecycle traps broke `MediaLightbox` when clicking a Mermaid diagram's `.omd-mermaid-expand` zoom button:

1. **WHATWG `HTMLDialogElement.close()` queues an asynchronous `"close"` event task.** In `src/main.tsx`, `<App />` mounts inside `<React.StrictMode>`. When `MediaLightbox` opens, mount #1 calls `dialog.showModal()`; `StrictMode`'s simulated cleanup calls `removeEventListener("close", handleClose)` and `dialog.close()` (which synchronously clears `open` and queues an async task to fire `"close"`); mount #2 synchronously calls `dialog.showModal()` (`dialog.open = true`) and re-attaches `handleClose` to the same `<dialog>` element. When the queued `"close"` task from cleanup #1 fires, `dialog.open` is already `true`, yet an unguarded `handleClose` called `onCloseRef.current()` and immediately unmounted the lightbox (and cleanup #1's `requestAnimationFrame` focus restore stole focus back to the opener). `MediaLightbox.tsx` now guards `if (dialog.open) return` inside `handleClose` and cancels `focusRestoreRafRef` on remount/unmount, and both `e2e/app-harness.tsx` and `e2e/media-lightbox-harness.tsx` mount inside `<StrictMode>` to match `src/main.tsx`.
2. **Async `store.setWorkspace(next)` outside React batching renders before trailing ref writes.** `commitWorkspace` previously called `store.setWorkspace(next)` *before* `sessionRef.current = activeSession(next)`, while `App.tsx` read `const session = sessionRef.current` during render. When `await services.readDocument(...)` resolved outside React event batching, `useSyncExternalStore` synchronously re-rendered `<App>` inside `store.setWorkspace(next)` with the stale `session.documentId`, and the first subsequent `lightbox.open(target)` render observed the new `session.documentId` for the first time — triggering `useMediaLightbox`'s `[activeTabId, activeDocumentId]` reset effect and closing the overlay on the first click. `App.tsx` now derives `const session = activeSession(workspace)` directly from `workspace` (syncing `sessionRef.current` before `store.setWorkspace` as well). Regression: `apps/desktop/test/MediaLightbox.test.tsx`, `apps/desktop/test/App.mediaLightbox.test.tsx`, `apps/desktop/e2e/app-flows.spec.ts`.

## Windows `CF_HTML` clipboard envelopes around internal copy markers (2026-12)

On Windows (Chromium / WebView2 `CF_HTML`) and some macOS clipboard paths, reading `text/html` back from the clipboard wraps the written fragment in `<html><body><!--StartFragment--><div data-omd-markdown-copy="1">…</div><!--EndFragment--></body></html>` (or prepends `<meta charset="utf-8">`). Anchoring `isInternalMarkdownCopyHtml` (`apps/desktop/src/clipboardCopy.ts`) with `^<div\s+data-omd-markdown-copy="1">` failed on Windows, sending internal copies (such as a table slice with leading column-alignment spaces that `exportHtml` rendered as `<pre><code>`) through `SmartPaste` and injecting `\n\n` fenced blocks mid-row. `isInternalMarkdownCopyHtml` now fast-checks `includes(OMD_INTERNAL_COPY_ATTR)` and strips optional `<!doctype>`/`<html>`/`<head>`/`<meta>`/`<body>`/`<!--StartFragment-->` envelopes, and `clipboardCopyExtension` enriches active `.omd-table-cell-input` copies in capture phase. Regression: `apps/desktop/test/clipboardCopy.test.ts`.
