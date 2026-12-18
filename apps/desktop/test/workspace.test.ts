import { describe, expect, it } from "vitest"
import { createFileSession, createSession, markSaved, openSession, sessionPath, sessionSavedContents } from "../src/session"
import {
  activeSession,
  addTab,
  baseName,
  childPath,
  closeTab,
  createWorkspace,
  findTabByPath,
  focusTab,
  ensureFolder,
  openFolder,
  formatOmdAssetQuery,
  isPassthroughAssetUrl,
  parentDir,
  pathWithinDir,
  plainPath,
  rebaseToDir,
  relativeToDir,
  parseMarkdownHref,
  resolveDocRelativePath,
  resolveMarkdownHref,
  samePath,
  replaceActive,
  replaceTabSession,
} from "../src/workspace"
import { OPEN_STREAM_THRESHOLD_BYTES, SAFE_MODE_BYTES } from "../src/constants"

const version = { resolvedPath: "/notes/a.md", fingerprint: "v1:aa" }

describe("workspace tabs", () => {
  it("starts with one untitled tab", () => {
    const workspace = createWorkspace()
    expect(workspace.tabs).toHaveLength(1)
    expect(sessionPath(activeSession(workspace))).toBeNull()
  })

  it("adds a tab and focuses it", () => {
    const workspace = addTab(createWorkspace(), createFileSession(9, "/b.md", "b", version))
    expect(workspace.tabs).toHaveLength(2)
    expect(workspace.activeId).toBe(9)
    expect(workspace.nextId).toBe(10)
  })

  it("refuses to close the last tab", () => {
    const workspace = createWorkspace()
    expect(closeTab(workspace, workspace.activeId)).toBe(workspace)
  })

  it("closes a tab and focuses a remaining neighbor", () => {
    const withSecond = addTab(createWorkspace(), createFileSession(2, "/b.md", "b", version))
    const closed = closeTab(withSecond, 2)
    expect(closed.tabs).toHaveLength(1)
    expect(closed.activeId).toBe(1)
  })

  it("closing the active tab activates the neighbor that takes its slot", () => {
    // [1, 2, 3] close 2 → 3 slides into slot 2 → 3 becomes active.
    const workspace = [2, 3].reduce(
      (ws, id) => addTab(ws, createFileSession(id, `/${id}.md`, "", version)),
      createWorkspace(),
    )
    const closed = closeTab(workspace, 2)
    expect(closed.tabs.map(tab => tab.id)).toEqual([1, 3])
    expect(closed.activeId).toBe(3)
  })

  it("closing the last tab activates the previous one", () => {
    const workspace = [2, 3].reduce(
      (ws, id) => addTab(ws, createFileSession(id, `/${id}.md`, "", version)),
      createWorkspace(),
    )
    const closed = closeTab(workspace, 3)
    expect(closed.tabs.map(tab => tab.id)).toEqual([1, 2])
    expect(closed.activeId).toBe(2)
  })

  it("closing a background tab keeps the active tab", () => {
    const workspace = [2, 3].reduce(
      (ws, id) => addTab(ws, createFileSession(id, `/${id}.md`, "", version)),
      createWorkspace(),
    )
    const closed = closeTab(focusTab(workspace, 1), 2)
    expect(closed.tabs.map(tab => tab.id)).toEqual([1, 3])
    expect(closed.activeId).toBe(1)
  })

  it("closing an unknown tab leaves the workspace unchanged", () => {
    const workspace = addTab(createWorkspace(), createFileSession(2, "/b.md", "b", version))
    expect(closeTab(workspace, 99)).toBe(workspace)
  })

  it("replaces the active tab in place when a file is opened", () => {
    const workspace = createWorkspace()
    const opened = openSession(activeSession(workspace), {
      requestedPath: "/notes/a.md", contents: "a", version,
    })
    const next = replaceActive(workspace, opened)
    expect(next.tabs).toHaveLength(1)
    expect(next.activeId).toBe(1)
    expect(sessionPath(activeSession(next))).toBe("/notes/a.md")
  })

  it("replaces a background session without changing activeId", () => {
    const workspace = focusTab(addTab(createWorkspace(), createSession(2)), 1)
    const next = replaceTabSession(
      workspace,
      markSaved(workspace.tabs[1], "/b.md", "b", version),
    )
    expect(next.activeId).toBe(1)
    expect(sessionSavedContents(next.tabs.find(tab => tab.id === 2)!)).toBe("b")
  })

  it("ignores a session whose tab is already closed", () => {
    const workspace = createWorkspace()
    expect(replaceTabSession(workspace, createFileSession(7, "/gone.md", "gone", version))).toBe(workspace)
  })

  it("finds an open tab by path and focuses it", () => {
    const workspace = addTab(createWorkspace(), createFileSession(2, "/notes/b.md", "b", version))
    expect(findTabByPath(workspace, "/notes/b.md")?.id).toBe(2)
    expect(focusTab(workspace, 1).activeId).toBe(1)
  })

  it("records the opened folder root", () => {
    expect(openFolder(createWorkspace(), "/notes").folder).toBe("/notes")
  })

  it("derives a folder root from a document path only when none is set", () => {
    expect(parentDir("/Users/wqz/Documents/test.md")).toBe("/Users/wqz/Documents")
    expect(parentDir("/test.md")).toBe("/")
    expect(parentDir("/")).toBeNull()
    const inferred = ensureFolder(createWorkspace(), "/notes/doc.md")
    expect(inferred.folder).toBe("/notes")
    expect(ensureFolder(inferred, "/other/file.md").folder).toBe("/notes")
  })

  it("normalizes markdown hrefs against the document directory", () => {
    expect(resolveMarkdownHref("notes/doc.md", "./a.md")).toBe("notes/a.md")
    expect(resolveMarkdownHref("notes/doc.md", "../a.md")).toBe("a.md")
    expect(resolveMarkdownHref("notes/doc.md", "a.md#guide")).toBe("notes/a.md")
  })
})

