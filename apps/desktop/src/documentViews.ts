/**
 * Editor construction and document synchronization for every tab.
 *
 * These functions used to live in `App.tsx` and were rebuilt on each render,
 * which made them impossible to reason about in isolation: `editorOptions`
 * captured the shell, `resetTabDocument` restated the scale/version/cache
 * invariants, and every callback had to guess whether it was looking at the
 * active tab. The controller is created once per mount and reaches all changing
 * state through getters, exactly like `documentOpen.ts`.
 */
import type { EditorView } from "@codemirror/view"
import type { ChangeDesc, Text } from "@codemirror/state"
import {
  findAnchorPosition,
  headingPositionForAnchor,
  type MediaInspectTarget,
} from "@omd/engine"
import {
  applyEditorSettings, createEditor, resetEditorDocument, setEditorDocumentContext,
  type CreateEditorOptions, type EditorDocumentUpdate,
} from "./Editor"
import { anchorHrefCandidates } from "./editorLinks"
import { OMDASSET_TOKEN_EXPIRED, OMDASSET_TOKEN_STATUS_HEADER } from "./constants"
import type { EditorStatusStore } from "./editorStatusStore"
import type { DocumentScaleRegistry } from "./documentScaleRegistry"
import type { DocumentIndexClient } from "./documentIndexClient"
import {
  clearTabNormalization, projectNormalizationNotice, type NormalizationByTab,
} from "./normalizationState"
import { flattenDoc } from "./normalizationCoordinator"
import { comparablePath, findTabByPath, parseMarkdownHref, replaceTabSession, samePath } from "./workspace"
import type { Workspace } from "./workspace"
import {
  advanceDocumentIdentity,
  recoveryKey,
  sessionAssetToken,
  sessionContentLoaded,
  sessionPath,
  withSessionAssetToken,
  type EditorSession,
} from "./session"
import type { RecoveryWriter } from "./recoveryWriter"
import { createDocumentMaterializer, type DocumentMaterializer } from "./documentMaterializer"
import type { EditorScalePolicyApplier, LargeDocNotice } from "./editorScalePolicy"
import { errorMessage, type DesktopServices } from "./desktopServices"
import type { UserSettings } from "./settings"
import type { DocumentStore } from "./documentStore"
import type { EditorRegistry } from "./editorRegistry"
import type { DocumentOpen } from "./documentOpen"
import type { ImagePasteOptions } from "./imagePaste"
import type { ClipboardPasteOptions } from "./clipboardPaste"
import { getLocale, t } from "./i18n"

export interface PendingJumpTarget {
  readonly line?: number
  readonly anchor?: string
  readonly tabId?: number
  readonly path?: string
  readonly generation?: number
}

export interface DocumentViewsDeps {
  readonly services: DesktopServices
  readonly store: DocumentStore
  readonly registry: EditorRegistry
  readonly documentScaleRegistry: DocumentScaleRegistry
  readonly documentIndex: DocumentIndexClient
  readonly editorStatusStore: EditorStatusStore
  readonly recoveryWriter: RecoveryWriter
  readonly getSettings: () => UserSettings
  readonly getOpenCoordinator: () => DocumentOpen
  readonly applyScalePolicy: EditorScalePolicyApplier
  readonly setNotice: (notice: LargeDocNotice | null, tabId?: number) => void
  readonly setSourceMode: (source: boolean) => void
  readonly setTransientStatus: (message: string | null) => void
  readonly reportError: (message: string) => void
  /** Arms one tab's own autosave timer after a materialized edit. */
  readonly scheduleAutosave: (tabId: number) => void
  readonly commitWorkspace: (next: Workspace) => void
  readonly commitNormalization: (next: NormalizationByTab) => void
  /** Drops one tab's outline cache (a reload restarts its version at 0). */
  readonly invalidateOutline: (tabId: number) => void
  readonly mapOutlineChanges?: (tabId: number, version: number, changes: ChangeDesc) => void
  /** Pending line jump / focus requests handed over once the target view is active. */
  readonly pendingJump: { current: PendingJumpTarget | null }
  readonly pendingFocus: { current: boolean }
  /** Pull-based materialization trailing window (0 = synchronous, tests). */
  readonly materializeDelayMs: number
  readonly onInspectMedia?: (target: MediaInspectTarget) => void
}

