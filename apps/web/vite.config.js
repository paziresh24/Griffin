import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { fileURLToPath } from "node:url";

// The Persian (and Latin) Vazirmatn files are found only once the CSS is parsed and text is drawn, which
// left the first paint in the fallback font and re-flowed it ~700 ms later: index.html asks for them at once.
const preloadFonts = {
  name: "griffin-preload-fonts",
  transformIndexHtml: {
    order: "post",
    handler(html, ctx) {
      const fonts = Object.keys(ctx.bundle || {}).filter((file) => /vazirmatn-(arabic|latin)-wght-normal-[\w-]+\.woff2$/.test(file));
      return fonts.map((file) => ({ tag: "link", attrs: { rel: "preload", as: "font", type: "font/woff2", href: `/${file}`, crossorigin: "" }, injectTo: "head" }));
    },
  },
};

export default defineConfig({
  plugins: [react(), tailwindcss(), preloadFonts],
  // A module's own screen (modules/<id>/web/*.jsx) imports the core through this one door.
  resolve: { alias: { "@griffin/module-kit": fileURLToPath(new URL("./src/module-kit.js", import.meta.url)) } },
  server: {
    proxy: { "/api": { target: "http://127.0.0.1:3100", changeOrigin: false } },
  },
  // es2022: i18n.js waits for the English strings with a top-level await (Chrome/Edge/Firefox 89+,
  // Safari 15+).
  build: { outDir: "dist", target: ["es2022", "chrome89", "edge89", "firefox89", "safari15"], chunkSizeWarningLimit: 2000 },
});
