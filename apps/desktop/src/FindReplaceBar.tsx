import { useEffect, useRef, type KeyboardEvent } from "react"
import { useT } from "./i18n"

export function FindReplaceBar(props: {
  open: boolean
  query: string
  replacement: string
  caseSensitive: boolean
  regex: boolean
  wholeWord: boolean
  patternError: string | null
  workerError?: string | null
  replaceOpen: boolean
  readOnly?: boolean
  /** null = count unavailable (legacy fallback placeholder when statusText is omitted). */
  matchCount: number | null
  activeIndex: number
  /** Preformatted status text from FindBarHost (exact N of M, counting, total, or capped). */
  statusText?: string
  onQuery: (query: string) => void
  onReplacement: (value: string) => void
  onCaseSensitive: (value: boolean) => void
  onRegex: (value: boolean) => void
  onWholeWord: (value: boolean) => void
  onNext: () => void
  onPrev: () => void
  onReplace: () => void
  onReplaceAll: () => void
  onClose: () => void
}) {
  const t = useT()
  const queryRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (props.open) queryRef.current?.focus()
  }, [props.open, props.replaceOpen])

  if (!props.open) return null

  const status = props.statusText ?? (
    props.matchCount === null
      ? t("find.status.unavailable")
      : props.matchCount === 0
        ? t("find.status.zero")
        : t("find.status.count", { active: props.activeIndex + 1, total: props.matchCount })
  )

  function onBarKeyDown(event: KeyboardEvent) {
    // Ignore Enter/Escape while IME composition is active (including WebKit/Windows keyCode 229).
    if (event.nativeEvent.isComposing || event.keyCode === 229) return
    if (event.key === "Escape") {
      event.preventDefault()
      event.stopPropagation()
      props.onClose()
      return
    }
    if (event.key === "Enter") {
      event.preventDefault()
      event.stopPropagation()
      if (event.shiftKey) props.onPrev()
      else props.onNext()
      return
    }
    if ((event.key === "g" || event.key === "G") && (event.metaKey || event.ctrlKey)) {
      event.preventDefault()
      event.stopPropagation()
      if (event.shiftKey) props.onPrev()
      else props.onNext()
    }
  }

  return (
    <div className="find-replace-bar" role="search" onKeyDown={onBarKeyDown}>
      <input
        ref={queryRef}
        aria-label={t("find.aria.find")}
        value={props.query}
        onChange={event => props.onQuery(event.target.value)}
        placeholder={t("find.placeholder.find")}
      />
      {props.replaceOpen ? (
        <input
          aria-label={t("find.aria.replace")}
          value={props.replacement}
          disabled={props.readOnly === true}
          onChange={event => props.onReplacement(event.target.value)}
          placeholder={t("find.placeholder.replace")}
        />
      ) : null}
      <label className="find-replace-case">
        <input
          type="checkbox"
          checked={props.caseSensitive}
          onChange={event => props.onCaseSensitive(event.target.checked)}
        />
        {t("find.label.case")}
      </label>
      <label className="find-replace-case">
        <input
          type="checkbox"
          aria-label={t("find.label.regex")}
          checked={props.regex}
          onChange={event => props.onRegex(event.target.checked)}
        />
        .*
      </label>
      <label className="find-replace-case">
        <input
          type="checkbox"
          aria-label={t("find.label.wholeWord")}
          checked={props.wholeWord}
          // Wrapping a user regex in \b changes its meaning, so whole-word is
          // a text-mode-only option.
          disabled={props.regex}
          onChange={event => props.onWholeWord(event.target.checked)}
        />
        {t("find.label.wholeWord")}
      </label>
      <button type="button" onClick={props.onPrev}>{t("find.button.previous")}</button>
      <button type="button" onClick={props.onNext}>{t("find.button.next")}</button>
      {props.replaceOpen ? (
        <>
          <button type="button" disabled={props.readOnly === true} onClick={props.onReplace}>
            {t("find.button.replace")}
          </button>
          <button type="button" disabled={props.readOnly === true} onClick={props.onReplaceAll}>
            {t("find.button.replaceAll")}
          </button>
          {props.readOnly ? <span className="find-replace-status">{t("find.readOnlyHint")}</span> : null}
        </>
      ) : null}
      {props.patternError ? null : <span className="find-replace-status">{status}</span>}
      {props.patternError ? (
        <span className="find-replace-error" role="alert">
          {t("find.invalidRegex", { detail: props.patternError })}
        </span>
      ) : props.workerError ? (
        <span className="find-replace-error" role="alert">
          {props.workerError}
        </span>
      ) : null}
      <button type="button" onClick={props.onClose} aria-label={t("find.aria.close")}>{t("button.close")}</button>
    </div>
  )
}
