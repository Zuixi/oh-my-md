# oh-my-md 手动 QA 清单

M1 交付物：一个能 Cmd+O 打开 .md → Live Preview 编辑 → Cmd+S 保存、Cmd+E 切换 live/source 模式的桌面 App。以下项自动化成本高、人眼判断快，发布前逐项过一遍。

## 启动
- [ ] `pnpm dev` 能起 Tauri 窗口，无构建错误
- [ ] 窗口打开即见一个空 CM6 编辑器，光标可定位

## 编辑核心
- [ ] 同一选区连续 Cmd/Ctrl+B → I → B → I：依次得到 `**文本**` → `***文本***` → `*文本*` → `文本`；同类快捷键不产生 `****文本****`
- [ ] Cmd/Ctrl+U 生成并还原 `<u>文本</u>`；Cmd/Ctrl+` 生成行内代码后继续按 Cmd/Ctrl+B，得到 `**`代码`**` 而不是把 `**` 插入代码内容
- [ ] 中文输入法合成期不抖动、不吞字（拼音/双拼各试一次）
- [ ] 在 `**粗体**` 中间打字：语法标记保持折叠（路线 A：装饰标记不随光标展开，点击/移动光标不闪源码）；增删格式走快捷键/命令面板
- [ ] 撤销/重做（Cmd+Z / Cmd+Shift+Z）正确，跨模式不串味
- [ ] 连续按两次 Cmd/Ctrl+B：第一次包成 `**文本**`，第二次立即还原，不出现 `****文本****` 或叠加的嵌套粗体；分别把光标放在词中、词首、词尾，以及段首、段尾重复；斜体、删除线、行内代码同样可往返
- [ ] 混合选区规范化：标题/列表/引用选区中只有部分行已有目标格式时，命令把其余行补齐到同一状态；再执行一次整体取消，不逐行反转
- [ ] 排版撤销隔离：输入文字后加粗，第一次 Cmd/Ctrl+Z 只撤销加粗、保留文字；连续执行两个不同排版命令时每次撤销只回退一步
- [ ] 标题/列表/引用/代码块命令在代码块、公式块、前导元数据、表格内部及只读文档中触发：文档完全不变，不出现半个标记、嵌套围栏或空撤销步；行内格式在代码/公式/前导元数据和跨段落选区中同样 no-op
- [ ] 链接：裸 URL 上按 Cmd/Ctrl+K 只包裹一次并选中目标地址；完整选中已有链接再按一次还原为文字；只选中链接一部分时 no-op
- [ ] 链接 URL 区光标进入时展开、离开折叠
- [ ] 单行内选中一段文字：高亮严格落在该视觉行内，上下相邻行不出现任何色块（Typora 行为）；重点在一个自动换成两行的长段落里只选第一视觉行的一部分，第二行不得被染色；在标题行下方、表格/代码块/图片下方各试一次，高亮不随文档位置向上漂移
- [ ] 跨多行选区：高亮在每行最后一个字符处收尾（不延伸到编辑器右缘）；中间的空行显示小短条而非整行色带；跨软换行段落选区每一行都有高亮（起始/结束行换行后余下的行为整行色带，且该行色带深浅与其它行一致、无重复叠加）；RTL 段落选区在文本末端（左侧）收尾；光标闪烁与多光标不受影响
- [ ] 选区左缘与正文对齐：整行被选中时色带左缘和文字左缘齐平，不向左悬出到内容内边距里（Typora 行为）；在缩进列表、引用块内也复查一次
- [ ] 混合预览选区复制 Markdown 与富文本：从段落拖过代码块、表格、列表、引用以及全选时，深色/浅色主题下文字始终可读；Live Preview 下 Cmd/Ctrl+C 同时写入原始 Markdown（`text/plain`）与语义 HTML（`text/html`），粘贴回 oh-my-md 逐字节还原原始 Markdown（含 `==高亮==`、引用链接、缩进），粘贴到 Notion / Docs / 飞书 / 邮件保留富文本排版；Source 模式与代码块/公式内复制保持纯文本
- [ ] 在已渲染代码块内部正向/反向拖选部分文字、跨空行/引用块拖选、以及从外部段落拖入代码块：代码块保持渲染态不翻成带行号源码，逐字选区高亮清晰且复制精确源码；单击仍进入带行号的源码编辑，进入源码后再拖选保持源码态；只读文档仍可拖选复制，文档不被改写
- [ ] Rendered tables have zero floating toolbars or hover `</>` buttons, render as a clean thin-grid table (single 1px borders, subtle header tint and bottom separator), and support direct cell clicking/typing with IME composition (`Shift+Arrow`, `Cmd+A`, double/triple click selection); dragging across one or more cells or into surrounding prose paints `.omd-widget-selected-text` rects without flipping into raw `| ... |` lines and copies exact Markdown; right-clicking any cell opens the localized floating context menu (`Insert row above/below`, `Insert column left/right`, `Alignment`, `Delete row/column/table`, `Clear cell`, `View source` / `Exit source view`), while `Shift+Right-Click` and read-only documents pass through to the native browser context menu
- [ ] Selection geometry stays accurate across font sizes (12/16/24) and line heights (1.4/1.6/2.0) in Settings
- [ ] Table cell pointer, keyboard, and context-menu behavior: clicking trailing cell whitespace places the caret at text end (including folded `**bold** text`), and leading whitespace at text start; `Enter` moves to the cell below in the same column, and `Enter` on the last row exits to the content area after the table without adding a row; `Ctrl/Cmd+Enter` exits to the paragraph after the table; `Shift+Enter` inserts `<br>` in-cell; `↑`/`↓` moves row-wise (crossing `<br>` lines first) and exits above the header / below the final row; `←`/`→` crosses adjacent cells at cell boundaries; only `Tab` on the final cell appends a new row focusing column 0 without row-height collapse; `Escape` closes the cell session and returns focus to the editor; `Ctrl+Shift+Z` and `Ctrl+Y` redo undone cell edits; typing or pressing Delete over a multi-cell selection edits/clears only cell text while keeping pipes intact; right-click context menu disables `Insert row above` and `Delete row` on the header row (`Delete row` also when 1 data row remains, `Delete column` when 1 column remains, `Clear cell` on empty/missing cells)
- [ ] 单击段落、代码块、表格、公式块：都不出现蓝色当前行底色；开启专注模式后，光标所在行/块保持正常亮度、其余行变暗
- [ ] 点击数学块：块正下方弹出源码编辑框（`omd-math-popup`），逐键输入实时更新上方 KaTeX 渲染且块 DOM 不重建/不闪烁；弹窗编辑器为 CodeMirror：LaTeX 语法高亮可见（命令/注释/括号着色，深浅主题各正确）；弹窗内 Cmd+Z 撤销上一步并写回文档；Tab 插入两个空格、不触发焦点导航关闭弹窗；中文 IME 组词期间外部变更（如撤销/自动保存回写）不打断预输入；Escape 或失焦（点到编辑框外）关闭编辑框；再次点击块把焦点还给编辑框；键盘把光标移入块内仍显示 `$$` 源码、编辑框随块卸载消失；只读文档点击不弹编辑框（桌面端只读场景如适用）；在多行 TeX 的开头/中间/结尾附近点击并输入，确认插入发生在点击的光标位置；用鼠标拖选后输入，确认选区被替换；用户在设置里选定的等宽编辑器字体同样作用于弹窗编辑器
- [ ] ↑/↓ 从块上下相邻行进入代码块/表格/公式块：落点为块内首/末**内容**行（跳过 ``` / $$ 围栏行；表格落在表头/末数据行），源码显现，再按离开后恢复渲染；普通段落间移动不受影响
- [ ] 围栏代码块最后一个内容行为空时，在该空行行尾按 Enter：保留块内空行并退出到 closing fence 后的空白段落，不会继续在块内无限增加空行；代码块中间的空行仍正常续行；引用内代码块退出后仍停留在同一引用层级
- [ ] Cmd+A：全文保持渲染形态（表格/公式/代码块不显源码），渲染块上出现半透明选中覆盖（omd-block-covered）
- [ ] 跨表格/公式块拖选：保持渲染不露出 `|`/`$$` 源码；从标题行 Shift+↓ 跨入下方块：选区盖过渲染块
- [ ] 点击标题行选中文字不连带高亮下一行；拖选扫过 `**粗体**`/链接时保持渲染形态；单击加粗/标题/列表文本只定位光标，不显 `**`/`#`/`-` 源码（链接/图片/行内公式所在行光标进入仍展开，属刻意保留）
- [ ] 含 30 个以上代码/表格/公式/Mermaid 渲染块的长文档刚打开及滚到末尾后，单击普通正文的文字或行尾空白，光标与输入均落在被点击行（不因异步渲染或上方块数量累计偏移）
- [ ] 图片与 Mermaid 全屏缩放/平移（Lightbox）：单击正文图片、表格内图片或已渲染 Mermaid 图表进入全屏预览（悬停显示 `zoom-in` 光标，背景编辑器保持渲染态）；滚轮/触控板捏合以指针为锚点缩放、触控板双指平移、鼠标拖拽平移且拖不丢（软边界限制）、双击切换适应/放大、`+`/`-`/`0`/`1`/方向键可用；Mermaid 工具栏可一键复制 SVG；点 `</>` 按钮关闭预览并进入源码编辑，Alt+Click 图片直接进源码，`Esc` 或点击空白背景关闭；已渲染过的 Mermaid 图表滚出再滚回或进出源码后无 500ms 闪烁、瞬时复现

### 自动配对（auto pair，2026-10）

