---
title: Custom CSS Themes
description: Customize oh-my-md colors, syntax highlighting, cursor, and selection using the public --omd-* CSS tokens.
---

oh-my-md exposes a stable set of CSS custom properties scoped to `html[data-theme="dark"]` and `html[data-theme="light"]`. Open **Settings → Appearance → Custom CSS** in the desktop app to override any of them without breaking layout invariants.

## Core tokens

| Token | Purpose |
| --- | --- |
| `--omd-bg` | Editor canvas background |
| `--omd-fg` | Primary text color |
| `--omd-link` | Links, footnotes, and list markers |
| `--omd-cursor` | Text caret color |
| `--omd-selection-bg` | Focused selection background (use opaque colors) |
| `--omd-selection-bg-unfocused` | Unfocused selection background |
| `--omd-syn-*` | Inline editing syntax palette (`keyword`, `string`, `number`, `comment`, `function`, `definition`, `type`, `tag`, `attribute`, `punctuation`) |

## Example: warm paper light theme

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

> **Tip:** Keep `--omd-selection-bg` opaque rather than translucent (`rgba`), because overlapping selection bands in CodeMirror double-paint darker when transparent.
