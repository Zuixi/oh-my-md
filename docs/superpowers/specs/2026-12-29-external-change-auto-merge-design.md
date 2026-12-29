# External Change Auto-Merge Design

> **Status:** Implemented (revision 3)
> **Scope:** `apps/desktop/src` (external-change reconciliation), `packages/engine/src/lists/orderedPlugin.ts` (skip remote changes), `apps/desktop/src-tauri/src/workspace/recovery.rs` (one optional header field)
> **Related:** [`apps/desktop/AGENTS.md`](../../../apps/desktop/AGENTS.md) §Guarded Save, [`packages/engine/AGENTS.md`](../../../packages/engine/AGENTS.md), [`apps/desktop/src-tauri/AGENTS.md`](../../../apps/desktop/src-tauri/AGENTS.md) §Guarded document IO

## Problem

A user edits a document while an agent rewrites the same file in the background. Today:

1. Every external write raises a banner, even for a clean tab, so users learn to click it without reading.
2. A dirty tab can only pick one side as a whole: **Reload from disk** throws away the local edits, **Overwrite disk** throws away the agent's.
3. **Reload from disk** rebuilds the `EditorState`. That wipes Undo, deletes the recovery draft, and takes no snapshot, so a misclick cannot be reversed.
4. A Hot Exit or crash draft is restored against the *current* disk version as its baseline. The next save then silently overwrites external edits made before the restart.

Agents make two kinds of writes, and both have to be handled:

- **Fresh writers** read the file right before writing (search/replace or patch tools). Their base is our latest save.
- **Stale writers** write a whole file generated from an earlier read (`write_file`-style tools, a second editor holding an old buffer). Their base predates our autosaves, so their content silently drops text the user already saved.

## Principle

Complexity belongs to the system, simplicity to the user. The user has **one** rule to learn:

> External edits just appear. If they ever touch text you wrote, you get one banner. Your own typing stays on your own undo stack.

When the system cannot be sure, it fails toward the banner, never toward silent loss.

## User-Facing Behavior

| Situation | What the user sees |
| --- | --- |
| Disk changed, and the change does not touch text the user wrote since the last sync | Text updates in place. Caret, selection and scroll stay put. A transient status message reads "Merged external changes". |
| Disk changed text the user wrote, or removed it (stale writer, or an intentional agent deletion) | Editor untouched. Banner: "The file changed on disk while you were editing", with **Compare · Save copy · Reload from disk · Overwrite disk**. The banner clears itself once a later disk change becomes mergeable. |
| `Ctrl+Z` after a merge | Undoes the user's own last edit, not the agent's change (same model as Google Docs). |
| Any applied merge or reload | The status bar shows one entry for the tab: "Merged external changes", "Kept your saved text the external write left out", or "Loaded disk contents". Clicking it opens the diff of what the merge changed. The entry disappears once the tab is saved or closed, and a later merge replaces it. |
| Reload from disk (from the banner) | Same in-place update, recorded as one undo step. No confirm dialog: `Ctrl+Z` brings the local text back. |
| Any newly observed disk version | Recorded once in Version History, so the agent's text survives a later overwrite. |
| Restart with an unsaved draft whose base no longer matches disk | The tab reopens with the draft and the conflict banner instead of a silent clean baseline. |

Removed: the `externalChanged` state, its "The file was updated on disk" banner, and the **Keep current** action.

## Module Design

Two desktop modules plus one engine guard. `documentMerge` is pure and owns every merge decision. `externalSync.reconcile` is the single entry point every caller goes through.

```mermaid
flowchart LR
  W["fileTabWatcher (disk changed)"] --> R
  S["documentSaveRunner (save hit contentConflict)"] --> R
  A["conflictActions.reloadDisk"] --> R
  R["externalSync.reconcile"] --> M["documentMerge.mergeDocuments (pure)"]
  R --> V["EditorView.dispatch (Transaction.remote)"]
  R --> H["snapshotDocument (once per disk version)"]
  V -.->|"skipped"| O["engine orderedRenumber"]
```

### `documentMerge.ts`: pure, no IO

```ts
export interface TextChange { readonly from: number; readonly to: number; readonly insert: string }

export interface MergeInput {
  readonly synced: string
  readonly saved: string
  readonly local: string
  readonly disk: string
}

export type MergeResult =
  | { readonly kind: "merged"; readonly changes: readonly TextChange[]; readonly restored: boolean }
  | { readonly kind: "conflict" }

export function mergeDocuments(input: MergeInput): MergeResult
```

The inputs:

