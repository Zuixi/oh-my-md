import { existsSync, readFileSync } from "node:fs"
import { resolve } from "node:path"
import { describe, expect, it } from "vitest"

function readJson(relativePath: string): unknown {
  return JSON.parse(
    readFileSync(new URL(relativePath, import.meta.url), "utf8"),
  ) as unknown
}

function resolveTauriAsset(relativePath: string): string {
  return resolve(process.cwd(), "src-tauri", relativePath)
}

// WixUI draws transparent page titles over this strip of the WiX banner.
// Keep in sync with WIX_BANNER_TITLE_SAFE_W / BANNER_BG in
// scripts/generate_installer_images.py.
const WIX_BANNER_TITLE_SAFE_W = 220
const WIX_BANNER_BG: [number, number, number] = [243, 244, 246]

function bmpDimensions(relativePath: string): { width: number; height: number } {
  const buf = readFileSync(resolveTauriAsset(relativePath))
  return {
    width: buf.readInt32LE(18),
    height: Math.abs(buf.readInt32LE(22)),
  }
}

function readBmpPixels(relativePath: string): {
  width: number
  height: number
  pixelAt: (x: number, y: number) => [number, number, number]
} {
  const buf = readFileSync(resolveTauriAsset(relativePath))
  const pixelDataOffset = buf.readUInt32LE(10)
  const width = buf.readInt32LE(18)
  const height = buf.readInt32LE(22)
  if (buf.readUInt16LE(28) !== 24 || buf.readUInt32LE(30) !== 0 || height < 0) {
    throw new Error(`expected an uncompressed bottom-up 24-bit BMP: ${relativePath}`)
  }
  const stride = Math.floor((24 * width + 31) / 32) * 4
  return {
    width,
    height,
    pixelAt: (x, y) => {
      const offset = pixelDataOffset + (height - 1 - y) * stride + x * 3
      // BMP rows are B,G,R; return RGB.
      return [buf[offset + 2]!, buf[offset + 1]!, buf[offset]!]
    },
  }
}

