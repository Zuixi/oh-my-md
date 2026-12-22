# Rust and IPC Gotchas

Deep-dive traps for `apps/desktop/src-tauri` and the TS↔Rust wire contracts.
One-line index: [`known-gotchas.md`](./known-gotchas.md).

## Guarded save is double-compare + atomic replace, not strict CAS

Rust `save_document` compares the expected opaque version twice around temp-file write and rename. That catches most external edits, but standard file APIs cannot merge "compare against arbitrary other processes" with "persist" into one indivisible step. A cooperating or racing writer can still change the file after the last compare and before `persist`. Document and logs must call this **residual race**; never describe guarded-save as strict compare-and-swap.

## Expected version binds to resolved path, not the symlink node

`DocumentVersion.resolved_path` is the canonical target at open/save time. If a symlink later points elsewhere, the next save returns `PathChangedConflict` instead of writing either target. `PathChanged` and `UnexpectedSymlinkConflict` do not expose the new target; desktop must offer reopen-previous / choose-another-path, never silently adopt the new identity.

## Missing-file publish uses a same-filesystem hard link

Creating a file from `ExpectedDocumentVersion::Missing` writes a temp file, hard-links it into place, then removes the temp link. A crash between link and temp cleanup can leave an extra temp hard-link alias on disk (recorded residual risk). Parent-directory `fsync` failure returns `Saved` with a `directorySyncFailed` durability warning — the save succeeded but directory metadata may not be durable across power loss.

## macOS metadata and xattr expectations

Required user metadata (`com.apple.FinderInfo`, `com.apple.metadata:_kMDItemUserTags`) must copy on overwrite; failure returns `MetadataFailed` and does not replace the target. Quarantine, provenance, ACLs, and birthtime are intentionally not copied. Other xattrs are best-effort (ENOTSUP/EPERM logged, save continues).

## Watcher fingerprints are hints; conflict banner replaces silent reload

File-tab polling uses `readDocumentVersion` only. External changes on a clean tab surface a non-modal **external changed** notice; dirty tabs and active conflicts keep editing/recovery and pause autosave until the user resolves via banner actions. Do not auto-reload disk over local edits.

## serde enum-level `rename_all` does not rename variant fields

`#[serde(tag = "kind", rename_all = "camelCase")]` on a Rust enum only camelCases the **variant names**, not the fields inside struct variants. `DiskSnapshot` shipped with `Existing { requested_path, .. }` relying on the enum-level attribute, so `read_document` returned `requested_path` over IPC while the webview read `requestedPath` — every opened file tab silently became "unnamed" (path `undefined`), with duplicate tabs on re-open and no autosave. Symptom looked frontend; cause was wire-format.

Fix pattern (already used by `SaveDocumentResult`): put `#[serde(rename_all = "camelCase")]` on **each struct variant**. Regression guard: `documents::tests::disk_snapshot_serializes_requested_path_as_camel_case` asserts the JSON field names. TS-side tests mock `services.readDocument`, so they cannot catch IPC casing drift — assert serialized JSON in Rust tests for any new IPC payload with multi-word fields.

## Folder search IPC is `SearchResponse`, offsets are UTF-16

`search_markdown(root, query, case_sensitive)` returns `{ hits, truncated }`, not a bare array, and each `SearchHit.start`/`end` is a **UTF-16 code-unit offset** into the possibly truncated `text` so the frontend can `text.slice(start, end)` to highlight the match. Slicing by byte offset in Rust tests will fail on non-BMP text (emoji); assert with `text.encode_utf16().skip(start).take(len)` instead. `start`/`end` are plain single-word fields, so they serialize as-is, but a Rust `serde_json::to_string` test still locks the whole contract. The frontend caller must pass `caseSensitive` and destructure `.hits`/`.truncated` — an invoke missing the arg or reading the old array shape fails silently.

## The notify watcher is a hint; FSEvents latency and dropped events are expected

`watcher.rs` coalesces notify events for 300 ms before emitting `workspace-changed`, and macOS FSEvents may batch or reorder paths. The webview handler therefore probes **all** open tabs (fingerprint compare in Rust decides) instead of trusting event paths, and the old poll survives as a 30 s fallback (`watchMs` default in `App.tsx`). Never make an event path the basis for a reload decision — only `read_document_version`/guarded-save comparisons may change document state. Watch paths are canonicalized on both set and update; a non-canonical path in `state.watched` would make `diff_watches` leak watches that `unwatch` can never remove.

`read_document_version` is stat-first (2026-08-20, Spec 05b §14.9 follow-up): Rust keeps a `(mtime_ns, size) → version` cache (`DocumentVersionCache`, keyed by requested path). A matching stat returns the cached fingerprint **without reading the file**; a mismatch pays the full read + blake3 and refreshes the cache (re-stat after read — a torn mid-read write is not cached); a missing/deleted file returns `Missing` and evicts its entry. Guarded-save still always reads fresh. Residual risk (accepted): on coarse-mtime filesystems (HFS+ 1s ticks) a same-size external write inside one mtime tick is invisible until the next stat change — the poll under-reports external changes for that window; likewise a symlink retargeted to a file with an identical (mtime_ns, size) pair.

