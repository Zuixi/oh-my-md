import { Facet, type EditorState } from "@codemirror/state"
import type { EditorView } from "@codemirror/view"
import { planImageEdit, type ImageEdit, type InspectedImageTarget } from "../format/imageEdit"
import { isLivePreview } from "../modes/livePreview"
import { sameSafeHtmlImgSize, type ImageAlign, type SafeHtmlImgSize } from "../semantic/imageLayout"
import { icon, type IconName } from "./icons"

const VIEWPORT_MARGIN_PX = 8
const IME_COMPOSING_KEYCODE = 229

export interface ImageMenuLabels {
  readonly ariaLabel: string
  readonly width25: string
  readonly width50: string
  readonly width75: string
  readonly width100: string
  readonly originalSize: string
  readonly alignLeft: string
  readonly alignCenter: string
  readonly alignRight: string
  readonly viewSource: string
}

export type ImageMenuLabelsInput = Partial<ImageMenuLabels> | (() => Partial<ImageMenuLabels>)

export const DEFAULT_IMAGE_MENU_LABELS: ImageMenuLabels = {
  ariaLabel: "Image actions",
  width25: "25%",
  width50: "50%",
  width75: "75%",
  width100: "100%",
  originalSize: "Original size",
  alignLeft: "Align left",
  alignCenter: "Align center",
  alignRight: "Align right",
  viewSource: "View source",
}

export const imageMenuLabels = Facet.define<ImageMenuLabels, ImageMenuLabels>({
  combine: values => values[values.length - 1] ?? DEFAULT_IMAGE_MENU_LABELS,
})

const WIDTH_PRESETS: readonly [string, keyof ImageMenuLabels, SafeHtmlImgSize | null][] = [
  ["width-25", "width25", { width: "25%" }],
  ["width-50", "width50", { width: "50%" }],
  ["width-75", "width75", { width: "75%" }],
  ["width-100", "width100", { width: "100%" }],
  ["size-original", "originalSize", null],
]

const ALIGN_PRESETS: readonly [string, ImageAlign, IconName, keyof ImageMenuLabels][] = [
  ["align-left", "left", "align-left", "alignLeft"],
  ["align-center", "center", "align-center", "alignCenter"],
  ["align-right", "right", "align-right", "alignRight"],
]

export function resolveImageMenuLabels(overrides?: ImageMenuLabelsInput): ImageMenuLabels {
  if (!overrides) return DEFAULT_IMAGE_MENU_LABELS
  if (typeof overrides !== "function") {
    return {
      ariaLabel: overrides.ariaLabel ?? DEFAULT_IMAGE_MENU_LABELS.ariaLabel,
      width25: overrides.width25 ?? DEFAULT_IMAGE_MENU_LABELS.width25,
      width50: overrides.width50 ?? DEFAULT_IMAGE_MENU_LABELS.width50,
      width75: overrides.width75 ?? DEFAULT_IMAGE_MENU_LABELS.width75,
      width100: overrides.width100 ?? DEFAULT_IMAGE_MENU_LABELS.width100,
      originalSize: overrides.originalSize ?? DEFAULT_IMAGE_MENU_LABELS.originalSize,
      alignLeft: overrides.alignLeft ?? DEFAULT_IMAGE_MENU_LABELS.alignLeft,
      alignCenter: overrides.alignCenter ?? DEFAULT_IMAGE_MENU_LABELS.alignCenter,
      alignRight: overrides.alignRight ?? DEFAULT_IMAGE_MENU_LABELS.alignRight,
      viewSource: overrides.viewSource ?? DEFAULT_IMAGE_MENU_LABELS.viewSource,
    }
  }
  return {
    get ariaLabel() { return overrides().ariaLabel ?? DEFAULT_IMAGE_MENU_LABELS.ariaLabel },
    get width25() { return overrides().width25 ?? DEFAULT_IMAGE_MENU_LABELS.width25 },
    get width50() { return overrides().width50 ?? DEFAULT_IMAGE_MENU_LABELS.width50 },
    get width75() { return overrides().width75 ?? DEFAULT_IMAGE_MENU_LABELS.width75 },
    get width100() { return overrides().width100 ?? DEFAULT_IMAGE_MENU_LABELS.width100 },
    get originalSize() { return overrides().originalSize ?? DEFAULT_IMAGE_MENU_LABELS.originalSize },
    get alignLeft() { return overrides().alignLeft ?? DEFAULT_IMAGE_MENU_LABELS.alignLeft },
    get alignCenter() { return overrides().alignCenter ?? DEFAULT_IMAGE_MENU_LABELS.alignCenter },
    get alignRight() { return overrides().alignRight ?? DEFAULT_IMAGE_MENU_LABELS.alignRight },
    get viewSource() { return overrides().viewSource ?? DEFAULT_IMAGE_MENU_LABELS.viewSource },
  }
}