- `synced`: the last disk content that came from outside (open, reload, or an applied merge).
- `saved`: the last content this editor wrote.
- `local`: the live editor text.
- `disk`: the new disk content.

`changes` are character offsets into `local`, ready for `view.dispatch({ changes })`. Callers never see lines, LCS tables, regions, ancestors or EOL handling.

What it hides:

1. **Fast paths.**
   - `disk === saved` or `disk === local` → no changes.
   - `local === saved` and `saved === synced` → the plain two-way diff `local → disk`.
2. **Ancestor choice.** The writer started from either `saved` (fresh) or `synced` (stale). Pick the one whose two-way diff to `disk` changes fewer lines. Ties go to `saved`. The merged result carries `restored`, true when `synced` was the ancestor, meaning the disk writer's base predates the user's last save and the merge kept saved text the write left out.
3. **Authored-text guard.** `U` is the set of regions in `diff(synced → saved)`, i.e. text the user wrote and saved since the last sync. If the chosen ancestor is `saved` and the disk side deletes or replaces any range inside `U`, return `conflict`. Pure insertions are allowed, so an agent appending right after the user's paragraph still merges. With `synced` as ancestor, `U` already sits on the local side of diff3 and needs no guard.
4. **diff3.** Compute `ancestor → local` and `ancestor → disk` regions in ancestor coordinates, then cluster regions that overlap or touch.
   - Disk-only cluster → emit its replacement, mapped to local offsets.
   - Local-only cluster → keep local.
   - Both sides with identical text → keep local.
   - Both sides with different text → `conflict`. Touching regions count as overlapping (same as git), so two inserts at one point never get an arbitrary order.
5. **Line model.** Lines are split *with* their terminators, so offsets are exact and CRLF/LF and a missing final newline survive unchanged. The two-way diff reuses the prefix/suffix strip and LCS from `documentDiff.ts`, which gains one exported helper returning changed line regions. `unifiedDiff` keeps its current output.
6. **Size ceiling.** When a stripped middle exceeds `MAX_DIFF_MATRIX_LINES`, return a single whole-document change if `local === saved === synced`, otherwise `conflict`. The merge never stalls the UI thread.

How the two writer kinds play out:

| Case | Ancestor chosen | Result |
| --- | --- | --- |
| Fresh writer edits elsewhere | `saved` | merged |
| Fresh writer appends right after the user's text | `saved` | merged (insertion only) |
| Fresh writer rewrites or deletes the user's saved text | `saved` | conflict (guard) |
| Stale writer, edits elsewhere | `synced` | merged; the user's saved text is kept and the next autosave restores it on disk |
| Stale writer whose base is an intermediate autosave | either | merged if nothing overlaps, otherwise conflict; never a silent revert |
| Unsaved local typing overlaps a disk change | either | conflict (diff3) |

### `externalSync.ts`: the only entry point

```ts
export type ReconcileIntent = "merge" | "takeDisk"
export type ReconcileOutcome = "applied" | "conflict" | "deferred" | "stale"

export interface ExternalSync {
  readonly reconcile: (tabId: number, disk: ExistingDiskSnapshot, intent: ReconcileIntent) => ReconcileOutcome
}

export function createExternalSync(host: ExternalSyncHost): ExternalSync
```

Callers stay one line each:

| Caller | Call |
| --- | --- |
| `fileTabWatcher` (fingerprint changed, contents read) | `reconcile(tab, disk, "merge")` |
| `documentSaveRunner` (save returned `contentConflict`) | after `completeSave` is committed: `reconcile(tab, result.disk, "merge")` |
| `conflictActions.reloadDisk` | `reconcile(tab, freshDisk, "takeDisk")` |

Everything below is hidden inside `reconcile`:

1. **Identity guard.** The tab and `documentId` must still exist, and no save may be in flight (`isFreshObservation`). Otherwise → `stale`, with no side effects.
2. **Safety snapshot.** Call `services.snapshotDocument(path)` the first time a disk fingerprint is seen for this tab. A private `Map<tabId, fingerprint>` deduplicates repeat polls during a conflict and is pruned when its tab is gone.
3. **Composition guard.** If `view.composing`, return `deferred` and touch nothing. The next event or poll retries, because the session fingerprint still differs from disk.
4. **Compute.**
   - `"merge"` calls `mergeDocuments`, with `local` read from `view.state.doc` (not the materialized store).
   - `"takeDisk"` uses the two-way diff `local → disk`.
