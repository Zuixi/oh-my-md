import { forceParsing } from "@codemirror/language"
import { EditorState } from "@codemirror/state"
import { EditorView } from "@codemirror/view"
import { editorExtensions } from "@omd/engine"
import { describe, expect, it } from "vitest"
import { STYLES_CSS, ruleBodies } from "./stylesCss"

const declarationBlocks = (selector: string): string[] => ruleBodies(selector, { inSelectorList: true })

function expectSelectedFont(selector: string) {
  expect(declarationBlocks(selector).join("\n")).toMatch(
    /font-family\s*:\s*var\(--omd-font-family,\s*ui-monospace,\s*monospace\)\s*;/,
  )
}

describe("block widget layout", () => {
  it("keeps vertical spacing inside CodeMirror's measured block DOM", () => {
    const blockSelectors = [
      ".editor-host .omd-block",
      ".editor-host .omd-block.omd-hr-block",
      ".editor-host .omd-table",
    ]

    for (const selector of blockSelectors) {
      for (const declarations of declarationBlocks(selector)) {
        expect(declarations).not.toMatch(
          /\b(?:margin|margin-top|margin-bottom|margin-block(?:-start|-end)?)\s*:/,
        )
      }
      expect(declarationBlocks(selector).join("\n")).toMatch(/\bpadding\s*:/)
    }

    const placeholder = declarationBlocks(".editor-host .omd-block-placeholder").join("\n")
    expect(placeholder).toMatch(/\bmargin\s*:\s*0\s*;/)
  })

  it("keeps the source-mode table grid flush with the line box", () => {
    const grid = declarationBlocks(".editor-host .omd-table-src").join("\n")
    expect(grid).not.toMatch(/\b(?:margin|padding)(?:-[a-z-]+)?\s*:/)
    expect(grid).not.toMatch(/\bborder-left\s*:/)
    expect(grid).toMatch(/\bbox-shadow\s*:\s*inset\s+2px\s+0\s+0\s+var\(--omd-border\)\s*;/)
    expect(grid).toMatch(/\bfont-family\s*:\s*var\(--omd-font-family-mono\)\s*;/)
    expect(grid).toMatch(/\bfont-variant-ligatures\s*:\s*none\s*;/)
    expect(grid).toMatch(/\bletter-spacing\s*:\s*0\s*;/)
  })

  it("uses the selected editor font in rendered code and the math popup", () => {
    expectSelectedFont(".editor-host .omd-code pre")
    expectSelectedFont(".editor-host .omd-code pre code")
    expectSelectedFont(".editor-host .omd-math-editor")
  })

  it("collapses Shiki newline text nodes so rendered line boxes match source lines", () => {
    const code = declarationBlocks(".editor-host .omd-code pre code").join("\n")
    expect(code).toMatch(/\bdisplay\s*:\s*flex\s*;/)
    expect(code).toMatch(/\bflex-direction\s*:\s*column\s*;/)
  })

  it("shows code fence chrome by default, not only on hover", () => {
    const header = declarationBlocks(".editor-host .omd-code-header").join("\n")
    expect(header).toMatch(/\bdisplay\s*:\s*flex\s*;/)
    expect(header).not.toMatch(/\bopacity\s*:\s*0\s*;/)
    expect(header).not.toMatch(/\bvisibility\s*:\s*hidden\s*;/)
    expect(() => declarationBlocks(".editor-host .omd-code:hover .omd-code-header")).toThrow()
  })

  it("keeps the code-block line background on the caret line", () => {
    const blank = declarationBlocks(".editor-host .omd-code-lines .line:empty::after").join("\n")
    expect(blank).toMatch(/content\s*:\s*["']\\?200B["']/)
    const active = declarationBlocks(
      ".editor-host .cm-content .cm-line.omd-codeblock.cm-activeLine",
    ).join("\n")
    expect(active).toMatch(/background(?:-color)?\s*:\s*var\(--omd-code-bg\)/)
  })

  it("keeps the source-mode table grid tint on the caret line without dropping the quote bar", () => {
    const src = declarationBlocks(".editor-host .omd-table-src").join("\n")
    expect(src).toMatch(/\bbackground-color\s*:\s*var\(--omd-code-bg\)\s*;/)
    expect(src).not.toMatch(/(?:^|[;{\s])background\s*:/)
    const active = declarationBlocks(
      ".editor-host .cm-content .cm-line.omd-table-src.cm-activeLine",
    ).join("\n")
    expect(active).toMatch(/\bbackground-color\s*:\s*var\(--omd-code-bg\)\s*;/)
  })

  it("gives the header tools breathing room and keeps copy hover-only", () => {
    const tools = declarationBlocks(".editor-host .omd-code-tools").join("\n")
    expect(tools).toMatch(/\bgap\s*:\s*[4-9]px\s*;/)
    const copy = declarationBlocks(".editor-host .omd-code-copy").join("\n")
    expect(copy).toMatch(/\bopacity\s*:\s*0\s*;/)
    expect(copy).toMatch(/\btransition\s*:[^;]*opacity/)
    expect(declarationBlocks(".editor-host .omd-code-header:hover .omd-code-copy")).toHaveLength(1)
    expect(declarationBlocks(".editor-host .omd-code-copy:focus-visible")).toHaveLength(1)
    const copied = declarationBlocks(".editor-host .omd-code-copy.omd-code-copied").join("\n")
    expect(copied).toMatch(/\bopacity\s*:\s*1\s*;/)
  })

  it("rounds and elevates the code container without layout margins", () => {
    const code = declarationBlocks(".editor-host .omd-code").join("\n")
    expect(code).toMatch(/\bborder-radius\s*:\s*1[0-9]px\s*;/)
    expect(code).toMatch(/\bbox-shadow\s*:/)
    expect(code).not.toMatch(/\bmargin(?:-top|-bottom)?\s*:/)
    const header = declarationBlocks(".editor-host .omd-code-header").join("\n")
    expect(header).toMatch(/border-radius\s*:\s*1[0-9]px\s+1[0-9]px\s+0\s+0\s*;/)
  })

  it("thins the code block scrollbar", () => {
    const bar = declarationBlocks(".editor-host .omd-code pre::-webkit-scrollbar").join("\n")
    expect(bar).toMatch(/\bheight\s*:\s*8px\s*;/)
    const thumb = declarationBlocks(".editor-host .omd-code pre::-webkit-scrollbar-thumb").join("\n")
    expect(thumb).toMatch(/\bborder-radius\s*:/)
  })
  it("assembles the editing-state code container and line numbers", () => {
    const num = declarationBlocks(".editor-host .cm-line.omd-codeblock-num").join("\n")
    expect(num).toMatch(/counter-increment:\s*omd-code-line/)
    expect(num).not.toMatch(/\bmargin/)
    expect(num).toMatch(/font-size:\s*0\.9em/)
    expect(num).toMatch(/line-height:\s*1\.45/)
    expect(num).toMatch(/padding-left:\s*2\.5em/)
    const first = declarationBlocks(".editor-host .cm-line.omd-codeblock-num-first").join("\n")
    expect(first).toMatch(/counter-reset:\s*omd-code-line/)
    expect(first).toMatch(/padding-top:\s*6px/)
    const last = declarationBlocks(".editor-host .cm-line.omd-codeblock-num-last").join("\n")
    expect(last).toMatch(/border-radius:\s*0 0 12px 12px/)
    expect(last).toMatch(/padding-bottom:\s*10px/)
    const chrome = declarationBlocks(".editor-host .cm-line .omd-code-header").join("\n")
    expect(chrome).toMatch(/width:\s*100%/)
    expect(chrome).not.toMatch(/\bmargin/)
  })

  it("declares both-theme palettes for the editing-state code highlight", () => {
    for (const theme of ['light', 'dark']) {
      const block = STYLES_CSS.match(new RegExp(`html\\[data-theme="${theme}"\\]\\s*\\{([\\s\\S]*?)\\}`, ""))
      expect(block, theme).toBeTruthy()
      for (const token of ["keyword", "string", "comment", "function"]) {
        expect(block![1], `${theme}:${token}`).toMatch(new RegExp(`--omd-syn-${token}:\\s*#`))
      }
    }
  })

  it("lets inline Mermaid SVGs keep natural width inside a scrolling card with a pinned toolbar without relaxing images", () => {
    const body = declarationBlocks(".editor-host .omd-mermaid .omd-block-body").join("\n")
    expect(body).toMatch(/\boverflow-x\s*:\s*auto\s*;/)
    const card = declarationBlocks('.editor-host .omd-mermaid .omd-block-body[data-omd-render="svg"]').join("\n")
    expect(card).toMatch(/\bborder-radius\s*:/)
    expect(card).not.toMatch(/\bmargin(?:-top|-bottom)?\s*:/)
    const coveredCard = declarationBlocks('.editor-host .omd-block.omd-block-covered .omd-block-body[data-omd-render="svg"]').join("\n")
    expect(coveredCard).toMatch(/\bbackground-color\s*:\s*var\(--omd-selection-bg/)
    const toolbar = declarationBlocks(".editor-host .omd-mermaid .omd-mermaid-toolbar").join("\n")
    expect(toolbar).toMatch(/\bposition\s*:\s*absolute\s*;/)
    const svg = declarationBlocks(".editor-host .omd-mermaid .omd-block-body > svg").join("\n")
    expect(svg).toMatch(/\bmax-width\s*:\s*none\s*;/)
    expect(svg).toMatch(/\bheight\s*:\s*auto\s*;/)
    expect(svg).toMatch(/\bword-break\s*:\s*normal\s*;/)
    expect(svg).toMatch(/\boverflow-wrap\s*:\s*normal\s*;/)
    const img = declarationBlocks(".editor-host .omd-image").join("\n")
    expect(img).toMatch(/\bmax-width\s*:\s*100%\s*;/)
  })

  it("avoids :has() inside .editor-host, sidebar width transitions, backdrop-filter on mermaid lightbox, and layout-animating progress keyframes", () => {
    expect(STYLES_CSS).not.toMatch(/\.editor-host[^\{]*:has\(/)
    expect(declarationBlocks(".editor-host .omd-table.omd-table-editing table").join("\n")).toMatch(
      /\btable-layout\s*:\s*fixed\s*;/,
    )
    expect(
      declarationBlocks(".editor-host .omd-mermaid.omd-mermaid-toolbar-open > .omd-block-edit").join("\n"),
    ).toMatch(/\bdisplay\s*:\s*none\s*;/)
    expect(
      declarationBlocks("dialog.media-lightbox.media-lightbox--mermaid::backdrop").join("\n"),
    ).toMatch(/\bbackdrop-filter\s*:\s*none\s*;/)

    expect(declarationBlocks(".sidebar-primary").join("\n")).not.toMatch(/\btransition\s*:[^;]*\bwidth\b/)
    expect(declarationBlocks(".sidebar-secondary").join("\n")).not.toMatch(/\btransition\s*:[^;]*\bwidth\b/)

    const keyframes = STYLES_CSS.match(/@keyframes\s+omd-progress-indeterminate\s*\{[\s\S]*?\n\}/)?.[0] ?? ""
    expect(keyframes).toContain("transform: translateX(")
    expect(keyframes).not.toMatch(/\bleft\s*:/)
  })

  it("wraps table cells at word boundaries, styles Typora thin-grid borders, and styles the context menu", () => {
    const body = declarationBlocks(".editor-host .omd-table .omd-block-body").join("\n")
    expect(body).toMatch(/\boverflow-x\s*:\s*auto\s*;/)
    expect(body).not.toMatch(/\bborder\s*:/)
    const cells = declarationBlocks(".editor-host .omd-table th, .editor-host .omd-table td").join("\n")
    expect(cells).toMatch(/\bborder\s*:\s*1px\s+solid\s+var\(--omd-border\)\s*;/)
    expect(cells).toMatch(/\boverflow-wrap\s*:\s*break-word\s*;/)
    expect(cells).not.toMatch(/\boverflow-wrap\s*:\s*anywhere\b/)
    const th = declarationBlocks(".editor-host .omd-table th").join("\n")
    expect(th).toMatch(/\bword-break\s*:\s*keep-all\s*;/)
    expect(th).toMatch(/\bborder-bottom-color\s*:\s*var\(--omd-bar\)\s*;/)
    expect(th).not.toMatch(/\bposition\s*:\s*sticky\b/)
    expect(
      declarationBlocks(".editor-host .omd-table th a, .editor-host .omd-table td a").join("\n"),
    ).toMatch(/\boverflow-wrap\s*:\s*anywhere\s*;/)
    const menu = declarationBlocks(".editor-host .omd-table-menu").join("\n")
    expect(menu).toMatch(/\bposition\s*:\s*fixed\s*;/)
  })

  it("toggles explicit omd-table-editing and omd-mermaid-has-state-action classes instead of :has()", () => {
    const parent = document.createElement("div")
    document.body.appendChild(parent)
    const view = new EditorView({
      state: EditorState.create({
        doc: "top\n\n| a | b |\n| - | - |\n| 1 | 2 |\n\n```mermaid\n\n```\n",
        selection: { anchor: 0 },
        extensions: editorExtensions(),
      }),
      parent,
    })
    forceParsing(view, view.state.doc.length, 10_000)

    try {
      const tableWrap = parent.querySelector<HTMLElement>(".omd-table")!
      expect(tableWrap).toBeTruthy()
      expect(tableWrap.classList.contains("omd-table-editing")).toBe(false)

      const cell = tableWrap.querySelector<HTMLElement>("td")!
      cell.dispatchEvent(new MouseEvent("mousedown", { button: 0, bubbles: true, cancelable: true }))
      const input = tableWrap.querySelector<HTMLInputElement>(".omd-table-cell-input")
      expect(input).toBeTruthy()
      expect(tableWrap.classList.contains("omd-table-editing")).toBe(true)

      input!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }))
      expect(tableWrap.querySelector(".omd-table-cell-input")).toBeNull()
      expect(tableWrap.classList.contains("omd-table-editing")).toBe(false)

      const mermaidWrap = parent.querySelector<HTMLElement>(".omd-mermaid")!
      expect(mermaidWrap).toBeTruthy()
      expect(mermaidWrap.classList.contains("omd-mermaid-has-state-action")).toBe(true)
      expect(mermaidWrap.classList.contains("omd-mermaid-toolbar-open")).toBe(false)
    } finally {
      view.destroy()
      parent.remove()
    }
  })
})