export type DomEventBinding = readonly [
  EventTarget,
  string,
  EventListener,
  (boolean | AddEventListenerOptions)?,
]

export function bindDomEvents(bindings: readonly DomEventBinding[]): () => void {
  for (const [target, type, fn, opts] of bindings) target.addEventListener(type, fn, opts)
  return () => {
    for (const [target, type, fn, opts] of bindings) target.removeEventListener(type, fn, opts)
  }
}

export class ImageContextMenuController {
  private menuEl: HTMLDivElement | null = null
  private cleanupMenu: (() => void) | null = null

  constructor(private readonly view: EditorView) {}

  isOpen(): boolean {
    return this.menuEl !== null
  }

  open(target: InspectedImageTarget, clientX: number, clientY: number): void {
    this.close(false)
    const menu = this.buildMenuDom(target, this.view.state.facet(imageMenuLabels))
    this.menuEl = menu
    this.view.dom.appendChild(menu)
    placeMenu(menu, clientX, clientY)
    const onOutside = (e: Event) => {
      if (e.target instanceof Node && menu.contains(e.target)) return
      this.close(false)
    }
    const onDismiss = () => this.close(false)
    this.cleanupMenu = bindDomEvents([
      [window, "pointerdown", onOutside, true],
      [window, "mousedown", onOutside, true],
      [document, "focusin", onOutside, true],
      [window, "resize", onDismiss],
      [window, "blur", onDismiss],
      [this.view.scrollDOM, "scroll", onDismiss, { capture: true, passive: true }],
    ])
    enabledMenuItems(menu)[0]?.focus({ preventScroll: true })
  }

  close(restoreFocus: boolean): void {
    this.cleanupMenu?.()
    this.cleanupMenu = null
    this.menuEl?.remove()
    this.menuEl = null
    if (restoreFocus) this.view.focus()
  }

  private buildMenuDom(target: InspectedImageTarget, labels: ImageMenuLabels): HTMLDivElement {
    const menu = document.createElement("div")
    menu.className = "omd-image-menu"
    menu.setAttribute("role", "menu")
    menu.setAttribute("aria-label", labels.ariaLabel)
    menu.addEventListener("contextmenu", e => {
      e.preventDefault()
      e.stopPropagation()
    })
    menu.addEventListener("keydown", e => this.onMenuKeyDown(e, menu))

    for (const [act, key, size] of WIDTH_PRESETS) {
      const checked = target.canResize && sameSafeHtmlImgSize(target.currentSize, size)
      menu.appendChild(createMenuButton(act, labels[key], {
        role: "menuitemradio",
        checked,
        disabled: !target.canResize,
      }, () => {
        if (!target.canResize) return
        this.applyEdit(target.pos, { size })
      }))
    }
    appendMenuSeparator(menu)
    for (const [act, align, iconName, key] of ALIGN_PRESETS) {
      const checked = target.canAlign && target.explicitAlign === align
      menu.appendChild(createMenuButton(act, labels[key], {
        role: "menuitemcheckbox",
        iconName,
        checked,
        disabled: !target.canAlign,
      }, () => {
        if (!target.canAlign) return
        this.applyEdit(target.pos, { align: target.explicitAlign === align ? null : align })
      }))
    }
    appendMenuSeparator(menu)
    menu.appendChild(createMenuButton("view-source", labels.viewSource, {
      role: "menuitem",
      iconName: "code",
    }, () => {
      this.close(false)
      this.view.dispatch({
        selection: { anchor: Math.min(this.view.state.doc.length, target.pos + 1) },
        scrollIntoView: true,
      })
      this.view.focus()
    }))
    return menu
  }

  private applyEdit(pos: number, edit: ImageEdit): void {
    this.close(false)
    if (!isInteractiveLive(this.view.state)) return
    const spec = planImageEdit(this.view.state, pos, edit)
    if (spec) this.view.dispatch(spec)
    this.view.focus()
  }

