import { useEffect, useLayoutEffect, useRef } from "react";
import { useReducedMotion } from "motion/react";
import { CORE_R, DEPTH, NODES, NODE_R, REST, easeOut, easeOutBack, inkOf, steps, sway } from "../logo3d.js";

const SPIN_S = 1.3; // one turn when `turn` changes (the next step of the setup)
const ENTER_S = 1;

// Calls draw({ enter, rx, ry }) for each frame: the idle sway, the pointer's pull and the turns.
// Reduced motion: one still frame. Nothing runs while the logo is out of view or the tab is hidden.
function useMotion(ref, draw, turn) {
  const reduced = useReducedMotion();
  const spin = useRef({ turn, pending: false });
  useEffect(() => {
    if (spin.current.turn !== turn) spin.current = { turn, pending: true };
  }, [turn]);
  useLayoutEffect(() => {
    if (reduced) {
      draw({ enter: 1, ...REST });
      return undefined;
    }
    let raf = 0;
    let last = 0;
    let t = 0;
    let spinAt = null;
    const pull = { x: 0, y: 0, tx: 0, ty: 0 };
    const frame = (now) => {
      raf = requestAnimationFrame(frame);
      const dt = Math.min(0.1, last ? (now - last) / 1000 : 0);
      last = now;
      t += dt;
      if (spin.current.pending) {
        spin.current.pending = false;
        spinAt = t;
      }
      const k = 1 - Math.exp(-dt * 5);
      pull.x += (pull.tx - pull.x) * k;
      pull.y += (pull.ty - pull.y) * k;
      const idle = sway(t);
      const turned = spinAt === null || t - spinAt >= SPIN_S ? 0 : Math.PI * 2 * easeOut((t - spinAt) / SPIN_S);
      draw({ enter: t / ENTER_S, rx: idle.rx - pull.y * 0.3, ry: idle.ry + pull.x * 0.45 + turned });
    };
    draw({ enter: 0, ...sway(0) });
    const seen = new IntersectionObserver(([entry]) => {
      cancelAnimationFrame(raf);
      last = 0;
      if (entry.isIntersecting) raf = requestAnimationFrame(frame);
    });
    seen.observe(ref.current);
    const onMove = (e) => {
      if (e.pointerType === "touch") return; // a scroll is not a look around
      const box = ref.current?.getBoundingClientRect();
      if (!box) return;
      pull.tx = Math.max(-1, Math.min(1, (e.clientX - box.x - box.width / 2) / (window.innerWidth / 2)));
      pull.ty = Math.max(-1, Math.min(1, (e.clientY - box.y - box.height / 2) / (window.innerHeight / 2)));
    };
    window.addEventListener("pointermove", onMove, { passive: true });
    return () => {
      cancelAnimationFrame(raf);
      seen.disconnect();
      window.removeEventListener("pointermove", onMove);
    };
  }, [reduced]); // draw only touches refs
}

const at = (z) => ({ transform: `translateZ(calc(1cqw * ${z}))` });
const edge = (color) => `color-mix(in oklab, ${color} 62%, black)`;
const Layer = ({ z, children }) => <svg viewBox="0 0 64 64" fill="none" style={at(z)}>{children}</svg>;

// The logo on the setup's stage: a thick tile that sways and turns. Its face is the Griffin mark, its parts
// floating at their own height (`ink`: a palette's colours, none = the app icon's), or `src`, another logo's
// square picture.
export function Logo3D({ ink = null, src = null, className = "", turn = 0 }) {
  const root = useRef(null);
  const body = useRef(null);
  useMotion(root, ({ enter, rx, ry }) => {
    body.current.style.transform = `rotateX(${rx}rad) rotateY(${ry}rad) scale(${Math.max(0.01, easeOutBack(enter))})`;
  }, turn);
  const c = inkOf(ink);
  const nodes = (fill) => NODES.map(([x, y], i) => <circle key={x} cx={x} cy={y} r={NODE_R} fill={fill(c.nodes[i])} />);
  return (
    <div ref={root} className={`g-logo-3d ${className}`} style={{ "--tile": c.bg, "--tile-ink": c.main }} aria-hidden="true">
      <div ref={body}>
        {steps(0, DEPTH.side, 8).map((z) => <span key={z} style={at(z)} />)}
        {src ? <img src={src} alt="" /> : (
          <>
            <b />
            <Layer z={0.5}>
              <g fill="black" opacity="0.4" className="g-logo-shade">
                <circle cx="33" cy="35" r="9" />
                {NODES.map(([x, y]) => <circle key={x} cx={x + 1} cy={y + 2.4} r="5.4" />)}
              </g>
            </Layer>
            <Layer z={DEPTH.ring}><circle cx="32" cy="32" r="21" stroke={c.main} strokeWidth="1.5" opacity="0.35" /></Layer>
            <Layer z={DEPTH.rods}><path d="M32 26V16.6M36.9 35.1 46 40.4M27.1 35.1 18 40.4" stroke={c.main} strokeWidth="2.3" strokeLinecap="round" opacity="0.75" /></Layer>
            {steps(DEPTH.nodes, DEPTH.rim, 4).map((z) => <Layer key={z} z={z}>{nodes(edge)}</Layer>)}
            <Layer z={DEPTH.nodes}>{nodes((n) => n)}</Layer>
            {steps(DEPTH.core, DEPTH.rim, 5).map((z) => <Layer key={z} z={z}><circle cx="32" cy="32" r={CORE_R} fill={edge(c.main)} /></Layer>)}
            <Layer z={DEPTH.core}>
              <defs>
                <linearGradient id="g-logo-core" x1="23" y1="23" x2="42" y2="42" gradientUnits="userSpaceOnUse"><stop stopColor={c.core[0]} /><stop offset="1" stopColor={c.core[1]} /></linearGradient>
              </defs>
              <circle cx="32" cy="32" r={CORE_R} fill="url(#g-logo-core)" />
            </Layer>
          </>
        )}
        <i />
      </div>
    </div>
  );
}
