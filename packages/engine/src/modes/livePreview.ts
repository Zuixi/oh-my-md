import { Compartment, StateEffect, StateField, type EditorState, type TransactionSpec } from "@codemirror/state"
import { keymap, type Command } from "@codemirror/view"
import { livePreviewField } from "../decorations/build"
import { codeEditingField } from "../decorations/codeReveal"
import { liveBuildDriver } from "../decorations/buildDriver"
import { blockSelectionOverlay } from "../decorations/blockSelectionOverlay"
import { blockWidgetSelectionExtension } from "../decorations/blockSelectionLayer"
import { blockMotionKeymap } from "../navigation/blockEntry"
import { orderedRenumber } from "../lists/ordered"
import { mermaidWarmupPlugin } from "../decorations/mermaidWarmup"
import { codeWarmupPlugin } from "../decorations/codeWarmup"

export function livePreviewExt() {
  // decorations via StateField；block widgets 只能走 field。
  // liveBuildDriver 以 idle 分片消耗 LiveDeco.pending（不产出 decoration），
  // orderedRenumber 编号写回源码走 ViewPlugin，不产出 block decoration。
  // blockSelectionOverlay 只切 DOM 类（选区完整包含时给块加选中覆盖），不产 decoration。
  // blockWidgetSelectionExtension 绘制块内局部选区并支持跨块指针映射（Source 模式不挂载）。
  // blockMotionKeymap：↑/↓ 逐行进入相邻渲染块（Source 模式不挂载，走默认移动）。
  return [
    codeEditingField,
    livePreviewField,
    liveBuildDriver,
    blockSelectionOverlay,
    blockWidgetSelectionExtension,
    blockMotionKeymap,
    orderedRenumber,
    mermaidWarmupPlugin,
    codeWarmupPlugin,
  ]
}

export const livePreviewCompartment = new Compartment()

export const isLivePreview = StateField.define<boolean>({
  create: () => true,
  update: (v, tr) => tr.effects.reduce((v, e) => (e.is(toggleLivePreview) ? e.value : v), v),
})

export const toggleLivePreview = StateEffect.define<boolean>()

// Pure: compute the transaction to force an explicit mode. No EditorView needed → testable headless.
export function setLivePreview(on: boolean): TransactionSpec {
  return {
    effects: [
      toggleLivePreview.of(on),
      livePreviewCompartment.reconfigure(on ? livePreviewExt() : []),
    ],
  }
}

// Pure: compute the transaction to flip the mode. No EditorView needed → testable headless.
// NOTE: packet used isLivePreview.get(state), but @codemirror/state 6.7.1 exposes the value
// via state.field(isLivePreview). Same intent, correct API.
export function applyToggle(state: EditorState): TransactionSpec {
  return setLivePreview(!state.field(isLivePreview))
}

export interface ToggleKeyBinding {
  id: string
  key: string
  display: string
  run: Command
}

export const toggleKeyBindings: readonly ToggleKeyBinding[] = [
  { id: "source", key: "Mod-e", display: "⌘E", run: v => {
    v.dispatch(applyToggle(v.state))
    return true
  } },
]

export const toggleKeymap = keymap.of(toggleKeyBindings.map(({ key, run }) => ({ key, run })))

export const toggleShortcutLabels: Readonly<Record<string, string>> = Object.fromEntries(
  toggleKeyBindings.map(binding => [binding.id, binding.display]),
)

/** id → normalized CodeMirror key ("Mod-e"); hosts format per platform (spec D7). */
export const toggleShortcutBindings: Readonly<Record<string, string>> = Object.fromEntries(
  toggleKeyBindings.map(binding => [binding.id, binding.key]),
)