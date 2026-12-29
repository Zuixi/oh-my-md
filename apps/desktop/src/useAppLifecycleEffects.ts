/**
 * App-lifecycle effects: the one-shot startup sequence, the automatic-update
 * coordinator, the debounced session shard write, and the quit-time flush.
 *
 * They share one trait — each is a once-per-mount subscription whose callbacks
 * must read current state rather than capture it — so they live together here
 * and receive the shell's accessors once.
 */
import { useEffect, useMemo, useRef } from "react"
import { loadInitialSettings, restoreDrafts, restoreSavedSession, type AppSessionInitHost } from "./appSessionInit"
import { dirtyRecoveryKeysFor, installSessionFlush } from "./appSessionFlush"
import { extractSessionState } from "./sessionRestore"
import type { DocumentStore } from "./documentStore"
import type { EditorRegistry } from "./editorRegistry"
import { forEachLiveView, type DocumentViews } from "./documentViews"
import { applyEditorSettings, type EditorSettingsUpdate } from "./Editor"
import { restoredFolderHandoffFor } from "./useAppWorkspaceRuntime"
import type { TabLifecycle } from "./appTabs"
import type { DocumentScaleRegistry } from "./documentScaleRegistry"
import { errorMessage, type DesktopServices } from "./desktopServices"
import type { RecoveryWriter } from "./recoveryWriter"
import type { RecoveryDraft } from "./recoveryAdoption"
import type { UpdateAdapter } from "./updateAdapter"
import type {
  UpdateCoordinator, UpdateFailureKind, UpdateState, UpdateUiStatus,
} from "./updateCoordinator"
import {
  classifyUpdateError, createUpdateCoordinator,
} from "./updateCoordinator"
import { UpdateSaveTimeoutError } from "./updateProgress"
import {
  canAutoSaveBlockedTab,
  saveableBlockedTabIds,
  updateRestartReadiness,
} from "./updateRestartReadiness"
import { updateFailureMessageKey } from "./updatePresentation"
import {
  RELEASES_URL, STARTUP_UPDATE_CHECK_MS, releaseTagUrl, windowsSetupAssetUrl,
} from "./constants"
import { flushLogs } from "./logging"
import { getGlobalLogger } from "./logger"
import { initLocale, t as localeT } from "./i18n"
import { isMainWindow } from "./windowScope"
import { isWindows } from "./platform"
import type { AppTheme } from "./theme"
import type { UserSettings } from "./settings"
import type { AutoPairOptions, MarkdownSyntaxOptions } from "@omd/engine"

/** Session writes are debounced to one per quiet second. */
export const SESSION_SAVE_DEBOUNCE_MS = 1000
const SAVE_BLOCKED_TAB_TIMEOUT_MS = 15_000

function withSaveTimeout(promise: Promise<void>, timeoutMs: number): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const timer = window.setTimeout(() => {
      reject(new UpdateSaveTimeoutError())
    }, timeoutMs)
    promise.then(
      () => {
        window.clearTimeout(timer)
        resolve()
      },
      error => {
        window.clearTimeout(timer)
        reject(error)
      },
    )
  })
}

export interface UpdateActions {
  readonly check: () => void
  readonly download: () => void
  readonly cancelDownload: () => void
  readonly hideBanner: () => void
  readonly revealBanner: () => void
  readonly dismiss: () => void
  readonly retry: () => void
  readonly requestInstall: () => void
  readonly saveAllAndInstall: () => void
  readonly relaunch: () => void
}

export interface AppLifecycleHost {
  readonly services: DesktopServices
  readonly store: DocumentStore
  readonly registry: EditorRegistry
  readonly views: DocumentViews
  readonly tabs: TabLifecycle
  readonly documentScaleRegistry: DocumentScaleRegistry
  readonly recoveryWriter: RecoveryWriter
  readonly mountedRef: { current: boolean }
  readonly openExternalRef: { current: (path: string) => Promise<void> }
  readonly updateCoordinatorRef: { current: UpdateCoordinator | null }
  readonly updateAdapter: UpdateAdapter
  readonly logUpdateFailure: (failure: UpdateFailureKind) => void
  readonly setUpdateState: (state: UpdateState) => void
  readonly setUpdateStatus: (status: UpdateUiStatus) => void
  readonly commitWorkspace: (workspace: import("./workspace").Workspace) => void
  readonly getSettings: () => UserSettings
  readonly commitSettings: (settings: UserSettings) => void
  readonly commitTheme: (theme: AppTheme) => void
  readonly setThemeSyncReady: () => void
  readonly applySpellcheck: (on: boolean) => void
  readonly applyAutoPair: (next: AutoPairOptions) => void
  readonly applyMarkdownSyntax?: (next: MarkdownSyntaxOptions) => void
  readonly applyEditorSettings?: (update: EditorSettingsUpdate) => void
  readonly applyTabSize?: (tabSize: number) => void
  readonly adoptRecovery: (draft: RecoveryDraft) => number | null
  readonly saveTab?: (tabId: number) => Promise<void>
  readonly isOpening: () => boolean
  /** Re-arms controllers a previous StrictMode cleanup disposed. */
  readonly resetDisposed: () => void
  /** Tears down everything else this mount owns (autosave, outline, open). */
  readonly dispose: () => void
}

