import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { CHUNK_SIZE_WARNING_LIMIT, vendorChunkFor } from "./viteChunks";

// @ts-expect-error process is a nodejs global
const host = process.env.TAURI_DEV_HOST;

// https://vite.dev/config/
export default defineConfig(async () => ({
  plugins: [react()],

  // Vite options tailored for Tauri development and only applied in `tauri dev` or `tauri build`
  //
  // 1. prevent Vite from obscuring rust errors
  clearScreen: false,
  // 2. this is a desktop app loaded from local disk, not a web page, so the
  //    web-oriented 500 kB default chunk budget does not apply. The limit is
  //    still a real gate: it is above the largest eager vendor chunk and below
  //    the largest lazy chunks (Shiki grammars, Mermaid), so an eager-graph
  //    regression is loud while on-demand chunks stay unimpeded.
  build: {
    chunkSizeWarningLimit: CHUNK_SIZE_WARNING_LIMIT,
    rollupOptions: {
      output: { manualChunks: vendorChunkFor },
    },
  },
  worker: {
    // Module workers allow Rollup code-splitting for lazy Shiki language grammars
    // inside `shiki.worker.ts` without duplicating grammar chunks.
    format: "es",
  },
  // 3. tauri expects a fixed port, fail if that port is not available
  server: {
    port: 9420,
    strictPort: true,
    // Bind IPv4 explicitly. On Windows, `false` (localhost) can resolve to the
    // IPv6 loopback `::1`, which fails to bind with EACCES.
    host: host || "127.0.0.1",
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: 9421,
        }
      : undefined,
    watch: {
      // 4. tell Vite to ignore watching `src-tauri`
      ignored: ["**/src-tauri/**"],
    },
  },
}));
