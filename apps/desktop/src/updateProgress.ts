import type { UpdateFailureKind, UpdatePhase, UpdateStage } from "./updateCoordinator"

const SPEED_MIN_SAMPLE_MS = 250
const SPEED_SMOOTHING_ALPHA = 0.35
const SIGNATURE_HINTS = ["signature", "minisign", "base64", "decode"]

const RETRYABLE_FAILURES: ReadonlySet<UpdateFailureKind> = new Set([
  "network",
  "download",
  "unknown",
  "install",
])

export function isRetryableUpdateFailure(failure: UpdateFailureKind): boolean {
  return RETRYABLE_FAILURES.has(failure)
}

export function isCancelError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error)
  const text = message.toLowerCase()
  return text.includes("cancelled") || text.includes("canceled")
}

export function isStaleUpdateHandleError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error)
  const text = message.toLowerCase()
  return text.includes("no verified update is ready to install")
    || text.includes("stale update handle")
}

export class UpdateSaveTimeoutError extends Error {
  constructor(message = "save operation timed out") {
    super(message)
    this.name = "UpdateSaveTimeoutError"
  }
}

export function classifyUpdateError(error: unknown, stage: UpdateStage): UpdateFailureKind {
  const message = error instanceof Error ? error.message : String(error)
  const text = message.toLowerCase()
  if (stage === "readiness") {
    if (
      error instanceof UpdateSaveTimeoutError
      || text.includes("timeout")
      || text.includes("timed out")
    ) return "flushTimeout"
    return "unknown"
  }
  if (stage === "install") {
    return SIGNATURE_HINTS.some(hint => text.includes(hint)) ? "signature" : "install"
  }
  if (
    text.includes("fetch") || text.includes("network") || text.includes("timeout")
    || text.includes("timed out") || text.includes("offline") || text.includes("econn")
    || text.includes("connection")
  ) return "network"
  if (SIGNATURE_HINTS.some(hint => text.includes(hint))) return "signature"
  if (
    stage === "check"
    && (text.includes("json") || text.includes("manifest") || text.includes("platform")
      || text.includes("semver") || text.includes("parse"))
  ) return "manifest"
  if (stage === "download" || text.includes("download")) return "download"
  return "unknown"
}

export interface TransferRateSnapshot {
  readonly bytesPerSecond?: number
  readonly etaSeconds?: number
}

export interface TransferRateTracker {
  sample(downloaded: number, total: number | undefined, timestampMs: number): TransferRateSnapshot
}

export function createTransferRateTracker(initialBytes: number): TransferRateTracker {
  let sampleTimeMs: number | null = null
  let sampleBytes = initialBytes
  let bytesPerSecond: number | undefined
  let etaSeconds: number | undefined

  return {
    sample(downloaded: number, total: number | undefined, timestampMs: number): TransferRateSnapshot {
      if (sampleTimeMs === null) {
        sampleTimeMs = timestampMs
        sampleBytes = downloaded
      } else {
        const elapsedMs = timestampMs - sampleTimeMs
        if (elapsedMs >= SPEED_MIN_SAMPLE_MS) {
          const deltaBytes = Math.max(0, downloaded - sampleBytes)
          const instantBps = (deltaBytes * 1000) / elapsedMs
          bytesPerSecond = bytesPerSecond === undefined
            ? instantBps
            : bytesPerSecond * (1 - SPEED_SMOOTHING_ALPHA) + instantBps * SPEED_SMOOTHING_ALPHA
          sampleTimeMs = timestampMs
          sampleBytes = downloaded
          if (total !== undefined && total > downloaded && bytesPerSecond > 0) {
            etaSeconds = Math.ceil((total - downloaded) / bytesPerSecond)
          } else if (total !== undefined && downloaded >= total) {
            etaSeconds = 0
          } else {
            etaSeconds = undefined
          }
        }
      }
      return {
        ...(bytesPerSecond !== undefined ? { bytesPerSecond } : {}),
        ...(etaSeconds !== undefined ? { etaSeconds } : {}),
      }
    },
  }
}

export interface DownloadProgressInfo {
  readonly hasTotal: boolean
  readonly percent: number
  readonly indeterminate: boolean
}

export function computeDownloadProgress(
  downloaded: number,
  total: number | undefined,
  phase: UpdatePhase | undefined,
): DownloadProgressInfo {
  const hasTotal = total !== undefined && total > 0
  const percent = hasTotal
    ? Math.min(100, Math.max(0, Math.round((downloaded / total!) * 100)))
    : 0
  const indeterminate = !hasTotal || phase === "connecting" || phase === "verifying"
  return { hasTotal, percent, indeterminate }
}
