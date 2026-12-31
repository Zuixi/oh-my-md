// @vitest-environment happy-dom
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { describe, expect, it } from "vitest"
import { syntaxTree } from "@codemirror/language"
import { makeState } from "./helpers"
import {
  DARK_MERMAID_PALETTE,
  LIGHT_MERMAID_PALETTE,
  MERMAID_PALETTE_VERSION,
  buildMermaidThemeCss,
  buildMermaidThemeVariables,
  type MermaidPaletteSpec,
} from "../src/mermaid/palette"
import {
  normalizeMermaidSvgElement,
  normalizeMermaidSvgMarkup,
  parseViewBoxSize,
} from "../src/mermaid/svgSize"

const OPAQUE_HEX_RE = /^#[0-9a-f]{6}$/i

function parseHexRgb(hex: string): [number, number, number] {
  expect(hex).toMatch(OPAQUE_HEX_RE)
  return [
    Number.parseInt(hex.slice(1, 3), 16),
    Number.parseInt(hex.slice(3, 5), 16),
    Number.parseInt(hex.slice(5, 7), 16),
  ]
}

function relativeLuminance(hex: string): number {
  const [r, g, b] = parseHexRgb(hex).map(channel => {
    const s = channel / 255
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

function contrastRatio(a: string, b: string): number {
  const l1 = relativeLuminance(a)
  const l2 = relativeLuminance(b)
  const lighter = Math.max(l1, l2)
  const darker = Math.min(l1, l2)
  return (lighter + 0.05) / (darker + 0.05)
}

function assertAccessiblePalette(name: string, palette: MermaidPaletteSpec) {
  it(`${name} palette meets WCAG contrast floors for text, lines, notes, pie, and mindmap`, () => {
    // Text on surfaces >= 4.5:1
    expect(contrastRatio(palette.text, palette.canvas)).toBeGreaterThanOrEqual(4.5)
    expect(contrastRatio(palette.text, palette.nodeFill)).toBeGreaterThanOrEqual(4.5)
    expect(contrastRatio(palette.text, palette.secondaryFill)).toBeGreaterThanOrEqual(4.5)
    expect(contrastRatio(palette.text, palette.tertiaryFill)).toBeGreaterThanOrEqual(4.5)
    expect(contrastRatio(palette.text, palette.clusterFill)).toBeGreaterThanOrEqual(4.5)
    expect(contrastRatio(palette.noteText, palette.noteFill)).toBeGreaterThanOrEqual(4.5)

    // Lines & borders against canvas >= 3:1
    expect(contrastRatio(palette.line, palette.canvas)).toBeGreaterThanOrEqual(3)
    expect(contrastRatio(palette.nodeBorder, palette.canvas)).toBeGreaterThanOrEqual(3)
    expect(contrastRatio(palette.clusterBorder, palette.canvas)).toBeGreaterThanOrEqual(3)

    // All 12 pie slices are distinct, visible against canvas, and carry >= 4.5:1 label contrast
    expect(new Set(palette.pieSlices).size).toBe(12)
    for (const slice of palette.pieSlices) {
      expect(contrastRatio(slice, palette.canvas)).toBeGreaterThanOrEqual(3)
      expect(contrastRatio(palette.pieText, slice)).toBeGreaterThanOrEqual(4.5)
    }

    // Mindmap fills double as connector strokes on canvas (>= 3:1) and hold legible labels (>= 4.5:1)
    expect(new Set(palette.mindmapScales).size).toBe(12)
    for (let i = 0; i < palette.mindmapScales.length; i++) {
      const fill = palette.mindmapScales[i]
      const label = palette.mindmapLabels[i]
      expect(contrastRatio(fill, palette.canvas)).toBeGreaterThanOrEqual(3)
      expect(contrastRatio(label, fill)).toBeGreaterThanOrEqual(4.5)
    }
  })
}

describe("mermaid palette", () => {
  assertAccessiblePalette("light", LIGHT_MERMAID_PALETTE)
  assertAccessiblePalette("dark", DARK_MERMAID_PALETTE)

  it("produces opaque edge-label backgrounds and explicit themeCSS in both themes", () => {
    expect(MERMAID_PALETTE_VERSION).toBeTruthy()
    for (const theme of ["light", "dark"] as const) {
      const vars = buildMermaidThemeVariables(theme)
      const expectedCanvas = theme === "dark" ? DARK_MERMAID_PALETTE.canvas : LIGHT_MERMAID_PALETTE.canvas
      expect(vars.edgeLabelBackground).toBe(expectedCanvas)
      expect(vars.labelBackground).toBe(expectedCanvas)
      expect(vars.labelBackgroundColor).toBe(expectedCanvas)
      expect(String(vars.edgeLabelBackground)).toMatch(OPAQUE_HEX_RE)
      expect(vars.cScale0).toBeTruthy()
      expect(vars.cScaleLabel0).toBeTruthy()
      expect(vars.pie1).toBeTruthy()

      // Mindmap `.section-root` uses `git0` + `gitBranchLabel0` / `branchLabelColor`.
      const git0 = String(vars.git0)
      const gitLabel0 = String(vars.gitBranchLabel0)
      expect(git0).toMatch(OPAQUE_HEX_RE)
      expect(gitLabel0).toMatch(OPAQUE_HEX_RE)
      expect(vars.branchLabelColor).toBe(gitLabel0)
      expect(contrastRatio(git0, expectedCanvas)).toBeGreaterThanOrEqual(3)
      expect(contrastRatio(gitLabel0, git0)).toBeGreaterThanOrEqual(4.5)

      const css = buildMermaidThemeCss(theme)
      expect(css).toContain("foreignObject { overflow: visible; }")
      expect(css).toContain("word-break: normal; overflow-wrap: normal;")
      expect(css).toContain(`.labelBkg { background-color: ${expectedCanvas} !important; }`)
      expect(css).toContain("opacity: 1 !important")
    }
  })
})

describe("mermaid svgSize", () => {
  it("parses valid viewBox dimensions and rejects malformed or zero values", () => {
    expect(parseViewBoxSize("0 0 1674.5 412")).toEqual({ width: 1674.5, height: 412 })
    expect(parseViewBoxSize("-8 -8 320 120")).toEqual({ width: 320, height: 120 })
    expect(parseViewBoxSize("0 0 0 120")).toBeNull()
    expect(parseViewBoxSize("bad")).toBeNull()
    expect(parseViewBoxSize(null)).toBeNull()
  })

  it("normalizes Mermaid SVG markup to explicit viewBox dimensions and strips width=100% / max-width", () => {
    const raw = '<svg id="m-1" aria-label="A -> B" width="100%" style="max-width: 1674px; width: 100%; background: transparent;" viewBox="0 0 1674 320"><g><text>Hello</text></g></svg>'
    const out = normalizeMermaidSvgMarkup(raw)
    expect(out).toContain('aria-label="A -> B"')
    expect(out).toContain('width="1674"')
    expect(out).toContain('height="320"')
    expect(out).not.toContain('width="100%"')
    expect(out).not.toContain("max-width")
    expect(out).toContain('style="background: transparent"')
    expect(out).toContain("<g><text>Hello</text></g>")
  })

  it("preserves non-px CSS units when viewBox is absent", () => {
    const raw = '<svg width="20em" height="10pt"><g/></svg>'
    expect(normalizeMermaidSvgMarkup(raw)).toBe(raw)
  })

  it("leaves bare mock SVGs without viewBox or percentage widths untouched", () => {
    expect(normalizeMermaidSvgMarkup("<svg>mock</svg>")).toBe("<svg>mock</svg>")
  })

  it("normalizes mounted SVG elements in place", () => {
    const host = document.createElement("div")
    host.innerHTML = '<svg width="100%" style="max-width: 900px;" viewBox="0 0 1400 260"></svg>'
    const svg = host.querySelector("svg")!
    expect(normalizeMermaidSvgElement(svg)).toEqual({ width: 1400, height: 260 })
    expect(svg.getAttribute("width")).toBe("1400")
    expect(svg.getAttribute("height")).toBe("260")
    expect(svg.getAttribute("style")).toBeNull()
  })

  it("includes the expanded Mermaid QA fixture covering all required scenarios", () => {
    const fixture = readFileSync(resolve(process.cwd(), "test/fixtures/mermaid/qa.md"), "utf8")
    const state = makeState(fixture)
    let mermaidCount = 0
    syntaxTree(state).iterate({
      enter(node) {
        if (node.name !== "FencedCode") return
        const info = node.node.getChild("CodeInfo")
        if (info && state.doc.sliceString(info.from, info.to).trim().toLowerCase() === "mermaid") {
          mermaidCount += 1
        }
      },
    })
    expect(mermaidCount).toBe(10)
  })
})
