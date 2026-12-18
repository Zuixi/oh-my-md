import { defaultServices, errorMessage, type DesktopServices } from "./desktopServices"
import {
  TreeEditError,
  pathsToRefresh,
  removeTreePath,
  renameTreePath,
  replaceTreePrefix,
  setChildren,
  toggleExpand,
  type CreateKind,
  type FileTreeModel,
  type TreeEntry,
} from "./fileTreeState"
import { fileNamesAreCaseInsensitive } from "./platform"
import { clearRecoveryRecord } from "./recoveryCleanup"
import type { RecoveryWriter } from "./recoveryWriter"
import {
  isDuplicateNameError, suggestEntryName, type EntryKind,
} from "./entryName"
import {
  findTabByPath,
  parentDir,
  pathWithinDir,
  replaceTabSession,
  revokeDocumentAssetsIfClosed,
  samePath,
  type Workspace,
} from "./workspace"
import {
  recoveryKey,
  retargetSessionPath,
  sessionDirty,
  sessionPath,
  withSessionAssetToken,
} from "./session"

export interface FileTreeHost {
  readonly services: DesktopServices
  getTreeModel(): FileTreeModel
  commitTree(next: FileTreeModel): void
  getWorkspace(): Workspace
  commitWorkspace(next: Workspace): void
  getContents(tabId: number): string
  flushMaterializer(): void
  isOpenInFlight(path: string): boolean
  invalidateOpen(path: string): void
  closeTab(id: number, options: { confirm: boolean; allowReplaceLast: boolean }): boolean
  recoveryWriter: RecoveryWriter
  notifySuccess(message: string): void
  reportError(message: string): void
  reportUserError(message: string): void
  t(key: string, params?: Record<string, string | number>): string
  confirmDiscard(): boolean
  confirmClose(): boolean | undefined
  confirmDelete(path: string): boolean | undefined
  isMounted(): boolean
  setPendingFocus(): void
  openPath(path: string, inNewTab?: boolean): Promise<void>
  readonly refreshTabImages?: (tabId: number) => void
  /** 跨渲染可变协调状态（App refs）：错误签名去重、轮询 in-flight、
   * 在途列举目录。工厂每渲染重建，这些状态必须住在宿主 refs 里，
   * 否则重渲染即重置，去重与并发防护全部失效。 */
  readonly treeErrorSignatures: Map<string, string>
  readonly treePollInFlight: { current: boolean }
  readonly pendingListDirs: Set<string>
}

export interface FileTreeActions {
  readonly reportTreeError: (path: string, error: unknown) => void
  readonly clearTreeError: (path: string) => void
  readonly refreshTreePath: (path: string) => Promise<void>
  readonly refreshTree: (listDir: (path: string) => Promise<TreeEntry[]>) => Promise<void>
  readonly toggleDir: (path: string) => Promise<void>
  readonly expandToPath: (path: string) => Promise<void>
  readonly suggestName: (kind: CreateKind, dir: string) => Promise<string>
  readonly createTreeFile: (dir: string, name: string) => Promise<string>
  readonly createTreeFolder: (dir: string, name: string) => Promise<string>
  readonly renameTreeEntry: (entry: TreeEntry, name: string) => Promise<string>
  readonly deleteTreeEntry: (entry: TreeEntry) => Promise<void>
}

/** Bounded concurrency for tree directory refreshes and ancestor reveals. */
const TREE_LIST_CONCURRENCY = 5

async function mapConcurrent<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T) => Promise<R>,
): Promise<R[]> {
  if (items.length === 0) return []
  const results = new Array<R>(items.length)
  let cursor = 0
  const workers = Math.min(concurrency, items.length)
  await Promise.all(Array.from({ length: workers }, async () => {
    while (cursor < items.length) {
      const index = cursor
      cursor += 1
      results[index] = await worker(items[index]!)
    }
  }))
  return results
}

/** Shallow directory listing equality; a mismatch means disk changed. */
function sameEntries(
  a: readonly TreeEntry[] | undefined,
  b: readonly TreeEntry[],
): boolean {
  if (!a || a.length !== b.length) return false
  for (let i = 0; i < a.length; i += 1) {
    if (a[i].name !== b[i].name || a[i].path !== b[i].path || a[i].is_dir !== b[i].is_dir) {
      return false
    }
  }
  return true
}

