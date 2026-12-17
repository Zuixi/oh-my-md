---
title: 自定义 CSS 主题
description: 通过公开的 --omd-* CSS 变量自定义 oh-my-md 的亮/暗双主题、光标、选区与代码语法配色。
---

oh-my-md 通过 `html[data-theme="dark"]` 与 `html[data-theme="light"]` 暴露了一组稳定的 CSS 自定义属性。在桌面端打开 **设置 → 外观 → 自定义 CSS**，即可在不破坏排版不变量的前提下自由定制配色。

## 常用公开变量

| 变量名 | 用途 |
| --- | --- |
| `--omd-bg` | 编辑器画布背景色 |
| `--omd-fg` | 正文主文字色 |
| `--omd-link` | 链接、脚注与列表符号颜色 |
| `--omd-cursor` | 光标颜色 |
| `--omd-selection-bg` | 聚焦态选区背景色（建议使用不透明颜色） |
| `--omd-selection-bg-unfocused` | 失焦态选区背景色 |
| `--omd-syn-*` | 编辑态代码语法色板（`keyword`、`string`、`number`、`comment`、`function`、`definition`、`type`、`tag`、`attribute`、`punctuation`） |

## 示例：暖纸亮色 + 深岩暗色

```css
html[data-theme="light"] {
  --omd-bg: #f8f5ee;
  --omd-fg: #22201c;
  --omd-link: #0057d9;
  --omd-cursor: #0057d9;
  --omd-selection-bg: #d9e6ff;
  --omd-selection-bg-unfocused: #e5e1d8;
}

html[data-theme="dark"] {
  --omd-bg: #141619;
  --omd-fg: #e9ecf1;
  --omd-link: #6cb2ff;
  --omd-cursor: #6cb2ff;
  --omd-selection-bg: #23436b;
}
```

> **提示**：请为 `--omd-selection-bg` 使用不透明色值（避免半透明 `rgba`），否则 CodeMirror 选区重叠区域会出现二次叠加变深的问题。
