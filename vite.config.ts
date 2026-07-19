import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import path from "node:path";

const host = process.env.TAURI_DEV_HOST;

export default defineConfig(async () => ({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
  clearScreen: false,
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
      ignored: ["**/src-tauri/**", "**/runtime/**"],
    },
    // Same-origin /api in dev avoids Chromium Private Network Access
    // preflights to 127.0.0.1 (still requires allow_private_network on
    // the backend for production / direct fetches).
    proxy: {
      "/api": {
        target: "http://127.0.0.1:8880",
        changeOrigin: true,
      },
    },
  },
}));
