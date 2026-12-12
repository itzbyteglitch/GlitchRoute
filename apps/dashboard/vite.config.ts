import { fileURLToPath, URL } from "node:url";
import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "");
  // Presentation switch only: it decides which routes are built into the bundle. Every
  // administrative route stays behind the same server-side session check either way.
  const publicMode = (process.env.GLITCHROUTE_PUBLIC_MODE ?? env.GLITCHROUTE_PUBLIC_MODE ?? "") === "1";
  return {
  plugins: [react()],
  resolve: {
    alias: {
      "@glitchroute/shared": fileURLToPath(new URL("../../packages/shared/src/index.ts", import.meta.url)),
      "@glitchroute/core": fileURLToPath(new URL("../../packages/core/src/index.ts", import.meta.url)),
    },
  },
  define: {
    __PUBLIC_MODE__: JSON.stringify(publicMode),
  },
  build: {
    outDir: "dist",
    sourcemap: false,
  },
  server: {
    port: 5173,
    proxy: {
      "/admin/api": "http://127.0.0.1:8787",
      "/v1": "http://127.0.0.1:8787",
      "/v1beta": "http://127.0.0.1:8787",
      "/health": "http://127.0.0.1:8787",
    },
  },
  };
});
