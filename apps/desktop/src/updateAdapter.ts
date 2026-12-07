import { Channel, invoke } from "@tauri-apps/api/core"

/**
 * Narrow wrapper around the Rust-owned updater commands (`update_check`,
 * `update_download`, `update_cancel_download`, `update_install`,
 * `update_discard`, `update_status`) and clean app restart (`restart_app`).
 *
 * Raw plugin permissions are withheld from the webview; every network fetch,
 * resumable cache write, signature verification, and install step executes in
 * Rust behind these narrow commands.
 */

export interface UpdateProcessStatus {
  readonly checking: boolean
  readonly lastCheckedAtMs?: number
}

export interface UpdateCheckInfo {
  readonly currentVersion: string
  readonly version: string
  readonly notes: string
  readonly publishedAt?: string
  readonly cachedBytes: number
  readonly generation?: number
}

export type RustUpdateDownloadEvent =
  | { readonly kind: "connecting"; readonly downloaded: number }
  | { readonly kind: "progress"; readonly downloaded: number; readonly total?: number; readonly resumed: boolean }
  | { readonly kind: "verifying"; readonly downloaded: number; readonly total?: number }
  | { readonly kind: "finished"; readonly downloaded: number; readonly total?: number }

export type AdapterDownloadEvent =
  | { readonly kind: "connecting"; readonly downloaded?: number }
  | { readonly kind: "snapshot"; readonly downloaded: number; readonly total?: number; readonly resumed?: boolean }
  | { readonly kind: "verifying"; readonly downloaded?: number; readonly total?: number }
  | { readonly kind: "finished" }

export interface AdapterUpdate {
  readonly currentVersion: string
  readonly version: string
  readonly notes: string
  readonly publishedAt?: string
  readonly cachedBytes?: number
  download(onEvent: (event: AdapterDownloadEvent) => void): Promise<void>
  cancelDownload?(): Promise<void>
  install(): Promise<void>
  close(): Promise<void>
}

export interface UpdateAdapter {
  check(): Promise<AdapterUpdate | null>
  getStatus?(): Promise<UpdateProcessStatus>
  cancelDownload?(): Promise<void>
  relaunch(): Promise<void>
}

export function createTauriUpdateAdapter(): UpdateAdapter {
  return {
    async check() {
      const info = await invoke<UpdateCheckInfo | null>("update_check")
      if (info === null) {
        return null
      }
      return {
        currentVersion: info.currentVersion,
        version: info.version,
        notes: info.notes ?? "",
        publishedAt: info.publishedAt,
        cachedBytes: info.cachedBytes,
        download(onEvent: (event: AdapterDownloadEvent) => void): Promise<void> {
          const channel = new Channel<RustUpdateDownloadEvent>()
          channel.onmessage = (event: RustUpdateDownloadEvent) => {
            switch (event.kind) {
              case "connecting":
                onEvent({ kind: "connecting", downloaded: event.downloaded })
                break
              case "progress":
                onEvent({
                  kind: "snapshot",
                  downloaded: event.downloaded,
                  total: event.total,
                  resumed: event.resumed,
                })
                break
              case "verifying":
                onEvent({ kind: "verifying", downloaded: event.downloaded, total: event.total })
                break
              case "finished":
                onEvent({ kind: "finished" })
                break
            }
          }
          return invoke<void>("update_download", {
            onEvent: channel,
            ...(info.generation !== undefined ? { generation: info.generation } : {}),
          })
        },
        cancelDownload: () => invoke<void>("update_cancel_download"),
        install: () =>
          info.generation !== undefined
            ? invoke<void>("update_install", { generation: info.generation })
            : invoke<void>("update_install"),
        close: () =>
          info.generation !== undefined
            ? invoke<void>("update_discard", { generation: info.generation })
            : invoke<void>("update_discard"),
      }
    },
    getStatus: () => invoke<UpdateProcessStatus>("update_status"),
    cancelDownload: () => invoke<void>("update_cancel_download"),
    relaunch: () => invoke<void>("restart_app"),
  }
}