  private onMenuKeyDown(event: KeyboardEvent, menu: HTMLElement): void {
    if (event.isComposing || event.keyCode === IME_COMPOSING_KEYCODE) return
    if (event.ctrlKey || event.metaKey || event.altKey) {
      if (event.key !== "Control" && event.key !== "Meta" && event.key !== "Alt") this.close(false)
      return
    }
    if (event.key === "Escape") {
      event.preventDefault()
      event.stopPropagation()
      this.close(true)
      return
    }
    if (event.key === "Enter" || event.key === " ") {
      const active = document.activeElement
      if (active instanceof HTMLButtonElement && menu.contains(active) && !active.disabled) {
        event.preventDefault()
        event.stopPropagation()
        active.click()
      }
      return
    }
    const items = enabledMenuItems(menu)
    if (items.length === 0) return
    if (
      event.key !== "Home"
      && event.key !== "End"
      && event.key !== "ArrowDown"
      && event.key !== "ArrowUp"
      && event.key !== "Tab"
    ) {
      return
    }
    event.preventDefault()
    event.stopPropagation()
    if (event.key === "Home" || event.key === "End") {
      items[event.key === "Home" ? 0 : items.length - 1]?.focus()
      return
    }
    const current = items.findIndex(item => item === document.activeElement)
    const step = event.key === "ArrowUp" || (event.key === "Tab" && event.shiftKey) ? -1 : 1
    const next = current < 0 ? (step > 0 ? 0 : items.length - 1) : (current + step + items.length) % items.length
    items[next]?.focus()
  }
}

function isInteractiveLive(state: EditorState): boolean {
  return (state.field(isLivePreview, false) ?? false) && !state.readOnly
}

function placeMenu(menu: HTMLDivElement, clientX: number, clientY: number): void {
  menu.style.left = `${clientX}px`
  menu.style.top = `${clientY}px`
  const rect = menu.getBoundingClientRect()
  if (rect.width <= 0 && rect.height <= 0) return
  const maxLeft = Math.max(VIEWPORT_MARGIN_PX, window.innerWidth - rect.width - VIEWPORT_MARGIN_PX)
  const maxTop = Math.max(VIEWPORT_MARGIN_PX, window.innerHeight - rect.height - VIEWPORT_MARGIN_PX)
  menu.style.left = `${Math.max(VIEWPORT_MARGIN_PX, Math.min(clientX, maxLeft))}px`
  menu.style.top = `${Math.max(VIEWPORT_MARGIN_PX, Math.min(clientY, maxTop))}px`
}

function createMenuButton(
  act: string,
  label: string,
  options: {
    readonly role: "menuitem" | "menuitemradio" | "menuitemcheckbox"
    readonly iconName?: IconName
    readonly checked?: boolean
    readonly disabled?: boolean
  },
  onClick: () => void,
): HTMLButtonElement {
  const btn = document.createElement("button")
  btn.type = "button"
  btn.className = options.checked ? "omd-image-menu-item is-checked" : "omd-image-menu-item"
  btn.dataset.act = act
  btn.setAttribute("role", options.role)
  if (options.role !== "menuitem") btn.setAttribute("aria-checked", options.checked ? "true" : "false")
  if (options.disabled) {
    btn.disabled = true
    btn.setAttribute("aria-disabled", "true")
  }
  if (options.iconName) btn.appendChild(icon(options.iconName))
  const text = document.createElement("span")
  text.className = "omd-image-menu-label"
  text.textContent = label
  btn.appendChild(text)
  if (options.checked) {
    const check = document.createElement("span")
    check.className = "omd-image-menu-check"
    check.setAttribute("aria-hidden", "true")
    check.appendChild(icon("check"))
    btn.appendChild(check)
  }
  btn.addEventListener("mousedown", event => event.preventDefault())
  btn.addEventListener("click", event => {
    event.preventDefault()
    event.stopPropagation()
    onClick()
  })
  return btn
}

function appendMenuSeparator(menu: HTMLElement): void {
  const sep = document.createElement("div")
  sep.className = "omd-image-menu-sep"
  sep.setAttribute("role", "separator")
  menu.appendChild(sep)
}

function enabledMenuItems(menu: HTMLElement): HTMLButtonElement[] {
  return Array.from(menu.querySelectorAll<HTMLButtonElement>('[role^="menuitem"]:not(:disabled)'))
}
