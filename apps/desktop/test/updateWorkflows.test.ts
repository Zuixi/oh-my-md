import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { describe, expect, it } from "vitest"

// Text-level contract tests for the protected stable promotion and withdrawal
// workflows, mirroring the drift-guard style of releaseWorkflow.test.ts.
const PROMOTE = readFileSync(
  resolve(process.cwd(), "..", "..", ".github", "workflows", "promote-update.yml"),
  "utf8",
).replace(/\r\n/g, "\n")
const WITHDRAW = readFileSync(
  resolve(process.cwd(), "..", "..", ".github", "workflows", "withdraw-update.yml"),
  "utf8",
).replace(/\r\n/g, "\n")

const WINGET = readFileSync(
  resolve(process.cwd(), "..", "..", ".github", "workflows", "winget.yml"),
  "utf8",
).replace(/\r\n/g, "\n")

const WORKFLOWS: ReadonlyArray<readonly [string, string]> = [
  ["promote-update.yml", PROMOTE],
  ["withdraw-update.yml", WITHDRAW],
]

// Step-level `run: |` shell bodies. Contract tests assert what may never be
// interpolated into them (no user-controllable inputs expression), so a
// workflow edit that reintroduces `${{ inputs.* }}` into a shell body fails.
function stepRunBlocks(workflow: string): readonly string[] {
  const lines = workflow.split("\n")
  const blocks: string[] = []
  let i = 0
  while (i < lines.length) {
    const match = /^(\s*)run: \|$/.exec(lines[i] ?? "")
    if (match === null) {
      i += 1
      continue
    }
    const indent = (match[1] ?? "").length
    const body: string[] = []
    i += 1
    while (i < lines.length) {
      const line = lines[i] ?? ""
      const leading = /^[ \t]*/.exec(line)?.[0].length ?? 0
      if (line.trim() !== "" && leading <= indent) break
      body.push(line)
      i += 1
    }
    blocks.push(body.join("\n"))
  }
  return blocks
}

function groupOf(workflow: string): string | undefined {
  return /^concurrency:\n  group: (.+)$/m.exec(workflow)?.[1]
}

describe("stable update workflows", () => {
  it("supports workflow_dispatch, workflow_call, and published release triggers for promotion while keeping withdrawal manual-only", () => {
    for (const [, workflow] of WORKFLOWS) {
      expect(workflow).toContain("workflow_dispatch")
      expect(workflow).not.toMatch(/^on:\n  (push|pull_request|schedule):/m)
    }
    expect(PROMOTE).toMatch(/^on:\n  workflow_dispatch:\n    inputs:\n      version:/m)
    expect(PROMOTE).toMatch(/\n  workflow_call:\n    inputs:\n      version:/m)
    expect(PROMOTE).toMatch(/\n  release:\n    types: \[published\]/m)
    expect(WINGET).toMatch(/\n  workflow_call:\n    inputs:\n      release_tag:/m)
    expect(WINGET).toMatch(/\n  release:\n    types: \[published\]/m)
    expect(WITHDRAW).toMatch(/^on:\n  workflow_dispatch:/m)
    expect(WITHDRAW).not.toContain("inputs:")
    expect(WITHDRAW).not.toContain("workflow_call:")
    expect(WITHDRAW).not.toContain("release:")
  })

  it("require strict semver promotion input and no manual input for withdrawal", () => {
    expect(PROMOTE).toContain("version:")
    expect(PROMOTE).toContain("required: true")
    expect(PROMOTE).toContain("type: string")
    expect(PROMOTE).toContain("MAJOR.MINOR.PATCH")
    expect(PROMOTE).toContain("${{ inputs.version }}")
  })

  it("use the protected stable-updates environment for approval", () => {
    for (const [, workflow] of WORKFLOWS) {
      expect(workflow).toContain("environment: stable-updates")
    }
  })

  it("serialize promotions and withdrawals with the same concurrency group", () => {
    expect(groupOf(PROMOTE)).toBe("stable-updates")
    expect(groupOf(WITHDRAW)).toBe("stable-updates")
    for (const [, workflow] of WORKFLOWS) {
      expect(workflow).toContain("cancel-in-progress: false")
    }
  })

  it("grant exactly contents: read, pages: write, and id-token: write", () => {
    const permissions = "permissions:\n  contents: read\n  pages: write\n  id-token: write"
    for (const [, workflow] of WORKFLOWS) {
      expect(workflow).toContain(permissions)
    }
  })

  it("never receive signing secrets and never run tauri build", () => {
    for (const [, workflow] of WORKFLOWS) {
      expect(workflow).not.toContain("TAURI_SIGNING_PRIVATE_KEY")
      expect(workflow).not.toContain("TAURI_SIGNING_PRIVATE_KEY_PASSWORD")
      expect(workflow).not.toContain("tauri build")
      expect(workflow).not.toContain("--bundles")
    }
  })

  it("splits prepare and deploy jobs and waits for Pages artifact metadata before deploying", () => {
    for (const [, workflow] of WORKFLOWS) {
      expect(workflow).toContain("\n  prepare:\n")
      expect(workflow).toContain("\n  deploy:\n")
      expect(workflow).toContain("needs: prepare")
      expect(workflow).toContain("actions/configure-pages@")
      expect(workflow).toContain("actions/upload-pages-artifact@")
      expect(workflow).toContain("actions/deploy-pages@")
      expect(workflow).toMatch(/actions\/configure-pages@[0-9a-f]{40}/)
      expect(workflow).toMatch(/actions\/upload-pages-artifact@[0-9a-f]{40}/)
      expect(workflow).toMatch(/actions\/deploy-pages@[0-9a-f]{40}/)
      expect(workflow).toContain("path: site")
      expect(workflow).toContain("include-hidden-files: true")
      expect(workflow).toContain("Wait for Pages artifact metadata")
      expect(workflow).toContain("artifacts?name=github-pages")
      expect(workflow).toContain("manifest_sha256")
    }
  })

  it("retry-fetch the public latest.json and compare its SHA-256", () => {
    for (const [, workflow] of WORKFLOWS) {
      expect(workflow).toContain("zuixi.github.io/oh-my-md")
      expect(workflow).toContain("updates/stable/latest.json")
      expect(workflow).toContain("sha256sum")
      expect(workflow).toContain("--retry")
      expect(workflow).toContain("sleep")
    }
  })
})

