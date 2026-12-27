import { useEffect, useLayoutEffect, useRef } from "react";
import { useReducedMotion } from "motion/react";
import { CORE, REST, RING, SATELLITES, easeOut, easeOutBack, project, ringBand, ringDepth, sway } from "../logo3d.js";

const SPIN_S = 1.3; // one turn when `turn` changes (the next step of the setup)
const ENTER_S = 1;
const PULSE_S = 3.2; // a spark from a satellite to the core

// Calls draw({ t, enter, rx, ry }) for each frame: the idle sway, the pointer's pull and the turns.
// Reduced motion: one still frame. Nothing runs while the logo is out of view or the tab is hidden.
function useMotion(ref, draw, turn) {
  const reduced = useReducedMotion();
  const spin = useRef({ turn, pending: false });
  useEffect(() => {
    if (spin.current.turn !== turn) spin.current = { turn, pending: true };
  }, [turn]);
  useLayoutEffect(() => {
    if (reduced) {
      draw({ t: 0, enter: 1, ...REST });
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
      draw({ t, enter: t / ENTER_S, rx: idle.rx - pull.y * 0.38, ry: idle.ry + pull.x * 0.55 + turned });
    };
    draw({ t: 0, enter: 0, ...sway(0) });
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

const mix = (share, other) => ({ stopColor: `color-mix(in oklch, var(--primary) ${share}%, ${other})` });
const set = (el, attrs) => { for (const k in attrs) el?.setAttribute(k, attrs[k]); };

// The Griffin mark in 3D, in the page's own colour: `--primary` follows the look, the theme and a palette
// tried live in the setup.
export function Logo3D({ className, turn = 0 }) {
  const root = useRef(null);
  const el = useRef({});
  const keep = (name) => (node) => { el.current[name] = node; };
  useMotion(root, ({ t, enter, rx, ry }) => {
    const e = el.current;
    const grow = easeOutBack(enter);
    const radius = RING * Math.max(0.01, grow); // the ring opens with its satellites
    const depth = ringDepth(rx, ry, radius);
    set(e.ringFade, { x1: depth.back.x, y1: depth.back.y, x2: depth.front.x, y2: depth.front.y });
    const half = depth.near + Math.PI / 2;
    set(e.back, { d: ringBand(rx, ry, half, { radius }) });
    set(e.frontTube, { d: ringBand(rx, ry, half + Math.PI, { radius }) });
    set(e.frontShine, { d: ringBand(rx, ry, half + Math.PI, { radius, width: 0.32, dx: -0.3, dy: -0.42 }) });
    const ringIn = String(easeOut(enter));
    set(e.back, { opacity: ringIn });
    set(e.front, { opacity: ringIn });

    const order = [[0, e.core], [depth.lean > 0.7 ? 1 : -90, e.front]];
    set(e.core, { transform: `scale(${CORE * grow * (1 + 0.012 * Math.sin(t * 1.6))})` });
    SATELLITES.forEach((sat, i) => {
      const reach = grow;
      const at = project([sat.x * reach, sat.y * reach, 1.6 * Math.sin(t * 0.9 + i * 2.1)], rx, ry);
      set(e[`sat${i}`], { transform: `translate(${at.x} ${at.y}) scale(${sat.r * at.s * Math.max(0.01, grow)})` });
      const from = project([sat.x * 0.38 * reach, sat.y * 0.38 * reach, 0], rx, ry);
      const to = project([sat.x * 0.79 * reach, sat.y * 0.79 * reach, 0], rx, ry); // the satellite's surface
      set(e[`rod${i}a`], { x1: from.x, y1: from.y, x2: to.x, y2: to.y, "stroke-width": 2.3 * at.s });
      set(e[`rod${i}b`], { x1: from.x - 0.3, y1: from.y - 0.4, x2: to.x - 0.3, y2: to.y - 0.4, "stroke-width": 0.6 * at.s });
      const u = (t / PULSE_S + i / 3) % 1;
      const go = 1 - easeOut(u) * 0.62;
      const spark = project([sat.x * go, sat.y * go, 0], rx, ry);
      set(e[`spark${i}`], { transform: `translate(${spark.x} ${spark.y}) scale(${spark.s})`, opacity: t && enter > 1 ? Math.sin(Math.PI * u) : 0 });
      order.push([at.z / 2 - 0.5, e[`rod${i}`]], [at.z, e[`sat${i}`]]);
    });
    set(e.shadow, { transform: `translate(${Math.sin(ry) * 2} 32) scale(${15 * Math.max(0.2, grow)} 2.4)` });
    order.sort((a, b) => a[0] - b[0]);
    // Far to near; the DOM is touched only when something passes in front of something else.
    order.forEach(([, node], i) => { if (e.scene.children[i] !== node) e.scene.insertBefore(node, e.scene.children[i]); });
  }, turn);

  return (
    <svg ref={root} viewBox="-34 -34 68 72" fill="none" className={className} aria-hidden="true">
      <defs>
        <linearGradient id="g3-ring" ref={keep("ringFade")} gradientUnits="userSpaceOnUse">
          <stop offset="0" style={{ ...mix(70, "var(--background)"), stopOpacity: 0.4 }} />
          <stop offset="1" style={mix(96, "black")} />
        </linearGradient>
        <linearGradient id="g3-shine" href="#g3-ring">
          <stop offset="0.5" style={{ ...mix(45, "white"), stopOpacity: 0 }} />
          <stop offset="1" style={{ ...mix(45, "white"), stopOpacity: 0.8 }} />
        </linearGradient>
        <radialGradient id="g3-ball" cx="0.36" cy="0.28" r="0.78">
          <stop offset="0" style={mix(38, "white")} />
          <stop offset="0.38" style={mix(92, "white")} />
          <stop offset="0.78" style={mix(82, "black")} />
          <stop offset="1" style={mix(58, "black")} />
        </radialGradient>
        <radialGradient id="g3-light" cx="0.36" cy="0.28" r="0.78">
          <stop offset="0" style={mix(18, "white")} />
          <stop offset="0.45" style={mix(66, "white")} />
          <stop offset="0.85" style={mix(94, "black")} />
          <stop offset="1" style={mix(74, "black")} />
        </radialGradient>
        <radialGradient id="g3-rim">
          <stop offset="0.8" style={{ ...mix(50, "white"), stopOpacity: 0 }} />
          <stop offset="1" style={{ ...mix(50, "white"), stopOpacity: 0.32 }} />
        </radialGradient>
        <radialGradient id="g3-halo">
          <stop offset="0" style={{ ...mix(100, "white"), stopOpacity: 0.32 }} />
          <stop offset="0.45" style={{ ...mix(100, "white"), stopOpacity: 0.13 }} />
          <stop offset="0.75" style={{ ...mix(100, "white"), stopOpacity: 0.03 }} />
          <stop offset="1" style={{ ...mix(100, "white"), stopOpacity: 0 }} />
        </radialGradient>
      </defs>
      <circle r="33" fill="url(#g3-halo)" />
      <circle ref={keep("shadow")} r="1" fill="url(#g3-halo)" />
      <path ref={keep("back")} fill="url(#g3-ring)" />
      <g ref={keep("scene")}>
        <g ref={keep("front")}>
          <path ref={keep("frontTube")} fill="url(#g3-ring)" />
          <path ref={keep("frontShine")} fill="url(#g3-shine)" />
        </g>
        {SATELLITES.map((_, i) => (
          <g key={`rod${i}`} ref={keep(`rod${i}`)} strokeLinecap="round">
            <line ref={keep(`rod${i}a`)} style={{ stroke: "color-mix(in oklch, var(--primary) 78%, black)" }} />
            <line ref={keep(`rod${i}b`)} style={{ stroke: "color-mix(in oklch, var(--primary) 55%, white)" }} opacity="0.75" />
            <g ref={keep(`spark${i}`)} opacity="0">
              <circle r="3.4" fill="url(#g3-halo)" />
              <circle r="1.05" style={{ fill: "color-mix(in oklch, var(--primary) 22%, white)" }} />
            </g>
          </g>
        ))}
        <g ref={keep("core")}>
          <circle r="1" fill="url(#g3-ball)" />
          <circle r="1" fill="url(#g3-rim)" />
        </g>
        {SATELLITES.map((_, i) => (
          <g key={`sat${i}`} ref={keep(`sat${i}`)}>
            <circle r="1" fill={i === 0 ? "url(#g3-light)" : "url(#g3-ball)"} />
            <circle r="1" fill="url(#g3-rim)" />
          </g>
        ))}
      </g>
    </svg>
  );
}

// Any other logo the install picks: its square icon as a thick tile that moves the same way.
const SIDES = [1, 2, 3, 4, 5, 6];
export function Tile3D({ src, className, turn = 0 }) {
  const root = useRef(null);
  const body = useRef(null);
  useMotion(root, ({ enter, rx, ry }) => {
    body.current.style.transform = `rotateX(${rx}rad) rotateY(${ry}rad) scale(${Math.max(0.01, easeOutBack(enter))})`;
  }, turn);
  return (
    <div ref={root} className={`g-logo-tile ${className}`} aria-hidden="true">
      <div ref={body}>
        {SIDES.map((n) => <span key={n} style={{ transform: `translateZ(${-n}px)` }} />)}
        <img src={src} alt="" />
      </div>
    </div>
  );
}
