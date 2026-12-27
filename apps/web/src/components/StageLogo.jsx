import { useEffect, useRef } from "react";
import { useReducedMotion } from "motion/react";
import { NODES, RING_R, inkOf } from "../stage-mark.js";

const lit = (color) => [`color-mix(in oklab, ${color} 80%, white)`, color];

function Mark({ ink }) {
  const c = inkOf(ink);
  const fills = [c.core, ...c.nodes.map(lit)];
  return (
    <svg viewBox="6 6 52 52" fill="none">
      <defs>
        <radialGradient id="g-mark-halo"><stop stopColor={c.main} stopOpacity="0.55" /><stop offset="1" stopColor={c.main} stopOpacity="0" /></radialGradient>
        {fills.map(([from, to], i) => (
          <linearGradient key={i} id={`g-mark-${i}`} x1="0" y1="0" x2="1" y2="1"><stop style={{ stopColor: from }} /><stop offset="1" style={{ stopColor: to }} /></linearGradient>
        ))}
      </defs>
      <circle className="g-mark-halo" cx="32" cy="32" r={RING_R} fill="url(#g-mark-halo)" />
      <g className="g-mark-turn">
        <circle cx="32" cy="32" r={RING_R} stroke={c.main} strokeWidth="1.4" opacity="0.32" />
        {NODES.map(([x, y], i) => (
          <g key={i} strokeWidth="2.3">
            <path d={`M32 32 ${x} ${y}`} stroke={c.main} opacity="0.62" />
            <path className="g-mark-pulse" style={{ animationDelay: `${i * 1.2}s` }} d={`M${x} ${y} 32 32`} stroke={`color-mix(in oklab, ${c.main} 25%, white)`} strokeLinecap="round" />
            <circle cx={x} cy={y} r="5.1" fill={`url(#g-mark-${i + 1})`} />
          </g>
        ))}
      </g>
      <circle cx="32" cy="32" r="8.6" fill="url(#g-mark-0)" />
    </svg>
  );
}

// The logo on the setup's stage: the Griffin mark on one plane, turning slowly while light runs from its
// points to its core (`ink`: a palette's colours), or `src`, another logo's square picture. It leans a
// little toward the pointer; the rest of the motion is CSS (styles.css .g-mark) and stops under reduced motion.
export function StageLogo({ ink = null, src = null, className = "" }) {
  const root = useRef(null);
  const reduced = useReducedMotion();
  useEffect(() => {
    if (reduced) return undefined;
    const onMove = (e) => {
      if (e.pointerType === "touch" || !root.current) return; // a scroll is not a look around
      root.current.style.setProperty("--lean-x", ((e.clientX / window.innerWidth) * 2 - 1).toFixed(3));
      root.current.style.setProperty("--lean-y", ((e.clientY / window.innerHeight) * 2 - 1).toFixed(3));
    };
    window.addEventListener("pointermove", onMove, { passive: true });
    return () => window.removeEventListener("pointermove", onMove);
  }, [reduced]);
  return (
    <div ref={root} className={`g-mark ${className}`} aria-hidden="true">
      <div>{src ? <img src={src} alt="" /> : <Mark ink={ink} />}</div>
    </div>
  );
}
