/**
 * Accessible light/dark Mermaid palettes shared by live-preview widgets, the
 * full-screen lightbox, and HTML/PDF/PNG exports.
 *
 * Uses Mermaid's `theme: "base"` so every token is applied deterministically
 * without stock `default`/`dark` derivation bugs (such as inverted mindmap root
 * nodes or near-black dark pie slices). Also supplies `themeCSS` to override
 * Mermaid 11's hardcoded `fade(edgeLabelBackground, 0.5)` on `.labelBkg`,
 * keeping edge-label backgrounds fully opaque (alpha 1.0) on the canvas.
 */

import type { MermaidTheme } from "./renderer"

/** Bump whenever palette tokens or themeCSS change so cached SVGs invalidate. */
export const MERMAID_PALETTE_VERSION = "omd-mmd-v3"

export interface MermaidPaletteSpec {
  readonly darkMode: boolean
  readonly canvas: string
  readonly text: string
  readonly mutedText: string
  readonly line: string
  readonly nodeFill: string
  readonly nodeBorder: string
  readonly secondaryFill: string
  readonly secondaryBorder: string
  readonly tertiaryFill: string
  readonly tertiaryBorder: string
  readonly clusterFill: string
  readonly clusterBorder: string
  readonly noteFill: string
  readonly noteBorder: string
  readonly noteText: string
  readonly pieText: string
  readonly pieSlices: readonly [
    string, string, string, string, string, string,
    string, string, string, string, string, string,
  ]
  /** Mindmap section fills (also used by Mermaid for `.edge-depth-*` connector strokes). */
  readonly mindmapScales: readonly [
    string, string, string, string, string, string,
    string, string, string, string, string, string,
  ]
  /** Mindmap label text colors paired 1:1 with `mindmapScales`. */
  readonly mindmapLabels: readonly [
    string, string, string, string, string, string,
    string, string, string, string, string, string,
  ]
}

// Light palette targets #ffffff canvas. All primary text pairs clear >= 7:1,
// lines/borders/connectors clear >= 3:1, and pie/mindmap colors remain distinct.
export const LIGHT_MERMAID_PALETTE: MermaidPaletteSpec = {
  darkMode: false,
  canvas: "#ffffff",
  text: "#1f2328",
  mutedText: "#4b5563",
  line: "#475569",
  nodeFill: "#eef4fb",
  nodeBorder: "#3b6ea5",
  secondaryFill: "#f3f4f6",
  secondaryBorder: "#64748b",
  tertiaryFill: "#f8fafc",
  tertiaryBorder: "#64748b",
  clusterFill: "#f6f8fa",
  clusterBorder: "#6e7781",
  noteFill: "#fef9c3",
  noteBorder: "#a16207",
  noteText: "#1f2328",
  pieText: "#ffffff",
  pieSlices: [
    "#1d4ed8", "#0f766e", "#b45309", "#7c3aed",
    "#be123c", "#15803d", "#0369a1", "#9a3412",
    "#4338ca", "#047857", "#a21caf", "#334155",
  ],
  mindmapScales: [
    "#1d4ed8", "#0f766e", "#7c3aed", "#b45309",
    "#0369a1", "#be123c", "#15803d", "#4338ca",
    "#9a3412", "#047857", "#a21caf", "#334155",
  ],
  mindmapLabels: [
    "#ffffff", "#ffffff", "#ffffff", "#ffffff",
    "#ffffff", "#ffffff", "#ffffff", "#ffffff",
    "#ffffff", "#ffffff", "#ffffff", "#ffffff",
  ],
}

// Dark palette targets #1e1e1e editor canvas (and stays high-contrast on #0d1117 export).
// Mindmap fills double as connector strokes in Mermaid 11, so they sit at medium-bright
// luminance (>= 3:1 on #1e1e1e) paired with dark #111827 text (>= 4.5:1 on every fill).
export const DARK_MERMAID_PALETTE: MermaidPaletteSpec = {
  darkMode: true,
  canvas: "#1e1e1e",
  text: "#e6edf3",
  mutedText: "#b1bac4",
  line: "#93a3b8",
  nodeFill: "#253041",
  nodeBorder: "#6ea8fe",
  secondaryFill: "#282c34",
  secondaryBorder: "#7d8590",
  tertiaryFill: "#22272e",
  tertiaryBorder: "#7d8590",
  clusterFill: "#262b33",
  clusterBorder: "#7d8590",
  noteFill: "#3b3419",
  noteBorder: "#d29922",
  noteText: "#f3f4f6",
  pieText: "#111827",
  pieSlices: [
    "#60a5fa", "#34d399", "#fbbf24", "#c084fc",
    "#fb7185", "#38bdf8", "#a3e635", "#fb923c",
    "#818cf8", "#2dd4bf", "#f472b6", "#cbd5e1",
  ],
  mindmapScales: [
    "#60a5fa", "#34d399", "#c084fc", "#fbbf24",
    "#38bdf8", "#fb7185", "#a3e635", "#fb923c",
    "#818cf8", "#2dd4bf", "#f472b6", "#cbd5e1",
  ],
  mindmapLabels: [
    "#111827", "#111827", "#111827", "#111827",
    "#111827", "#111827", "#111827", "#111827",
    "#111827", "#111827", "#111827", "#111827",
  ],
}