describe("path helpers (Spec 05b)", () => {
  it("pathWithinDir normalizes windows separators", () => {
    expect(pathWithinDir("C:\\docs\\a.md", "C:\\docs")).toBe(true)
    expect(pathWithinDir("C:\\docs\\sub\\a.md", "C:\\docs")).toBe(true)
    expect(pathWithinDir("C:\\docs", "C:\\docs")).toBe(true)
    expect(pathWithinDir("C:\\other\\a.md", "C:\\docs")).toBe(false)
    expect(pathWithinDir("/docs/a.md", "/docs/")).toBe(true)
  })

  it("pathWithinDir does not match sibling prefixes", () => {
    expect(pathWithinDir("/docs-other/a.md", "/docs")).toBe(false)
    expect(pathWithinDir("/docs", "/docs/")).toBe(true)
  })

  it("baseName returns the final segment, separator-agnostic", () => {
    expect(baseName("/docs/a.md")).toBe("a.md")
    expect(baseName("C:\\docs\\a.md")).toBe("a.md")
    expect(baseName("a.md")).toBe("a.md")
    // Degenerate inputs fall back to the input rather than an empty label.
    // A trailing slash (never a real file path) yields the full input.
    expect(baseName("/docs/sub/")).toBe("/docs/sub/")
    expect(baseName("/")).toBe("/")
    expect(baseName("")).toBe("")
  })

  it("keeps the byte safe-mode axis aligned with the streaming tier boundary", () => {
    // constants.ts promises SAFE_MODE_BYTES === OPEN_STREAM_THRESHOLD_BYTES;
    // a LARGE-tier confirm must always imply the byte axis of safe mode.
    expect(SAFE_MODE_BYTES).toBe(OPEN_STREAM_THRESHOLD_BYTES)
  })
})