describe("Tauri frontend security configuration", () => {
  it("withholds direct dialog plugin permissions so every picker mints its grant in Rust", () => {
    const capability = readJson("../src-tauri/capabilities/default.json") as {
      permissions: string[]
    }

    expect(capability.permissions).not.toContain("dialog:allow-open")
    expect(capability.permissions).not.toContain("dialog:allow-save")
    expect(capability.permissions).not.toContain("dialog:default")
  })

  it("enables a CSP that limits scripts and local image loading", () => {
    const config = readJson("../src-tauri/tauri.conf.json") as {
      app: { security: { csp: string | null } }
    }
    const csp = config.app.security.csp

    expect(csp).toContain("default-src 'self'")
    expect(csp).toContain("script-src 'self'")
    expect(csp).toContain("img-src 'self' omdasset: http://omdasset.localhost data: https:")
    // Production loads from tauri://localhost; the Vite dev server talks over
    // the same IPC channel, and exportImages fetches tokenized local assets via
    // omdasset, so connect-src allows both IPC and omdasset without websocket sources.
    const connectSrc = (csp ?? "")
      .split(";")
      .map(part => part.trim())
      .find(part => part.startsWith("connect-src ")) ?? ""
    expect(connectSrc).toContain("ipc:")
    expect(connectSrc).toContain("http://ipc.localhost")
    expect(connectSrc).toContain("omdasset:")
    expect(connectSrc).toContain("http://omdasset.localhost")
    expect(csp).not.toContain("ws:")
    // Remote content must not be able to re-interpret the document.
    for (const directive of [
      "object-src 'none'",
      "base-uri 'none'",
      "form-action 'none'",
      "frame-ancestors 'none'",
    ]) {
      expect(csp).toContain(directive)
    }
  })

  it("configures the exact HTTPS Pages stable endpoint and shipped public key", () => {
    const config = readJson("../src-tauri/tauri.conf.json") as {
      bundle: { createUpdaterArtifacts?: boolean }
      plugins?: { updater?: { endpoints?: string[]; pubkey?: string } }
    }

    expect(config.bundle.createUpdaterArtifacts).toBe(true)
    expect(config.plugins?.updater?.endpoints).toEqual([
      "https://zuixi.github.io/oh-my-md/updates/stable/latest.json",
    ])
    expect(config.plugins?.updater?.pubkey).toBe(
      "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IEUxNEIyRDIyNUExRTY5QgpSV1NiNXFFbDBySVVEaWFnYi9SWU1nWW1Wb2V5U3VMd2FscnQvQ0ZmU2wyQkVPMHhFWjE1ZVluTwo=",
    )
  })

  it("registers the official updater and process plugins", () => {
    const libRs = readFileSync(resolve(process.cwd(), "src-tauri/src/lib.rs"), "utf8")

    expect(libRs).toContain(".plugin(tauri_plugin_updater::Builder::new().build())")
    expect(libRs).toContain(".plugin(tauri_plugin_process::init())")
  })

  it("withholds direct updater and process plugin permissions from the webview", () => {
    const capability = readJson("../src-tauri/capabilities/default.json") as {
      permissions: string[]
    }

    // All update network fetches, resumable downloads, signature verification,
    // installation, and clean restarts go through narrow Rust commands rather
    // than direct webview plugin grants.
    for (const permission of [
      "updater:default",
      "updater:allow-check",
      "updater:allow-download",
      "updater:allow-install",
      "updater:allow-download-and-install",
      "process:default",
      "process:allow-restart",
      "process:allow-exit",
    ]) {
      expect(capability.permissions).not.toContain(permission)
    }
    expect(capability.permissions).toEqual(["core:default"])
  })

  it("does not enable insecure updater transport or downgrade behavior", () => {
    const config = readJson("../src-tauri/tauri.conf.json") as {
      plugins?: {
        updater?: {
          dangerousInsecureTransportProtocol?: boolean
          dangerousAcceptInvalidCerts?: boolean
          dangerousAcceptInvalidHostnames?: boolean
          allowDowngrades?: boolean
          requireSignedVersion?: boolean
          endpoints?: string[]
        }
      }
    }
    const updater = config.plugins?.updater ?? {}

    expect(updater.dangerousInsecureTransportProtocol).toBeUndefined()
    expect(updater.dangerousAcceptInvalidCerts).toBeUndefined()
    expect(updater.dangerousAcceptInvalidHostnames).toBeUndefined()
    expect(updater.allowDowngrades).toBeUndefined()
    expect(updater.requireSignedVersion).toBe(true)
    expect(updater.endpoints !== undefined && updater.endpoints.length > 0).toBe(true)
    for (const endpoint of updater.endpoints ?? []) {
      expect(endpoint.startsWith("https://")).toBe(true)
    }
  })

  it("does not grant a permanent wildcard asset protocol scope", () => {
    const config = readJson("../src-tauri/tauri.conf.json") as {
      app: {
        security: { assetProtocol: { enable: boolean; scope: string[] } }
      }
    }

    expect(config.app.security.assetProtocol.enable).toBe(false)
    expect(config.app.security.assetProtocol.scope).toEqual([])
  })

  it("ships bundle metadata every installer format needs", () => {
    // `publisher` and `shortDescription` land in the NSIS/MSI/deb/rpm metadata;
    // `copyright` becomes the Windows exe LegalCopyright and the macOS bundle
    // copyright; `homepage`/`license` feed the AppImage and desktop entries;
    // `category` is the macOS App Store category and the freedesktop section.
    // `tauri::generate_context!()` rejects an unknown category at build time.
    const config = readJson("../src-tauri/tauri.conf.json") as {
      bundle: {
        publisher?: string
        copyright?: string
        homepage?: string
        license?: string
        longDescription?: string
        category?: string
        shortDescription?: string
      }
    }

    expect(config.bundle.publisher).toBe("Qing Zee")
    expect(config.bundle.copyright).toBe(
      "Copyright © 2026 Qing Zee and the oh-my-md contributors",
    )
    expect(config.bundle.homepage).toBe("https://github.com/Zuixi/oh-my-md")
    expect(config.bundle.license).toBe("Apache-2.0")
    expect(config.bundle.longDescription).toContain("Markdown editor")
    expect(config.bundle.category).toBe("DeveloperTool")
    expect(config.bundle.shortDescription).toBe("Fast, source-faithful Markdown editor")
  })
})

