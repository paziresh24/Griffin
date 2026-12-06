import { defineConfig } from "vite";
// The Persian landing: built into docs/fa/ (GitHub Pages serves docs/). Relative base so it works
// under /fa/ and in a local preview alike. The other docs/fa/*.html pages are left alone.
export default defineConfig({
  base: "./",
  build: {
    outDir: "../docs/fa",
    emptyOutDir: false,
    assetsDir: "l",
    target: "es2020",
    chunkSizeWarningLimit: 900,
  },
});
