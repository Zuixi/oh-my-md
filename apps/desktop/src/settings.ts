import {
  DEFAULT_AUTO_PAIR,
  DEFAULT_MARKDOWN_SYNTAX,
  DEFAULT_PRINT_SETUP,
  MARGIN_MAX_MM,
  MARGIN_MIN_MM,
  sameMarkdownSyntax,
  sanitizePrintSetup,
  type AutoPairOptions,
  type HeadingPageBreak,
  type ImageAlignDefault,
  type MarkdownSyntaxOptions,
  type PageOrientation,
  type PaperName,
} from "@omd/engine"
import { isStoredLocale, type StoredLocale } from "./i18n"

export { pageSetupFromSettings } from "./exportPolicy"
export { sameMarkdownSyntax, type ImageAlignDefault }

export type AppTheme = "system" | "light" | "dark"
export type DefaultEditorMode = "live" | "source"
export type TabSize = 2 | 4

export const FONT_SIZE_MIN = 12
export const FONT_SIZE_MAX = 32

export const LINE_HEIGHT_MIN = 1.2
export const LINE_HEIGHT_MAX = 2.4

export type ExportScale = 1 | 2 | 3
export type ExportPaper = PaperName
export type ExportOrientation = PageOrientation
export type ExportHeadingPageBreak = HeadingPageBreak

export const EXPORT_PAPERS = ["a4", "letter"] as const
export const EXPORT_ORIENTATIONS = ["portrait", "landscape"] as const
export const EXPORT_HEADING_BREAKS = ["none", "h1", "h1-h2"] as const
export const EXPORT_MARGIN_MIN_MM = MARGIN_MIN_MM
export const EXPORT_MARGIN_MAX_MM = MARGIN_MAX_MM

export const EXPORT_WIDTH_DEFAULT = 800
export const EXPORT_WIDTH_MIN = 320
export const EXPORT_WIDTH_MAX = 1920

export const EXPORT_WIDTH_PRESETS = [
  { value: 640, labelKey: "settings.export.width.640" },
  { value: EXPORT_WIDTH_DEFAULT, labelKey: "settings.export.width.800" },
  { value: 1200, labelKey: "settings.export.width.1200" },
  { value: EXPORT_WIDTH_MAX, labelKey: "settings.export.width.1920" },
] as const

/** The pixel-density multipliers the PNG exporter accepts. */
export const EXPORT_SCALE_OPTIONS = [1, 2, 3] as const

export const LINE_HEIGHT_PRESETS = [
  { value: 1.4, labelKey: "settings.lineHeight.compact" },
  { value: 1.6, labelKey: "settings.lineHeight.default" },
  { value: 1.8, labelKey: "settings.lineHeight.spacious" },
  { value: 2.0, labelKey: "settings.lineHeight.double" },
] as const

export const FONT_FAMILY_PRESETS = [
  { labelKey: "settings.font.systemDefault", value: "system-ui, -apple-system, 'Segoe UI', sans-serif" },
  { labelKey: "settings.font.monospace", value: "ui-monospace, Menlo, Monaco, 'Cascadia Mono', Consolas, monospace" },
  { labelKey: "settings.font.serif", value: "Georgia, 'Times New Roman', serif" },
] as const

export interface UserSettings {
  theme: AppTheme
  fontSize: number
  fontFamily: string
  lineHeight: number
  tabSize: TabSize
  defaultMode: DefaultEditorMode
  spellcheck: boolean
  autoPair: AutoPairOptions
  markdownSyntax: MarkdownSyntaxOptions
  imageAlign: ImageAlignDefault
  locale: StoredLocale
  /** CSS pixel width the PNG exporter renders at (see `EXPORT_WIDTH_MIN/MAX`). */
  exportWidth: number
  /** Pixel-density multiplier applied to `exportWidth` (1x/2x/3x). */
  exportScale: ExportScale
  /** PDF/HTML print paper. PNG export ignores this. */
  exportPaper: ExportPaper
  exportOrientation: ExportOrientation
  exportHeadingPageBreak: ExportHeadingPageBreak
  exportMarginTopMm: number
  exportMarginRightMm: number
  exportMarginBottomMm: number
  exportMarginLeftMm: number
  /** Native PDF header (document title) and footer (page number). Off by default. */
  exportHeaderFooter: boolean
  /**
   * Persisted opt-in for logging at all. Default `false`: a fresh install
   * writes no log file until the user turns logging on (Rust reads the key out
   * of this JSON blob; see `constants.ts` `LOGGING_SETTINGS_KEY`).
   */
  loggingEnabled: boolean
  /** Changes whenever logging consent changes, so old session markers cannot
   * be mistaken for the immediately preceding run after an unlogged interval. */
  loggingGeneration: number
  /**
   * Persisted flag that raises the log level to `debug` on the next launch
   * (Rust reads the key out of this JSON blob; see `constants.ts`
   * `VERBOSE_LOGGING_SETTINGS_KEY`). The `OMD_LOG` env var still wins.
   */
  verboseLogging: boolean
  /** Whether to check for updates automatically on startup (main window only). Default `true`. */
  autoCheckUpdates: boolean
  restoreReadingPosition: boolean
}