export function createFileTreeActions(host: FileTreeHost): FileTreeActions {
  const { services } = host

  /** 列举错误签名经 host refs 保存（路径 → 上次已上报的错误文案）。
   * 通知语义：状态变化才打扰——同一路径的相同错误只报一次，
   * 列举成功清除签名，新错误形态仍会上报。 */
  const treeErrorSignatures = host.treeErrorSignatures
  const treePollInFlight = host.treePollInFlight
  const pendingListDirs = host.pendingListDirs

  function reportTreeError(path: string, error: unknown) {
    const message = errorMessage(host.t("error.folderListingFailed"), error)
    const signatures = treeErrorSignatures
    if (signatures.get(path) === message) return
    signatures.set(path, message)
    host.reportError(message)
  }

  function clearTreeError(path: string) {
    treeErrorSignatures.delete(path)
  }

  async function refreshTreePath(path: string): Promise<void> {
    if (!services.listDir) return
    const folder = host.getWorkspace().folder
    try {
      const entries = await services.listDir(path)
      if (!host.isMounted() || host.getWorkspace().folder !== folder) return
      clearTreeError(path)
      host.commitTree(setChildren(host.getTreeModel(), path, entries))
    } catch (error) {
      if (host.isMounted() && host.getWorkspace().folder === folder) reportTreeError(path, error)
    }
  }

  /** Suggests a collision-free inline-create name; a listing failure falls
   * back to the base name rather than blocking the draft. */
  async function suggestName(kind: CreateKind, dir: string): Promise<string> {
    const entryKind: EntryKind = kind === "create-file" ? "file" : "folder"
    if (!services.listDir) return suggestEntryName(entryKind, [])
    try {
      const entries = await services.listDir(dir)
      const names = entries.map(entry => (
        fileNamesAreCaseInsensitive() ? entry.name.toLowerCase() : entry.name
      ))
      return suggestEntryName(entryKind, names)
    } catch {
      return suggestEntryName(entryKind, [])
    }
  }

  async function refreshTree(listDir: (path: string) => Promise<TreeEntry[]>): Promise<void> {
    const folder = host.getWorkspace().folder
    if (!folder || treePollInFlight.current) return
    treePollInFlight.current = true
    try {
      const paths = pathsToRefresh(folder, host.getTreeModel())
      const listings = await mapConcurrent(paths, TREE_LIST_CONCURRENCY, async path => {
        try {
          return { path, entries: await listDir(path) }
        } catch {
          return null
        }
      })
      if (!host.isMounted() || host.getWorkspace().folder !== folder) return
      let next = host.getTreeModel()
      let changed = false
      for (const listing of listings) {
        if (!listing) continue
        if (listing.path !== folder && !next.expanded.has(listing.path)) continue
        clearTreeError(listing.path)
        // Skip re-rendering the whole tree when a directory is unchanged.
        if (sameEntries(next.childrenByPath[listing.path], listing.entries)) continue
        next = setChildren(next, listing.path, listing.entries)
        changed = true
      }
      if (changed) host.commitTree(next)
    } finally {
      treePollInFlight.current = false
    }
  }

  async function toggleDir(path: string): Promise<void> {
    const next = toggleExpand(host.getTreeModel(), path)
    host.commitTree(next)
    if (!next.expanded.has(path) || next.childrenByPath[path] || !services.listDir) return
    if (pendingListDirs.has(path)) return
    pendingListDirs.add(path)
    try {
      const entries = await services.listDir(path)
      // The user may have collapsed the directory while the listing was in
      // flight; caching it would only produce a useless model update.
      if (!host.getTreeModel().expanded.has(path)) return
      clearTreeError(path)
      host.commitTree(setChildren(host.getTreeModel(), path, entries))
    } catch (error) {
      reportTreeError(path, error)
    } finally {
      pendingListDirs.delete(path)
    }
  }

  /** Expands every ancestor of `path` down from the workspace root so the
   * opened file is reachable in the tree. Best-effort: a listing failure must
   * not block an open that already succeeded. */
  async function expandToPath(path: string): Promise<void> {
    const folder = host.getWorkspace().folder
    if (!folder || !services.listDir) return
    const dirs: string[] = []
    let current = parentDir(path)
    // Separator/prefix-agnostic: the folder can be a native `C:\…` root while
    // an opened link arrives forward-slashed, or vice versa.
    while (current && !samePath(current, folder) && pathWithinDir(current, folder)) {
      dirs.unshift(current)
      const above = parentDir(current)
      if (!above) break
      current = above
    }
    if (dirs.length === 0) return
    const currentModel = host.getTreeModel()
    if (dirs.some(dir => !currentModel.expanded.has(dir))) {
      const expanded = new Set(currentModel.expanded)
      for (const dir of dirs) expanded.add(dir)
      host.commitTree({ ...currentModel, expanded })
    }
    const afterExpand = host.getTreeModel()
    const toFetch = dirs.filter(dir => !afterExpand.childrenByPath[dir] && !pendingListDirs.has(dir))
    if (toFetch.length === 0) return
    for (const dir of toFetch) pendingListDirs.add(dir)
    const listDir = services.listDir
    const listings = await mapConcurrent(toFetch, TREE_LIST_CONCURRENCY, async dir => {
      try {
        return { dir, entries: await listDir(dir) }
      } catch {
        // reveal is best-effort
        return null
      } finally {
        pendingListDirs.delete(dir)
      }
    })
    if (!host.isMounted() || host.getWorkspace().folder !== folder) return
    let next = host.getTreeModel()
    let changed = false
    for (const listing of listings) {
      if (!listing || !next.expanded.has(listing.dir)) continue
      next = setChildren(next, listing.dir, listing.entries)
      changed = true
    }
    if (changed) host.commitTree(next)
  }

  /** Duplicate targets keep the draft with an inline error; IO failures toast. */
  function treeCreateError(error: unknown, name: string, fallback: string): TreeEditError {
    return isDuplicateNameError(error)
      ? new TreeEditError("duplicate", host.t("filetree.create.exists", { name }))
      : new TreeEditError("io", errorMessage(fallback, error))
  }

  async function createTreeFile(dir: string, name: string): Promise<string> {
    if (!services.createMarkdown) throw new TreeEditError("io", host.t("error.createFileFailed"))
    let createdPath: string
    try {
      createdPath = await services.createMarkdown(dir, name)
    } catch (error) {
      throw treeCreateError(error, name, host.t("error.createFileFailed"))
    }
    await refreshTreePath(dir)
    host.setPendingFocus()
    void host.openPath(createdPath, true)
    host.notifySuccess(host.t("notify.fileCreated", { name }))
    return createdPath
  }

  async function createTreeFolder(dir: string, name: string): Promise<string> {
    if (!services.createDir) throw new TreeEditError("io", host.t("error.createFolderFailed"))
    let createdPath: string
    try {
      createdPath = await services.createDir(dir, name)
    } catch (error) {
      throw treeCreateError(error, name, host.t("error.createFolderFailed"))
    }
    await refreshTreePath(dir)
    host.notifySuccess(host.t("notify.folderCreated", { name }))
    return createdPath
  }

  async function migrateRecovery(tabId: number, oldKey: string): Promise<void> {
    await host.recoveryWriter.forget(tabId)
    const tab = host.getWorkspace().tabs.find(item => item.id === tabId)
    if (!tab) return
    const key = recoveryKey(tab)
    if (key === oldKey) return
    const contents = host.getContents(tabId)
    if (sessionDirty(tab, contents)) {
      const written = await host.recoveryWriter.persistNow(
        { tabId, key, path: sessionPath(tab), contents },
        { write: services.writeRecovery, reportError: host.reportUserError },
      )
      if (!written) return
    }
    await clearRecoveryRecord(services, oldKey)
  }

  function sameParentDir(a: string, b: string): boolean {
    const dirA = parentDir(a)
    const dirB = parentDir(b)
    return dirA !== null && dirB !== null && samePath(dirA, dirB)
  }

  function retargetOpenTabs(from: string, to: string, isDir: boolean): void {
    const previousTabs = host.getWorkspace().tabs
    const nextTabs = previousTabs.map(tab => {
      const path = sessionPath(tab)
      if (!path) return tab
      const nextPath = replaceTreePrefix(path, from, to)
      if (nextPath !== path && (isDir || samePath(path, from))) {
        return retargetSessionPath(tab, nextPath)
      }
      return tab
    })
    if (nextTabs.every((tab, index) => tab === previousTabs[index])) return
    const nextWorkspace = { ...host.getWorkspace(), tabs: nextTabs }
    host.commitWorkspace(nextWorkspace)

    const oldPathsToRevoke: string[] = []
    const tabsNeedingFreshToken = new Map<string, number[]>()

    previousTabs.forEach((tab, index) => {
      const next = nextTabs[index]!
      if (tab === next) return
      const oldPath = sessionPath(tab)
      const nextPath = sessionPath(next)
      if (oldPath !== null) oldPathsToRevoke.push(oldPath)
      const oldKey = recoveryKey(tab)
      if (oldKey !== recoveryKey(next)) {
        void migrateRecovery(next.id, oldKey).catch(error => {
          host.reportError(errorMessage(host.t("error.renameSyncFailed"), error))
        })
      }
      host.refreshTabImages?.(next.id)
      if (
        next.persistence.kind === "file"
        && oldPath !== null
        && nextPath !== null
        && !sameParentDir(oldPath, nextPath)
      ) {
        const list = tabsNeedingFreshToken.get(nextPath) ?? []
        list.push(next.id)
        tabsNeedingFreshToken.set(nextPath, list)
      }
    })

    for (const oldPath of oldPathsToRevoke) {
      revokeDocumentAssetsIfClosed(services.revokeDocumentAssets, oldPath, host.getWorkspace())
    }

    for (const [path, tabIds] of tabsNeedingFreshToken) {
      void services.allowDocumentAssets(path).then(
        token => {
          const normalized = typeof token === "string" && token.length > 0 ? token : null
          for (const tabId of tabIds) {
            const liveTab = host.getWorkspace().tabs.find(item => item.id === tabId)
            const livePath = liveTab ? sessionPath(liveTab) : null
            if (!liveTab || !livePath || !samePath(livePath, path)) continue
            if (normalized !== null) {
              const updated = withSessionAssetToken(liveTab, normalized)
              if (updated !== liveTab) {
                host.commitWorkspace(replaceTabSession(host.getWorkspace(), updated))
              }
            }
            host.refreshTabImages?.(tabId)
          }
        },
        error => {
          host.reportError(errorMessage(host.t("error.renameSyncFailed"), error))
        },
      )
    }
  }

  async function renameTreeEntry(entry: TreeEntry, name: string): Promise<string> {
    if (!services.renamePath) throw new Error(host.t("error.renameFailed"))
    // Same-name submissions are a no-op on disk but still complete the edit.
    if (name === entry.name) return entry.path
    const dir = parentDir(entry.path)
    if (!dir) throw new Error(host.t("error.renameFailed"))
    const folder = host.getWorkspace().folder
    let nextPath: string
    try {
      nextPath = await services.renamePath(entry.path, name)
    } catch (error) {
      throw new Error(errorMessage(host.t("error.renameFailed"), error))
    }
    if (!host.isMounted()) return nextPath
    // 原生操作已成功：目录刷新失败不能再被当作重命名失败供用户重试。
    try {
      if (host.getWorkspace().folder === folder) {
        host.commitTree(renameTreePath(host.getTreeModel(), entry.path, nextPath))
        void refreshTreePath(dir)
      }
      host.flushMaterializer()
      retargetOpenTabs(entry.path, nextPath, entry.is_dir)
    } catch (error) {
      host.reportError(errorMessage(host.t("error.renameSyncFailed"), error))
    }
    host.notifySuccess(host.t("notify.entryRenamed", { name }))
    return nextPath
  }

  async function deleteTreeEntry(entry: TreeEntry) {
    if (!services.deletePath) return
    // 脏检查前物化：250ms 窗口内的编辑必须被看见，否则跳过确认删文件丢内容（Spec 05a）。
    host.flushMaterializer()
    const openTab = !entry.is_dir ? findTabByPath(host.getWorkspace(), entry.path) : undefined
    if (
      openTab
      && sessionDirty(openTab, host.getContents(openTab.id))
      && !(host.confirmClose() ?? host.confirmDiscard())
    ) {
      return
    }
    const confirmDelete = (path: string): boolean =>
      host.confirmDelete(path) ?? (defaultServices.confirmDelete?.(path) ?? true)
    if (!confirmDelete(entry.path)) return
    try {
      await services.deletePath(entry.path)
      // 删除的 await 期间在途 openPath 可能把该文件的 tab 加进来：仅在有在途打开
      // 时登记作废（无条件登记会吞掉同名重建文件的首个打开），并在删除完成后重新
      // 查找要关的 tab（confirm 前的快照 openTab 已过期，只保留给脏检查用）。
      if (host.isOpenInFlight(entry.path)) host.invalidateOpen(entry.path)
      host.commitTree(removeTreePath(host.getTreeModel(), entry.path))
      const tabToClose = !entry.is_dir ? findTabByPath(host.getWorkspace(), entry.path) : undefined
      if (tabToClose) host.closeTab(tabToClose.id, { confirm: false, allowReplaceLast: true })
      const dir = parentDir(entry.path)
      if (dir) await refreshTreePath(dir)
      host.notifySuccess(host.t("notify.entryDeleted", { name: entry.name }))
    } catch (error) {
      host.reportError(errorMessage(host.t("error.deleteFailed"), error))
    }
  }

  return {
    reportTreeError,
    clearTreeError,
    refreshTreePath,
    refreshTree,
    toggleDir,
    expandToPath,
    suggestName,
    createTreeFile,
    createTreeFolder,
    renameTreeEntry,
    deleteTreeEntry,
  }
}
