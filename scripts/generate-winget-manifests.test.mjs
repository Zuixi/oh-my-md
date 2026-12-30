import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { test } from "node:test"
import {
  WINGET_MANIFEST_VERSION,
  WINGET_PACKAGE_ID,
  buildWingetManifests,
  readTauriMetadata,
} from "./generate-winget-manifests.mjs"

const SCRIPT = fileURLToPath(new URL("./generate-winget-manifests.mjs", import.meta.url))
const SAMPLE_SHA = "d10d114dff36420a017241ead3f7295263f09cee4835849377f7fae95fc1739a"

test("generates all six WinGet manifests with expected URL, uppercase SHA256, and Tauri metadata", (t) => {
  const outDir = mkdtempSync(join(tmpdir(), "omd-winget-"))
  t.after(() => rmSync(outDir, { recursive: true, force: true }))

  const result = spawnSync(
    process.execPath,
    [
      SCRIPT,
      "--version",
      "v0.1.6",
      "--sha256",
      SAMPLE_SHA,
      "--release-date",
      "2026-11-25",
      "--out",
      outDir,
    ],
    { encoding: "utf8" },
  )
  assert.equal(result.status, 0, result.stderr || result.stdout)

  const dir = join(outDir, "manifests", "z", "Zuixi", "oh-my-md", "0.1.6")
  const versionFile = join(dir, `${WINGET_PACKAGE_ID}.yaml`)
  const installerFile = join(dir, `${WINGET_PACKAGE_ID}.installer.yaml`)
  const enLocaleFile = join(dir, `${WINGET_PACKAGE_ID}.locale.en-US.yaml`)
  const zhLocaleFile = join(dir, `${WINGET_PACKAGE_ID}.locale.zh-CN.yaml`)
  const jaLocaleFile = join(dir, `${WINGET_PACKAGE_ID}.locale.ja-JP.yaml`)
  const koLocaleFile = join(dir, `${WINGET_PACKAGE_ID}.locale.ko-KR.yaml`)

  for (const file of [
    versionFile,
    installerFile,
    enLocaleFile,
    zhLocaleFile,
    jaLocaleFile,
    koLocaleFile,
  ]) {
    assert.ok(existsSync(file), `missing generated manifest: ${file}`)
  }

  const meta = readTauriMetadata()
  const versionYaml = readFileSync(versionFile, "utf8")
  const installerYaml = readFileSync(installerFile, "utf8")
  const enLocaleYaml = readFileSync(enLocaleFile, "utf8")
  const zhLocaleYaml = readFileSync(zhLocaleFile, "utf8")
  const jaLocaleYaml = readFileSync(jaLocaleFile, "utf8")
  const koLocaleYaml = readFileSync(koLocaleFile, "utf8")

  assert.match(versionYaml, new RegExp(`PackageIdentifier: ${WINGET_PACKAGE_ID}`))
  assert.match(versionYaml, /PackageVersion: 0\.1\.6/)
  assert.match(versionYaml, new RegExp(`ManifestVersion: ${WINGET_MANIFEST_VERSION}`))

  assert.match(installerYaml, /InstallerType: nullsoft/)
  assert.match(installerYaml, /Scope: user/)
  assert.doesNotMatch(installerYaml, /InstallerSwitches:/)
  assert.doesNotMatch(installerYaml, /SilentWithProgress:/)
  assert.match(installerYaml, /InstallerReturnCode: 1603/)
  assert.match(installerYaml, /ReturnResponse: custom/)
  assert.match(installerYaml, /ReturnResponseUrl: https:\/\/github\.com\/Zuixi\/oh-my-md\/blob\/main\/docs\/guides\/windows-installer\.md/)
  assert.match(installerYaml, /UpgradeBehavior: install/)
  assert.match(
    installerYaml,
    /InstallerUrl: https:\/\/github\.com\/Zuixi\/oh-my-md\/releases\/download\/v0\.1\.6\/oh-my-md_0\.1\.6_x64-setup\.exe/,
  )
  assert.match(installerYaml, new RegExp(`InstallerSha256: ${SAMPLE_SHA.toUpperCase()}`))
  assert.match(installerYaml, new RegExp(`DisplayName: ${meta.productName}`))
  assert.match(installerYaml, new RegExp(`Publisher: ${meta.publisher}`))
  assert.match(installerYaml, /ReleaseDate: 2026-11-25/)

  assert.match(enLocaleYaml, /PackageLocale: en-US/)
  assert.match(enLocaleYaml, /License: Apache-2\.0/)
  assert.match(enLocaleYaml, new RegExp(`ShortDescription: ${meta.shortDescription}`))

  for (const [locale, yaml] of [
    ["zh-CN", zhLocaleYaml],
    ["ja-JP", jaLocaleYaml],
    ["ko-KR", koLocaleYaml],
  ]) {
    assert.match(yaml, new RegExp(`PackageLocale: ${locale}`))
    assert.match(yaml, /ManifestType: locale/)
    assert.match(yaml, /ShortDescription: .+/)
    assert.match(yaml, /Description: .+/)
    assert.match(yaml, /Tags:\n- markdown\n- .+/)
    assert.match(yaml, /ReleaseNotesUrl: https:\/\/github\.com\/Zuixi\/oh-my-md\/releases\/tag\/v0\.1\.6/)
  }
})

test("rejects invalid version, sha256, or release date", () => {
  const base = {
    version: "0.1.6",
    sha256: SAMPLE_SHA,
    releaseDate: "2026-11-25",
    productName: "oh-my-md",
    publisher: "Qing Zee",
    shortDescription: "Fast, source-faithful Markdown editor",
  }

  assert.throws(() => buildWingetManifests({ ...base, version: "0.1.6-rc.1" }), /--version/)
  assert.throws(() => buildWingetManifests({ ...base, sha256: "deadbeef" }), /--sha256/)
  assert.throws(() => buildWingetManifests({ ...base, releaseDate: "2026/11/25" }), /--release-date/)
})
