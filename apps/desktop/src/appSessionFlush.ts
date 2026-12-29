import type { DesktopServices } from "./desktopServices"
import { recoveryDraftFor, type RecoveryWriter } from "./recoveryWriter"
import { recoveryKey, sessionDirty } from "./session"
import { extractSessionState } from "./sessionRestore"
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
    const inFlight = host.getSessionSaveInFlight()
    if (inFlight) {
      try { await inFlight } catch {}
    }
    try {
      host.flushMaterializer()
      const dirtyRecoveryKeys = await flushDirtyRecoveries(host)
      await services.saveSessionState?.(
        extractSessionState(host.getWorkspace(), dirtyRecoveryKeys),
      )
    } catch (error) {
      getGlobalLogger().warn("session", `session flush failed: ${error instanceof Error ? error.message : "unknown"}`)
    } finally {
      await host.flushLogs()
      await services.sessionFlushAck?.()
    }
  })
}
