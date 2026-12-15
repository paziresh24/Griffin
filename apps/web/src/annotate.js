// Marking up a picture (the lightbox «علامت‌گذاری» mode): the shapes are plain data, drawn on a canvas at the
// picture's own size, so the saved file looks the same however far the screen was zoomed.

export const TOOLS = ["arrow", "rect", "circle", "line"];
export const COLORS = ["#ef4444", "#facc15", "#22c55e", "#3b82f6", "#ffffff", "#000000"];
export const MAX_SIDE = 2400;

/** The picture's size capped so a huge photo does not become a huge canvas (same ratio). */
export function fitSize(width, height, max = MAX_SIDE) {
  const w = Math.max(1, Math.round(width || 1));
  const h = Math.max(1, Math.round(height || 1));
  const k = Math.min(1, max / Math.max(w, h));
  return { width: Math.max(1, Math.round(w * k)), height: Math.max(1, Math.round(h * k)) };
}

/** A shape from the drag's two corners; null when it is only a click (nothing worth drawing). */
export function makeShape(tool, a, b, color, size) {
  if (!TOOLS.includes(tool)) return null;
  if (Math.hypot(b.x - a.x, b.y - a.y) < 4) return null;
  return { tool, x1: a.x, y1: a.y, x2: b.x, y2: b.y, color, size };
}

/** The two wing points of an arrow head that ends at (x2, y2). */
export function arrowHead(x1, y1, x2, y2, size) {
  const angle = Math.atan2(y2 - y1, x2 - x1);
  const len = Math.max(12, size * 4);
  const spread = Math.PI / 7;
  return [angle + Math.PI - spread, angle + Math.PI + spread].map((t) => ({
    x: x2 + len * Math.cos(t),
    y: y2 + len * Math.sin(t),
  }));
}

/** A line width that reads on any picture: about 0.4% of its longer side, at least 3px. */
export function strokeFor(width, height) {
  return Math.max(3, Math.round(Math.max(width, height) * 0.004));
}

export function drawShape(ctx, s) {
  ctx.save();
  ctx.strokeStyle = s.color;
  ctx.lineWidth = s.size;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.beginPath();
  if (s.tool === "rect") {
    ctx.rect(Math.min(s.x1, s.x2), Math.min(s.y1, s.y2), Math.abs(s.x2 - s.x1), Math.abs(s.y2 - s.y1));
  } else if (s.tool === "circle") {
    ctx.ellipse((s.x1 + s.x2) / 2, (s.y1 + s.y2) / 2, Math.abs(s.x2 - s.x1) / 2, Math.abs(s.y2 - s.y1) / 2, 0, 0, Math.PI * 2);
  } else {
    ctx.moveTo(s.x1, s.y1);
    ctx.lineTo(s.x2, s.y2);
    if (s.tool === "arrow") {
      for (const p of arrowHead(s.x1, s.y1, s.x2, s.y2, s.size)) {
        ctx.moveTo(s.x2, s.y2);
        ctx.lineTo(p.x, p.y);
      }
    }
  }
  ctx.stroke();
  ctx.restore();
}

export function drawAll(ctx, shapes) {
  for (const s of shapes) drawShape(ctx, s);
}

/** The file name for the marked copy: «shot.jpg» → «shot-marked.png» (the canvas always saves PNG). */
export function markedName(name) {
  const base = String(name || "image").split(/[\\/]/).pop().replace(/\.[A-Za-z0-9]{1,5}$/, "") || "image";
  return `${base}-marked.png`;
}

export const ATTACH_EVENT = "griffin:attach-file";

/** Hand a finished file to the chat box that is on screen (Thread listens). */
export function attachToComposer(file, replaceId = null) {
  window.dispatchEvent(new CustomEvent(ATTACH_EVENT, { detail: { file, replaceId } }));
}