describe("platform-specific Rust code", () => {
  it("does not compile macOS-only export helpers into Linux release builds", () => {
    const exportRs = readFileSync(resolve(process.cwd(), "src-tauri/src/export.rs"), "utf8")

    expect(exportRs).toMatch(
      /#\[cfg\(target_os = "macos"\)\]\s+#\[path = "export_native\.rs"\]\s+pub\(crate\) mod platform;/,
    )
    expect(exportRs).toMatch(
      /#\[cfg\(windows\)\]\s+#\[path = "export_windows\.rs"\]\s+pub\(crate\) mod platform;/,
    )
    expect(exportRs).toMatch(
      /#\[cfg\(target_os = "linux"\)\]\s+#\[path = "export_linux\.rs"\]\s+pub\(crate\) mod platform;/,
    )
    // The measurement/ready protocol is shared by every backend.
    expect(exportRs).toContain("pub(crate) fn measure_export_script")
  })

  it("does not compile Unix xattr helpers into Windows release builds", () => {
    const saveRs = readFileSync(resolve(process.cwd(), "src-tauri/src/documents/save.rs"), "utf8")
    const saveMetaRs = readFileSync(
      resolve(process.cwd(), "src-tauri/src/documents/save_meta.rs"),
      "utf8",
    )

    expect(saveRs).not.toContain("#[cfg(not(target_os = \"macos\"))]\nfn is_required_xattr")
    expect(saveMetaRs).not.toContain("#[cfg(not(target_os = \"macos\"))]\nfn is_required_xattr")
    expect(saveMetaRs).toMatch(
      /#\[cfg\(target_os = "macos"\)\]\s+fn metadata_failed/,
    )
  })
})

describe("Windows installer branding assets", () => {
  it("uses NSIS sidebar and WiX bitmaps at the required aspect ratios", () => {
    const config = readJson("../src-tauri/tauri.conf.json") as {
      bundle: {
        windows: {
          nsis: { headerImage?: string; sidebarImage: string }
          wix: { bannerPath: string; dialogImagePath: string }
        }
      }
    }
    const nsis = config.bundle.windows.nsis
    const wix = config.bundle.windows.wix

    expect(nsis.headerImage).toBeUndefined()

    for (const relativePath of [
      nsis.sidebarImage,
      wix.bannerPath,
      wix.dialogImagePath,
    ]) {
      expect(existsSync(resolveTauriAsset(relativePath))).toBe(true)
    }

    expect(bmpDimensions(nsis.sidebarImage)).toEqual({ width: 164, height: 314 })
    expect(bmpDimensions(wix.bannerPath)).toEqual({ width: 493, height: 58 })
    expect(bmpDimensions(wix.dialogImagePath)).toEqual({ width: 493, height: 312 })
  })

  it("keeps the WiX banner title strip clean for WixUI's overlaid page titles", () => {
    const config = readJson("../src-tauri/tauri.conf.json") as {
      bundle: { windows: { wix: { bannerPath: string } } }
    }
    const bmp = readBmpPixels(config.bundle.windows.wix.bannerPath)
    expect(bmp.width).toBe(493)
    expect(bmp.height).toBe(58)

    // WixUI paints a transparent black page title ("Installing oh-my-md", …)
    // over X=15..215 dialog units of the banner on every inner page, at any
    // DPI. Anything baked into that strip collides with the title text and
    // renders as overlapping glyphs (see known-gotchas installer section).
    // Must stay in sync with WIX_BANNER_TITLE_SAFE_W / BANNER_BG in
    // scripts/generate_installer_images.py.
    const offenders: string[] = []
    for (let y = 0; y < bmp.height; y++) {
      for (let x = 0; x < WIX_BANNER_TITLE_SAFE_W; x++) {
        const [r, g, b] = bmp.pixelAt(x, y)
        if (
          Math.abs(r - WIX_BANNER_BG[0]) > 2 ||
          Math.abs(g - WIX_BANNER_BG[1]) > 2 ||
          Math.abs(b - WIX_BANNER_BG[2]) > 2
        ) {
          if (offenders.length < 5) offenders.push(`(${x}, ${y}) rgb(${r}, ${g}, ${b})`)
        }
      }
    }
    expect(offenders).toEqual([])
  })

  it("wires NSIS copy hooks and SimpChinese language file", () => {
    const config = readJson("../src-tauri/tauri.conf.json") as {
      bundle: {
        windows: {
          nsis: {
            installerHooks: string
            customLanguageFiles: Record<string, string>
          }
        }
      }
    }
    const nsis = config.bundle.windows.nsis

    expect(existsSync(resolveTauriAsset(nsis.installerHooks))).toBe(true)
    expect(nsis.customLanguageFiles.SimpChinese).toBe(
      "windows/nsis-languages/SimpChinese.nsh",
    )
    expect(existsSync(resolveTauriAsset(nsis.customLanguageFiles.SimpChinese))).toBe(true)
  })
})
