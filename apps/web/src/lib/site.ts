import release from "../data/generated/release.json"

export const SITE_URL = "https://oh-my-md.app"
export const SITE_NAME = "oh-my-md"
export const REPO_URL = "https://github.com/Zuixi/oh-my-md"
export const RELEASES_URL = `${REPO_URL}/releases`
export const SECURITY_URL = `${REPO_URL}/blob/main/SECURITY.md`
export const LICENSE_URL = `${REPO_URL}/blob/main/LICENSE`
export const CONTRIBUTING_URL = `${REPO_URL}/blob/main/CONTRIBUTING.md`
export const ISSUES_URL = `${REPO_URL}/issues`
export const WINGET_ID = "Zuixi.oh-my-md"

export const RELEASE = release

export type Locale = "en" | "zh"

export function localePath(locale: Locale, path: string): string {
  const clean = path === "/" ? "" : path.replace(/\/+$/, "")
  if (locale === "zh") return `/zh${clean}` || "/zh"
  return clean || "/"
}

export function alternateUrls(path: string): { en: string; zh: string; xDefault: string } {
  const clean = path === "/" ? "" : path.replace(/\/+$/, "")
  const en = `${SITE_URL}${clean || "/"}`
  const zh = `${SITE_URL}/zh${clean}`
  return { en, zh, xDefault: en }
}
