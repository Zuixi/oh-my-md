// Vite asset-query modules:
// - `?inline` inlines binary assets as base64 data URLs (e.g. KaTeX woff2 fonts).
// - `?raw` returns the untouched source text (e.g. katex.min.css?raw) without
//   Vite rewriting relative `url(fonts/...)` references into `/assets/...`.
// These specifiers are resolved by Vite/Vitest; these ambient declarations keep
// `tsc --noEmit` happy. See katexAssets.ts.
declare module "*?inline" {
  const value: string
  export default value
}

declare module "*?raw" {
  const value: string
  export default value
}