describe("native Windows path forms", () => {
  it("parentDir preserves the caller's separator so tree keys keep matching", () => {
    expect(parentDir("C:\\notes\\a.md")).toBe("C:\\notes")
    expect(parentDir("C:\\notes")).toBe("C:\\")
    expect(parentDir("C:\\")).toBeNull()
    expect(parentDir("C:/notes")).toBe("C:/")
    expect(parentDir("\\\\server\\share\\notes\\a.md")).toBe("\\\\server\\share\\notes")
  })

  it("plainPath strips the extended-length prefix and leaves ordinary paths intact", () => {
    expect(plainPath("\\\\?\\C:\\notes\\a.md")).toBe("C:\\notes\\a.md")
    expect(plainPath("//?/C:/notes/a.md")).toBe("C:/notes/a.md")
    expect(plainPath("\\\\?\\UNC\\server\\share\\a.md")).toBe("\\\\server\\share\\a.md")
    expect(plainPath("C:\\notes\\a.md")).toBe("C:\\notes\\a.md")
    expect(plainPath("/notes/a.md")).toBe("/notes/a.md")
    // "?" is only a prefix marker on the extended-length form.
    expect(plainPath("C:\\?\\notes")).toBe("C:\\?\\notes")
  })

  it("samePath and pathWithinDir treat extended-length and plain forms as one path", () => {
    expect(samePath("\\\\?\\C:\\notes\\a.md", "C:\\notes\\a.md")).toBe(true)
    expect(samePath("//?/C:/notes/a.md", "C:\\notes\\a.md")).toBe(true)
    expect(samePath("C:\\notes\\A.md", "C:\\notes\\a.md")).toBe(false)
    expect(pathWithinDir("\\\\?\\C:\\notes\\sub\\a.md", "C:\\notes")).toBe(true)
    expect(pathWithinDir("\\\\?\\C:\\notes\\a.md", "C:\\notes")).toBe(true)
    expect(pathWithinDir("\\\\?\\C:\\other\\a.md", "C:\\notes")).toBe(false)
  })

  it("findTabByPath finds an open tab in either path form", () => {
    const verbatim = addTab(
      createWorkspace(),
      createFileSession(2, "\\\\?\\C:\\notes\\a.md", "a", version),
    )
    expect(findTabByPath(verbatim, "C:\\notes\\a.md")?.id).toBe(2)
    const plain = addTab(createWorkspace(), createFileSession(2, "C:\\notes\\a.md", "a", version))
    expect(findTabByPath(plain, "\\\\?\\C:\\notes\\a.md")?.id).toBe(2)
  })
})

describe("POSIX path semantics", () => {
  it("treats backslash as a file-name character, never a separator", () => {
    expect(samePath("/notes/a\\b.md", "/notes/a/b.md")).toBe(false)
    expect(pathWithinDir("/notes/a\\b.md", "/notes")).toBe(true)
    expect(pathWithinDir("/notes\\x/a.md", "/notes")).toBe(false)
    expect(parentDir("/notes/a\\b.md")).toBe("/notes")
    expect(baseName("/notes/a\\b.md")).toBe("a\\b.md")
    expect(childPath("/notes/a\\b", "c.md")).toBe("/notes/a\\b/c.md")
  })

  it("keeps literal backslashes in markdown href resolution", () => {
    expect(resolveMarkdownHref("/notes/doc.md", "a\\b.md")).toBe("/notes/a\\b.md")
    expect(resolveMarkdownHref("/notes\\x/doc.md", "a.md")).toBe("/notes\\x/a.md")
  })

  it("normalizes href backslashes only for Windows documents", () => {
    expect(resolveMarkdownHref("C:\\notes\\doc.md", "sub\\a.md")).toBe("C:/notes/sub/a.md")
    expect(resolveMarkdownHref("C:\\notes\\doc.md", "..\\a.md")).toBe("C:/a.md")
  })

  it("reports the POSIX root as the parent of first-level entries", () => {
    expect(parentDir("/")).toBeNull()
    expect(parentDir("/notes")).toBe("/")
    expect(parentDir("/notes/a.md")).toBe("/notes")
    expect(baseName("/")).toBe("/")
  })
})

