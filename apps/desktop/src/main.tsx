import React from "react"
import ReactDOM from "react-dom/client"
import { ToastContainer } from "react-toastify"
import "react-toastify/dist/ReactToastify.css"
import App from "./App"
import { defaultServices } from "./desktopServices"
import { ErrorBoundary } from "./ErrorBoundary"
import { installGlobalErrorHandlers } from "./globalErrorHandlers"
import { initLocale } from "./i18n"
import { createLogger, setGlobalLogger } from "./logger"
import { installDesktopMermaidCache } from "./mermaidCacheAdapter"

const INITIAL_CATALOG_TIMEOUT_MS = 1000

const logger = createLogger({
  now: () => Date.now(),
  send: async (records) => {
    await defaultServices.logRecords?.(records)
  },
})
setGlobalLogger(logger)
installGlobalErrorHandlers(logger)
installDesktopMermaidCache()

function waitForInitialLocale(): Promise<void> {
  return new Promise(resolve => {
    let settled = false
    const finish = () => {
      if (settled) return
      settled = true
      window.clearTimeout(timer)
      resolve()
    }
    const timer = window.setTimeout(finish, INITIAL_CATALOG_TIMEOUT_MS)
    void initLocale("auto").then(finish, finish)
  })
}

void waitForInitialLocale().then(() => {
  ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
    <React.StrictMode>
      <ErrorBoundary
        logger={logger}
        onExportDiagnostics={() => {
          void import("./appDiagnosticsActions").then(m => m.exportDiagnostics(defaultServices))
        }}
      >
        <App />
      </ErrorBoundary>
      <ToastContainer
        position="bottom-right"
        newestOnTop
        limit={3}
        pauseOnHover
        closeButton
        draggable={false}
      />
    </React.StrictMode>,
  )
})
