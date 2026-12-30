import { describe, expect, it } from "vitest"
import { exportHtml } from "../src/export/html"
import { headingSlug } from "../src/semantic/heading"
import { makeState } from "./helpers"

describe("headingSlug", () => {
  it("preserves voiced and semi-voiced hiragana and katakana", () => {
    expect(headingSlug("がきぐ")).toBe("がきぐ")
    expect(headingSlug("ぱぴぺ")).toBe("ぱぴぺ")
    expect(headingSlug("ガギグ")).toBe("ガギグ")
  })

  it("recomposes decomposed kana with combining voiced marks", () => {
    expect(headingSlug("か\u3099")).toBe("が")
    expect(headingSlug("か\u3099き\u3099く\u3099")).toBe("がぎぐ")
    expect(headingSlug("か\u3099きく\u3099")).toBe("がきぐ")
    expect(headingSlug("は\u309aひ\u309aへ\u309a")).toBe("ぱぴぺ")
  })

  it("normalizes halfwidth kana with voiced marks to fullwidth composed kana", () => {
    expect(headingSlug("ｶﾞｷﾞｸﾞ")).toBe("ガギグ")
    expect(headingSlug("ﾊﾟﾋﾟﾍﾟ")).toBe("パピペ")
  })

  it("returns composed NFC Hangul for both composed and NFD input", () => {
    const composed = "한국어"
    const decomposed = composed.normalize("NFD")
    expect(decomposed).not.toBe(composed)
    expect(headingSlug(composed)).toBe(composed)
    expect(headingSlug(decomposed)).toBe(composed)
    expect(headingSlug("한국어 제목")).toBe("한국어-제목")
  })

  it("strips Latin diacritics and preserves Chinese and ASCII behavior", () => {
    expect(headingSlug("Café")).toBe("cafe")
    expect(headingSlug("Naïve Résumé")).toBe("naive-resume")
    expect(headingSlug("中文 标题")).toBe("中文-标题")
    expect(headingSlug("Hello, World! 123")).toBe("hello-world-123")
  })

  it("eliminates collisions between voiced and unvoiced kana headings", () => {
    const pairs: ReadonlyArray<readonly [string, string]> = [
      ["かきく", "がきぐ"],
      ["はひへ", "ぱぴぺ"],
      ["はひへ", "ばびべ"],
      ["カキク", "ガギグ"],
      ["ハヒヘ", "パピペ"],
    ]

    for (const [unvoiced, voiced] of pairs) {
      expect(headingSlug(unvoiced)).not.toBe(headingSlug(voiced))
    }

    const html = exportHtml(makeState("# かきく\n\n# がきぐ\n\n# 한국어\n"))
    expect(html).toContain('<h1 id="かきく">かきく</h1>')
    expect(html).toContain('<h1 id="がきぐ">がきぐ</h1>')
    expect(html).toContain('<h1 id="한국어">한국어</h1>')
    expect(html).not.toContain('id="かきく-1"')
  })
})
