import { describe, expect, it } from "vitest"
import { EditorState } from "@codemirror/state"
import { LanguageDescription, syntaxTree, syntaxTreeAvailable } from "@codemirror/language"
import { markdown } from "@codemirror/lang-markdown"
import { codeEditingField, isCodeShownAsSource } from "../src/decorations/codeReveal"

describe("codeReveal outer Markdown tree resolution", () => {
  it("retains codeEditingField across non-empty selections even when a nested code language leaves a fragment hole", () => {
    // A nested language whose loader never resolves leaves an unparsed fragment hole
    // inside `FencedCode`: `syntaxTreeAvailable()` returns false even though the outer
    // Markdown `FencedCode` node is already parsed.
    const deferredLang = LanguageDescription.of({
      name: "DeferredLang",
      alias: ["deferredlang"],
      load: () => new Promise(() => {}),
    })
    const doc = "intro\n\n```deferredlang\nconst alpha = 1\nconst beta = 2\n```\n\ntail"
    const codeStart = doc.indexOf("const alpha")
    const codeEnd = doc.indexOf("const beta") + "const beta".length
    const fenceFrom = doc.indexOf("```deferredlang")
    const fenceTo = doc.indexOf("```\n\ntail") + 3

    const initial = EditorState.create({
      doc,
      selection: { anchor: 0 },
      extensions: [
        markdown({ codeLanguages: [deferredLang] }),
        codeEditingField,
      ],
    })

    // Confirm the outer Markdown tree covers the fence while nested availability may lag.
    expect(syntaxTree(initial).length).toBeGreaterThanOrEqual(fenceTo)

    // 1. Entering the fence with a collapsed caret reveals source mode via outer `tree.resolve()`.
    const entered = initial.update({ selection: { anchor: codeStart } }).state
    expect(syntaxTreeAvailable(entered, codeStart + 1)).toBe(false)
    expect(entered.field(codeEditingField)).toEqual({ from: fenceFrom, to: fenceTo })
    expect(isCodeShownAsSource(entered, fenceFrom, fenceTo)).toBe(true)

    // 2. Shift+Arrow / drag selection inside the revealed block stays in source editing mode.
    const dragged = entered.update({ selection: { anchor: codeStart, head: codeEnd } }).state
    expect(dragged.field(codeEditingField)).toEqual({ from: fenceFrom, to: fenceTo })
    expect(isCodeShownAsSource(dragged, fenceFrom, fenceTo)).toBe(true)

    // 3. Moving the caret outside exits source editing mode cleanly.
    const exited = dragged.update({ selection: { anchor: doc.length } }).state
    expect(exited.field(codeEditingField)).toBeNull()
    expect(isCodeShownAsSource(exited, fenceFrom, fenceTo)).toBe(false)

    // 4. Dragging directly across an unrevealed block keeps it rendered (no source flip).
    const directDrag = exited.update({ selection: { anchor: codeStart, head: codeEnd } }).state
    expect(directDrag.field(codeEditingField)).toBeNull()
    expect(isCodeShownAsSource(directDrag, fenceFrom, fenceTo)).toBe(false)
  })
})
