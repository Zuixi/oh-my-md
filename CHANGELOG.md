# Changelog

All notable changes to this project are documented here, generated from conventional commits.

## v0.1.13 - 2026-12-29

### Features

- **Image sizing, alignment & interactive controls**: Added Markdown pipe modifiers (`![alt|400](src)`, `![alt|50%](src)`, `![alt|400x300](src)`, `![alt|center|50%](src)`, plus `\|` in GFM table cells) and safe closed HTML image blocks (`<img align style="width/height/zoom">`, `<center>` / `<p align>` / `<div align>`) with unified Live Preview and WYSIWYG HTML/PDF/PNG export. Added **Settings → Editor → Standalone image alignment** with live hot-updates, interactive drag-to-resize handles (live size badge, `2×dx` centered drag, single-step undo), and a localized right-click image context menu while keeping plain-click lightbox zoom (#137).
- **Automatic external-change merge & recovery guards**: Replaced clean-update banners with in-place three-way line merging (`Transaction.remote`, outside user Undo history) for disjoint external disk edits, normalized CRLF/LF handling without false conflicts, persisted `unanchoredBaseFingerprint` across Hot Exit / crash recovery so stale drafts surface as conflicts instead of silently overwriting newer disk versions, snapshotted newly observed disk versions in Version History, and added a status-bar merge review trigger with a lazy diff modal and focus-restoring jump-to-line (#136).
- **Simplified GFM table UX & inline-only cells**: Replaced floating table and source toolbars with a localized right-click context menu and clean 1px full-grid styling across desktop and web editors. Aligned `Enter`, `Tab`, `Shift+Enter`, and `ArrowUp`/`ArrowDown` navigation and leading/trailing paragraph boundary isolation with Typora, and enforced inline-only GFM cell parsing so list, quote, and heading prefixes stay literal across Live Preview, cell editing, and HTML export (#133).
- **Verified local update reuse & streamlined install UX**: Reused freshly re-verified local `.ready` update packages without re-downloading, streamlined ready-to-install confirmation into one-click **Restart and install** plus **Save all and install / restart** for named dirty tabs, added quiet startup StatusBar update notifications and unified **Settings → Updates** actions, and hardened the Rust updater with acyclic lock ordering, symlink/reparse-safe checkpoint writes, HTTPS + host checks, and `requireSignedVersion = true` (#134).
- **Opt-in `~subscript~` / `^superscript^` & always-on HTML `<sub>`/`<sup>`**: Made Pandoc-style `~subscript~` and `^superscript^` opt-in under **Settings → Editor → Markdown Extensions** (off by default, rejecting unescaped internal whitespace) so numeric ranges like `4~6` stay literal in prose, while always rendering standard HTML `<sub>` and `<sup>` across Live Preview, GFM tables, rich copy, Smart Paste, document indexing, and export (#135).

### Bug Fixes & Improvements

- **Mermaid zoom lightbox, keyword compatibility & right-click stability**: Fixed `MediaLightbox` dismissing on first zoom click under `<React.StrictMode>` and async standalone file opens, added zero-overhead Mermaid Jison reserved-keyword disambiguation fallback (covering `sequenceDiagram`, `flowchart`/`graph`, `erDiagram`, `classDiagram`, and `stateDiagram(-v2)`) without altering Markdown source, and stopped right-clicking rendered Mermaid diagrams from snapping selections, unfolding source, or jumping scroll position (#138).
- **New-tab binding, GFM table authoring & window grant lifecycle**: Fixed TopBar `+` new-tab click crashes (#126), kept newly typed raw Markdown tables in source mode across `Enter` until the caret leaves and enforced outer-pipe framing in structural row/column edits (#127), demoted still-open tabs to file-level grants across workspace switches, added Rust-verified `Open Recent` re-authorization, and reset transient per-window grants, asset tokens, searches, and watches on WebView reload (#128).
- **Outline H5/H6 indentation, blockquote widgets & CSS token gates**: Fixed H5/H6 heading indentation in both docked and hover-peek outline panels via a single clamped `--omd-outline-level` rule (#130) with light/dark CSS token parity and undefined `var(--omd-*)` gates (#131); styled inline subscript/superscript marks and preserved blockquote indents on rendered block widgets (#132).

---

### 新功能 (Features)

- **图片尺寸、对齐与交互式控件**：支持 Markdown 管道修饰符（`![alt|400](src)`、`![alt|50%](src)`、`![alt|400x300](src)`、`![alt|center|50%](src)`，表格内支持 `\|`）以及安全的受控 HTML 图片块（`<img align style="width/height/zoom">`、`<center>` / `<p align>` / `<div align>`），在实时预览与 HTML/PDF/PNG 导出中保持所见即所得一致；新增「设置 → 编辑器 → 独立图片对齐方式」并支持热更新，提供拖拽缩放手柄（实时尺寸徽章、居中 `2×dx` 拖拽、单步撤销）与双语右键图片菜单，同时保留单击灯箱放大 (#137)。
- **外部文件变更自动合并与恢复保护**：移除喧闹的外部变更提示条，改用原地三路行合并（`Transaction.remote`，不污染用户撤销栈）自动融合无冲突外部修改，统一规范 CRLF/LF 避免误报冲突；在 Hot Exit / 崩溃恢复头部持久化 `unanchoredBaseFingerprint`，防止陈旧草稿重启后静默覆盖更新的磁盘文件；在版本历史中快照新观测到的磁盘版本，并在状态栏新增合并审阅入口、懒加载 Diff 弹窗及自动恢复焦点的行号跳转 (#136)。
- **GFM 表格交互简化与纯行内单元格解析**：以双语右键上下文菜单和简洁 1px 全边框网格替代悬浮表格工具栏与源码切换按钮（覆盖桌面端与网页端）；将 `Enter`、`Tab`、`Shift+Enter`、`ArrowUp`/`ArrowDown` 及表前/表后段落边界隔离与 Typora 行为对齐；单元格解析限定为纯行内语法，使列表、引用和标题前缀在实时预览、单元格编辑与 HTML 导出中保持原样 (#133)。
- **本地已校验更新包复用与安装流程优化**：重启或二次检查时自动复验并复用本地 `.ready` 更新包，无需重复下载；将冗余的二次确认精简为一键「重启并安装」，并为已命名的未保存标签提供「全部保存并安装 / 重启」；新增启动静默状态栏更新提示与统一的「设置 → 更新」操作行；Rust 更新器加固无环锁序、防符号链接/重解析点检查点写入、HTTPS 与主机校验及 `requireSignedVersion = true` (#134)。
- **`~下标~` / `^上标^` 按需开启与常驻 HTML `<sub>`/`<sup>`**：在「设置 → 编辑器 → Markdown 扩展语法」中提供独立的 `~下标~` 与 `^上标^` 开关（默认关闭且遵循 Pandoc 禁止未转义空格规则），避免正文中的 `4~6` 等数值区间被误折叠；同时在实时预览、GFM 表格、富文本复制、智能粘贴、文档索引与导出中常驻支持标准 HTML `<sub>` 与 `<sup>` (#135)。

### 问题修复与体验改进 (Bug Fixes & Improvements)

- **Mermaid 放大灯箱、关键字兼容与右键稳定性**：修复 `<React.StrictMode>` 与异步独立文件打开场景下首次点击放大 Mermaid/图片立即关闭灯箱的问题；新增零开销 Mermaid Jison 保留关键字消歧回退（覆盖 `sequenceDiagram`、`flowchart`/`graph`、`erDiagram`、`classDiagram`、`stateDiagram(-v2)`），在不修改 Markdown 源码的前提下化解解析冲突；阻止右键点击已渲染 Mermaid 图表时触发选区吸附、源码展开或滚动跳动 (#138)。
- **新建标签绑定、GFM 表格编写与窗口权限生命周期**：修复顶部栏 `+` 按钮传入事件对象导致新建标签异常 (#126)；实时预览中手写原始 Markdown 表格在光标离开前保持源码态并跨 `Enter` 连续编辑，行/列结构化编辑统一补齐外侧竖线防止退化 (#127)；切换工作区时将旧工作区仍打开的标签降级为单文件授权，新增 Rust 校验的「最近打开」重授权，并在 WebView 刷新时重置窗口瞬态权限、资源令牌、搜索与文件监听 (#128)。
- **大纲 H5/H6 缩进、引用块组件与 CSS 令牌守卫**：用单一受限 `--omd-outline-level` 规则修复停靠大纲与悬停浮层中 H5/H6 标题缺失缩进的问题 (#130)，新增明暗主题 CSS token 一致性与未定义 `var(--omd-*)` 漂移门禁 (#131)；补齐内联上下标样式并保留引用块内渲染组件的缩进 (#132)。

## v0.1.12 - 2026-12-20

### Security & Local Assets

- **Tokenized `omdasset` protocol & Windows path hardening**: Disabled Tauri's global `assetProtocol` and replaced it with a per-window 128-bit CSPRNG tokenized `omdasset?src=` custom protocol with WebView binding, app-origin CORS, bounded concurrency (16-permit semaphore), strict raster magic-byte and SVG safety validation, workspace root-relative `/assets/` resolution, and atomic LRU token-expiry recovery (`x-omd-token-status: expired`). Added pre-canonicalize Windows symlink/junction and UNC reparse checks (preserving OneDrive cloud placeholders) and unified normalized `display_path_string` across Rust IPC (#118).

### Bug Fixes & Improvements

- **Guarded document link navigation**: Added Rust `resolve_document_link` with localized native confirmation dialogs for out-of-workspace Markdown files and safe local attachments, executable/dotfile blocking, and post-dialog TOCTOU/UNC re-verification. Moved desktop link activation (`Ctrl/⌘+Click`) to capture-phase `mousedown` with Widget + AST hit-testing, modifier hover feedback, cross-document `#anchor` scrolling after tab reveal, and zero accidental unfolding of raw link syntax (#115).
- **Markdown links, references & HTML `<img>` projection**: Mounted GFM Table/TaskList/Strikethrough individually so URL-labeled links (`[https://...](https://...)`) are no longer double-nested by GFM Autolink, folded resolved reference link labels while preserving unresolved brackets (e.g. `[WIP]`) literally, added closed-whitelist HTML `<img>` live-preview projection and hot-swappable `setImageResolver`, aligned table-cell image validation, and tightened `#anchor` heading slug matching (#114).
- **Adaptive editor column & table word wrapping**: Sized the editor reading column adaptively from canvas width and font size with recalibrated table height estimates, and prevented English words and CJK table headers from splitting mid-word when wrapping (#123).
- **Product website & CI/Release pipeline acceleration**: Launched the bilingual product site at `oh-my-md.app` (`apps/web`) with an interactive playground, Markdown tools, and automated Cloudflare Pages deployment (#116, #117); accelerated CI and release builds (~3× faster) via draft-PR Rust tiering with a fail-closed `CI result` gate, sharded desktop/Playwright jobs, aligned `tauri-compile` release cache warming, automatic closed-PR cache cleanup, and a syntax-tree publishing fix in `incremental.test.ts` (#124).

---

### 安全与本地资源协议 (Security & Local Assets)

- **Token 化 `omdasset` 协议与 Windows 路径加固**：关闭 Tauri 全局 `assetProtocol`，改用按窗口发放 128-bit CSPRNG 令牌的 `omdasset?src=` 自定义协议，支持 WebView 绑定、同源 CORS、16 并发信号量限制、严格光栅魔数与 SVG 安全校验、工作区根相对路径 `/assets/` 解析以及原子 LRU 令牌过期恢复（`x-omd-token-status: expired`）；新增 Windows symlink/junction 与 UNC 重解析点预校验（兼容 OneDrive 云端占位符），并跨 Rust IPC 统一规范化 `display_path_string` (#118)。

### 问题修复与体验改进 (Bug Fixes & Improvements)

- **受守卫的文档内链接导航**：Rust 侧新增 `resolve_document_link`，对工作区外 Markdown 文件及安全本地附件弹出原生语言确认框，拦截可执行文件与点文件，并在确认后重验 TOCTOU 与 UNC 重解析点；前端将 `Ctrl/⌘+Click` 链接跳转迁至 capture 阶段 `mousedown`（Widget + AST 联合命中测试），支持悬停修饰键提示、跨文档展开后定位 `#anchor` 锚点，且不再误展开源标签中的链接语法 (#115)。
- **Markdown 链接、引用与 HTML `<img>` 实时预览**：单独挂载 GFM Table/TaskList/Strikethrough，解决 `[https://...](https://...)` URL 标签链接被 GFM Autolink 重复嵌套的问题；已解析引用标签正确折叠而未解析方括号（如 `[WIP]`）保持原样；新增白名单 HTML `<img>` 实时预览投影与 `setImageResolver` 热切换，对齐表格单元格图片校验并收紧 `#anchor` 标题匹配 (#114)。
- **自适应编辑列宽与表格换行排版**：编辑器内容列宽改为依据画布宽度与字号自适应并重校准表格高度估算，修复表格折行时英文单词被拆断与中文/CJK 表头异常换行的问题 (#123)。
- **产品官网与 CI/发版流水线提速**：上线 `oh-my-md.app` 中英双语产品官网（含在线演练场、Markdown 工具集与 Cloudflare Pages 自动部署，#116、#117）；通过草稿 PR 分层与 fail-closed `CI result` 汇总门禁、Desktop/Playwright 并行分片、对齐 `tauri-compile` 的 release 缓存预热、关闭 PR 自动清缓存及修复 `incremental.test.ts` 语法树发布问题，将 CI 与三平台发版效率整体提升约 3 倍 (#124)。

## v0.1.11 - 2026-12-17

### Features

- **Persistent Mermaid SVG cache & zero-flash pipeline**: Added a content-addressed, structurally SVG-validated Rust disk cache (`mermaid-svg-v1`, disposable atomic writes with an in-memory LRU and dimensions index) plus shared visibility-prioritized scheduling so cached Mermaid diagrams render synchronously on reopen without flicker (#109, #111).
- **Off-main-thread Shiki highlighting worker**: Moved cold Shiki grammar loading and code tokenization into a lazily spawned, idle-reclaiming Web Worker (`shiki.worker`, 30 s idle termination, 15 s request timeout, automatic in-process fallback) while preserving 0 ms synchronous warm cache hits shared between Live Preview and rich HTML/PDF/PNG export (#111).
- **Author & publisher metadata alignment**: Unified author (`Qing Zee`), copyright, and Apache-2.0 license metadata across the About dialog, native macOS panel, installers, and manifests with cross-layer drift guards, added legacy-publisher MSI remnant detection in the Windows NSIS installer, and fixed WinGet silent installs by dropping `/P` (#110).

### Performance

- **Faster cold startup & lower steady-state memory**: Skipped eager `EditorView` creation for unloaded lazy tabs, parallelized startup IPC fetches and folder/Hot Exit reads, deferred evicted-tab revival until visible, moved Rust startup sweeps and `set_recent_files`/`open_log_dir`/watcher teardown off the main thread, primed `DocumentVersionCache` with streaming 64 KiB `blake3`, released `SearchWorker` and `recoveryWriter` document strings on close/save, and split heavy modals (`SettingsModal`, `AboutDialog`, `VersionHistoryModal`, `DocumentDiffPanel`, `MediaLightbox`), export actions, and KaTeX CSS out of the eager entry bundle (`index-*.js` down to 693 kB) (#111).
- **Rich-block & O(N) engine hot paths**: Eliminated wasted `measureBlockWidget` full-block rebuilds, rendered GFM/Complex tables synchronously within budget with cached `parseCell`/`complexTable` and delegated hover, unified KaTeX rendering with deferred height capture and lazy `stex`/CSS loading, eliminated O(N²) decoration/selection/entity/reference scans, and removed per-keystroke and drag-resize React/CSS churn across sidebar, outline, status bar, find bar, file tree, diff panel, and lightbox (#111).
- **Streaming Rust I/O, search & off-thread export**: Switched guarded save double-compare to O(1)-RAM streaming `blake3`, deduplicated and offloaded `auth_scope`, extracted `workspace/{search,session}.rs` with deterministic Top-500 search cutoff pruning and per-window cancellation, filtered noisy OS watcher events and parallelized tab version probes, parallelized engine rich export, moved macOS (CoreGraphics + `png`) and Linux (Cairo) PNG encoding off the main thread with RAII export window/token guards, and cached system font lists (`CTFontManager`) (#111).

### Bug Fixes & Engineering

- **Memory safety & deep-audit hardening**: Added fallible Rust allocation primitives (`scoped_io::{read_all_fallible, try_alloc_zeroed, try_copy_slice}`) across document reads and export bitmaps to prevent OOM process aborts, fixed Apple `CGPDFPage::drawing_transform` clamping 2x/3x macOS Retina PNG exports to 1x, fixed outer Markdown block expansion across nested language fragment holes, hardened prototype-safe entity/language lookups, fixed Hot Exit `activeView` and lazy-dialog focus restoration (`LazyDialogBoundary` + `useLazyDialogOpener`), fixed window-destroy watcher/search concurrency races, and automated post-release promotion/WinGet and Pages CI workflows (#107, #111).

> **Windows MSI upgrade note**: Because `bundle.publisher` is now `Qing Zee`, users upgrading from older MSI installations published under `oh-my-md Contributors` should uninstall the old MSI from **Settings → Apps** first before running the new `-setup.exe` (the installer detects the remnant before writing files and guides you through this).

---

### 新功能 (Features)

- **Mermaid 持久化 SVG 缓存与零闪烁渲染管线**：新增基于内容哈希与结构安全校验的 Rust 持久化磁盘缓存（`mermaid-svg-v1`，零 `fsync` 可丢弃原子写 + 内存 LRU 与尺寸索引），结合视口优先级调度，重开文档时已缓存图表可同步 0 ms 渲染 (#109, #111)。
- **离主线程 Shiki 代码高亮 Worker**：将冷启动语法加载与代码分词迁移至按需启动、空闲自动回收的独立 Web Worker（`shiki.worker`，30 秒空闲自动终止释放内存、15 秒请求超时、异常无缝回退至进程内渲染），同时保留实时预览与富文本导出共享的主线程 0 ms 热缓存 (#111)。
- **作者与发布者元数据统一**：跨 About 对话框、macOS 原生面板、安装包与清单统一作者（`Qing Zee`）、版权与 Apache-2.0 许可信息并加跨层防漂移守卫；Windows NSIS 安装器新增旧发布者 MSI 残留拦截，并移除 WinGet `/P` 参数避免静默安装卡语言选择框 (#110)。

### 性能优化 (Performance)

- **冷启动提速与长会话内存瘦身**：未激活懒加载标签不再预建 `EditorView`，并行化启动 IPC 拉取与 Hot Exit 读取，延迟恢复被淘汰标签至可见帧，将 Rust 启动清理、`set_recent_files`/`open_log_dir` 与 watcher 销毁全部移出主线程；在读写/保存时预热流式 64 KiB `blake3` 版本缓存；关闭查找或保存后立即释放 `SearchWorker` 与 `recoveryWriter` 滞留文档；拆出重型弹窗（设置/关于/版本历史/Diff/图片灯箱）、导出动作与 KaTeX 样式，使首屏 `index-*.js` 降至 693 kB (#111)。
- **富文本块与引擎线性热路径**：移除无效 `measureBlockWidget` 全块重建，表格在预算内同步渲染并增加 `parseCell`/`complexTable` 缓存与单委托悬停，统一 KaTeX 服务实现延迟测高与按需加载 `stex`/CSS，消除装饰/选区/实体/引用中的 O(N²) 扫描，并消除侧边栏拖拽、大纲、状态栏、查找栏、文件树、Diff 面板与灯箱的高频 React/CSS 抖动 (#111)。
- **流式磁盘 I/O、搜索剪枝与离主线程导出**：守卫保存双校验改为 O(1) 内存流式 `blake3`，去重并下沉 `auth_scope` 校验，拆分 `workspace/{search,session}.rs` 实现确定性 Top-500 搜索剪枝与按窗口代际取消，过滤 OS watcher 噪声并并发探测标签版本，并行化引擎导出，将 macOS（CoreGraphics + `png`）与 Linux（Cairo）PNG 编码移至后台线程并配合 RAII 窗口/令牌守卫，缓存系统字体枚举（`CTFontManager`）(#111)。

### 问题修复与工程化 (Bug Fixes & Engineering)

- **内存安全与深度审计加固**：为 Rust 文档读取与导出位图引入可失败内存分配原语（`scoped_io::{read_all_fallible, try_alloc_zeroed, try_copy_slice}`）避免 OOM 进程崩溃；修复 macOS `CGPDFPage::drawing_transform` 导致 2x/3x Retina PNG 导出缩成 1x 的问题；修复嵌套语言 fragment hole 导致外层块范围误判；加固实体与语言表原型链安全；修复 Hot Exit `activeView` 与懒加载弹窗焦点丢失（`LazyDialogBoundary` + `useLazyDialogOpener`）；修复窗口销毁与 watcher/search 的并发竞态；自动化发版后 WinGet 更新并修复 GitHub Pages 产物竞态 (#107, #111)。

> **Windows 旧版 MSI 升级提示**：因 `bundle.publisher` 已统一为 `Qing Zee`，使用早期 `oh-my-md Contributors` MSI 安装的用户请先在「设置 → 应用」中卸载旧版 MSI，再运行新版 `-setup.exe`（安装程序会在写入任何文件前自动检测残留并弹出双语提示）。

## v0.1.10 - 2026-12-10

### Features

- **Off-thread whole-document outline & semantic indexing**: Moved whole-document indexing of headings, reference link definitions, HTML anchors, footnotes, and word/character stats into an incremental Lezer `DocumentIndexEngine` running in a lazily spawned Web Worker (`documentIndex.worker`), eliminating outline truncation past CodeMirror's 3,000-char init window and 100 KB `MaxParseAhead` cap without blocking the UI thread (#104, #105).
- **Degraded indexing recovery UI**: Added a localized error notice with a **Retry** button in the outline panel when persistent indexing failures exhaust recovery retries, and replaced the initial status-bar word-count button flicker with a `—` pending placeholder (#104, #105).

### Performance

- **Incremental large-doc indexing & stats**: Added cooperative 12 ms parse slicing, 80 ms edit coalescing with pending `ChangeSet` offset mapping across outline/anchor/footnote jumps, bounded LRU indexing cache (8 docs / 8 MiB), incremental per-edited-line-span word/character counting, and 2 MiB deferred indexing on open/growth that auto-wakes when the outline panel or hover preview is open (#104, #105).

### Bug Fixes & Engineering

- **Fallback isolation & quiet transient recovery**: Shared one `try/catch`-guarded handler across the Web Worker and macrotask-isolated in-process fallback so indexing errors never leak into editor update/click stacks, quieted self-healed retry/fallback transitions to opt-in warnings, and deduplicated settled failure reporting (#104, #105).

---

### 新功能 (Features)

- **离主线程全文档大纲与语义索引**：将标题、引用链接定义、HTML 锚点、脚注与字数/字符统计的全文档索引从 CodeMirror 视口局部 `syntaxTree` 解耦，迁移至在按需懒启动 Web Worker（`documentIndex.worker`）中运行的增量 Lezer `DocumentIndexEngine`，彻底消除超过 3,000 字符初始窗口和 100 KB `MaxParseAhead` 上限后的大纲截断，同时避免阻塞主线程 (#104, #105)。
- **索引降级恢复界面**：当持久化索引失败耗尽恢复重试后，在大纲面板显示本地化错误提示与「重试」按钮；状态栏字数统计新增 `—` 等待占位符，消除首次打开时的按钮闪烁 (#104, #105)。

### 性能优化 (Performance)

- **大文档增量索引与统计**：支持 12 ms 协作式解析切片、80 ms 编辑合并及合并窗口内的 `ChangeSet` 偏移映射（覆盖大纲、锚点与脚注跳转）、有界 LRU 缓存（8 文档 / 8 MiB）、按编辑行跨度增量维护字数与字符统计，以及对超过 2 MiB 文档的延迟索引（当大纲面板或悬停预览打开时自动唤醒）(#104, #105)。

### 问题修复与工程化 (Bug Fixes & Engineering)

- **回退路径隔离与瞬时恢复降噪**：将 Web Worker 与宏任务隔离的进程内回退统一到同一份带 `try/catch` 保护的处理器，防止索引异常逸出到编辑器事务或点击栈；将可自愈的瞬时重试与回退转为按需日志警告，并对稳态失败按版本去重上报 (#104, #105)。

## v0.1.9 - 2026-12-07

### Features

- **Resumable Rust automatic updater & progress UI**: Moved update downloads, HTTP `Range` resumption, cancellation, minisign verification, and capability enforcement into narrow Rust commands with per-window isolation and signature-keyed caching; added an accessible progress bar with speed/ETA, Cancel/Resume, a collapsible StatusBar progress pill, clickable blocked-tab navigation, and two-stage/post-install restart safety (#103).
- **Updates settings panel**: Added **Settings → General → Updates** with current version display, startup auto-check toggle, localized last-checked timestamp, and manual **Check now** trigger (#103).
- **Large-document search & editing UX**: Routed Safe Mode regex Find, Replace, and Replace All through a dedicated Web Worker with timeout termination and cancel-on-close, added 256 KiB caret-centered viewport search highlights, wired live `tabSize` hot-swap, and added IME composition guards in Find/Replace (#101).
- **Table direct-edit UX polish**: Added multiline `<br>` and pipe-escaped cell paste, single-transaction IME `compositionend`, tall-table `ArrowUp` scroll-into-view, hidden syntax-mark stepping, `Escape` anchoring at table start, and unified image paste with localized errors (#101).

### Performance

- **Faster live preview & lower tab memory**: Accelerated windowed/progressive decoration builds and steady-state ordered-list scans, evicted heavy undo history on large detached tabs while keeping document/mode/caret/scroll position, and preserved `scrollTop` synchronously across hidden tab switches (#101).

### Bug Fixes & Engineering

- **Windows new-window WebView2 deadlock**: Moved editor window creation (`Ctrl+Shift+N`, menu, and file-open routing) onto asynchronous background spawning to avoid WebView2 `WebMessageReceived` COM deadlocks, with atomic label reservation, startup theme wiring, and localized error reporting (#97).
- **Outline & export heading text projection**: Fixed headings containing inline escapes or formatting (such as `## 3\. Title`) losing surrounding plain text in the outline, and unified visible heading text projection across outline items, anchor lookup, and HTML export heading IDs (#102).
- **Editing & widget lifecycle hardening**: Bounded block/code/math/image widget lifecycles, isolated block selection overlays and drag controllers per `EditorView`, preserved history/event annotations in table selection guards, and fixed Source-mode caret clamping and read-only guards (#101).
- **Toolchain & dependency governance**: Unified CI/Release on Rust 1.98.0 (MSRV 1.90), aligned Tauri 2.12 / Windows FFI crates and `@codemirror/view` 6.44.2, and added Dependabot governance and lockfile drift guards (#98).

---

### 新功能 (Features)

- **Rust 可断点续传自动更新与进度界面**：将更新下载、HTTP `Range` 断点续传、取消、minisign 签名校验与能力控制下沉到窄接口 Rust 命令，支持按窗口隔离与按签名分键缓存；新增无障碍进度条（速度/剩余时间、取消/继续）、可折叠到状态栏的进度胶囊、可点击定位的阻塞标签列表，以及两阶段与安装后重启安全校验 (#103)。
- **更新设置面板**：新增 **设置 → 通用 → 更新**，支持查看当前版本、开关启动自动检查更新、本地化上次检查时间显示与手动「立即检查」(#103)。
- **大文档搜索与编辑体验增强**：将安全模式正则查找、替换与全部替换迁移至独立 Web Worker，支持超时中止与关闭即取消；新增以光标为中心的 256 KiB 视口搜索高亮、实时 `tabSize` 热切换，以及查找/替换输入框的中文 IME 组词保护 (#101)。
- **表格直接编辑体验打磨**：支持多行 `<br>` 与竖线转义粘贴、单事务 IME `compositionend`、高表格按 `↑` 自动滚动入视口、隐藏语法标记跨步、`Escape` 定位表首，并将图片粘贴统一到带中英文报错的粘贴管线 (#101)。

### 性能优化 (Performance)

- **实时预览加速与多标签内存瘦身**：优化视口窗口化/渐进式装饰构建与有序列表稳态扫描，对超大非活动标签页释放沉重的撤销历史同时保留文档/模式/光标与滚动位置，并在切换隐藏标签时同步保留 `scrollTop` (#101)。

### 问题修复与工程化 (Bug Fixes & Engineering)

- **修复 Windows 新建窗口 WebView2 死锁**：将新建编辑窗口（`Ctrl+Shift+N`、菜单及文件打开路由）改为异步后台创建，避免触发 WebView2 `WebMessageReceived` COM 回调死锁，并补齐原子窗口标签预留、启动主题透传与本地化错误提示 (#97)。
- **修复大纲与导出标题文本提取**：修复包含转义字符或行内语法的标题（如 `## 3\. 标题`）在大纲中丢失普通文本的问题，统一大纲、锚点跳转与 HTML 导出标题 ID 的可见文本投影 (#102)。
- **编辑与组件生命周期加固**：收敛代码块/公式/图片等组件与弹窗生命周期，按 `EditorView` 隔离渲染态选区与拖拽控制器，修复表格选区守卫的撤销/事件注解透传，以及源码态光标夹紧与只读守卫 (#101)。
- **工具链与依赖治理升级**：将 CI 与发布流水线统一升级至 Rust 1.98.0（MSRV 1.90），对齐 Tauri 2.12 / Windows FFI 依赖与 `@codemirror/view` 6.44.2，并完善 Dependabot 治理与锁文件漂移守卫 (#98)。

## v0.1.8 - 2026-12-02

### Features

- **Table cell editing & keyboard workflow**: Added full in-cell keyboard navigation (`Enter` moves down and exits after the last row, `Shift+Enter` inserts `<br>` line breaks in both Live Preview and Source Mode, `Tab` past the final cell appends a new row, `ArrowUp`/`ArrowDown` step across `<br>` lines before crossing rows, `ArrowLeft`/`ArrowRight` cross cell edges, `Escape` returns focus cleanly while respecting active IME composition, and `Ctrl+Y` redo support) (#95).
- **Table toolbar & layout improvements**: Added Insert Row Above, Insert Column Left (supporting piped and pipeless tables), and Delete Table controls, synchronized toolbar targets and disabled states with active cells and the floating source toolbar, and preserved full single-line height on empty cells and appended rows (#95).
- **Mermaid rendering & full-screen zoom UX**: Added WCAG-accessible light/dark Mermaid palettes, scrolling figure cards with a pinned top-right toolbar (zoom, copy source, view source), localized empty/loading/syntax-error states, and a seamless full-screen zoom canvas with fine wheel zoom (`Shift`) and fit-width (`W`) (#94).

### Bug Fixes & Engineering

- **Table cell click placement & selection guards**: Clicking trailing space past plain or formatted text now lands at the cell end via native `caretPositionFromPoint` and per-line `getClientRects()` geometry; editing or pasting over partial rendered-table selections preserves pipes and converts pasted newlines to `<br>` while full-table selections (`Ctrl+A` + Delete) delete the table normally; preserved raw cell padding on first edit (#95).
- **Offline KaTeX export**: Embedded KaTeX CSS and single `woff2` font data URLs inline during export (omitted when the document contains no math) so exported HTML/PDF renders math reliably offline (#94).

---

### 新功能 (Features)

- **表格单元格直接编辑与键盘流升级**：补齐实时预览单元格完整键盘操作（`Enter` 下移/末行退出、`Shift+Enter` 在实时预览与源码态均支持格内 `<br>` 换行、末格 `Tab` 自动追加新行、`↑`/`↓` 优先在多行 `<br>` 格内移动再跨表行、`←`/`→` 边缘跨格、`Escape` 归还编辑器焦点并保护中文 IME 组词、支持 `Ctrl+Y` 重做）(#95)。
- **表格工具栏与空行排版增强**：新增「上方插入行」「左侧插入列（兼容无首尾竖线表格）」与「删除整表」操作，支持由当前编辑格同步激活工具栏与源码态浮层按钮禁用态，修复空单元格及新追加空行高度塌陷问题 (#95)。
- **Mermaid 渲染与全屏缩放体验升级**：新增无障碍明暗配色方案、带右上角固定工具栏（缩放、复制源码、查看源码）的图表卡片、多语言空态/骨架屏/语法错误提示，以及支持精细滚轮缩放（`Shift`）与适应宽度（`W`）的无边框全屏缩放画布 (#94)。

### 问题修复与工程化 (Bug Fixes & Engineering)

- **表格点击落点精准化与选区防破坏守卫**：改用浏览器原生 `caretPositionFromPoint` 与逐行 `getClientRects()` 几何定位，修复点击普通或格式化文本右侧空白时光标误跳回格首的问题；跨格或表外拖入的局部选区输入/删除/粘贴自动保护竖线并将粘贴换行转为 `<br>`，全选整表删除正常放行；修复首次格内编辑丢失原始空白的问题 (#95)。
- **离线 KaTeX 导出修复**：导出时按需内联 KaTeX 样式与 `woff2` 字体（无公式文档自动省略），确保离线 HTML/PDF 导出正确显示数学公式 (#94)。

## v0.1.7 - 2026-11-30

### Features

- **Live Preview selections over tables and code blocks**: Dragging or extending selections across rendered GFM tables and fenced code blocks now paints a rendered selection overlay without flipping the block back to Markdown source, while copy/cut continue to preserve exact Markdown bytes.
- **Redesigned sidebar UX & grouped search**: Reworked the file tree and workspace search with grouped match results, active-row synchronization, and unified chrome typography across the sidebar and status bar.
- **Redesigned Preferences modal & status bar chrome**: Replaced the settings dialog with a two-pane layout and visual theme cards, and moved the Preferences entry and file path breadcrumb into the bottom status bar.
- **WinGet distribution support**: Added a WinGet manifest generator and automated release workflow for Windows package publishing (#91).

### Bug Fixes & Engineering

- **Outline active-section stability**: Mapped debounced outline heading offsets through pending CodeMirror edits (`ChangeDesc.composeDesc`) so typing on the blank line above a heading no longer flickers the active outline highlight or offsets click-to-jump targets.
- **Mermaid & media lightbox sync**: Unified the Mermaid renderer across preview and export, made the media lightbox source-driven, and synced Mermaid diagrams live on theme changes.
- **Markdown editing edge cases**: Allowed empty bullet list items directly under paragraphs and guarded Setext underline folding.
- **Unified cross-platform tooling**: Consolidated build, test, verify, and package entry points under `scripts/task.mjs`, documented the security authority model, and kept local editor/tool state untracked.

---

### 新功能 (Features)

- **实时预览表格与代码块渲染态选区**：在渲染态的 GFM 表格与代码块中拖选或扩展选区时直接绘制渲染层选区，不再跳回 Markdown 源码，同时复制/剪切依然保持原始 Markdown 字节无损。
- **侧边栏 UX 重设计与分组搜索**：重构文件树与工作区搜索，支持按文件分组展示结果、当前活动行同步，并统一侧边栏与状态栏的界面字体排版。
- **设置弹窗重设计与底部状态栏升级**：将偏好设置改造为双栏布局与可视化主题卡片，并将设置入口与文件路径面包屑移至底部状态栏。
- **WinGet 分发支持**：新增 WinGet 清单生成脚本与自动化发布工作流，支持 Windows 包管理器分发 (#91)。

### 问题修复与工程化 (Bug Fixes & Engineering)

- **大纲当前章节高亮稳定性**：通过 CodeMirror `ChangeDesc.composeDesc` 将防抖窗口内的大纲标题偏移与实时编辑同步映射，修复在标题上方空行输入时大纲高亮反复跳变以及防抖窗口内点击跳转偏移问题。
- **Mermaid 与媒体灯箱同步**：统一预览与导出的 Mermaid 渲染路径，改为源码驱动的灯箱预览，并在切换主题时实时同步重绘 Mermaid 图表。
- **Markdown 编辑边界修复**：支持在段落下方直接输入空列表项，并加固 Setext 标题下划线折叠保护。
- **跨平台工程入口统一**：通过 `scripts/task.mjs` 统一构建、测试、校验与打包命令，完善安全权限模型文档，并将本地工具/编辑器配置移出仓库追踪。

## v0.1.6 - 2026-11-24

### Features

- **Cross-platform paginated PDF export**: Added native paginated PDF export on Windows via WebView2 `PrintToPdf`, aligned macOS/Windows/Linux under a shared PDF page contract with HTML/PDF parity, supported custom print CSS page margin overrides, and added running headers and footers on Linux with WinAnsi, multi-script CJK, and wide-glyph layout.
- **Full-screen image lightbox & Mermaid zoom/pan**: Inspect images in a full-screen lightbox with hardened gesture and SVG handling, and zoom/pan Mermaid diagrams backed by an LRU render cache (#65).
- **Full hot-exit with per-tab autosave**: Extracted `DocumentStore` / `EditorRegistry` with per-tab recovery snapshots, multi-window recovery key isolation, and full dirty-tab persistence on session flush.
- **Editor polish**: Added lossless rich copy, tight wrapped selection, single-transaction typewriter mode, and an enriched About dialog with app icon, build date, and project link.
- **Accessibility (WCAG 2.1 AA)**: Passed axe-core WCAG 2.1 AA audits, added listbox keyboard navigation to Command Palette and Quick Open, aligned ARIA roles across dialogs, file tree, tabs, and non-macOS menus, and accepted shifted Command Palette shortcuts.

### Performance

- **Large-document live preview**: Optimized incremental decoration updates to `O(log N + window)` with viewport windowing above 2,000 lines, computed ordered-list labels once per build with narrowed scans, debounced document materialization, and tuned decoration/widget hot paths.

### Security & Bug Fixes

- **IPC authorization & host security**: Enforced per-window authorization across document, paste-asset, workspace-mutation, and export IPC commands; added opener scope checks, host-enforced read-only guards, command inventory verification, and overwrite confirmation for appended extensions (#67, #90).
- **Export sanitization**: Unified sanitization across tables, rich HTML, links, images, and raw anchors.
- **Stability & cross-platform fixes**: Hardened cross-layer IO, watcher isolation, HiDPI window bounds, snapshot durability, and Windows directory-safe `replace_existing`; isolated native menus behind dialogs; fixed autolink emphasis swallowing, open `$$` paragraph handling, source-mode table toolbar placement, and StrictMode document materialization (#66).
- **Dependencies & CI**: Updated npm minor/patch dependencies and GitHub Actions, added automated changelog extraction for releases, and added full App E2E and widget heap audits (#88, #89).

---

### 新功能 (Features)

- **全平台分页 PDF 导出**：新增 Windows 原生 WebView2 `PrintToPdf` 分页 PDF 导出，统一 macOS / Windows / Linux 的分页排版契约并与 HTML 导出对齐，支持自定义打印 CSS 页边距覆盖，并在 Linux PDF 上新增页眉/页脚与多语种 CJK / 宽字符排版。
- **全屏图片灯箱与 Mermaid 缩放平移**：点击图片可进入全屏灯箱预览（加固手势与 SVG 安全处理），Mermaid 图表支持缩放与平移并配备 LRU 缓存 (#65)。
- **完整热退出与分标签自动保存**：抽离 `DocumentStore` / `EditorRegistry`，支持分标签恢复快照、多窗口恢复键隔离以及会话刷新时持久化全部脏标签。
- **编辑体验增强**：新增无损富文本复制、紧凑折行选区、单事务打字机模式，以及包含应用图标、构建日期与项目链接的新版 About 对话框。
- **无障碍体验（WCAG 2.1 AA）**：通过 axe-core WCAG 2.1 AA 审计，为命令面板与快速打开新增列表键盘导航，补齐对话框、文件树、标签页与非 macOS 菜单的 ARIA 语义，并兼容带 Shift 的命令面板快捷键。

### 性能优化 (Performance)

- **大文档实时预览加速**：增量装饰更新优化至 `O(log N + window)`，超过 2,000 行自动启用视口窗口化；收窄有序列表扫描并在单次构建内复用编号计算；防抖文档物化并优化装饰与组件热路径。

### 安全加固与问题修复 (Security & Bug Fixes)

- **IPC 权限边界与宿主机安全**：在文档、粘贴资源、工作区变更与导出 IPC 上强制执行按窗口授权校验；新增 opener 范围限制、宿主机只读强制校验、命令清单审计以及自动补全扩展名时的覆盖确认 (#67, #90)。
- **导出内容清洗**：统一表格、富文本 HTML、链接、图片与原始锚点的导出安全清洗逻辑。
- **跨平台稳定性修复**：加固跨层 IO、文件监听隔离、HiDPI 窗口边界、快照持久性与 Windows `replace_existing` 目录防护；弹窗打开时隔离原生菜单；修复自动链接吞掉强调符、未闭合 `$$` 段落边界、源码模式表格工具栏错位以及 StrictMode 下的文档物化恢复问题 (#66)。
- **依赖与工程化**：更新 npm 小版本依赖与 GitHub Actions，接入发版日志自动提取，并补齐完整应用 E2E 与组件内存审计 (#88, #89)。

## v0.1.5 - 2026-11-11

### Chores

- Bump version to 0.1.5 (aab18b4)
- Update v0.1.5 release notes (a3491dd)
## v0.1.4 - 2026-11-11

### Bug Fixes

- Keep empty GFM table cells in HTML export (332fcf6)
- Compile Linux smoke tests and retry Windows capture (cb3cb09)
- Dispatch WebView2 callbacks from the main thread (1f99219)
- Create the Windows export window hidden at the origin (4236984)
- Build the Windows export window from the worker thread (cbcefb0)
- Resolve the registered export window from the manager (13750b7)
- Share WebView2 browser args with the export window (689bba2)
- Drop the unused export window handle (86bf728)
- Close export hardening gaps (517494b)
- Preserve GFM table column alignment in HTML export (3216d42)
- Keep ordered list start numbers in HTML export (5648d18)
- Compute the plain-paste caret from normalized line breaks (8261acd)
- Normalize CRLF and map multi-cursor carets across plain paste (70a433e)
- Overhaul math editing UX and let $$ interrupt paragraphs (2d8d7b1)
### CI

- Run the Windows export smoke on the 2022 runner (f8b93ff)
### Chores

- Remove temporary Windows export diagnostics (7fe3a94)
- Resolve PR 50 against main (8aee7dd)
- Prepare v0.1.4 release (b74174a)
### Features

- Add cross-platform high-DPI PNG capture (a9f8bb9)
- Verify native exports on all three platforms (65557c4)
- Harden cross-platform PNG export UX and capture checks (6b1c18e)
- Add user-cancelable export with native cancellation (c2c64e4)
- Smart paste math/fence preservation and instant long-image export (c46e313)
### Testing

- Diagnose Windows export window registration (8192f9c)
- Start the export smoke after the event loop is ready (ba62099)
- Expose WebView2 window creation errors (c857109)
- Trigger the manual smoke workflow on the feature branch (5efc61f)
- Log the main window runtime state (bf954ef)
- Log window registration after creation (6ca535a)
- Isolate the Windows custom protocol (deebb14)
- Annotate the plain smoke URL type (d14d9ee)
- Show the plain Windows export window (13538f2)
- Probe the raw webview handle (f3045f6)
- Compare main with_webview and export eval (d0819e1)
- Run the custom protocol with shared browser args (f3cae35)
- Run the Windows smoke on the custom protocol (f3ba964)
- Guard WebView2 browser args against config drift (1e7398f)
- Avoid reading the uncommitted macOS main URL (99122d0)
## v0.1.3 - 2026-11-10

### CI

- Update release macOS runner to macos-latest (e17ed4c)
### Chores

- Prepare v0.1.3 release (e534cd6)
## v0.1.2 - 2026-11-10

### Bug Fixes

- Query gh release with isDraft/isPrerelease fields in promote workflow (2087a80)
- Select the minisign binary matching the runner arch in promote workflow (79aae52)
- Decode tauri base64 signatures and use minisign conventional sibling in promote (feb3e86)
- Make formatting shortcuts semantic and composable (897d894)
- Keep emoji completion closed after the closing colon (6a95bea)
- Make recovery drafts portable and race-safe across platforms (013ec85)
- Serialize recovery writes, keep draft paths, test save-as end to end (d11c4ea)
- Policy-spike e2e asserts DOM/pending invariants, not transaction counts (0d0b4c3)
- Scope render-budget flush to the updated view (fe6623a)
- Preserve recovery drafts across rename (0589bf8)
- Keep selected blocks readable (3a8ff62)
- Select code source on drag (4bb6c75)
- Select table source on drag (9f62f6f)
- Close selection paint and markup mapping gaps (0f90df2)
### Chores

- Remove personal VS Code theme overrides (bd4750f)
- Prepare v0.1.2 release (b2a5b93)
### Documentation

- Plan Markdown selection (80c2cce)
- Cover preview selection QA (4712b9d)
### Testing

- Align drift guards with current contracts (555e616)
- Settle policy spike baseline (5c30512)
- Mount inlinePlanState in formatHarness (6b00af5)
## v0.1.1 - 2026-11-04

### Bug Fixes

- Gate webview termination helpers to macOS so non-macOS release builds pass -D warnings (65e2d58)
### Chores

- Prepare v0.1.1 release (5c88f3b)
## v0.1.0 - 2026-11-03

### Bug Fixes

- Normalize pasted block boundaries so tables render without Enter (7b478dd)
- Eliminate layout jitter on code blocks and blank lines (9e5154b)
- Compact table layout and prevent cell shift on edit (9840ec7)
- Never discard a table cell edit on blur, cell switch, or source entry (c956aa1)
- Drive quote continuation and toggling from the syntax tree (018fbb3)
- Keep Enter inside a quote prefix from duplicating its space (76f57a0)
- Enter and fold in-quote code at the content, not the quote mark (81049cb)
- Keep the quote bar on the caret line and in-quote code chrome (b5391da)
- Keep Tab moving when a cell commit is text-equivalent (fad970d)
- Lock session shard removal on window close (838a1f1)
- Restore non-main window session shards on mount (03455ae)
- Make outline hover visible and match sidebar default width (a90f692)
- Give the engine sole ownership of Enter in quotes and code fences (959aaa9)
- Clamp the caret out of folded line prefixes and indent code lines (226c207)
- Keep async block widgets rendering after a tile rebuild (ea53ee2)
- Guard table source grid against inline folding and lost tints (a41aa9e)
- Validate table tool offsets and hide the offscreen toolbar (3ea0094)
- Keep table keybindings alive on the table end boundary (196df66)
- Paint the table source edge with an inset shadow, not a border (d7953cb)
- Swallow table Tab when the tree cannot resolve the row, and keep Mod-Enter idempotent (ac9ffab)
- Drop disconnected block wraps from the selection registry (3fdbd3d)
- Hand the Windows shell a path it can parse when revealing (42c6522)
- Leave inline rename when the selection moves and stop renaming onto a target (224ee10)
- Preserve source and structural editing semantics (d4b48b5)
- Keep agent workflows deterministic across platforms (05f1023)
- Round the app icon and rebuild dev when it changes (1ebc3c0)
- Format rust paste_assets, extract menu_tests, and stabilize policy spike e2e (7f9c1a8)
- Refresh only the revealed table when source is requested (5e73f10)
- Reveal a cell node when the caret starts on it (a8c54ab)
- Fold inline code inside a table cell (eec1107)
- Paint the table caret and share pipe decoding (5026e4a)
- Open table cells only when the rendered widget exists (3bf878d)
- Drop the redundant SetRegView 32 restore in the silent MSI guard (5f78f86)
- Stabilize table editing and Windows dialog pointer (080d345)
- Keep the foreign caret's cell offset when the follower opens a session (e2b61f2)
- Make formatting shortcuts semantic and composable (b83b2f0)
- Probe the log directory and register the logger without panicking (d8652ec)
- Anchor session markers so determination lines cannot fake an exit intent (d7119c4)
- Let Error bypass the log_frontend budget and report window collapses (14a44c5)
- Deliver the logger facade on its own timer and stop counting bypassed errors as breaker drops (d487866)
- Keep describeThrown throw-proof for Proxy-shaped thrown values (ef6297d)
- Keep a terminal log line for every failed save and name the tab in recovery records (a95017c)
- Stop leaking a path-derived recovery key past the export redactor (fb5e535)
- Stop the diagnostics bundle lying about paths and the previous session (b60ad3e)
- Close the four logging/diagnostics holes from the branch review (6c783ab)
- Make the home-relative log_dir assertion separator-agnostic (51be10e)
### Chores

- Cfg(test) the test-only registry accessor (b932431)
- Merge origin/main into docs/logging-diagnostics-design (41c21b5)
- Bump version to 0.1.0 for the second release (b830bdc)
- Prepare v0.1.0 release (69c95cb)
### Documentation

- Record the new table, quote, and fence editing contracts (14ed2c7)
- Record the quote-bar and in-quote editing findings (91a3df3)
- Refresh the verification record for the finished branch (b5888dd)
- Multi-window implementation plan (e359534)
- Multi-window gotchas and QA matrix (8d68c8b)
- Plan a markdown-aware auto pair (2b01df4)
- Fix the cjk skip expectation in the auto pair plan (0df8d6b)
- Correct the auto pair trace table and cjk test bullet (6a2f10e)
- Record auto pair behavior and traps (b4d9396)
- Correct the auto close tags gotcha and tighten the fence e2e (738c82d)
- Align the auto pair records with R6/R11 and the shipped code (29c4f11)
- Record that layout reads are illegal inside plugin updates (48fdfee)
- Retire the table cell input overlay from the QA matrix and gotchas (079d81a)
- Align the table records with the two-state source grid (21a2519)
- Record why table Tab must swallow when the tree cannot resolve a row (adabd8d)
- Remove trailing plan whitespace (5d2a467)
- Scope AGENTS guides by proximity and enforce module size gate (14fbb6b)
- Define semantic smart paste architecture (778a463)
- Simplify smart paste architecture after review (27fdc92)
- Plan semantic smart paste rollout (e231081)
- Specify rendered-table cell caret editing (e56440d)
- Document rendered-table cell caret three-state contract (86d46a0)
- Document the single-exe Windows installer policy (e15ef6a)
- Correct the registry-view note after the SetRegView audit (36e9327)
- Specify and plan the logging and diagnostics work (ffea5ea)
- Correct the plan's classify sample so a clean end wins (40698e3)
- Fix the bootstrap scan order and add the missing webview hook task (c527d75)
- Add troubleshooting guidance and file the logging gotchas (5361bce)
- Correct the macOS menu path, the redaction claim, and two unshipped retention promises (2d222cb)
- Record P1-P5 split completion and module map (fcb5b9d)
### Features

- Vertical enter nav, column alignment and sticky table header (38c9064)
- Render and complete fenced code blocks inside quotes (a52c147)
- Highlight 19 more fence languages in the editing state (19d73c7)
- Window registry for multi-window host (e6dac4b)
- Counting flush gate across windows (ab105dc)
- Window-scoped flush ack and pending opens (29b628c)
- Capabilities cover editor windows (e6ab5fc)
- Per-window session shards (cae6eac)
- Per-window close and exit flush (12c139c)
- Route native menu to focused window (70f1d00)
- New window command end to end (a01b739)
- Route file opens across windows (ff67e44)
- Restore windows from session snapshot (99c374e)
- Per-window watch sets (2eee36c)
- Pair brackets, quotes, and markdown markers on input (21cad0f)
- Expose auto pair toggles in settings (31d9e10)
- Add read-only table navigation queries (4b6439b)
- Navigate table cells with Tab and Enter in source mode (2393eee)
- Leave a table with Mod-Enter (d4fd109)
- Render focused tables as an aligned source grid (128081c)
- Enter table source only from a cell click (dede2af)
- Float a table toolbar over the focused table source (2f78f79)
- Rename file tree entries in place (dd01eaa)
- Add editor experience spikes and over-scale document search (92a94eb)
- Implement semantic smart paste and complex table preview (0678a46)
- Keep rendered tables mounted until source is requested (9121d8b)
- Edit a rendered table cell at the caret (92c2337)
- Enter rendered tables through the cell session (dd1b71e)
- Guard silent NSIS installs against leftover MSI installs (20951e1)
- Ship only the NSIS installer and deep-link manual updates (603a137)
- Make heading levels legible in live preview (14735c2)
- Inline file tree create and rename (2a3483b)
- Add logging constants, level policy and a write probe (9dc3d95)
- Reconstruct the previous session outcome from log tails (c9a00aa)
- Record session boundaries and capture panics (7ab3359)
- Add a narrow log_frontend command with a per-window budget (73a1935)
- Add a rate-limited frontend logging facade (9f68c3c)
- Capture uncaught frontend errors and render failures (62c9d6b)
- Deliver queued log records before the webview is torn down (2372ba1)
- Add escaped structured path fields with a shared fixture (0e3ce6d)
- Give users a way to find, raise, and verify the logs (e66483a)
- Enrich the diagnostics bundle and tighten export redaction (e8f318c)
- Add opt-in logging, diagnostics bundle, and App.tsx split P1 (aa4d16c)
- Track outline current section with the caret and unify sidebar row states (b70b1e4)
### Performance

- Patch table cells in place instead of rebuilding the widget DOM (c597d0f)
- Estimate block widget heights and reuse decoration identity to stop scroll desync (2bea8a9)
- Hoist the auto pair closer sets and single-source their defaults (89cd5ea)
- Measure typing inside a table after source-mode editing (e7946cb)
- Measure the table toolbar only when its anchor can move (dab68e7)
- Place the floating table toolbar from a node lookup and share its button table (9b25bd5)
### Refactor

- Move blocking IO commands off main thread (c9d0d6d)
- Drop the table cell input overlay (6193e0f)
- Route existing error paths through the logger and log boundaries (cdc0e46)
- Extract fileTreeActions bridge from App.tsx (split P2) (ddd119d)
- Extract documentOpen coordinator from App.tsx (split P3) (af0526d)
- Extract appSessionInit startup flows from App.tsx (split P4) (451940d)
- Extract buildAppCommands table from App.tsx (split P5) (abb407d)
- Move the logging setup choreography out of lib.rs (22d60a9)
### Testing

- Guard quote typing and Enter continuation with an advisory bench (9ccf33e)
- Cover table edit continuity and in-quote code rendering in a browser (d81d055)
- Cover atomic backspace fallthrough next to auto pair (7611ce7)
- Cover auto pair in a real browser (66db0fa)
- Pin the widget tile rebuild trigger and guard mount churn (3cdef68)
- Cover table keymap wiring and read-only rejection (d3af746)
- Drop the last reference to the table cell input (bd5727a)
- Cover table source navigation and retire the input model docs (dfa2b65)
- Pin bounded widget churn and document the mount/unmount leak (37ad66b)
- Align fence e2e with smart brace enter (299c0af)
- Align table e2e with default cell caret editing (5268f1c)
- Make the boundary-forgery tests fail when neutralization is removed (e643a03)
- Make the logging env tests order-independent and drive the menu id (3af8898)
- Align table e2e with the cell-session interaction model (895eda4)
## v0.0.1 - 2026-09-04

### Bug Fixes

- Resolve live-preview input issues and update .gitignore (807527a)
- Wrap iterate enter callback in block to satisfy boolean|void return type (1a854fe)
- Add katex dep so its CSS resolves from the desktop bundle (c960746)
- Enable tauri protocol-asset feature required by assetProtocol; commit lockfile (e032f78)
- Four M2 runtime root causes — StateField block decorations, replace-only atomic ranges, inclusive block boundary, click-to-edit widget (cfe00e8)
- Dblclick-to-edit, perf — remove pos from BlockWidget.eq, add Shiki debounce+cache, expand lang support to 63 langs (f9e0af1)
- Stabilize M2 — incremental preview, atomic save, image paste (8bc252d)
- Fix up/down arrow jumps and right-click paste bug; add setext headings folding (53f4569)
- Render CJK underscore emphasis, HRs, footnotes, and highlight (da02f76)
- Render <u> as underline in live preview (f41dc5b)
- Hide quote markers while typing on the same line (20934fc)
- Write PNG exports from createPDF so a file actually appears (e6f4cb4)
- Keep normalization actions focusable and announceable (938d860)
- Report a failing recovery write once per tab so a broken recovery directory cannot block editing (8865114)
- Harden file tree reveal and virtualized row height (491fbc9)
- Support autolinks and reference links (e1b3151)
- Serialize DiskSnapshot variant fields as camelCase so opened files keep their name (f6b80a3)
- Strip any Co-authored-by trailer in commit-msg hook (419f54d)
- Keep quote prefixes when continuing lists (e9d4bb9)
- Prevent find next from firing twice (3c67b97)
- Give list Enter precedence and keep quote on exit (bb57218)
- Hit-test footnote definition marks only (fe4bfe8)
- Normalize local markdown link paths (b5ce093)
- Clear footnote jump on document reset (557f20e)
- Keep table trailing newline and reject ragged tables (4ca1dbb)
- Keep table toolbar on the keyboard-focused cell (52ae39f)
- Replace the live table range after the widget moves (597fce4)
- Keep image picker on the starting document (ba0d4f4)
- Skip the image picker on untitled documents (2386926)
- Confine workspace mutations to authorized roots (96f911a)
- Create from empty tree and drop stale recovery on rename (0e1978d)
- Richly render nested math and honor image resolver (e4172ce)
- Skip find matching while the bar is closed (7b1bdb4)
- Link against _dispatch_main_q instead of the dispatch_get_main_queue macro (0edb4f2)
- Remove unused StoredLocale import workaround (7f724e8)
- InitLocale emits so post-mount callers re-render (92c3917)
- I18n command palette labels (3e3563a)
- Remove incomplete updater plugin that blocked dev boot (213dd81)
- Remove duplicate top-level Find submenu (34f4934)
- CrossLayerMenu regex for localized menu labels (0f60fa8)
- Persist settings and recovery state in app data instead of temp dir (b26ffb7)
- Move tree deletions to the OS Trash instead of permanent removal (855af8b)
- Stabilize incremental decoration tests under CPU load (b887b39)
- Guarantee full parse in makeState and bound large.md snapshot (60a5ac1)
- Flush pending edits before the tree-delete dirty check (463b8fd)
- Reapply render budget per active tab and clean safe-mode state (585b407)
- Hide mac-only export commands off macOS and neutralize reveal copy (2776d12)
- Scope desktop-only export copy to the mac desktop app (d73b8e4)
- Cover windows and linux fonts in editor stacks (7f23c9d)
- Make version sync script portable across sed variants (f81162c)
- Resolve diagnostics log dir and os info cross-platform (a984a28)
- Gate webkit contextmenu workaround off windows webview2 (2cbf228)
- Keep overwriting saves reliable on windows rename semantics (e1ba42e)
- Preserve io error kinds through replace_existing (f523a25)
- Format tooltip shortcut hints per platform (00dc8ea)
- Align zh view menu label across platforms (7d737ef)
- Guard RunEvent::Opened for macOS only and fix verify script (2dbc3f9)
- Windows-specific test failures in Rust tests (7821e56)
- Skip directory sync on Windows (NTFS already provides durability) (147525f)
- Serialize config-env tests and skip sync failure test on Windows (6cdcb4c)
- On Windows distinguish missing parent dir from present dir in sync_parent (e89d686)
- Bind Vite dev server to IPv4 127.0.0.1 to fix Windows EACCES (9f5f7da)
- Stop file-switch flicker and large-doc open stalls (644bcc5)
- Mirror Live/Source toggle into the status bar on keyboard shortcut (47d26c7)
- Last-file close, tree-name wrap, and fixed sidebar width (c329e21)
- Fold link titles in live preview so they stop leaking into rendered text (9649469)
- Open the file created from the tree so it becomes the active document (11b9622)
- Reveal in file manager was a no-op (wrong plugin invoke payload) (05392c7)
- Focus the editor after creating a file so typing starts immediately (88858f0)
- Close the create-then-delete race so a deleted file never keeps its tab (72b5386)
- Scope open invalidation to in-flight opens so re-created files still open (96e6b4f)
- Stop selection highlight extending past line ends and over empty lines (2da10ff)
- Size the Windows localized font-name buffer to include the NUL terminator (b6d6842)
- Keep readonly docs immutable across engine keymaps and renumber (6703131)
- Keep readonly docs immutable across widgets and rich paste (15c6c71)
- Keep active-tab windowing on restore and readonly docs immutable (d2a617b)
- Flush session state before quit so restore keeps the tabs left open (4916a4e)
- Sync dark mode to native scrollbars, title bar, and settings buttons (ee7ae19)
- Eliminate title bar white flash at startup by applying theme in Rust setup (895b203)
- Exclude line-start and cross-line atoms so pointer selection cannot cascade across lines (30a3351)
- Keep block widgets rendered with a covered overlay when a selection fully spans them (d98c9df)
- Only a collapsed caret reveals inline markdown marks, selections stay visual (dda62f9)
- Arrow keys step into rendered blocks line by line instead of skipping them (af0b793)
- Place caret at end of pasted content instead of before it (ff2f74c)
- Resolve cold-start file association and rename binary to omd (ef5e3ad)
- Align code-block click caret to rendered line (687e10c)
- Refresh block widget geometry after async render (db7b5c7)
- Resolve code clicks from current widget range (101e4aa)
- Measure code widgets before async highlighting (ef62336)
- Keep live-preview clicks on the line the pointer hits (9627877)
- Fill tight selection bars to the line box (baa5f18)
- Align multi-line selection at shared content leftSide (7b6b4d6)
- Anchor selection geometry at documentTop, not the content box (121923a)
- Align selection left edge with the text, not the content border box (f8f4bed)
- Stop the active-line decoration from tinting whole blocks blue (8170dc3)
- Keep soft-wrap selection on one visual line and table edits layout-stable (eb3755a)
- Use fixed-aspect BMPs so the Windows installer logo is not stretched (d13c385)
- Keep Live code blocks rendered on click like Typora (d84ec3b)
- Drop unused unregisterBlockWidget import blocking desktop build (0aec3ef)
- Tighten code block gutter and add downward language picker (85f8adc)
- Restore native source edit for live code blocks (b9dec44)
- Show code-block fence chrome by default (5fc7ce3)
- Keep WiX banner title strip clear of baked-in branding (2a7562a)
- Drive editor selection colors from the theme token (147469e)
- Scroll outline jumps to the target heading (e326e2a)
- Fold decorative marks regardless of caret position (901733f)
- Keep the code-block caret line gray under activeLine (9ac4426)
- Paint the sidebar resizer chrome to close the white seam between sidebars (84a6210)
- Size panel tool buttons from one shared token (7e71334)
- Open rendered links through system browser (8bad56d)
- Accept finite bounded cache sizes (5579793)
- Clear stale scale metadata on lazy retry (81fe874)
- Ignore materializer queue after destroy (e287ebe)
- Guard stale runtime callbacks (0d450aa)
- Make capped search selection deterministic (36f33ed)
- Clean test warning paths in save conflict region and harness (f8f5eb3)
- Re-render math popup preview by comparing src in widget eq (4d17f77)
- Resolve math popup write-back range from live syntax tree, not stale widget offsets (5210478)
- Keep math popup focused after click (fe342a0)
- Unmount mermaid widget when the caret enters the block (1a83381)
- Click a rendered code block to edit at the clicked line (aaed560)
- Reveal link-family syntax only when the caret enters its span (2fd599f)
- Keep tables rendered when clicking their non-cell surface (28fd77d)
- Preserve empty table edge cells (c73dcb7)
- Preserve one-sided table outer pipes (4731ecf)
- Update only the edited table cell (e27048e)
- Skip synthetic table cells on tab (1013a03)
- Isolate table edit focus per editor (571d21b)
- Preserve table source during row and column edits (dfa7756)
- Map widget delete-row to the 0-based data-row index (84c52c7)
- Complete range-based table toolbar edits (c910198)
- Support short table delimiter markers (44d640d)
- Allow mouse caret placement in math popup (e3aa02c)
- Apply selected font to code surfaces (eb38316)
- Drop stale restored workspace folders and stop repeat-listing toast spam (1c88b39)
- Require an open-intent modifier click to navigate links (7abfd38)
- Keep blank lines in verbatim blocks full height (e8e438c)
- Render the editing code chrome as its own block line (84f829e)
- Make dark-mode caret and selection visible via theme tokens (7b73a0d)
- Keep blank lines visible in rendered code blocks (838676b)
- Allow safe release continuation (3550a47)
- Share release continuation preflight (0075a8c)
- Align release config with manual publishing (4d68d3c)
- Install Linux SVG rendering dependency (0d1bf9b)
- Detect actual runtime bundle type for update capability (6583eca)
- Harden stable promotion against injection and preserve history (d864dbd)
- Recheck update readiness at install and harden CI contracts (edcfdc6)
- Use Tauri MSI bundle name on Windows (b48d677)
- Gate macOS export helpers by platform (1e098fd)
- Harden release signing and warning gates (67c902b)
- Isolate updater probe key source (a1ec035)
- Match Linux AppImage updater artifacts (4da9cc2)
### CI

- Add engine/desktop/rust/link workflow (ff0b678)
- Compile and link the rust app on linux (556264d)
- Compile and link the rust app on windows (d5fbf35)
- Run jobs only for changed domains and merge rust/link to halve OS runners (4cbcb25)
- Build complete draft releases (c8e25f2)
- Pin Windows release runner (292e779)
- Publish signed updater candidates (8388903)
- Control stable update promotion (5f2456d)
### Chores

- Merge GitHub initial LICENSE into main (6e7bf3a)
- Track pnpm-lock.yaml for reproducible installs (862c7f5)
- Sync pnpm-lock.yaml after adding @types/node (49bc7eb)
- Gitignore .pi/ agent artifacts (aa2f66c)
- Run tsc --noEmit before vitest to catch type-only bugs vitest misses (0f3a7de)
- Commit Cargo.lock for protocol-asset feature (8a85b61)
- Drop unused Range import caught by desktop tsc (df7ce04)
- Add pnpm verify workspace gate (1a17ac3)
- Add build.sh and test.sh entry points (14045e6)
- Add opencode permission gate for dangerous commands (cb270ef)
- Remove unused wordCount helper (4f30d1a)
- Merge daily-writing-gaps into m2-block-widgets (74852b9)
- Sync Cargo.lock for log and zip plugins (e66606e)
- Sync Cargo.lock for updater plugin (02eb1b0)
- I18n minor polish (4973dcf)
- Forbid cpu busy loops in guard and agent rules (0f2c1ba)
- Make CONFIG_ENV_LOCK test-only to avoid dead-code warning (4a480f1)
- Change Vite dev port from 1420 to 9420 to avoid common conflicts (d6e9179)
- Ignore AI tool state dirs (.mimosa/ .zcode/) (c28ebe6)
- Adopt generated app icon set (master app-icon.png + all platform sizes) (be8552e)
- Tune vscode workspace theme colors (27d6a2c)
- Bump actions/upload-artifact from 4.6.2 to 7.0.1 (0d4daa6)
- Bump dorny/paths-filter from 3.0.4 to 4.0.3 (6fb82e2)
- Bump actions/checkout from 4.4.0 to 7.0.1 (13c07be)
- Bump softprops/action-gh-release from 2.6.2 to 3.0.2 (73a7734)
- Merge main into table editing reliability (9bbb58f)
- Restore trailing EOF newlines in updater files (57474f4)
- Prepare v0.0.1 release (137a4b9)
### Documentation

- Add oh-my-md design spec (Typora competitor) (70ee919)
- Fix spec filename date (7e0427e)
- M1 engine implementation plan (c723122)
- V0.1 (M1) manual QA checklist (7b3eb6f)
- Sync manual-qa with current implementation; clarify M1 table scope in spec (11e8d07)
- M2 block widgets implementation plan (0c4128a)
- M2 manual QA items + updated baselines (5edff85)
- Capture M2 incident lessons in known-gotchas; fix two outdated facts (a27fc98)
- Document safe list normalization workflow (3f7b325)
- Document conflict-safe guarded save (39ab0ec)
- Plan filetree layout performance (e9a5baf)
- Note stale rust target artifacts break the link (836da67)
- Add user settings and session restore design spec and plan (a74ddef)
- Complete settings and session restore implementation plan (d88e417)
- Record editor gap analysis and writing specs (0f7f70f)
- Add Apache-2.0 license and README (6815ddd)
- Domain guides, release spec and plans (fa8b36e)
- Add i18n dual-locale runtime-switch design spec (fad8e7a)
- Add i18n dual-locale implementation plan (0cb13a5)
- I18n manual QA and desktop AGENTS command entry (c09c759)
- Note i18n store ownership and engine host-option in AGENTS (82bebf1)
- I18n fixes implementation plan (bd5dd74)
- Record apple-account blocker and refresh stale status (81f9abb)
- Fill release instructions and changelog for release blockers round (7be37eb)
- Write perf and ai boundary specs and sync roadmap (5780a28)
- Plan release unblock and large-document performance (6689ec1)
- Release workflow docs and smoke checklist (451f8dd)
- Sync 13b status after updater secret upload (e48e421)
- Reconcile 13b status with delivered B4 (617948e)
- Perf smoke script, advisory CI bench, and numbers (9eeabec)
- Mark 05 large-doc performance plan complete (b263fe3)
- Spec 05a huge-doc typing diagnosis and design (677cfa9)
- 05a huge-doc typing implementation plan (6380d7a)
- Sync 05a manual qa and plan completion (5b1a9ce)
- Add cross-platform spec and implementation plan (47ab1ea)
- Document platform conventions and p0 regression checks (06577df)
- Add linux manual qa checklist (c9eeda0)
- Add windows manual qa checklist (4e1c301)
- Flag three os ci matrix as unobserved (f9c02cd)
- Add high-value polish implementation plan (4 features) (ffeaabe)
- Pin reveal rejection contract and multiline link fold caveat (d02da0a)
- Spec the toast notification system (ef4b606)
- Cover the conflict choose-another-path save toast trigger (0afe3e0)
- Add the 2026-08-19 industry self-assessment snapshot (33ef780)
- Add the system font picker implementation plan (eca340d)
- Cover the system font picker in QA notes and gotchas (b1d8032)
- Tidy the font gotcha cross-reference and trailing whitespace (219ec2a)
- Add the large-file live render and fast-switch implementation plan (ef5732a)
- Record the progressive-rendering invariants, readOnly trap, and bench/QA coverage of the perf wave (c3c7016)
- Rewrite README for open-source launch (EN + ZH) and add CONTRIBUTING.md (cf5c333)
- Update READMEs and CONTRIBUTING for cross-platform support (221d3ba)
- Update repo references from open-md to oh-my-md (d0c5601)
- Record selection-is-visual invariants, atomic Rule 3, and block-entry QA items (1ee3f65)
- Define optimization workstreams (e1ef787)
- Plan runtime optimization workstreams (a844495)
- Record optimization baseline (4a249c7)
- Preserve baseline evidence (7893209)
- Add rust baseline details (ba39829)
- Record editor status and folder search QA (e64ca8e)
- Record optimization results (a45e131)
- Refresh final optimization evidence (4cd6c04)
- Add math popup editor design and plan (3d2a770)
- Correct math popup write-back range clause in spec (af1096b)
- Record span-level reveal and click-to-edit interaction invariants (15cb8c4)
- Pin the tabler icon version and name the source-toggle button accurately (24807de)
- Document reliable table editing invariants (5fac9ab)
- Record table editing reliability plan (dab102f)
- Define editor interaction and layout reliability (2c1a128)
- Plan editor interaction and layout reliability (c8669df)
- Add editor interaction reliability QA (288a3db)
- Clean table reliability spec whitespace (4988f1f)
- Record the CM6 math popup contract, Mod-key gotcha, and QA steps (2e73690)
- Record the persistent code chrome and nested-language highlighting invariants (8a97bfd)
- Require concurrent sessions to work in dedicated worktrees (93936ec)
- Split known-gotchas into a one-line index plus domain files (5a1187c)
- Define oh-my-md release skill (17f8460)
- Add guarded release skill (94c9c73)
- Prepare v0.0.1 release guidance (da7a451)
- Record release readiness implementation plan (5062ace)
- Define signed automatic updates (d609fda)
- Settle automatic update platform rules (1917105)
- Plan stable automatic updates (83680f4)
- Document stable automatic updates (696dfc4)
### Features

- Monorepo scaffold + engine package skeleton (fcfd4ea)
- Lezer markdown language with GFM (footnotes deferred to custom extension) (0879bee)
- Decoration pipeline core + heading folding (824ae24)
- Fold bold/italic/strikethrough/inline-code/link syntax marks (338266a)
- List/task-checkbox/blockquote/horizontal-rule decorations (d46b85d)
- Live/source mode switch via compartment + Cmd-E toggle (7338e04)
- Tauri 2 + React shell mounting CM6 editor with live preview (96f7e8a)
- Read_file/write_file commands + dialog plugin (89bcbb9)
- Custom Footnotes Lezer extension + superscript/label-fold decorations (c88ccaa)
- List nesting/indent styles, fenced-code block styling, footnote continuation lines (dd4ce48)
- BlockWidget lifecycle base + pipeline subtree-skip/conflict-filter/atomic-ranges (e3139f1)
- TableWidget with align support + source edit toggle (2bb8e5e)
- CodeWidget with lazy-loaded shiki highlighting + source edit fallback (09559e0)
- Lezer math extension — $$ block + $ inline (0ddde62)
- KaTeX rendering for $$ block and $ inline math (lazy-loaded) (e92dbaa)
- MermaidWidget — lazy mermaid, 500ms debounce, strict security (7e65630)
- Write_image command (base64 decode + mkdir -p) (5a23319)
- Paste screenshot → write to assets/ → insert relative image link (540f2ae)
- ImageWidget with host-injected src resolver + asset protocol (9346b44)
- Keep ordered-list source in sync with preview numbers (0f501f0)
- Render nested quotes, entities, and gemoji in live preview (2afa521)
- Add the product shell so folders stay expandable from a File menu (9d6cb5e)
- Export PDF and images through native WKWebView (3f351e2)
- Track pending ordered-list normalization so rewrites stay reversible (743fe53)
- Keep ordered-list normalization revertible across parse-progress batches (e006e97)
- Project normalization state per tab so async work cannot cross documents (f2cb302)
- Let users review ordered-list normalization without a modal (78e8f07)
- Show pending list normalization for the tab it belongs to (680b171)
- Confirm automatic list normalization (ec53e9f)
- Read documents with content fingerprints (aa4cfbf)
- Classify document version conflicts (ed51018)
- Serialize saves per resolved path (ebdac05)
- Guard document saves with double version compare (340212d)
- Preserve permissions and user metadata on save (e5b2c91)
- Model per-tab save lifecycle and divergence (6aba2d2)
- Add typed document IPC contracts for guarded save (c8837fb)
- Add document save coordinator pure functions (9b661ea)
- Add read-only unified diff for conflict compare (6c2f4ba)
- Add accessible save conflict UI (8806224)
- Save documents through guarded versioned writes (dbb4ce5)
- Resolve save conflicts without silent overwrite (d21f35e)
- Arrange shell into sticky three-column layout (eaa4ebc)
- Redesign topbar to modern macOS single-row tab bar (5ab8e6c)
- Add sticky sidebar collapse toggle and independent search bar (00bb25d)
- Improve line wrapping, outline popover, and markdown table rendering (afe8234)
- Render full markdown inside table cells (818dc7f)
- Add settings and session state persistence commands (e5350ce)
- Add settings and session restore models and services (8cafcd6)
- Add settings and preferences modal component (471ee39)
- Integrate user preferences and workspace session restore in desktop app (327dead)
- Add visible Settings button in TopBar and native macOS app menu (c0b0908)
- Count CJK-aware document stats (ab43d55)
- Continue and indent lists from the keyboard (8d743a0)
- Add literal find and replace helpers (1b6783d)
- Add document find, spellcheck, and CJK status counts (78b4eb0)
- Resolve footnote and local markdown targets (e3a4900)
- Open local markdown links and jump footnotes (6d50869)
- Transform markdown table cells and axes (9d77e44)
- Edit live-preview tables in place (746002f)
- Insert images by drop and file picker (350c7d2)
- Add workspace create rename and delete commands (7a97fc7)
- Manage files from the sidebar menu (f2a105b)
- Export HTML with math code and diagrams (ee9ccd2)
- Wait for export render before PDF capture (b77d8d8)
- Single-source version with sync script and drift test (fa031a1)
- Generate CHANGELOG from conventional commits (3f646ff)
- Structured logging via tauri-plugin-log (46e46ca)
- Export redacted diagnostics bundle (937a78d)
- Update check wrapper via tauri-plugin-updater (ba9e0f3)
- Native menu with format/view/window and checkbox state (c8c440f)
- Desktop shell polish (folder search offsets, workspace ops, settings) (51a8283)
- Inject imageBrokenLabel via Facet for i18n (388026b)
- Add i18n external store with useSyncExternalStore (d29a2f0)
- Add locale field to UserSettings (6eb0cb6)
- Localize native menu and add set_menu_locale command (2558591)
- Wire initLocale/setLocale and setMenuLocale service (de8b738)
- I18n FindReplaceBar as migration pattern (8dfcfcb)
- I18n sidebar topbar status outline components (c46f976)
- I18n conflict and normalization banners (3927b46)
- I18n App outline prompts and save status (f08c8d5)
- I18n SettingsModal and add language picker (c2f6c92)
- Pass imageBrokenLabel into editorExtensions (80a03c4)
- I18n confirm dialogs export error and session label (e833069)
- Localize format view window find edit menu items (6416aab)
- Key-based conflict banner and action labels (360ec42)
- Key-based durability and normalization status (bd277a1)
- Localize user-facing error prefixes (961603b)
- Localize predefined edit and app menu items (0d8b404)
- Open markdown files launched from finder and open-with (cdbce33)
- Wire the updater plugin with startup and manual update checks (dd6f2db)
- Render code blocks with a matching dark theme (08ab9ed)
- Add regex and whole-word matching to find and replace (20d198f)
- Add quick open file picker with cmd+p (54223f0)
- Open markdown files dragged onto the window (c6b997b)
- Watch files natively and demote polling to a fallback (15ac126)
- Convert rich clipboard html to markdown on paste (e0883cc)
- Fold yaml front matter into an editable chip (4f798e7)
- Keep local version snapshots on every save (f297341)
- Surface export diagnostics in menu and palette (b97cc55)
- Add explicit setLivePreview engine API (7ebb584)
- Shared large-document threshold constants (c7d9f37)
- Safe mode for very large documents (aa68fdd)
- Block render budget for safe mode (864a5d2)
- Apply render budget in safe mode (c6d5f73)
- Add platform detection module for cross-platform support (07bab18)
- In-app menu for windows and linux parity with native menubar (89e866a)
- Add arrow key navigation to the app menu (3407770)
- Add Windows PowerShell scripts for cross-platform verify (d062a59)
- Replace the windows hamburger panel with a native-style in-app menubar (c99571d)
- Large document open performance (Spec 05b) (be2a573)
- Subscript/superscript inline syntax (45d0d6d)
- Add paste-as-plain-text command (5bca8da)
- Self-contained export HTML with base typography and custom CSS (be680c0)
- Warn when exporting PDF/PNG with remote images (fb9425b)
- Equal-width tabs so close stays under the pointer (4cd82ad)
- Toast notifications for errors and file operation feedback (b9c4366)
- Enumerate installed font families for the settings picker (2e8f74a)
- Expose the system font list service and family helpers (b383cac)
- Searchable system font picker in the settings panel (34b33d4)
- Seed live decorations progressively instead of full-document builds (af327fd)
- Drive pending live decoration build in idle slices (a691259)
- Bound safe-mode live decorations to the viewport window (05029f8)
- Open large and huge docs in live mode now that decoration builds are progressive (5455b17)
- Polish Windows installer branding with sidebar panel and zh copy (9d976ce)
- Typora-like code block chrome with hover toolbar and line numbers (b54d2a6)
- Complete a typed fence into a closed block on Enter (0dbb47e)
- Shrink non-caret blank lines to half height (e9b2fbe)
- Fold list mark in task list items (b9571e4)
- Highlight math widgets on hover (5c6b11d)
- Identity-stable math widget with in-place preview (d9ab4f8)
- Edit math blocks in a popup with live preview (4f01b8d)
- Vendor open-source svg icons and swap the pencil for a code glyph (09e7c31)
- Complete keyboard table editing flow (dd47451)
- Improve editor scrolling and readable width (d416ab9)
- Replace the math popup textarea with a stex-highlighted CodeMirror (c7ae1e6)
- Polish the code block chrome — spacing, hover copy, radius, thin scrollbar (1f7d32d)
- Keep code chrome mounted and styled while editing the block (607117c)
- Highlight code natively in the editing state via nested languages (d2e6bc7)
- Complete fences on Enter anywhere in the document (d168e95)
- Add real-browser E2E layout invariants (Playwright) (4ba470c)
- Replace updater with release download notice (a5dd330)
- Classify update restart blockers (20371e2)
- Gate update restart on safe session flush (a9c0f43)
- Restore signed Tauri updater integration (2471d61)
- Coordinate user-controlled application updates (e72c702)
- Add safe automatic update interaction (d37da96)
### Performance

- Keep file tree and outline off the keystroke path (7457541)
- Guard and dedupe file tree polling (4a952f2)
- Virtualize large file tree rows (5b082f0)
- Reveal opened files in the file tree (b11480c)
- Move folder scans off the main thread (4db1fc1)
- Remove specific agent authorized features for genera agent (e229a0e)
- Count stats in one pass and memoize status bar counts (20ae9f8)
- Await only async nodes and cache math in rich export (eeb064f)
- Keep full-document scans off the per-keystroke path (20e9832)
- Debounce recovery writes and dedupe unchanged content (52c7716)
- Pull doc content on materialize cadence instead of per keystroke (3b717da)
- Bound safe-mode ordered renumber scans to viewport and edit ranges (4809804)
- Cache per-tab outlines so tab switches skip the full syntax-tree walk (37dd3e8)
- Keep the post-save dirty check O(1) and gate the find count scan for over-scale docs (0cde191)
- Probe document versions stat-first so background polls skip unchanged 50MB reads (13debd9)
- Assemble streamed open chunks into Text so large opens skip the full-string split (7b14257)
- Add bounded engine cache (e4d338b)
- Bound code highlight cache (caf4927)
- Lazy load shiki highlighter (1f09442)
- Cache table widget equality keys (1e5e0c0)
- Cache table widget equality keys (d3f21b8)
- Benchmark fragmented live build ranges (1cb6e7e)
- Isolate editor status subscriptions (a2ccc06)
- Publish lightweight editor status (0de147e)
- Stop rerendering app on every edit (bf7b8fb)
- Avoid empty search rerenders (ba86177)
- Reserve workspace search slots atomically (1481b4c)
- Batch parallel workspace search hits (0422170)
- Measure workspace search throughput (940889d)
### Refactor

- Apply ponytail-review — drop unused highlight dep, dedupe foldLineMark, simplify markTo (8529a78)
- Stamp editor updates with tab and document identity so a late callback cannot write into another document (be832bf)
- Bind session path, baseline, and version (8d6a04d)
- Share shiki language loaders between widget and export (56dd3f7)
- Name parser char codes and single-source engine shortcuts (b5a8a12)
- Address 05a review nits (sync markers, comments, test hygiene) (9619145)
- Drop dead recovery flush api and dead re-export (306c882)
- Derive shortcut labels from bindings per platform (83d6d70)
- Isolate document materialization (c340596)
- Isolate workspace search state (f509413)
- Centralize document scale policy (2389476)
- Unify document scale evaluation (2815262)
- Single-source editor status equality (4200722)
- Isolate markdown file matching (640631b)
- Derive table editing data from lezer (057ffb8)
- Remove legacy table widget paths (bd589c8)
### Testing

- Verify GFM table parse (widget deferred to M2) (79c8587)
- Fixture snapshot regression harness for core markdown structures (2938eed)
- Cargo tests for read_file/write_file (roundtrip + missing-file error) (e2b3e5f)
- Cover width-changing ordered-list markers so reject cannot half-revert (d1a6ee7)
- Isolate the two-batch merge case so it counts what its name claims (5808f64)
- Cover the legacy editor callback and make the ordered-list test double fail loudly instead of diverging from the engine (c04c545)
- Cover stale normalization save identity gaps (c25e990)
- Advisory large-document benchmarks (74d845b)
- Steady-state bench caliber and full-tree guard (263d9ff)
- Hover the outline toggle button in the preview popover test (8499de1)
- Hold the env lock in recovery_roundtrip to stop parallel races (c353540)
- Pin the empty-visibleRanges cursor fallback instead of the happy path (d8e1ca2)
- Bench the live-toggle cliff, windowed typing, and live open paths (c590de2)
- Pin docTexts stash chains, PATHOLOGICAL state parity, and fix review-ledger comments (d9a38dc)
- Close engine final review findings (89e1d60)
- Guard editor status identities (3538d40)
- Harden editor interaction reliability coverage (848f2f9)
- Remove unrelated parsing cost from chunk slicing (d72b648)
- Pin the README credits paragraph as a link-reveal regression fixture (4696b9a)
- Allow future synced release versions (fb817ca)
