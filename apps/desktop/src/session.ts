import type { DocumentVersion, ExistingDiskSnapshot } from "./desktopServices"
import { toEditorText } from "./documentMerge"
import { t } from "./i18n"
import { currentWindowLabel } from "./windowScope"
import { baseName, parentDir, samePath } from "./workspace"

export type SessionPersistence =
  | { readonly kind: "untitled"; readonly savedContents: string }
  | {
      readonly kind: "file"
      readonly requestedPath: string
      readonly savedContents: string
      readonly version: DocumentVersion
      readonly assetToken?: string | null
      readonly syncedContents?: string
      readonly unanchoredBaseFingerprint?: string
    }
  | {
      readonly kind: "lazyFile"
      readonly requestedPath: string
    }

export interface EditorSession {
  readonly id: number
  readonly documentId: number
  readonly persistence: SessionPersistence
}

export function createSession(id: number): EditorSession {
  return { id, documentId: id, persistence: { kind: "untitled", savedContents: "" } }
}

export function lazyFileSession(id: number, requestedPath: string): EditorSession {
  return { id, documentId: id, persistence: { kind: "lazyFile", requestedPath } }
}

export function sessionContentLoaded(session: EditorSession): boolean {
  return session.persistence.kind !== "lazyFile"
}

export function createFileSession(
  id: number,
  requestedPath: string,
  savedContents: string,
  version: DocumentVersion,
  assetToken: string | null = null,
): EditorSession {
  return {
    id,
    documentId: id,
    persistence: {
      kind: "file",
      requestedPath,
      savedContents,
      version,
      assetToken: assetToken || null,
    },
  }
}

export function sessionPath(session: EditorSession): string | null {
  return session.persistence.kind === "untitled"
    ? null
    : session.persistence.requestedPath
}

export function sessionAssetToken(session: EditorSession): string | null {
  return session.persistence.kind === "file"
    ? (session.persistence.assetToken || null)
    : null
}

export function sessionSavedContents(session: EditorSession): string {
  return session.persistence.kind === "lazyFile" ? "" : session.persistence.savedContents
}

export function sessionVersion(session: EditorSession): DocumentVersion | null {
  return session.persistence.kind === "file" ? session.persistence.version : null
}

export function sessionDirty(session: EditorSession, doc: string): boolean {
  if (session.persistence.kind === "lazyFile") return false
  const saved = sessionSavedContents(session)
  if (doc === saved) return false
  return saved.indexOf("\r") === -1 || toEditorText(saved) !== toEditorText(doc)
}

export function sessionLabel(session: EditorSession): string {
  const path = sessionPath(session)
  if (!path) return t("session.unnamed")
  return baseName(path)
}

export function openSession(
  session: EditorSession,
  snapshot: ExistingDiskSnapshot,
): EditorSession {
  return {
    ...session,
    documentId: session.documentId + 1,
    persistence: {
      kind: "file",
      requestedPath: snapshot.requestedPath,
      savedContents: snapshot.contents,
      version: snapshot.version,
      assetToken: snapshot.assetToken || null,
    },
  }
}

export function advanceDocumentIdentity(session: EditorSession): EditorSession {
  return { ...session, documentId: session.documentId + 1 }
}

function sameParentDirectory(a: string, b: string): boolean {
  const dirA = parentDir(a)
  const dirB = parentDir(b)
  return dirA !== null && dirB !== null && samePath(dirA, dirB)
}

export function markSaved(
  session: EditorSession,
  requestedPath: string,
  snapshot: string,
  version: DocumentVersion,
  assetToken?: string | null,
): EditorSession {
  const inheritedToken =
    session.persistence.kind === "file" && sameParentDirectory(session.persistence.requestedPath, requestedPath)
      ? (session.persistence.assetToken || null)
      : null
  const nextAssetToken = assetToken !== undefined ? (assetToken || null) : inheritedToken
  const syncedContents = session.persistence.kind === "file" && samePath(session.persistence.requestedPath, requestedPath)
    ? sessionSyncedContents(session)
    : undefined
  return {
    ...session,
    persistence: {
      kind: "file",
      requestedPath,
      savedContents: snapshot,
      version,
      assetToken: nextAssetToken,
      ...(syncedContents !== undefined && syncedContents !== snapshot ? { syncedContents } : {}),
    },
  }
}

