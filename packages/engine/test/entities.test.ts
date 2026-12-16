import { afterEach, describe, expect, it, vi } from "vitest"
import { decodeHtmlEntity } from "../src/parse/entities"

describe("decodeHtmlEntity memoization and non-DOM guard", () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it("reuses a singleton DOMParser and memoizes positive and negative named hits", () => {
    const OriginalDOMParser = globalThis.DOMParser
    const fakeDecoded: Record<string, string> = { "&eacute;": "é", "&ocirc;": "ô" }
    const origParse = OriginalDOMParser.prototype.parseFromString
    const parseSpy = vi.spyOn(OriginalDOMParser.prototype, "parseFromString").mockImplementation(
      function (this: DOMParser, str: string, type: DOMParserSupportedType) {
        if (str in fakeDecoded) {
          return { documentElement: { textContent: fakeDecoded[str] } } as unknown as Document
        }
        return origParse.call(this, str, type)
      },
    )
    const ctorSpy = vi.fn(function () {
      return new OriginalDOMParser()
    })
    vi.stubGlobal("DOMParser", ctorSpy)

    // Unique uncached entities so earlier tests cannot warm these keys.
    expect(decodeHtmlEntity("&eacute;")).toBe("é")
    expect(decodeHtmlEntity("&eacute;")).toBe("é")
    expect(decodeHtmlEntity("&ocirc;")).toBe("ô")
    expect(decodeHtmlEntity("&ocirc;")).toBe("ô")

    expect(decodeHtmlEntity("&notanentityxyz;")).toBeNull()
    expect(decodeHtmlEntity("&notanentityxyz;")).toBeNull()

    // Two positive + one negative uncached entity = 3 parser calls, 1 DOMParser instance.
    expect(parseSpy).toHaveBeenCalledTimes(3)
    expect(ctorSpy).toHaveBeenCalledTimes(1)
  })

  it("bounds the named-entity cache to 512 entries", () => {
    const parseSpy = vi.spyOn(DOMParser.prototype, "parseFromString")

    expect(decodeHtmlEntity("&evictprobe0;")).toBeNull()
    expect(parseSpy).toHaveBeenCalledTimes(1)

    for (let i = 1; i <= 520; i++) {
      decodeHtmlEntity(`&evictprobe${i};`)
    }
    expect(parseSpy).toHaveBeenCalledTimes(521)

    // Latest entry is still cached; the evicted first entry misses once.
    expect(decodeHtmlEntity("&evictprobe520;")).toBeNull()
    expect(parseSpy).toHaveBeenCalledTimes(521)

    expect(decodeHtmlEntity("&evictprobe0;")).toBeNull()
    expect(parseSpy).toHaveBeenCalledTimes(522)
  })

  it("handles environments where DOMParser is undefined without throwing or poisoning cache", () => {
    vi.stubGlobal("DOMParser", undefined)

    expect(decodeHtmlEntity("&amp;")).toBe("&")
    expect(decodeHtmlEntity("&#x1f4da;")).toBe("📚")
    expect(decodeHtmlEntity("&uncachednonexistent;")).toBeNull()
    // Unique valid HTML5 entity queried while DOMParser is unavailable must not cache null.
    expect(decodeHtmlEntity("&aacute;")).toBeNull()

    vi.unstubAllGlobals()
    const parseSpy = vi.spyOn(DOMParser.prototype, "parseFromString").mockReturnValueOnce({
      documentElement: { textContent: "á" },
    } as unknown as Document)
    expect(decodeHtmlEntity("&aacute;")).toBe("á")
    expect(parseSpy).toHaveBeenCalledTimes(1)
  })

  it("never resolves Object.prototype properties as named entities", () => {
    for (const raw of ["&toString;", "&constructor;", "&valueOf;", "&hasOwnProperty;", "&__proto__;"]) {
      expect(decodeHtmlEntity(raw)).toBeNull()
    }
  })

  it("rejects oversized named entities without invoking DOMParser", () => {
    const parseSpy = vi.spyOn(DOMParser.prototype, "parseFromString")
    const overLimit = `&${"a".repeat(33)};` // 35 chars > MAX_NAMED_ENTITY_CHARS (34)
    const huge = `&${"z".repeat(4096)};`

    expect(decodeHtmlEntity(overLimit)).toBeNull()
    expect(decodeHtmlEntity(huge)).toBeNull()
    expect(parseSpy).not.toHaveBeenCalled()

    // Longest valid HTML5 named entity is 33 chars and still reaches DOMParser.
    parseSpy.mockReturnValueOnce({
      documentElement: { textContent: "∳" },
    } as unknown as Document)
    expect(decodeHtmlEntity("&CounterClockwiseContourIntegral;")).toBe("∳")
    expect(parseSpy).toHaveBeenCalledTimes(1)
  })
})
