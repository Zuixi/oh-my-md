import { resolve } from "node:path"
import { describe, expect, it } from "vitest"
import {
  STYLES_CSS,
  declaredCustomProperties,
  readSourceTree,
  referencedCustomProperties,
  runtimeCustomProperties,
  themeBlock,
} from "./stylesCss"

const DESKTOP_SOURCES = readSourceTree(resolve(process.cwd(), "src"))
const ENGINE_SOURCES = readSourceTree(resolve(process.cwd(), "../../packages/engine/src"))

describe("theme token parity", () => {
  it("declares the same --omd-* palette in the light and dark theme blocks", () => {
    const light = [...declaredCustomProperties(themeBlock("light"))].sort()
    const dark = [...declaredCustomProperties(themeBlock("dark"))].sort()
    expect(light.filter(name => !dark.includes(name)), "declared only in the light theme").toEqual([])
    expect(dark.filter(name => !light.includes(name)), "declared only in the dark theme").toEqual([])
  })
})

describe("custom property definitions", () => {
  it("resolves every var(--omd-*) read in styles.css and TS sources to a declaration or a runtime writer", () => {
    const known = new Set([
      ...declaredCustomProperties(STYLES_CSS),
      ...runtimeCustomProperties(DESKTOP_SOURCES),
      ...runtimeCustomProperties(ENGINE_SOURCES),
    ])
    const reads = new Set([
      ...referencedCustomProperties(STYLES_CSS),
      ...referencedCustomProperties(DESKTOP_SOURCES),
      ...referencedCustomProperties(ENGINE_SOURCES),
    ])
    expect([...reads].filter(name => !known.has(name)).sort()).toEqual([])
  })

  it("ignores comments, reads, deletes, and readonly type keys when scanning custom properties", () => {
    const css = "/* --omd-commented: #fff; var(--omd-dead) */ .a { --omd-live: 1px; color: var(--omd-live); }"
    expect([...declaredCustomProperties(css)]).toEqual(["--omd-live"])
    expect([...referencedCustomProperties(css)]).toEqual(["--omd-live"])

    const ts = [
      'el.style.setProperty("--omd-written", "1")',
      'const style = { "--omd-keyed": 2 }',
      "const deco = `--omd-templated: ${depth}`",
      'type Style = { readonly "--omd-type-only": number }',
      'el.style.getPropertyValue("--omd-read")',
      'el.style.removeProperty("--omd-removed")',
      'const color = "var(--omd-css-read)"',
      "// `--omd-comment-writer` var(--omd-comment-read)",
      "/* `--omd-block-comment` var(--omd-block-read) */",
    ].join("\n")
    expect([...runtimeCustomProperties(ts)].sort()).toEqual(["--omd-keyed", "--omd-templated", "--omd-written"])
    expect([...referencedCustomProperties(ts)]).toEqual(["--omd-css-read"])
  })

  it("defines locale-ordered CJK font stacks and Windows Kana fallback", () => {
    expect(STYLES_CSS).toContain('font-family: "OMD Windows Kana";')
    expect(STYLES_CSS).toContain("unicode-range: U+3040-30FF, U+31F0-31FF, U+FF66-FF9F;")
    expect(STYLES_CSS).toContain('html[lang="ja"],\nhtml[lang^="ja-"] {\n  --omd-cjk-font-family: "Hiragino Sans"')
    expect(STYLES_CSS).toContain('html[lang="ko"],\nhtml[lang^="ko-"] {\n  --omd-cjk-font-family: "Apple SD Gothic Neo"')
    expect(STYLES_CSS).toContain(
      '--omd-ui-font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "OMD Windows Kana", var(--omd-cjk-font-family), sans-serif;',
    )
    expect(STYLES_CSS).toContain(
      'font-family: var(--omd-font-family, -apple-system, "Segoe UI", "OMD Windows Kana", var(--omd-cjk-font-family), sans-serif);',
    )
  })
})
