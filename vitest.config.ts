import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

export default defineConfig({
  resolve: {
    alias: {
      "@glitchroute/shared": fileURLToPath(new URL("./packages/shared/src/index.ts", import.meta.url)),
      "@glitchroute/core": fileURLToPath(new URL("./packages/core/src/index.ts", import.meta.url)),
      "@glitchroute/protocols": fileURLToPath(new URL("./packages/protocols/src/index.ts", import.meta.url)),
      "@glitchroute/providers": fileURLToPath(new URL("./packages/providers/src/index.ts", import.meta.url)),
      "@glitchroute/storage": fileURLToPath(new URL("./packages/storage/src/index.ts", import.meta.url)),
    },
  },
  test: {
    include: ["tests/**/*.test.ts"],
    environment: "node",
  },
});
