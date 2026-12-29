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
import { hideTableSource } from "../tables/sourceReveal"

export function livePreviewExt() {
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

export function setLivePreview(on: boolean): TransactionSpec {
  return {
    effects: [
      toggleLivePreview.of(on),
      hideTableSource.of(null),
      livePreviewCompartment.reconfigure(on ? livePreviewExt() : []),
    ],
  }
}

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

export const toggleShortcutBindings: Readonly<Record<string, string>> = Object.fromEntries(
  toggleKeyBindings.map(binding => [binding.id, binding.key]),
)
