import { act, renderHook } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  documentLang,
  getDocumentLang,
  getLocale,
  initLocale,
  resolveLocale,
  setLocale,
  subscribe,
  t,
  useT,
} from "../src/i18n"
import { shortcutFor } from "../src/shortcuts"
import { useSpyLogger } from "./setup"

function createDeferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

describe("i18n store", () => {
  beforeEach(async () => {
    await initLocale("en")
  })

  afterEach(async () => {
    vi.unstubAllGlobals()
    await initLocale("en")
  })

  it("resolves auto from navigator.language", () => {
    vi.stubGlobal("navigator", { language: "zh-CN" })
    expect(resolveLocale("auto")).toBe("zh")
    vi.stubGlobal("navigator", { language: "ja-JP" })
    expect(resolveLocale("auto")).toBe("ja")
    vi.stubGlobal("navigator", { language: "ko-KR" })
    expect(resolveLocale("auto")).toBe("ko")
    vi.stubGlobal("navigator", { language: "en-US" })
    expect(resolveLocale("auto")).toBe("en")
  })

  it("returns explicit locale as-is", () => {
    expect(resolveLocale("zh")).toBe("zh")
    expect(resolveLocale("ja")).toBe("ja")
    expect(resolveLocale("ko")).toBe("ko")
    expect(resolveLocale("en")).toBe("en")
  })

  it("initLocale sets current and calls setMenuLocale", async () => {
    const setter = vi.fn()
    const resolved = await initLocale("zh", setter)
    expect(resolved).toBe("zh")
    expect(getLocale()).toBe("zh")
    expect(getDocumentLang()).toBe("zh-CN")
    expect(setter).toHaveBeenCalledWith("zh")
  })

  it("setLocale notifies subscribers", async () => {
    const fn = vi.fn()
    const unsub = subscribe(fn)
    await setLocale("en")
    expect(fn).toHaveBeenCalled()
    expect(getLocale()).toBe("en")
    unsub()
  })

  it("t resolves, interpolates, and never throws on missing key", async () => {
    await initLocale("en")
    const missingKey = vi.mocked(useSpyLogger().debug)
    const { result } = renderHook(() => useT())
    const translate = result.current
    expect(translate("image.broken", { src: "x.png" })).toBe("🖼 x.png (failed to load)")
    expect(translate("nonexistent.key")).toBe("nonexistent.key")
    expect(missingKey).toHaveBeenCalledWith("i18n", "missing key: nonexistent.key")
  })

  it("useT re-renders on locale change", async () => {
    await initLocale("en")
    const { result } = renderHook(() => useT())
    const before = result.current("image.broken", { src: "y" })
    await act(async () => {
      await setLocale("zh")
    })
    const after = result.current("image.broken", { src: "y" })
    expect(before).not.toEqual(after)
  })

  it("shortcut tooltip templates compose platform hints and keep mac glyphs byte-identical", async () => {
    const outline = () => ({ shortcut: shortcutFor("outline") ?? "" })
    const pinUserAgent = (userAgent: string): void => {
      Object.defineProperty(window.navigator, "userAgent", { value: userAgent, configurable: true })
    }
    const original = Object.getOwnPropertyDescriptor(window.navigator, "userAgent")

    pinUserAgent("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)")
    await initLocale("en")
    expect(t("outline.title.toggleShow", outline())).toBe("Show outline (⇧⌘O)")
    expect(t("outline.title.toggleHide", outline())).toBe("Hide outline (⇧⌘O)")
    await initLocale("zh")
    expect(t("outline.title.toggleShow", outline())).toBe("显示大纲（⇧⌘O）")
    expect(t("outline.title.toggleHide", outline())).toBe("隐藏大纲（⇧⌘O）")

    pinUserAgent("Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/4.0 Safari/605.1.15")
    await initLocale("en")
    expect(t("outline.title.toggleShow", outline())).toBe("Show outline (Ctrl+Shift+O)")

    if (original) Object.defineProperty(window.navigator, "userAgent", original)
  })
})

