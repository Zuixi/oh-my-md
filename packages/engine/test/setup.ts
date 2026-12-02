// happy-dom does not implement document.compatMode (it is undefined), while a
// standards-mode browser reports "CSS1Compat". KaTeX reads it at module load
// and refuses to render without a warning otherwise, so pin the real value.
Object.defineProperty(document, "compatMode", {
  value: "CSS1Compat",
  configurable: true,
})

// Per the W3C Selection API spec, `selectionchange` is queued as a task
// rather than fired synchronously inside Selection.collapse()/addRange().
// happy-dom dispatches it synchronously, which re-enters CodeMirror 6's
// DOMObserver.onSelectionChange -> EditorView.update([]) before updateSelection
// calls observer.setSelectionRange(). Deferring via setTimeout(0) matches
// browser task ordering without starving the event loop.
const origDispatchEvent = document.dispatchEvent.bind(document)
let selectionChangeTimer: ReturnType<typeof setTimeout> | null = null
document.dispatchEvent = (event: Event): boolean => {
  if (event.type === "selectionchange") {
    if (selectionChangeTimer === null) {
      selectionChangeTimer = setTimeout(() => {
        selectionChangeTimer = null
        origDispatchEvent(event)
      }, 0)
    }
    return true
  }
  return origDispatchEvent(event)
}

// happy-dom@16.0.0 stores each MutationObserverListener callback inside an
// unreferenced `new WeakRef((record) => this.report(record))`, so a V8 GC pass
// (such as Shiki WASM initialization) silently kills live MutationObservers.
// Pin the dereferenced callback to the observer instance until `disconnect()`
// so live observers survive GC as required by the DOM spec.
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
