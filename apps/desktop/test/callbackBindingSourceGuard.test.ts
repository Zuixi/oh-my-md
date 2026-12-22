import { readdirSync, readFileSync, statSync } from "node:fs"
import { join, relative, resolve, sep } from "node:path"
import { describe, expect, it } from "vitest"

/**
 * Source guard for #126: passing a parameterized function directly to a
 * zero-argument callback prop lets React hand it the click event. `newTab`
 * received that MouseEvent as its optional `contents`, so opening a tab
 * crashed in the editor. `newTab` must stay parameterless; restoring contents
 * uses the explicitly named `newTabWithContents`.
 */

const SOURCE_ROOT = resolve(import.meta.dirname, "..")

function sourceFiles(root: string): string[] {
  const out: string[] = []
  for (const name of readdirSync(root)) {
    const full = join(root, name)
    if (statSync(full).isDirectory()) out.push(...sourceFiles(full))
    else if (/\.(ts|tsx)$/.test(name)) out.push(full)
  }
  return out
}

/** A bare event-handler binding of the kind React calls with a MouseEvent. */
const DIRECT_HANDLER_BINDING = /\bon(?:Click|NewTab)=\{\s*(?:props\.)?(?:newTab|onNewTab)\s*\}/
const PARAMETERIZED_NEW_TAB = /\bnewTab\s*:\s*\(\s*[A-Za-z_$]/
const CONTENTS_BOUND_TO_NEW_TAB = /\bonNewTab=\{[^}]*newTabWithContents/

function offenders(root: string): string[] {
  const found: string[] = []
  for (const file of sourceFiles(root)) {
    const rel = relative(SOURCE_ROOT, file).split(sep).join("/")
    readFileSync(file, "utf8").split("\n").forEach((line, index) => {
      if (DIRECT_HANDLER_BINDING.test(line)) {
        found.push(`${rel}:${index + 1}: direct event-handler bind — ${line.trim()}`)
      }
      if (rel === "src/appTabs.ts" && PARAMETERIZED_NEW_TAB.test(line)) {
        found.push(`${rel}:${index + 1}: newTab must take no parameters — ${line.trim()}`)
      }
      if (rel.endsWith(".tsx") && CONTENTS_BOUND_TO_NEW_TAB.test(line)) {
        found.push(`${rel}:${index + 1}: contents-taking command bound to onNewTab — ${line.trim()}`)
      }
    })
  }
  return found
}

describe("new-tab callback binding", () => {
  it("keeps newTab parameterless and never binds it directly to an event handler", () => {
    const files = sourceFiles(join(SOURCE_ROOT, "src"))
    expect(files.length).toBeGreaterThan(20)
    expect(offenders(join(SOURCE_ROOT, "src"))).toEqual([])
  })

  it("keeps the public TabLifecycle newTab signature parameterless", () => {
    const source = readFileSync(join(SOURCE_ROOT, "src/appTabs.ts"), "utf8")
    expect(source).toMatch(/readonly newTab: \(\) => void/)
    expect(source).toMatch(/readonly newTabWithContents: \(contents: string\) => void/)
  })

  it("detects direct event-handler bindings", () => {
    expect(DIRECT_HANDLER_BINDING.test("onClick={props.onNewTab}")).toBe(true)
    expect(DIRECT_HANDLER_BINDING.test("onClick={onNewTab}")).toBe(true)
    expect(DIRECT_HANDLER_BINDING.test("onClick={() => props.onNewTab()}")).toBe(false)
    expect(PARAMETERIZED_NEW_TAB.test("readonly newTab: (contents?: string) => void")).toBe(true)
    expect(PARAMETERIZED_NEW_TAB.test("readonly newTab: () => void")).toBe(false)
  })
})
