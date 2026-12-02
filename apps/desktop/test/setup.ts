import { afterEach, vi } from "vitest"
import { cleanup } from "@testing-library/react"
import { getGlobalLogger, setGlobalLogger, type Logger } from "../src/logger"

afterEach(() => cleanup())

class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}

globalThis.ResizeObserver = ResizeObserverStub

// happy-dom@16.0.0 stores each MutationObserverListener callback inside an
// unreferenced `new WeakRef((record) => this.report(record))`, so a V8 GC pass
// silently kills live MutationObservers. Pin dereferenced callbacks until `disconnect()`.
if (typeof MutationObserver !== "undefined") {
  const pinnedObserverCallbacks = new WeakMap<MutationObserver, Set<unknown>>()
  const origObserve = MutationObserver.prototype.observe
  const origDisconnect = MutationObserver.prototype.disconnect

  MutationObserver.prototype.observe = function (target: Node, options?: MutationObserverInit) {
    origObserve.call(this, target, options)
    const record = target as unknown as Record<symbol, unknown>
    for (const sym of Object.getOwnPropertySymbols(target)) {
      if (sym.description !== "mutationListeners") continue
      const list = record[sym]
      if (!Array.isArray(list) || list.length === 0) break
      const latest = list[list.length - 1] as { callback?: unknown } | undefined
      const cb = latest?.callback
      if (typeof cb === "object" && cb !== null && "deref" in cb && typeof cb.deref === "function") {
        const fn: unknown = (cb as { deref: () => unknown }).deref()
        if (fn) {
          let set = pinnedObserverCallbacks.get(this)
          if (!set) {
            set = new Set()
            pinnedObserverCallbacks.set(this, set)
          }
          set.add(fn)
        }
      }
      break
    }
  }

  MutationObserver.prototype.disconnect = function () {
    pinnedObserverCallbacks.delete(this)
    origDisconnect.call(this)
  }
}

// Node 25 exposes an experimental file-backed globalThis.localStorage that
// warns on access without --localstorage-file, and the happy-dom environment
// wires window.localStorage to that same Node object. Tests need a real web
// Storage, so install an in-memory one on both globals.
const memoryStorage = (): Storage => {
  const store = new Map<string, string>()
  return {
    get length() { return store.size },
    clear() { store.clear() },
    getItem(key) { return store.has(key) ? store.get(key)! : null },
    key(index) { return [...store.keys()][index] ?? null },
    removeItem(key) { store.delete(key) },
    setItem(key, value) { store.set(key, String(value)) },
  } as Storage
}
const storage = memoryStorage()
Object.defineProperty(globalThis, "localStorage", { value: storage, configurable: true })
Object.defineProperty(window, "localStorage", { value: storage, configurable: true })

/**
 * Installs a global logger whose five level methods are spies, and restores the
 * previously installed logger after the current test.
 *
 * The real facade delivers in batches on a timer, so `console.*` is no longer a
 * synchronous proxy for "was this logged" — a test that asserts on logging must
 * observe the facade call itself. Call this inside the test that needs it.
 */
export function useSpyLogger(): Logger {
  const previous = getGlobalLogger()
  const spy: Logger = {
    error: vi.fn(),
    warn: vi.fn(),
    info: vi.fn(),
    debug: vi.fn(),
    trace: vi.fn(),
    flush: vi.fn(async () => {}),
  }
  setGlobalLogger(spy)
  afterEach(() => setGlobalLogger(previous))
  return spy
}