export interface DocumentViews {
  readonly materializer: DocumentMaterializer
  readonly refreshTabImages: (tabId: number) => void
  readonly ensureTabAssetToken: (
    tabId: number,
    path: string,
    failedToken?: string | null,
    failedUrl?: string | null,
  ) => void
  readonly hasPendingJumpForTab: (tabId: number) => boolean
  readonly syncDoc: (value: string, tabId?: number) => void
  readonly saveRecovery: (tab: EditorSession, contents: string) => void
  readonly handleDocumentUpdate: (update: EditorDocumentUpdate) => void
  readonly editorOptions: (
    contents: string, tabId: number, documentId: number, docText?: Text,
  ) => CreateEditorOptions
  readonly pasteOptions: (tabId: number, documentId: number) => ClipboardPasteOptions
  readonly imageInsertOptions: (tabId: number, documentId: number) => ImagePasteOptions
  readonly resetTabDocument: (nextSession: EditorSession, contents: string, docText?: Text) => boolean
  /**
   * Re-applies the current settings to a rebuilt view. A tab that was evicted
   * for a while received none of the settings changes that only reach live
   * views, so a revive must not leave it on stale spellcheck/auto-pair state.
   */
  readonly syncEditorSettings?: (view: EditorView, tabId?: number) => void
  readonly ensureViews: () => void
  readonly jumpPending: () => void
  readonly focusPendingEditor: () => void
  readonly requestFocus: () => void
}

