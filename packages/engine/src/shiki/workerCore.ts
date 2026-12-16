import type { HighlighterCore } from "shiki/core"
import { getLanguageLoader, resolveCodeLanguage } from "./languages"
import type { ShikiWorkerRequest, ShikiWorkerResponse } from "./workerProtocol"

export const SHIKI_LIGHT_THEME = "github-light"
export const SHIKI_DARK_THEME = "github-dark"

/**
 * Self-contained Shiki execution runtime (zero DOM, zero CM6).
 * Shared identically by the dedicated Shiki Web Worker and the in-process
 * fallback path so grammar loading and theme config have a single owner.
 */
export interface ShikiRuntime {
  readonly getHighlighter: () => Promise<HighlighterCore>
  readonly isWarm: () => boolean
  readonly ensureLanguage: (hl: HighlighterCore, lang: string) => Promise<void>
  readonly highlight: (lang: string, src: string) => Promise<string>
  readonly reset: () => void
}

async function createCodeHighlighter(): Promise<HighlighterCore> {
  const [core, engine, light, dark] = await Promise.all([
    import("shiki/core"),
    import("shiki/engine/javascript"),
    import("shiki/themes/github-light.mjs"),
    import("shiki/themes/github-dark.mjs"),
  ])

  return core.createHighlighterCore({
    themes: [light.default, dark.default],
    langs: [],
    engine: engine.createJavaScriptRegexEngine(),
  })
}

export function createShikiRuntime(): ShikiRuntime {
  const languageLoads = new Map<string, Promise<void>>()
  let highlighterPromise: Promise<HighlighterCore> | null = null

  function getHighlighter(): Promise<HighlighterCore> {
    if (!highlighterPromise) {
      highlighterPromise = createCodeHighlighter().catch(error => {
        highlighterPromise = null
        throw error
      })
    }
    return highlighterPromise
  }

  function ensureLanguage(hl: HighlighterCore, lang: string): Promise<void> {
    const canonicalLang = resolveCodeLanguage(lang)
    if (!canonicalLang) {
      return Promise.reject(new Error(`Unsupported code language: ${lang}`))
    }
    if (hl.getLoadedLanguages().includes(canonicalLang)) {
      return Promise.resolve()
    }
    const existing = languageLoads.get(canonicalLang)
    if (existing) return existing

    const loader = getLanguageLoader(canonicalLang)
    if (!loader) {
      return Promise.reject(new Error(`Unsupported code language: ${canonicalLang}`))
    }

    const loadPromise = (async () => {
      const grammar = await loader()
      if (!hl.getLoadedLanguages().includes(canonicalLang)) {
        await hl.loadLanguage(grammar.default as never)
      }
    })().finally(() => {
      if (languageLoads.get(canonicalLang) === loadPromise) {
        languageLoads.delete(canonicalLang)
      }
    })

    languageLoads.set(canonicalLang, loadPromise)
    return loadPromise
  }

  async function highlight(lang: string, src: string): Promise<string> {
    const canonicalLang = resolveCodeLanguage(lang)
    if (!canonicalLang) {
      throw new Error(`Unsupported code language: ${lang}`)
    }
    const hl = await getHighlighter()
    await ensureLanguage(hl, canonicalLang)
    return hl.codeToHtml(src, {
      lang: canonicalLang,
      themes: { light: SHIKI_LIGHT_THEME, dark: SHIKI_DARK_THEME },
      defaultColor: "light",
    })
  }

  return {
    getHighlighter,
    isWarm: () => highlighterPromise !== null,
    ensureLanguage,
    highlight,
    reset() {
      highlighterPromise = null
      languageLoads.clear()
    },
  }
}

export interface ShikiWorkerHandler {
  readonly handleMessage: (request: ShikiWorkerRequest) => void
}

export function createShikiWorkerHandler(
  postResponse: (response: ShikiWorkerResponse) => void,
  runtime: ShikiRuntime = createShikiRuntime(),
): ShikiWorkerHandler {
  return {
    handleMessage(request) {
      if (request.type === "warmup") {
        void runtime.getHighlighter()
          .then(() => postResponse({ type: "ready" }))
          .catch(() => {})
        return
      }
      void runtime.highlight(request.lang, request.src).then(
        html => {
          postResponse({ type: "result", id: request.id, html })
        },
        error => {
          const message = error instanceof Error ? error.message : String(error)
          postResponse({ type: "error", id: request.id, message })
        },
      )
    },
  }
}