export const DEFAULT_SETTINGS: UserSettings = {
  theme: "system",
  fontSize: 16,
  fontFamily: FONT_FAMILY_PRESETS[0].value,
  lineHeight: 1.6,
  tabSize: 2,
  defaultMode: "live",
  spellcheck: false,
  autoPair: { ...DEFAULT_AUTO_PAIR },
  markdownSyntax: { ...DEFAULT_MARKDOWN_SYNTAX },
  imageAlign: "left",
  locale: "auto",
  // A 4K/Retina-safe PNG: 800 CSS px at 2x yields 1600 px wide.
  exportWidth: EXPORT_WIDTH_DEFAULT,
  exportScale: 2,
  exportPaper: DEFAULT_PRINT_SETUP.paper,
  exportOrientation: DEFAULT_PRINT_SETUP.orientation,
  exportHeadingPageBreak: DEFAULT_PRINT_SETUP.headingPageBreak,
  exportMarginTopMm: DEFAULT_PRINT_SETUP.marginTopMm,
  exportMarginRightMm: DEFAULT_PRINT_SETUP.marginRightMm,
  exportMarginBottomMm: DEFAULT_PRINT_SETUP.marginBottomMm,
  exportMarginLeftMm: DEFAULT_PRINT_SETUP.marginLeftMm,
  exportHeaderFooter: DEFAULT_PRINT_SETUP.headerFooter,
  loggingEnabled: false,
  loggingGeneration: 0,
  verboseLogging: false,
  autoCheckUpdates: true,
  restoreReadingPosition: true,
}

