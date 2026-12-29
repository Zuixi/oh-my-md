export type IconName =
  | "code"
  | "pencil"
  | "copy"
  | "check"
  | "maximize-2"
  | "triangle-alert"
  | "trash-2"
  | "row-insert-top"
  | "row-insert-bottom"
  | "column-insert-left"
  | "column-insert-right"
  | "row-remove"
  | "column-remove"
  | "align-left"
  | "align-center"
  | "align-right"
  | "eraser"
  | "eye"

const LUCIDE: Partial<Record<IconName, string>> = {
  "code": '<path d="m16 18 6-6-6-6"/><path d="m8 6-6 6 6 6"/>',
  "pencil":
    '<path d="M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z"/>'
    + '<path d="m15 5 4 4"/>',
  "copy":
    '<rect width="14" height="14" x="8" y="8" rx="2" ry="2"/>'
    + '<path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/>',
  "check": '<path d="M20 6 9 17l-5-5"/>',
  "maximize-2":
    '<path d="M15 3h6v6"/><path d="m21 3-7 7"/>'
    + '<path d="m3 21 7-7"/><path d="M9 21H3v-6"/>',
  "triangle-alert":
    '<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"/>'
    + '<path d="M12 9v4"/><path d="M12 17h.01"/>',
  "align-left":
    '<path d="M21 17H3"/><path d="M15 12H3"/><path d="M17 7H3"/>',
  "align-center":
    '<path d="M21 17H3"/><path d="M17 12H7"/><path d="M19 7H5"/>',
  "align-right":
    '<path d="M21 17H3"/><path d="M9 12h6"/><path d="M21 7H7"/>',
  "trash-2":
    '<path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/>'
    + '<path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/>'
    + '<path d="M10 11v6"/><path d="M14 11v6"/>',
  "eraser":
    '<path d="m7 21-4.3-4.3c-1-1-1-2.5 0-3.4l9.6-9.6c1-1 2.5-1 3.4 0l5.6 5.6c1 1 1 2.5 0 3.4L13 21"/>'
    + '<path d="M22 21H7"/><path d="m5 11 9 9"/>',
  "eye":
    '<path d="M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0"/>'
    + '<circle cx="12" cy="12" r="3"/>',
}

const TABLER: Partial<Record<IconName, string>> = {
  "row-insert-top":
    '<path stroke="none" d="M0 0h24v24H0z" fill="none"/>'
    + '<path d="M4 18v-4a1 1 0 0 1 1 -1h14a1 1 0 0 1 1 1v4a1 1 0 0 1 -1 1h-14a1 1 0 0 1 -1 -1"/>'
    + '<path d="M12 9v-4"/><path d="M10 7l4 0"/>',
  "row-insert-bottom":
    '<path stroke="none" d="M0 0h24v24H0z" fill="none"/>'
    + '<path d="M20 6v4a1 1 0 0 1 -1 1h-14a1 1 0 0 1 -1 -1v-4a1 1 0 0 1 1 -1h14a1 1 0 0 1 1 1"/>'
    + '<path d="M12 15l0 4"/><path d="M14 17l-4 0"/>',
  "column-insert-left":
    '<path stroke="none" d="M0 0h24v24H0z" fill="none"/>'
    + '<path d="M14 4h4a1 1 0 0 1 1 1v14a1 1 0 0 1 -1 1h-4a1 1 0 0 1 -1 -1v-14a1 1 0 0 1 1 -1"/>'
    + '<path d="M5 12l4 0"/><path d="M7 10l0 4"/>',
  "column-insert-right":
    '<path stroke="none" d="M0 0h24v24H0z" fill="none"/>'
    + '<path d="M6 4h4a1 1 0 0 1 1 1v14a1 1 0 0 1 -1 1h-4a1 1 0 0 1 -1 -1v-14a1 1 0 0 1 1 -1"/>'
    + '<path d="M15 12l4 0"/><path d="M17 10l0 4"/>',
  "row-remove":
    '<path stroke="none" d="M0 0h24v24H0z" fill="none"/>'
    + '<path d="M20 6v4a1 1 0 0 1 -1 1h-14a1 1 0 0 1 -1 -1v-4a1 1 0 0 1 1 -1h14a1 1 0 0 1 1 1"/>'
    + '<path d="M10 16l4 4"/><path d="M10 20l4 -4"/>',
  "column-remove":
    '<path stroke="none" d="M0 0h24v24H0z" fill="none"/>'
    + '<path d="M6 4h4a1 1 0 0 1 1 1v14a1 1 0 0 1 -1 1h-4a1 1 0 0 1 -1 -1v-14a1 1 0 0 1 1 -1"/>'
    + '<path d="M16 10l4 4"/><path d="M16 14l4 -4"/>',
}

const ICONS = { ...LUCIDE, ...TABLER } as Record<IconName, string>

export const ICON_NAMES = Object.keys(ICONS) as IconName[]

const TEMPLATE_CACHE = new Map<IconName, SVGSVGElement>()

function buildIconTemplate(name: IconName): SVGSVGElement {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg")
  svg.classList.add("omd-icon")
  svg.setAttribute("viewBox", "0 0 24 24")
  svg.setAttribute("width", "1em")
  svg.setAttribute("height", "1em")
  svg.setAttribute("fill", "none")
  svg.setAttribute("stroke", "currentColor")
  svg.setAttribute("stroke-width", "2")
  svg.setAttribute("stroke-linecap", "round")
  svg.setAttribute("stroke-linejoin", "round")
  svg.setAttribute("aria-hidden", "true")
  svg.innerHTML = ICONS[name]
  return svg
}

export function icon(name: IconName): SVGSVGElement {
  let template = TEMPLATE_CACHE.get(name)
  if (!template || template.ownerDocument !== document) {
    template = buildIconTemplate(name)
    TEMPLATE_CACHE.set(name, template)
  }
  return template.cloneNode(true) as SVGSVGElement
}