export function mermaidPaletteFor(theme: MermaidTheme): MermaidPaletteSpec {
  return theme === "dark" ? DARK_MERMAID_PALETTE : LIGHT_MERMAID_PALETTE
}

export function buildMermaidThemeVariables(theme: MermaidTheme): Record<string, string | boolean> {
  const p = mermaidPaletteFor(theme)
  const vars: Record<string, string | boolean> = {
    darkMode: p.darkMode,
    background: p.canvas,
    fontFamily: "inherit",
    primaryColor: p.nodeFill,
    primaryTextColor: p.text,
    primaryBorderColor: p.nodeBorder,
    secondaryColor: p.secondaryFill,
    secondaryTextColor: p.text,
    secondaryBorderColor: p.secondaryBorder,
    tertiaryColor: p.tertiaryFill,
    tertiaryTextColor: p.text,
    tertiaryBorderColor: p.tertiaryBorder,
    mainBkg: p.nodeFill,
    nodeBkg: p.nodeFill,
    nodeBorder: p.nodeBorder,
    nodeTextColor: p.text,
    textColor: p.text,
    titleColor: p.text,
    lineColor: p.line,
    arrowheadColor: p.line,
    defaultLinkColor: p.line,
    clusterBkg: p.clusterFill,
    clusterBorder: p.clusterBorder,
    edgeLabelBackground: p.canvas,
    labelBackground: p.canvas,
    labelBackgroundColor: p.canvas,
    labelTextColor: p.text,
    noteBkgColor: p.noteFill,
    noteBorderColor: p.noteBorder,
    noteTextColor: p.noteText,
    actorBkg: p.nodeFill,
    actorBorder: p.nodeBorder,
    actorTextColor: p.text,
    actorLineColor: p.line,
    signalColor: p.line,
    signalTextColor: p.text,
    labelBoxBkgColor: p.secondaryFill,
    labelBoxBorderColor: p.secondaryBorder,
    loopTextColor: p.text,
    activationBkgColor: p.secondaryFill,
    activationBorderColor: p.nodeBorder,
    sequenceNumberColor: p.darkMode ? "#111827" : "#ffffff",
    classText: p.text,
    stateBkg: p.nodeFill,
    stateLabelColor: p.text,
    transitionColor: p.line,
    transitionLabelColor: p.text,
    compositeBackground: p.clusterFill,
    compositeTitleBackground: p.secondaryFill,
    compositeBorder: p.clusterBorder,
    relationColor: p.line,
    relationLabelBackground: p.canvas,
    relationLabelColor: p.text,
    sectionBkgColor: p.clusterFill,
    altSectionBkgColor: p.canvas,
    sectionBkgColor2: p.secondaryFill,
    taskBkgColor: p.nodeFill,
    taskBorderColor: p.nodeBorder,
    taskTextColor: p.text,
    taskTextDarkColor: p.text,
    taskTextLightColor: p.text,
    taskTextOutsideColor: p.text,
    activeTaskBkgColor: p.secondaryFill,
    activeTaskBorderColor: p.nodeBorder,
    doneTaskBkgColor: p.tertiaryFill,
    doneTaskBorderColor: p.secondaryBorder,
    gridColor: p.clusterBorder,
    pieTitleTextColor: p.text,
    pieLegendTextColor: p.text,
    pieSectionTextColor: p.pieText,
    pieStrokeColor: p.canvas,
    pieOuterStrokeColor: p.clusterBorder,
    pieOpacity: "1",
    // Mermaid 11 mindmap `.section-root` uses `git0` for fill and
    // `gitBranchLabel0` / `branchLabelColor` for text; leaving them unset makes
    // `theme-base` default dark mode root text to `#000` on darkened blue (~3.9:1).
    git0: p.mindmapScales[0],
    gitBranchLabel0: p.mindmapLabels[0],
    branchLabelColor: p.mindmapLabels[0],
    scaleLabelColor: p.mindmapLabels[0],
  }

  for (let i = 0; i < p.pieSlices.length; i++) {
    vars[`pie${i + 1}`] = p.pieSlices[i]
  }
  for (let i = 0; i < p.mindmapScales.length; i++) {
    vars[`cScale${i}`] = p.mindmapScales[i]
    vars[`cScaleLabel${i}`] = p.mindmapLabels[i]
    vars[`cScaleInv${i}`] = p.line
    vars[`cScalePeer${i}`] = p.mindmapScales[i]
  }

  return vars
}

/**
 * Inline SVG CSS overrides passed via Mermaid's `themeCSS` option.
 * Mermaid 11 hardcodes `fade(options.edgeLabelBackground, 0.5)` on `.labelBkg`,
 * letting connector lines strike through edge-label glyphs; forcing opaque canvas
 * color here fixes preview, lightbox, HTML export, and PDF together.
 */
export function buildMermaidThemeCss(theme: MermaidTheme): string {
  const p = mermaidPaletteFor(theme)
  return [
    `foreignObject { overflow: visible; }`,
    `foreignObject, foreignObject div, .label, .nodeLabel, .edgeLabel { word-break: normal; overflow-wrap: normal; }`,
    `.labelBkg { background-color: ${p.canvas} !important; }`,
    `.edgeLabel rect { opacity: 1 !important; fill: ${p.canvas} !important; }`,
    `.edgeLabel span, .edgeLabel p { background-color: ${p.canvas} !important; color: ${p.text} !important; }`,
  ].join("\n")
}
