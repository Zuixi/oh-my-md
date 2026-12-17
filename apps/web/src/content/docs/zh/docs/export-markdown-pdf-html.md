---
title: 导出 Markdown 为 PDF、HTML 与 PNG
description: 了解如何使用 oh-my-md 在 macOS、Windows 与 Linux 上一键导出三端一致的自包含 HTML、分页原生 PDF 与 1x/2x/3x 高清 PNG。
---

很多跨平台 Markdown 编辑器的导出体验参差不齐——要么不同系统排版不一致，要么为了导出一份 PDF 还得额外折腾命令行工具链。

oh-my-md 坚持一条跨平台导出原则：**自包含 HTML、分页原生 PDF 与 PNG 在 macOS、Windows、Linux 三端全部开箱即用**，并与实时预览保持 1:1 一致。

## 支持的导出格式

| 格式 | 适用场景 | 关键特性 |
| --- | --- | --- |
| **HTML** | 邮件、IM 分享、离线归档 | 单文件自包含 `.html`，自动内联样式与本地图片 |
| **PDF** | 打印、正式评审、对外交付 | 分页原生 PDF，支持纸张尺寸、边距、页眉与页码配置 |
| **PNG** | 幻灯片、社交媒体、聊天长图 | 支持 `1x`、`2x`、`3x` 清晰度，完整保留高亮、公式与图表 |

## 先在浏览器里体验 HTML 导出

如果你只想临时把一段 Markdown 转成干净的正文片段或独立 `.html` 文件，可以直接使用免费的[在线 Markdown 转 HTML 工具](/zh/tools/markdown-to-html)。它基于同一套渲染引擎，100% 在你的浏览器本地运行。

## 导出内容完整保留

- CommonMark 与 GFM 排版、表格与任务列表
- Shiki 代码块语法高亮
- KaTeX 行内与块级数学公式
- Mermaid 图表
- `==高亮==`、`<u>下划线</u>` 与脚注
- 当前主题配色（包括你配置的[自定义 CSS 主题](/zh/docs/custom-themes)变量）

## 让 PDF 排版更精致的建议

- **导出前检查超宽表格**：列数非常多的表格建议使用横向页面或精简列宽文案。
- **避免给图片写死超大像素宽度**，让图片在设定的页边距内自动等比缩放。
- **需要 DOCX / EPUB / LaTeX？** oh-my-md 专注做好 HTML、PDF 与 PNG；由于你的 `.md` 源码完全干净，需要更多格式时可直接用 Pandoc 转换。

## 延伸阅读

- [在线 Markdown 转 HTML 工具](/zh/tools/markdown-to-html)
- [自定义 CSS 主题](/zh/docs/custom-themes)
- [下载 oh-my-md](/zh/download)
