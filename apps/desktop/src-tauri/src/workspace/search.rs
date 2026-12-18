//! Parallel workspace Markdown search and Quick Open file listing.
//!
//! Uses a shared fast `ignore::WalkBuilder` (skipping `node_modules` and
//! honoring `.gitignore` without requiring `.git`, and deferring `metadata()`
//! until the Markdown extension check passes), a bounded max-heap with
//! monotonic `&str` `cutoff_path` pruning after hit `MAX_SEARCH_HITS + 1`, and
//! per-window generation cancellation for in-flight searches.

use std::collections::{BinaryHeap, HashMap};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, OnceLock, RwLock};

use regex::RegexBuilder;
use serde::Serialize;

use crate::auth_scope::{
    assert_dir_authorized, display_path_string, has_markdown_extension, reject_traversal,
};

use super::MAX_SEARCH_HITS;

const MAX_LINE_BYTES: usize = 200;
const MAX_FILE_BYTES: u64 = 5 * 1024 * 1024;
const MAX_QUICK_OPEN_FILES: usize = 5000;
const MAX_IDLE_SEARCH_SLOTS: usize = 64;

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
pub struct SearchHit {
    pub path: String,
    pub line: usize,
    pub text: String,
    pub start: usize,
    pub end: usize,
}

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
pub struct SearchResponse {
    pub hits: Vec<SearchHit>,
    pub truncated: bool,
}

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
pub struct QuickOpenResponse {
    pub paths: Vec<String>,
    pub truncated: bool,
}

#[derive(Eq, PartialEq)]
struct OrderedHit {
    sort_key: String,
    hit: SearchHit,
}

impl Ord for OrderedHit {
    fn cmp(&self, other: &Self) -> std::cmp::Ordering {
        self.sort_key
            .cmp(&other.sort_key)
            .then_with(|| self.hit.line.cmp(&other.hit.line))
            .then_with(|| self.hit.start.cmp(&other.hit.start))
            .then_with(|| self.hit.end.cmp(&other.hit.end))
            .then_with(|| self.hit.text.cmp(&other.hit.text))
    }
}

impl PartialOrd for OrderedHit {
    fn partial_cmp(&self, other: &Self) -> Option<std::cmp::Ordering> {
        Some(self.cmp(other))
    }
}

struct TopHits {
    heap: BinaryHeap<OrderedHit>,
    truncated: bool,
}

struct SearchCoordinator {
    results: Mutex<TopHits>,
    cutoff: RwLock<Option<String>>,
    cutoff_active: AtomicBool,
    synchronization_failed: AtomicBool,
}

impl SearchCoordinator {
    fn new() -> Self {
        Self {
            results: Mutex::new(TopHits {
                heap: BinaryHeap::with_capacity(MAX_SEARCH_HITS),
                truncated: false,
            }),
            cutoff: RwLock::new(None),
            cutoff_active: AtomicBool::new(false),
            synchronization_failed: AtomicBool::new(false),
        }
    }

    fn is_past_cutoff(&self, path_str: &str) -> bool {
        if !self.cutoff_active.load(Ordering::Acquire) {
            return false;
        }
        match self.cutoff.read() {
            Ok(guard) => guard.as_deref().is_some_and(|cutoff| path_str > cutoff),
            Err(_) => {
                self.synchronization_failed.store(true, Ordering::Release);
                false
            }
        }
    }

    fn record_hits(&self, sort_key: String, local: Vec<SearchHit>) -> bool {
        let Ok(mut state) = self.results.lock() else {
            self.synchronization_failed.store(true, Ordering::Release);
            return false;
        };
        for hit in local {
            let candidate = OrderedHit {
                sort_key: sort_key.clone(),
                hit,
            };
            if state.heap.len() < MAX_SEARCH_HITS {
                state.heap.push(candidate);
            } else {
                // Only set `truncated` and activate `cutoff_path` after
                // observing hit MAX_SEARCH_HITS + 1, so 500-hit workspaces
                // never report false truncation.
                state.truncated = true;
                if let Some(mut top) = state.heap.peek_mut() {
                    if candidate < *top {
                        *top = candidate;
                    }
                }
            }
        }
        if state.truncated {
            if let Some(max_key) = state.heap.peek().map(|h| h.sort_key.as_str()) {
                let should_tighten = match self.cutoff.read() {
                    Ok(guard) => guard.as_deref().is_none_or(|cur| max_key < cur),
                    Err(_) => {
                        self.synchronization_failed.store(true, Ordering::Release);
                        return false;
                    }
                };
                if should_tighten {
                    let Ok(mut guard) = self.cutoff.write() else {
                        self.synchronization_failed.store(true, Ordering::Release);
                        return false;
                    };
                    if guard.as_deref().is_none_or(|cur| max_key < cur) {
                        *guard = Some(max_key.to_owned());
                        self.cutoff_active.store(true, Ordering::Release);
                    }
                }
            }
        }
        true
    }
}

