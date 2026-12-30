import { createHash } from "node:crypto"
import { existsSync, readFileSync } from "node:fs"
import { resolve } from "node:path"
import { describe, expect, it } from "vitest"
import { STYLES_CSS, topLevelBlock } from "./stylesCss"
import {
  ASSETS_DIR_NAME,
  AUTHOR_NAME,
  AUTHOR_URL,
  CONTENT_MEASURE,
  COPYRIGHT_HOLDER,
  COPYRIGHT_NOTICE,
  LICENSE_NAME,
  LARGE_DOC_LINES,
  LOG_FRONTEND_BUDGET_PER_SEC,
  LOG_ERROR_BUDGET_PER_SEC,
  LOG_MAX_BATCH_RECORDS,
  LOG_MAX_MESSAGE_CHARS,
  LOG_MAX_TARGET_CHARS,
  LOG_FRONTEND_COMMAND,
  LOG_KEEP_FILES,
  LOG_LEVEL_ENV_VAR,
  LOGGING_SETTINGS_KEY,
  LOGGING_GENERATION_SETTINGS_KEY,
  PROJECT_URL,
  RELEASES_URL,
  REPO_OWNER,
  REPO_SLUG,
  TROUBLESHOOTING_URL,
  ISSUES_URL,
  LOG_MAX_FILE_BYTES,
  LOG_PATH_FIELD_HELPERS,
  LOG_RATE_LIMIT_PER_SEC,
  LOG_TAIL_READ_BYTES,
  MARKDOWN_EXTENSIONS,
  MARKDOWN_FILE_EXTENSION,
  MAX_IMAGE_BYTES,
  MAX_RECENTS,
  MAX_SEARCH_HITS,
  MAX_SNAPSHOTS_PER_FILE,
  MERMAID_DISK_CACHE_KEY_HEX_LEN,
  MERMAID_DISK_CACHE_MAX_DIMENSIONS,
  MERMAID_DISK_CACHE_MAX_DIMENSION_PX,
  MERMAID_DISK_CACHE_MAX_ENTRIES,
  MERMAID_DISK_CACHE_MAX_ENVELOPE_BYTES,
  MERMAID_DISK_CACHE_MAX_ID_BYTES,
  MERMAID_DISK_CACHE_MAX_SVG_BYTES,
  MERMAID_DISK_CACHE_MAX_TOTAL_BYTES,
  OMDASSET_TOKEN_EXPIRED,
  OMDASSET_TOKEN_STATUS_HEADER,
  OPEN_READONLY_THRESHOLD_BYTES,
  SAFE_MODE_LINES,
  SESSION_FLUSH_EVENT,
  SIDEBAR_DEFAULT_WIDTH,
  VERBOSE_LOGGING_SETTINGS_KEY,
} from "../src/constants"
import {
  EXPORT_READY_SCRIPT,
  EXPORT_READY_SCRIPT_SHA256,
  LARGE_DOC_LINES as ENGINE_LARGE_DOC_LINES,
  MERMAID_DIMENSION_CACHE_MAX_ENTRIES as ENGINE_MERMAID_MAX_DIMENSIONS,
  MERMAID_MAX_CACHED_SVG_BYTES as ENGINE_MERMAID_MAX_SVG_BYTES,
  MERMAID_MAX_DIMENSION_PX as ENGINE_MERMAID_MAX_DIMENSION_PX,
  MERMAID_MAX_ID_BYTES as ENGINE_MERMAID_MAX_ID_BYTES,
  SAFE_MODE_LINES as ENGINE_SAFE_MODE_LINES,
} from "@omd/engine"
import {
  DEFAULT_SETTINGS,
  EXPORT_SCALE_OPTIONS,
  EXPORT_WIDTH_MAX,
  EXPORT_WIDTH_MIN,
} from "../src/settings"
import { LOCALES } from "../src/i18n/locales"

/**
 * Drift guard for constants that must agree across the TS and Rust sides of
 * the Tauri IPC boundary. TypeScript cannot see Rust source, and desktop tests
 * mock services at the TS boundary, so the only guard is asserting the two
 * definitions still match. If a value legitimately changes, update both sides
 * and this test.
 */

