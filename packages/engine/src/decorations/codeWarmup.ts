import { ViewPlugin, type EditorView, type ViewUpdate } from "@codemirror/view"
import { liveBuildChunk, livePreviewField } from "./build"
import type { DecoSpec } from "./types"
import { isShikiWarm, warmupShiki } from "../shiki/service"

function hasCodeSpecInRange(specs: readonly DecoSpec[], from: number, to: number): boolean {
  let lo = 0
  let hi = specs.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (specs[mid].to < from) lo = mid + 1
    else hi = mid
  }
  for (let i = lo; i < specs.length && specs[i].from <= to; i++) {
    if (specs[i].tag === "widget:block:code") return true
  }
  return false
}

/**
 * Lightweight Live Preview plugin that idle-warms the lazy Shiki highlighter
 * as soon as a connected view builds any `widget:block:code` spec (including
 * off-screen blocks discovered during progressive chunk building or in-place
 * fence replacements), while keeping plain-text typing O(1).
 */
export function createCodeWarmupPlugin(
  onWarmup: () => void = () => warmupShiki(),
) {
  return ViewPlugin.fromClass(class {
    private lastBlockSpecs: readonly DecoSpec[] | null = null
    private lastBlockCount = -1
    private requested = false

    constructor(private readonly view: EditorView) {
      this.checkFull()
    }

    update(update: ViewUpdate): void {
      if (this.requested || isShikiWarm() || !this.view.dom?.isConnected) {
        return
      }
      const live = this.view.state.field(livePreviewField, false)
      if (!live || live.blockSpecs === this.lastBlockSpecs) return
      const prevCount = this.lastBlockCount
      this.lastBlockSpecs = live.blockSpecs
      this.lastBlockCount = live.blockSpecs.length

      const structural = update.transactions.some(tr =>
        tr.reconfigured || tr.effects.some(effect => effect.is(liveBuildChunk)),
      )
      if (structural || live.blockSpecs.length !== prevCount) {
        if (live.blockSpecs.some(spec => spec.tag === "widget:block:code")) {
          this.requested = true
          onWarmup()
        }
        return
      }

      // Same block count after a doc edit: check only blocks overlapping the edited
      // span in O(log B) so replacing e.g. ```mermaid with ```js still warms up
      // while plain paragraph edits never scan the whole document.
      if (update.docChanged) {
        let found = false
        update.changes.iterChangedRanges((_fromA, _toA, fromB, toB) => {
          if (!found && hasCodeSpecInRange(live.blockSpecs, fromB, toB)) {
            found = true
          }
        })
        if (found) {
          this.requested = true
          onWarmup()
        }
      }
    }

    private checkFull(): void {
      if (this.requested || isShikiWarm() || !this.view.dom?.isConnected) {
        return
      }
      const live = this.view.state.field(livePreviewField, false)
      if (!live) return
      this.lastBlockSpecs = live.blockSpecs
      this.lastBlockCount = live.blockSpecs.length
      if (live.blockSpecs.some(spec => spec.tag === "widget:block:code")) {
        this.requested = true
        onWarmup()
      }
    }
  })
}

export const codeWarmupPlugin = createCodeWarmupPlugin()
