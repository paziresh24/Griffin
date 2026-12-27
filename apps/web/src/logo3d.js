// The Griffin mark as a thick tile with its parts floating over it: shapes, depths and motion in plain
// numbers. components/Logo3D.jsx draws it with SVG layers and CSS 3D, no library.

// The app icon's own colours (public/icon.svg). A palette's `ink` ({ bg, main, light, alt }) replaces them.
export const ICON_INK = { bg: "#17100b", main: "#e8873a", core: ["#f6ad63", "#d9722a"], nodes: ["#34d399", "#2dd4bf", "#f0a35a"] };
export const inkOf = (ink) => (ink ? { bg: ink.bg, main: ink.main, core: [ink.light, ink.main], nodes: [ink.light, ink.main, ink.alt] } : ICON_INK);

export const NODES = [[32, 13], [49, 43], [15, 43]]; // in the icon's viewBox of 64
export const NODE_R = 5.1;
export const CORE_R = 8.6;

// Heights over the tile's face, in % of the tile. `rim` steps down from a part's top, darker, as its edge.
export const DEPTH = { side: 9, ring: 3.5, rods: 7, nodes: 12.5, core: 17.5, rim: 3 };
export const steps = (top, thick, n) => Array.from({ length: n }, (_, i) => top - thick + (thick * i) / n);

const clamp01 = (n) => Math.min(1, Math.max(0, n));
export const easeOut = (n) => 1 - (1 - clamp01(n)) ** 3;
export const easeOutBack = (n) => 1 + 2.2 * (clamp01(n) - 1) ** 3 + 1.2 * (clamp01(n) - 1) ** 2;

export const REST = { rx: -0.2, ry: 0.32 }; // the still pose under reduced motion
// The idle sway at `t` seconds: two slow, unrelated periods, so it never looks like a loop.
export const sway = (t) => ({ rx: -0.16 + 0.09 * Math.sin(t * 0.55), ry: 0.34 * Math.sin(t * 0.42 + 1) });