const LIB_RS = readFileSync(resolve(process.cwd(), "src-tauri/src/lib.rs"), "utf8")
const MENU_RS = readFileSync(resolve(process.cwd(), "src-tauri/src/menu.rs"), "utf8")
const BUILD_INFO_RS = readFileSync(resolve(process.cwd(), "src-tauri/src/build_info.rs"), "utf8")
const PASTE_ASSETS_RS = readFileSync(resolve(process.cwd(), "src-tauri/src/paste_assets.rs"), "utf8")
const AUTH_SCOPE_PATH_EVAL_RS = readFileSync(
  resolve(process.cwd(), "src-tauri/src/auth_scope/path_eval.rs"),
  "utf8",
)
const WORKSPACE_RS = readFileSync(resolve(process.cwd(), "src-tauri/src/workspace.rs"), "utf8")
const DOCUMENTS_RS = readFileSync(resolve(process.cwd(), "src-tauri/src/documents.rs"), "utf8")
const SESSION_FLUSH_RS = readFileSync(resolve(process.cwd(), "src-tauri/src/session_flush.rs"), "utf8")
const LOGGING_RS = readFileSync(resolve(process.cwd(), "src-tauri/src/logging.rs"), "utf8")
const LOG_FIELDS_RS = readFileSync(resolve(process.cwd(), "src-tauri/src/logging/fields.rs"), "utf8")
const EXPORT_RS = readFileSync(resolve(process.cwd(), "src-tauri/src/export.rs"), "utf8")
const EXPORT_HOST_RS = readFileSync(resolve(process.cwd(), "src-tauri/src/export_host.rs"), "utf8")
const MERMAID_CACHE_RS = readFileSync(resolve(process.cwd(), "src-tauri/src/mermaid_cache.rs"), "utf8")
const ASSET_PROTOCOL_RS = readFileSync(resolve(process.cwd(), "src-tauri/src/asset_protocol.rs"), "utf8")
const LOCALE_RS = readFileSync(resolve(process.cwd(), "src-tauri/src/locale.rs"), "utf8")
const themeBlock = topLevelBlock

function rustConstNumber(source: string, name: string): number {
  // `u32` is here for LOG_FRONTEND_BUDGET_PER_SEC; the `*`-factor arithmetic
  // below already covers LOG_TAIL_READ_BYTES's `64 * 1024`.
  const match = new RegExp(`const ${name}: (?:usize|u64|u32) = ([^;]+);`).exec(source)
  if (!match) throw new Error(`missing Rust const ${name}`)
  return match[1]
    .split("*")
    .map(part => Number(part.trim()))
    .reduce((product, factor) => product * factor, 1)
}

function rustConstString(source: string, name: string): string {
  const match = new RegExp(`const ${name}: &str = "([^"]+)";`).exec(source)
  if (!match) throw new Error(`missing Rust const ${name}`)
  return match[1]
}

function rustConstStringList(source: string, name: string): string[] {
  const match = new RegExp(`const ${name}: (?:&\\[&str\\]|\\[&str; \\d+\\]) = &?\\[([^\\]]+)\\];`).exec(source)
  if (!match) throw new Error(`missing Rust const ${name}`)
  return [...match[1].matchAll(/"([^"]+)"/g)].map(inner => inner[1])
}

function rustLocaleTableCodes(source: string): string[] {
  const match = /const LOCALE_TABLE:\s*&\[\(&str,\s*Locale\)\]\s*=\s*&\[([^\]]+)\];/.exec(source)
  if (!match) throw new Error("missing Rust const LOCALE_TABLE")
  return [...match[1].matchAll(/"([^"]+)"/g)].map(inner => inner[1])
}

