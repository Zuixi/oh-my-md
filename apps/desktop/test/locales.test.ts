import { afterEach, describe, expect, it, vi } from "vitest"
import {
  documentLang,
  FALLBACK_LOCALE,
  isLocale,
  isStoredLocale,
  localeOptions,
  LOCALES,
  resolveLocale,
} from "../src/i18n/locales"

afterEach(() => {
  vi.unstubAllGlobals()
})

describe("locale registry", () => {
  it("lists FALLBACK_LOCALE in LOCALES and includes every locale in localeOptions", () => {
    const codes = LOCALES.map(entry => entry.code)
    expect(codes).toContain(FALLBACK_LOCALE)
    expect(localeOptions.map(option => option.value)).toEqual(["auto", ...codes])
  })

  it("validates Locale and StoredLocale values with type guards", () => {
    for (const entry of LOCALES) {
      expect(isLocale(entry.code)).toBe(true)
      expect(isStoredLocale(entry.code)).toBe(true)
    }
    expect(isLocale("auto")).toBe(false)
    expect(isStoredLocale("auto")).toBe(true)

    for (const invalid of ["fr", "zh-CN", "ja-JP", "ko-KR", "", "EN", null, undefined, 42, {}]) {
      expect(isLocale(invalid)).toBe(false)
      expect(isStoredLocale(invalid)).toBe(false)
    }
  })

  it("maps each locale to its BCP 47 document lang tag", () => {
    expect(documentLang("en")).toBe("en")
    expect(documentLang("zh")).toBe("zh-CN")
    expect(documentLang("ja")).toBe("ja")
    expect(documentLang("ko")).toBe("ko")
  })

  it("returns explicit stored locales directly regardless of navigator.language", () => {
    vi.stubGlobal("navigator", { language: "fr-FR" })
    for (const entry of LOCALES) {
      expect(resolveLocale(entry.code)).toBe(entry.code)
    }
  })

  it("resolves auto from navigator.language using whole-subtag matching", () => {
    const cases: ReadonlyArray<readonly [string, string]> = [
      ["zh-CN", "zh"],
      ["zh-TW", "zh"],
      ["  ZH-Hans-CN  ", "zh"],
      ["ja", "ja"],
      ["ja-JP", "ja"],
      ["ko", "ko"],
      ["ko-KR", "ko"],
      ["en-GB", "en"],
      ["fr-FR", "en"],
      ["jam", "en"],
      ["kok", "en"],
      ["zha", "en"],
      ["und", "en"],
      ["", "en"],
    ]

    for (const [language, expected] of cases) {
      vi.stubGlobal("navigator", { language })
      expect(resolveLocale("auto"), language).toBe(expected)
    }
  })
})
