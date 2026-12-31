export const EXPORT_BODY_CSS = `:root {
  --omd-export-cjk-font: "PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC", "Hiragino Sans", "Yu Gothic UI", "Meiryo", "Noto Sans CJK JP", "Apple SD Gothic Neo", "Malgun Gothic", "Noto Sans CJK KR";
}
html[lang="ja"],
html[lang^="ja-"] {
  --omd-export-cjk-font: "Hiragino Sans", "Yu Gothic UI", "Meiryo", "Noto Sans CJK JP", "PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC", "Apple SD Gothic Neo", "Malgun Gothic", "Noto Sans CJK KR";
}
html[lang="ko"],
html[lang^="ko-"] {
  --omd-export-cjk-font: "Apple SD Gothic Neo", "Malgun Gothic", "Noto Sans CJK KR", "PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC", "Hiragino Sans", "Yu Gothic UI", "Meiryo", "Noto Sans CJK JP";
}
body {
  max-width: 720px;
  margin: 0 auto;
  padding: 24px;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, var(--omd-export-cjk-font), sans-serif;
  font-size: 16px;
  line-height: 1.6;
  color: #1f2328;
  word-wrap: break-word;
}
html[data-omd-theme="dark"] { background: #0d1117; }
html[data-omd-theme="dark"] body { color: #e6edf3; background: #0d1117; }
html[data-omd-theme="dark"] a { color: #58a6ff; }
html[data-omd-theme="dark"] code,
html[data-omd-theme="dark"] pre,
html[data-omd-theme="dark"] blockquote,
html[data-omd-theme="dark"] table { background: #161b22; }
html[data-omd-theme="dark"] code,
html[data-omd-theme="dark"] pre { color: #e6edf3; }
html[data-omd-theme="dark"] th,
html[data-omd-theme="dark"] td { border-color: #30363d; }
html[data-omd-theme="dark"] blockquote { border-left-color: #30363d; color: #8b949e; }
h1, h2, h3, h4, h5, h6 {
  line-height: 1.25;
  margin: 1.4em 0 0.6em;
  font-weight: 600;
}
h1 { font-size: 1.9em; }
h2 { font-size: 1.5em; }
h3 { font-size: 1.25em; }
h4 { font-size: 1.05em; }
h5, h6 { font-size: 0.95em; }
p { margin: 0 0 1em; }
a { color: #0969da; text-decoration: none; }
a:hover { text-decoration: underline; }
code {
  font-family: ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, monospace;
  font-size: 0.9em;
  padding: 0.2em 0.4em;
  border-radius: 4px;
  background: #f3f4f6;
}
pre {
  padding: 12px 14px;
  border-radius: 6px;
  overflow-x: auto;
  background: #f3f4f6;
}
pre code { padding: 0; background: none; font-size: 0.875em; }
blockquote {
  margin: 0 0 1em;
  padding: 0 1em;
  border-left: 4px solid #d0d7de;
  color: #57606a;
}
table {
  border-collapse: collapse;
  margin: 0 0 1em;
  width: 100%;
}
th, td {
  border: 1px solid #d0d7de;
  padding: 6px 12px;
  text-align: left;
}
img { max-width: 100%; height: auto; }
.omd-image-line--center { text-align: center; }
.omd-image-line--right { text-align: right; }
ul, ol { padding-left: 1.6em; margin: 0 0 1em; }
hr { border: none; border-top: 1px solid #d0d7de; margin: 2em 0; }
.omd-task-checkbox { margin: 0 0.4em 0 -1.2em; vertical-align: middle; }
.omd-code-block { margin: 0 0 1em; }
.omd-code-block pre { margin-top: 0; border-top-left-radius: 0; border-top-right-radius: 0; }
.omd-code-title { font-family: ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, monospace; font-size: 0.8em; color: #57606a; background: #e8ecef; padding: 4px 12px; border-top-left-radius: 6px; border-top-right-radius: 6px; }
html[data-omd-theme="dark"] .omd-code-title { color: #8b949e; background: #21262d; }
.omd-fn-ref a { text-decoration: none; }
.omd-fn-def { font-size: 0.9em; margin: 0.5em 0; padding-left: 1.4em; text-indent: -1.4em; }
.omd-fn-label { font-weight: 600; margin-right: 0.3em; }
.omd-mermaid {
  margin: 1em 0;
  overflow-x: auto;
  text-align: center;
}
html[data-omd-theme="dark"] .omd-mermaid {
  background: #1e1e1e;
  border-radius: 6px;
  padding: 8px 12px;
  box-sizing: border-box;
}
body > .omd-mermaid {
  width: min(max-content, calc(100vw - 48px));
  max-width: calc(100vw - 48px);
  position: relative;
  left: 50%;
  transform: translateX(-50%);
}
.omd-mermaid svg {
  max-width: none;
  height: auto;
  display: inline-block;
  word-break: normal;
  overflow-wrap: normal;
}
.omd-mermaid-fallback {
  margin: 1em 0;
  padding: 10px 14px;
  border-radius: 6px;
  border: 1px solid #d0d7de;
  background: #f6f8fa;
  color: #57606a;
  font-size: 0.9em;
}
.omd-mermaid-error {
  border-color: #f5c2c7;
  background: #fff5f5;
  color: #842029;
}
.omd-mermaid-error summary {
  font-weight: 600;
  cursor: pointer;
}
.omd-mermaid-error pre {
  margin: 8px 0 0;
  color: #1f2328;
}
html[data-omd-theme="dark"] .omd-mermaid-fallback {
  border-color: #30363d;
  background: #161b22;
  color: #8b949e;
}
html[data-omd-theme="dark"] .omd-mermaid-error {
  border-color: #6e2b2f;
  background: #2b1619;
  color: #ffa198;
}
html[data-omd-theme="dark"] .omd-mermaid-error pre {
  color: #e6edf3;
}
@media print {
  body > .omd-mermaid {
    width: auto;
    max-width: 100%;
    left: auto;
    transform: none;
    overflow: visible;
  }
  .omd-mermaid svg {
    max-width: 100%;
    height: auto;
  }
}`