describe("cross-layer constants (TS ↔ Rust)", () => {
  it("supported locales match locale.rs LOCALE_TABLE", () => {
    expect(LOCALES.map(entry => entry.code)).toEqual(rustLocaleTableCodes(LOCALE_RS))
  })

  it("export width limits match export.rs", () => {
    expect(EXPORT_WIDTH_MIN).toBe(rustConstNumber(EXPORT_RS, "EXPORT_MIN_WIDTH_CSS"))
    expect(EXPORT_WIDTH_MAX).toBe(rustConstNumber(EXPORT_RS, "EXPORT_MAX_WIDTH_CSS"))
  })

  it("export scale steps match export.rs", () => {
    expect(EXPORT_SCALE_OPTIONS[0]).toBe(rustConstNumber(EXPORT_RS, "EXPORT_MIN_SCALE"))
    expect(EXPORT_SCALE_OPTIONS[EXPORT_SCALE_OPTIONS.length - 1]).toBe(
      rustConstNumber(EXPORT_RS, "EXPORT_MAX_SCALE"),
    )
  })

  it("image size cap matches paste_assets.rs MAX_IMAGE_BYTES", () => {
    expect(MAX_IMAGE_BYTES).toBe(rustConstNumber(PASTE_ASSETS_RS, "MAX_IMAGE_BYTES"))
  })

  // Read-only is a host verdict, not the renderer's `view.state.readOnly`: Rust
  // compares every open document against this threshold on its own. A drifted
  // copy would read a 50 MB document as writable while the UI says read-only.
  it("read-only open threshold matches documents.rs OPEN_READONLY_THRESHOLD_BYTES", () => {
    expect(OPEN_READONLY_THRESHOLD_BYTES).toBe(
      rustConstNumber(DOCUMENTS_RS, "OPEN_READONLY_THRESHOLD_BYTES"),
    )
  })

  it("recent-files cap matches lib.rs MAX_RECENT_FILES", () => {
    expect(MAX_RECENTS).toBe(rustConstNumber(LIB_RS, "MAX_RECENT_FILES"))
  })

  // The native export CSP allows inline script by hash, so the hash is a
  // security boundary: if the engine's readiness script changes and either
  // host keeps the old hash, the export handshake silently never completes
  // (or, worse, the old hash keeps whitelisting a script that no longer is
  // the one we audited).
  it("export ready-script hash matches the script body and the Rust CSP copy", () => {
    const innerScript = EXPORT_READY_SCRIPT.replace(/^<script>/, "").replace(/<\/script>$/, "")
    const digest = `sha256-${createHash("sha256").update(innerScript, "utf8").digest("base64")}`
    expect(digest).toBe(EXPORT_READY_SCRIPT_SHA256)
    const rustCopy = /const EXPORT_READY_SCRIPT_SHA256: &str =\s*"([^"]+)";/.exec(EXPORT_HOST_RS)
    expect(rustCopy?.[1]).toBe(digest)
    // The host must pin that hash instead of allowing inline script.
    expect(EXPORT_HOST_RS).toContain("script-src {script_sources}")
    expect(EXPORT_HOST_RS).not.toContain("script-src 'unsafe-inline'")
  })

  it("search hit cap matches workspace.rs MAX_SEARCH_HITS", () => {
    expect(MAX_SEARCH_HITS).toBe(rustConstNumber(WORKSPACE_RS, "MAX_SEARCH_HITS"))
  })

  it("snapshot retention cap matches workspace.rs MAX_SNAPSHOTS_PER_FILE", () => {
    expect(MAX_SNAPSHOTS_PER_FILE).toBe(
      rustConstNumber(WORKSPACE_RS, "MAX_SNAPSHOTS_PER_FILE"),
    )
  })

  it("markdown extensions match auth_scope/path_eval.rs MARKDOWN_EXTENSIONS", () => {
    expect([...MARKDOWN_EXTENSIONS]).toEqual(
      rustConstStringList(AUTH_SCOPE_PATH_EVAL_RS, "MARKDOWN_EXTENSIONS"),
    )
  })

  it("markdown file extension matches workspace.rs MARKDOWN_FILE_EXTENSION", () => {
    expect(MARKDOWN_FILE_EXTENSION).toBe(
      rustConstString(WORKSPACE_RS, "MARKDOWN_FILE_EXTENSION"),
    )
  })

  it("assets directory name matches paste_assets.rs ASSETS_DIR_NAME", () => {
    expect(ASSETS_DIR_NAME).toBe(rustConstString(PASTE_ASSETS_RS, "ASSETS_DIR_NAME"))
  })

  it("session flush event name matches session_flush.rs SESSION_FLUSH_EVENT", () => {
    expect(SESSION_FLUSH_EVENT).toBe(
      rustConstString(SESSION_FLUSH_RS, "SESSION_FLUSH_EVENT"),
    )
  })

  it("log rotation ceiling matches logging.rs LOG_MAX_FILE_BYTES", () => {
    expect(LOG_MAX_FILE_BYTES).toBe(rustConstNumber(LOGGING_RS, "LOG_MAX_FILE_BYTES"))
  })

  it("log archive retention matches logging.rs LOG_KEEP_FILES", () => {
    expect(LOG_KEEP_FILES).toBe(rustConstNumber(LOGGING_RS, "LOG_KEEP_FILES"))
  })

  it("log level env var matches logging.rs LOG_LEVEL_ENV_VAR", () => {
    expect(LOG_LEVEL_ENV_VAR).toBe(rustConstString(LOGGING_RS, "LOG_LEVEL_ENV_VAR"))
  })

  // The verbose toggle is a JSON key, not a typed field: Rust parses the blob
  // this side serializes, so a rename on one side leaves the checkbox writing a
  // key nothing reads and the level unchanged. Nothing else would catch it.
  // The opt-in key is the consent contract: Rust decides whether to write
  // anything from this JSON blob, so a rename on one side would silently keep
  // logging off (or on) regardless of the checkbox.
  it("logging opt-in key matches logging.rs LOGGING_SETTINGS_KEY", () => {
    expect(LOGGING_SETTINGS_KEY).toBe(rustConstString(LOGGING_RS, "LOGGING_SETTINGS_KEY"))
    expect(Object.keys(DEFAULT_SETTINGS)).toContain(LOGGING_SETTINGS_KEY)
    // And it must default to off, or a fresh install writes before consent.
    expect(DEFAULT_SETTINGS.loggingEnabled).toBe(false)
  })

  it("logging continuity key matches the native session scanner", () => {
    expect(LOGGING_GENERATION_SETTINGS_KEY).toBe(rustConstString(LOGGING_RS, "LOGGING_GENERATION_SETTINGS_KEY"))
    expect(Object.keys(DEFAULT_SETTINGS)).toContain(LOGGING_GENERATION_SETTINGS_KEY)
  })

  it("verbose-logging settings key matches logging.rs VERBOSE_LOGGING_SETTINGS_KEY", () => {
    expect(VERBOSE_LOGGING_SETTINGS_KEY).toBe(
      rustConstString(LOGGING_RS, "VERBOSE_LOGGING_SETTINGS_KEY"),
    )
    // And the key must be the name the settings shape actually serializes.
    expect(Object.keys(DEFAULT_SETTINGS)).toContain(VERBOSE_LOGGING_SETTINGS_KEY)
  })

  it("frontend log command name matches logging.rs LOG_FRONTEND_COMMAND", () => {
    expect(LOG_FRONTEND_COMMAND).toBe(rustConstString(LOGGING_RS, "LOG_FRONTEND_COMMAND"))
  })

  it("Rust frontend budget matches logging.rs LOG_FRONTEND_BUDGET_PER_SEC", () => {
    expect(LOG_FRONTEND_BUDGET_PER_SEC).toBe(
      rustConstNumber(LOGGING_RS, "LOG_FRONTEND_BUDGET_PER_SEC"),
    )
  })

  it("bounds frontend batches, individual records, and the independent error reserve on both sides", () => {
    for (const [name, value] of Object.entries({ LOG_ERROR_BUDGET_PER_SEC, LOG_MAX_BATCH_RECORDS, LOG_MAX_MESSAGE_CHARS, LOG_MAX_TARGET_CHARS })) {
      expect(rustConstNumber(LOGGING_RS, name), name).toBe(value)
    }
  })

  it("log tail read size matches logging.rs LOG_TAIL_READ_BYTES", () => {
    expect(LOG_TAIL_READ_BYTES).toBe(rustConstNumber(LOGGING_RS, "LOG_TAIL_READ_BYTES"))
  })

  it("path-field markers match the shared fixture the redactor parses", () => {
    // §3.7's grammar is one fixture consumed by the Rust and TS tests alike.
    // The constant's "no drift assertion yet" note is what this replaces: the
    // marker is now asserted against the fixture and against the literal the
    // Rust helper formats, so a rename on either side cannot pass silently.
    const fixture = JSON.parse(
      readFileSync(resolve(process.cwd(), "test/fixtures/logPathCases.json"), "utf8"),
    ) as { single: { field: string }[]; multi: { field: string }[] }

    const [singlePrefix, pathsPrefix] = LOG_PATH_FIELD_HELPERS
    expect(fixture.single[0].field.startsWith(singlePrefix)).toBe(true)
    expect(fixture.multi[0].field.startsWith(pathsPrefix)).toBe(true)
    expect(LOG_FIELDS_RS).toContain(`format!("${singlePrefix}{}`)
    expect(LOG_FIELDS_RS).toContain(`format!("${pathsPrefix.slice(0, -1)}`)
  })

  it("Rust frontend budget stays above the frontend rate limit", () => {
    // Otherwise layer 4 silently truncates records the facade considers legitimate.
    expect(LOG_FRONTEND_BUDGET_PER_SEC).toBeGreaterThan(LOG_RATE_LIMIT_PER_SEC)
  })

  it("editor column measure matches styles.css", () => {
    expect(CONTENT_MEASURE).toBe("clamp(54em, 76%, 76em)")
    expect(STYLES_CSS.match(/--omd-content-width\s*:/g)).toHaveLength(1)
    expect(themeBlock(":root")).toContain(`--omd-content-width: ${CONTENT_MEASURE};`)
    expect(themeBlock(':root,\nhtml[data-theme="light"]')).not.toMatch(/--omd-content-width\s*:/)
    expect(themeBlock('html[data-theme="dark"]')).not.toMatch(/--omd-content-width\s*:/)
  })

  it("sidebar default width matches styles.css --omd-sidebar-width fallback", () => {
    expect(STYLES_CSS).toContain(`var(--omd-sidebar-width, ${SIDEBAR_DEFAULT_WIDTH}px)`)
  })

  it("outline sidebar (sidebar-secondary) default width matches the file sidebar default", () => {
    // The outline panel has no drag resizer, so its fixed width must track the
    // file sidebar's *default* (not its live drag var).
    expect(STYLES_CSS).toMatch(
      new RegExp(`\\.sidebar-secondary\\s*\\{[^}]*width:\\s*${SIDEBAR_DEFAULT_WIDTH}px`, "m"),
    )
  })

  it("large-doc thresholds match engine constants", () => {
    expect(LARGE_DOC_LINES).toBe(ENGINE_LARGE_DOC_LINES)
    expect(SAFE_MODE_LINES).toBe(ENGINE_SAFE_MODE_LINES)
  })

  it("persistent Mermaid disk cache bounds match mermaid_cache.rs and @omd/engine", () => {
    for (const [name, value] of Object.entries({
      MERMAID_DISK_CACHE_KEY_HEX_LEN,
      MERMAID_DISK_CACHE_MAX_SVG_BYTES,
      MERMAID_DISK_CACHE_MAX_ENVELOPE_BYTES,
      MERMAID_DISK_CACHE_MAX_TOTAL_BYTES,
      MERMAID_DISK_CACHE_MAX_ENTRIES,
      MERMAID_DISK_CACHE_MAX_DIMENSIONS,
      MERMAID_DISK_CACHE_MAX_ID_BYTES,
      MERMAID_DISK_CACHE_MAX_DIMENSION_PX,
    })) {
      expect(rustConstNumber(MERMAID_CACHE_RS, name), name).toBe(value)
    }
    expect(MERMAID_DISK_CACHE_MAX_SVG_BYTES).toBe(ENGINE_MERMAID_MAX_SVG_BYTES)
    expect(MERMAID_DISK_CACHE_MAX_DIMENSIONS).toBe(ENGINE_MERMAID_MAX_DIMENSIONS)
    expect(MERMAID_DISK_CACHE_MAX_ID_BYTES).toBe(ENGINE_MERMAID_MAX_ID_BYTES)
    expect(MERMAID_DISK_CACHE_MAX_DIMENSION_PX).toBe(ENGINE_MERMAID_MAX_DIMENSION_PX)
  })
})