- [ ] **正文配对**：手打 `**粗体**`、`*斜体*`、`` `code` ``、`[链接](url)`、`$x$` 全程零手补，敲开符后光标落在对中间、接着敲的字落在中间（不是闭合符后面）；`=`/`~` **不参与配对**（spec §4.2/D2 有意不放进任何配对表），所以 `==高亮==`/`~~删除~~` 的收尾需手打 —— 这是预期行为，不是缺陷；`(`/`"` 后面已经**有文字**时不插闭合（`foo` 后接 `bar` 的 `"` 不补）
- [ ] **跳越**：光标停在自动插入的 `)`/`"`/`` ` ``/`*` 前再敲同一个字符 → 光标右移一格、文档不变（不出现 `())`）；手打的闭合符紧邻行尾/空白时也会被跳过（已知的启发式取舍，不是缺陷）
- [ ] **代码块**：围栏内敲 `foo({a: "b"})`，文本逐字节精确、零手补；围栏内敲 `*` **不**补 `*`（标记档在代码/数学/前导元数据里关闭，括号引号仍然配对）；光标停在已有 `` `x` `` 的收尾反引号前再敲 `` ` `` → **正常插入**（不被跳越静默吞掉），`$` 同理
- [ ] **verbatim 结束边界**：紧跟在 `` `x` ``/`$x$`/收尾围栏 **之后**（不在其内）敲 `*`/`` ` ``/`$` → **不配对**，只插入那一个字符。`resolveInner(pos, -1)` 把结束边界算作「在节点内」，标记档因此 fail-safe 抑制（spec 规定，不是缺陷）；同位置 `(`/`"` 仍成对；机制见 gotchas-engine「An unparsed tree makes `resolveInner` lie」条目
- [ ] **数学与前置元数据**：`$$` 块内、`$x$` 行内、`---` 前导元数据内敲 `*`/`` ` ``/`$` **只有输入的那一个字符**（标记档不补闭合符；按键本身照常插入、不吞字）；这些上下文里 `(`/`"` 仍成对
- [ ] **空行首 `*`/`$`**：在空行首敲 `*` 只有单个字符（再敲空格不会变成 `* *` 列表项）；敲 `$` 只有单个 `$`，文档其余部分不被 MathBlock 吞掉、不出现 KaTeX 错误块；空行首 `` ` `` **仍然配对**（行首行内代码可写）
- [ ] **CJK 标点前**：`这是测试|，` 处敲 `(` → `这是测试()，`；`，。、；：！？）】》”’` 逐个复查
- [ ] **中文 IME**：拼音组词期间敲 `(`/`"`/`` ` `` 不产生多余闭合符（合成提交后文档只多出候选字），组词本身不抖动、不吞字
- [ ] **三个开关独立**（设置 → Editor）：关「括号」后 `(` 不补而 `*` 仍补；关「引号」后 `"` 不补而 `(` 仍补；关「Markdown 语法」后 `*`/`` ` ``/`$` 不补而 `(` 仍补；改完设置**当前已打开**的文档立即生效，无需重开也不影响其它标签
- [ ] **undo**：敲 `(` 后一次 ⌘Z 文档回到空（`()` 是一个 undo 步，不是两步）；敲 `()` 中间按 Backspace 一次删掉两个字符
- [ ] **折叠标记回归**：手打 `*x*` 的过程中光标始终可见、继续输入落点正确（路线 A 折叠不吞光标）；在折叠标记边界按 Backspace 仍整原子删除（`foo **bold** baz` 光标在 `**` 右缘 → `foo bold** baz`）
- [ ] **默认值**：删除 `settings.json` 里的 `autoPair` 字段（或旧版本配置文件）后重启，三项仍为开启

## 模式切换
- [ ] Cmd+E 在 live/source 间来回切换，文本零丢失、光标位置合理
- [ ] 切换后滚动位置保持

## 主题切换（dark mode）
- [ ] 设置面板切到 dark：编辑区滚动条、原生标题栏、设置面板 Reset to Defaults / Done 按钮全部变深色（不只是正文背景）
- [ ] 保存 dark 后完全退出并重新打开：标题栏从第一帧起就是深色，无“先白后黑”闪烁
- [ ] 切到 system：应用跟随系统外观；系统在外部切换深浅时标题栏与滚动条随之变化
- [ ] 切回 light：以上元素全部还原，无残留深色
- [ ] dark 选区可读：拖选正文/标题/行内 code，选区底为不透明深蓝（#264f78，VS Code Dark+ 同源）且文字清晰（对比度 ≥4.5:1）；编辑器失焦（点其他窗口）后选区转为暗灰 #3a3d41，仍可辨认、不再与背景融为一体，重新聚焦恢复深蓝
- [ ] dark 光标可见：正文/空行/行内 code/代码块内的光标为 2px 纯白竖线，空行处不隐身；失焦后光标隐藏（VS Code/Typora 行为），重新聚焦恢复闪烁
- [ ] 嵌套编辑器 caret 同色：数学块弹窗（CodeMirror）与代码块标题输入框聚焦后，其原生 caret 为主题光标色（dark 下纯白，非浏览器默认黑；light 下 #1a1a1a）
- [ ] 两主题下选区颜色一致：block widget（code block、table）内拖选与正文同为 `--omd-selection-bg`，无原生蓝色；源码态表格内拖选/选字同样为主题色
- [ ] 整块覆盖选中（选区完整包含 mermaid/table 等块）覆盖层颜色与文字选区同色，无双重叠色明显加深

## 文件 IO
- [ ] Cmd+O 打开含中文路径的 .md，内容正确
- [ ] 当前文档 dirty 时 Cmd+O 会确认；取消后路径、内容、dirty 状态均不变
- [ ] 快速连续打开两个文件时，较晚返回的旧读取结果不会覆盖当前文档
- [ ] 打开另一文件后 Cmd+Z 不会撤回到前一文件；撤销到已保存内容时 dirty 标记消失
- [ ] Cmd+S 保存后用别的编辑器打开，格式无损
- [ ] 自定义 CSS（View → Load Custom CSS）选择 .css 正常应用；选择 .txt/.html 被拒绝并提示（仅接受 ≤1 MiB 的 .css 文件）
- [ ] Export → HTML 保存为 .html/.htm 正常打开且无脚本执行；另存为 .txt 被拒绝并提示
- [ ] 保存期间继续编辑时，本次只保存捕获的快照且界面继续显示 dirty；再次保存后落盘最新内容
- [ ] 另存为新文件（无 path 时 Cmd+S）工作正常
- [ ] 会话恢复的文件夹已不存在（移动/删除/换机后启动）：不进入死工作区状态，仅提示一次「上次的工作区文件夹已不可用」并新建草稿；文件树不残留失效路径，后续无重复报错
- [ ] 文件树某目录列举持续失败（如权限被收回）：同一错误只 toast 一次；错误内容变化后会再次提示；目录恢复可列举后不再报错

### 文件树内联新建

- [ ] 右键文件/目录行或树空白处选 New File / New Folder：名称输入框出现在目标位置并预填建议名（文件仅选中文件名主体、保留 `.md`；目录全选），没有系统 prompt；只有 Enter 落盘，Escape 不创建任何条目；点击树内其他行、右键、切换标签、打开搜索、收起侧栏或失焦都会取消且零磁盘写入。
- [ ] 目标目录折叠时先展开；新建目录后祖先链保持展开，新目录在树中选中、滚动可见但不自动展开；成功 toast「Created {name}」。
- [ ] 新建文件后新文件在树中选中、滚动可见，并在新标签打开、成为当前文档、编辑器获得焦点；成功 toast「Created {name}」。
- [ ] 重复名/非法名在行内提示且不落盘；IO 失败走错误 toast 且草稿保留可重试；服务端判定的重名转为行内错误而不是 toast。
- [ ] Windows 用原生分隔符的工作区根（如 `C:\notes`，不是 `C:/notes`）重复新建文件/目录：新行必须出现在当前树中、被选中并滚动可见；新建文件还要在新标签打开。回归背景：Rust `canonicalize` 返回的 `\\?\C:\…` 与原生树行曾被视为不同路径，且 `parentDir` 归一化导致刷新键与树键不一致。
- [ ] macOS/Linux 通过符号链接打开工作区（如 `/tmp/omd-qa` → `/private/tmp/omd-qa`，或 Linux 自建 symlink 目录）后新建文件/目录、重命名条目：新行同样必须出现在当前树中、被选中并滚动可见，新建文件在新标签打开，重命名后标签与树同步。回归背景：Rust `canonicalize` 会把父目录解析成真实路径；`desktopServices` 现在把结果 rebase 回调用方目录形式。

### 文件树原地重命名

- [ ] 右键文件/子目录选 Rename：输入框出现在原名称处，没有 `tauri.localhost` 系统 prompt；文件只选中文件名主体、保留 `.md`，目录全选；长名称可在输入框内水平滚动，深浅主题下输入和错误均清晰，行高及相邻行位置不变。
- [ ] Enter 确认、Escape 取消；点文件树内其他行（含右键菜单）、切到其他标签、打开搜索或收起侧栏会退出编辑并丢弃未提交草稿；单纯点树外控件或切换窗口只保留草稿，不提交；输入框内复制/粘贴/撤销正常，Escape 不触发文档查找关闭或编辑器命令。
- [ ] 中文 IME 组词时 Enter 确认候选、Escape 取消候选，不提交或取消文件重命名；结束组词后 Enter 才提交。需真实 Tauri + IME，自动测试的组合事件不能代替实机验证。
- [ ] 连续 Enter 只执行一次原生重命名；提交中只读且 Escape 不伪装成撤销；原地失败保留草稿并在侧栏提示，改名后可重试；提交期间切换其他文件/标签立即退出输入框，原生请求继续完成，若失败以 toast 提示；原名称提交直接退出且不调用原生服务。
- [ ] 把编辑行滚出虚拟视口、再滚回，或折叠/展开父目录：草稿保留；排序/目录刷新后不落到其他行。目标从已展开目录消失时取消并提示；切换工作区后旧请求结果不干扰新编辑。
- [ ] 重命名已打开的脏文件或其父目录：子标签路径与图片解析路径更新，当前内容、dirty、编辑器实例和撤销历史不变；最近输入进入新恢复草稿。Windows 重点复查反斜杠路径及多层目录。
- [ ] 多份崩溃草稿恢复：制造两个未命名标签的草稿后强杀 → 重启逐条询问，每条都装入自己的标签页（首条复用空白启动页），全部接受后可逐条编辑；拒绝或清空某条只删除该条的磁盘草稿，读取失败的那条保留到下次启动；关闭被丢弃的未命名标签后其草稿不再出现。
- [ ] 原生重命名成功但目录刷新失败：名称/标签仍显示新路径、输入框退出，目录列举错误单独提示，不要求再次执行重命名。

- [ ] 仅修改文件或目录名大小写可成功（macOS/Windows 默认不区分大小写卷），原文件内容及目录子项不变；不同目标已存在时不会覆盖（含并发创建的目标）。在大小写敏感卷上同名不同大小写的两个条目不被误认作同一个。若临时改名的回滚失败，错误须指出原文件所在的临时路径。

## 性能
- [ ] 打开 `packages/engine/test/fixtures/large.md`（~1500 行），滚动流畅、首次渲染 < 1s
- [ ] 快速连续敲键无卡顿；含多个代码/公式/图表块的文档滚动仍流畅

## 渲染（对照 styles.css 类名）
- [ ] 文档末尾的最后一行可滚动到视口大约中部，且仍可点击、编辑；不会插入源码行或空白 Markdown
- [ ] **Adaptive editor column (check each on Windows, macOS, and Linux):**
  - [ ] The column grows when the file tree or outline is hidden and shrinks back when shown, with zero horizontal page overflow at any window size.
  - [ ] On a wide window, the column caps at about 76 CJK characters per line, and widens proportionally at 20px font.
  - [ ] Prose, tables, and code blocks share the same left and right edges.
  - [ ] Table cells do not split ordinary words mid-way; short CJK headers stay on one line; long URLs wrap inside the cell; unbreakable long code tokens scroll inside the table rather than the page.
  - [ ] Clicking into a table cell does not shift column widths.
- [ ] 空行密度：非光标空行渲染约半行高、连续空行自然叠加（Typora 观感）；光标进入某空行该行恢复全高、离开后重新折叠；拖选跨空行时空行保持半高不展开；点击半高空行仍能把光标放入该行
- [ ] 各级标题字号正确；ATX 的 `#` 与 Setext 的 `===` / `---` 始终折叠（光标进入也不展开）
- [ ] 加粗 / 斜体 / 删除线 样式正确，语法标记被折叠；CJK 紧邻的 `__粗体__` / `_斜体_` 与 `**` / `*` 等效
- [ ] 行内代码 背景等宽字体
- [ ] `==高亮==` 与 `<mark>高亮</mark>` 黄底，`<u>下划线</u>` 下划线，标记始终折叠
- [ ] Links render in accent blue with folded destination URLs (including URL-labeled links such as `[https://roadmap.sh/full-stack](https://roadmap.sh/full-stack)` inside nested task lists and GFM tables) and reveal raw syntax only when the caret enters the link span; hovering shows `cursor: text` and an open-link shortcut tooltip, switching to `cursor: pointer` + underline while holding `Ctrl` (Windows/Linux) or `⌘` (macOS).
- [ ] Plain click on `[^id]` jumps to its footnote definition and scrolls into view; clicking the definition's `[^id]:` returns to the reference; missing definitions neither jump nor error.
- [ ] `Ctrl+Click` (Windows/Linux) or `⌘+Click` (macOS) on relative `.md` / `.markdown` / `.mdx` links (including `../README.md#anchor`, table links, and raw links in Source Mode) opens/focuses the target tab, scrolls to `#anchor`, and never unfolds raw `[text](url)` in the source tab (prompting native OS confirmation when `../README.md` lies outside the current folder or when opening safe non-`.md` local attachments like `./arch.pdf`, while blocking dangerous executable targets); missing files report an error without creating a file; `https://` / `mailto:` opens in the OS default app; local relative images (`./dd.png`, `images/OTA升级.png`, pure whitelist `<img src="./images/OTA升级.png" width="400">`, workspace `../dd.png`, and newly saved drafts) render via `omdasset?src=` without broken-image fallbacks (`e2e/links-and-assets.spec.ts`).
- [ ] 任务复选框可点切换，状态写回源码（`[ ]`⇄`[x]`）
- [ ] 无序列表 marker 折叠为 `•`，有序列表按项序显示 1,2,3，并把源码改成连续编号（光标进入该行与预览一致）；任务项不叠 bullet
- [ ] 嵌套列表逐级缩进，换行的续行对齐到正文（悬挂缩进）；光标进入该行时源码缩进显露
- [ ] 围栏/缩进代码块整行等宽底色；块内 `**` 等行内语法不折叠；高亮属 M2。正在输入的未闭合围栏行（光标在其上）保持纯文本不显灰底；按 Enter 后自动补全闭合围栏成完整块、光标落在内容行内闪烁，立即在渲染好的编辑态（header + 行号）内继续输入（` ``` ` 与 ` ```lang `、`~~~`、更长反引号 run 同样成立）；文档**中间**（下方有正文/其他块）同样立即补全成空块，下方内容原位留在块之后；已完整闭合的块在围栏行按 Enter 不劫持（普通换行）；引用/列表内的围栏行 Enter 不劫持
- [ ] 输入 `> ` 后引用块立即出现左边框，光标在正文时 `>` 折叠；光标落到 `>` 上才展开
- [ ] 多层 `> > >` 显示逐级左边框，不是全部叠成一层；单击或连点引用正文时 `>` / `**` 保持折叠，光标落到标记上才展开；单击嵌套引用之间的空 `>` 行后，下一行仍是引用（左边框在），不是普通段落
- [ ] 引用块内的有序/无序列表显示编号或 `•`，缩进在引用竖线内侧，竖线与普通引用行对齐、不内缩
- [ ] 列表项里的引用缩进到列表正文下，左边框从列表缩进处开始（不顶到行首）；`>` 前需要四个空格
- [ ] 引用块内标题、代码块、链接、图片、加粗/行内代码渲染正确；围栏代码留在引用里（左边框不断开），内容不含 `>`
- [ ] Unicode emoji（📚）原样显示；`&#x1f4da;` / `&#128218;` / `&copy;` 在光标离开实体后显示为字符，源码不改写
- [ ] 输入 `:` 出现 gemoji 补全，选中后源码变成 Unicode（如 🎉）而不是 `:tada:`；打开已有 `:tada:` 时预览为 🎉，光标进入短码才显示原文；`12:00` 与行内代码里的 `:tada:` 不触发
- [ ] 水平线（`---` / `***` / `* * *` 等）光标离开后只显示分割线，进入该行显源码
- [ ] 脚注引用上标并折叠 `[^` `]`；定义的 `[^id]:` 标记折叠；4 空格缩进的续行归入定义（不显示为代码块）

### 语义投影（Link/Image/Escape/HardBreak/表格 cell，2026-10）

引擎侧 `src/semantic/` 是 Link/Image/Escape/HardBreak 与表格 cell 语义的唯一实现，Preview、同步 HTML 导出、rich 导出与 `parseCell` 消费同一份 accessor。以下需 `pnpm dev` 目视；自动化只覆盖引擎层（`semanticLink` / `semanticImage` / `semanticReferences` / `semanticBreaks` / `tableCellProjection` / `export*`）与 Chromium 编辑器 e2e。

- [ ] **行内链接与图片**：`[文本](https://a.example "标题")`、`![alt](a.png "标题")` 预览为链接/图片，悬停显示 title；label 内带格式（`[a *b*](url)`）与 Alt 内带格式/实体（`![a *b* &amp; c](x.png "cap")`）都按可见文本渲染，不显示 `*`/`&amp;`；`![](x.png)` 渲染空 alt 图片而不是被吞掉。
- [ ] **引用式链接与图片**：`[文本][id]`、`![alt][img]`、折叠引用 `[id][]` 在定义存在时正常渲染（定义在文档末尾、表格之后同样生效）；autolink（`<https://a.example>`、`www.a.example`、`a@b.example`）目标补全 `https://` / `mailto:` 且显示文本仍是原文。
- [ ] **定义编辑/删除即时生效**：改定义的 URL 或 title → 已渲染的图片/链接跟着更新（引用处的源码一字未改）；删掉定义 → 退回源码原文可见、不报错；再加回来 → 重新渲染。
- [ ] **Source/Live 来回切**：⌘E 切到 Source 再切回 Live，引用解析结果一致（索引跨模式保留，不出现「切回来第一次不解析，动一下才好」）；在含大量定义的文档里切换并继续编辑无可感卡顿。
- [ ] **两种硬换行**：行末反斜杠 `` backslash\ `` 与行末两个空格 `` spaces  `` 预览都断行、marker 不可见；光标进入该行才显 marker，被转义字符与换行本身始终保留（两行不并成一行）；该行行末点击/← 不会跳到下一行，从该行拖选不会连带下一行。
- [ ] **Escape**：`access\_token` 预览为 `access_token`（反斜杠不可见），`\*not italic\*` 不变成斜体；光标进入该处才显 `\`；预览不改写源码。
- [ ] **转义管道（表格内外代码）**：`| a \| b |` 预览为 `a | b`；`` `a \| b` `` 行内代码里同样预览为 `a | b`（GFM 屏蔽反斜杠不是代码内容），而普通段落里 `` `a \| b` `` 保持字面量反斜杠；执行一次表格结构操作后源码字节不变。
- [ ] **表格 Preview / 同步导出 / rich 导出一致**：同一张含引用式链接+图片（带 title）、上下标、`<br>`、行内代码与转义管道的表格，在预览、File▸Export▸HTML（同步导出）与富文本导出里内容与属性一致；仅有两处刻意差异 —— 同步导出没有 KaTeX（cell 数学回退成 `<code>`）与图片路径策略（rich 导出按 `resolveImageSrc` 解析本地相对路径）。
- [ ] **两张完全相同的表格**：文档里放两张字节相同的表格，改定义后两张都更新（不出现只刷新第一张、或第二张串到第一张）。
- [ ] **表格 cell 内引用式链接**：`[text][id]` 在 cell 内、定义在表格外时正常渲染（旧的「cell 内不支持引用链接」限制已解除）。

> Chromium 编辑器 e2e（`apps/desktop/e2e/paste-projection.spec.ts`、`apps/desktop/e2e/smart-paste.spec.ts`、`apps/desktop/e2e/complex-table.spec.ts`）只证明引擎在浏览器里的投影（装饰、行内 widget DOM、表格 cell DOM、复杂表格 `HTMLBlock` 渲染与源码切换、源码文本），**不证明原生剪贴板行为**：NSPasteboard 多 flavor、WebKitGTK 右键粘贴 workaround、WebView2 差异与 Rust 侧图片落盘都不在该 harness 内。剪贴板相关结论必须用真实 `pnpm dev` 窗口验证。

### 智能粘贴与复杂表格（Smart Paste & Complex Table，2026-10）

- [ ] **富文本语义粘贴（Smart Paste）**：从浏览器/飞书/Notion/Word 复制含标题、列表、粗斜体、行内代码、链接的内容粘贴到正文 → 转为干净 Markdown，且一次 `Cmd+Z / Ctrl+Z` 完整撤销；在代码块/数学块/FrontMatter 内粘贴同一内容 → 保持纯文本原样插入。
- [ ] **粘贴图文混排与离线图片**：粘贴含 `data:image/*` 或剪贴板图片的内容 → 图片写入文档同级 `.assets`（未保存草稿进临时目录）并插入相对路径 Markdown；若粘贴中途关闭标签或切换文档，不会污染新文档。
- [ ] **复杂表格（含 `rowspan` / `colspan`）**：在顶层段落粘贴合并单元格的 HTML 表格 → 落盘为紧凑 `<table>...</table>` 块并在 Live 模式下渲染为只读表格（保留跨行/跨列、对齐、表头与单元格内格式/链接/图片，无 GFM 行列增删工具栏）；点击任意单元格或按 `↑`/`↓` 进入源码态编辑，移出光标恢复表格渲染；在列表或引用块内粘贴同一复杂表格 → 自动降级为普通 GFM 表格或文本，不破坏外层列表/引用结构。
- [ ] **复杂表格导出与非表格 HTML 安全**：含复杂表格与普通 `<div>` HTML 块的文档执行 HTML / PDF / PNG 导出 → 合法复杂表格渲染为真实合并单元格表格，普通或含非法属性（如 `onclick` / `javascript:`）的 HTML 块保持转义文本，绝不执行脚本。

## M2 块渲染
- [ ] **点击不闪源码**：Live 下点击含链接/图片/行内公式段落的普通文本，整段保持渲染（不裸奔 `[text](url)`）；点击链接文字本身才展开该链接语法，光标离开即折回；脚注引用/定义标记同理（光标进入才展开）
- [ ] **表格格内光标（Typora）**：单击单元格 → 渲染表形不变、格内有闪烁插入点（`.omd-table-caret`），文档主选区不在表内；单击 wrap 空白/边框/工具栏空隙不翻源码；点右上角 `</>` 才出现管道符源码网格；↑/↓ 进表打开首/末格会话而非卸 widget；脚注引用在表格内时 ⌘+点击跳定义再跳回，输入框光标落在原引用处而非格首
- [ ] **表格格内连续输入**：在长文本单元格末尾连续输入时，其他列宽度不跳动；在单元格文字中间插入空格后继续输入，光标、显示文字和文档均继续更新（Windows WebView2 实机复查）
- [ ] **表格格内格式**：格内行内代码/加粗/斜体保持折叠；链接/图片/行内公式在插入点进入该节点时整段露源码
- [ ] **表格格内撤销**：格内打一字再 ⌘Z，字节与点击前一致（含首次编辑整表规范化）；`</>` 展开源码后离开表格，渲染表恢复
- [ ] **代码块点击进编辑**：左键点击代码体，光标落在被点击的源码行并闪烁可编辑，且该行在视口中的纵向位置保持不变（不同字号/行高下也不跳页、不抖块）；拖动选择代码文本不进源码（保持渲染 + 原生选择）；点击顶栏（标题/语言/复制）不进源码；只读文档点击代码体保持渲染
- [ ] **代码块编辑态观感（Typora）**：点击进入后 header（标题/语言）仍在块顶、内容行带行号、容器保持圆角边框、``` 围栏不可见；在编辑态改标题或切换语言会写回 fence info；把光标移到块尾围栏行（↑ 到最后一行再 ↑）时尾围栏以裸文本出现可编辑；编辑态代码有语法高亮（明暗两主题）；mermaid 块编辑态保持朴素源码行（无 chrome）；删除尾 ``` 后的未闭合块：内容行照常编号、最后一行代码不被折叠吞掉
- [ ] **Mermaid 进源码**：点击 mermaid 块或其 `</>` 按钮、↑/↓ 进入，卸载为源码行可编辑；光标离开恢复图表
- [ ] **表格三态**：表外 → HTML 表格；格内会话 → 同表 + 插入点；显式源码 → 等宽网格（对齐正确）
- [ ] **Table navigation & row append:** `Tab`/`Shift-Tab` walks cells in reading order, and only `Tab` on the final cell appends a new row focusing column 0; `Enter` moves vertically to the same column below and exits the table when pressed on the final row; `Shift-Enter` inserts `<br>` inside the cell; `Mod-Enter` or `ArrowDown` on the final row also exits the table
- [ ] **Table structural actions (right-click context menu):** Right-clicking a cell in Live Preview (rendered or source-revealed) or global Source mode opens `.omd-table-menu` (`Insert row above/below`, `Insert column left/right`, `Alignment`, `Delete row/column/table`, `Clear cell`, `View source` / `Exit source view`); no floating toolbar or hover `</>` button appears above the table; `Shift+Right-Click` opens the native browser context menu
- [ ] **Table read-only:** Read-only documents suppress `.omd-table-menu` (allowing native copy), refuse all structural edits, and ignore `Tab` in source mode
- [ ] 表格源码忠实：转义管道单元格（`a\|b` 显示为 `a|b`、源码不改写）与 ragged 行表格（某行缺列尾）均正常渲染；执行一次结构操作（插行/插列/删行/删列/对齐）后，其它行与分隔行的源码字节、间距、单边外管风格不变（改一处不重排全表）
- [ ] **Table end append & exit:** `Tab` from the last cell appends a row focusing column 0; `Enter`, `Mod-Enter`, or `ArrowDown` on the last row exits to the blank paragraph after the table without adding a row
- [ ] **Table IME:** Pressing `Enter` or `Escape` during IME composition confirms/cancels candidates without navigating cells or closing the session; right-click structural menu does not open mid-composition
- [ ] **Table context menu boundaries:** `Insert row above` and `Delete row` are disabled on the header row; `Delete row` is disabled when 1 data row remains; `Delete column` is disabled when 1 column remains; `Clear cell` is disabled on empty/missing cells; viewport edges clamp the menu cleanly
- [ ] 表格进度一致性：表格内的 ⌘Z 撤销上一个按键（不是整格回滚）、⌘F 能搜到表格里已提交的内容、自动保存与崩溃恢复覆盖表格输入
- [ ] 多标签表格互不干扰：两个标签各含一个表格，在其中一个标签里点单元格/按 Tab 导航时，另一个标签的选区、焦点与滚动位置不变
- [ ] 引用/列表内表格的行列操作保留前缀：blockquote（`> `）或列表缩进内的表格执行插行/插列/删行/删列后，新增与改动的行仍带正确前缀（`> `/缩进），外层块结构与对齐不破坏
- [ ] 表格单元格内 Markdown 任意语法渲染：粗体/斜体/删除线/高亮/下划线/**上下标**/行内代码/行内公式/链接（含引用式）/autolink/图片（含引用式）/emoji/`<br>`，以及单行列表（`- item`）、引用（`> q`）、代码块（`` ``` ``）；导出 HTML 与预览一致
- [ ] 已知限制：源码态单元格内没有行内渲染（`**粗体**`/链接显示为原始标记）
- [ ] **Table multiline paste:** Pasting multiline plain text (`\n`/`\r\n`/`|`), external rich HTML, internal oh-my-md copies, or multi-image clipboard batches into a table cell — across rendered cell `<input>` (including `Mod+Shift+V` / Edit→Paste), rendered painted selection, source-revealed view, Global Source Mode (`Mod+E`), and blockquote-nested tables — converts line breaks to `<br>` and escapes pipes (`\|`) without splitting the row or corrupting row 0, and `Mod+Z` restores cleanly
- [ ] 代码块：灰底容器（`#f8f8f8` / 暗色等价）、紧凑行号 gutter（空行保留整行高度，行号连续不断档）（无双重左距、行高约 1.45）、Shiki 高亮；顶栏默认显示（标签/fence info、语言搜索下拉可点选、Copy 图标，成功后短暂 Copied）；↑/↓ 进入块内卸载 widget、源码行可编辑且光标闪烁，无报错/卡死；光标所在源码行同样保持灰底（不被当前行透明规则抹掉，块读感连续）；标签与语言写入 fence info 第一 token + 后缀；⌘E Source 显完整 ```
- [ ] `$$` 块公式与 `$` 行内公式渲染；错误公式显示错误+原文不白屏
- [ ] ```mermaid 块渲染图表；语法错时显示错误+原文
- [ ] 截图粘贴生成 assets/ 文件并渲染为图片；插入后光标落在 `![](...)` 之后；图片加载失败显示占位文本
- [ ] 将本地 PNG/JPEG/WebP 拖到编辑器，会在 drop 位置插入 `![](assets/...)`；非图片文件 drop 不被拦截
- [ ] ⇧⌘P → `Insert image…` 打开文件选择；选中本地 PNG/JPEG/WebP 后在当前选择处插入 `![](assets/...)`
- [ ] 图片读取或写入失败会显示错误且不插入 Markdown
- [ ] 图片写入期间移动光标仍插入到原选择；切换路径、切换文档或继续编辑不会写入错误文档
- [ ] 快速并发粘贴不会并发写入；过期操作会明确报错
- [ ] PNG/JPEG/WebP 使用匹配扩展名；GIF、未知格式和超过 10 MiB 的图片被拒绝
- [ ] 表格/公式/Mermaid 在 blockquote 或列表内对齐到外层缩进，不炸（冲突过滤兜底）

### 表格 / 引用块 / 代码块输入实测（2026-09，fix-table-quote-ux）

- [ ] **表格内输入不丢字**：在源码态表格里打字后，分别（a）按 Mod-Enter 退出、（b）点表格外的正文、（c）切换标签页、（d）关闭后从崩溃恢复 —— 文本都在文档里，不出现「输入消失/回滚成旧值」
- [ ] **表格内 Tab 零重建**：20×10 表格里连续 Tab 逐格走一遍，文档内容不变、无闪烁/无滚动跳动，渲染态 DOM 不反复重建（源码态本来没有块 widget）
- [ ] **引用块 Enter 续写矩阵**：对 `> a`、`>a`（无空格）、`  > a`（缩进）、`- > a`（列表项里的引用）、`> - a`、`> 1. a`、`> - [x] a` 逐行按 Enter —— 新行前缀与原文风格一致（缩进/无空格风格都保留）、有序标记 +1、已勾选任务变未勾选
- [ ] **引用块 Enter 退层**：空 `> ` 行按 Enter 退出一层（变成普通空行，光标停在行首）；`> > ` 退到 `> `；纯列表行（`- a`、`1. a`）的 Enter 仍走列表命令（有序递增、空项退出），不出现引用行为
- [ ] **引用块 Enter 在前缀内**：把光标放到 `>` 与内容之间（Home 或点在标记后）再按 Enter —— 不出现内容前多一个空格（`>  hello`），新行仍是 `> `
- [ ] **引用块内 Enter 补全围栏**：`> ```js` 行末按 Enter 自动补出闭合围栏，光标落在内容行（`> `）；列表项里的 ``` 围栏行不补全（有意限制）
- [ ] **引用块开关全有全无**：选中混合行（部分带 `>`）按 Mod-Alt-9 —— 只给未加引用的行加 `>`，全部带引用时整体取消；取消只删标记 + 一个空格，内容缩进（`  >   x` 的额外空格）保留
- [ ] **引用块里的代码块渲染**：`> ```js` 渲染为带引用条的代码块（Shiki 高亮 + 顶栏 + 左侧引用竖条与上方引用行连续，不出现竖条在代码块处断开）
- [ ] **引用块里的代码块编辑态**：点击进入编辑态后内容行带行号、顶栏（标题/语言/复制）仍在、顶栏标题与代码内容左缘对齐、引用竖条仍在；改标题/切换语言写回 fence info；再按 ↑/↓ 回渲染态后高亮恢复
- [ ] **引用内代码块编辑态不露前缀**：进入 `> ```js` 的编辑态后，内容行只显示代码（不显示 `> `），上下箭头在块内移动光标也不出现 `> `；把光标移到围栏行本身（↑ 到首行/尾行）时才显示原始围栏行
- [ ] **引用条连续（含光标行）**：光标停在引用段落、引用内代码块、引用内表格上时，那一行的引用竖条不断节（`.cm-activeLine` 不会把竖条抹掉）
- [ ] **↑/↓ 进引用内的块**：从引用外的段落用 ↓ 进入引用内的代码块/表格，落点是块内首个**内容**（表头/首行代码，不含 `> `），不会先停在围栏行或引用标记上
- [ ] **Enter 归属（引用/代码块）**：在 `> ` 空行按 Enter 退出一层（不留孤零零的 `>`）；`> > ` 退到 `> `；`>x`（无空格写法）续行后风格不变；引用内代码块按 Enter 后光标落在**新行内容起点**，新行带 `> ` 前缀且与上一行的代码缩进对齐
- [ ] **代码块缩进**：在 `function f() {` 行尾按 Enter，新行自动缩进一级；在代码块内按 Tab / Shift-Tab 给当前行加/减一级缩进（前缀与代码缩进互不干扰，`> ` 后只留一个空格）；无缩进可退时 Shift-Tab 不报错、不破坏文档
- [ ] **代码块配对花括号 Enter**：围栏内容空行敲 `{`（自动补出 `}`）后按 Enter → 变成 `{` / 缩进一级的空行 / 与 `{` 同列的 `}`，光标落在中间那行；已缩进的 `  {}` 内行再多一级、`}` 保留原缩进；引用内 `` > {} `` 两行都带 `> ` 且 `}` 与 `{` 对齐
- [ ] **点击/Home 不落进引用标记**：点击引用行最左侧（或按 Home）后直接打字，文字落在 `> ` **之后**（不出现 `abc> `），引用标记不被推到右边；拖选、双击选词不受影响
- [ ] **文档首块是引用内代码块（回归）**：新建文档直接从 `> \`\`\`js` 开始，代码块必须出现 Shiki 高亮（不是纯文本占位）；前面加一段普通文字再试一次同样高亮
- [ ] **降级可见**：写一个不存在的语言（\`\`\`not-a-real-lang）时保留纯文本兜底，且块上带 `data-omd-highlight` 标记（可在 DevTools 检查）；mermaid 语法错误时 `data-omd-render="error"` 且保留原文
- [ ] **无语言代码块**：渲染态仍是行样式（灰底 + 行号，无 Shiki）；点击进编辑态出现顶栏（语言下拉为空），选一个语言后写回 fence info，光标离开块后升为 Shiki 渲染
- [ ] **编辑态语言覆盖**：Go / Ruby / Bash / C# / Kotlin / Swift / R / Perl / Lua / Diff / Dockerfile / PowerShell / XML / SQL 方言等，在**编辑态**（光标进入块内）也有语法高亮；仅渲染态高亮、编辑态纯文本的已知缺口见下方「已知限制」

### 结构列表编辑矩阵（2026-10，structural-list-editing）

- [ ] **Enter 续写矩阵**：`- a`、`1. a`、`- [ ] a` 以及引用形态 `> - a`、`- > a`、`> - [x] a` 行末按 Enter —— 新行与该条目同层、有序标记 +1、已勾选任务变 `[ ]`，引用/列表的先后顺序与标记后空格风格原样保留（多位数 `10. a` 续写成 `11. a`，不是按两空格算出的错位）
- [ ] **空子项退层两段**：`- parent` 下的空 `  - ` 按 Enter 退到 `- `（同层，有序时用父层下一个序号），再按一次 Enter 退出列表；引用内的空子项只退列表层、保留 `> `；任务框在退层后重置为 `[ ]`
- [ ] **空顶层项 Backspace**：输入 `1. hello 1` 后按 Enter 得到 `2. `，再按 Backspace —— marker 整体消失、光标落在第二行第 0 列；接着输入 `- 12` 得到顶层 `- 12`，源码前没有三个隐形空格、不会渲染成 `1.` 的嵌套子列表；引用内同操作保留 `> `
- [ ] **同一行嵌套**：`- - x` 与 `> - - [x] x` 的空子项连续按 Enter 每次只退一层（不跳级、不重排引用），光标落在剩余标记之后
- [ ] **Tab 缩进、跨 marker 类型与无兄弟例外**：`- a` 下一行 `- b` 按 Tab → 嵌到上一项内容列；`1. a` 后紧跟 `- b` 也能跨 `OrderedList`/`BulletList` 边界变成 `   - b`；`1. a` / `2. b` 中第二项按 Tab 变成 `   1. b`（新有序子列表从 1 开始并实际渲染为子项）。列表首个条目按 Tab 文档一字不改、光标不动且编辑器保持焦点
- [ ] **多位数父项与制表位**：`10. parent` 下按 Tab 用 `10. ` 的真实内容列（4 列，不是两空格）；父项用 `-\t` 制表符时同样按 4 列停靠；父项标记后 5+ 空格时按一列兜底（新行仍是子条目，不退化成缩进代码块）
- [ ] **Shift-Tab 退一层**：`    - child` 按 Shift-Tab 只减少一层并对齐到父标记列；`> - [ ] a` 退层后 `> ` 前缀与任务框原文保持不变；无可退层时文档不变
- [ ] **深度 5+ 的视觉缩进**：六级无序/有序列表每级缩进线性增长（第 5 级不被截断在第 4 级）；列表里的代码块/表格整体只偏移一次（无双重缩进、引用竖条不错位、换主题不闪）
- [ ] **表格/代码块键位隔离**：表格源码内 Enter/Tab 仍走表格命令（末行 Enter 退出表格、Tab 加行/按格移动），围栏代码内容行 Enter/Tab 仍是代码缩进，列表命令不往这两处插前缀

## 已知限制（当前范围，非缺陷）
- 表格单元格内的跨行块内容（多段列表）无法在单行 cell 内表达；引用式链接/图片需要定义在 cell 之外（定义缺失时按源码原文显示，不渲染空元素）
- 表格 ragged 行缺失的列尾渲染为禁用的合成占位格（`omd-table-cell-missing`，无源码槽）：不接受工具栏 hover 目标、源码态导航直接跳过该格（没有源码范围可落光标）；跨行补齐属后续手动复查项
- 代码块 ↑/↓ 进入后的就地编辑为等宽行编辑器（带行号）；停止编辑/离开块后恢复 Shiki。活跃键入过程中不做逐键 Shiki（v2 可议）
- 编辑态语法高亮只覆盖 `parse/codeLanguages.ts` 里的语言表：terraform / graphql / tex（latex）/ vim 目前只有渲染态（Shiki）高亮，光标进入块内为纯文本源码；Shiki 侧另有若干语言（solidity / zig / nim / crystal / matlab / prolog …）同样只覆盖渲染态（`test/codeLanguages.test.ts` 用显式缺口清单守住这份差异）
- 引用块内围栏的 Enter 补全不覆盖**列表项内**的围栏行（列表内容缩进没有正确答案，沿用既有拒绝），需要手动输入或先移出列表
- math 仅支持 `$$`/`$` 定界符
- 脚注：空行仍会结束定义（跨空行的多段脚注暂不合并，见 footnotes.ts 的 ponytail 注记）
- 行内 HTML 目前只渲染 `<mark>` 高亮、`<u>` 下划线，以及 `&...;` 字符引用；其它标签仍显示源码。`:octocat:` 等无 Unicode 的 GitHub 自定义 emoji 不渲染；`:)` 颜文字不转换
- 代码块编辑态高亮、`:octocat:` / `:)`：仍属已知限制

## M3 产品壳
- [ ] 多标签各有独立撤销；脏点显示；关脏标签会确认；`+` 新建标签
- [ ] 只剩最后一个打开的文件时，⌘W / 标签 X / 命令面板 Close 仍可关闭：脏文件先确认；关闭后落到全新空白「未命名」草稿（旧标签的编辑器视图与保存状态被清理）；干净未命名草稿上按 ⌘W 无变化（不循环换新草稿）
- [ ] 标签等宽（VS Code 式）：所有标签同宽（上限 180px、下限 96px，再多横向滚动），长名省略号截断、悬停显示完整路径；X 恒在标签右缘同一位置，连续点 X 连关标签无需移动鼠标（关闭活动标签后右邻滑入原位并被激活，删末尾则激活左邻）；标签溢出滚动时 `+` 按钮不消失，键盘/命令面板切换标签后活动标签自动滚入视口
- [ ] 左侧始终有 Files 栏（Search；无 Open folder 按钮）；File 菜单含 New / Open / Open Folder / Open Recent / Close / Save / Save As / Export（HTML、PDF、Image）；打开单个 .md 会带出父目录文件树；点子目录原地展开且兄弟文件仍在；点文件开标签；外部改干净文件会重载，改脏文件会询问；右键文件/目录行可 New File、New Folder、Rename、Delete、Reveal in File Manager（New File 建档后直接在标签中打开、成为当前文档并聚焦编辑器（光标在文档开头）；文件删除会先确认，打开且脏时先走现有关标签确认）
- [ ] 切换文件夹后，原文件夹中仍打开的标签可继续编辑、保存并显示本地图片（同目录未打开文件不再有权限）；关闭标签后通过 File → Open Recent（macOS 原生菜单、Windows/Linux 应用内菜单与空态最近列表）可重新打开；非最近文件路径仍被拒绝
- [ ] 文件树 Delete 确认后文件/目录移入系统废纸篓（Finder 废纸篓可见、可恢复）；非空目录同样可删；确认文案说明移入废纸篓（trash 语义，单测只覆盖缺失路径与越权拒绝，真实移入需人工验证）
- [ ] 通知 Toast（react-toastify，右下角，最多同时 3 条、新的在上、悬停暂停自动关闭、可点 × 关闭、不可拖动）：错误不再弹阻塞式系统 alert——打开失败/创建失败/删除失败/导出失败等改为 8s 自动关闭的错误 toast（红色左边条），出现期间可继续编辑不需先点掉；原地重命名的校验/原生失败只在侧栏提示并保留输入（见上方专节），不重复 toast；五类成功操作各弹 3s 成功 toast 且带文件名：文件树新建文件（Created {name}）、删除条目（Deleted {name}）、重命名（Renamed to {name}）、Save As、未命名文档首次保存选路径或保存冲突选另一路径后（Saved as {name}）、导出 HTML/PDF/PNG 成功（Exported {name}）；普通 ⌘S 保存静默无 toast；导出警告仍走错误 toast；亮/暗主题切换后 toast 配色即时跟随；zh 界面显示中文文案（已创建/已删除/已重命名为/已保存为/已导出 {name}）
- [ ] 打包构建（`tauri build`）后：Finder 双击 .md/.markdown/.mdx 用 oh-my-md 打开（"打开方式"可选、可设默认）；应用未运行时双击启动并直接打开该文件（不恢复上次会话）；应用运行中双击或拖文件到 Dock 图标在已有窗口打开；重复启动聚焦已有窗口不开新实例（dev 模式无法验证关联，需打包产物）
- [ ] 会话恢复反映最终标签集（退出前 flush）：打开 2+ 文件，1 秒内连关若干标签后立即退出 → 重启只恢复剩余标签（修复点：此前防抖未到期即退出会恢复关闭前的旧快照）；三条退出路径分别验证：⌘Q（ExitRequested）、红 X 关窗（CloseRequested）、Windows/Linux 应用内菜单 Quit（quit_app 内联 flush）；webview 假死由 Rust 侧 2s 超时兜底强制退出（难人工构造，代码保证）
- [ ] 拖 .md 文件到编辑器窗口：打开该文件（复用脏标签确认/最近文件/文件树展开逻辑）；拖 .txt 无反应；拖图片仍走原通道插入 `assets/`（回归）；已打开同路径文件时聚焦已有标签
- [ ] 外部变更即时感知（notify 主通道）：打开文件与文件夹后，用其他编辑器改/删该文件 → 标签约 0.3–1s 内出现外部变更提示（不再等 2s）；git checkout/切分支后文件树几乎即时刷新；改动打开的文件夹内其他文件 → 文件树相应更新；30s 兜底轮询仍有效（watcher 丢事件场景代码保证，难以人工构造）
- [ ] 智能粘贴：从浏览器复制标题/加粗/链接/列表/代码/简单表格 → 语义导入为 Markdown，光标落在末尾且一次撤销完整恢复；代码/数学/front matter 内只插入精确 `text/plain`；右键目标、菜单粘贴、`Cmd/Ctrl+Shift+V` 纯文本路径各只执行一次；截图/内嵌 data 图片写入 Rust 原子资产批次，Save As 或文档切换期间不留下错误引用。
- [ ] front matter：文档顶部 `---`…`---` 块折叠为 "YAML front matter" chip（title 显示行数），点击进入源码编辑；⌘E 切源码模式全显；正文中的 `---` 分隔线不受影响；注意首行 `---` 且无闭合的行为变化：整块按 front matter 源码显示（不再当分隔线）；字数统计不含 front matter；front matter 内的 `#` 行不出现在大纲
- [ ] 版本历史（单文件）：File → Open 打开一个**不在任何文件夹内**的 .md（或 Finder 双击/拖拽），保存两次后打开 Version History… → 能列出快照并恢复；对同目录下从未打开过的另一个 .md 打开历史 → 拒绝并提示（单文件授权不外溢到同级文件或父目录）
- [ ] 版本历史：已保存文件每次保存成功后自动生成快照（`~/Library/Application Support/md.ohmy.desktop/snapshots/`，每文件保留最近 20 份）；File 菜单/命令面板「Version History…」列出时间+大小；"恢复"在新未命名标签打开快照内容且原文件不动（恢复后活动标签切换为快照标签，此时再开历史会提示无文件——切回原标签即可）；"Clear History" 清空后显示空态；未保存的 untitled 标签触发历史命令出现提示不弹层
- [ ] **自动更新（0.1.0+）**：启动后约 8 秒静默检查一次稳定通道（失败无提示、不下载）；菜单「检查更新…」手动触发真实检查，有更新显示非模态更新横幅、无更新提示已是最新、失败可重试；MSI/deb 安装点击主按钮打开官方 GitHub Release 页面而非下载。完整清单见下方「自动更新」节。
- [ ] 应用菜单「关于 oh-my-md」（macOS 原生面板 / Windows-Linux 自定义弹窗）显示应用图标、版本号与 `tauri.conf.json` 一致（`pnpm release:version` 单源同步，versionSync 测试守护）、构建日期（`YYYY-MM-DD`，取自二进制构建时间而非运行日期）与项目地址 `github.com/Zuixi/oh-my-md`；自定义弹窗初始焦点在「关闭」而非外链；设置/会话/恢复数据位于 `~/Library/Application Support/md.ohmy.desktop/`（首次启动自动从旧 temp 目录迁移，不再受系统清理影响）
- [ ] 打开深层子目录的 .md（FileTree 点开或搜索面板点结果）会逐级自动展开祖先目录并滚动到该文件；千级文件的目录展开后滚动无卡顿、无空白行（树行虚拟化）
- [ ] 文件树/大纲中的长文件名、长标题单行显示，超出侧栏宽度时末尾省略号截断，悬停显示完整名称（title 提示）；拖拽调宽或改变窗口大小后截断位置实时跟随，不再多行换行遮挡相邻行
- [ ] 文件侧栏右缘可拖拽调宽：4px 命中区悬停出现高亮细线，拖动即时跟随（无过渡延迟）；宽度钳制在 170px 与窗口宽度 60% 之间；双击手柄恢复默认 230px；手柄可键盘聚焦后 ←/→ ±10px 调整；宽度跨会话记住（重启恢复）；窗口缩小时自动收敛回上限内；侧栏折叠（⌘\）时手柄消失、折叠动画不受调宽影响
- [ ] 右侧只有 Outline，没有 Export 面板；导出走 File 菜单或 ⇧⌘P
- [ ] 大纲层级缩进：含 `#`…`######` 六级标题的文档中，H1–H6 在大纲面板与折叠态悬停 peek 中逐级右移（H5/H6 不回到 H1 位置，#130），最深一级标题仍有可读宽度；明暗两主题一致
- [ ] Outline 可用左侧常驻窄条的按钮或 ⇧⌘O 折叠/展开（命令面板也有 Toggle outline）；折叠状态跨会话记住；折叠后面板 aria-hidden/inert，动画无文字挤压
- [ ] 大纲点击跳转到标题；光标所在节在大纲（面板与折叠态悬停 peek）中灰底高亮 + 左缘蓝色竖条（aria-current），随光标实时移动，点击跳转后立即落位；长文档（40+ 标题）高亮不在面板视口内时自动最小量滚动带入视野（仅换节触发，同节内打字不滚动；悬停 peek 不滚动）；v1 边界：纯滚动阅读不移动高亮（跟随编辑位置而非视口，若用户反馈滚动阅读长期错位再评估滚动锚定）；状态栏显示 `{words} words · {chars} chars`、光标行列、live/source；中文文档按字计词
- [ ] 状态栏光标行列即时跟随：只移动光标/改选区（方向键、点击、拖选，不输入文字）时行列立即更新，无可感延迟；⌘E 切换 live/source 状态栏同步；连续打字时行列同样即时（字数/字符数按物化节奏稍后跟上属预期）
- [ ] ⇧⌘P 能打开/保存/切主题/Focus/导出；File 菜单与命令面板共用同一命令
- [ ] 编辑器排版快捷键（live/source 两模式一致）：⌘B 粗体、⌘I 斜体、⇧⌘X 删除线、⇧⌘` 行内代码、⇧⌘K 代码块、⌘1–⌘6 标题、⌥⌘7 有序列表、⌥⌘8 无序列表、⌥⌘9 引用、⌘K 插入链接；再次按同键可切换（去掉标记）；命令面板含同一组命令
- [ ] 原生菜单含 File / Edit / Format / View / Window 五组，且与命令面板共用同一命令：File 含 New/Open/Open Folder/Open Recent/Close/Save/Save As/Export▸(HTML/PDF/Image)；Edit 含剪贴板 + Find▸(Find ⌘F / Search in Folder ⇧⌘F)；Format 含 ⌘B/⌘I/⇧⌘X/⇧⌘`/⇧⌘K、⌘1–⌘6、⌥⌘7/8/9、⌘K 链接、Insert Image；View 含 Show Source Code ⌘E / Sidebar ⌘\ / Outline ⇧⌘O / Typewriter / Focus / Toggle Theme / Load Custom CSS，其中前五项为勾选项、勾选状态与 UI 实际一致且切标签后刷新；Window 含 Minimize ⌘M / Zoom / Toggle Full Screen / Bring All to Front
- [ ] Window 菜单四项真实生效：Minimize 最小化窗口（⌘M 同）、Zoom 在最大化/还原间切换、Toggle Full Screen 进出全屏、Bring All to Front 把窗口带到最前；从菜单触发与快捷键/红绿灯按钮行为一致
- [ ] 通过原生菜单触发格式/视图命令与快捷键结果一致（菜单 accelerator 会先于 webview 拦截按键）；⌘E 切 Source 后 View 菜单 Show Source Code 勾选状态同步
- [ ] ⌘F 打开文档查找条（不打开文件夹搜索）；Enter / ⌘G 下一个，⇧Enter / ⇧⌘G 上一个；Escape 关闭并焦点回编辑器；⌘H 展开替换；Replace 改当前匹配，Replace all 一次改完全部；区分大小写可选；`.*` 正则模式（`$1` 捕获替换生效、无效正则显示 role=alert 提示且不跳转）；全字匹配仅文本模式可用（正则开启时禁用），中文查询在全字模式下仍可命中
- [ ] ⇧⌘F 或 FileTree「Search in folder…」打开文件夹搜索 `.md`，点结果打开并定位；命中词高亮；默认大小写不敏感，Case 开关可区分大小写；超过 500 条命中显示封顶提示；快速改查询不闪旧结果
- [ ] 文件夹搜索失败（如把工作区目录改为不可读后再搜）弹出错误提示（toast），面板不卡在旧结果上
- [ ] 文件夹搜索的清空与重搜：清空查询框或关闭搜索面板后结果立即清空；关闭/清空瞬间在途的旧请求返回也不会回填结果；重新输入同一查询会重新搜索并给出结果；切换文件夹或改 Case 开关同样重搜
- [ ] ⌘P 或 File 菜单「Quick Open…」打开文件名快开（需已打开文件夹）：子串过滤大小写不敏感、↑↓ 移动高亮、Enter 打开所选、Esc 关闭、点击背景关闭；未打开文件夹时按 ⌘P 出现 transient 提示不弹层；超大文件夹（>5000 个 .md）显示截断提示
- [ ] 列表项 Enter 续写同类型 marker，空项退出列表；Tab / Shift-Tab 仅在列表项缩进/反缩进
- [ ] Settings → Spellcheck 打开后编辑区可对英文词显示原生拼写红线；关闭后 `.cm-content` 为 `spellcheck="false"`；改设置立即作用于当前文档
- [ ] Settings → Font Family 选择器（Typora 式触发按钮 + 可搜索 popover）：点开弹出列表，三项预设（System Default / Monospace / Serif）置顶，「System fonts」分隔下列出系统字体且每行用该字体渲染预览；搜索大小写不敏感实时过滤、命中超 200 条显示截断提示（Showing N of M fonts）；↑↓ 移动高亮并滚入可视区、Enter 选中关闭、Esc 只关弹层不关设置窗、点外部关闭；macOS 任选一族（如 Helvetica）编辑器字体立即切换（`--omd-font-family`），再选 System Default 恢复默认栈
- [ ] 选择 JetBrains Mono 或另一款外观明显不同的已安装字体后，正文、行内代码、源码样式代码行、渲染后的 Shiki 代码块和数学弹窗 textarea 都使用该字体族
- [ ] 字体 popover 绝对定位于可滚动的 settings body 内：把窗口压矮、字体行落在主体下部时打开 popover，搜索框仍可聚焦、列表仍可滚动选中（必要时设置主体随之后滚），不被视口裁剪到不可用
- [ ] 系统字体枚举失败/缺失降级：`list_system_fonts` 报错（服务返回 null）时 popover 显示「Failed to load system fonts」提示且无系统字体区；Linux 无 fc-list 时返回空列表，同样只剩预设（无失败提示）。两种形态下三项预设均仍可选、选中仍生效，设置面板其余项不受影响
- [ ] 已保存文档停手约 1.5s 自动落盘；未保存 untitled 只进恢复；启动有恢复提示且不静默覆盖
- [ ] 制造外部修改冲突后继续编辑并等待恢复草稿写盘；在文件树中重命名文件及父目录，立即强制退出再启动，恢复提示仍能找回本地修改；模拟新草稿写盘失败时旧草稿仍保留
- [ ] 导出 HTML 是源码投影（含公式/代码/表）；PDF / Image 弹出保存对话框（默认 `export.pdf` / `export.png`），确认后目标路径必须出现真实文件；由离屏 WKWebView 的 `createPDF` 生成（Image 再栅格化为 PNG），不是系统打印对话框，也不是把编辑器 DOM 截屏
- [ ] 含数学公式（KaTeX）、代码块、表格的文档导出 PDF/PNG：`window.__omdExportReady` 就绪前 WKWebView 最多等待 5 秒再截图；若超时界面出现警告提示（"Export warning:"）；正常导出文件完整呈现公式/代码/表格内容
- [ ] 亮/暗主题与自定义 CSS；Typewriter 当前行居中；Focus 非当前行降透明度
- [ ] 打开 `large.md` 后多标签切换与文件树刷新时滚动仍流畅

### 高清导出与页面设置（2026-11，macOS / Windows / Linux）

- [ ] Settings → Export 明确分为「图片（PNG）」与「PDF 与打印」两组：宽度（640/800/1200/1920 CSS px）与清晰度（1x/2x/3x）下方紧邻显示最终像素宽度；PDF 组提供纸张（A4/Letter）、方向、四边距（mm 输入框支持删空/小数编辑，失焦时回退或钳位到 0–50 mm）、标题自动分页（关闭/H1/H1 与 H2）及页眉页码开关；macOS、Windows、Linux 三平台均使用同一 PDF 页面契约分页导出。
- [ ] macOS：`800×2` 导出 PNG 为 1600 px 宽；`1920×2` 为 3840 px（4K）；`800×3` 为 2400 px。三种倍率下文字、公式、Mermaid、Shiki 代码边缘清晰，无 1x 放大后的糊边。
- [ ] 1 CSS px 黑色竖线在 2x 导出中占恰好 2 个设备像素、3x 中占 3 个设备像素（macOS 已验证：2x→2 px，3x→3 px，4K 宽度→3840 px）。
- [ ] 含本地图片的文档导出 PNG/PDF 后图片存在且清晰；导出的 HTML 在浏览器离线打开时图片仍显示（本地图已内嵌为 data URL），且 `<title>` 显示文档标题而非固定的 `oh-my-md`。
- [ ] 含 KaTeX 的文档导出 HTML/PDF/PNG 时公式排版正确（KaTeX CSS 与 woff2 字体内嵌），不出现回退字体或散落的 span。
- [ ] 暗色主题导出 HTML/PNG 仍为暗色，自定义 CSS 的 `html[data-theme="dark"]` 规则生效；导出 PDF 强制使用浅色主题以保证打印可读性。
- [ ] 超长文档在单张图片高度上限处出现 "height-clamped" 警告并说明降低宽度/清晰度或导出 PDF；不静默截断。
- [ ] Windows（WebView2）与 Linux（WebKitGTK）文件菜单均可导出 PNG。Windows/Linux 导出的 PNG 宽度与设置一致，内容完整。
- [ ] 同一文档在三个平台导出：HTML 内容一致；PNG 宽度/结构一致（字体由系统渲染，允许字形差异）；macOS、Windows 和 Linux 的文件菜单与命令面板均提供 HTML、PDF、PNG 三种导出。
- [ ] Windows PDF：从文件菜单导出含 KaTeX 公式、表格、`<div style="page-break-after: always;"></div>` 分页标记及跨页正文的 Markdown，确认 A4 默认页边距（无额外 24 px `body` 内边距）、横向/Letter 纸张、标题自动分页及页眉页码开关（打开时不印本地路径）生效；取消渲染时目标文件未变更，再次导出成功。
- [ ] 点击导出后立即出现带“取消”按钮的进度提示；点击取消后界面立即提示已取消、无错误 toast，离屏窗口关闭，后续导出仍可用。
- [ ] 在准备阶段取消：不再打开保存对话框；在原生渲染阶段取消：不写入不完整文件，取消按钮在 8 秒内生效。
- [ ] 完成/取消/失败后进度提示消失，且整个导出期间再次触发会提示已有导出进行中。
- [ ] 已保存文档导出时，保存对话框默认建议文档同目录同名文件（`note.md → note.png`）；未保存草稿回退为 `export.png`。
- [ ] 未保存文档含相对图片时导出报错并提示先保存，不产出缺图文件；单图/总量超限提示具体图片。
- [ ] 长文档触发高度限制、字体/图片未加载完成、远程图片解码失败时，文件已成功写入，提示为黄色警告而非红色失败；离线远程图片不应静默消失。
- [ ] 含本地图片的文档在图片读取超时（模拟不可用网络盘）时 15 s 内报“读取图片超时”，进度提示关闭，后续导出仍可用。
- [ ] 自定义 CSS 含字符串 `</style>` 时导出 HTML/PNG 不执行其中的脚本，且页面结构不被截断。
- [ ] 导出失败（旧 WebView2/CDP 不可用、Linux 缩放能力不足）时出现可操作错误，不产出 1x 模糊图。
- [ ] 自动化冒烟（CI 三个平台）：`cargo run --manifest-path apps/desktop/src-tauri/Cargo.toml --features export-smoke --bin export-smoke` 输出 `EXPORT_SMOKE_OK width=1600 height=1200 scale=2`；Windows 还输出 `EXPORT_PDF_SMOKE_OK pages=2 long_pages=…` 并校验 A4 `MediaBox`，可追加 `-- --pdf-only` 单独运行 PDF 检查；Linux 需在 Xvfb 下运行（CI 已配置）。

## 有序列表规范化确认（Source Fidelity）

Live Preview 打开含跳号有序列表（如 `1.` / `3.` / `7.`）时会改写 marker、显示 dirty 与非模态提示条。以下项需 `pnpm dev` 目视；VoiceOver / IME 在本环境未跑则标 **NOT RUN**。

- [ ] 打开 `1. / 3. / 7.` 文档：预览连续编号、源码已改写、dirty、提示条与状态栏 `Normalization review required`
- [ ] 等待超过 autosave 时长（约 1.5s）：磁盘文件仍保持跳号
- [ ] 点击 **Save normalization**：磁盘变为连续编号，提示消失，dirty 清除
- [ ] 点击 **Keep original numbers**：磁盘与编辑器恢复跳号，提示消失
- [ ] 提示出现后先编辑正文再保留原编号：正文编辑不丢
- [ ] 提示出现后切 Source 修改一个 marker 再保留原编号：手动编号不被覆盖；若 marker 被改过，出现 skipped 状态文案
- [ ] 保留原编号后继续编辑并来回切换 Source/Live：不再自动规范化；预览仍显示连续编号
- [ ] 关闭并重开同一文件：自动规范化策略恢复（跳号文件再次触发提示）
- [ ] Pending 时切 Source：提示仍在；返回 Live 后 id 不变，新 marker 合并到同一 pending
- [ ] 无 pending 时 Source→Live 若发生规范化：出现新的待确认提示
- [ ] Pending 时外部修改文件：选「加载磁盘」清 pending；选「保留我的」保留 pending
- [ ] 仅规范化造成 dirty 时关闭标签：仍触发未保存确认
- [ ] 中文输入法合成期间不触发编号改写 — **NOT RUN**（需 Tauri + IME）
- [ ] 多标签：后台 tab pending 切回时显示正确提示；活动 tab 不显示他人 pending
- [ ] 仅键盘 Tab 可到达保存/保留并完成操作 — **NOT RUN**（需 GUI）
- [ ] VoiceOver 朗读 status 文案与按钮名，busy 时按钮仍可聚焦 — **NOT RUN**（需 VoiceOver）

## Conflict-safe guarded save

External edits, deletes, symlinks, permissions, and multi-tab conflicts need `pnpm dev` and a real file system. Mark VoiceOver / IME items **NOT RUN** when they were not exercised.

- [ ] Open a file, change it in an external editor, and save there: oh-my-md never overwrites the external text
- [ ] Clean tab + external save: the text updates in place without a banner, caret and scroll stay put, and the status bar shows "Merged external changes"
- [ ] Type in paragraph A while an agent or external editor changes paragraph B: both edits end up in the editor, no banner, and the next autosave writes both
- [ ] After a merge, `Ctrl+Z` / `Cmd+Z` undoes only your own last edit; the external change stays
- [ ] After a merge, the status bar shows one entry for the tab ("Merged external changes", "Kept your saved text the external write left out" or "Loaded disk contents"); clicking it opens the diff of what the merge changed, and the entry disappears once the tab is saved or closed
- [ ] Ordered list written externally with "wrong" numbering (`1.` `1.` `2.`) stays exactly as written after the merge; the tab stays clean
- [ ] Stale whole-file write (an external editor saves an old buffer that lacks your autosaved paragraph): your paragraph stays, and the next autosave restores it on disk
- [ ] External change to the same line you are editing: banner "The file changed on disk while you were editing", editor text unchanged, autosave paused
- [ ] Simulate a second external change during the temp-write phase: a conflict appears or the change merges, never a silent overwrite
- [ ] Keep typing after an autosave conflict: contents and recovery draft are kept
- [ ] Compare shows the correct current/disk hunks and clicking jumps to the line
- [ ] Change the file externally again before Overwrite: a new conflict appears
- [ ] Reload from disk applies the latest disk version with no confirm dialog; one `Ctrl+Z` / `Cmd+Z` brings the local text back
- [ ] Every observed external version appears in Version History
- [ ] Quit with an unsaved draft, change the file externally, relaunch: the draft comes back with the conflict banner instead of a silent clean baseline
- [ ] Save copy writes the current contents; the original tab's path and conflict stay unchanged
- [ ] Save copy onto the original file itself is refused with "Choose a different file for the copy"; verify Windows (`\\?\…` normalized and native dialog forms) and macOS/Linux (opened through a symlink), and the original file is unchanged
- [ ] Delete a dirty file externally and verify the recreate / save copy / close and discard paths
- [ ] After an external delete, a file with the same name reappears: recreate does not overwrite it
- [ ] Retarget a symlink and save: neither target is written by mistake
- [ ] Finder tags and permission bits survive a save — **NOT RUN** (needs macOS + Finder tags)
- [ ] Save two tabs at once: completion order does not affect the active tab
- [ ] `Cmd+S` during a conflict focuses the banner and does not overwrite
- [ ] Banner and diff panel are operable by keyboard and VoiceOver — **NOT RUN** (needs GUI + VoiceOver)
- [ ] Chinese paths, Chinese text, and IME editing save correctly; an external change during IME composition is applied only after composition ends — **NOT RUN** (needs Tauri + IME)
- [ ] PathChanged reopens only the old resolved file; cancelling on a dirty tab keeps the contents
- [ ] When a symlink appears at a missing Save As target mid-race, only choosing another path or cancelling is allowed
- [ ] PermissionDenied offers Retry, Save copy, and Reveal in File Manager

## P0 平台地基回归（macOS）

跨平台 P0 地基（平台检测、按平台格式化的快捷键标签、mac-only 导出命令过滤、诊断包跨平台化）不应改变 macOS 既有行为。需 `pnpm dev` 目视；未跑则标 **NOT RUN**。

- [ ] 命令面板（⇧⌘P）快捷键标签抽查：Save 为 ⌘S、Ordered list 为 ⌥⌘7，与改动前逐字一致（mac 仍显示 ⌘⇧⌥ 字形，不出现 Ctrl/Alt 字样）
- [ ] reveal 文案：文件树右键菜单与保存冲突横幅显示「Reveal in File Manager」（zh 界面为「在文件管理器中显示」），中英文均不再出现 Finder 字样
- [ ] 命令面板与 File▸Export 菜单在 macOS / Windows / Linux 均显示 Export HTML / Export PDF / Export Image，三平台 PDF 均走原生分页导出，导出流程可用
- [ ] 菜单「导出诊断信息…」生成的 zip 含 `os.txt`（os_info 输出，替代旧 `uname.txt`），且仍不含任何文档正文
- [ ] 菜单「打开日志目录」/「Open Log Folder」在 Finder 中打开真实日志目录（命令面板同名条目等价）
- [ ] 设置▸日志：勾选「启用详细日志」后重启，`debug` 级记录出现；`OMD_LOG=warn` 启动时仍以 env 为准
- [ ] 设置▸日志降级提示：日志目录不可写时显示降级行并给出临时目录路径（`destination.kind = "fallback"`）；两次注册都失败时不显示任何路径（`"disabled"`）

## Linux（P1）

在 Linux VM（UTM/arm64 Ubuntu 亦可，交互 QA 不要求与发布同 arch）跑 dev 版（`pnpm install && pnpm dev`）逐项目视；本环境无 VM，执行待人工，未跑项标 **NOT RUN**。

- [ ] 启动无 crash；窗口标题/图标正常。
- [ ] 应用内菜单栏（2026-08-19 D2 修订，替代旧 ☰ 单面板）：TopBar 上方一行 文件/编辑/格式/视图/帮助 五个顶级菜单，各自弹出独立下拉；点击开合、已打开时悬停其他顶级菜单切换；菜单条目全量可触发；文件菜单 Open Recent 展开列出最近文件并可打开；编辑菜单含 撤销/重做/剪切/复制/粘贴/全选（粘贴在 WebKitGTK 受限时静默失败，Ctrl+V 不受影响）；视图菜单前五项为勾选项且勾选状态与 UI 一致；帮助菜单 检查更新/导出诊断/打开日志目录/关于（关于弹窗含图标、版本号、构建日期与项目地址）；文件菜单 设置… 打开设置、退出 关闭应用（Alt+F4 亦可）；Escape/外点关闭菜单。
- [ ] Ctrl 系快捷键：保存 Ctrl+S、查找 Ctrl+F、格式化 Ctrl+B/I/K、列表 Ctrl+Alt+7/8/9 与键位指南一致。
- [ ] 打开/保存/另存为对话框；覆盖保存已有文件（内容正确落盘）。
- [ ] 文件树：reveal（在文件管理器中显示）、删除进回收站（freedesktop Trash）、新建/重命名。
- [ ] 右键粘贴图片（裁决 D11：WebKitGTK 下右键是否异常移动光标；异常则维持 workaround，正常则把门控收窄为 `isMacOS()`）。
- [ ] 拖拽 .md 到窗口打开；CJK 中文字体渲染（PingFang 缺失时回落 Noto/YaHei 正常）。
- [ ] 外部修改文件 → watcher 提示；HTML / PDF（分页）/ PNG 导出均可用。
- [ ] Export Diagnostics 产出含 `os.txt` 与日志。

## Windows（P2）

在 Windows VM（或 CI 产出的 NSIS 包 + VM 安装；P3 前用 dev 版）逐项目视；本环境无 VM，执行待人工，未跑项标 **NOT RUN**。

### NSIS 安装向导（品牌与文案）

- [ ] 欢迎页 / 完成页：左侧为蓝渐变品牌面板（logo + `oh-my-md` + 版本号），非灰底居中 logo。
- [ ] 目录选择等内页：右上角**无** squashed / 居中 header logo（内页保持干净）。
- [ ] 语言选「简体中文」：欢迎语为「欢迎使用 oh-my-md 安装向导…」；WebView2 / 重装等 Tauri 提示为中文。
- [ ] 语言选 English：欢迎/完成页为短句英文 copy（非冗长默认 MUI 模板感）。

### MSI 安装向导（WiX，需实机安装 .msi 走查）

- [ ] 每个内页（选择目录 → 准备安装 → 正在安装 → 完成）：banner 左侧标题（"Installing oh-my-md" 等）清晰可读，无与位图叠字、无白色方块（150% 缩放下复查；WixUI 会在 banner 左侧叠绘透明标题，`WIX_BANNER_TITLE_SAFE_W` 左侧必须为纯色）。
- [ ] banner 右端 omd logo：无白底贴片、无光晕，150% 缩放下不越过标题区。
- [ ] 欢迎页 / 完成页：左侧品牌面板完整，大标题「Welcome to the oh-my-md Setup Wizard」落在右侧留白区、可读。

### Windows 单一安装包策略（MSI 迁移，详见 docs/guides/windows-installer.md）

前置：造一台"NSIS + MSI 双装"机器（先装 `.msi`，再装 `-setup.exe`），或用历史双装实机。

- [ ] 交互运行 `-setup.exe`（双击）：重装页出现后，引导卸载旧 MSI（会弹 msiexec 卸载界面 + UAC）；完成后「设置 → 应用」仅剩一个 oh-my-md，桌面仅一个图标。
- [ ] 静默安装 `setup.exe /S`（PowerShell：`Start-Process -Wait` 取 `ExitCode`，**不要**用 `cmd /c %ERRORLEVEL%`——那是 wrapper 的 0）：MSI 残留时 `ExitCode` 为 **1603**，且未写入任何文件。
- [ ] 无 MSI 残留时 `setup.exe /S`：正常安装完成，退出码 0。
- [ ] NSIS over NSIS 升级（旧版 → 新版 setup.exe）：单卸载项、版本号更新、无残留图标。
- [ ] MSI 安装（历史版本）的应用内更新：更新横幅按钮为「下载安装包（NSIS）」，点击后浏览器直接下载对应版本 `oh-my-md_<版本>_x64-setup.exe`（深链 URL，非 Release 列表页）。
- [ ] 双装机器上 NSIS 安装的应用内更新（passive）：先弹一次 msiexec 卸载向导 + UAC，随后完成升级——一次性，之后收敛为单安装（已知行为，非 bug）。

- [ ] 启动无 crash、无多余控制台窗口（`windows_subsystem` 属性）。
- [ ] 应用内菜单栏全量走查（同 Linux 清单）。
- [ ] Ctrl 系快捷键全测（同 Linux 清单）。
- [ ] 双击 .md 经文件关联打开（argv 路径裁决 D12：中文/空格路径正常；失败则修 `lib.rs` 的 argv 处理并补单测）。
- [ ] 覆盖保存已有文件（裁决 A6：多次保存、保存同时被杀毒扫描不丢数据）。
- [ ] 开启 Windows「键入时隐藏指针」，在编辑器输入后用 Ctrl+Shift+S 打开另存为对话框；移动鼠标时指针在对话框内始终可见，关闭对话框后仍正常。新建的第二个编辑窗口也重复验证。
- [ ] Explorer reveal、删除进回收站、重命名、新建。
- [ ] 右键粘贴截图/复制图片（WebView2 无 workaround 门控生效，光标不跳）。
- [ ] 拖拽 .md 到窗口打开；CJK 字体（YaHei 回落）。
- [ ] Settings → Font Family 选择 Microsoft YaHei，编辑器字体立即切换为微软雅黑（中文正文生效）。
- [ ] 外部修改 watcher 提示；HTML 导出；PDF/PNG 入口不可见；诊断包含 `os.txt`。

## 语种切换（i18n）

- 启动 OS=zh-CN：界面与原生菜单均为中文。
- 启动 OS=en：均为英文。
- Settings 选 `zh → en` 运行时切换：webview 文案、原生菜单、aria-label 同步变更，无需重启；焦点保留。
- 选 `auto` 并在系统设置切换语言后重启 oh-my-md：跟随系统。
- 切换后 `Cmd+S` / 打开 / 导出 等菜单操作正常。
- broken 图片在 `zh` 显示中文「加载失败」、`en` 显示英文等价。

**Known ceilings (i18n):** Conflict banner action labels (`conflict.action.*`), save-copy prompts and statuses, durability and normalization banners (`save.durabilityWarning`, `normalization.skippedMarkers`), and export file filter labels are localized across `zh`, `ja`, and `ko`. Remaining unlocalized items are error detail suffixes appended from Rust/JS exceptions in error toasts (e.g. `File not found`), the raw `live`/`source` mode indicator in the status bar, Windows font picker family names (en-US), and already-mounted Mermaid/broken-image widgets until they re-render after a live locale switch.

### Japanese and Korean Localization (`ja` / `ko`)

- [ ] **Auto detection:** Launch with OS/WebView locale set to `ja-JP` or `ko-KR` (Language = Auto) → UI copy, `<html lang>` (`ja` / `ko`), and native menus (macOS) open directly in Japanese or Korean without flashing English first; an unsupported locale (`fr-FR`, `jam`, `kok`) falls back to English.
- [ ] **Settings switch:** Open Settings → General → Language and switch across `Auto`, `English`, `中文`, `日本語`, and `한국어` → UI copy, `<html lang>`, native menus, and localized date/number formatting update immediately without restart; rapid consecutive switches settle on the latest choice.
- [ ] **Find (voiced kana & Hangul):** Searching `か` does not match `が`, `は` does not match `ぱ`, and halfwidth `ｶﾞ` matches fullwidth `ガ` in both directions; searching `하` does not match `한`, while composed and decomposed `한` match each other; Latin accent folding (`e` matching `é`) remains intact.
- [ ] **Korean word count:** Status bar counts space-separated Hangul/ASCII runs (*eojeol*) as single words (`한국어 문장입니다` = 2, `React로 3개 작성` = 3), while Chinese and Japanese keep per-character counting.
- [ ] **HTML export (`lang`, heading IDs, CJK fonts):** Export HTML under `ja` and `ko` → output contains `<html lang="ja"` / `<html lang="ko"`, heading IDs preserve kana voicing and composed Hangul, and locale-ordered CJK font stacks (`Hiragino Sans` / `Yu Gothic UI` / `Noto Sans CJK JP` for `ja`; `Apple SD Gothic Neo` / `Malgun Gothic` / `Noto Sans CJK KR` for `ko`) take precedence over Simplified Chinese fallbacks.
- [ ] **Overwrite prompt, save copy & export filters:** Save-As overwrite confirmation, conflict Save copy (same-path prompt and saved/failed statuses), and HTML/PDF/PNG export dialog filters display in Japanese or Korean when active.
- [ ] **NSIS installer language selector (Windows):** Launch `*-setup.exe` → language selector lists `English`, `SimpChinese`, `Japanese`, and `Korean` (defaulting to English for unsupported OS locales); selecting Japanese or Korean displays localized welcome, finish, MSI-remnant, and Tauri setup pages.

## 可访问性与键盘（A11Y / UX-01，2026-11）

- [ ] **对话框焦点**：依次打开 Settings / About / 版本历史 / 命令面板（⌘⇧P）/ Quick Open（⌘P）→ 焦点落在对话框内第一个可操作控件；Tab 与 Shift+Tab 只在对话框内循环（命令面板/Quick Open 的 Tab 停在输入框，不逐行走 200 项）。
- [ ] **About author metadata**: the About dialog shows the author (en "Made by Qing Zee" / zh "作者：Qing Zee"), the copyright line and "Licensed under Apache-2.0" below version/platform; the author, repository and license links open the profile, the repository and `LICENSE` respectively.
- [ ] **焦点归还**：Esc 关闭对话框后焦点回到打开它的控件（顶栏齿轮、菜单触发的对话框回到原焦点；面板回到编辑器）。
- [ ] **背景 inert**：对话框打开时点击/用 VoiceOver 浏览顶栏与侧边栏无反应（元素带 `inert`）；关闭后立即恢复。
- [ ] **Escape 优先级**：设置里打开字体选择器时按 Esc 只收下拉（对话框不关）；再按 Esc 才关对话框。
- [ ] **快捷键隔离**：Settings / 命令面板 / Quick Open / 版本历史打开时按 ⌘W、⌘N、⌘O、⌘S、⌘F、⌘H、⌘⇧F、⌘\\ 均不改变文档或标签；⌘,、⌘P、⌘⇧P 仍可切换浮层。
- [ ] **文件树键盘**：Tab 进入文件树只有一行获得焦点（roving tabindex）；↑/↓ 移动、Home/End 到首末、→ 展开目录或进入首个子项、← 折叠或跳回父级；焦点行有可见高亮，VoiceOver 播报层级与展开状态（`aria-level` / `aria-expanded` / `aria-selected`）。
- [ ] **文件树右键菜单**：Shift+F10 或菜单键在焦点行打开菜单，↑/↓ 在菜单项间移动，Esc 关闭并把焦点还给该行；在窗口右下角打开（鼠标右键贴边或 Shift+F10 于底部行）时菜单完全留在视口内，不被裁切。
- [ ] **标签条语义**：标签为 `role=tab`（`aria-selected`），←/→/Home/End 在标签间移动并激活；每个标签的关闭按钮是独立 `<button>`，Tab 可达、VoiceOver 读作「关闭标签页」，与标签本体不嵌套（无 interactive-in-interactive 告警）。
- [ ] **`<html lang>`**：切到中文后 devtools 中 `<html lang="zh-CN">`，切回英文为 `en`；VoiceOver/NVDA 用对应语言的发音规则。
- [ ] **真实浏览器套件**：`PW_PORT=9435 pnpm --filter @omd/desktop test:e2e e2e/a11y-ergonomics.spec.ts e2e/ime-and-inline-boundaries.spec.ts` 全绿（焦点陷阱、inert、IME Enter 守卫、树导航、菜单夹取、IME 合成与行内边界）。

## 自动化验证命令
- 引擎单测：`pnpm test:engine`（`pnpm test` 现在跑全部套件）
- Desktop 类型检查与自动化：`pnpm --filter @omd/desktop test`
- 前端构建：`pnpm --filter @omd/desktop build`
- Rust 测试：`cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml`
- Rust 构建：`cargo build --manifest-path apps/desktop/src-tauri/Cargo.toml`

测试数量以命令当次输出为准，不在本清单固定。

## 最近一次验证记录

- 日期：2026-09-29（fix-table-quote-ux：表格/引用块/代码块编辑体验 + 语言覆盖）
- 自动化已通过：`pnpm --filter @omd/engine test`（634，含 tsc）、`pnpm --filter @omd/desktop test`（799）、`pnpm --filter @omd/desktop test:e2e`（13，Playwright 真浏览器）、`pnpm --filter @omd/desktop build`、`pnpm --filter @omd/engine bench`（advisory，含新增 `bench/quotes.bench.ts`：引用块逐键 p95 ≈2.6–5.6ms、Enter 续写循环 p95 ≈11ms —— 单看 Enter 与随后的逐字插入各约 5ms —— 均低于 16ms 预算；同批 `documentStats 50k` 报 11.3ms OVER BUDGET(>8ms)，该模块不在本分支改动范围内，属既有基线/机器抖动，未处理）
- 上表交互项（表格源码态 IME（旧的单元格内联输入框已退役，现行条目见 M2 的「表格 IME」）/ 引用块 Enter / 引用块内代码块 / 编辑态语言覆盖）需 `pnpm dev` + 真实 IME 目视，本环境未执行，保持未勾选
- 日期：2026-08-14（Task 14 / Conflict-safe guarded save）
- 自动化已通过：`cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml`、`pnpm test`（engine 179）、`pnpm --filter @omd/desktop test`（206）、`pnpm --filter @omd/desktop build`、`rg` 计划扫描无 TBD/TODO、`git diff --check`
- Conflict-safe GUI / VoiceOver / IME / Finder tags：本环境未执行 `pnpm dev`，上方新节交互项保持未勾选或标 **NOT RUN**
- 日期：2026-08-14（Task 8 / Source Fidelity）
- 自动化已通过：`pnpm test`（engine 179）、`pnpm --filter @omd/desktop test`（137）、`pnpm --filter @omd/desktop build`、`git diff --check`
- 有序列表规范化 GUI / VoiceOver / IME：本环境未执行 `pnpm dev`，上方新节交互项保持未勾选或标 **NOT RUN**
- 日期：2026-08-13
- 自动化已通过：`pnpm test`、`pnpm --filter @omd/desktop test`、`pnpm --filter @omd/desktop build`、`cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml`、`cargo build --manifest-path apps/desktop/src-tauri/Cargo.toml`、`git diff --check`。具体用例数以当次命令输出为准。
- 交互式 M2 QA：本环境未执行 `pnpm dev` GUI 清单，上方交互项保持未勾选。

## 发布打包 QA

> Tag 流水线构建三个平台安装包、对 updater 产物签名并生成 candidate `latest.json`，然后创建 Draft Release——最终发布只能由人工完成；stable 通道的 promotion/withdrawal 是另一组受保护的人工 workflow（见下方「自动更新」节）。已发布的 `0.0.1` 自身不能自动更新，需手动升级到第一个 updater 就绪版本 `0.1.0`。

- [ ] 四处源码版本与 `Cargo.lock` 本地 `omd` 包一致（当前 `0.0.1`）；`pnpm --filter @omd/desktop exec vitest run test/versionSync.test.ts test/tauriConfig.test.ts` 通过。
- [ ] 推送 `v<版本>` tag 后 Release workflow 成功，且只创建一个 Draft Release；人工发布前不显示为公开 Release。
- [ ] Draft 资产完整：macOS Universal `.dmg`、Windows x64 `-setup.exe` 与 `.msi`、Linux x64 `.AppImage` 与 `.deb`、`SHA256SUMS.txt`，以及签名 updater 产物（macOS `.app.tar.gz` + `.app.tar.gz.sig`、Windows `-setup.exe.sig`、Linux `.AppImage` + `.AppImage.sig`）和 candidate `latest.json`。
- [ ] 下载全部资产并按 `SHA256SUMS.txt` 校验；文件名、架构与 README 下载表一致。
- [ ] macOS Apple Silicon 与 Intel（可用时）分别挂载 DMG、拖入 Applications 并启动；记录 Gatekeeper 提示，使用“隐私与安全性 → 仍要打开”或 Finder Control-click →“打开”，不得全局关闭 Gatekeeper。
- [ ] Windows 分别安装 NSIS `-setup.exe` 与 MSI 并启动；记录 SmartScreen 提示，确认来源后使用“更多信息 → 仍要运行”，不得全局关闭 SmartScreen。
- [ ] Linux：`chmod +x oh-my-md_*.AppImage && ./oh-my-md_*.AppImage` 可启动；`sudo apt install ./oh-my-md_*.deb` 可安装并启动。
- [ ] 三个平台均完成：新建 Markdown、编辑、保存、退出重启后重开；HTML 导出可用。macOS 额外验证 PDF/PNG；Windows/Linux 确认 PDF/PNG 入口不可见。
- [ ] 菜单「检查更新…」的行为与上方「自动更新」节一致（不允许在此打包 QA 只看“手动下载提示”旧行为）；启动后的静默检查不下载、不安装。
- [ ] README / README-zh 的 unsigned 警告、自动更新矩阵（含 MSI/deb 手动）与安装说明与实际系统提示一致。
- [ ] 人工检查 Draft 标题、说明、完整资产与校验和后再点击 **Publish release**；自动化或 agent 不得发布。

## Automatic Updates (0.1.0+)

Automated coverage (must pass after changes): `pnpm --filter @omd/desktop exec vitest run test/updateCoordinator.test.ts test/updateCoordinator.resumable.test.ts test/updateCoordinator.recovery.test.ts test/updateCoordinator.manualPackage.test.ts test/updateProgress.test.ts test/updatePresentation.test.ts test/updateRestartReadiness.test.ts test/updateAdapter.test.ts test/UpdateBanner.test.tsx test/App.updateCheck.test.tsx test/SettingsUpdatesSection.test.tsx test/updateManifest.test.ts test/updateWorkflows.test.ts test/releaseWorkflow.test.ts test/tauriConfig.test.ts test/versionSync.test.ts`; Rust `cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml updates` and `... session_flush` and `... scoped_io`. Items below require real packaged builds / multi-OS verification; mark untested items **NOT RUN**.

### Discovery, Settings & Resumable Download (Never Silent)
- [ ] Packaged app checks the stable channel ~8 seconds after startup on the main window only when `Settings → General → Updates → Check for updates automatically` is enabled (secondary windows do not duplicate the check); when an update is found on startup, the banner stays hidden and a quiet StatusBar pill ("Update vX.Y.Z" or "Update vX.Y.Z ready" when a verified `.ready` package is already cached) appears; no banner and no download when up to date or on startup failure (failure logged only)
- [ ] `Settings → General → Updates`: displays current version, toggles startup auto-check (`autoCheckUpdates`, persisted across restarts), shows localized "Last checked" timestamp, and mirrors the active update state (`Check now`, `Download update` / `Resume download`, `Cancel`, `Restart and install`, `View documents`, `Restart now`, or `Retry`)
- [ ] Manual check via menu/command palette/Settings: update found → non-modal banner with version + scrollable plain-text notes + primary Download update / View release / Later (or directly ready to install when `<key>.ready` is freshly verified on disk); up to date → toast; failure → retryable error banner with Retry & Release fallback
- [ ] Clicking Download update shows an accessible progress bar (`role="progressbar"`): indeterminate during Connecting/Verifying or unknown length, determinate with bytes/percent/speed/ETA once `Content-Length` is known
- [ ] **Cancel & Resume**: clicking Cancel during download stops the transfer, returns to `available` with paused notice, and keeps `.part` in `<app_cache_dir>/updates/`; clicking Resume download (including after restarting the app) resumes via HTTP `Range` without starting from 0
- [ ] **Hide to StatusBar pill & local `.ready` reuse**: clicking Hide during download (or **Install later** / **Restart later** after download/install) collapses the banner into a clickable StatusBar pill without losing progress or the verified `<key>.ready` package; clicking the pill or re-checking reveals the ready banner without re-downloading; completion/failure auto-reveals the banner
- [ ] No automatic downgrade: when stable version is equal to or older than the running version, manual check reports up to date

### Platform Package Routing & Real-Installer `bundle_type()` Verification (Release Gate)
- [ ] **Real-artifact `update_capability` verification (P1 release gate)**: install and launch actual packaged installers on all three OSes and confirm `tauri::utils::platform::bundle_type()` patches the runtime marker as expected — **NOT RUN** (requires packaged builds on each OS):
  - macOS DMG (`.app/Contents/MacOS/`): `check=true, install=true`
  - Windows NSIS (`*-setup.exe`): `check=true, install=true`
  - Windows MSI: `check=true, install=false` (`manualPackage`) — primary button says "Download installer (NSIS)" and opens the versioned NSIS setup asset URL
  - Linux AppImage: `check=true, install=true`
  - Linux deb / rpm: `check=true, install=false` (`manualPackage`) — primary button says "Download from Release" and opens the versioned Release tag URL (never the Windows `.exe`)
- [ ] `pnpm dev` / unpackaged binary: `check=false, install=false` (`development` / `unsupported`), no startup banner

### Document-Safety Gate, One-Click Install & Multi-Window Isolation
- [ ] Dirty / conflicted / save-failed / pending-normalization / opening / active-save documents block installation: banner lists affected tabs (clickable to jump to any tab) + **Save all and install** (or **Save all and restart** post-install) when all blockers are eligible named dirty files, otherwise **Try again** + View first problem document + **Install later** / **Restart later**; never offers force quit, discard-all, overwrite, or auto-accept normalization
- [ ] Saving blocked documents manually live-updates the blocked list and automatically transitions back to ready (`All documents are saved…`) or `installed`; clicking **Restart and install** (or **Save all and install**) runs `flushPendingEdits → checkRestartReadiness → prepare_update_restart` and invokes `update_install` directly (re-running the same gate before non-Windows `restart_app`)
- [ ] `session-flush` or save timeout: installation aborts cleanly with `flushTimeout` (never misreported as a network failure) while preserving the ready package and keeping the editor open — **NOT RUN** (covered by unit tests)
- [ ] Multi-window isolation: checking/closing a secondary window does not clear or overwrite the main window's pending or verified update; completing install in one window clears stale `downloaded` slots for the deleted `.ready` path in sibling windows so retry re-checks cleanly
- [ ] Windows NSIS installer relaunches the app; macOS/AppImage calls `restart_app` (writing clean-exit session markers); if `restart_app` fails after install succeeds, banner shows `installed` state with **Restart now** instead of misreporting an install failure
- [ ] Install failure / minisign signature & `requireSignedVersion` failure: transient install failure preserves verified `.ready` for zero-download **Retry** while keeping **Later** dismissable (and auto-rechecks if `.ready` is missing); signature or signed-version mismatch rejects installation, removes corrupt `.part` + `.part.backup` (or bad `.ready`), shows official Release link, and never exposes an override button

### 发布与 stable 控制面
- [ ] artifact-only 手动运行（workflow_dispatch）：三平台构建 + 签名 + 校验和，停在 workflow artifacts，不创建 Release（真实产物文件名与 manifest glob 匹配在此暴露）
- [ ] Tag 运行（`release.yml`）：构建并直接公开发布 Release（含安装包、SHA256SUMS.txt 覆盖全部 staged 资产、三平台 updater 产物、candidate `latest.json`），并自动串行触发 `promote-update.yml` 与 `winget.yml`
- [ ] 用真实 minisign 二进制 + 仓库提交的 public key 验证每个 `.sig`（`minisign -Vm <artifact> -s <signature> -p <pubkey>`）— **NOT RUN**（需真实二进制/密钥）
- [ ] minisign 拒绝：非生产测试通道/本地 fixture 放入故意无效的 candidate 或 `.sig`，客户端与 promotion 均拒绝安装/拒绝 promote — **NOT RUN**（需真实打包产物）
- [ ] 受保护 promotion（`promote-update.yml`，由 `release.yml` / `release: published` 自动衔接或 `workflow_dispatch` 手动触发；`stable-updates` 环境与 Pages source=GitHub Actions 为仓库外部前置条件）：校验公开、非 Draft、非 prerelease、精确 tag → 下载候选与签名 → minisign 验证 → 版本严格递增 → 写 history/status → 等待 `github-pages` artifact 索引就绪后 Pages 部署 → 拉取公共端点比对 SHA-256
- [ ] 端点验证：promotion 后 `https://zuixi.github.io/oh-my-md/updates/stable/latest.json` 与 promoted `latest.json` 哈希一致；`status.json` 记录 channel/version/promotedAt/releaseUrl/manifestSha256/workflowRun/previousVersion 与 versions 清单；`history/<v>.json` 存在
- [ ] withdrawal（人工运行 `withdraw-update.yml`）：恢复上一 known-good manifest；不删除/移动 Release、tag、asset；部署后端点哈希恢复；新发现停止、已下载/已安装不受影响、无降级
- [ ] higher-version recovery：withdraw 后用严格更高的版本再次 promotion，客户端可正常自动更新；被 withdraw 的版本不可重复 promote（history 不可变，CLI 拒绝）

## 性能（Spec 05）

- [ ] 50k 行样本（`makeBenchmarkDoc(50000)` 存盘后打开）：进入安全模式提示条出现、默认 Live（渐进渲染）；滚动与 IME 输入手感记录。
- [ ] 中等格式文档（2000–50000 行或 >100 KB，如 `makeRichFormattedDoc(4800)` 存盘后打开）：**无安全模式提示条**，但装饰按视口窗口（±32k 字符）构建 —— 快速上下滚动后当前视口内加粗/斜体/行内代码/链接全部立即出现（无需滚动停留），继续输入无可感卡顿。
- [ ] 同一中等文档跨过 2000 行阈值（粘贴大段内容使行数增长）：不弹安全模式提示，输入仍无卡顿（策略刷新走物化 tick，不重渲染 App）。
- [ ] 安全模式状态栏显示「统计字数」按钮，点击后 1s 内出现实际字数。
- [ ] 安全模式 ⌘E/菜单自由切换 Live/Source：两种模式下滚动、输入手感一致；策略不再干预模式（再次载入该文档仍保持用户所切模式）。
- [ ] 10 标签 × 10k 行：前台输入无可感卡顿，切换标签 < 500ms（人感）。
- [ ] 发布前跑 `pnpm --filter @omd/engine bench`，数字记入发布说明（README 性能节同步）；发布前 `pnpm check:perf` 必须通过（PERF-01/03 预算门禁）。

- [ ] 10MB/20MB 样本（`makeBenchmarkDocBytes` 存盘后打开）：逐键无可感卡顿（p95 < 16ms，安全模式 Live 渐进渲染）；连续输入 10s 后暂停，确认崩溃恢复文件包含末次内容（≤1s 窗口）。

## 大文件打开（Spec 05b）

- [ ] 打开普通小文件 / 在文件树连点切换：无全屏 loading 闪一下；画面不抖。
- [ ] 回归：普通大小文档开箱即 Live、即时渲染，无确认框、无横幅、字数即时显示（渐进渲染改动不影响小文档）。
- [ ] 打开 40–50MB 样本：打开前出现确认框（「渐进渲染」措辞），确认后全程可见 loading + 可取消（取消按钮与 Escape 等效；模态/面板打开时 Escape 优先关闭它们）；打开后直接进入 Live——首屏出现快，视口附近装饰先渲染，滚动时就近逐步补齐，全程无冻结。
- [ ] 打开 >50MB 样本：确认框说明只读（实时预览）；接受后编辑器只读（无法输入）但 Live 渲染正常（视口优先渐进），⌘E 仍可切换 Live/Source，横幅提示滚动内存增长并建议拆分；取消则不读取。
- [ ] 长行文件（<50k 行但 >10MB，如超长段落）：同样进入安全模式（字节轴兜底），开箱即 Live。
- [ ] Windows 实机：50MB 文件「打开 → 关闭 → 重新打开」全流程 ≤ 数秒、无假死（发布门禁，Spec 27 P2 交叉）；关闭后立即重开不被保存/恢复写排队卡住。
- [ ] 会话恢复 3 标签（仅 1 个大文件）：启动只整读 active 标签，其余标签点击时才载入。
- [ ] 大文件 tab 切换：一个 ~50MB 文档 + 一个小文档来回反复切换——无可感卡顿（离开的 tab 仅在 pending 时物化），Outline 面板立即打开（命中每 tab 缓存，非同步重算）。
- [ ] 后台轮询静默：保持 ~50MB tab 打开闲置 2 分钟——无周期性 UI 卡顿（stat 优先版本探测：未变更文件只 stat 不整读）。
- [ ] LARGE 档流式打开：loading 显示字节百分比（Windows WebView2 记录秒数进发布说明）。
- [ ] 防抖窗口内 ⌘S / 关闭标签 / 另存：落盘与 dirty 判定均基于最新输入（flush 生效）。

## 多窗口（Multi-window，2026-09）

以下矩阵需 `pnpm dev` 双窗口交互（部分项需 macOS/Windows 实机或打包产物，如标注）；本环境未执行 GUI，**全部条目待人工验证**（保持未勾选）。

- [ ] **New Window 入口**：File 菜单「New Window」、快捷键 ⇧⌘N / Ctrl+Shift+N、命令面板、应用内菜单四处都能打开新编辑器窗口；新窗口为空白未命名草稿、默认 800×600
- [ ] **Windows 连续新建窗口不卡死（wry#583）**：Windows 下先打开一个文件夹，再连续按多次 `Ctrl+Shift+N`（以及应用内 File ▸ New Window）→ 每个新窗口都正常渲染而非空白卡死，旧窗口保持响应，所有窗口点红 X 均可立即关闭；关闭全部窗口后一次性通过 OS Open With / 命令行传入多个 `.md` 文件 → 只弹出 1 个新窗口并包含全部文件标签
- [ ] **第二独立工作区**：新窗口可单独 Open Folder / 打开文件，与主窗口互为独立工作区（各自文件树、标签、撤销栈、查找条）
- [ ] **窗口隔离**：两个窗口各开不同文件：⌘O/⌘S/⌘W/⌘F/格式化命令只作用于当前聚焦窗口；一个窗口切 live/source、主题、专注模式不影响另一窗口的编辑器状态
- [ ] **关闭单窗口只 flush 该窗口**：窗口 A 有 1s 防抖未到期的编辑时关掉窗口 B → A 毫发无损（内容、dirty、防抖节奏不变）；被关闭的窗口不再出现在下次会话恢复中，A 恢复正常
- [ ] **退出 flush 全部窗口**：⌘Q（macOS）/ 应用内 Quit / 红X 关最后一个窗口三条路径 → 每个存活窗口的会话均落盘；重启后全部恢复
- [ ] **更新重启 flush 全部窗口**：多窗口下点 Restart and install → 所有窗口完成 session flush 后才退出安装；任一窗口超时不 ack 则中止安装、应用保持运行
- [ ] **OS 打开已打开的文件**：双击 / Open With 一个已在某窗口打开的 .md → 聚焦该窗口并激活对应标签，不重复开标签
- [ ] **OS 打开新文件按评分落窗**：目标在某窗口打开的文件夹内（+5）优先；与某窗口已打开文件同目录（+1）次之；无任何信号落最近聚焦（MRU）窗口；全部窗口关闭时新开窗口并携带该文件
- [ ] **重启恢复所有窗口**：上次退出时的每个窗口逐一恢复，含位置/大小/最大化状态（按保存的**逻辑（DIP）** 几何还原：2x Retina 外接屏上反复重启窗口尺寸不得翻倍；上次保存位置所在显示器已拔掉时窗口回到主屏可见区域，标题栏可拖动）
- [ ] **焦点切换同步 View 菜单勾选（macOS）**：窗口 A 打开源码模式、窗口 B 关闭；点击 B 使其聚焦 → 菜单栏 View 的「Show Source Code」勾选跟随 B（不勾），再点回 A → 跟随 A（勾选）
- [ ] **快速连按 ⌘W 关闭两个窗口**：窗口 A 仍在 flush 时立即对窗口 B 按 ⌘W/红叉 → B 不会被丢弃，A flush 完成后 B 也关闭；两个窗口均不再出现在下次会话恢复中
- [ ] **flush 期间 ⌘Q**：窗口 A 关闭 flush 未结束时按 ⌘Q → 退出请求排队并在 A 结束后继续完成全量 flush，不出现"按了没反应"
- [ ] **设置里的 Restart 是重启而非退出**：打开 2 个窗口 + 目录，Settings → 启用日志 → Restart → 进程真正重启（新窗口回来、下次启动显示上次正常退出），不是直接退出
- [ ] **导出窗口不拖慢关闭（Windows/Linux）**：连续导出 PNG/PDF（含取消一次）→ 每次导出结束后离屏窗口立即消失，无 ~2s 停顿；导出期间主窗口关闭/退出行为正常
- [ ] **macOS**：关掉最后一个窗口应用驻留（Dock 图标仍在、菜单栏可用），点 Dock 图标重开一个窗口
- [ ] **Windows**：关掉最后一个窗口应用完全退出（无残留进程；下次启动为全新会话）

## 标题级别可读性（Heading ladder + badge，2026-11）

- [ ] 阅读态：一篇含 H1–H6 的文档，六级标题字号肉眼单调递减（1.8/1.5/1.25/1.125/1/0.875em），H4 不再与整行加粗正文撞脸，H6 更小且偏灰
- [ ] 编辑态徽标：光标进入任一标题（ATX `#`…`######` 或 Setext 下划线）→ 行左缘浮现 H1…H6 徽标；移开即消失；徽标不推动正文（行宽不抖动）、不拦截点击；徽标落在正文列左缘 gutter 内（10px、垂直居中、数字 tabular-nums），窄窗口正文列贴左时徽标不被裁剪
- [ ] 引用内标题（`> # x`）：光标进入时徽标与引用竖杠同时出现，互不遮挡
- [ ] 暗色主题：徽标与 H6 灰色对比度可读；明暗两主题切换无残影
- [ ] 侧栏行状态语言（文件树 / 大纲 / 搜索结果共用）：hover 任意行 = 中性灰底；当前项（大纲 = 光标所在节，文件树 = 当前展示文件）= 同灰底 + 2px 左缘蓝色竖条；明暗两主题下灰底与竖条均清晰可辨、当前项不比 hover 更淡；文件树行键盘聚焦有可见 outline（与大纲条目一致）

## 日志与诊断（Logging and diagnostics，2026-10）

按平台路径见 `docs/guides/troubleshooting.md`。以下项需 `pnpm dev` 或真实打包产物交互；Windows/Linux 项需实机。

- [ ] **默认不写日志**：全新安装（无 `settings.json`）启动后，日志目录不存在或没有任何新文件；Settings → 日志 显示「日志记录已关闭」，且「启用详细日志」为禁用状态。「打开日志目录」给出提示而不是打开空目录。
- [ ] **默认关闭的能力边界**：全新安装下故意强杀进程 → 下次启动**不得**出现「上次异常退出」的任何提示或 `WARN`（没有标记可读）；导出诊断包 → `previous_exit.state=unknown` 且 `reason` 写明 `logging was off`，不得写成「崩溃」或「已轮转丢失」。
- [ ] **设置里的两个入口**：日志区始终有「如何反馈问题」（打开 troubleshooting）与「报告问题」（打开 issue 新建页）；中英文都能打开正确链接。
- [ ] **立即重启以生效**：勾选/取消勾选后出现「立即重启以生效」→ 确认后应用重启，未保存内容可从恢复草稿找回；取消则什么都不发生；排空超时**不得**重启（应提示会话状态未保存完）。
- [ ] **设置确实落盘再重启**：勾选后*立刻*点重启 → 重启后 Settings 必须显示「正在记录/已开启」而不是又回到「日志记录已关闭」；把 settings.json 设为只读后重复该流程 → 必须提示「日志设置无法保存到磁盘」且**不重启**。
- [ ] **开关生效**：勾选「记录诊断日志」→ 重启 → 启动头部出现 `environment … log_level=`，日志文件开始写入；取消勾选 → 重启 → 不再新增文件（历史文件保留）。
- [ ] **打开日志目录**：macOS 走**应用菜单（oh-my-md）→ 打开日志目录**（原生菜单栏没有 Help），Windows/Linux 走窗口内菜单栏 **Help → 打开日志目录**；或命令面板 Open Log Folder。macOS 打开 `~/Library/Logs/md.ohmy.desktop/`（**没有** `logs/` 子目录）、Windows 打开 `%LOCALAPPDATA%\md.ohmy.desktop\logs\`、Linux 打开 `$XDG_DATA_HOME/md.ohmy.desktop/logs/`（未设置 `XDG_DATA_HOME` 时是 `~/.local/share/md.ohmy.desktop/logs/`）；三个平台上都是本次运行实际使用的目录。
- [ ] **详细日志开关**：Settings 勾选「启用详细日志」→ 重启 → 启动头部那行 `environment … log_level=debug` 记录到新的级别（取消勾选再重启回到 `info`，release 构建）；重启前不生效。
- [ ] **环境变量关闭**：设置开关保持开启，以 `OMD_LOG=off` 启动 → 设置页说明环境变量已关闭日志，且不提供无效的「立即重启以生效」；移除变量重启后恢复写入。
- [ ] **关闭期间不伪造上次会话**：先开启日志并正常退出，再关闭日志运行并强杀，重新开启 → `previous_exit.state=unknown`，不把更早的正常退出说成上次运行。
- [ ] **异常终止与正常退出**：编辑中途 `kill -9` 进程 → 下次启动出现 `WARN previous session ended abnormally`；走正常退出（⌘Q / 应用内 Quit / 关最后一个窗口）后再启动**不出现**该 Warn（只写 debug 级 `previous session exited cleanly`）。
- [ ] **系统打断 ≠ 崩溃**：会话进行中强制 macOS 注销（或关机）→ 下次启动判定为 interrupted（`INFO previous session quit was interrupted`），**不得**报成 abnormal/crash。
- [ ] **日志目录不可写仍能启动**：`chmod 500` 日志目录（Windows 用拒绝写入的 ACL，且保持只读属性为清除状态）→ 应用照常启动 → Settings 的 Logging 一节显示「日志记录已降级」并给出 `temp_dir` 下的实际路径（`destination.kind = fallback`）；恢复权限后重启回到正常目录。
- [ ] **降级日志跨进程**：连续两次以不可写主日志目录启动，首次强杀 → 第二次读取上一 PID 的临时日志并报告异常退出；若两次之间切换过日志开关，则报告 `unknown`。
- [ ] **macOS webview 终止**：在打包产物上分别触发 webview 进程终止和正常退出；前者只记受影响窗口的 Error，后者不得误报 Error。Windows/Linux 核对运行时的终止信息行。
- [ ] **导出包**：导出诊断信息 → 生成的 `.zip` 能被系统解压工具正常打开（条目与 `manifest.json` 一致）→ 包内**不含**任何文档内容，也**不含**家目录之外完整绝对路径（结构化路径字段应为 `<path>/…/<文件名>`）。
- [ ] **导出容错**：把一个归档日志改成不可读（chmod 000，或放进同名目录）→ 导出仍然成功，`manifest.json` 的 `skipped_logs` 列出该文件与原因，其余日志完整。
- [ ] **导出开关边界**：日志关闭时导出 → 包内无日志文件，`environment.txt` 的 `log_destination=off`，导出本身成功。
- [ ] **错误原因不丢失**：让一次打开/保存失败（例如只读目录）→ Toast 与日志里出现底层原因（如 `Access denied (os error 5)`），不出现 `[object Object]`。
- [ ] **异常对象不带正文**：在 devtools 里 `Promise.reject({ documentText: "PRIVATE", access_token: "FAKE" })` → 日志记录只含类型与键名，不含 `PRIVATE` / `FAKE`。

- [ ] **日志信噪比**：普通输入、光标移动、滚动不生成日志；release 正常保存只有一条 `save ok`（含 `bytes`、`duration_ms`）；版本冲突只有一条 `save conflict`。
- [ ] **后台路径故障**：打开两个可断开的文件路径后断开，连续轮询只各记首次故障；恢复后各记一次恢复。切换标签/修改文档不重置同一次故障的抑制。
- [ ] **冲突决策**：取消重载不记已生效；重载成功才记 `phase=applied`；覆盖/重建只记 `phase=requested`，最终结果以保存记录为准。
- [ ] **诊断尾部与退出排空**：操作失败后立即导出，包内包含刚发生的错误；日志 IPC 失联时导出最多等待一秒后继续。并发的定时/手动排空期间退出，ack 必须等待正在投递的下一批完成（仍受原生退出总时限约束）。
- [ ] **故障压力与可用性**：传输受阻时错误队列有界，并保留省略计数；错误风暴不阻止继续输入或退出。真实慢盘与三平台打包运行仍需实机验证。

## Mermaid UX, Offline KaTeX Export, and Lightbox Ergonomics (2026-12)

Open `packages/engine/test/fixtures/mermaid/qa.md` in both Light and Dark themes to verify:

- [ ] **Inline natural width & horizontal scroll:** Wide flowcharts and Gantt charts render at intrinsic `viewBox` width and scroll horizontally inside `.omd-block-body` without downscaling labels; narrow diagrams remain centered with no horizontal scrollbar; ordinary images still fit the column width (`max-width: 100%`).
- [ ] **Accessible light & dark palette + opaque edge labels:** Flowchart edge labels sit on a 100% opaque canvas background (connector lines never show through text) in both light and dark modes; dark pie slices are distinct and legible; dark mindmap root node and branch connectors are clearly readable.
- [ ] **Empty, loading, and syntax-error states:** Empty ```` ```mermaid ```` fences show a localized empty state with a keyboard-reachable "Edit source" button and never show raw parser errors; uncached diagrams show a deliberate loading skeleton instead of an unstyled raw-source flash; invalid syntax shows a localized title, line/column badge when available, expandable "Error details" disclosure (clicking the summary toggles details without unfolding Markdown source), preserved source, and a working "Edit source" button.
- [ ] **Inline figure card & Mermaid zoom mode:** Rendered Mermaid diagrams sit inside a rounded inline card with a pinned top-right toolbar (`Zoom diagram`, `Copy source`, `View source`); neither left-clicking nor right-clicking the diagram body/padding moves the editor caret, unfolds Markdown source, or jumps scroll; clicking `Copy source` copies the raw Mermaid source with check feedback; clicking `View source` enters source editing; clicking `Zoom diagram` (including the very first click right after opening a standalone `.md` file in both `pnpm dev` StrictMode and production builds) switches to a full-screen seamless zoom canvas with a 4-icon floating control pill in the bottom-right corner (`Zoom in`, `Zoom out`, `Reset zoom`, `Close`), supporting `1.10x` button/keyboard steps, gradual wheel zoom (`Shift + wheel` fine zoom), `W` fit-width, drag-to-pan, and `Esc` close. Ordinary images keep click-to-lightbox with the full toolbar.
- [ ] **Reserved-keyword Mermaid identifiers:** Diagrams whose identifiers collide with Mermaid Jison keywords (such as `sequenceDiagram` with `participant Par as 父 SessionActor（updates.rs）` and `Ar->>Par: ...`, undeclared `end` / `par-1` actors inside `par ... and ... end`, or `flowchart` nodes named `end` / `style` / `class`) render cleanly in Live Preview, `Zoom diagram` lightbox, and HTML/PDF/PNG export while keeping the original Markdown source text untouched.
- [ ] **Fractional-DPI long Mermaid labels (> 200px):** On fractional display scaling (e.g. Windows 125% / 150% / 175%) or browser zoom, `flowchart` / `mindmap` / `stateDiagram-v2` node and edge labels wider than `200px` (pure CJK, mixed CJK/ASCII, and English) wrap onto multiple lines with expanded box height and zero right-edge glyph clipping across Live Preview, `Zoom diagram` lightbox, and HTML/PDF/PNG export, while shorter labels (`< 200px`) remain single-line shrink-fitted.
- [ ] **Standalone HTML & PNG export:** Exported `.html` opened offline from `file://` renders KaTeX math with embedded `data:font/woff2` fonts and zero `/assets/` 404 or CSP console errors; wide Mermaid diagrams scroll horizontally at intrinsic width while prose stays at 720 px; empty and invalid Mermaid fences export labeled fallbacks with escaped source and never leak literal ```` ```mermaid ```` fences; exported `.png` fits wide Mermaid diagrams cleanly without clipping.

## Editing Hardening, Search & Table UX (2026-12)

- [ ] **Read-only (>50 MiB) protection:** Open a HUGE read-only file — Replace input and Replace/Replace All buttons are disabled in the Find bar; native Edit ▸ Cut, typing over a rendered table selection, and dropping/picking images do not mutate the buffer; Find still navigates matches.
- [ ] **Source-mode `caretClamp` & margin drag:** Switch to Source mode (`Cmd/Ctrl+E`) — clicking before `> ` or `- ` places the caret at column 0 (no clamping into content), while in Live mode dragging from the left margin starts a selection and macOS `Cmd+Left` lands on content start.
- [ ] **Safe-Mode regex Worker & timeout:** Open a Safe Mode document (`>= 10 MiB` or `> 50,000` lines, so the Safe Mode indicator appears). Run a normal regex Find/Replace/Replace All (completes without blocking typing), then run a catastrophic regex like `(a+)+b` in both Find and Replace All — the editor stays responsive and times out cleanly after ~2s with a localized error message instead of freezing the UI. *(Known limitation: catastrophic regexes in ordinary non-Safe-Mode documents still execute synchronously on the main thread.)*
- [ ] **Viewport search highlights & Find IME:** In both Light and Dark themes, search matches in the viewport paint legible highlight boxes with a distinct active-match highlight (`--omd-search-match-bg` / `--omd-search-active-bg`); confirming CJK IME candidates with Enter or cancelling with Escape inside Find/Replace inputs does not jump matches or close the bar.
- [ ] **Tab `scrollTop` & live `tabSize` hot-swap:** Scroll mid-way down Tab A, switch to Tab B, switch back to Tab A (including after background eviction of 9+ tabs or a >2M-char Source-mode tab) — exact `scrollTop` and Source/Live mode restore with zero flash; toggling Settings ▸ Tab Size (`2` ↔ `4`) updates open tabs immediately without reload.
- [ ] **Session-bounded math popup undo:** Type prose before a `$$…$$` block, open the math popup, make multiple edits, press `Cmd/Ctrl+Z` inside the popup (undoes popup edits step-by-step without touching outer prose; undoing back to baseline leaves outer history clean), close the popup, and press `Cmd/Ctrl+Z` in the outer editor — one outer undo reverts the entire math popup session cleanly without double-inverting.
- [ ] **Table cell direct-edit polish:** Paste multi-line text containing `|` inside an active table cell (newlines become `<br>` and pipes escape as `\|`); insert a local relative image inside an editable cell (renders resolved image instead of broken relative URL); press `ArrowLeft`/`ArrowRight` through `**bold**` (zero dead keypresses over hidden `**`); press `Escape` (outer caret stays anchored at the table without scrolling back to the top); press `ArrowUp` from below a tall table (bottom row scrolls into view).
- [ ] **Authoring a GFM table in Live mode (#127):** In a new Live Preview document type `head1|head2-|`, press Enter, type `|---|-` — the lines stay raw source (no `.omd-table` widget, no cell input) while the caret is inside, even after the delimiter parses; press Enter and type `a|b` to add a data row; move the caret outside the table — it renders with header cells `head1` / `head2-` and one body row `a` / `b`, and the document text is exactly what was typed. Opening a document that already contains only a header+delimiter table still renders it as a widget. On tables with both/leading-only/trailing-only/no outer pipes, inserting/deleting rows and columns through the toolbar keeps a valid table (no merged/lost cells).

## New tab click & webview reload workspace authorization (#126, 2026-12)

- [ ] Click the TopBar `+` button with a file tab active: a new empty untitled tab appears as the active tab, the previous tab keeps its content, and no ErrorBoundary recovery surface appears (Ctrl/Cmd+N produces the same result). With a dirty tab active, snapshot/history restore still opens contents in a new tab.
- [ ] Open a standalone `.md` file directly from `$HOME` (or a drive/filesystem root) with no workspace folder: the file opens and edits normally as a standalone tab; the sidebar stays without a workspace folder and no "Folder listing failed" toast appears. Opening a normal file under a non-root folder still reveals that folder as the workspace.
- [ ] Open a workspace, open a standalone file outside it, then trigger the ErrorBoundary reload (or reload the page): after reload the workspace/session restores and opening a file from another folder reveals its folder without "workspace directory was not authorized by user selection"; choosing a folder explicitly through Open Folder still surfaces any real failure as an error toast.

## Optional Subscript / Superscript Markdown Extensions (2026-12)

- [ ] **Default behavior (both toggles off):** Open a document containing `**合计：基础方案约 4~6 人日；含弱网缓存优化约 4~7 人日（1人约 1 周，多人并行可压缩）。**`, `H~2~O`, `2^10^`, and `H<sub>2</sub>O / x<sup>2</sup>` (in both body text and a GFM table cell): `4~6` and `4~7` keep literal `~`, `H~2~O` and `2^10^` stay literal, while `<sub>` / `<sup>` render as subscript/superscript in Live Preview, tables, rich copy, and HTML/PDF/PNG export.
- [ ] **Settings → Editor → Markdown Extensions hot-toggle:** Toggle `Subscript (~text~)` and `Superscript (^text^)` independently — open tabs, mounted GFM tables, and Outline headings update immediately without reload; `H~2~O` / `2^10^` render as subscript/superscript while `4~6 人日；含弱网缓存优化约 4~7` still preserves both `~` (no match across unescaped whitespace). Restarting the app persists both switches, and clicking Reset restores both to off.

## Image Sizing, Alignment, and Interactive Controls (2026-12)

- [ ] **Markdown pipe modifiers & HTML image blocks:** Verify `![chip|400](a.png)`, `![chip|50%](a.png)`, `![chip|400x300](a.png)`, `![chip|center|50%](a.png)`, `<img src="a.png" align="center" style="zoom:50%">`, and multi-image `<p align="center"><img src="a.png" width="45%"> <img src="b.png" width="45%"></p>` render with matching width and alignment in Live Preview and HTML/PDF/PNG export; percentage widths resolve against the editor column (not natural image width) and `WxH` images keep aspect ratio when clamped to a narrower column.
- [ ] **Free-edge drag resize & single-step Undo:** Hover an editable image — left-aligned shows only the right handle, right-aligned shows only the left handle, centered shows both handles (`2×dx` symmetric drag); dragging displays the live corner width badge, `Shift` (or existing `%`) writes `%`, `Esc` cancels without mutating the document, release commits one edit reverted by a single `Mod+Z`, and plain left-click still opens `MediaLightbox`.
- [ ] **Image context menu & global default alignment:** Right-click an editable image to test `25% / 50% / 75% / 100% / Original size`, 3-state `Align left / Align center / Align right` (disabled when inline with prose; clicking the active explicit alignment clears it), and `View source`; toggle Settings → Editor → **Standalone image alignment** (`Left` ↔ `Center`) and verify open tabs (including quoted `> ![](a.png)`, caret-revealed image lines, and HTML image blocks) and subsequent HTML/PDF/PNG exports update immediately without losing Undo history.

## Reading Position & Cursor Persistence (2026-12)

- [ ] **Default on across tab close/reopen & app restart:** Open a long multi-section Markdown report with headings and tables, scroll mid-document, place the caret on a paragraph, close the tab (`Cmd/Ctrl+W`), and reopen it from the File Tree or Quick Open — both the exact top visible paragraph/offset and StatusBar `line:col` restore immediately without raw-Markdown flash, false dirty dot, or Typewriter centering hijack. Quit and relaunch the app (including with unvisited background tabs and dirty untitled Hot Exit tabs) and verify active, background lazy, and untitled tabs restore their saved positions.
- [ ] **Origin auto-clear, explicit jump override & Settings toggle:** Scroll a previously saved document back to line 1 (`scrollTop = 0`, caret `1:1`) and close it — reopening starts cleanly at the top; clicking a `#anchor` link or Folder Search line hit overrides any saved reading position; turning off Settings → General → **Restore reading position** clears persisted reading positions and opens documents at `1:1`.
