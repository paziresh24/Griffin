// The Griffin mark as the setup's stage draws it: no tile, its three points exactly on the ring and a third of
// a turn apart, so it stays balanced while it turns (the app icon's points sit a little off its ring).
export const RING_R = 20;
export const NODES = [-90, 30, 150].map((deg) => {
  const a = (deg * Math.PI) / 180;
  return [32 + RING_R * Math.cos(a), 32 + RING_R * Math.sin(a)].map((n) => Number(n.toFixed(2)));
});

const INK = { main: "#e8873a", core: ["#ffc184", "#dd7429"], nodes: ["#34d399", "#2dd4bf", "#f0a35a"] };
// `ink`: a palette's { main, light, alt } from brand-presets.js; none = Griffin's own colours.
export const inkOf = (ink) => (ink ? { main: ink.main, core: [ink.light, ink.main], nodes: [ink.light, ink.main, ink.alt] } : INK);