describe("dark mode coverage (styles.css ↔ SettingsModal.tsx)", () => {
  const SETTINGS_MODAL_TSX = readFileSync(resolve(process.cwd(), "src/SettingsModal.tsx"), "utf8")

  it("light and dark theme blocks declare matching color-scheme", () => {
    // Native scrollbars and form controls follow color-scheme, not
    // data-theme variables — omitting it leaves them light in dark mode.
    expect(themeBlock(':root,\nhtml[data-theme="light"]')).toContain("color-scheme: light")
    expect(themeBlock('html[data-theme="dark"]')).toContain("color-scheme: dark")
  })

  it("settings footer button classes used by SettingsModal exist in styles.css", () => {
    for (const cls of ["settings-btn-primary", "settings-btn-secondary"]) {
      expect(SETTINGS_MODAL_TSX).toContain(cls)
      expect(new RegExp(`\\.${cls}\\s*\\{`).test(STYLES_CSS)).toBe(true)
    }
  })
})

// The two user-facing links live in Settings, so a fork rename (or a move of the
// guide) would silently ship a 404 from inside the product. Both must be built
// from the same owner/repo as the release URLs.
describe("user-facing URLs", () => {
  it("builds every fixed URL from the same repository slug", () => {
    expect(RELEASES_URL).toContain(REPO_SLUG)
    expect(PROJECT_URL).toContain(REPO_SLUG)
    expect(TROUBLESHOOTING_URL).toContain(REPO_SLUG)
    expect(ISSUES_URL).toContain(REPO_SLUG)
    expect(TROUBLESHOOTING_URL.endsWith("/docs/guides/troubleshooting.md")).toBe(true)
  })

  it("keeps the native macOS About panel on the same project URL", () => {
    expect(MENU_RS).toContain(`const PROJECT_URL: &str = "${PROJECT_URL}";`)
  })

  it("keeps the About dialog icon identical to the bundle icon", () => {
    // The dialog imports a Vite asset, so it cannot reference src-tauri directly;
    // this guard makes a regenerated icon fail loudly instead of drifting.
    const dialogIcon = createHash("sha256")
      .update(readFileSync(resolve(process.cwd(), "src/assets/app-icon.png")))
      .digest("hex")
    const bundleIcon = createHash("sha256")
      .update(readFileSync(resolve(process.cwd(), "src-tauri/icons/128x128@2x.png")))
      .digest("hex")
    expect(dialogIcon).toBe(bundleIcon)
  })

  it("points the guide at a file the repository actually has", () => {
    // The URL is the shipped contract; this keeps the local path honest too.
    expect(existsSync(resolve(process.cwd(), "../../docs/guides/troubleshooting.md"))).toBe(true)
  })
})

