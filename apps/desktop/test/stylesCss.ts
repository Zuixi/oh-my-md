import { readdirSync, readFileSync } from "node:fs"
import { join, resolve } from "node:path"

/**
 * The desktop stylesheet as one shared test fixture. CSS contract tests read
 * rules and theme blocks through these helpers, so selector matching and
 * custom-property parsing have a single definition instead of a private regex
 * copy per test file. Line endings are normalized so `\n`-anchored block
 * patterns behave the same on Windows checkouts.
 */
export const STYLES_CSS = readFileSync(resolve(process.cwd(), "src/styles.css"), "utf8").replace(/\r\n/g, "\n")

export type Theme = "light" | "dark"

/**
 * Bodies of every rule whose selector text ends with `selector` right before
 * `{`. With `inSelectorList`, `selector` may also lead a comma-separated list
 * (`selector, other { … }`).
 */
export function ruleBodies(selector: string, options?: { readonly inSelectorList?: boolean }): string[] {
  const list = options?.inSelectorList ? "(?:\\s*,[^{]*)?" : ""
  const pattern = new RegExp(`${escapeRegExp(selector)}${list}\\s*\\{([^}]*)\\}`, "g")
  const bodies = [...STYLES_CSS.matchAll(pattern)].map(match => match[1])
  if (bodies.length === 0) throw new Error(`missing styles.css rule for ${selector}`)
  return bodies
}

/** The last matching rule body: later rules win the cascade at equal specificity. */
export function lastRuleBody(selector: string): string {
  const bodies = ruleBodies(selector)
  return bodies[bodies.length - 1]
}

/** Body of the top-level block whose exact selector text starts a line. */
export function topLevelBlock(selectorText: string): string {
  const match = new RegExp(`(?:^|\\n)${escapeRegExp(selectorText)}[ \\t]*\\{([\\s\\S]*?)\\n\\}`).exec(STYLES_CSS)
  if (!match) throw new Error(`missing styles.css block for ${selectorText}`)
  return match[1]
}

/** The palette block for one theme (`:root,\nhtml[data-theme="light"]` / `html[data-theme="dark"]`). */
export function themeBlock(theme: Theme): string {
  return topLevelBlock(theme === "light" ? ':root,\nhtml[data-theme="light"]' : 'html[data-theme="dark"]')
}

/** `--omd-*` custom properties declared (`--omd-x: …`) in a CSS text. */
export function declaredCustomProperties(css: string): Set<string> {
  return new Set([...css.matchAll(/(--omd-[a-z0-9-]+)\s*:/g)].map(match => match[1]))
}

/** `--omd-*` custom properties read through `var(--omd-x…)` in a text. */
export function referencedCustomProperties(text: string): Set<string> {
  return new Set([...text.matchAll(/var\(\s*(--omd-[a-z0-9-]+)/g)].map(match => match[1]))
}

/**
 * `--omd-*` custom properties written at runtime by TS sources: a string
 * literal that *starts* with the property name (`setProperty("--omd-x")`,
 * `{ "--omd-x": v }`, `` `--omd-x: ${v}` ``). `"var(--omd-x)"` reads are not
 * writes and are excluded by construction.
 */
export function runtimeCustomProperties(source: string): Set<string> {
  return new Set([...source.matchAll(/["'`](--omd-[a-z0-9-]+)/g)].map(match => match[1]))
}

/** Concatenated TS/TSX sources under `dir` (recursive), for cross-file scans. */
export function readSourceTree(dir: string): string {
  return readdirSync(dir, { withFileTypes: true, recursive: true })
    .filter(entry => entry.isFile() && /\.tsx?$/.test(entry.name))
    .map(entry => readFileSync(join(entry.parentPath, entry.name), "utf8"))
    .join("\n")
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}
