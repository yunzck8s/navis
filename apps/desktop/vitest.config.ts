import { resolve } from "node:path";
import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      "@": resolve(import.meta.dirname, "src/renderer/src"),
      "@navis/ipc-contract": resolve(
        import.meta.dirname,
        "../../packages/ipc-contract/src/index.ts",
      ),
    },
  },
  test: {
    globals: true,
    include: [
      "test/**/*.test.ts",
      "test/**/*.test.tsx",
      "src/renderer/src/**/*.test.ts",
      "src/renderer/src/**/*.test.tsx",
    ],
    environment: "node",
  },
});