describe("stable update workflows input safety", () => {
  it("passes the version and release tag inputs to steps only through job-level environment variables", () => {
    expect(PROMOTE).toMatch(/\n\s*VERSION: \${{ inputs\.version }}/)
    expect(PROMOTE).toMatch(/\n\s*RELEASE_TAG: \${{ github\.event\.release\.tag_name }}/)
    expect(PROMOTE).toContain('version="$VERSION"')
    expect(PROMOTE).toContain('gh release view "$tag"')
    expect(PROMOTE).toContain('gh release download "v$VERSION"')
    expect(PROMOTE).toContain('--version "$VERSION"')
    expect(PROMOTE).toContain('--tag "v$VERSION"')
    expect(PROMOTE).toContain('releases/tag/v$VERSION"')
  })

  it("never interpolates user-controllable inputs or release tags into any shell body (injection-shaped input rule)", () => {
    const INJECTION_SHAPED = '0.1.1"; touch /tmp/pwned; echo "'
    const mutatedPromote = PROMOTE
      .split("${{ inputs.version }}")
      .join(INJECTION_SHAPED)
      .split("${{ github.event.release.tag_name }}")
      .join(INJECTION_SHAPED)
    for (const [, workflow] of WORKFLOWS) {
      for (const block of stepRunBlocks(workflow)) {
        expect(block).not.toContain("inputs.version")
        expect(block).not.toContain("${{ inputs.version }}")
        expect(block).not.toContain("github.event.release.tag_name")
      }
    }
    // Substituting an injection-shaped value for every inputs expression (e.g.
    // the env assignment) must never reach a shell body, because run blocks
    // contain no `${{ inputs.version }}` or release tag reference at all.
    for (const block of stepRunBlocks(mutatedPromote)) {
      expect(block).not.toContain(INJECTION_SHAPED)
      expect(block).not.toContain("touch /tmp/pwned")
    }
  })

  it("distinguishes a genuine HTTP 404 from transport, 5xx, and timeout failures on site fetch", () => {
    for (const [, workflow] of WORKFLOWS) {
      // The fetch helper decides from the actual HTTP status code, never from
      // `curl ... || true` swallowing the exit status.
      expect(workflow).toContain("%{http_code}")
      expect(workflow).toContain("200) return 0")
      expect(workflow).toContain("404) rm -f")
      // Every non-200/non-404 outcome (DNS failure, 5xx, timeout, empty body)
      // maps to the same hard-failure status as an unavailable endpoint.
      expect(workflow).toContain('*) rm -f "current-site/$path"; return 1')
    }
  })

  it("hard-fails transport failures instead of letting them fall through via || true", () => {
    // Promotion captures each status; a non-404 failure (return 1) hard-stops.
    expect(PROMOTE).toContain('fetch "updates/stable/latest.json" || latest_status=$?')
    expect(PROMOTE).toContain('fetch "updates/stable/status.json" || status_status=$?')
    expect(PROMOTE).not.toContain('fetch "updates/stable/latest.json" || true')
    expect(PROMOTE).not.toContain('fetch "updates/stable/status.json" || true')
    // Withdrawal needs the deployed state; an absent/404 endpoint is a hard
    // stop, so the fetches attach to a `|| { ... exit 1 }` block, never `|| true`.
    expect(WITHDRAW).toContain('fetch "updates/stable/latest.json" || {')
    expect(WITHDRAW).toContain('fetch "updates/stable/status.json" || {')
    expect(WITHDRAW).toContain("refusing to withdraw")
    expect(WITHDRAW).not.toContain('fetch "updates/stable/latest.json" || true')
    expect(WITHDRAW).not.toContain('fetch "updates/stable/status.json" || true')
  })

  it("accepts a first promotion only when both index files are verified 404 and rejects partial state", () => {
    expect(PROMOTE).toContain('"$latest_status" -ne 3')
    expect(PROMOTE).toContain('"$status_status" -ne 3')
    expect(PROMOTE).toContain("no deployed stable site yet")
    expect(PROMOTE).toContain("refusing to promote")
    // One index file present while the other is missing/404 must never be
    // treated as a first deployment; the whole step hard-stops instead.
    expect(PROMOTE).not.toMatch(/fetch "updates\/stable\/latest\.json" \|\| true/)
    expect(PROMOTE).not.toMatch(/fetch "updates\/stable\/status\.json" \|\| true/)
  })

  it("fetches every indexed history entry from the status versions inventory", () => {
    for (const [, workflow] of WORKFLOWS) {
      expect(workflow).toContain("current-site/updates/stable/history")
      expect(workflow).toContain("updates/stable/status.json")
      expect(workflow).toContain("s.versions")
      expect(workflow).toContain('"updates/stable/history/$version.json"')
    }
    // The deployed tree is reconstructed from the immutable versions index, not
    // by walking the previous-version chain (which would miss a withdrawn
    // version's history entry).
    expect(PROMOTE).not.toMatch(/previousVersion/)
    expect(WITHDRAW).not.toMatch(/previousVersion/)
  })
})