// The author identity is stamped into Windows installer metadata (ARP
// Publisher, exe LegalCopyright), the macOS About panel, and the in-app About
// dialog. Four copies exist because tauri.conf.json, Rust, and TS cannot share
// a module; this guard makes a rename fail loudly instead of shipping a mix of
// old and new names.
describe("author identity", () => {
  const CONF = JSON.parse(readFileSync(
    resolve(process.cwd(), "src-tauri/tauri.conf.json"),
    "utf8",
  )) as {
    bundle: { publisher: string; copyright: string; homepage: string; license: string }
  }

  it("keeps the bundle metadata on the same author and copyright", () => {
    expect(AUTHOR_URL).toBe(`https://github.com/${REPO_OWNER}`)
    expect(CONF.bundle.publisher).toBe(AUTHOR_NAME)
    expect(CONF.bundle.copyright).toBe(`Copyright ${COPYRIGHT_NOTICE}`)
    expect(CONF.bundle.copyright).toContain(COPYRIGHT_HOLDER)
    expect(CONF.bundle.homepage).toBe(PROJECT_URL)
    expect(CONF.bundle.license).toBe(LICENSE_NAME)
  })

  it("keeps the native About constants in sync with TypeScript", () => {
    expect(BUILD_INFO_RS).toContain(`pub const AUTHOR_NAME: &str = "${AUTHOR_NAME}";`)
    expect(BUILD_INFO_RS).toContain(
      `pub const COPYRIGHT_HOLDER: &str = "${COPYRIGHT_HOLDER}";`,
    )
    expect(BUILD_INFO_RS).toContain(`pub const LICENSE_NAME: &str = "${LICENSE_NAME}";`)
    expect(MENU_RS).toContain("crate::build_info::copyright_line()")
    expect(MENU_RS).toContain("crate::build_info::AUTHOR_NAME")
  })
})