type SearchSlotKey = (String, PathBuf);

static SEARCH_GENERATIONS: OnceLock<Mutex<HashMap<SearchSlotKey, Arc<AtomicU64>>>> =
    OnceLock::new();

struct SearchGenerationGuard {
    key: SearchSlotKey,
    slot: Arc<AtomicU64>,
    generation: u64,
}

impl SearchGenerationGuard {
    fn is_active(&self) -> bool {
        self.slot.load(Ordering::Acquire) == self.generation
    }
}

impl Drop for SearchGenerationGuard {
    fn drop(&mut self) {
        let Some(map) = SEARCH_GENERATIONS.get() else {
            return;
        };
        let mut guard = map.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(current) = guard.get(&self.key) {
            // Remove only when this exact slot is still installed, no newer
            // search superseded us, and no other active search holds a clone
            // (strong_count == 2 means only the map entry and `self.slot`).
            if Arc::ptr_eq(current, &self.slot)
                && self.slot.load(Ordering::Acquire) == self.generation
                && Arc::strong_count(current) == 2
            {
                guard.remove(&self.key);
            }
        }
    }
}

fn begin_search_generation(window_label: Option<&str>, dir: &Path) -> SearchGenerationGuard {
    let key = (window_label.unwrap_or("").to_owned(), dir.to_path_buf());
    let map = SEARCH_GENERATIONS.get_or_init(|| Mutex::new(HashMap::new()));
    let mut guard = map.lock().unwrap_or_else(|e| e.into_inner());
    if guard.len() >= MAX_IDLE_SEARCH_SLOTS {
        guard.retain(|_, slot| Arc::strong_count(slot) > 1);
    }
    let slot = Arc::clone(
        guard
            .entry(key.clone())
            .or_insert_with(|| Arc::new(AtomicU64::new(0))),
    );
    let generation = slot.fetch_add(1, Ordering::AcqRel) + 1;
    SearchGenerationGuard {
        key,
        slot,
        generation,
    }
}

/// Cancels any in-flight Markdown searches for `window_label` by bumping their
/// generation counters and removes all slots belonging to that window.
pub fn drop_window_searches(window_label: &str) {
    let Some(map) = SEARCH_GENERATIONS.get() else {
        return;
    };
    let mut guard = map.lock().unwrap_or_else(|e| e.into_inner());
    guard.retain(|(label, _), slot| {
        if label == window_label {
            slot.fetch_add(1, Ordering::AcqRel);
            false
        } else {
            true
        }
    });
}

fn build_workspace_walker(dir: &Path) -> ignore::WalkParallel {
    let mut builder = ignore::WalkBuilder::new(dir);
    builder
        .hidden(true)
        .git_ignore(true)
        .git_exclude(true)
        .require_git(false)
        .filter_entry(|entry| {
            entry.depth() == 0
                || !(entry.file_type().is_some_and(|ft| ft.is_dir())
                    && entry.file_name() == "node_modules")
        });
    builder.build_parallel()
}

pub async fn search_markdown(
    root: String,
    query: String,
    case_sensitive: bool,
    window_label: Option<String>,
) -> Result<SearchResponse, String> {
    tauri::async_runtime::spawn_blocking(move || {
        search_markdown_sync(&root, &query, case_sensitive, window_label.as_deref())
    })
    .await
    .map_err(|error| format!("markdown search task failed: {error}"))?
}

pub(crate) fn search_markdown_sync(
    root: &str,
    query: &str,
    case_sensitive: bool,
    window_label: Option<&str>,
) -> Result<SearchResponse, String> {
    search_markdown_with_hook(root, query, case_sensitive, window_label, None)
}

