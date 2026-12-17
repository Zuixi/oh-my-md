---
title: 入门指南
description: 安装 oh-my-md，掌握实时预览与源码模式切换、表内直编、大文档工作流与全平台导出。
---

**oh-my-md** 是一款免费、开源（Apache-2.0）、纯本地的桌面 Markdown 编辑器。实时预览直接投影在你的原始 `.md` 字节之上，除非你主动修改，否则文件与 Git diff 保持完全不变。

## 安装

前往 [下载页](/zh/download) 获取对应系统的最新安装包：

- **macOS**：Universal `.dmg`（同时支持 Apple Silicon 与 Intel）
- **Windows**：NSIS `-setup.exe`（x64，约 7 MB）或运行 `winget install Zuixi.oh-my-md`
- **Linux**：`.AppImage`（便携版，支持应用内更新）或 `.deb`（Debian / Ubuntu）

> **未签名提示**：当前版本尚未代码签名。请参考 [首次打开指引](/zh/download#unsigned) 安全放行，切勿全局关闭 Gatekeeper 或 SmartScreen。`0.1.0+` 的应用内自动更新已通过内置 minisign 公钥校验签名。

## 快速上手

1. **单文件优先，文件夹就绪。** 双击任意 `.md` 即可打开，无需强制建库。打开文件夹即可使用虚拟化文件树、快速打开（`⌘P` / `Ctrl+P`）、全局搜索（`⇧⌘F` / `Ctrl+Shift+F`）、全文档大纲与多标签页。
2. **随时切换实时 ⇄ 源码（`⌘E` / `Ctrl+E`）。** 常规文档切换耗时低于 1 ms（20 MB 文档约 6 ms p95），绝不改动源码字节。
3. **表格单元格直接编辑。** 点击渲染后的任意单元格即可就地编辑，以字节最小化补丁写回源码；支持从 Notion、飞书、Word 和网页智能粘贴（含合并单元格）。
4. **三端一致导出。** 在 macOS、Windows 与 Linux 上均支持导出单文件 HTML、分页原生 PDF（可配纸张、边距、标题分页与页眉页码）及 1x/2x/3x 高清 PNG。

## 继续阅读

<div class="manual-index not-content">
  <a href="/zh/docs/keyboard-shortcuts">
    <strong>快捷键参考 →</strong>
    <span>覆盖全平台的编辑格式化与应用级快捷键列表。</span>
  </a>
  <a href="/zh/docs/custom-themes">
    <strong>自定义 CSS 主题 →</strong>
    <span>通过公开 --omd-* 变量自由定制亮/暗配色与光标选区。</span>
  </a>
  <a href="/zh/docs/troubleshooting">
    <strong>日志与故障排查 →</strong>
    <span>按需开启诊断日志、定位日志目录与导出脱敏排错包。</span>
  </a>
  <a href="/zh/docs/windows-installer">
    <strong>Windows 安装包策略 →</strong>
    <span>单一 NSIS 安装器、旧版 MSI 迁移与 WinGet 分发说明。</span>
  </a>
  <a href="/zh/docs/git-diff-clean-markdown">
    <strong>保持 Git Diff 干净 →</strong>
    <span>了解字节级投影如何避免 PR 出现无关格式改写。</span>
  </a>
  <a href="/zh/docs/large-markdown-files">
    <strong>大文档流畅编辑 →</strong>
    <span>10 MB 视口窗口化预览、20 MB 源码档位与实用建议。</span>
  </a>
  <a href="/zh/docs/export-markdown-pdf-html">
    <strong>导出 PDF / HTML / PNG →</strong>
    <span>三端一致的导出格式说明与排版打印技巧。</span>
  </a>
  <a href="/zh/tools/markdown-cheat-sheet">
    <strong>Markdown 语法速查表 →</strong>
    <span>可一键复制并在线试运行的交互式语法参考。</span>
  </a>
</div>
