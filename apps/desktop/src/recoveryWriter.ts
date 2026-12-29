import { errorMessage } from "./desktopServices"
import { t } from "./i18n"
import { getGlobalLogger } from "./logger"
import { keyField, pathField } from "./logPath"
import { recoveryKey, sessionBaseFingerprint, sessionPath, type EditorSession } from "./session"

export interface RecoveryDraft {
  readonly tabId: number
  readonly key: string
  readonly path: string | null
  readonly contents: string
  readonly baseFingerprint?: string | null
}

export interface RecoveryHost {
  readonly write?: (key: string, path: string | null, contents: string, baseFingerprint?: string | null) => Promise<void>
  readonly reportError: (message: string) => void
}

export function recoveryDraftFor(tab: EditorSession, contents: string): RecoveryDraft {
  return {
    tabId: tab.id,
    key: recoveryKey(tab),
    path: sessionPath(tab),
    contents,
    baseFingerprint: sessionBaseFingerprint(tab),
  }
}

export const RECOVERY_DEBOUNCE_MS = 800

interface PendingWrite {
  readonly draft: RecoveryDraft
  readonly host: RecoveryHost
  timer: number
}

interface ContentFingerprint {
  readonly key: string
  readonly length: number
  readonly hash: string
  readonly baseFingerprint: string | null
}

export interface RecoveryWriter {
  readonly save: (draft: RecoveryDraft, host: RecoveryHost) => Promise<void>
  readonly persistNow: (draft: RecoveryDraft, host: RecoveryHost) => Promise<boolean>
  readonly clearDedup: (tabId: number) => void
  readonly forget: (tabId: number) => Promise<void>
}

export function createRecoveryWriter(): RecoveryWriter {
  const reported = new Set<number>()
  const suppressed = new Map<number, number>()
  const lastWritten = new Map<number, ContentFingerprint>()
  const pending = new Map<number, PendingWrite>()
  const epochs = new Map<number, number>()
  const inFlight = new Map<number, Set<Promise<boolean>>>()
  const chains = new Map<number, Promise<boolean>>()

  const writeNow = (entry: PendingWrite): Promise<boolean> => {
    const { tabId } = entry.draft
    const epoch = epochs.get(tabId) ?? 0
    const previous = chains.get(tabId) ?? Promise.resolve()
    const task = (async () => {
      await previous.catch(() => undefined)
      if ((epochs.get(tabId) ?? 0) !== epoch) return false
      if (!entry.host.write) return false
      try {
        const { key, path, contents, baseFingerprint } = entry.draft
        await entry.host.write(key, path, contents, baseFingerprint ?? null)
        if ((epochs.get(tabId) ?? 0) !== epoch) return false
        lastWritten.set(tabId, {
          key,
          baseFingerprint: baseFingerprint ?? null,
          ...fingerprintContents(contents),
        })
        announceRecovery(entry.draft, reported, suppressed)
        return true
      } catch (error) {
        if ((epochs.get(tabId) ?? 0) !== epoch) return false
        surfaceFailure(reported, suppressed, entry.draft, entry.host, error)
        return false
      }
    })()
    chains.set(tabId, task)
    const writes = inFlight.get(tabId) ?? new Set<Promise<boolean>>()
    writes.add(task)
    inFlight.set(tabId, writes)
    const settle = () => {
      writes.delete(task)
      if (writes.size === 0) inFlight.delete(tabId)
      if (chains.get(tabId) === task) chains.delete(tabId)
    }
    void task.then(settle, settle)
    return task
  }

  return {
    save: (draft, host) => {
      const written = lastWritten.get(draft.tabId)
      if (
        !pending.has(draft.tabId)
        && !chains.has(draft.tabId)
        && written?.key === draft.key
        && written.baseFingerprint === (draft.baseFingerprint ?? null)
        && written.length === draft.contents.length
        && written.hash === fingerprintContents(draft.contents).hash
      ) {
        return Promise.resolve()
      }
      const existing = pending.get(draft.tabId)
      if (existing) window.clearTimeout(existing.timer)
      const entry: PendingWrite = { draft, host, timer: 0 }
      entry.timer = window.setTimeout(
        () => {
          if (pending.get(draft.tabId) === entry) pending.delete(draft.tabId)
          void writeNow(entry).catch(() => undefined)
        },
        RECOVERY_DEBOUNCE_MS,
      )
      pending.set(draft.tabId, entry)
      return Promise.resolve()
    },
    persistNow: (draft, host) => {
      const queued = pending.get(draft.tabId)
      if (queued) {
        window.clearTimeout(queued.timer)
        pending.delete(draft.tabId)
      }
      return writeNow({ draft, host, timer: 0 })
    },
    clearDedup: tabId => {
      lastWritten.delete(tabId)
    },
    forget: async tabId => {
      const entry = pending.get(tabId)
      if (entry) window.clearTimeout(entry.timer)
      pending.delete(tabId)
      epochs.set(tabId, (epochs.get(tabId) ?? 0) + 1)
      lastWritten.delete(tabId)
      reported.delete(tabId)
      suppressed.delete(tabId)
      const writes = inFlight.get(tabId)
      if (writes) await Promise.allSettled([...writes])
    },
  }
}

function fingerprintContents(contents: string): { readonly length: number; readonly hash: string } {
  let fnv = 0x811c9dc5
  let mix = 0x9e3779b9
  const length = contents.length
  for (let i = 0; i < length; i++) {
    const code = contents.charCodeAt(i)
    fnv = Math.imul(fnv ^ code, 0x01000193)
    mix = Math.imul(mix ^ (code + i), 0x85ebca6b)
  }
  const hash = `${(fnv >>> 0).toString(16).padStart(8, "0")}${(mix >>> 0).toString(16).padStart(8, "0")}`
  return { length, hash }
}

function recoveryIdentity(draft: RecoveryDraft): string {
  return draft.path === null
    ? `${pathField("")} ${keyField(draft.key)}`
    : pathField(draft.path)
}

function surfaceFailure(
  reported: Set<number>,
  suppressed: Map<number, number>,
  draft: RecoveryDraft,
  host: RecoveryHost,
  error: unknown,
): void {
  if (reported.has(draft.tabId)) {
    suppressed.set(draft.tabId, (suppressed.get(draft.tabId) ?? 0) + 1)
    return
  }
  reported.add(draft.tabId)
  suppressed.set(draft.tabId, 0)
  const message = errorMessage(t("error.recoveryWriteFailed"), error)
  getGlobalLogger().error("recovery", `${message} ${recoveryIdentity(draft)}`)
  host.reportError(message)
}

function announceRecovery(
  draft: RecoveryDraft,
  reported: Set<number>,
  suppressed: Map<number, number>,
): void {
  if (!reported.delete(draft.tabId)) return
  const failed = suppressed.get(draft.tabId) ?? 0
  suppressed.delete(draft.tabId)
  getGlobalLogger().info(
    "recovery",
    `recovered after ${failed + 1} failed write(s) ${recoveryIdentity(draft)}`,
  )
}
