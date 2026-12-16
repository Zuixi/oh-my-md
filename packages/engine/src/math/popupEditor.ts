import { Compartment, EditorState, Prec, type Extension } from "@codemirror/state"
import { EditorView, keymap, type ViewUpdate } from "@codemirror/view"
import { HighlightStyle, syntaxHighlighting } from "@codemirror/language"
import { tags } from "@lezer/highlight"
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands"

const POPUP_TAB_SPACES = "  "

const LATEX_HIGHLIGHT = HighlightStyle.define([
  { tag: [tags.tagName, tags.keyword], color: "var(--omd-syn-keyword)" },
  { tag: tags.comment, color: "var(--omd-syn-comment)", fontStyle: "italic" },
  { tag: tags.bracket, color: "var(--omd-syn-punctuation)" },
  { tag: tags.string, color: "var(--omd-syn-string)" },
  { tag: tags.atom, color: "var(--omd-syn-number)" },
])

const POPUP_STOP_EVENTS = [
  "mousedown",
  "mouseup",
  "click",
  "dblclick",
  "contextmenu",
  "keydown",
  "keyup",
  "keypress",
  "input",
  "beforeinput",
  "paste",
  "copy",
  "cut",
  "drop",
  "compositionstart",
  "compositionupdate",
  "compositionend",
] as const

let stexExtension: Extension | null = null
let stexLoadPromise: Promise<Extension> | null = null

/** Single-flight lazy loader for the popup LaTeX StreamLanguage extension. */
export function loadStexLanguage(): Promise<Extension> {
  if (stexExtension) return Promise.resolve(stexExtension)
  stexLoadPromise ??= Promise.all([
    import("@codemirror/language"),
    import("@codemirror/legacy-modes/mode/stex"),
  ]).then(
    ([{ StreamLanguage }, { stex }]) => {
      stexExtension = StreamLanguage.define(stex)
      return stexExtension
    },
    err => {
      stexLoadPromise = null
      throw err
    },
  )
  return stexLoadPromise
}

/**
 * Loads `stex` lazily and reconfigures `compartment` on `inner` once resolved,
 * skipping if closed and deferring across active IME composition so dispatching
 * never aborts in-flight composition.
 */
export function attachStexWhenReady(
  inner: EditorView,
  compartment: Compartment,
  popup: HTMLElement,
  isClosed: () => boolean,
  isComposing: () => boolean,
): void {
  loadStexLanguage()
    .then(ext => {
      if (isClosed()) return
      if (isComposing() || inner.composing) {
        popup.addEventListener("compositionend", () => {
          queueMicrotask(() => {
            if (!isClosed() && !isComposing() && !inner.composing) {
              inner.dispatch({ effects: compartment.reconfigure(ext) })
            }
          })
        }, { once: true })
        return
      }
      inner.dispatch({ effects: compartment.reconfigure(ext) })
    })
    .catch(() => { /* Keep plain-text popup editing if language chunk fails */ })
}

/** Base extensions mounted synchronously in the math popup before `stex` resolves. */
export function createLatexPopupExtensions(close: () => void, refocusOuter: () => void): Extension[] {
  return [
    syntaxHighlighting(LATEX_HIGHLIGHT, { fallback: true }),
    EditorView.lineWrapping,
    history(),
    keymap.of([...defaultKeymap, ...historyKeymap]),
    Prec.highest(keymap.of([
      {
        key: "Escape",
        run: () => { close(); refocusOuter(); return true },
      },
      {
        key: "Mod-Enter",
        run: () => { close(); refocusOuter(); return true },
      },
      {
        key: "Shift-Enter",
        run: () => { close(); refocusOuter(); return true },
      },
      {
        key: "Tab",
        run: v => { v.dispatch(v.state.replaceSelection(POPUP_TAB_SPACES)); return true },
      },
    ])),
  ]
}

export interface MathPopupEditorOptions {
  readonly parent: HTMLElement
  readonly popup: HTMLElement
  readonly initialTex: string
  readonly onClose: () => void
  readonly onRefocusOuter: () => void
  readonly onUpdate: (update: ViewUpdate) => void
  readonly isClosed: () => boolean
  readonly isComposing: () => boolean
}

/**
 * Mounts the inner CodeMirror 6 LaTeX popup editor synchronously and attaches
 * `stex` syntax highlighting lazily via a dedicated `Compartment`.
 */
export function createMathPopupEditor(options: MathPopupEditorOptions): EditorView {
  const stexCompartment = new Compartment()
  const inner = new EditorView({
    parent: options.parent,
    state: EditorState.create({
      doc: options.initialTex,
      extensions: [
        stexCompartment.of([]),
        createLatexPopupExtensions(options.onClose, options.onRefocusOuter),
        EditorView.updateListener.of(options.onUpdate),
      ],
    }),
  })
  attachStexWhenReady(inner, stexCompartment, options.popup, options.isClosed, options.isComposing)
  return inner
}

export function isolatePopupEvents(popup: HTMLElement): void {
  const stop = (e: Event) => { e.stopPropagation() }
  for (const type of POPUP_STOP_EVENTS) {
    popup.addEventListener(type, stop)
  }
}

/**
 * Maps a click coordinate inside the rendered math preview to a TeX offset.
 * Falls back to `tex.length` when layout geometry is unavailable (`rect.width <= 0`)
 * so users can immediately append or backspace.
 */
export function clickRatioOffset(
  tex: string,
  container: Element | null,
  event?: MouseEvent,
): number {
  if (!event || !container) return tex.length
  const inner = container.querySelector(".katex-html, .katex")
  const innerRect = inner?.getBoundingClientRect()
  const rect = innerRect && innerRect.width > 0 ? innerRect : container.getBoundingClientRect()
  if (rect.width <= 0) return tex.length
  const rx = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width))
  const lines = tex.split("\n")
  if (lines.length <= 1 || rect.height <= 0) {
    return Math.round(rx * tex.length)
  }
  const ry = Math.min(0.999, Math.max(0, (event.clientY - rect.top) / rect.height))
  const lineIdx = Math.min(lines.length - 1, Math.floor(ry * lines.length))
  let offset = 0
  for (let i = 0; i < lineIdx; i++) offset += lines[i].length + 1
  return offset + Math.round(rx * lines[lineIdx].length)
}
