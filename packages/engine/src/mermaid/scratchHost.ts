const SCRATCH_HOST_ATTR = "data-omd-mermaid-scratch"
const SCRATCH_HOST_STYLE =
  "position:fixed;left:0;top:0;width:100vw;z-index:-1;opacity:0;visibility:hidden;pointer-events:none;contain:layout style;overflow:hidden;word-break:normal;overflow-wrap:normal;font-family:var(--omd-font-family,inherit);font-size:var(--omd-font-size,inherit);line-height:var(--omd-line-height,inherit);"

let scratchHost: HTMLDivElement | null = null

export function acquireMermaidScratchHost(): HTMLDivElement | undefined {
  if (typeof document === "undefined" || !document.body) return undefined
  if (!scratchHost || !scratchHost.isConnected) {
    scratchHost = document.createElement("div")
    scratchHost.setAttribute(SCRATCH_HOST_ATTR, "true")
    scratchHost.setAttribute("aria-hidden", "true")
    scratchHost.inert = true
    scratchHost.style.cssText = SCRATCH_HOST_STYLE
    document.body.appendChild(scratchHost)
  }
  scratchHost.replaceChildren()
  return scratchHost
}

export function cleanupMermaidScratchContainer(id: string): void {
  if (scratchHost) scratchHost.replaceChildren()
  if (typeof document === "undefined") return
  const stray = document.getElementById(`d${id}`)
  if (stray && stray.parentElement === document.body) {
    stray.remove()
  }
}
