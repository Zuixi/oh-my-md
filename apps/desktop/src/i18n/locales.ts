export const LOCALES = [
  { code: "en", tag: "en", labelKey: "settings.language.en" },
  { code: "zh", tag: "zh-CN", labelKey: "settings.language.zh" },
  { code: "ja", tag: "ja", labelKey: "settings.language.ja" },
  { code: "ko", tag: "ko", labelKey: "settings.language.ko" },
] as const

export type Locale = (typeof LOCALES)[number]["code"]
export type StoredLocale = "auto" | Locale

export const FALLBACK_LOCALE = "en" satisfies Locale

const LOCALE_BY_CODE: ReadonlyMap<string, (typeof LOCALES)[number]> = new Map(
  LOCALES.map(entry => [entry.code, entry]),
)

export function isLocale(value: unknown): value is Locale {
  return typeof value === "string" && LOCALE_BY_CODE.has(value)
}

export function isStoredLocale(value: unknown): value is StoredLocale {
  return value === "auto" || isLocale(value)
}

export function documentLang(locale: Locale): string {
  return LOCALE_BY_CODE.get(locale)?.tag ?? FALLBACK_LOCALE
}

export function resolveLocale(stored: StoredLocale): Locale {
  if (stored !== "auto" && isLocale(stored)) return stored
  const raw = typeof navigator !== "undefined" && typeof navigator.language === "string"
    ? navigator.language
    : ""
  const primary = raw.trim().toLowerCase().split("-")[0] ?? ""
  return LOCALE_BY_CODE.get(primary)?.code ?? FALLBACK_LOCALE
}

export const localeOptions: readonly { value: StoredLocale; key: string }[] = [
  { value: "auto", key: "settings.language.auto" },
  ...LOCALES.map(entry => ({ value: entry.code, key: entry.labelKey })),
]
