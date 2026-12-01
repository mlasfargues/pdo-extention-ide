// The UI bundle of ide (IDE lite): one ES module, `ide.js`, and the chunks it
// loads on demand (`chunks/`), which the crate embeds (crates/pdo-ext-ide/build.rs)
// and serves under /ext/ide/ui/. React is not in it, nor the core's shared
// module `@pdo/extension-ui`: the bundle imports them by bare specifier, and
// the core's import map resolves them to the front's (ADR-0081 of the core).
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

// The core's shared module: never embedded; under Vitest, its test double.
const SHARED_MODULE = "@pdo/extension-ui";

/** What the core's import map gives the bundle. */
const EXTERNAL = ["react", "react-dom", "react/jsx-runtime", "react-dom/client", SHARED_MODULE];

const OUT_DIR = process.env.IDE_UI_OUT_DIR ?? "dist";

export default defineConfig(({ command }) => ({
  plugins: [react()],
  // The bundle runs in the browser, without `process`.
  define: command === "build" ? { "process.env.NODE_ENV": JSON.stringify("production") } : {},
  build: {
    // build.rs sets IDE_UI_OUT_DIR to a folder of cargo's OUT_DIR: a cargo
    // build never writes into the source tree.
    outDir: OUT_DIR,
    emptyOutDir: true,
    lib: { entry: "src/index.tsx", formats: ["es"], fileName: () => "ide.js" },
    rollupOptions: {
      external: EXTERNAL,
      output: { chunkFileNames: "chunks/[name]-[hash].js" },
    },
    cssCodeSplit: false,
    minify: true,
  },
  test: {
    environment: "jsdom",
    globals: true,
    setupFiles: ["./src/test/setup.ts"],
    alias: { [SHARED_MODULE]: fileURLToPath(new URL("./src/test/extensionUi.tsx", import.meta.url)) },
    css: false,
    testTimeout: 30_000,
  },
}));
