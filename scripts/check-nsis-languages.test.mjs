import assert from "node:assert/strict"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

const ROOT = fileURLToPath(new URL("..", import.meta.url))
const TAURI_DIR = join(ROOT, "apps", "desktop", "src-tauri")
const TAURI_CONF_PATH = join(TAURI_DIR, "tauri.conf.json")

const EXPECTED_LANGUAGES = ["English", "SimpChinese", "Japanese", "Korean"]

const EXPECTED_TAURI_KEYS = [
  "addOrReinstall",
  "alreadyInstalled",
  "alreadyInstalledLong",
  "appRunning",
  "noPermissionToCloseApp",
  "appRunningOkKill",
  "chooseMaintenanceOption",
  "chooseHowToInstall",
  "createDesktop",
  "dontUninstall",
  "dontUninstallDowngrade",
  "failedToKillApp",
  "installingWebview2",
  "newerVersionInstalled",
  "older",
  "olderOrUnknownVersionInstalled",
  "silentDowngrades",
  "unableToUninstall",
  "uninstallApp",
  "uninstallBeforeInstalling",
  "unknown",
  "webview2AbortError",
  "webview2DownloadError",
  "webview2DownloadSuccess",
  "webview2Downloading",
  "webview2InstallError",
  "webview2InstallSuccess",
  "deleteAppData",
]

const EXPECTED_OMD_KEYS = [
  "OMD_WELCOME_TITLE",
  "OMD_WELCOME_TEXT",
  "OMD_FINISH_TITLE",
  "OMD_FINISH_TEXT",
  "OMD_MSI_REMNANT_BLOCK",
  "OMD_SILENT_MSI_BLOCK",
]

const EXPECTED_ALL_KEYS = [...EXPECTED_TAURI_KEYS, ...EXPECTED_OMD_KEYS].sort()

const LANG_STRING_RE = /^LangString\s+([A-Za-z0-9_]+)\s+\$\{(LANG_[A-Z0-9_]+)\}\s+"(.*)"$/

function readNsisConfig() {
  const conf = JSON.parse(readFileSync(TAURI_CONF_PATH, "utf8"))
  return conf.bundle?.windows?.nsis
}

function parseLanguageFile(filePath, expectedLangId) {
  const content = readFileSync(filePath, "utf8").replace(/^\uFEFF/, "")
  const keys = new Map()
  const lines = content.split(/\r?\n/)
  for (let index = 0; index < lines.length; index++) {
    const trimmed = lines[index].trim()
    if (trimmed === "" || trimmed.startsWith(";")) continue
    const match = LANG_STRING_RE.exec(trimmed)
    assert.ok(match, `${filePath}:${index + 1} is not a valid LangString declaration: ${trimmed}`)
    const [, key, langId, value] = match
    assert.equal(
      langId,
      expectedLangId,
      `${filePath}:${index + 1} used \${${langId}} instead of \${${expectedLangId}}`,
    )
    assert.ok(!keys.has(key), `${filePath}:${index + 1} duplicates LangString key ${key}`)
    assert.ok(value.trim().length > 0, `${filePath}:${index + 1} has empty value for ${key}`)
    assert.doesNotMatch(
      value,
      /(?<!\$)"/,
      `${filePath}:${index + 1} has unescaped quote in ${key}: ${value}`,
    )
    keys.set(key, value)
  }
  return keys
}

test("tauri.conf.json configures all expected NSIS languages with English first", () => {
  const nsis = readNsisConfig()
  assert.ok(nsis, "missing bundle.windows.nsis in tauri.conf.json")
  assert.deepEqual(nsis.languages, EXPECTED_LANGUAGES)
  assert.equal(nsis.languages[0], "English")
  assert.equal(nsis.displayLanguageSelector, true)

  const customLanguages = Object.keys(nsis.customLanguageFiles ?? {})
  assert.deepEqual([...customLanguages].sort(), [...nsis.languages].sort())
})

test("all NSIS custom language files exist, use matching LANG ids, and share identical LangString keys", () => {
  const nsis = readNsisConfig()

  for (const language of nsis.languages) {
    const relPath = nsis.customLanguageFiles[language]
    assert.ok(relPath, `missing customLanguageFiles entry for ${language}`)
    const absPath = join(TAURI_DIR, relPath)
    assert.ok(existsSync(absPath), `missing NSIS language file for ${language}: ${absPath}`)

    const expectedLangId = `LANG_${language.toUpperCase()}`
    const parsed = parseLanguageFile(absPath, expectedLangId)
    assert.deepEqual(
      [...parsed.keys()].sort(),
      EXPECTED_ALL_KEYS,
      `LangString key mismatch in ${relPath}`,
    )
  }
})

test("installer-text.nsh avoids pre-MUI_LANGUAGE LangString definitions and uses all oh-my-md LangStrings", () => {
  const nsis = readNsisConfig()
  const hookPath = join(TAURI_DIR, nsis.installerHooks)
  assert.ok(existsSync(hookPath), `missing installerHooks file: ${hookPath}`)

  const content = readFileSync(hookPath, "utf8")
  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (trimmed === "" || trimmed.startsWith(";")) continue
    assert.doesNotMatch(
      trimmed,
      /^LangString\b/i,
      `installerHooks must not declare LangString before MUI_LANGUAGE: ${trimmed}`,
    )
  }

  for (const key of EXPECTED_OMD_KEYS) {
    assert.ok(
      content.includes(`$(${key})`),
      `installerHooks does not reference $(${key})`,
    )
  }
})
