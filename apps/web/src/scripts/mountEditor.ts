import "../styles/editor-preview.css"
import { EditorState } from "@codemirror/state"
import { EditorView, dropCursor, highlightActiveLine, keymap } from "@codemirror/view"
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands"
import {
  applyToggle,
  documentStats,
  editorExtensions,
  exportHtml,
  isLivePreview,
  setLivePreview,
} from "@omd/engine"

export interface EditorStats {
  words: number
  chars: number
  lines: number
  bytes: number
}

export interface MountedEditor {
  view: EditorView
  getDoc: () => string
  setDoc: (doc: string) => void
  isLive: () => boolean
  toggleMode: () => boolean
  setMode: (live: boolean) => void
  toHtml: () => string
  focus: () => void
  destroy: () => void
}

export interface MountEditorOptions {
  container: HTMLElement
  doc: string
  defaultLivePreview?: boolean
  ariaLabel?: string
  onChange?: (doc: string, stats: EditorStats, isInitial: boolean) => void
  onModeChange?: (live: boolean) => void
}

const textEncoder = new TextEncoder()

function computeStats(text: string): EditorStats {
  const s = documentStats(text)
  return {
    words: s.words,
    chars: s.chars,
    lines: text === "" ? 0 : text.split("\n").length,
    bytes: textEncoder.encode(text).byteLength,
  }
}

export function mountOmdEditor(options: MountEditorOptions): MountedEditor {
  const { container, doc, defaultLivePreview = true, ariaLabel, onChange, onModeChange } = options
  container.classList.add("editor-host")
  container.dataset.mode = defaultLivePreview ? "live" : "source"

  const state = EditorState.create({
    doc,
    extensions: [
      EditorView.lineWrapping,
      EditorView.contentAttributes.of({ "aria-label": ariaLabel ?? "Markdown editor" }),
      history(),
      dropCursor(),
      highlightActiveLine(),
      keymap.of([...defaultKeymap, ...historyKeymap]),
      ...editorExtensions({ defaultLivePreview }),
      EditorView.updateListener.of((update) => {
        if (update.docChanged) {
          const text = update.state.doc.toString()
          onChange?.(text, computeStats(text), false)
        }
        const prevLive = update.startState.field(isLivePreview)
        const nextLive = update.state.field(isLivePreview)
        if (prevLive !== nextLive) {
          container.dataset.mode = nextLive ? "live" : "source"
          onModeChange?.(nextLive)
        }
      }),
    ],
  })

  const view = new EditorView({ state, parent: container })
  onChange?.(doc, computeStats(doc), true)
  onModeChange?.(defaultLivePreview)

  return {
    view,
    getDoc: () => view.state.doc.toString(),
    setDoc: (nextDoc: string) => {
      const current = view.state.doc.toString()
      if (current === nextDoc) return
      view.dispatch({
        changes: { from: 0, to: current.length, insert: nextDoc },
        selection: { anchor: 0 },
      })
      view.scrollDOM.scrollTop = 0
    },
    isLive: () => view.state.field(isLivePreview),
    toggleMode: () => {
      view.dispatch(applyToggle(view.state))
      const live = view.state.field(isLivePreview)
      container.dataset.mode = live ? "live" : "source"
      return live
    },
    setMode: (live: boolean) => {
      if (view.state.field(isLivePreview) === live) return
      view.dispatch(setLivePreview(live))
      container.dataset.mode = live ? "live" : "source"
    },
    toHtml: () => exportHtml(view.state),
    focus: () => view.focus(),
    destroy: () => view.destroy(),
  }
}
