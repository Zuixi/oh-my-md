import {
  awaitWithAbort as sharedAwaitWithAbort,
  createAbortError as createSharedAbortError,
  createRenderScheduler,
  isAbortError,
  type JobExecutionMetrics,
  type RenderPriority,
  type RenderScheduler,
  type ScheduledRenderJob,
  type ScheduledWaiter,
} from "../shared/renderScheduler"

export type MermaidRenderPriority = RenderPriority
export type { JobExecutionMetrics, ScheduledRenderJob, ScheduledWaiter }
export type MermaidScheduler<TKeyData, TResult> = RenderScheduler<TKeyData, TResult>

const MERMAID_ABORT_MESSAGE = "Mermaid render aborted"

export function createAbortError(): Error {
  return createSharedAbortError(MERMAID_ABORT_MESSAGE)
}

export function isMermaidAbortError(error: unknown): boolean {
  return isAbortError(error)
}

export function awaitWithAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  return sharedAwaitWithAbort(promise, signal, MERMAID_ABORT_MESSAGE)
}

export function createMermaidScheduler<TKeyData, TResult>(
  execute: (job: ScheduledRenderJob<TKeyData, TResult>) => Promise<JobExecutionMetrics>,
): MermaidScheduler<TKeyData, TResult> {
  return createRenderScheduler(execute, { abortMessage: MERMAID_ABORT_MESSAGE })
}