describe("promote-update workflow", () => {
  it("verifies a public non-Draft, non-prerelease Release at the exact tag before downloading", () => {
    expect(PROMOTE).toContain("gh release view")
    expect(PROMOTE).toContain('--repo "$GITHUB_REPOSITORY"')
    expect(PROMOTE).toContain("--json")
    expect(PROMOTE).toContain("tagName")
    // gh names the JSON fields isDraft/isPrerelease; the unprefixed names are
    // rejected by `gh release view --json`.
    expect(PROMOTE).toContain("isDraft")
    expect(PROMOTE).toContain("isPrerelease")
    expect(PROMOTE).toContain("r.isDraft || r.isPrerelease")
    expect(PROMOTE).toContain('"$release_tag" = "$tag"')
    expect(PROMOTE).toContain("process.exit(1)")
  })

  it("downloads only the candidate manifest, updater artifacts, and signatures", () => {
    expect(PROMOTE).toContain("gh release download")
    expect(PROMOTE).toContain("--pattern 'latest.json'")
    expect(PROMOTE).toContain("--pattern '*.app.tar.gz'")
    expect(PROMOTE).toContain("--pattern '*-setup.exe'")
    expect(PROMOTE).toContain("--pattern '*.AppImage'")
    expect(PROMOTE).toContain("--pattern '*.AppImage.sig'")
  })

  it("pins a minisign verifier and checks artifacts against the decoded committed public key", () => {
    expect(PROMOTE).toContain(
      "https://github.com/jedisct1/minisign/releases/download/0.12/minisign-0.12-linux.tar.gz",
    )
    expect(PROMOTE).toContain("-Vm")
    expect(PROMOTE).toContain('"$minisign"')
    expect(PROMOTE).toContain("tauri.conf.json")
    expect(PROMOTE).toContain("pubkey")
    expect(PROMOTE).toContain("untrusted comment:")
    expect(PROMOTE).toMatch(/minisign\.pub/)
  })

  it("decodes tauri's base64 signatures to the conventional minisign sibling", () => {
    // Tauri ships base64-encoded signature payloads as `.sig`; minisign 0.12
    // ignores `-s` and resolves the conventional `<artifact>.minisig` sibling.
    // Pin both halves: decode next to the artifact, then verify that artifact.
    expect(PROMOTE).toContain('base64 -d < "$sig" > "${sig%.sig}.minisig"')
    expect(PROMOTE).toContain('artifact="${sig%.sig}"')
    expect(PROMOTE).toContain('"$minisign" -Vm "$artifact" -p "$pubkey"')
    expect(PROMOTE).not.toMatch(/-s "\$sig"/)
  })

  it("runs the tested CLI to validate then promote into the site tree", () => {
    const validate = PROMOTE.indexOf("update-manifest.mjs validate")
    const promote = PROMOTE.indexOf("update-manifest.mjs promote")
    expect(validate).toBeGreaterThan(-1)
    expect(promote).toBeGreaterThan(validate)
    expect(PROMOTE).toContain("--manifest release-assets/latest.json")
    expect(PROMOTE).toContain("--assets release-assets")
    expect(PROMOTE).toContain("--candidate release-assets/latest.json")
    expect(PROMOTE).toContain("--current-site current-site")
    expect(PROMOTE).toContain("--release-url")
    expect(PROMOTE).toContain("--workflow-run")
    expect(PROMOTE).toContain("--output-site site")
    expect(PROMOTE).toContain("actions/runs/$GITHUB_RUN_ID")
  })
})

