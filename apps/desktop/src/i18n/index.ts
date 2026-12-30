import { useMemo, useSyncExternalStore } from "react"
import { getGlobalLogger } from "../logger"
import {
  documentLang,
  FALLBACK_LOCALE,
  resolveLocale,
  type Locale,
  type StoredLocale,
} from "./locales"
import { en } from "./messages/en"

export { documentLang, FALLBACK_LOCALE, resolveLocale, type Locale }
export { isLocale, isStoredLocale, localeOptions, LOCALES, type StoredLocale } from "./locales"

export type Translator = (key: string, params?: Record<string, string | number>) => string
export type MenuLocaleSetter = (locale: Locale) => void | Promise<void>

type MessageCatalog = Record<string, string>
type CatalogLoader = () => Promise<MessageCatalog>

const catalogs: Partial<Record<Locale, MessageCatalog>> = {
  [FALLBACK_LOCALE]: en,
}

const catalogLoaders: Record<Exclude<Locale, typeof FALLBACK_LOCALE>, CatalogLoader> = {
  zh: () => import("./messages/zh").then(m => m.zh),
  ja: () => import("./messages/ja").then(m => m.ja),
  ko: () => import("./messages/ko").then(m => m.ko),
}

let current: Locale = FALLBACK_LOCALE
let requestSeq = 0
const listeners = new Set<() => void>()
let menuSetter: MenuLocaleSetter = () => {}
let menuSynced = true

export function syncDocumentLang(locale: Locale): void {
  if (typeof document === "undefined") return
  document.documentElement.lang = documentLang(locale)
}

syncDocumentLang(current)

function emit(): void {
  for (const fn of listeners) fn()
}

function commitLocale(locale: Locale): void {
  current = locale
  syncDocumentLang(current)
  emit()
  void notifyMenu()
}

function applyLocale(stored: StoredLocale): Promise<Locale> {
  const target = resolveLocale(stored)
  const seq = ++requestSeq
  if (target === FALLBACK_LOCALE || catalogs[target]) {
    commitLocale(target)
    return Promise.resolve(current)
  }
  const loader = catalogLoaders[target]
  return loader().then(
    catalog => {
      catalogs[target] = catalog
      if (seq !== requestSeq) return current
      commitLocale(target)
      return current
    },
    error => {
      getGlobalLogger().warn("i18n", `failed to load locale ${target}: ${String(error)}`)
      if (!menuSynced && seq === requestSeq) void notifyMenu()
      return current
    },
  )
}

export function getLocale(): Locale {
  return current
}

export function getDocumentLang(): string {
  return documentLang(current)
}

export function subscribe(fn: () => void): () => void {
  listeners.add(fn)
  return () => { listeners.delete(fn) }
}

export function initLocale(stored: StoredLocale, setMenuLocale?: MenuLocaleSetter): Promise<Locale> {
  if (setMenuLocale) {
    menuSetter = setMenuLocale
    menuSynced = false
  }
  return applyLocale(stored)
}

export function setLocale(stored: StoredLocale): Promise<Locale> {
  return applyLocale(stored)
}

function notifyMenu(): Promise<void> {
  menuSynced = true
  return Promise.resolve(menuSetter(current)).catch(error => {
    getGlobalLogger().warn("i18n", `set_menu_locale failed: ${String(error)}`)
  })
}

function interpolate(template: string, params?: Record<string, string | number>): string {
  if (!params) return template
  return template.replace(/\{(\w+)\}/g, (_, k: string) =>
    params[k] !== undefined ? String(params[k]) : `{${k}}`)
}

function translate(
  table: MessageCatalog,
  key: string,
  params?: Record<string, string | number>,
): string {
  const template = table[key]
  if (template === undefined) {
    if (import.meta.env?.DEV) getGlobalLogger().debug("i18n", `missing key: ${key}`)
    return key
  }
  return interpolate(template, params)
}

export function t(key: string, params?: Record<string, string | number>): string {
  return translate(catalogs[current] ?? en, key, params)
}

export function useT(): Translator {
  const locale = useSyncExternalStore(subscribe, getLocale, getLocale)
  return useMemo(() => {
    const table = catalogs[locale] ?? en
    return (key: string, params?: Record<string, string | number>) => translate(table, key, params)
  }, [locale])
}