describe("lazy catalog delivery", () => {
  afterEach(() => {
    vi.doUnmock("../src/i18n/messages/ja")
    vi.doUnmock("../src/i18n/messages/ko")
    vi.resetModules()
  })

  it("keeps the previous locale until an unloaded catalog resolves, then applies synchronously once cached", async () => {
    vi.resetModules()
    const jaGate = createDeferred<Record<string, string>>()
    vi.doMock("../src/i18n/messages/ja", async () => ({ ja: await jaGate.promise }))

    const fresh = await import("../src/i18n")
    const menuSetter = vi.fn()
    await fresh.initLocale("en", menuSetter)
    menuSetter.mockClear()

    const notified = vi.fn()
    const unsub = fresh.subscribe(notified)

    const pending = fresh.setLocale("ja")
    expect(fresh.getLocale()).toBe("en")
    expect(document.documentElement.lang).toBe(documentLang("en"))
    expect(notified).not.toHaveBeenCalled()
    expect(menuSetter).not.toHaveBeenCalled()

    jaGate.resolve({ "settings.title": "設定" })
    expect(await pending).toBe("ja")
    expect(fresh.getLocale()).toBe("ja")
    expect(fresh.t("settings.title")).toBe("設定")
    expect(document.documentElement.lang).toBe("ja")
    expect(notified).toHaveBeenCalledTimes(1)
    expect(menuSetter).toHaveBeenCalledWith("ja")

    void fresh.setLocale("en")
    expect(fresh.getLocale()).toBe("en")
    expect(document.documentElement.lang).toBe("en")

    void fresh.setLocale("ja")
    expect(fresh.getLocale()).toBe("ja")
    expect(document.documentElement.lang).toBe("ja")
    unsub()
  })

  it("drops stale completions when switching locales twice quickly", async () => {
    vi.resetModules()
    const jaGate = createDeferred<Record<string, string>>()
    const koGate = createDeferred<Record<string, string>>()
    vi.doMock("../src/i18n/messages/ja", async () => ({ ja: await jaGate.promise }))
    vi.doMock("../src/i18n/messages/ko", async () => ({ ko: await koGate.promise }))

    const fresh = await import("../src/i18n")
    const menuSetter = vi.fn()
    await fresh.initLocale("en", menuSetter)
    menuSetter.mockClear()

    const seen: string[] = []
    const unsub = fresh.subscribe(() => seen.push(fresh.getLocale()))

    const first = fresh.setLocale("ja")
    const second = fresh.setLocale("ko")

    koGate.resolve({ "settings.title": "설정" })
    expect(await second).toBe("ko")
    expect(fresh.getLocale()).toBe("ko")

    jaGate.resolve({ "settings.title": "設定" })
    expect(await first).toBe("ko")
    expect(fresh.getLocale()).toBe("ko")
    expect(fresh.t("settings.title")).toBe("설정")
    expect(seen).toEqual(["ko"])
    expect(menuSetter).toHaveBeenCalledTimes(1)
    expect(menuSetter).toHaveBeenCalledWith("ko")
    unsub()
  })

  it("keeps the previous locale, logs a warning, and resolves with the active locale on import failure", async () => {
    vi.resetModules()
    vi.doMock("../src/i18n/messages/ko", async () => {
      throw new Error("chunk load failed")
    })

    const fresh = await import("../src/i18n")
    const freshLogger = await import("../src/logger")
    const warn = vi.fn()
    const logger = freshLogger.createLogger({
      now: () => 0,
      send: async () => {},
    })
    logger.warn = warn
    freshLogger.setGlobalLogger(logger)

    const menuSetter = vi.fn()
    await fresh.initLocale("en", menuSetter)
    menuSetter.mockClear()

    const notified = vi.fn()
    const unsub = fresh.subscribe(notified)

    const result = await fresh.setLocale("ko")
    expect(result).toBe("en")
    expect(fresh.getLocale()).toBe("en")
    expect(document.documentElement.lang).toBe("en")
    expect(notified).not.toHaveBeenCalled()
    expect(menuSetter).not.toHaveBeenCalled()
    expect(warn).toHaveBeenCalledWith("i18n", expect.stringContaining("ko"))
    unsub()
  })

  it("syncs the native menu to the active locale when initLocale fails to load a new catalog", async () => {
    vi.resetModules()
    vi.doMock("../src/i18n/messages/ko", async () => {
      throw new Error("chunk load failed")
    })

    const fresh = await import("../src/i18n")
    const freshLogger = await import("../src/logger")
    const warn = vi.fn()
    const logger = freshLogger.createLogger({
      now: () => 0,
      send: async () => {},
    })
    logger.warn = warn
    freshLogger.setGlobalLogger(logger)

    expect(await fresh.initLocale("ja")).toBe("ja")
    expect(fresh.getLocale()).toBe("ja")

    const menuSetter = vi.fn()
    const resolved = await fresh.initLocale("ko", menuSetter)
    expect(resolved).toBe("ja")
    expect(fresh.getLocale()).toBe("ja")
    expect(menuSetter).toHaveBeenCalledTimes(1)
    expect(menuSetter).toHaveBeenCalledWith("ja")
    expect(warn).toHaveBeenCalledWith("i18n", expect.stringContaining("ko"))
  })
})

describe("t before initialization", () => {
  it("falls back to English instead of throwing", async () => {
    vi.resetModules()
    const fresh = await import("../src/i18n")
    expect(() => fresh.t("error.boundary.title")).not.toThrow()
    expect(fresh.t("error.boundary.title")).toBe("The editor hit an unexpected error.")
  })
})
