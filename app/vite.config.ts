import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
// @ts-expect-error type error without @types/node package
import { fileURLToPath } from "node:url";
// @ts-expect-error type error without @types/node package
import process from "node:process";
const host = process.env.TAURI_DEV_HOST;
const src = (path: string) => fileURLToPath(new URL(`./src/${path}`, import.meta.url));
const viewerTitle = {
  name: "viewer-title",
  transformIndexHtml: (html: string) => html.replace("<title>SuperPicky</title>", "<title>SuperPicky Viewer</title>"),
};

// https://vite.dev/config/
// `--mode viewer` 打出看图版，其余都是 SuperPicky / `--mode viewer` builds the viewer edition; anything else is SuperPicky.
export default defineConfig(({ mode }) => ({
  plugins: [react(), tailwindcss(), ...(mode === "viewer" ? [viewerTitle] : [])],
  build: { outDir: mode === "viewer" ? "dist-viewer" : "dist" },
  test: { include: mode === "viewer" ? ["src/viewer.test.ts"] : ["src/**/*.test.ts"], exclude: mode === "viewer" ? [] : ["src/viewer.test.ts"] },

  // 选鸟部分只从这一个入口导入 / The culling part is imported through this one entry.
  resolve: {
    alias: {
      "@culling": src(mode === "viewer" ? "culling/stub.ts" : "culling/index.ts"),
      "@edition-texts": src(mode === "viewer" ? "i18n/editionTexts.viewer.ts" : "i18n/editionTexts.ts"),
    },
  },

  // Vite options tailored for Tauri development and only applied in `tauri dev` or `tauri build`
  //
  // 1. prevent Vite from obscuring rust errors
  clearScreen: false,
  // 2. tauri expects a fixed port, fail if that port is not available
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: 1421,
        }
      : undefined,
    watch: {
      // 3. tell Vite to ignore watching `src-tauri`
      ignored: ["**/src-tauri/**"],
    },
  },
}));
