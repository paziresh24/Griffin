import { useState } from "react";

// Palette: exact Claude Clawd warm terracotta + deep wing shade + golden eagle beak & talons + cream ruff
const C = {
  O: "#d97757", // terracotta body & eagle head
  D: "#b45334", // wing shade, tail tuft & hind paw
  G: "#f2be6b", // golden eagle beak & front talons
  K: "#f2d3be", // feathered chest ruff
  E: "#1a1817", // crisp blinking eyes
};

// 16x11 full-body pixel Griffin (side-3/4 view: lion tail, raised feathered eagle wing, eagle ear tufts, golden beak, lion hind leg, golden front talons)
const FULL_ROWS = [
  ".........O..O...",
  ".........OOOO...",
  "....DD..OOOOOO..",
  "...DDD..OOEOOEG.",
  "...DODD.OOOOOOGG",
  ".D..DOOOOOKKOO..",
  "..D..OOOOOKKOO..",
  "..DOOOOOOOOOO...",
  "...OOOOOOOOOO...",
  "....OOO...OO....",
  "....DD....GGG...",
];

// 16x8 front-facing peeking pixel Griffin (ear tufts, folded wing tips, eyes, centered golden beak, talons gripping edge)
const PEEK_ROWS = [
  "....O......O....",
  "....OOOOOOOO....",
  ".DD.OOOOOOOO.DD.",
  "DDOOOEOOOOEOOODD",
  "DOOOOOOGGOOOOOOD",
  ".DOOOOOGGOOOOOD.",
  "...OOOKKKKOOO...",
  "..GGG.OOOO.GGG..",
];

function PixelGrid({ rows, cell = 1 }) {
  const rects = [];
  for (let y = 0; y < rows.length; y++) {
    const row = rows[y];
    for (let x = 0; x < row.length; x++) {
      const ch = row[x];
      if (ch === ".") continue;
      const cls =
        ch === "E" ? "g-nova-mascot-eyes" :
        (y >= 2 && y <= 5 && x <= 6 && rows === FULL_ROWS) ? "g-nova-mascot-wing" :
        (x <= 2 && y >= 5 && rows === FULL_ROWS) ? "g-nova-mascot-tail" :
        (ch === "D" && rows === PEEK_ROWS && y >= 2 && y <= 5) ? (x < 8 ? "g-nova-mascot-wing-s" : "g-nova-mascot-wing-e") :
        undefined;
      rects.push(<rect key={`${x}-${y}`} x={x * cell} y={y * cell} width={cell} height={cell} fill={C[ch]} className={cls} />);
    }
  }
  return rects;
}

/**
 * Iconic 8-bit pixel-art Griffin companion for the «نوا» look (crispEdges, Clawd-inspired charm).
 */
// celebrate: a one-time «done» cheer (a hop, wing flaps, a burst of sparks), then still.
export function NovaMascot({ size = 36, mood = "idle", interactive = false, celebrate = false, className = "", title }) {
  const [hop, setHop] = useState(false);
  const triggerHop = () => {
    if (!interactive) return;
    setHop(true);
    setTimeout(() => setHop(false), 520);
  };

  const peek = mood === "peek";
  const working = mood === "working";
  const curious = mood === "curious";
  const rows = peek ? PEEK_ROWS : FULL_ROWS;
  const cols = rows[0].length;
  const h = Math.round((size * rows.length) / cols);

  return (
    <span
      role={interactive ? "button" : undefined}
      tabIndex={interactive ? 0 : undefined}
      onClick={triggerHop}
      onKeyDown={interactive ? (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); triggerHop(); } } : undefined}
      title={title}
      aria-hidden={!interactive}
      className={`g-nova-mascot inline-flex shrink-0 select-none items-center justify-center ${working ? "is-working" : ""} ${curious ? "is-curious" : ""} ${peek ? "is-peek" : ""} ${hop ? "is-hop" : ""} ${celebrate ? "is-celebrate" : ""} ${interactive ? "cursor-pointer" : ""} ${className}`}
      style={{ width: size, height: h }}
    >
      <svg
        viewBox={`0 0 ${cols} ${rows.length}`}
        width={size}
        height={h}
        shapeRendering="crispEdges"
        xmlns="http://www.w3.org/2000/svg"
      >
        <PixelGrid rows={rows} />
      </svg>
      {celebrate ? (
        <span className="g-nova-mascot-sparks" aria-hidden="true">
          <i /><i /><i /><i /><i />
        </span>
      ) : null}
    </span>
  );
}