export function sessionSyncedContents(session: EditorSession): string {
  if (session.persistence.kind !== "file") return sessionSavedContents(session)
  return session.persistence.syncedContents ?? session.persistence.savedContents
}

export function sessionBaseFingerprint(session: EditorSession): string | null {
  if (session.persistence.kind !== "file") return null
  return session.persistence.unanchoredBaseFingerprint ?? session.persistence.version.fingerprint
}

export function sessionUnanchoredBase(session: EditorSession): string | null {
  if (session.persistence.kind !== "file") return null
  return session.persistence.unanchoredBaseFingerprint ?? null
}

export function withUnanchoredBase(session: EditorSession, baseFingerprint: string): EditorSession {
  if (session.persistence.kind !== "file") return session
  if (session.persistence.version.fingerprint === baseFingerprint) return session
  if (session.persistence.unanchoredBaseFingerprint === baseFingerprint) return session
  return {
    ...session,
    persistence: {
      ...session.persistence,
      unanchoredBaseFingerprint: baseFingerprint,
    },
  }
}

export function rebaseSession(session: EditorSession, snapshot: ExistingDiskSnapshot): EditorSession {
  if (session.persistence.kind !== "file") return session
  return {
    ...session,
    persistence: {
      kind: "file",
      requestedPath: session.persistence.requestedPath,
      savedContents: toEditorText(snapshot.contents),
      version: snapshot.version,
      assetToken: snapshot.assetToken || session.persistence.assetToken || null,
    },
  }
}

export function retargetSessionPath(
  session: EditorSession,
  requestedPath: string,
  assetToken?: string | null,
): EditorSession {
  if (session.persistence.kind !== "file") return session
  const inheritedToken = sameParentDirectory(session.persistence.requestedPath, requestedPath)
    ? (session.persistence.assetToken || null)
    : null
  const nextAssetToken = assetToken !== undefined ? (assetToken || null) : inheritedToken
  return {
    ...session,
    persistence: {
      ...session.persistence,
      requestedPath,
      version: {
        ...session.persistence.version,
        resolvedPath: requestedPath,
      },
      assetToken: nextAssetToken,
    },
  }
}

export function withSessionAssetToken(
  session: EditorSession,
  assetToken: string | null,
): EditorSession {
  if (session.persistence.kind !== "file") return session
  const normalized = assetToken || null
  if ((session.persistence.assetToken || null) === normalized) return session
  return {
    ...session,
    persistence: {
      ...session.persistence,
      assetToken: normalized,
    },
  }
}

const RECOVERY_KEY_SLUG_MAX = 48

export function recoveryKey(session: EditorSession): string {
  const path = sessionPath(session)
  const label = currentWindowLabel()
  if (path === null) {
    const identity = `untitled_${label}_${session.id}`
    return `${recoveryKeySlug(identity)}_${recoveryKeyHash(identity)}`
  }
  return `${recoveryKeySlug(path)}_${recoveryKeyHash(`${label}:${path}`)}`
}

function recoveryKeySlug(identity: string): string {
  const slug = identity
    .replace(/[^A-Za-z0-9_-]+/g, "_")
    .replace(/^_+|_+$/g, "")
  return slug.slice(-RECOVERY_KEY_SLUG_MAX) || "draft"
}

export function recoveryKeyHash(identity: string): string {
  let fnv = 0x811c9dc5
  let djb = 5381
  for (let index = 0; index < identity.length; index++) {
    const code = identity.charCodeAt(index)
    fnv = Math.imul(fnv ^ code, 0x01000193)
    djb = (Math.imul(djb, 33) ^ code) >>> 0
  }
  return `${(fnv >>> 0).toString(16).padStart(8, "0")}${djb.toString(16).padStart(8, "0")}`
}