5. **Apply, atomically.**
   - Rebase the session onto the disk version: `savedContents = syncedContents = disk.contents`, `version = disk.version`, `documentId` unchanged (same document).
   - Dispatch the changes in one transaction annotated with CodeMirror's `Transaction.remote`, plus:
     - `"merge"` → `Transaction.addToHistory.of(false)`. CodeMirror's history maps the user's own undo events through the change, so `Ctrl+Z` never reverts the agent's text.
     - `"takeDisk"` → `isolateHistory.of("full")`, so the discarded local text is exactly one undo step away. A pending ordered-list normalization notice is resolved in the same transaction, because the rewrite it describes no longer exists.
   - Flush the tab's materializer so the dirty flag never flickers against the new baseline.
   - If dispatch throws, restore the previous session and rethrow.
6. **State.** `applied` clears *any* divergence (a delete-then-recreate writer heals `deletedExternally` this way) and, when the tab ends up clean, drops its recovery draft after the writer's pending write settles. `conflict` sets `contentConflict` and leaves `savedContents`, `syncedContents` and `version` untouched, so the next attempt still has true ancestors. The editor is not touched.
7. **Feedback.** On `applied` with a non-empty change set, call `showTransientStatus` and (up to `MAX_MERGE_REVIEW_CHARS`) record a per-tab `MergeReview` (`merged` / `restored` / `reloaded`) surfaced in `MergeReviewStatus` in the status bar so the user can inspect the diff in a modal on demand; `DocumentStore` clears it on save, tab close, `documentId` change, or divergence. Never a toast or unsolicited modal: agents write often, and the status bar is the quietest honest signal.
8. **Review record.** The same `applied` path calls `host.recordMerge?.(tabId, { before, after, kind })`, with `kind` one of `merged`, `restored` (the merge kept saved text the write left out) or `reloaded` (`takeDisk`). `before` and `after` are the editor text around the dispatch. A reconcile that changes no text records nothing, and text above `MAX_MERGE_REVIEW_CHARS` falls back to the transient status alone. `DocumentStore` owns one record per tab; `documentSaveRunner.commitSaved` drops it on the next successful save, closing the tab drops it, and a later merge replaces it. `MergeReviewStatus.tsx` renders the record as the status-bar entry and opens `DocumentDiffPanel` with `unifiedDiff(after, before)`.
8. **Fallback with no live view.** Evicted tabs are clean by invariant. Use the existing `resetTabDocument(openSession(tab, disk), disk.contents)`, which needs no Undo because no local work exists.

`ExternalSyncHost` is limited to what those steps need: `getTab`, `getView`, `getContents`, `getSaveState`, `commitSession`, `setDivergence`, `clearDivergence`, `flushMaterializer`, `resetTabDocument`, `discardRecovery`, `snapshotDocument`, `showTransientStatus`. The app binds it in `documentSaveAppBridge.ts`, next to the watcher and the guarded saver it serves. An explicit save that hit a mergeable conflict saves once more after the merge; autosave re-arms on its own.

### Session model (`session.ts`)

The `file` persistence variant gains an optional `syncedContents`, read through `sessionSyncedContents` (which falls back to `savedContents`).

- `openSession` and `rebaseSession` (used on `applied`) leave it unset, i.e. equal to the disk text.
- `markSaved` keeps the previous synced text on a same-path save and drops it on a path change.

It is only stored after the user's own save made it differ from `savedContents`, so the extra memory is only paid by documents that were both edited and externally changed.

### Engine: remote changes skip list renumbering (`packages/engine/src/lists/orderedPlugin.ts`)

`orderedRenumber` used to treat every document change as a user edit (it latched `hasUserDocChange` on any `docChanged`) and silently renumbered lists in the changed ranges. Applied to merged agent text, that rewrote the agent's markers, made the tab dirty, and autosaved the rewrite back over the agent's file. A unit test reproduced it before the fix.

`orderedRenumber.update` now skips transactions carrying CodeMirror's standard `Transaction.remote` annotation, exactly like `suppressOrderedRenumberForTableEdit`. No new engine API was needed, and the table selection guard already ignores remote transactions. Guarded by `packages/engine/test/remoteRenumber.test.ts`.

### State model

`DiskDivergence` loses `externalChanged`. `contentConflict` now means only "the disk change touches text the user wrote, and the system will not guess". The following are deleted: the `externalChanged` branch of `conflictBannerModel`, `conflictActions.keepCurrent`, the `confirmDiscard` call in `reloadDisk`, and the `externalChanged` i18n keys. `deletedExternally`, `pathChanged`, `createdAtMissingTarget` and `unexpectedSymlinkAtTarget` are unchanged.

While a tab is in `contentConflict`, the watcher keeps fetching (session fingerprint ≠ disk) and calls `reconcile(..., "merge")` each round. Once the overlap is edited away on either side, the merge succeeds and the banner disappears without a click.