describe("path joins and create/rename rebasing", () => {
  it("joins into roots without doubling or dropping the separator", () => {
    expect(childPath("/", "a.md")).toBe("/a.md")
    expect(childPath("/notes", "a.md")).toBe("/notes/a.md")
    expect(childPath("C:\\", "a.md")).toBe("C:\\a.md")
    expect(childPath("C:\\notes", "a.md")).toBe("C:\\notes\\a.md")
    expect(childPath("C:/notes", "a.md")).toBe("C:/notes/a.md")
  })

  it("keeps a canonical result whose parent is spelled exactly like the directory", () => {
    expect(rebaseToDir("/notes/a.md", "/notes", "a.md")).toBe("/notes/a.md")
    expect(rebaseToDir("C:\\notes\\a.md", "C:\\notes", "a.md")).toBe("C:\\notes\\a.md")
  })

  it("rebases results whose parent only names the same directory", () => {
    // Tree keys keep the caller's spelling. A forward-slash root must not
    // receive a backslash result (and vice versa), or list_dir refreshes no
    // longer match the path the create/rename flow holds.
    expect(rebaseToDir("C:\\notes\\a.md", "C:/notes", "a.md")).toBe("C:/notes/a.md")
    expect(rebaseToDir("C:/notes/a.md", "C:\\notes", "a.md")).toBe("C:\\notes\\a.md")
    expect(rebaseToDir("C:\\notes\\a.md", "\\\\?\\C:\\notes", "a.md"))
      .toBe("\\\\?\\C:\\notes\\a.md")
  })

  it("rebases symlink-resolved results onto the caller's directory form", () => {
    // macOS /tmp -> /private/tmp and /var -> /private/var; Linux workspaces may
    // be opened through any symlink, so fs::canonicalize must not leak out.
    expect(rebaseToDir("/private/tmp/notes/a.md", "/tmp/notes", "a.md"))
      .toBe("/tmp/notes/a.md")
    expect(rebaseToDir("/private/var/folders/x/notes/sub/idea.md", "/var/folders/x/notes/sub", "idea.md"))
      .toBe("/var/folders/x/notes/sub/idea.md")
  })

  it("relativeToDir strips a comparable workspace prefix", () => {
    expect(relativeToDir("/notes/sub/a.md", "/notes")).toBe("sub/a.md")
    expect(relativeToDir("/notes/a.md", "/notes/")).toBe("a.md")
    expect(relativeToDir("C:\\notes\\sub\\a.md", "C:\\notes")).toBe("sub/a.md")
    expect(relativeToDir("/other/a.md", "/notes")).toBe("/other/a.md")
  })
})

