import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { describe, expect, it } from "vitest"
import { STYLES_CSS } from "./stylesCss"

const INLINE_TS = readFileSync(
  resolve(process.cwd(), "../../packages/engine/src/decorations/inline.ts"),
  "utf8",
)

function inlineFoldClasses(source: string): string[] {
  const names = new Set<string>()
  for (const match of source.matchAll(/\bfoldPair\([^)]*,\s*["'](omd-[a-z0-9-]+)["']\)/g)) {
    names.add(match[1])
  }
  return [...names].sort()
}

describe("inline mark stylesheet coverage", () => {
  it("defines a desktop CSS rule for every engine foldPair mark class", () => {
    const classes = inlineFoldClasses(INLINE_TS)
    expect(classes.length).toBeGreaterThan(0)
    const missing = classes.filter(
      name => !new RegExp(`\\.editor-host\\s+\\.${name}\\b[^{]*\\{`).test(STYLES_CSS),
    )
    expect(missing).toEqual([])
  })
})