describe("withdraw-update workflow", () => {
  it("runs the tested withdrawal CLI from the fetched current site", () => {
    expect(WITHDRAW).toContain("update-manifest.mjs withdraw")
    expect(WITHDRAW).toContain("--current-site current-site")
    expect(WITHDRAW).toContain("--output-site site")
  })

  it("never calls release, tag, or asset mutation commands", () => {
    expect(WITHDRAW).not.toContain("gh release")
    expect(WITHDRAW).not.toContain("gh tag")
    expect(WITHDRAW).not.toContain("softprops/action-gh-release")
    expect(WITHDRAW).not.toContain("releases/download")
    expect(WITHDRAW).not.toContain("git tag")
    expect(WITHDRAW).not.toContain("actions/upload-artifact@")
  })
})

describe("winget workflow", () => {
  it("never interpolates user-controllable inputs or release tags into any shell body", () => {
    for (const block of stepRunBlocks(WINGET)) {
      expect(block).not.toContain("inputs.release_tag")
      expect(block).not.toContain("${{ inputs.")
      expect(block).not.toContain("github.event.release.tag_name")
      expect(block).not.toContain("github.event_name")
    }
  })

  it("checks microsoft/winget-pkgs by HTTP status before invoking winget-releaser", () => {
    expect(WINGET).toContain(
      "https://api.github.com/repos/microsoft/winget-pkgs/contents/manifests/z/Zuixi/oh-my-md",
    )
    expect(WINGET).toContain("%{http_code}")
    expect(WINGET).toContain("exists=true")
    expect(WINGET).toContain("exists=false")
    expect(WINGET).toContain("scripts/generate-winget-manifests.mjs")
    // Distinguish verified 404 from unexpected HTTP statuses / network failures
    // (which must hard-fail rather than silently skipping).
    expect(WINGET).toMatch(/404\)/)
    expect(WINGET).toMatch(/\*\)/)
    expect(WINGET).toContain('if [ "$EVENT_NAME" = "workflow_dispatch" ]')
    expect(WINGET).toContain(
      "if: steps.check-token.outputs.configured == 'true' && steps.check-package.outputs.exists == 'true'",
    )
  })
})