## Auxiliary windows are not editor windows

The Windows/Linux exporters render one export document in an offscreen
`omd-export-*` window (`export_host.rs`). Those labels are not covered by any
capability pattern, so the page cannot invoke IPC at all — it has no
`session-flush` listener either. Routing them into editor bookkeeping is what
made exports slow and windows sticky:

- `CloseRequested` called `api.prevent_close()` for **every** window, so
  `export_host.rs`'s own `window.close()` was blocked and the runtime waited out
  `SESSION_FLUSH_TIMEOUT` for an ack that could never arrive — and then removed a
  session shard for a label that never had one.
- `all_window_labels` fed them into app-wide flush rounds; `menu.rs` could route
  a menu command at them.

`windows::is_editor_window_label` (not `EXPORT_WINDOW_PREFIX`) is the single
predicate: flush targets, `ExitRequested`, menu targeting, and the focus/
destroyed handlers all filter through it. A non-editor window returns from the
handler **before** any `prevent_close()`, which is what makes the export window
close instantly.

## A prevented close is an intent to record, not to drop

`FlushGate::begin` refuses a second concurrent round, and the old handlers
answered that refusal with a bare `return` *after* `api.prevent_close()` — so a
second `Cmd+W`/`Cmd+Q` during a slow flush did nothing at all. The gate now
queues (`queue_window_close` / `queue_app_exit`); an `AppExit` supersedes
individual closes, and each round's finish calls
`app_lifecycle::drain_flush_followup`, so queued work runs deterministically
(it terminates: the first close starts the next round, the rest re-queue).

`restart_app` is the mirror-image trap: it flushes, then calls
`request_restart()`, which emits `ExitRequested` **with windows still open**. The
old `consume_flushed() && webview_windows().is_empty()` check therefore ignored
the marker and ran a second flush whose finish called `exit(0)` — restart became
quit. `mark_restart_flushed()`/`consume_restart_flushed()` (5 s TTL, so a
cancelled restart cannot poison a later quit) is consumed before anything else in
`ExitRequested`.

## Window geometry: builder takes logical, getters return physical

Tauri's `WebviewWindowBuilder::position/inner_size` are logical (DIP) values
while `outer_position()`/`inner_size()` return physical pixels. Persisting the
getter values and replaying them into the builder doubled every restored window
on a 2x display, and a shard saved on an unplugged monitor restored fully
offscreen. `window_bounds.rs` now owns this:

- `WindowBounds.logical` records the unit; `#[serde(default)]` reads legacy
  shards as physical, and `normalize_and_clamp_bounds` divides by the window
  scale **once** (idempotent for already-logical input).
- A restored window must keep a `120x80` logical titlebar strip on some monitor,
  or it is shrunk to the primary monitor and pinned inside it — negative
  coordinates on a left-hand monitor stay untouched.