export function sanitizeSettings(raw: Partial<UserSettings> | null | undefined): UserSettings {
  if (!raw || typeof raw !== "object") return DEFAULT_SETTINGS
  const theme: AppTheme =
    raw.theme === "light" || raw.theme === "dark" || raw.theme === "system"
      ? raw.theme
      : DEFAULT_SETTINGS.theme

  const fontSize = typeof raw.fontSize === "number" && !Number.isNaN(raw.fontSize)
    ? Math.max(FONT_SIZE_MIN, Math.min(FONT_SIZE_MAX, Math.round(raw.fontSize)))
    : DEFAULT_SETTINGS.fontSize

  const fontFamily = typeof raw.fontFamily === "string" && raw.fontFamily.trim().length > 0
    ? raw.fontFamily.trim()
    : DEFAULT_SETTINGS.fontFamily

  const lineHeight = typeof raw.lineHeight === "number" && !Number.isNaN(raw.lineHeight)
    ? Math.max(LINE_HEIGHT_MIN, Math.min(LINE_HEIGHT_MAX, Math.round(raw.lineHeight * 10) / 10))
    : DEFAULT_SETTINGS.lineHeight

  const tabSize: TabSize = raw.tabSize === 4 ? 4 : 2

  const defaultMode: DefaultEditorMode =
    raw.defaultMode === "source" ? "source" : "live"

  const spellcheck = Boolean(raw.spellcheck)

  const storedAutoPair: Partial<AutoPairOptions> = raw.autoPair ?? {}
  const flag = (value: boolean | undefined, fallback: boolean): boolean =>
    typeof value === "boolean" ? value : fallback
  const autoPair: AutoPairOptions = {
    brackets: flag(storedAutoPair.brackets, DEFAULT_AUTO_PAIR.brackets),
    quotes: flag(storedAutoPair.quotes, DEFAULT_AUTO_PAIR.quotes),
    markdownSyntax: flag(storedAutoPair.markdownSyntax, DEFAULT_AUTO_PAIR.markdownSyntax),
  }

  const storedMarkdownSyntax: Partial<MarkdownSyntaxOptions> = raw.markdownSyntax ?? {}
  const markdownSyntax: MarkdownSyntaxOptions = {
    subscript: flag(storedMarkdownSyntax.subscript, DEFAULT_MARKDOWN_SYNTAX.subscript),
    superscript: flag(storedMarkdownSyntax.superscript, DEFAULT_MARKDOWN_SYNTAX.superscript),
  }

  const imageAlign: ImageAlignDefault = raw.imageAlign === "center" ? "center" : "left"

  const locale: StoredLocale = isStoredLocale(raw.locale) ? raw.locale : "auto"

  const exportWidth = typeof raw.exportWidth === "number" && Number.isFinite(raw.exportWidth)
    ? Math.max(EXPORT_WIDTH_MIN, Math.min(EXPORT_WIDTH_MAX, Math.round(raw.exportWidth)))
    : EXPORT_WIDTH_DEFAULT

  // Only the three density steps the native exporter understands; anything else
  // (hand-edited JSON, older builds) falls back to the Retina-safe default.
  const exportScale: ExportScale =
    raw.exportScale === 1 || raw.exportScale === 2 || raw.exportScale === 3
      ? raw.exportScale
      : 2

  const print = sanitizePrintSetup({
    paper: raw.exportPaper,
    orientation: raw.exportOrientation,
    headingPageBreak: raw.exportHeadingPageBreak,
    marginTopMm: raw.exportMarginTopMm,
    marginRightMm: raw.exportMarginRightMm,
    marginBottomMm: raw.exportMarginBottomMm,
    marginLeftMm: raw.exportMarginLeftMm,
    headerFooter: raw.exportHeaderFooter === true,
    printBackgrounds: DEFAULT_PRINT_SETUP.printBackgrounds,
  })

  // Strictly `=== true`: the value can arrive from hand-edited JSON or an older
  // build, and Rust's `as_bool()` rejects the string "true" the same way. A
  // truthy coercion here would let TS and Rust disagree about the same file.
  const loggingEnabled = raw.loggingEnabled === true
  const loggingGeneration = typeof raw.loggingGeneration === "number"
    && Number.isSafeInteger(raw.loggingGeneration) && raw.loggingGeneration >= 0
    ? raw.loggingGeneration
    : 0
  const verboseLogging = raw.verboseLogging === true
  const autoCheckUpdates = raw.autoCheckUpdates !== false
  const restoreReadingPosition = raw.restoreReadingPosition !== false

  return {
    theme,
    fontSize,
    fontFamily,
    lineHeight,
    tabSize,
    defaultMode,
    spellcheck,
    autoPair,
    markdownSyntax,
    imageAlign,
    locale,
    exportWidth,
    exportScale,
    exportPaper: print.paper,
    exportOrientation: print.orientation,
    exportHeadingPageBreak: print.headingPageBreak,
    exportMarginTopMm: print.marginTopMm,
    exportMarginRightMm: print.marginRightMm,
    exportMarginBottomMm: print.marginBottomMm,
    exportMarginLeftMm: print.marginLeftMm,
    exportHeaderFooter: print.headerFooter,
    loggingEnabled,
    loggingGeneration,
    verboseLogging,
    autoCheckUpdates,
    restoreReadingPosition,
  }
}

export function loggingGenerationAfterChange(current: UserSettings, next: UserSettings): number {
  return current.loggingEnabled === next.loggingEnabled
    ? current.loggingGeneration
    : current.loggingGeneration + 1
}

/** Change detection for the hot-apply path: a settings save only reconfigures
 * mounted views when a toggle actually flipped. Derived from the engine
 * constant's declared keys, so a fourth toggle cannot silently skip the hot
 * apply (it would still need a UI field, but it can no longer be forgotten here). */
const AUTO_PAIR_KEYS = Object.keys(DEFAULT_AUTO_PAIR) as ReadonlyArray<keyof AutoPairOptions>

export function sameAutoPair(a: AutoPairOptions, b: AutoPairOptions): boolean {
  return AUTO_PAIR_KEYS.every(key => a[key] === b[key])
}

export function parseSettings(json: string): UserSettings {
  try {
    const parsed = JSON.parse(json)
    return sanitizeSettings(parsed)
  } catch {
    return DEFAULT_SETTINGS
  }
}

/** Wraps a font family name as a single quoted CSS font-family token. */
export function cssFamily(name: string): string {
  return `'${name.replace(/'/g, "\\'")}'`
}

/** Returns the family whose cssFamily(name) equals value, else null. */
export function familyFromCssValue(
  value: string,
  families: readonly string[],
): string | null {
  return families.find(family => cssFamily(family) === value) ?? null
}
