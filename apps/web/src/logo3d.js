// The hub logo as real 3D, without a 3D library: the mark's own geometry (viewBox 64, centre 32) turned
// and projected in plain numbers, drawn as SVG by components/Logo3D.jsx, so it stays crisp at any size.
export const RING = 20.5; // the ring runs through the three satellites
export const CORE = 8.4;
export const SATELLITES = [
  { x: 0, y: -RING, r: 5.2 },
  { x: RING * Math.cos(Math.PI / 6), y: RING * 0.5, r: 5.2 },
  { x: -RING * Math.cos(Math.PI / 6), y: RING * 0.5, r: 5.2 },
];
const CAMERA = 130; // distance to the eye, in viewBox units: near enough to feel depth, far enough not to bulge
const f = (n) => n.toFixed(2);

// Turn about x (up/down), then y (left/right), and project. `s` is the size at that depth.
export function project([x, y, z], rx, ry) {
  const cx = Math.cos(rx), sx = Math.sin(rx), cy = Math.cos(ry), sy = Math.sin(ry);
  const y1 = y * cx - z * sx;
  const z1 = y * sx + z * cx;
  const x2 = x * cy + z1 * sy;
  const z2 = z1 * cy - x * sy;
  const s = CAMERA / (CAMERA - z2);
  return { x: x2 * s, y: y1 * s, z: z2, s };
}

// The ring's nearest point (angle), how far it leans (0 flat, 1 edge-on), and the screen ends of its depth.
export function ringDepth(rx, ry, radius = RING) {
  const a = project([1, 0, 0], rx, ry).z;
  const b = project([0, 1, 0], rx, ry).z;
  const near = Math.atan2(b, a);
  const at = (angle) => project([radius * Math.cos(angle), radius * Math.sin(angle), 0], rx, ry);
  return { near, lean: Math.min(1, Math.hypot(a, b)), front: at(near), back: at(near + Math.PI) };
}

// Half of the ring as a closed ribbon: its width follows the perspective, like a tube's outline.
export function ringBand(rx, ry, from, { width = 1.15, radius = RING, dx = 0, dy = 0, steps = 36 } = {}) {
  const pts = [];
  for (let i = -1; i <= steps + 1; i += 1) {
    const angle = from + (Math.PI * i) / steps;
    pts.push(project([radius * Math.cos(angle), radius * Math.sin(angle), 0], rx, ry));
  }
  const outer = [];
  const inner = [];
  for (let i = 1; i < pts.length - 1; i += 1) {
    const tx = pts[i + 1].x - pts[i - 1].x;
    const ty = pts[i + 1].y - pts[i - 1].y;
    const len = Math.hypot(tx, ty) || 1;
    const w = width * pts[i].s;
    const nx = (-ty / len) * w, ny = (tx / len) * w;
    outer.push(`${f(pts[i].x + nx + dx)} ${f(pts[i].y + ny + dy)}`);
    inner.unshift(`${f(pts[i].x - nx + dx)} ${f(pts[i].y - ny + dy)}`);
  }
  return `M${outer.join("L")}L${inner.join("L")}Z`;
}

const clamp01 = (n) => Math.min(1, Math.max(0, n));
export const easeOut = (n) => 1 - (1 - clamp01(n)) ** 3;
export const easeOutBack = (n) => 1 + 2.2 * (clamp01(n) - 1) ** 3 + 1.2 * (clamp01(n) - 1) ** 2;

export const REST = { rx: -0.3, ry: 0.42 }; // the still pose: reduced motion, and what the idle sway turns around
// The idle sway at `t` seconds: two slow, unrelated periods, so it never looks like a loop.
export const sway = (t) => ({ rx: -0.24 + 0.14 * Math.sin(t * 0.55), ry: 0.5 * Math.sin(t * 0.42 + 1) });
