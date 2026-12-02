// Self-contained KaTeX stylesheet for exported documents.
//
// The stylesheet is loaded via Vite's `?raw` query (never `?inline`: Vite's CSS
// pipeline rewrites `url(fonts/...)` into `url(/assets/<hash>.woff2)` before our
// rewriter runs, which 404s under `file://` and violates `font-src data:`).
// All 20 woff2 font files are loaded via `?inline` as base64 data URLs, and each
// `@font-face` source list is collapsed to a single `woff2` data URL so fonts are
// embedded once rather than duplicated across woff2/woff/ttf fallbacks.

// One static import specifier per font: Vite must see literal paths to inline
// them, so the specifiers are written out rather than templated.
const FONT_IMPORTS: Readonly<Record<string, () => Promise<string>>> = {
  "KaTeX_AMS-Regular": () => import("katex/dist/fonts/KaTeX_AMS-Regular.woff2?inline").then(m => m.default),
  "KaTeX_Caligraphic-Bold": () => import("katex/dist/fonts/KaTeX_Caligraphic-Bold.woff2?inline").then(m => m.default),
  "KaTeX_Caligraphic-Regular": () => import("katex/dist/fonts/KaTeX_Caligraphic-Regular.woff2?inline").then(m => m.default),
  "KaTeX_Fraktur-Bold": () => import("katex/dist/fonts/KaTeX_Fraktur-Bold.woff2?inline").then(m => m.default),
  "KaTeX_Fraktur-Regular": () => import("katex/dist/fonts/KaTeX_Fraktur-Regular.woff2?inline").then(m => m.default),
  "KaTeX_Main-Bold": () => import("katex/dist/fonts/KaTeX_Main-Bold.woff2?inline").then(m => m.default),
  "KaTeX_Main-BoldItalic": () => import("katex/dist/fonts/KaTeX_Main-BoldItalic.woff2?inline").then(m => m.default),
  "KaTeX_Main-Italic": () => import("katex/dist/fonts/KaTeX_Main-Italic.woff2?inline").then(m => m.default),
  "KaTeX_Main-Regular": () => import("katex/dist/fonts/KaTeX_Main-Regular.woff2?inline").then(m => m.default),
  "KaTeX_Math-BoldItalic": () => import("katex/dist/fonts/KaTeX_Math-BoldItalic.woff2?inline").then(m => m.default),
  "KaTeX_Math-Italic": () => import("katex/dist/fonts/KaTeX_Math-Italic.woff2?inline").then(m => m.default),
  "KaTeX_SansSerif-Bold": () => import("katex/dist/fonts/KaTeX_SansSerif-Bold.woff2?inline").then(m => m.default),
  "KaTeX_SansSerif-Italic": () => import("katex/dist/fonts/KaTeX_SansSerif-Italic.woff2?inline").then(m => m.default),
  "KaTeX_SansSerif-Regular": () => import("katex/dist/fonts/KaTeX_SansSerif-Regular.woff2?inline").then(m => m.default),
  "KaTeX_Script-Regular": () => import("katex/dist/fonts/KaTeX_Script-Regular.woff2?inline").then(m => m.default),
  "KaTeX_Size1-Regular": () => import("katex/dist/fonts/KaTeX_Size1-Regular.woff2?inline").then(m => m.default),
  "KaTeX_Size2-Regular": () => import("katex/dist/fonts/KaTeX_Size2-Regular.woff2?inline").then(m => m.default),
  "KaTeX_Size3-Regular": () => import("katex/dist/fonts/KaTeX_Size3-Regular.woff2?inline").then(m => m.default),
  "KaTeX_Size4-Regular": () => import("katex/dist/fonts/KaTeX_Size4-Regular.woff2?inline").then(m => m.default),
  "KaTeX_Typewriter-Regular": () => import("katex/dist/fonts/KaTeX_Typewriter-Regular.woff2?inline").then(m => m.default),
}

// Matches a full `@font-face` `src:` declaration containing KaTeX font URLs
// (typically woff2 + woff + ttf) and collapses it to a single woff2 data URL.
const FONT_FACE_SRC_RE = /src\s*:\s*([^;}]*?(?:fonts\/|\/assets\/)([A-Za-z0-9_-]+)(?:-[A-Za-z0-9_-]+)?\.(?:woff2|woff|ttf)[^;}]*)/g
// Fallback for any standalone `url(fonts/NAME.ext)` or `url(/assets/NAME-hash.ext)`.
const FONT_URL_RE = /url\((['"]?)(?:\.\/)?(?:fonts\/|\/assets\/)([A-Za-z0-9_-]+)(?:-[A-Za-z0-9_-]+)?\.(?:woff2|woff|ttf)\1\)/g
// Self-containment gate: exported CSS must not retain any non-data `url(...)`.
// Group the optional quote inside the negative lookahead so the engine cannot
// backtrack over an opening quote and misclassify `url("data:...")`.
const NON_DATA_URL_RE = /url\(\s*(?!(?:['"]?\s*data:))/i

function resolveFontDataUrl(
  rawName: string,
  dataUrls: ReadonlyMap<string, string>,
): string {
  const exact = dataUrls.get(rawName)
  if (exact !== undefined) return exact
  // If a hashed asset name (`KaTeX_Main-Regular-B22Nviop`) ever appears, match
  // the known base font prefix before failing.
  for (const [knownName, dataUrl] of dataUrls) {
    if (rawName === knownName || rawName.startsWith(`${knownName}-`)) {
      return dataUrl
    }
  }
  throw new Error(`KaTeX export CSS references unknown font "${rawName}"`)
}

/**
 * Rewrite KaTeX's stylesheet so every `@font-face` points exclusively to an
 * inlined woff2 `data:` URL. Exported for unit testing.
 */
export function rewriteKatexExportCss(
  css: string,
  dataUrls: ReadonlyMap<string, string>,
): string {
  if (!css) return ""
  const collapsed = css.replace(FONT_FACE_SRC_RE, (_match, _srcList: string, rawName: string) => {
    const dataUrl = resolveFontDataUrl(rawName, dataUrls)
    return `src:url("${dataUrl}") format("woff2")`
  })
  const rewritten = collapsed.replace(FONT_URL_RE, (_match, quote: string, rawName: string) => {
    const dataUrl = resolveFontDataUrl(rawName, dataUrls)
    return `url(${quote}${dataUrl}${quote})`
  })
  if (NON_DATA_URL_RE.test(rewritten)) {
    throw new Error("KaTeX export CSS still contains external or relative URLs after inlining")
  }
  return rewritten
}

let cached: Promise<string> | null = null

/** Resolves to the KaTeX stylesheet with every font reference inlined. */
export function loadKatexExportCss(): Promise<string> {
  if (cached === null) {
    cached = buildKatexExportCss().catch((error: unknown) => {
      // Failure must not poison the cache: the next caller retries.
      cached = null
      throw error
    })
  }
  return cached
}

async function buildKatexExportCss(): Promise<string> {
  const cssModule = await import("katex/dist/katex.min.css?raw")
  const css: string = cssModule.default
  if (!css) return ""
  const dataUrls = new Map(await Promise.all(
    Object.entries(FONT_IMPORTS).map(async ([name, load]): Promise<[string, string]> => [name, await load()]),
  ))
  return rewriteKatexExportCss(css, dataUrls)
}