export function useAppLifecycleEffects(host: AppLifecycleHost): UpdateActions {
  const { services, store, views } = host
  const startupStartedRef = useRef(false)
  const settingsLoadedRef = useRef<{ promise: Promise<boolean>; resolve: (loadedOk: boolean) => void } | null>(null)
  if (settingsLoadedRef.current === null) {
    let resolve!: (loadedOk: boolean) => void
    const promise = new Promise<boolean>(res => { resolve = res })
    settingsLoadedRef.current = { promise, resolve }
  }
  const localeInitRef = useRef(false)
  const sessionSaveTimerRef = useRef<number | null>(null)
  // The debounced save may still be in Rust; quit waits for it so it cannot
  // land after the final shard write and resurrect a closed window's shard.
  const sessionSaveInFlightRef = useRef<Promise<void> | null>(null)
  const updateCheckTimerRef = useRef<number | null>(null)

  useEffect(() => {
    host.mountedRef.current = true
    host.resetDisposed()
    views.materializer.reset()
    views.ensureViews()
    if (!startupStartedRef.current) {
      startupStartedRef.current = true
      void (async () => {
        let settingsLoadedOk = true
        const sessionInit: AppSessionInitHost = {
          services,
          documentScaleRegistry: host.documentScaleRegistry,
          isMounted: () => host.mountedRef.current,
          applySpellcheck: host.applySpellcheck,
          applyAutoPair: host.applyAutoPair,
          applyMarkdownSyntax: host.applyMarkdownSyntax,
          applyTabSize: host.applyTabSize,
          applyEditorSettings: host.applyEditorSettings
            ?? (update => forEachLiveView(host.registry, view => applyEditorSettings(view, update))),
          getSettingsState: host.getSettings,
          commitSettings: host.commitSettings,
          commitTheme: host.commitTheme,
          getWorkspace: () => store.getWorkspace(),
          commitWorkspace: host.commitWorkspace,
          commitRestoredFolder: (folder, entries) => {
            restoredFolderHandoffFor(store)?.primeRestoredFolder(folder, entries, services)
          },
          getContents: tabId => store.getTabDoc(tabId),
          setContents: (tabId, contents) => store.setTabDoc(tabId, contents),
          resetTabDocument: (session, contents) => views.resetTabDocument(session, contents),
          ensureDraftTarget: host.tabs.loadDraftTarget,
          adoptRecovery: host.adoptRecovery,
          syncDoc: views.syncDoc,
          ensureTabAssetToken: (tabId, path) => views.ensureTabAssetToken(tabId, path),
          onSettingsLoadFailed: () => { settingsLoadedOk = false },
        }
        const loadSettings = async (): Promise<UserSettings> => {
          let settled = false
          try {
            const loaded = await loadInitialSettings(sessionInit)
            settled = true
            return loaded
          } finally {
            settingsLoadedRef.current?.resolve(settled && settingsLoadedOk)
          }
        }
        const readPendingOpenFiles = (): Promise<string[]> => {
          try {
            return Promise.resolve(services.takePendingOpenFiles?.() ?? [])
          } catch (error) {
            return Promise.reject(error)
          }
        }
        const pendingOpenPromise = readPendingOpenFiles().catch((error: unknown) => {
          getGlobalLogger().warn(
            "startup",
            `takePendingOpenFiles failed: ${error instanceof Error ? error.message : "unknown"}`,
          )
          return []
        })
        const prefetchedSessionPromise = pendingOpenPromise.then(files =>
          files.length === 0 ? (services.getSessionState?.() ?? null) : null,
        )
        // Guard against unhandled rejection while Promise.all still awaits settings.
        void prefetchedSessionPromise.catch(() => undefined)
        const [initial, pendingOpen] = await Promise.all([
          loadSettings(),
          pendingOpenPromise,
        ])
        if (host.mountedRef.current) host.setThemeSyncReady()
        if (!localeInitRef.current) {
          localeInitRef.current = true
          initLocale(initial.locale, locale => { void services.setMenuLocale?.(locale) })
        }
        // A launch request supersedes the shard, so nothing is claimed and any
        // leftover Hot Exit drafts fall through to the crash-recovery prompt.
        let claimedRecoveryKeys: ReadonlySet<string> = new Set()
        if (pendingOpen.length > 0) {
          for (const path of pendingOpen) await host.openExternalRef.current(path)
        } else {
          // Session shards are per-window (get_session_state resolves the
          // calling webview), so EVERY window consults its own shard here.
          claimedRecoveryKeys = await restoreSavedSession(sessionInit, prefetchedSessionPromise)
        }
        // Draft recovery is app-global and main-gated: every unclaimed record is
        // offered after the shard/open requests have settled.
        if (isMainWindow()) await restoreDrafts(sessionInit, claimedRecoveryKeys)
      })()
    }
    return () => {
      host.mountedRef.current = false
      views.materializer.destroy()
      host.registry.destroyAll()
      host.dispose()
    }
  }, [])

  // Automatic updates (spec §10): one coordinator per mounted app, one startup
  // check. Creating it in the effect also survives StrictMode's double-invoke:
  // each pass builds a fresh coordinator instead of reusing a disposed one.
  useEffect(() => {
    const coordinator = createUpdateCoordinator({
      updater: host.updateAdapter,
      capability: async () =>
        services.updateCapability?.() ?? { check: false, install: false, reason: "development" },
      flushPendingEdits: () => views.materializer.flush(),
      checkRestartReadiness: () => updateRestartReadiness({
        workspace: store.getWorkspace(),
        contentsByTab: store.docs(),
        saveStates: store.getSaveStateByTab(),
        normalization: store.getNormalizationByTab(),
        opening: host.isOpening(),
        isDirty: store.isTabDirty,
      }),
      resolveSaveableBlockedTabs: reasons => saveableBlockedTabIds(store.getWorkspace(), reasons),
      saveBlockedTabs: host.saveTab
        ? async tabIds => {
            for (const tabId of tabIds) {
              views.materializer.flush()
              const tab = store.getWorkspace().tabs.find(item => item.id === tabId)
              const eligible = canAutoSaveBlockedTab({
                tab,
                dirty: store.isTabDirty(tabId),
                saveStates: store.getSaveStateByTab(),
                normalization: store.getNormalizationByTab(),
                readOnly: Boolean(host.registry.getView(tabId)?.state.readOnly),
              })
              if (!eligible) break
              await withSaveTimeout(host.saveTab!(tabId), SAVE_BLOCKED_TAB_TIMEOUT_MS)
            }
          }
        : undefined,
      prepareRestart: async () => {
        const prepare = services.prepareUpdateRestart
        if (!prepare) throw new Error("update restart is not supported here")
        return prepare()
      },
      openReleasePage: async () => { await services.openExternal?.(RELEASES_URL) },
      openManualDownload: async version => {
        const url = isWindows() ? windowsSetupAssetUrl(version) : releaseTagUrl(version)
        await services.openExternal?.(url)
      },
      reportManualFailure: (failure, afterInstall) => {
        if (host.mountedRef.current) {
          services.reportError(localeT(updateFailureMessageKey(failure, afterInstall)))
        }
      },
      logFailure: host.logUpdateFailure,
      notifyLatest: () => { services.notifySuccess?.(localeT("update.current")) },
      isWindows: () => isWindows(),
      classifyError: classifyUpdateError,
    })
    host.updateCoordinatorRef.current = coordinator
    const unsubscribe = coordinator.subscribe(host.setUpdateState)
    const unsubscribeStatus = coordinator.subscribeStatus(host.setUpdateStatus)
    const unsubscribeStore = store.subscribeState(() => coordinator.refreshBlockedReadiness())
    if (isMainWindow()) {
      const settingsLoaded = settingsLoadedRef.current!.promise
      updateCheckTimerRef.current = window.setTimeout(() => {
        void (async () => {
          const loadedOk = await settingsLoaded
          if (!loadedOk) return
          if (!host.mountedRef.current || host.updateCoordinatorRef.current !== coordinator) return
          if (!host.getSettings().autoCheckUpdates) return
          await coordinator.check("startup")
        })()
      }, STARTUP_UPDATE_CHECK_MS)
    }
    return () => {
      if (updateCheckTimerRef.current !== null) {
        window.clearTimeout(updateCheckTimerRef.current)
        updateCheckTimerRef.current = null
      }
      unsubscribe()
      unsubscribeStatus()
      unsubscribeStore()
      coordinator.dispose()
      if (host.updateCoordinatorRef.current === coordinator) host.updateCoordinatorRef.current = null
    }
  }, [])

  const tabs = store.getWorkspace().tabs
  useEffect(() => {
    views.ensureViews()
    // `ensureViews` materializes every newly mounted tab (new tab, open path,
    // restore). Activation is not the only way the live set grows, so the
    // budget has to be enforced here as well as in `activateTab`.
    host.tabs.evictOverBudget()
  }, [tabs])

  const folder = store.getWorkspace().folder
  const activeId = store.getWorkspace().activeId
  useEffect(() => {
    if (!services.saveSessionState || !host.mountedRef.current) return
    if (sessionSaveTimerRef.current) window.clearTimeout(sessionSaveTimerRef.current)
    sessionSaveTimerRef.current = window.setTimeout(() => {
      const current = store.getWorkspace()
      const dirtyKeys = dirtyRecoveryKeysFor(current, tabId => store.getTabDoc(tabId))
      const state = extractSessionState(current, dirtyKeys.size > 0 ? dirtyKeys : undefined)
      const save = services.saveSessionState?.(state) ?? Promise.resolve()
      sessionSaveInFlightRef.current = save
      // Local catch: a failed save is absorbed here so the in-flight promise
      // cannot become an unhandled rejection (the flush side has its own guard),
      // but it is still logged once rather than disappearing.
      void save.catch(error => {
        getGlobalLogger().warn(
          "session",
          `debounced session save failed: ${error instanceof Error ? error.message : "unknown"}`,
        )
      })
    }, SESSION_SAVE_DEBOUNCE_MS)
    return () => {
      if (sessionSaveTimerRef.current) window.clearTimeout(sessionSaveTimerRef.current)
    }
  }, [folder, tabs, activeId, services])

  // Quit-time flush: materialize, write every dirty recovery, then the shard
  // and ack. Rust's CloseRequested/ExitRequested depend on that order.
  useEffect(() => installSessionFlush({
    services,
    getWorkspace: () => store.getWorkspace(),
    getContents: tabId => store.getTabDoc(tabId),
    getSessionSaveTimer: () => sessionSaveTimerRef.current,
    clearSessionSaveTimer: () => {
      if (sessionSaveTimerRef.current !== null) {
        window.clearTimeout(sessionSaveTimerRef.current)
        sessionSaveTimerRef.current = null
      }
    },
    getSessionSaveInFlight: () => sessionSaveInFlightRef.current,
    getRecoveryWriter: () => host.recoveryWriter,
    flushMaterializer: () => views.materializer.flush(),
    flushLogs,
  }), [services])

  const { updateCoordinatorRef, mountedRef } = host
  return useMemo<UpdateActions>(() => ({
    check: () => { void updateCoordinatorRef.current?.check("manual") },
    download: () => {
      const coordinator = updateCoordinatorRef.current
      if (!coordinator) return
      void coordinator.download().catch(error => {
        // A check-only download routes to the Release page before any download;
        // that rejection is not published through update state.
        if (mountedRef.current) {
          services.reportError(errorMessage(localeT("update.releaseOpenFailed"), error))
        }
      })
    },
    cancelDownload: () => { void updateCoordinatorRef.current?.cancelDownload() },
    hideBanner: () => { updateCoordinatorRef.current?.hideBanner() },
    revealBanner: () => { updateCoordinatorRef.current?.revealBanner() },
    dismiss: () => { updateCoordinatorRef.current?.dismiss() },
    retry: () => { void updateCoordinatorRef.current?.retry() },
    requestInstall: () => { void updateCoordinatorRef.current?.requestInstall() },
    saveAllAndInstall: () => { void updateCoordinatorRef.current?.saveAllAndInstall() },
    relaunch: () => { void updateCoordinatorRef.current?.relaunch() },
  }), [services, updateCoordinatorRef, mountedRef])
}