pub(crate) fn search_markdown_with_hook(
    root: &str,
    query: &str,
    case_sensitive: bool,
    window_label: Option<&str>,
    on_entry: Option<&(dyn Fn(&Path) + Sync)>,
) -> Result<SearchResponse, String> {
    if query.trim().is_empty() {
        return Ok(SearchResponse {
            hits: vec![],
            truncated: false,
        });
    }
    reject_traversal(Path::new(root))?;
    // A missing root walks to nothing (unchanged UX); an existing one must be
    // a workspace the calling window opened, or a sandboxed webview could
    // search the whole disk.
    if !Path::new(root).exists() {
        return Ok(SearchResponse {
            hits: vec![],
            truncated: false,
        });
    }
    let dir = &assert_dir_authorized(window_label, Path::new(root))?;
    let matcher = build_matcher(query, case_sensitive)?;
    let gen_guard = begin_search_generation(window_label, dir);

    let walker = build_workspace_walker(dir);
    let coordinator = SearchCoordinator::new();

    walker.run(|| {
        Box::new(|entry| {
            if !gen_guard.is_active() {
                return ignore::WalkState::Quit;
            }
            let entry = match entry {
                Ok(e) => e,
                Err(_) => return ignore::WalkState::Continue,
            };
            if !entry.file_type().is_some_and(|t| t.is_file()) {
                return ignore::WalkState::Continue;
            }
            let path = entry.path();
            if !has_markdown_extension(path) {
                return ignore::WalkState::Continue;
            }
            if let Some(hook) = on_entry {
                hook(path);
                if !gen_guard.is_active() {
                    return ignore::WalkState::Quit;
                }
            }
            let sort_key = workspace_relative_sort_key(dir, path);
            if coordinator.is_past_cutoff(&sort_key) {
                return ignore::WalkState::Continue;
            }
            let Ok(meta) = entry.metadata() else {
                return ignore::WalkState::Continue;
            };
            if meta.len() > MAX_FILE_BYTES {
                return ignore::WalkState::Continue;
            }
            let content = match std::fs::read(path) {
                Ok(bytes) => bytes,
                Err(_) => return ignore::WalkState::Continue,
            };
            if !gen_guard.is_active() {
                return ignore::WalkState::Quit;
            }
            let content = match std::str::from_utf8(&content) {
                Ok(text) => text,
                Err(_) => return ignore::WalkState::Continue,
            };
            if !matcher.is_match(content) {
                return ignore::WalkState::Continue;
            }
            if coordinator.is_past_cutoff(&sort_key) {
                return ignore::WalkState::Continue;
            }

            // One extra local hit proves truncation without retaining an
            // unbounded file result. Line scanning remains outside the mutex.
            let local = collect_file_hits(path, content, &matcher, MAX_SEARCH_HITS + 1);
            if local.is_empty() {
                return ignore::WalkState::Continue;
            }
            if !coordinator.record_hits(sort_key, local) {
                return ignore::WalkState::Quit;
            }
            ignore::WalkState::Continue
        })
    });

    if coordinator.synchronization_failed.load(Ordering::Acquire) {
        return Err("workspace search result lock poisoned".into());
    }
    if !gen_guard.is_active() {
        return Ok(SearchResponse {
            hits: vec![],
            truncated: false,
        });
    }

    let state = coordinator
        .results
        .into_inner()
        .map_err(|_| "workspace search result lock poisoned".to_string())?;
    let hits = state
        .heap
        .into_sorted_vec()
        .into_iter()
        .map(|ordered| ordered.hit)
        .collect();
    Ok(SearchResponse {
        hits,
        truncated: state.truncated,
    })
}

struct LocalPathBatch<'a> {
    local: Vec<String>,
    shared: &'a Mutex<Vec<String>>,
    failed: &'a AtomicBool,
}

impl Drop for LocalPathBatch<'_> {
    fn drop(&mut self) {
        if self.local.is_empty() {
            return;
        }
        match self.shared.lock() {
            Ok(mut guard) => guard.append(&mut self.local),
            Err(_) => self.failed.store(true, Ordering::Release),
        }
    }
}

pub async fn list_markdown_files(
    root: String,
    window_label: Option<String>,
) -> Result<QuickOpenResponse, String> {
    tauri::async_runtime::spawn_blocking(move || {
        list_markdown_files_sync(&root, window_label.as_deref())
    })
    .await
    .map_err(|error| format!("markdown listing task failed: {error}"))?
}

