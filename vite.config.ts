import { defineConfig } from "vite";
import preact from "@preact/preset-vite";
import { resolve } from "node:path";

export default defineConfig({
  root: resolve(import.meta.dirname, "web"),
  publicDir: resolve(import.meta.dirname, "web/public"),
  plugins: [preact()],
  build: {
    outDir: resolve(import.meta.dirname, "dist/web"),
    emptyOutDir: true,
    target: "es2022",
    rollupOptions: {
      input: ["web/index.html", "web/guide.html"].map((entry) => resolve(import.meta.dirname, entry))
    }
  },
  resolve: {
    alias: {
      "@shared": resolve(import.meta.dirname, "src/shared")
    }
  },
  server: {
    port: 5173,
    strictPort: true
  }
});