- `apply_bounds` (existing `main` window) and `builder_geometry` (new windows,
  which only have the primary monitor's scale) are the only entry points.

## Authorization is per window and per file kind

`workspace.rs` used a process-global `Mutex<Vec<PathBuf>>` that was never
revoked: a closed workspace stayed readable for the rest of the process, and
`list_dir`/`search_markdown`/`list_markdown_files` skipped the check entirely
(any webview could enumerate and search the disk). `auth_scope.rs` replaces it:

- Grants are keyed by window label and dropped in `WindowEvent::Destroyed`.
- `assert_dir_authorized` guards listing, search, quick-open, and every mutation
  (rename/delete always need the **root**, never a single-file grant).
- `assert_file_or_workspace_authorized` guards version history, so a standalone
  file opened outside any folder still gets snapshots while its siblings and its
  parent directory stay out of scope.
- `read_document`/`read_document_streaming`/`save_document`/`allow_document_assets`
  record the document grant; workspace commands take the injected
  `tauri::WebviewWindow` so the TS contract is unchanged.

Every workspace command therefore has to arrive **after** `allow_workspace_dir`;
`appSessionInit.ts` awaits the grant before its restore listing and the
`workspace.folder` effect authorizes before listing, otherwise a restored
workspace reads as missing.

## Tauri 2 sync commands run on the Rust main thread (Spec 05b)

Non-`async` `#[tauri::command]` fns execute on the main thread and serialize
behind each other (and window event processing). During the 50MB open bug this
meant `openPath` could hang forever with content already in hand: it
`await allow_document_assets` after a successful read, and that sync command sat
queued behind a synchronous 50MB `write_recovery` `fs::write`. IO-bound commands
must be `async fn` + `tauri::async_runtime::spawn_blocking` (see the document
commands; `write_recovery`/`read_recovery`/`save_session_state`/
`watch_paths`/`allow_*` were converted). `set_recent_files` stayed sync on
purpose: its menu rebuild is macOS-only (no-op on Windows/Linux, menu.rs gates
on `target_os`), and menu mutation must stay on the main thread.

## A debounced save cannot persist quit-time state; Rust must gate the quit

The 1s trailing debounce on `SavedSessionState` (App.tsx) resets on every
workspace change and is *cancelled* by teardown, so a rapid close-tabs-then-quit
lost every close — `session.json` kept the last snapshot that had a full second
of quiet (this restored 10 tabs after the user closed 9 and quit). WKWebView
teardown runs no JS and fires no `beforeunload` you can rely on, so the flush
must be coordinated from Rust: prevent close/exit → emit `session-flush` →
wait for the `session_flush_ack` command (bounded, 2s timeout; timeout still
finishes so a hung webview never traps the user). Three exit paths need three
hooks: `WindowEvent::CloseRequested` (red X / Cmd+W; finish with
`window.destroy()` — `close()` would re-trigger CloseRequested),
`RunEvent::ExitRequested` with `code: None` (user-initiated, macOS Cmd+Q;
prevent_exit → flush → `app.exit(0)`), and the `quit_app` command itself
(`app.exit` skips ExitRequested, so it must run the gate inline). Order inside
the gate is load-bearing: register the round *before* emitting, or an ack
racing an unregistered round no-ops and stalls the close until the timeout.
The webview handler must ack even when persistence throws — an escaping
rejection from an event handler is an unhandled webview rejection and the
un-acked quit burns the full timeout.

## Rust line_count must match CM's DefaultSplit, including lone CR

`DocumentFileStats.line_count` promises CM's `doc.lines` convention, and CM
splits on `/\r\n?|\n/` — a lone `\r` (classic Mac file) is a separator too.
Counting only `b'\n'` under-reports for such files; use
`count_line_separators` (documents.rs), which also carries a chunk-trailing
`\r` across streaming chunk boundaries so a CRLF split mid-stream is not
misread as two separators.

## Tauri plugin commands are wire contracts; raw `invoke("plugin:…")` drifts silently

`tauri-plugin-opener`'s `reveal_item_in_dir` expects `paths: Vec<PathBuf>`
(a JSON array), but `desktopServices.ts` raw-invoked it with `{ path }` — the
invoke rejected during argument deserialization before any OS code ran, so
"Reveal in File Manager" (file-tree context menu + save-conflict banner) was a
silent no-op on every platform since it landed (66be269). Both call sites fired
it with `void` and no `.catch`, so the rejection was invisible: the bug read as
"the button does nothing" instead of surfacing an error.

Plugin commands are wire contracts exactly like custom IPC (same trap family as
the `search_markdown` casing drift). Rules:

- Prefer the official JS binding (`revealItemInDir`, `openUrl` from
  `@tauri-apps/plugin-opener`) over hand-written `invoke("plugin:…", …)` — the
  binding owns the argument shape and evolves with the plugin.
- Never fire-and-forget a plugin invoke with `void` and no `.catch`; attach a
  handler that reports through `services.reportError` so payload drift becomes
  a visible error, not a dead button.
- `apps/desktop/test/desktopServices.test.ts` pins the delegation
  (`revealInFinder` → `revealItemInDir(path)`); add the same pin when wiring
  another plugin binding.

## macOS font enumeration must use CoreText, not NSFontManager

`list_system_fonts` (`apps/desktop/src-tauri/src/fonts.rs`) is an `async`
command whose enumeration body runs under
`tauri::async_runtime::spawn_blocking` (the blocking-work rule from
"Tauri 2 sync commands run on the Rust main thread (Spec 05b)"). That pool
thread is not the main thread, and AppKit's `NSFontManager` / `NSFont` are
**main-thread-confined**: enumeration written against them compiles and then
misbehaves at runtime. macOS font enumeration under `spawn_blocking` must use
CoreText, which is thread-safe for read-only enumeration:
`CTFontCollection::from_available_fonts` → `matching_font_descriptors()` →
read the `kCTFontFamilyNameAttribute` attribute (via `objc2-core-text` /
`objc2-core-foundation`, already Cargo dependencies).

The other platforms follow the same shape: Windows uses DirectWrite
(`GetSystemFontCollection` on the shared factory, callable from any thread,
en-US preferred name); Linux shells out to `fc-list : family` best-effort and
reports an empty list when fontconfig is absent — the picker then offers
presets only, which is the designed degradation, not an error to fix.

## Capability `windows` patterns are label-matched with globs; an uncovered label gets zero IPC

Tauri 2 grants permissions per window **label**, and the `windows` array in
`capabilities/default.json` accepts glob patterns (documented in
`gen/schemas/desktop-schema.json`). A window whose label matches no capability
gets no IPC permissions at all, so every `invoke` from it rejects at runtime —
while every TypeScript test stays green, because desktop tests mock
`desktopServices` at the TS boundary and never cross the real capability
check. Dynamically created windows are the trap: the multi-window host's
`editor-N` labels (`src-tauri/src/windows.rs`) exist nowhere in config, so
shipping them without a covering pattern would make every invoke in a new
editor window fail at runtime. This is the config-file sibling of the IPC
wire-drift traps above — it compiles, passes tests, and breaks only in the
running app.

Rules: when Rust code creates a window with a new label family, extend the
capability in the same change. `default.json` uses `["main", "editor-*"]` —
the explicit `editor-*` glob, not a bare `"*"`, so future utility windows
cannot silently inherit editor permissions — and `tauri.conf.json` declares
`"label": "main"` explicitly so the config-declared window and the capability
stay visibly linked. Drift guard:
`apps/desktop/test/windowCapabilities.test.ts` asserts both patterns; extend
it when adding another label family.

## Menu events carry no window identity; route through the registry MRU

Tauri's app-level `on_menu_event` reaches Rust as `(handle, event)` with only
the item id — there is no window in the event, because the native (macOS)
menu bar belongs to the application, not to a window. With several webview
windows live, "which window runs Save?" has no answer in the event itself:
menu.rs resolves it from the `WindowRegistry` MRU via `focused_label` — the
MRU head if it still has a live webview (the head can be mid-destroy), else
any live webview as fallback, else `None`. `None` means the command is
dropped: zero windows (macOS after closing everything) has no webview to
receive an emit, and silently doing nothing beats crashing or inventing a
target. The `Destroyed` handler unregisters the label, which is what keeps
the MRU honest; routing through a stale MRU head without the live-webview
check would emit into a destroyed window.

Two exemptions to the forwarding path: `new-window` creates an editor window
natively in the handler (it targets no existing window), and the `window-*`
commands are handled natively in Rust against the same `focused_label`
resolution (`handle_window_command`) — except `window-bring-all-to-front`,
which needs no target because it iterates every window. Forwarding itself is
`emit_to(&label, MENU_EVENT, id)` — targeted, matching the AnyLabel listener
pinning on the JS side (see the desktop Any/AnyLabel gotcha). Any new
menu-driven command must decide its target the same way; a hardcoded
`"main"` label is wrong in every multi-window scenario.

## FlushGate rounds are counting: one global deadline over the target set

`session_flush.rs` runs one round per quit attempt, not one timeout per
window: `begin(timeout, targets, finish)` arms a single
`SESSION_FLUSH_TIMEOUT` (2s) deadline covering the whole target set, and the
`finish` callback runs exactly once — when the last target acks or when the
deadline hits, whichever comes first. A per-window serial timeout would
multiply the worst case (N hung webviews × 2s) and still have to finish;
counting keeps "a hung webview never traps the user" true at any window
count. `ack(window_label)` removes exactly the calling window's label from
the pending set; acks from labels outside the target set are ignored (a
stale or foreign webview ack cannot complete the round), and `begin` while a
round is in flight returns `false` — the second round never runs, so its
finish must not either (guarded by `begin_while_in_progress_is_ignored`).
Empty `targets` complete immediately with `Acknowledged`.

Load-bearing ordering, same as the single-window gate but now per round:
call `begin` **before** emitting `session-flush` — an ack racing an
unregistered round no-ops and stalls the close until the timeout. The ack
command injects the calling `WebviewWindow`, so the label the gate removes
is the window that actually flushed, never a hardcoded `"main"`. `finish`
receives the `FlushOutcome`: ordinary quit paths ignore it (a timeout still
finishes), but `prepare_update_restart` aborts the install on `TimedOut`
instead of exiting. The one-shot `flushed` flag (`consume_flushed`) exists
because the window-close round's finisher destroys the last window, which
re-triggers `ExitRequested` — that follow-up exit must pass through without
re-flushing.

## Session shards: window close drops its shard, app exit keeps them all

Session state is one `session.json` holding a per-window shard keyed by
label (`workspace::save_session_shard` / `remove_session_shard` /
`session_payload_for`, all under `SessionFileLock`). The lifecycle rule:
`WindowEvent::CloseRequested`'s flush finisher removes the closing window's
shard (a window the user closed must not come back), while app exit
(`ExitRequested`, `quit_app`) keeps every shard (the user expects the whole
workspace back). `get_session_state` answers `"{}"` for a label with no
shard so a fresh editor window keeps its untitled tab instead of adopting
another window's session.

Shard removal is a read-modify-write over the shared `session.json`, so the
finisher must hold the same `SessionFileLock` as shard saves — a surviving
window's debounced save straddling the removal would otherwise resurrect the
closed shard from its stale in-memory copy. A failed removal must not trap
the window open: log and destroy regardless. Accepted residual (VS Code
parity): a **crash** can restore a window the user closed after that
window's last flush — the shard only disappears at close time, so a crash
before the finisher leaves the last-flushed shard on disk.

## Paste asset batches are capability tokens, not delete paths

`write_paste_assets` accepts document identity plus validated bytes and returns an opaque batch ID with Rust-generated relative paths. Pending state records the exact created files; `commit_paste_assets` forgets cleanup ownership and `discard_paste_assets` deletes only those recorded files. Never accept a caller-supplied cleanup path or discard after Markdown was dispatched.

## `tauri-plugin-log` defaults destroy evidence

Both defaults are release-defaults, not dev-mode conveniences, and both were
verified against the vendored `tauri-plugin-log` 2.9.0 source:

- **`Builder::default()` sets `LevelFilter::Trace`, with no
  `#[cfg(debug_assertions)]` gate.** `Builder::default()` never calls
  `.level(...)`, and `fern::Dispatch`'s own default is `LevelFilter::Trace`
  (`fern-0.7.1` `builders.rs:137`; the plugin documents the same default on
  `Builder::level`, `lib.rs:557`). Nothing under `tauri-plugin-log/src/`
  mentions `debug_assertions` at all. A shipped release build therefore logs
  vendor TRACE traffic exactly like `tauri dev` — 295 of one month's 303 log
  lines were `tao` TRACE records, against 0 WARN/ERROR.
- **`DEFAULT_ROTATION_STRATEGY = RotationStrategy::KeepOne` is implemented as
  `fs::remove_file(&self.path)`** (`const` at `lib.rs:47`, the arm at
  `lib.rs:237-239`), with `DEFAULT_MAX_FILE_SIZE = 40_000` (`lib.rs:46`). At 40 KB
  the previous file is **deleted**, not archived. The live file here was already
  at 33 KB, so a busy day rotated several times and each rotation discarded the
  only copy — "it broke yesterday" was unanswerable by construction.

Always set all three explicitly: `.level(...)` (or a per-target policy via
`.level_for`), `.max_file_size(...)`, and
`.rotation_strategy(RotationStrategy::KeepSome(n))`. Also note `.level_for`
matches whole module-path **prefixes**, so a rule for `wry` does not cover
`tauri_runtime_wry`; the webview-crash signal (`web content process terminated`)
lives under the latter and must be listed separately. This app's policy is in
`apps/desktop/src-tauri/src/logging.rs` (`plugin()`), and
`apps/desktop/test/crossLayerConstants.test.ts` asserts the size ceiling and
retention count that the policy passes to the plugin.

## A plugin `setup` failure panics before any window appears

`tauri-plugin-log`'s `build()` runs its file open inside the plugin `setup`
closure and propagates the error with `?` (`lib.rs:838-855`). Tauri calls that
closure from `initialize_plugins(handle)?`, the last statement inside
`Builder::build()` before `Ok(app)` (`tauri-2.11.5` `app.rs:2440`), and the
app's own builder chain ends in `.expect("error while building oh-my-md")`.

So an unopenable log file — antivirus or an indexer transiently holding the
handle on Windows, a read-only log directory, a full disk, an unmounted home
directory — is not a degraded-logging situation: it is a **startup panic with no
window and no message**. It compiles, passes every test (none of them launch the
app), and fails only on a user's machine.

Generalise it: **never let a plugin whose `setup` touches the filesystem be
load-bearing for startup.** Register it where the failure is catchable and give
it a fallback. `AppHandle::plugin()` does exactly that — it runs the plugin's
setup immediately and returns a `Result` (`tauri-2.11.5` `app.rs:527-542`), so
`logging::install` probes first and retries against `temp_dir()`, then runs with
no file target at all rather than dying. This app registers the log plugin from
inside `.setup()` for that reason; see the next entry for the half that makes it
a trap in its own right.

## App `.setup()` runs on the event loop's `Ready` event, and its error is a panic

Two halves, both load-bearing, and together they are why the bootstrap order in
`logging.rs` looks the way it does:

1. **The app-level `.setup()` hook does not run inside `build()`.** Tauri invokes
   it from the `RuntimeRunEvent::Ready` arm of the event-loop closure
   (`tauri-2.11.5` `app.rs:1424-1427`: `if let Err(e) = setup(&mut self) {
   panic!(...) }`; the hook body starts at `app.rs:2521`). By then `build()`'s
   plugin initialisation has returned and released the plugin-store lock. That is
   what makes **late plugin registration possible at all**: `AppHandle` exists,
   so `app_log_dir()` resolves, so a write probe can run before the logger is
   attached (`AppHandle::plugin` → `plugin_boxed` → `PluginStore::initialize`,
   which runs the plugin's `setup` immediately, `app.rs:527-542`).
2. **A non-`Ok` return from that hook is fatal.** `if let Err(e) = setup(&mut
   self) { panic!("Failed to setup app: {e}") }` (`app.rs:1424-1426`). Moving work
   into `.setup()` to escape the plugin-`setup` panic above therefore inherits the
   *same* startup death unless the hook swallows every logging error itself.

Consequence for any `.setup()` that can fail: the hook must be total. If it
calls something fallible — resolving a directory, probing, creating a directory,
registering a plugin — catch the error, degrade, and return `Ok(())`. Returning
`Err` is only correct when the app genuinely cannot continue, which is never true
for logging. Corollary from the first half: work moved into `.setup()` runs later
than the config windows are created (`app.rs:2524-2526`), so the window can exist
marginally before the logger does.

## An old `session start` can outlive its opt-in epoch; only a generation token keeps it silent

`scan_previous_session` reads whatever tail survives in the log directory. A
clean exit with logging on, then a crash with logging off, then a re-enable
leaves the *first* session's markers as the newest evidence — and the
re-enabled run would report that stale "clean exit" as the previous session's
outcome, masking the crash in between.

The fix is a monotonic `loggingGeneration` counter in the settings blob
(`loggingGenerationAfterChange` bumps it only when `loggingEnabled` flips).
Every `session start` line carries it, and the scanner answers `Unknown` when
the last start's generation differs from the current one. Two drift guards hold
the cross-layer key: `crossLayerConstants.test.ts` pins the Rust
`LOGGING_GENERATION_SETTINGS_KEY` string and asserts the TS `DEFAULT_SETTINGS`
key set contains it. Sanitization is total (non-integer → 0), so a hand-edited
settings file degrades to "no generation known", never to a parse failure.

## Path parameters are not authorization

A command that accepts an absolute path is not automatically authorized. The
interim document/export commands now call `auth_scope` before IO and the native
pickers record consent in Rust, but the path still crosses IPC. Never treat that
as a general read/replace surface, and never add a new path-taking IO command:
the target model makes the renderer hold `DocumentId`/`WorkspaceId`/`GrantId`
handles and resolves them through one authority layer
([security model](../superpowers/specs/2026-11-24-security-model-design.md)).
Every auxiliary sink (`allow_document_assets`, export, diagnostics, recents,
session/settings) must validate against an existing grant or the persisted
payload before widening scope. `allow_document_assets` still calls
`authorized_document_directory` before changing asset scope; do not bypass it
with a renderer-supplied path.

## Non-regular files must fail before a buffered read

`fs::read` on `/dev/zero` never terminates and a FIFO blocks a blocking-pool
worker forever. `probe_disk_raw`, streaming open, stat, and version probes all
require `metadata.is_file()` after canonicalization (following symlinks to
regular files stays legal). Regression:
`documents/tests_regular_file.rs`.

## A completed window-close flush round poisons the next quit

Every `FlushGate::begin` round sets `flushed`, including single-window closes
while other editor windows survive. `ExitRequested` calls `prevent_exit()`
before `consume_flushed()`, so the next ⌘Q consumed the stale flag, returned,
and neither flushed nor exited. Clear the flag in the close round's finisher
when editor windows remain; only the last-window handoff may keep it.

## Diagnostics and export artifacts need their own path contract

`export_diagnostics` used `File::create(path)` with no absolute/extension/
symlink check and no atomic replace; a crash left a truncated zip and a stray
invoke could truncate an unrelated file. Validate the shape (absolute, no
traversal, `.zip`, no symlink/dir, existing parent) and stage+persist the zip.
`export_preview` now also requires an absolute target and rejects symlinks, and
its up-to-32-MiB atomic write runs on `spawn_blocking`, not a runtime worker.

## Snapshot stamp + write is one critical section

`next_snapshot_stamp` and `atomic_write` were not atomic together: two
concurrent snapshots for the same file could pick the same millisecond and the
second replaced the first restore point. `workspace/snapshots.rs` holds one
`SNAPSHOT_WRITE_LOCK` around both, and reads at most `MAX + 1` bytes so a file
growing past the cap is rejected instead of buffered.

## One readiness deadline per export host

The macOS WebKit host waited a hardcoded 5 s for `__omdExportReady` while
Windows/Linux used the shared 20 s constant (and the warning text said 5 s).
Both now derive from `EXPORT_READY_TIMEOUT_SECS`; the native test asserts
parity instead of pinning 5.

## Tauri, `wry`, and Windows FFI crates must upgrade in lockstep

`export_windows.rs` and `export_pdf_windows.rs` accept `&ICoreWebView2` from
`window.with_webview()` (which comes from `tauri-runtime-wry` → `wry`'s
`webview2-com` + `windows`) and pass it to functions typed against our direct
`Cargo.toml` dependencies. In Cargo SemVer, `0.38 -> 0.39` (`webview2-com`) and
`0.61 -> 0.62` (`windows`) are major bumps, whereas `tauri 2.11 -> 2.12` is a
minor bump: letting Dependabot bump `tauri` while ignoring `0.x` major bumps
splits `Cargo.lock` into two `webview2-com`/`windows` versions and breaks
Windows compilation with `E0308` even after satisfying MSRV. Likewise, JS
`@tauri-apps/*` and Rust `tauri*` share IPC wire contracts and must stay on the
same `major.minor`. Both ecosystems therefore ignore the Tauri/FFI stack in
`.github/dependabot.yml` for manual paired upgrades, guarded by
`apps/desktop/test/dependencyGuards.test.ts`.

## Never call `WebviewWindowBuilder::build()` synchronously from a Tauri command or event handler on Windows

On Windows, WebView2 delivers IPC invokes inside its `WebMessageReceived` COM
callback on the main UI thread (`wry`'s `webview2/mod.rs`). A synchronous
`#[tauri::command]` executes inline inside that callback; calling
`WebviewWindowBuilder::build()` there hits `tauri_runtime_wry`'s same-thread
fast path (`current_thread().id() == main_thread_id`), creating a blank Win32
`HWND` and entering `webview2_com::wait_with_pump` while `WebMessageReceived`
is still on the stack. WebView2 event handlers are non-reentrant
(`tauri-apps/wry#583`), so the new controller's completion callback never
arrives: the new window stays permanently blank, the existing window's IPC
stalls, and clicking `X` on the half-constructed window drops `WM_CLOSE`
because it was never inserted into `tauri-runtime-wry`'s window map. The same
reentrancy hazard applies to native main-thread callbacks such as
`tauri_plugin_single_instance`'s Windows `WM_COPYDATA` `WndProc` and
`on_menu_event`.

Rules:

- Window-creating IPC commands (`create_editor_window`) must be `async fn` and
  run `WebviewWindowBuilder::build()` via `spawn_blocking` (`blocked`), never
  synchronously on the main thread. Guarded by
  `command_inventory_tests::window_creation_command_is_async_to_avoid_webview2_reentrancy_deadlock`.
- Event callbacks (`menu.rs`, `route_open_file`, `ensure_window`) must create
  windows through `windows::spawn_editor_window` (`spawn_blocking`), leaving
  direct synchronous `windows::create_editor_window` for `.setup()` only.
  Guarded by `command_inventory_tests::event_callbacks_never_call_synchronous_create_editor_window`.
- Reserve the window label (`WindowRegistry::reserve_label` /
  `reserve_pending_label`), authorize grants, and queue initial paths **before**
  `builder.build()`, and roll back pre-build/enqueue failures (`rollback_failed_window`,
  unlocking the registry before revoking `auth_scope` and pending queues) so
  concurrent async creates neither collide on `"editor-N"` nor race the new
  webview's `take_pending_open_files`, and a burst of OS open-file events with
  no live window coalesces into one pending window instead of spawning N. Pass
  `.theme(...)` directly on the builder instead of calling `window.set_theme`
  afterwards.

## Apple's `CGPDFPage::drawing_transform` never scales above `1.0` (2026-12)

When macOS PNG export moved off AppKit (`NSImage::drawInRect`, main-thread-only) to off-thread CoreGraphics (`CGBitmapContext` + `CGPDFDocument`), calling `CGPDFPage::drawing_transform(Some(&page), CGPDFBox::MediaBox, rect, 0, true)` silently capped the scale factor at `1.0` per Apple's `CGPDFPageGetDrawingTransform` contract — rendering 2x and 3x Retina PNG exports as a 1x page centered inside huge white margins while IHDR dimension assertions still passed. Always query `let media_box = CGPDFPage::box_rect(Some(&page), CGPDFBox::MediaBox)`, validate positive dimensions, and apply explicit `CGContext::scale_ctm(width / media_box.size.width, height / media_box.size.height)` followed by `CGContext::translate_ctm(-media_box.origin.x, -media_box.origin.y)` before `draw_pdf_page`, and assert corner pixels (not just PNG width/height) in `export_native_tests.rs`.

## Synchronous window-destroy retirement prevents async watcher & search leaks (2026-12)

Deferring `WatcherState` removal onto `spawn_blocking` raced with in-flight `watch_paths` calls: a `watch_paths` finishing `authorized_watch_path` before `WindowEvent::Destroyed` could acquire `WatcherState` after `drop_window_watches_blocking` and permanently re-insert OS watches for a dead window. Likewise, `workspace::SEARCH_GENERATIONS` grew unboundedly and left `WalkParallel` threads running after window close. `WindowEvent::Destroyed` now synchronously marks the window closed in `WatcherState` (rejecting any late `set_watched_paths` before async OS unwatch runs) and synchronously increments and removes the window's `SEARCH_GENERATIONS` entries via `workspace::drop_window_searches`. Regression: `watcher.rs` tests, `workspace/search_tests.rs`.

## Watcher filtering: dot-named directory deletes and Windows `\\?\` prefix mismatches (2026-12)

Filtering `notify` events in `watcher::should_forward_path` exposed two subtle edge cases:
1. Deleting or renaming a directory with a dot in its name (e.g. `v1.0`) arrives after removal when `path.is_dir()` is `false` and `path.extension()` is `Some("0")`, causing file-extension checks to drop the event and leave phantom folders in the sidebar tree. Fast-reject file-only `Create(File)` / `Remove(File)` / `Modify(Data | Metadata)` before `stat()`, and forward `Remove(Any | Other)` / `Modify(Name(_))` regardless of extension.
2. `path.strip_prefix(root)` is case-sensitive and `\\?\`-sensitive on Windows; on mismatch it fell back to scanning the full absolute path for hidden segments, dropping every event for workspaces located under a hidden ancestor (such as `.worktrees`). Normalize verbatim `\\?\` prefixes and compare prefixes case-insensitively on Windows before checking relative components for `.git` / hidden directories. Regression: `watcher.rs` unit tests.


## Windows `\\?\` / `\\?\UNC\` IPC leakage (`display_path_string`) and tokenized `omdasset` security boundaries (2026-12)

`std::fs::canonicalize` on Windows prepends `\\?\` (`\\?\C:\...`, `\\?\UNC\...`), `dunce::simplified` leaves `\\?\UNC\...` untouched, and Tauri's injected `convertFileSrc(arg, "omdasset")` runs `encodeURIComponent` on the entire `arg`. Returning raw canonical strings across IPC (`list_dir`, `resolve_open_arg`, `rename_path`, `search`, `requested_path`, `watcher`, and **all 6 `DocumentVersion.resolved_path` sites**) caused naive slash-normalization to produce invalid `//?/C:/...` UNC hosts or triggered false `PathChangedConflict` alerts after sidebar renames (`retargetSessionPath`). Keep canonical/simplified keys consistent in `auth_scope`/`WatcherState`/`DocumentVersionCache`, normalize every Rust→JS path with `auth_scope/path_eval.rs::display_path_string` (including safe `\\?\UNC\server\share\...` → `\\server\share\...`), disable global `assetProtocol` (adding `omdasset:` + `http://omdasset.localhost` to both `img-src` and `connect-src`), mint `assetToken` atomically in `read_document`/`read_document_streaming`/`save_document` (plus `revoke_document_assets`, `replace_workspace_root` pruning on folder switch, destroyed-window tombstones, atomic LRU touch on `resolve`, and `x-omd-token-status: expired` on evicted-token `404`s), resolve local Markdown/attachment links via `document_links.rs::resolve_document_link` (closed Rust `locale` dialog copy, native OS consent for out-of-scope `.md` and safe attachments, executable/dotfile block, and post-dialog TOCTOU + reparse re-verification on both branches), and enforce in `asset_protocol.rs` (`/<32-hex-token>?src=<encodeURIComponent(rawSrc)>`): caller WebView binding, app-origin CORS, single-pass `#/?` strip + per-segment percent-decoding in Rust, **pure-memory lexical checks plus `reparse_guard::reject_untrusted_reparse_to_unc` symlink/junction `read_link` inspection before `canonicalize` (blocking zero-click Windows SMB/UNC NTLM leaks even via local junctions/symlinks)**, `$HOME`/drive-root standalone asset scope capped to direct siblings and `./assets/**`, workspace `/assets/...` root-relative resolution across Windows/POSIX, lexical web-image extension allowlist, 16-permit `Semaphore` concurrency cap, `scoped_io::open_regular_file_nofollow`, strict raster header validation, and `mermaid_svg_safety::validate_image_svg` (rejecting `<foreignObject>`, namespace-prefixed tags, and unresolved HTML5 entities). Regression: `apps/desktop/src-tauri/src/asset_protocol_tests.rs`, `apps/desktop/src-tauri/src/document_links_tests.rs`, `apps/desktop/src-tauri/src/mermaid_svg_safety_tests.rs`.

## Webview reloads keep the window label, not the grants (2026-12)

`WindowEvent::Destroyed` only fires when a window closes; an in-page reload (ErrorBoundary `window.location.reload()`, crash recovery) keeps the label and previously kept every per-window grant — stale workspace roots then blocked `allow_workspace_dir` for a newly opened standalone file ("workspace directory was not authorized by user selection"). `Builder::on_page_load` (`page_load.rs`) consumes `PageLoadEvent::Started`: the first start per editor label is exempt (CLI/OS-open/session grants minted by setup precede it), and later starts reset transient state without tombstoning the label (`auth_scope::reset_window_grants`, `AssetTokenRegistry::reset_window`, `WatcherState::clear_window`, `drop_window_searches`, `discard_window_batches`, `menu::drop_window_state`, `UpdateManager::forget_window`). Session restore then re-authorizes from the persisted shard via `get_session_state` (`authorize_from_session_json`). `allow_workspace_dir` now returns a typed `WorkspaceDirOutcome` (`{kind:"granted",folder}` | `{kind:"notPromotable"}`): a descendant of an existing root returns that existing root without adding a root, and `$HOME`/filesystem roots are normal `notPromotable` answers rather than errors. Regression: `auth_scope_tests.rs`, `page_load.rs` tests, `asset_protocol_tests.rs`, `watcher.rs` tests.
