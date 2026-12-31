import type { DesktopServices } from "./desktopServices"
import type { EditorRegistry } from "./editorRegistry"
import { isOriginReadingPosition, type ReadingPosition } from "./readingPosition"
import { recoveryDraftFor, type RecoveryWriter } from "./recoveryWriter"
import { recoveryKey, sessionContentLoaded, sessionDirty, sessionPath } from "./session"
import { extractSessionState, type SessionPositionOptions } from "./sessionRestore"
import type { Workspace } from "./workspace"
import { getGlobalLogger } from "./logger"

export interface SessionFlushHost {
  readonly services: DesktopServices
  getWorkspace(): Workspace
  getContents(tabId: number): string | undefined
  getSessionSaveTimer(): number | null
  clearSessionSaveTimer(): void
  getSessionSaveInFlight(): Promise<void> | null
  getRecoveryWriter(): RecoveryWriter
  flushMaterializer(): void
  flushLogs(): Promise<void>
  getSessionRestoreInFlight?(): Promise<unknown> | null
  collectPositions?(): SessionPositionOptions | undefined
}

export function collectSessionPositions(
  workspace: Workspace,
  registry: EditorRegistry,
  restoreEnabled: boolean,
): SessionPositionOptions | undefined {
  if (!restoreEnabled) {
    registry.clearReadingPositions()
    return undefined
  }
  const tabPositions = new Map<number, ReadingPosition>()
  for (const tab of workspace.tabs) {
    const path = sessionPath(tab)
    const pos = registry.captureReadingPosition(tab.id)
      ?? (!sessionContentLoaded(tab) ? registry.readingPositions.lookup(path) : undefined)
    if (pos) registry.readingPositions.remember(path, pos)
    if (pos && !isOriginReadingPosition(pos)) tabPositions.set(tab.id, pos)
  }
  return {
    readingPositions: registry.readingPositions.snapshot(),
    tabPositions,
  }
}

export function dirtyRecoveryKeysFor(
  workspace: Workspace,
  getContents: (tabId: number) => string | undefined,
): ReadonlyMap<number, string> {
  const keys = new Map<number, string>()
  for (const tab of workspace.tabs) {
    const contents = getContents(tab.id)
    if (contents === undefined || !sessionDirty(tab, contents)) continue
    keys.set(tab.id, recoveryKey(tab))
  }
  return keys
}

async function flushDirtyRecoveries(
  host: SessionFlushHost,
): Promise<ReadonlyMap<number, string>> {
  const writer = host.getRecoveryWriter()
  const workspace = host.getWorkspace()
  const keys = dirtyRecoveryKeysFor(workspace, tabId => host.getContents(tabId))
  const writes: Promise<boolean>[] = []
  for (const tab of workspace.tabs) {
    const key = keys.get(tab.id)
    if (key === undefined) continue
    writes.push(writer.persistNow(
      { ...recoveryDraftFor(tab, host.getContents(tab.id) ?? ""), key },
      { write: host.services.writeRecovery, reportError: host.services.reportError },
    ))
  }
  await Promise.allSettled(writes)
  return keys
}

export function installSessionFlush(host: SessionFlushHost): () => void {
  const { services } = host
  if (!services.listenSessionFlush || !services.sessionFlushAck) return () => {}
  return services.listenSessionFlush(async () => {
    if (host.getSessionSaveTimer() !== null) host.clearSessionSaveTimer()
    const restoreInFlight = host.getSessionRestoreInFlight?.()
    if (restoreInFlight) await restoreInFlight.catch(() => undefined)
    const inFlight = host.getSessionSaveInFlight()
    if (inFlight) {
      try { await inFlight } catch {}
    }
    try {
      host.flushMaterializer()
      const dirtyRecoveryKeys = await flushDirtyRecoveries(host)
      await services.saveSessionState?.(
        extractSessionState(host.getWorkspace(), dirtyRecoveryKeys, host.collectPositions?.()),
      )
    } catch (error) {
      getGlobalLogger().warn("session", `session flush failed: ${error instanceof Error ? error.message : "unknown"}`)
    } finally {
      await host.flushLogs()
      await services.sessionFlushAck?.()
    }
  })
}
