import { afterEach, describe, expect, it } from "vitest"
import { en } from "../src/i18n/messages/en"
import { ja } from "../src/i18n/messages/ja"
import { ko } from "../src/i18n/messages/ko"
import { zh } from "../src/i18n/messages/zh"
import { documentLang, initLocale, LOCALES, setLocale, type Locale } from "../src/i18n"

const PLACEHOLDER = /\{(\w+)\}/g

const CATALOGS: Readonly<Record<Locale, Record<string, string>>> = {
  en,
  zh,
  ja,
  ko,
}

function placeholders(template: string): string[] {
  return [...template.matchAll(PLACEHOLDER)].map(match => match[1] ?? "").sort()
}

afterEach(async () => {
  await initLocale("en")
})

describe("i18n catalog parity", () => {
  it("declares exactly the same keys in every registered catalog", () => {
    const baseline = Object.keys(en).sort()
    for (const entry of LOCALES) {
      expect(Object.keys(CATALOGS[entry.code]).sort(), entry.code).toEqual(baseline)
    }
  })

  it("uses the same placeholders in every registered catalog", () => {
    const baselineKeys = Object.keys(en)
    for (const entry of LOCALES) {
      const catalog = CATALOGS[entry.code]
      const mismatched = baselineKeys.filter(key =>
        placeholders(en[key] ?? "").join(",") !== placeholders(catalog[key] ?? "").join(","))
      expect(mismatched, entry.code).toEqual([])
    }
  })

  it("never ships an empty label in any registered catalog", () => {
    for (const entry of LOCALES) {
      const catalog = CATALOGS[entry.code]
      const empty = Object.keys(catalog).filter(key => (catalog[key] ?? "").trim() === "")
      expect(empty, entry.code).toEqual([])
    }
  })

  it("keeps <html lang> in step with documentLang for every registered locale", async () => {
    for (const entry of LOCALES) {
      await setLocale(entry.code)
      expect(document.documentElement.lang, `setLocale(${entry.code})`).toBe(documentLang(entry.code))
    }
    for (const entry of LOCALES) {
      await initLocale(entry.code)
      expect(document.documentElement.lang, `initLocale(${entry.code})`).toBe(documentLang(entry.code))
    }
  })
})