export function createDocumentViews(deps: DocumentViewsDeps): DocumentViews {
  const { store, registry, documentScaleRegistry, documentIndex, services } = deps
  let pendingJumpGeneration = 0
  let linkResolutionGeneration = 0
  let pendingFocusTargetPath: string | null = null
  let cleanupIndexJump: (() => void) | null = null
  const MAX_PROBED_URLS_PER_TAB = 64
  const probedAssetKeysByTab = new Map<number, Set<string>>()
  const inFlightAssetKeysByTab = new Map<number, Set<string>>()

  const cancelPendingIndexJump = (): void => {
    if (cleanupIndexJump) {
      const cleanup = cleanupIndexJump
      cleanupIndexJump = null
      cleanup()
    }
  }

  const tabDocPath = (tabId: number): string | null => {
    const tab = store.getWorkspace().tabs.find(item => item.id === tabId)
    return tab ? sessionPath(tab) : null
  }

  const tabAssetToken = (tabId: number): string | null => {
    const tab = store.getWorkspace().tabs.find(item => item.id === tabId)
    return tab ? sessionAssetToken(tab) : null
  }

  const refreshTabImages = (tabId: number): void => {
    const view = registry.getView(tabId)
    if (!view) return
    try {
      setEditorDocumentContext(view, tabDocPath(tabId), tabAssetToken(tabId))
    } catch {
      /* fake views without EditorState */
    }
  }

  const ensureTabAssetToken = (
    tabId: number,
    path: string,
    failedToken?: string | null,
    failedUrl?: string | null,
  ): void => {
    const tokenKey = failedToken === undefined ? tabAssetToken(tabId) ?? "" : (failedToken ?? "")
    const probeKey = `${comparablePath(path)}\0${tokenKey}\0${failedUrl ?? ""}`
    const inFlight = inFlightAssetKeysByTab.get(tabId)
    const probed = probedAssetKeysByTab.get(tabId)
    if (inFlight?.has(probeKey) || probed?.has(probeKey)) {
      return
    }
    const tabInFlight = inFlight ?? new Set<string>()
    tabInFlight.add(probeKey)
    if (!inFlight) inFlightAssetKeysByTab.set(tabId, tabInFlight)

    const markProbed = (): void => {
      inFlightAssetKeysByTab.get(tabId)?.delete(probeKey)
      let tabProbed = probedAssetKeysByTab.get(tabId)
      if (!tabProbed) {
        tabProbed = new Set<string>()
        probedAssetKeysByTab.set(tabId, tabProbed)
      }
      if (tabProbed.size >= MAX_PROBED_URLS_PER_TAB) {
        tabProbed.clear()
      }
      tabProbed.add(probeKey)
    }

    const requestFreshToken = (): void => {
      void services.allowDocumentAssets(path).then(
        token => {
          markProbed()
          if (typeof token !== "string" || token.length === 0) return
          const current = store.getWorkspace().tabs.find(item => item.id === tabId)
          const currentPath = current ? sessionPath(current) : null
          if (!current || current.persistence.kind !== "file" || !currentPath || !samePath(currentPath, path)) {
            return
          }
          const updated = withSessionAssetToken(current, token)
          if (updated !== current) {
            probedAssetKeysByTab.delete(tabId)
            deps.commitWorkspace(replaceTabSession(store.getWorkspace(), updated))
          }
          refreshTabImages(tabId)
        },
        error => {
          markProbed()
          const current = store.getWorkspace().tabs.find(item => item.id === tabId)
          const currentPath = current ? sessionPath(current) : null
          if (!current || current.persistence.kind !== "file" || !currentPath || !samePath(currentPath, path)) {
            return
          }
          deps.reportError(errorMessage(t("error.openFailed"), error))
        },
      )
    }

    if (tokenKey.length > 0 && failedUrl) {
      void fetch(failedUrl, { method: "HEAD" }).then(
        response => {
          if (response.headers.get(OMDASSET_TOKEN_STATUS_HEADER) === OMDASSET_TOKEN_EXPIRED) {
            requestFreshToken()
            return
          }
          markProbed()
        },
        () => {
          markProbed()
        },
      )
      return
    }

    requestFreshToken()
  }

  const readTabDoc = (tabId: number): Text | string | null => {
    const viewDoc = registry.getView(tabId)?.state.doc
    if (viewDoc && typeof (viewDoc as { sliceString?: unknown }).sliceString === "function") {
      return viewDoc
    }
    if (viewDoc) return flattenDoc(viewDoc)
    return store.docs().has(tabId) ? store.getTabDoc(tabId) : null
  }

  const syncIndexOpen = (tabId: number, documentId: number, doc: Text | string): void => {
    documentIndex.openDocument({
      tabId,
      documentId,
      version: store.getDocVersion(tabId),
      doc,
      active: store.getWorkspace().activeId === tabId,
      includeStats: !documentScaleRegistry.isSafeMode(tabId),
      readDoc: () => readTabDoc(tabId),
    })
  }

  const syncDoc = (value: string, tabId = store.getWorkspace().activeId): void => {
    store.setTabDoc(tabId, value)
    // Re-classify from the live line count; unchanged tiers neither dispatch nor
    // publish a notice.
    deps.applyScalePolicy.refresh(registry.getView(tabId), tabId)
    documentIndex.setIncludeStats(tabId, !documentScaleRegistry.isSafeMode(tabId))
  }

  const saveRecovery = (tab: EditorSession, contents: string): void => {
    void deps.recoveryWriter.save(
      { tabId: tab.id, key: recoveryKey(tab), path: sessionPath(tab), contents },
      { write: services.writeRecovery, reportError: deps.reportError },
    )
  }

  const materializer = createDocumentMaterializer({
    delayMs: deps.materializeDelayMs,
    readViewText: tabId => {
      const doc = registry.getView(tabId)?.state.doc
      return doc ? flattenDoc(doc) : null
    },
    materialize: (tabId, contents) => {
      syncDoc(contents, tabId)
      const tab = store.getWorkspace().tabs.find(item => item.id === tabId)
      if (tab) saveRecovery(tab, contents)
      deps.scheduleAutosave(tabId)
    },
    setTimer: (callback, ms) => window.setTimeout(callback, ms),
    clearTimer: id => window.clearTimeout(id),
  })

  const handleDocumentUpdate = (update: EditorDocumentUpdate): void => {
    const tab = store.getWorkspace().tabs.find(item => item.id === update.tabId)
    if (!tab || tab.documentId !== update.documentId) return
    if (update.docChanged) {
      store.bumpDocVersion(update.tabId)
      const nextVersion = store.getDocVersion(update.tabId)
      if (update.changes) deps.mapOutlineChanges?.(update.tabId, nextVersion, update.changes)
      const isActive = store.getWorkspace().activeId === update.tabId
      const includeStats = !documentScaleRegistry.isSafeMode(update.tabId)
      if (update.changeSet) {
        documentIndex.applyChanges({
          tabId: update.tabId,
          documentId: update.documentId,
          version: nextVersion,
          changes: update.changeSet,
          active: isActive,
          includeStats,
          readDoc: () => readTabDoc(update.tabId),
        })
      } else {
        const currentDoc = readTabDoc(update.tabId)
        if (currentDoc !== null) {
          documentIndex.replaceDocument({
            tabId: update.tabId,
            documentId: update.documentId,
            version: nextVersion,
            doc: currentDoc,
            active: isActive,
            includeStats,
            readDoc: () => readTabDoc(update.tabId),
          })
        }
      }
      materializer.queue(update.tabId)
    }
    deps.commitNormalization(projectNormalizationNotice(
      store.getNormalizationByTab(),
      update.tabId,
      update.pendingNormalization,
    ))
  }

  const imageInsertOptions = (tabId: number, documentId: number): ImagePasteOptions => ({
    getTabId: () => store.getWorkspace().activeId ?? tabId,
    getDocPath: () => {
      const tab = store.getWorkspace().tabs.find(item => item.id === tabId)
      return tab ? sessionPath(tab) : null
    },
    getDocumentId: () => store.getWorkspace().tabs.find(item => item.id === tabId)?.documentId ?? documentId,
    onError: deps.reportError,
  })

  const pasteOptions = (tabId: number, documentId: number): ClipboardPasteOptions => ({
    ...imageInsertOptions(tabId, documentId),
    getTabId: () => store.getWorkspace().activeId ?? tabId,
    onNotice: deps.reportError,
    onConvertingChange: (active: boolean) => {
      deps.setTransientStatus(active ? t("paste.status.converting") : null)
    },
  })

  const editorOptions = (
    contents: string,
    tabId: number,
    documentId: number,
    docText?: Text,
  ): CreateEditorOptions => {
    // HUGE read-only tier: `readOnly` blocks edits; progressive rendering lands
    // large documents live, so no forced source mode or extension trimming.
    const readOnly = documentScaleRegistry.isReadOnly(tabId)
    const settings = deps.getSettings()
    // Stale tab/document/view identities must not publish active UI state: a
    // background view keeps firing selection/mode updates while hidden.
    const isActiveBinding = (): boolean => {
      const workspace = store.getWorkspace()
      if (workspace.activeId !== tabId) return false
      const tab = workspace.tabs.find(item => item.id === tabId)
      return Boolean(tab && tab.documentId === documentId)
    }
    return {
      // Streaming open passes Text straight through (no whole-string line split).
      doc: docText ?? contents,
      tabId,
      documentId,
      ...pasteOptions(tabId, documentId),
      getAssetToken: () => tabAssetToken(tabId),
      onAssetImageError: failedSrc => {
        const path = tabDocPath(tabId)
        if (path) ensureTabAssetToken(tabId, path, tabAssetToken(tabId), failedSrc)
      },
      onDocumentUpdate: handleDocumentUpdate,
      onModeChange: isLive => { if (isActiveBinding()) deps.setSourceMode(!isLive) },
      onStatusChange: status => { if (isActiveBinding()) deps.editorStatusStore.publish(status) },
      onOpenExternalHref: href => { void services.openExternal?.(href) },
      onOpenMarkdownHref: href => {
        const fromPath = tabDocPath(tabId)
        if (!fromPath) {
          deps.reportError(t("editor.link.saveBeforeOpen"))
          return
        }
        const navGeneration = ++linkResolutionGeneration
        const openMarkdownTarget = (path: string, anchor: string | null): void => {
          cancelPendingIndexJump()
          const generation = ++pendingJumpGeneration
          pendingFocusTargetPath = path
          deps.pendingFocus.current = true
          deps.pendingJump.current = anchor ? { path, anchor, generation } : null
          void deps.getOpenCoordinator().openPath(path, true).then(() => {
            if (!findTabByPath(store.getWorkspace(), path)) {
              if (deps.pendingJump.current?.generation === generation) {
                cancelPendingIndexJump()
                deps.pendingJump.current = null
              }
              if (pendingFocusTargetPath !== null && samePath(pendingFocusTargetPath, path)) {
                pendingFocusTargetPath = null
                deps.pendingFocus.current = false
              }
              return
            }
            jumpPending()
            focusPendingEditor()
          })
        }
        if (services.resolveDocumentLink) {
          void services.resolveDocumentLink(fromPath, href, getLocale()).then(
            resolved => {
              if (navGeneration !== linkResolutionGeneration) return
              const originTab = store.getWorkspace().tabs.find(item => item.id === tabId)
              if (!originTab || originTab.documentId !== documentId) return
              switch (resolved.kind) {
                case "openMarkdown": {
                  const rawAnchor = resolved.anchor ?? null
                  const normalizedAnchor = rawAnchor && rawAnchor.length > 0
                    ? (rawAnchor.startsWith("#") ? rawAnchor : `#${rawAnchor}`)
                    : null
                  openMarkdownTarget(
                    resolved.path,
                    normalizedAnchor && normalizedAnchor.length > 1 ? normalizedAnchor : null,
                  )
                  return
                }
                case "openedExternal":
                case "cancelled":
                  return
                case "missing":
                  deps.reportError(t("editor.link.missingTarget", { path: resolved.displayPath }))
                  return
                case "blocked":
                  deps.reportError(t("editor.link.blockedTarget", { path: resolved.displayPath }))
                  return
              }
            },
            error => {
              if (navGeneration !== linkResolutionGeneration) return
              deps.reportError(errorMessage(t("error.openFailed"), error))
            },
          )
          return
        }
        const { path, anchor } = parseMarkdownHref(fromPath, href)
        if (!path) {
          deps.reportError(t("error.invalidPath"))
          return
        }
        openMarkdownTarget(path, anchor)
      },
      tabSize: settings.tabSize,
      spellcheck: settings.spellcheck,
      autoPair: settings.autoPair,
      markdownSyntax: settings.markdownSyntax,
      readOnly,
      performancePolicy: documentScaleRegistry.performancePolicy(tabId),
      onInspectMedia: target => { if (isActiveBinding()) deps.onInspectMedia?.(target) },
      getDocumentIndexSnapshot: () => {
        const indexed = documentIndex.getSnapshot(tabId)
        return indexed && indexed.documentId === documentId ? indexed.snapshot : null
      },
      mapDocumentIndexPosition: pos => documentIndex.mapSnapshotPosition(tabId, pos),
    }
  }

  const syncEditorSettings = (view: EditorView, tabId?: number): void => {
    const settings = deps.getSettings()
    // Fake views created by unit tests may reject these reconfigurations.
    try {
      applyEditorSettings(view, {
        spellcheck: settings.spellcheck,
        autoPair: settings.autoPair,
        markdownSyntax: settings.markdownSyntax,
        tabSize: settings.tabSize,
      })
      if (tabId !== undefined) {
        setEditorDocumentContext(view, tabDocPath(tabId), tabAssetToken(tabId))
      }
    } catch {
      /* a view without the settings compartments (test doubles) */
    }
  }

  const resetTabDocument = (
    nextSession: EditorSession,
    contents: string,
    docText?: Text,
  ): boolean => {
    const view = registry.getView(nextSession.id)
    if (!view) {
      // Pre-mount startup tab (never mounted or evicted): return false so the
      // caller handles workspace staging and lets `ensureViews` create the view.
      if (!registry.isEvicted(nextSession.id)) return false
      // Evicted tab: commit the full replacement state while keeping the tab
      // evicted so the next activation revives it with authoritative content.
      const previousWorkspace = store.getWorkspace()
      const existing = previousWorkspace.tabs.find(item => item.id === nextSession.id)
      const committed = existing && existing.documentId === nextSession.documentId
        ? advanceDocumentIdentity(nextSession)
        : nextSession
      deps.commitWorkspace(replaceTabSession(previousWorkspace, committed))
      deps.commitNormalization(clearTabNormalization(store.getNormalizationByTab(), committed.id))
      store.setDocVersion(committed.id, 0)
      deps.invalidateOutline(committed.id)
      syncIndexOpen(committed.id, committed.documentId, docText ?? contents)
      registry.discardDetachedState(committed.id)
      documentScaleRegistry.takeText(committed.id)
      documentScaleRegistry.resetLiveBytes(committed.id)
      if (docText) documentScaleRegistry.stashText(committed.id, docText)
      materializer.discard(committed.id)
      syncDoc(contents, committed.id)
      return true
    }
    const previousWorkspace = store.getWorkspace()
    const previousNormalization = store.getNormalizationByTab()
    const previousDoc = store.getTabDoc(nextSession.id)
    deps.commitWorkspace(replaceTabSession(previousWorkspace, nextSession))
    deps.commitNormalization(clearTabNormalization(previousNormalization, nextSession.id))
    // Whole-document reload: the outline cache dies with the old document and
    // the version restarts at 0 (a cached v0 must not be served).
    store.setDocVersion(nextSession.id, 0)
    deps.invalidateOutline(nextSession.id)
    try {
      resetEditorDocument(view, editorOptions(
        contents, nextSession.id, nextSession.documentId, docText,
      ))
    } catch (error) {
      deps.commitWorkspace(previousWorkspace)
      deps.commitNormalization(previousNormalization)
      syncDoc(previousDoc, nextSession.id)
      throw error
    }
    // The view consumed the Text directly: drop any staging left for it and
    // clear latched live bytes so reloading a small file can exit Safe Mode.
    documentScaleRegistry.takeText(nextSession.id)
    documentScaleRegistry.resetLiveBytes(nextSession.id)
    deps.applyScalePolicy(view, nextSession.id)
    // Reloaded content is authoritative: drop pending so an older view text
    // cannot overwrite it (Spec 05a).
    materializer.discard(nextSession.id)
    if (sessionContentLoaded(nextSession) && nextSession.id === store.getWorkspace().activeId) {
      registry.setActiveView(nextSession.id)
    }
    syncDoc(contents, nextSession.id)
    syncIndexOpen(nextSession.id, nextSession.documentId, readTabDoc(nextSession.id) ?? contents)
    jumpPending()
    focusPendingEditor()
    return true
  }

  const ensureViews = (): void => {
    for (const tab of store.getWorkspace().tabs) {
      if (!sessionContentLoaded(tab)) continue
      if (registry.getView(tab.id)) continue
      const el = registry.getHost(tab.id)
      if (!el) continue
      // An evicted view is rebuilt on activation, not here, so a background
      // eviction cannot be undone by an unrelated workspace commit.
      if (registry.isEvicted(tab.id)) continue
      const stagedText = documentScaleRegistry.takeText(tab.id)
      const initialContents = store.getTabDoc(tab.id)
      const view = createEditor(
        el,
        editorOptions(initialContents, tab.id, tab.documentId, stagedText),
      )
      registry.add(tab.id, view)
      if (tab.id === store.getWorkspace().activeId) registry.setActiveView(tab.id)
      deps.applyScalePolicy(view, tab.id)
      syncIndexOpen(tab.id, tab.documentId, stagedText ?? initialContents)
    }
    jumpPending()
    focusPendingEditor()
  }

  const hasPendingJumpForTab = (tabId: number): boolean => {
    const pending = deps.pendingJump.current
    if (!pending) return false
    if (pending.tabId !== undefined && pending.tabId !== tabId) return false
    if (pending.path !== undefined) {
      const tabPath = tabDocPath(tabId)
      if (!tabPath || !samePath(tabPath, pending.path)) return false
    }
    return true
  }

  const armPendingIndexJump = (
    tabId: number,
    documentId: number,
    view: EditorView,
    target: PendingJumpTarget,
  ): void => {
    cancelPendingIndexJump()
    const abortOnUserInteraction = () => {
      if (deps.pendingJump.current === target) deps.pendingJump.current = null
      cancelPendingIndexJump()
    }
    const scrollEl = view.scrollDOM
    view.dom.addEventListener("mousedown", abortOnUserInteraction, { capture: true })
    view.dom.addEventListener("keydown", abortOnUserInteraction, { capture: true })
    view.dom.addEventListener("touchstart", abortOnUserInteraction, { capture: true, passive: true })
    scrollEl?.addEventListener("wheel", abortOnUserInteraction, { capture: true, passive: true })
    const unsubscribe = documentIndex.subscribeTab(tabId, () => {
      if (deps.pendingJump.current !== target) {
        cancelPendingIndexJump()
        return
      }
      const currentTab = store.getActiveSession()
      if (currentTab.id !== tabId || currentTab.documentId !== documentId) {
        deps.pendingJump.current = null
        cancelPendingIndexJump()
        return
      }
      jumpPending()
      focusPendingEditor()
    })
    cleanupIndexJump = () => {
      unsubscribe()
      view.dom.removeEventListener("mousedown", abortOnUserInteraction, { capture: true })
      view.dom.removeEventListener("keydown", abortOnUserInteraction, { capture: true })
      view.dom.removeEventListener("touchstart", abortOnUserInteraction, { capture: true })
      scrollEl?.removeEventListener("wheel", abortOnUserInteraction, { capture: true })
    }
  }

  /** Views exist only after ensureViews/activateTab and once the host is visible. */
  const jumpPending = (): void => {
    const pending = deps.pendingJump.current
    if (!pending) return
    const activeTab = store.getActiveSession()
    if (!sessionContentLoaded(activeTab)) return
    const view = registry.getView(activeTab.id)
    if (!view || registry.getActiveView() !== view) return
    if (registry.getHost(activeTab.id)?.hidden) return
    if (pending.tabId !== undefined && activeTab.id !== pending.tabId) return
    const activePath = sessionPath(activeTab)
    if (pending.path !== undefined && (activePath === null || !samePath(activePath, pending.path))) return
    try {
      if (pending.anchor !== undefined) {
        const candidates = anchorHrefCandidates(pending.anchor)
        let pos: number | null = null
        for (const candidate of candidates) {
          pos = headingPositionForAnchor(view.state, candidate)
          if (pos !== null) break
        }
        const indexed = documentIndex.getSnapshot(activeTab.id)
        const hasCurrentIndex = Boolean(indexed && indexed.documentId === activeTab.documentId)
        if (pos === null && hasCurrentIndex && indexed) {
          for (const candidate of candidates) {
            const rawPos = findAnchorPosition(indexed.snapshot, candidate)
            if (rawPos !== null) {
              pos = documentIndex.mapSnapshotPosition(activeTab.id, rawPos) ?? rawPos
              break
            }
          }
        }
        if (pos !== null) {
          cancelPendingIndexJump()
          deps.pendingJump.current = null
          const clamped = Math.max(0, Math.min(pos, view.state.doc.length))
          view.dispatch({ selection: { anchor: clamped }, scrollIntoView: true })
          return
        }
        if (documentIndex.isDeferred(activeTab.id)) {
          documentIndex.ensureIndexed(activeTab.id)
        }
        const settledForVersion =
          hasCurrentIndex
          && indexed !== null
          && indexed.version >= store.getDocVersion(activeTab.id)
        if (settledForVersion || documentIndex.getError(activeTab.id) !== null) {
          cancelPendingIndexJump()
          deps.pendingJump.current = null
          return
        }
        armPendingIndexJump(activeTab.id, activeTab.documentId, view, pending)
        return
      }
      cancelPendingIndexJump()
      deps.pendingJump.current = null
      if (pending.line === undefined) return
      const totalLines = view.state.doc.lines
      if (totalLines <= 0) return
      const clampedLine = Math.max(1, Math.min(pending.line, totalLines))
      const line = view.state.doc.line(clampedLine)
      view.dispatch({ selection: { anchor: line.from }, scrollIntoView: true })
    } catch {
      cancelPendingIndexJump()
      deps.pendingJump.current = null
    }
  }

  const focusPendingEditor = (): void => {
    if (!deps.pendingFocus.current) return
    const activeTab = store.getActiveSession()
    if (!sessionContentLoaded(activeTab)) return
    const view = registry.getView(activeTab.id)
    if (!view || registry.getActiveView() !== view) return
    if (registry.getHost(activeTab.id)?.hidden) return
    if (pendingFocusTargetPath !== null) {
      const activePath = sessionPath(activeTab)
      if (!activePath || !samePath(activePath, pendingFocusTargetPath)) return
      pendingFocusTargetPath = null
    }
    deps.pendingFocus.current = false
    try { view.focus() } catch { /* mock views */ }
  }

  return {
    materializer,
    refreshTabImages,
    ensureTabAssetToken,
    hasPendingJumpForTab,
    syncDoc,
    saveRecovery,
    handleDocumentUpdate,
    editorOptions,
    pasteOptions,
    imageInsertOptions,
    resetTabDocument,
    syncEditorSettings,
    ensureViews,
    jumpPending,
    focusPendingEditor,
    requestFocus: () => {
      pendingFocusTargetPath = null
      deps.pendingFocus.current = true
    },
  }
}

/** Applies an editor-wide toggle to every live view (fake views may reject). */
export function forEachLiveView(
  registry: EditorRegistry,
  apply: (view: EditorView) => void,
): void {
  for (const view of registry.views().values()) {
    try { apply(view) } catch { /* mock views */ }
  }
}
