import { useCallback, useEffect, useState } from "react"
import type { MediaInspectTarget } from "@omd/engine"

/**
 * Bind lightbox state to the active tab/document identity so switching tabs,
 * closing a tab, or reloading a document automatically dismisses any stale
 * inspection overlay and its `editSource` closure.
 */
export function useMediaLightbox(activeTabId: number, activeDocumentId: number) {
  const [target, setTarget] = useState<MediaInspectTarget | null>(null)
  useEffect(() => { setTarget(null) }, [activeTabId, activeDocumentId])
  const close = useCallback(() => setTarget(null), [])
  return { target, open: setTarget, close }
}
