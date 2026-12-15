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
        exclude: ["@navis/ipc-contract"],
      },
      rollupOptions: {
        input: {
          index: resolve(__dirname, "src/main/index.ts"),
          "workers/cliSpawnHostWorker": resolve(
            __dirname,
            "src/workers/cliSpawnHostWorker.ts",
          ),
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
      rollupOptions: {
        input: {
          index: resolve(__dirname, "src/renderer/index.html"),
        },
      },
    },
  },
});
