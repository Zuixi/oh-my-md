export type MermaidTheme = "light" | "dark"

type ThemeListener = (theme: MermaidTheme) => void

const themeListeners = new Set<ThemeListener>()
let themeObserver: MutationObserver | null = null
let observedTheme: MermaidTheme | null = null

export function resolveDocumentMermaidTheme(): MermaidTheme {
  if (typeof document === "undefined") return "light"
  return document.documentElement?.dataset?.theme === "dark" ? "dark" : "light"
}

function notifyThemeListeners(): void {
  const next = resolveDocumentMermaidTheme()
  if (next === observedTheme) return
  observedTheme = next
  for (const listener of [...themeListeners]) {
    listener(next)
  }
}

/**
 * Subscribe to `document.documentElement[data-theme]` light/dark transitions
 * through a single shared `MutationObserver` (created on first subscriber and
 * disconnected when the last subscriber unsubscribes).
 */
export function subscribeDocumentMermaidTheme(listener: ThemeListener): () => void {
  if (typeof document === "undefined" || typeof MutationObserver === "undefined") {
    return () => {}
  }
  themeListeners.add(listener)
  if (!themeObserver) {
    observedTheme = resolveDocumentMermaidTheme()
    themeObserver = new MutationObserver(notifyThemeListeners)
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme"],
    })
  }
  return () => {
    themeListeners.delete(listener)
    if (themeListeners.size === 0 && themeObserver) {
      themeObserver.disconnect()
      themeObserver = null
      observedTheme = null
    }
  }
}
