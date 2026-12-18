import { resolve } from "node:path";
import { defineConfig } from "electron-vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
  main: {
    resolve: {
      alias: {
        "@navis/ipc-contract": resolve(
          __dirname,
          "../../packages/ipc-contract/src/index.ts",
        ),
      },
    },
    build: {
      outDir: "out/main",
      externalizeDeps: {
        // Inline the selected lib.*.d.ts?raw strings. Keep only the TS API external.
        exclude: ["@navis/ipc-contract", "typescript"],
        include: [
          "@earendil-works/pi-coding-agent",
          "@earendil-works/pi-agent-core",
          "@earendil-works/pi-ai",
          "@earendil-works/pi-mcp",
          "@silvia-odwyer/photon-node",
          "pdfjs-dist",
        ],
      },
      rollupOptions: {
        external: ["typescript"],
        input: {
          index: resolve(__dirname, "src/main/index.ts"),
          "workers/agentRuntimeWorker": resolve(
            __dirname,
            "src/workers/agentRuntimeWorker.ts",
          ),
          "workers/managedToolWorker": resolve(__dirname, "src/workers/managedToolWorker.ts"),
          "workers/mcpRuntimeWorker": resolve(
            __dirname,
            "src/workers/mcpRuntimeWorker.ts",
          ),
          "workers/transcriptSearchWorker": resolve(
            __dirname,
            "src/workers/transcriptSearchWorker.ts",
          ),
          "workers/stallSamplerWorker": resolve(
            __dirname,
            "src/workers/stallSamplerWorker.ts",
          ),
          "workers/ptyHostWorker": resolve(
            __dirname,
            "src/workers/ptyHostWorker.ts",
          ),
          "workers/piSmokeWorker": resolve(
            __dirname,
            "src/workers/piSmokeWorker.ts",
          ),
        },
        output: {
          entryFileNames: "[name].js",
        },
      },
    },
  },
  preload: {
    resolve: {
      alias: {
        "@navis/ipc-contract": resolve(
          __dirname,
          "../../packages/ipc-contract/src/index.ts",
        ),
      },
    },
    build: {
      outDir: "out/preload",
      externalizeDeps: false,
      rollupOptions: {
        input: {
          index: resolve(__dirname, "src/preload/index.ts"),
        },
        external: ["electron"],
        output: {
          format: "cjs",
          entryFileNames: "[name].cjs",
        },
      },
    },
  },
  renderer: {
    base: "./",
    root: resolve(__dirname, "src/renderer"),
    resolve: {
      alias: {
        "@": resolve(__dirname, "src/renderer/src"),
        "@navis/ipc-contract": resolve(
          __dirname,
          "../../packages/ipc-contract/src/index.ts",
        ),
      },
    },
    plugins: [react(), tailwindcss()],
    build: {
      outDir: resolve(__dirname, "out/renderer"),
      assetsInlineLimit: 0,
      rollupOptions: {
        input: {
          index: resolve(__dirname, "src/renderer/index.html"),
        },
      },
    },
  },
});
