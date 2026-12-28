import { readdirSync, readFileSync } from "node:fs"
import { join, resolve } from "node:path"

export const STYLES_CSS = readFileSync(resolve(process.cwd(), "src/styles.css"), "utf8").replace(/\r\n/g, "\n")

export type Theme = "light" | "dark"

const TS_COMMENT_OR_STRING_RE =
  /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\/\*[\s\S]*?\*\/|\/\/[^\n]*/g
const RUNTIME_WRITE_RE =
  /\bsetProperty\(\s*["'](--omd-[a-z0-9-]+)["']|(?<!\breadonly\s+)["'](--omd-[a-z0-9-]+)["']\s*:|`[^`]*?(--omd-[a-z0-9-]+)\s*:/g

export function ruleBodies(selector: string, options?: { readonly inSelectorList?: boolean }): string[] {
  const list = options?.inSelectorList ? "(?:\\s*,[^{]*)?" : ""
  const pattern = new RegExp(`${escapeRegExp(selector)}${list}\\s*\\{([^}]*)\\}`, "g")
  const bodies = [...STYLES_CSS.matchAll(pattern)].map(match => match[1])
  if (bodies.length === 0) throw new Error(`missing styles.css rule for ${selector}`)
  return bodies
}

export function lastRuleBody(selector: string): string {
  const bodies = ruleBodies(selector)
  return bodies[bodies.length - 1]
}

export function topLevelBlock(selectorText: string): string {
  const pattern = new RegExp(`(?:^|(?<!,)\\n)${escapeRegExp(selectorText)}[ \\t]*\\{([\\s\\S]*?)\\n\\}`, "g")
  const matches = [...STYLES_CSS.matchAll(pattern)]
  if (matches.length !== 1) {
    throw new Error(`expected 1 styles.css block for ${selectorText}, found ${matches.length}`)
  }
  return matches[0][1]
}

export function themeBlock(theme: Theme): string {
  return topLevelBlock(theme === "light" ? ':root,\nhtml[data-theme="light"]' : 'html[data-theme="dark"]')
}

export function declaredCustomProperties(css: string): Set<string> {
  return new Set([...stripCssComments(css).matchAll(/(--omd-[a-z0-9-]+)\s*:/g)].map(match => match[1]))
}

export function referencedCustomProperties(text: string): Set<string> {
  return new Set([...stripComments(text).matchAll(/var\(\s*(--omd-[a-z0-9-]+)/g)].map(match => match[1]))
}

export function runtimeCustomProperties(source: string): Set<string> {
  const result = new Set<string>()
  for (const match of stripComments(source).matchAll(RUNTIME_WRITE_RE)) {
    const name = match[1] ?? match[2] ?? match[3]
    if (name) result.add(name)
  }
  return result
}

export function readSourceTree(dir: string): string {
  return readdirSync(dir, { withFileTypes: true, recursive: true })
    .filter(entry => entry.isFile() && /\.tsx?$/.test(entry.name))
    .map(entry => readFileSync(join(entry.parentPath, entry.name), "utf8"))
    .join("\n")
}

function stripCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, "")
}

function stripComments(source: string): string {
  return source.replace(TS_COMMENT_OR_STRING_RE, match => (match.startsWith("/") ? "" : match))
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}
