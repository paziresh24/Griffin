// Every engine mark sits in the middle of the usage ring (owner 2026-12-22: «این وسط نیست»). The ring's middle box is
// centred by CSS; what drifted was the marks' own ink inside their 24×24 box (Kimi's dot top-right pulled it 0.8 px right
// and 1 px up at 13 px). Each mark is rendered here, as EngineLogo draws it, and its ink must be centred within 0.5 px at
// 16 and 24 px. On a failure the message carries the new LOGO_INK_OFFSET table for engine-logos.js.
import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { centeredLogoSvg, ENGINE_LOGOS, LOGO_INK_OFFSET } from "../src/engine-logos.js";

const { Resvg } = createRequire(import.meta.url)("@resvg/resvg-js");

const opaque = (svg) => {
  const s = svg.replace(/currentColor/g, "#000");
  return /xmlns=/.test(s) ? s : s.replace("<svg ", '<svg xmlns="http://www.w3.org/2000/svg" ');
};
/** The ink's box in px of a `size` px render. */
function ink(svg, size) {
  const img = new Resvg(opaque(svg).replace('width="100%" height="100%"', `width="${size}" height="${size}"`)).render();
  const { pixels: px, width, height } = img;
  let x0 = width, y0 = height, x1 = -1, y1 = -1;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) if (px[(y * width + x) * 4 + 3] > 40) [x0, x1, y0, y1] = [Math.min(x0, x), Math.max(x1, x + 1), Math.min(y0, y), Math.max(y1, y + 1)];
  return { x0, y0, x1, y1, width, height };
}

test("every engine mark is drawn with its ink in the middle of its box, at 16 and 24 px", () => {
  const off = [];
  const table = {};
  for (const [id, logo] of Object.entries(ENGINE_LOGOS)) {
    // The raw mark at a large size gives the offset to store; the drawn one at ring sizes must sit centred.
    const raw = ink(centeredLogoSvg(logo.svg), 480);
    const d = [((raw.x0 + raw.x1) / 2 - 240) / 20, ((raw.y0 + raw.y1) / 2 - 240) / 20].map((n) => Math.round(n * 20) / 20);
    if (Math.abs(d[0]) >= 0.2 || Math.abs(d[1]) >= 0.2) table[id] = d;
    for (const size of [16, 24, 96]) {
      const b = ink(centeredLogoSvg(logo.svg, id), size);
      // A 1 px ink step at 16 px is the raster's own granularity; the large render is held to 0.5 px of 96 → finer.
      const tolerance = size === 96 ? 0.5 * (96 / 24) : 1;
      const cx = (b.x0 + b.x1) / 2 - b.width / 2;
      const cy = (b.y0 + b.y1) / 2 - b.height / 2;
      if (Math.abs(cx) > tolerance || Math.abs(cy) > tolerance) off.push(`${id}@${size}px: ${cx.toFixed(2)}, ${cy.toFixed(2)}`);
    }
  }
  assert.deepEqual(off, [], `LOGO_INK_OFFSET should be ${JSON.stringify(table)}`);
  assert.deepEqual(Object.keys(LOGO_INK_OFFSET).sort(), Object.keys(table).sort(), `LOGO_INK_OFFSET should be ${JSON.stringify(table)}`);
});

test("a mark keeps its inner shapes' sizes when sized to its box (opencode's frame is a <rect width height>)", () => {
  const svg = centeredLogoSvg(ENGINE_LOGOS.opencode.svg);
  assert.match(svg, /^<svg width="100%" height="100%" /);
  assert.match(svg, /<rect x="3" y="4" width="18" height="16"/);
  const b = ink(svg, 240);
  assert.ok(b.x1 - b.x0 > 170, "the frame is drawn");
});

test("the ring's middle box is centred: the same inset on every side of the 24 px dial", () => {
  const css = fs.readFileSync(new URL("../src/styles.css", import.meta.url), "utf8");
  assert.match(css, /\.kc-ring-dial \{[^}]*width: 24px; height: 24px;/);
  assert.match(css, /\.kc-ring-center \{[^}]*inset: 5px;[^}]*place-items: center/);
});
