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

// A missing CSS custom property never throws: `var(--omd-x, fallback)` quietly
// paints the fallback and `var(--omd-x)` resets the property, so a typo or a
// token added to only one theme ships as a silent visual regression (the same
// failure class as #130's unstyled outline levels). These gates make both
// mistakes fail at test time.
const DESKTOP_SOURCES = readSourceTree(resolve(process.cwd(), "src"))
const ENGINE_SOURCES = readSourceTree(resolve(process.cwd(), "../../packages/engine/src"))

describe("theme token parity", () => {
  it("declares the same --omd-* palette in the light and dark theme blocks", () => {
    // Theme-independent tokens belong in the standalone :root block, so any
    // name present in only one theme block is a missing theme value.
    const light = [...declaredCustomProperties(themeBlock("light"))].sort()
    const dark = [...declaredCustomProperties(themeBlock("dark"))].sort()
    expect(light.filter(name => !dark.includes(name)), "declared only in the light theme").toEqual([])
    expect(dark.filter(name => !light.includes(name)), "declared only in the dark theme").toEqual([])
  })
})

describe("custom property definitions", () => {
  it("resolves every var(--omd-*) read in styles.css and TS sources to a declaration or a runtime writer", () => {
    // Runtime writers are derived from the code that sets them (settings,
    // sidebar resizer, list depth, outline level), never from a hand-kept list.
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

  it("recognizes runtime writers without treating var() reads as writes", () => {
    const source = [
      'el.style.setProperty("--omd-written", "1")',
      'const style = { "--omd-keyed": 2 }',
      "const deco = `--omd-templated: ${depth}`",
      'const color = "var(--omd-read-only)"',
    ].join("\n")
    expect([...runtimeCustomProperties(source)].sort()).toEqual(["--omd-keyed", "--omd-templated", "--omd-written"])
  })
})