### Restart baseline (`recovery.rs`)

The recovery header gains one optional field: `{"path": …, "baseFingerprint": …}`, read with `#[serde(default)]`, so drafts written by older builds parse unchanged.

- `write_recovery` accepts `base_fingerprint: Option<String>`.
- `recoveryWriter` passes `sessionVersion(tab)?.fingerprint`.
- `desktopServices.writeRecovery` and its Rust command change together, with a `serde_json` casing assertion (root IPC rule 6).

When `appSessionHotExit.ts` or `restoreDrafts` mounts a draft whose `baseFingerprint` differs from the freshly read disk fingerprint, `appSessionInit.flagStaleDraftBase` delegates to `externalSync.markRestartConflict`, which snapshots the disk version, records `unanchoredBaseFingerprint` on the session (so subsequent saves/restarts/merges never treat the newer disk version as a common ancestor, while reverting disk back to `baseFingerprint` auto-heals), and sets `contentConflict` against it. No ancestor text survives a restart, so this case stays a two-way conflict by design. A missing fingerprint (legacy or untitled draft) keeps today's behavior.

## Invariants

- External text reaches the editor only through a transaction stamped `Transaction.remote`, or through `resetTabDocument` when no local work exists.
- Text the user wrote since the last sync, saved or not, is never removed by a merge. Anything that would remove it is a conflict.
- The session is rebased only when the editor ends up containing every disk-side change. A conflict leaves both ancestors in place.
- Every disk version the system observes is in Version History before any local action can overwrite it.
- The guarded save in Rust remains the final authority. `reconcile` consumes hints and never writes.

## Testing

| Layer | Cases |
| --- | --- |
| `test/documentMerge.test.ts` (table-driven) | every row of the writer-kind table above; identical edits; touching inserts → conflict; insert at start and EOF; deletion versus edit; CRLF preserved; missing final newline; empty inputs; ancestor tie → `saved`; size ceiling, clean versus dirty |
| `test/externalSync.test.ts` (real `EditorView` with `history()`) | caret and selection preserved around a remote edit; after a merge, `undo` reverts the user's own last edit and keeps the agent text; `takeDisk` is reverted by one `undo`; baseline and `syncedContents` rebased on `applied` and untouched on `conflict`; no dirty flicker after merging into a clean tab; `composing` → `deferred`; save in flight or closed tab → `stale`; snapshot called once per fingerprint; conflict clears after a mergeable retry; `deletedExternally` heals on recreate |
| Engine | a `Transaction.remote` transaction inserting a misnumbered list produces no renumber transaction; a normal user edit still renumbers |
| Desktop integration | watcher round with typed-but-unmaterialized text merges against live view text; a mergeable save-time `contentConflict` recovers without a banner; a stale full-file write keeps the user's autosaved paragraph and the next autosave writes it back |
| Rust | recovery header round-trip with and without `baseFingerprint`; legacy headerless and path-only drafts still parse |
| Real browser | `e2e/app-flows.spec.ts`: external write while typing keeps the caret on screen and shows the status message; the review entry opens the diff and Escape closes it; a stale whole-file write shows the restored wording |

## Non-Goals

- Per-hunk merge UI or side-by-side merge editor. Add it only if real conflicts prove common.
- Word- or character-level merge, CRDT/OT, new dependencies. Agents write plain files, so a file-level three-way merge is the only model that needs no agent cooperation.
- Settings to disable auto-merge. Add one only on concrete user demand.
- Keeping every intermediate autosave as a merge ancestor. The guard turns those cases into conflicts instead.

## Known Ceilings

- The merge is line-based. Two authors editing different words of one line conflict rather than merge.
- An agent that intentionally deletes the user's freshly saved text gets a conflict, not a silent delete. This is deliberate.
- Version History caps (`MAX_SNAPSHOTS_PER_FILE`, `MAX_SNAPSHOT_DIR_BYTES`) let a very chatty agent rotate older snapshots out. Add per-file throttling if that shows up.
- Undo history is memory-only. After **Reload from disk** and an app restart, the discarded local text is gone, same as in other editors.

## Documentation Follow-Up

Done with the implementation: `apps/desktop/AGENTS.md` §Guarded Save names `externalSync.reconcile` as the only external-change entry point, `docs/manual-qa.md` §Conflict-safe guarded save covers external edits while typing, stale whole-file writes, overlapping conflicts, `Ctrl+Z` after a merge, and the restart baseline, and `apps/desktop/e2e/app-flows.spec.ts` verifies in-place auto-merge while typing plus user-scoped Undo in real Chromium.