describe("unified relative path and markdown href resolution", () => {
  it("strips Windows extended-length prefixes before resolving parent traversal and anchors", () => {
    const doc = "\\\\?\\C:\\project\\docs\\chapter1.md"
    expect(parseMarkdownHref(doc, "../README.md#intro")).toEqual({
      path: "C:/project/README.md",
      anchor: "#intro",
    })
    expect(resolveMarkdownHref(doc, "../README.md#intro")).toBe("C:/project/README.md")
    expect(resolveDocRelativePath(doc, "./dd.png")).toBe("C:/project/docs/dd.png")
    expect(resolveDocRelativePath("//?/C:/project/docs/chapter1.md", "../assets/cover.png")).toBe(
      "C:/project/assets/cover.png",
    )
  })

  it("decodes percent-encoded segments while tolerating raw percent characters", () => {
    const doc = "\\\\?\\C:\\project\\docs\\chapter1.md"
    expect(resolveDocRelativePath(doc, "images/OTA%E5%8D%87%E7%BA%A7.png")).toBe(
      "C:/project/docs/images/OTA升级.png",
    )
    expect(resolveMarkdownHref(doc, "./my%20notes/chapter%202.md#part-1")).toBe(
      "C:/project/docs/my notes/chapter 2.md",
    )
    expect(resolveDocRelativePath(doc, "100%.png")).toBe("C:/project/docs/100%.png")
    expect(resolveDocRelativePath(doc, "my%20100%.png")).toBe("C:/project/docs/my 100%.png")
  })

  it("preserves Windows UNC share roots across parent traversal", () => {
    expect(parseMarkdownHref("\\\\server\\share\\docs\\a.md", "../b.md#top")).toEqual({
      path: "//server/share/b.md",
      anchor: "#top",
    })
    expect(resolveMarkdownHref("\\\\?\\UNC\\server\\share\\docs\\a.md", "../b.md")).toBe(
      "//server/share/b.md",
    )
    expect(resolveDocRelativePath("\\\\server\\share\\docs\\a.md", "./img.png?raw=1#pic")).toBe(
      "//server/share/docs/img.png",
    )
  })

  it("never pops above Windows drive or UNC share roots", () => {
    expect(resolveMarkdownHref("C:\\docs\\a.md", "../../../../README.md")).toBe("C:/README.md")
    expect(resolveMarkdownHref("\\\\server\\share\\docs\\a.md", "../../../../README.md")).toBe(
      "//server/share/README.md",
    )
  })

  it("preserves docPath percent characters on pure #anchor and relative links without double-decoding", () => {
    expect(parseMarkdownHref("/notes/100%20done.md", "#intro")).toEqual({
      path: "/notes/100%20done.md",
      anchor: "#intro",
    })
    expect(parseMarkdownHref("\\\\?\\C:\\notes\\100%20done.md", "#")).toEqual({
      path: "C:\\notes\\100%20done.md",
      anchor: null,
    })
    expect(parseMarkdownHref("C:\\notes\\100%20dir\\note.md", "./C%23-guide.md#overview")).toEqual({
      path: "C:/notes/100%20dir/C#-guide.md",
      anchor: "#overview",
    })
  })

  it("preserves Windows drive roots for root-relative /README.md links and rejects %2F / %5C segment injection", () => {
    expect(parseMarkdownHref("D:\\ws\\sub\\note.md", "/README.md#top")).toEqual({
      path: "D:/README.md",
      anchor: "#top",
    })
    expect(parseMarkdownHref("/notes/doc.md", "..%2Fsecret.md")).toEqual({
      path: "",
      anchor: null,
    })
    expect(parseMarkdownHref("C:\\notes\\doc.md", "..%5Csecret.md")).toEqual({
      path: "",
      anchor: null,
    })
  })

  it("formats raw asset src into ?src= query payload without client path math and rejects unsafe schemes/UNC", () => {
    expect(formatOmdAssetQuery("./images/OTA升级.png")).toBe(
      encodeURIComponent("./images/OTA升级.png"),
    )
    expect(formatOmdAssetQuery(".\\images\\dd.png#dark")).toBe(
      encodeURIComponent(".\\images\\dd.png#dark"),
    )
    expect(formatOmdAssetQuery("images/C%23-logo.png#fig")).toBe(
      encodeURIComponent("images/C%23-logo.png#fig"),
    )
    expect(formatOmdAssetQuery("foo%3Fbar.png?v=1")).toBe(
      encodeURIComponent("foo%3Fbar.png?v=1"),
    )
    expect(formatOmdAssetQuery("images/foo%2520bar.png")).toBe(
      encodeURIComponent("images/foo%2520bar.png"),
    )
    expect(formatOmdAssetQuery("a\\b.png")).toBe(encodeURIComponent("a\\b.png"))
    expect(formatOmdAssetQuery("D:\\shared\\logo.png")).toBe(
      encodeURIComponent("D:\\shared\\logo.png"),
    )
    expect(formatOmdAssetQuery("\\\\?\\C:\\shared\\logo.png")).toBe(
      encodeURIComponent("\\\\?\\C:\\shared\\logo.png"),
    )

    expect(isPassthroughAssetUrl("https://example.com/a.png")).toBe(true)
    expect(isPassthroughAssetUrl("data:image/png;base64,AAAA")).toBe(true)
    expect(isPassthroughAssetUrl("file:///tmp/a.png")).toBe(true)
    expect(isPassthroughAssetUrl("images/pic.png")).toBe(false)

    for (const rejected of [
      "",
      "   ",
      "images/bad\0.png",
      "https://example.com/a.png",
      "data:image/png;base64,AAAA",
      "asset://localhost/a.png",
      "omdasset://localhost/tok",
      "blob:http://localhost/id",
      "file:///tmp/a.png",
      "//attacker/share/a.png",
      "\\\\attacker\\share\\a.png",
      "\\\\?\\UNC\\attacker\\share\\a.png",
      "//?/UNC/attacker/share/a.png",
      "javascript:alert(1)",
      "ftp://example.com/a.png",
      "vscode://file/a.png",
      "C:relative.png",
    ]) {
      expect(formatOmdAssetQuery(rejected)).toBeNull()
    }
  })

  it("forbids ad-hoc backslash-to-slash regex rewrites outside workspace.ts", async () => {
    const { readdirSync, readFileSync, statSync } = await import("node:fs")
    const { join, relative, resolve, sep } = await import("node:path")
    const srcRoot = resolve(import.meta.dirname, "../src")
    const walk = (dir: string): string[] => {
      const files: string[] = []
      for (const entry of readdirSync(dir)) {
        const full = join(dir, entry)
        if (statSync(full).isDirectory()) files.push(...walk(full))
        else if (/\.(ts|tsx)$/.test(entry)) files.push(full)
      }
      return files
    }
    const offenders: string[] = []
    for (const file of walk(srcRoot)) {
      const rel = relative(srcRoot, file).split(sep).join("/")
      if (rel === "workspace.ts") continue
      const lines = readFileSync(file, "utf8").split("\n")
      lines.forEach((line, idx) => {
        if (/^\s*(\/\/|\/\*|\*)/.test(line)) return
        if (/\.replace\(\s*\/\\\\\/g\s*,\s*["']\/["']\s*\)/.test(line)) {
          offenders.push(`${rel}:${idx + 1}: ${line.trim()}`)
        }
      })
    }
    expect(offenders).toEqual([])
  })
})