pub(crate) fn list_markdown_files_sync(
    root: &str,
    window_label: Option<&str>,
) -> Result<QuickOpenResponse, String> {
    reject_traversal(Path::new(root))?;
    // Quick Open on a folder that was just deleted lists nothing instead of
    // erroring; an existing folder must still be an authorized workspace.
    if !Path::new(root).exists() {
        return Ok(QuickOpenResponse {
            paths: vec![],
            truncated: false,
        });
    }
    let dir = &assert_dir_authorized(window_label, Path::new(root))?;

    let walker = build_workspace_walker(dir);
    let shared_paths = Mutex::new(Vec::new());
    let seen_count = AtomicUsize::new(0);
    let truncated = AtomicBool::new(false);
    let lock_failed = AtomicBool::new(false);

    walker.run(|| {
        let mut batch = LocalPathBatch {
            local: Vec::new(),
            shared: &shared_paths,
            failed: &lock_failed,
        };
        let seen_count = &seen_count;
        let truncated = &truncated;
        Box::new(move |entry| {
            let entry = match entry {
                Ok(e) => e,
                Err(_) => return ignore::WalkState::Continue,
            };
            if !entry.file_type().is_some_and(|t| t.is_file()) {
                return ignore::WalkState::Continue;
            }
            if !has_markdown_extension(entry.path()) {
                return ignore::WalkState::Continue;
            }
            if !entry
                .metadata()
                .is_ok_and(|meta| meta.len() <= MAX_FILE_BYTES)
            {
                return ignore::WalkState::Continue;
            }
            if seen_count.load(Ordering::Relaxed) >= MAX_QUICK_OPEN_FILES
                || seen_count.fetch_add(1, Ordering::Relaxed) >= MAX_QUICK_OPEN_FILES
            {
                truncated.store(true, Ordering::Release);
                return ignore::WalkState::Quit;
            }
            batch.local.push(display_path_string(entry.path()));
            ignore::WalkState::Continue
        })
    });

    if lock_failed.load(Ordering::Acquire) {
        return Err("workspace quick-open lock poisoned".into());
    }
    let mut list = shared_paths
        .into_inner()
        .map_err(|_| "workspace quick-open lock poisoned".to_string())?;
    list.sort();
    Ok(QuickOpenResponse {
        paths: list,
        truncated: truncated.load(Ordering::Acquire),
    })
}

fn workspace_relative_sort_key(root: &Path, path: &Path) -> String {
    let rel = path.strip_prefix(root).unwrap_or(path);
    let raw = rel.to_string_lossy();
    if cfg!(windows) {
        raw.replace('\\', "/")
    } else {
        raw.into_owned()
    }
}

fn build_matcher(query: &str, case_sensitive: bool) -> Result<regex::Regex, String> {
    RegexBuilder::new(&regex::escape(query))
        .case_insensitive(!case_sensitive)
        .build()
        .map_err(|e| e.to_string())
}

fn byte_to_utf16(s: &str, byte: usize) -> usize {
    s[..byte].encode_utf16().count()
}

fn floor_char_boundary(s: &str, byte: usize) -> usize {
    let mut b = byte.min(s.len());
    while b > 0 && !s.is_char_boundary(b) {
        b -= 1;
    }
    b
}

fn truncate_line(line: &str, start: usize, end: usize) -> (String, usize, usize) {
    let start = start.min(line.len());
    let end = end.max(start).min(line.len());
    if line.len() <= MAX_LINE_BYTES {
        return (
            line.to_string(),
            byte_to_utf16(line, start),
            byte_to_utf16(line, end),
        );
    }
    let from = floor_char_boundary(line, start.saturating_sub(MAX_LINE_BYTES / 2));
    let mut to = (from + MAX_LINE_BYTES).min(line.len());
    while to > from && !line.is_char_boundary(to) {
        to -= 1;
    }
    let slice = &line[from..to];
    let prefix = if from > 0 { "…" } else { "" };
    let suffix = if to < line.len() { "…" } else { "" };
    let pad = prefix.encode_utf16().count();
    let text = format!("{prefix}{slice}{suffix}");
    let start_u = byte_to_utf16(slice, start.saturating_sub(from)) + pad;
    let end_u = byte_to_utf16(slice, end.saturating_sub(from)) + pad;
    (text, start_u, end_u)
}

fn collect_file_hits(
    path: &Path,
    content: &str,
    matcher: &regex::Regex,
    max_hits: usize,
) -> Vec<SearchHit> {
    let mut hits = Vec::with_capacity(max_hits.min(16));
    let display_path = display_path_string(path);
    for (index, line) in content.lines().enumerate() {
        if hits.len() >= max_hits {
            break;
        }
        if let Some(found) = matcher.find(line) {
            let (text, start, end) = truncate_line(line, found.start(), found.end());
            hits.push(SearchHit {
                path: display_path.clone(),
                line: index + 1,
                text,
                start,
                end,
            });
        }
    }
    hits
}

#[cfg(test)]
#[path = "search_tests.rs"]
mod tests;