// Paper numbers live in one JSON file. The engine formats `@page` from it and
// Rust includes the same file; the format string below is the lock between them.
describe("print contract (engine ↔ export_page.rs)", () => {
  const CONTRACT = JSON.parse(readFileSync(
    resolve(process.cwd(), "../../packages/engine/src/export/printContract.json"),
    "utf8",
  )) as {
    papers: { a4: { widthTenthMm: number; heightTenthMm: number } }
    defaultHeadingBreak: string
    defaultMarginsTenthMm: { top: number; right: number; bottom: number; left: number }
  }
  const RULES = readFileSync(
    resolve(process.cwd(), "../../packages/engine/src/export/printRules.css"),
    "utf8",
  ).replace(/\r\n/g, "\n").replace(/\n+$/, "")
  const EXPORT_PAGE_RS = readFileSync(
    resolve(process.cwd(), "src-tauri/src/export_page.rs"),
    "utf8",
  )
  const PRINT_SETUP_TS = readFileSync(
    resolve(process.cwd(), "../../packages/engine/src/export/printSetup.ts"),
    "utf8",
  )

  it("formats the default page from the shared JSON and the shared rules", async () => {
    const { renderPrintCss, DEFAULT_PRINT_SETUP } = await import("@omd/engine")
    const width = CONTRACT.papers.a4.widthTenthMm / 10
    const height = CONTRACT.papers.a4.heightTenthMm / 10
    const margin = CONTRACT.defaultMarginsTenthMm.top / 10
    const css = renderPrintCss(DEFAULT_PRINT_SETUP)
    expect(css.startsWith(
      `@page{size:${width}mm ${height}mm;margin:${margin}mm ${margin}mm ${margin}mm ${margin}mm}`,
    )).toBe(true)
    expect(css).toContain(RULES)
    expect(css).toContain("print-color-adjust:exact")
    const noBgCss = renderPrintCss({ ...DEFAULT_PRINT_SETUP, printBackgrounds: false })
    expect(noBgCss.endsWith(RULES)).toBe(true)
    expect(noBgCss).not.toContain("print-color-adjust:exact")
    expect(RULES).toContain(".page-break,.pagebreak{break-after:page")
  })

  it("points Rust at the same JSON, CSS, and @page template", () => {
    expect(CONTRACT.defaultHeadingBreak).toBe("none")
    expect(EXPORT_PAGE_RS).toContain("printContract.json")
    expect(EXPORT_PAGE_RS).toContain("printRules.css")
    expect(EXPORT_PAGE_RS).toContain(
      "@page{{size:{}mm {}mm;margin:{}mm {}mm {}mm {}mm}}",
    )
    expect(EXPORT_PAGE_RS).toContain(
      "@media print{body>h1:not(:first-child){break-before:page;page-break-before:always}}",
    )
    expect(PRINT_SETUP_TS).toContain(
      "@media print{body>h1:not(:first-child){break-before:page;page-break-before:always}}",
    )
    expect(PRINT_SETUP_TS).toContain('PAGE_BREAK_HTML = \'<div class="page-break"></div>\'')
  })

  it("matches omdasset expired-token header constants between TS and Rust", () => {
    expect(OMDASSET_TOKEN_STATUS_HEADER).toBe(
      rustConstString(ASSET_PROTOCOL_RS, "OMDASSET_TOKEN_STATUS_HEADER"),
    )
    expect(OMDASSET_TOKEN_EXPIRED).toBe(
      rustConstString(ASSET_PROTOCOL_RS, "OMDASSET_TOKEN_EXPIRED"),
    )
  })
})
