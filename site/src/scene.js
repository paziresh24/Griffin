// Hero scene: a living network of agents. A hub in the middle (the owner's Griffin), agents around it
// on a sphere, links between them, and small "tasks" travelling along the links. Bloom gives the glow.
import * as THREE from "three";
import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import { RenderPass } from "three/examples/jsm/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/examples/jsm/postprocessing/UnrealBloomPass.js";
import { OutputPass } from "three/examples/jsm/postprocessing/OutputPass.js";

const COLORS = [0xff8a3d, 0x2dd4bf, 0x34d399, 0xf5b45a, 0x7dd3fc];

function glowTexture() {
  const c = document.createElement("canvas");
  c.width = c.height = 128;
  const g = c.getContext("2d");
  const grd = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  grd.addColorStop(0, "rgba(255,255,255,1)");
  grd.addColorStop(0.18, "rgba(255,255,255,.85)");
  grd.addColorStop(0.45, "rgba(255,255,255,.22)");
  grd.addColorStop(1, "rgba(255,255,255,0)");
  g.fillStyle = grd;
  g.fillRect(0, 0, 128, 128);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

function fibonacciSphere(n, r) {
  const pts = [];
  const phi = Math.PI * (3 - Math.sqrt(5));
  for (let i = 0; i < n; i++) {
    const y = 1 - (i / (n - 1)) * 2;
    const rad = Math.sqrt(1 - y * y);
    const th = phi * i;
    pts.push(new THREE.Vector3(Math.cos(th) * rad * r, y * r, Math.sin(th) * rad * r));
  }
  return pts;
}

export function createScene(canvas, { reduced = false } = {}) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: "high-performance" });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.75));
  renderer.setClearColor(0x06070a, 1);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;

  const scene = new THREE.Scene();
  scene.fog = new THREE.FogExp2(0x06070a, 0.055);
  const camera = new THREE.PerspectiveCamera(42, 1, 0.1, 100);
  camera.position.set(0, 0.2, 11);

  const world = new THREE.Group();
  scene.add(world);
  const tex = glowTexture();

  // dust: a faint shell of particles
  {
    const n = 1400;
    const pos = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      const r = 3.4 + Math.random() * 4.5;
      const u = Math.random() * 2 - 1;
      const th = Math.random() * Math.PI * 2;
      const s = Math.sqrt(1 - u * u);
      pos.set([Math.cos(th) * s * r, u * r * 0.7, Math.sin(th) * s * r], i * 3);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    const m = new THREE.PointsMaterial({ size: 0.035, color: 0x9aa7bd, transparent: true, opacity: 0.55, depthWrite: false, sizeAttenuation: true });
    world.add(new THREE.Points(g, m));
  }

  // agents on a sphere + the hub
  const AGENTS = 18;
  const nodes = fibonacciSphere(AGENTS, 3.1).map((p) => p.multiply(new THREE.Vector3(1.15, 0.82, 1.15)));
  const hub = new THREE.Vector3(0, 0, 0);

  const agentSprites = [];
  nodes.forEach((p, i) => {
    const color = new THREE.Color(COLORS[i % COLORS.length]);
    const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, color, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }));
    const s = 0.42 + (i % 3) * 0.08;
    sp.scale.set(s, s, s);
    sp.position.copy(p);
    sp.userData = { base: s, phase: Math.random() * Math.PI * 2 };
    world.add(sp);
    agentSprites.push(sp);
    // a solid core so the node reads as a node, not only a glow
    const core = new THREE.Mesh(new THREE.SphereGeometry(0.055, 16, 16), new THREE.MeshBasicMaterial({ color }));
    core.position.copy(p);
    world.add(core);
  });

  // hub: wire icosahedron + glowing core
  const hubGroup = new THREE.Group();
  const ico = new THREE.Mesh(new THREE.IcosahedronGeometry(0.85, 1), new THREE.MeshBasicMaterial({ color: 0xff8a3d, wireframe: true, transparent: true, opacity: 0.35 }));
  const ico2 = new THREE.Mesh(new THREE.IcosahedronGeometry(1.25, 0), new THREE.MeshBasicMaterial({ color: 0xffb070, wireframe: true, transparent: true, opacity: 0.12 }));
  const hubGlow = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, color: 0xff7a2a, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }));
  hubGlow.scale.set(2.4, 2.4, 2.4);
  const hubCore = new THREE.Mesh(new THREE.SphereGeometry(0.3, 32, 32), new THREE.MeshBasicMaterial({ color: 0xffa25c }));
  hubGroup.add(ico, ico2, hubGlow, hubCore);
  world.add(hubGroup);

  // links: each agent to the hub, and to its two nearest agents
  const edges = [];
  nodes.forEach((p, i) => {
    edges.push([hub, p]);
    const near = nodes
      .map((q, j) => ({ j, d: p.distanceTo(q) }))
      .filter((x) => x.j !== i)
      .sort((a, b) => a.d - b.d)
      .slice(0, 2);
    near.forEach(({ j }) => {
      if (j > i) edges.push([p, nodes[j]]);
    });
  });
  {
    const pos = new Float32Array(edges.length * 6);
    edges.forEach(([a, b], k) => pos.set([a.x, a.y, a.z, b.x, b.y, b.z], k * 6));
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    world.add(new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: 0x5a6a86, transparent: true, opacity: 0.32, depthWrite: false })));
  }

  // orbit rings
  for (const [r, tilt, op] of [[4.6, 1.2, 0.18], [5.6, 1.45, 0.1]]) {
    const ring = new THREE.Mesh(new THREE.TorusGeometry(r, 0.006, 8, 220), new THREE.MeshBasicMaterial({ color: 0xff9a55, transparent: true, opacity: op }));
    ring.rotation.x = tilt;
    world.add(ring);
  }

  // tasks travelling along links
  const PULSES = 34;
  const pulses = [];
  for (let i = 0; i < PULSES; i++) {
    const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, color: COLORS[i % 3], transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }));
    sp.scale.set(0.22, 0.22, 0.22);
    world.add(sp);
    pulses.push({ sp, e: edges[(Math.random() * edges.length) | 0], t: Math.random(), v: 0.18 + Math.random() * 0.35, dir: Math.random() > 0.5 ? 1 : -1 });
  }

  const composer = new EffectComposer(renderer);
  composer.addPass(new RenderPass(scene, camera));
  const bloom = new UnrealBloomPass(new THREE.Vector2(1, 1), 0.95, 0.65, 0.12);
  composer.addPass(bloom);
  composer.addPass(new OutputPass());

  const state = { mx: 0, my: 0, tx: 0, ty: 0, progress: 0, running: true, visible: true };
  const onMove = (e) => {
    const p = e.touches ? e.touches[0] : e;
    state.tx = (p.clientX / window.innerWidth - 0.5) * 2;
    state.ty = (p.clientY / window.innerHeight - 0.5) * 2;
  };
  window.addEventListener("pointermove", onMove, { passive: true });

  function resize() {
    const w = canvas.clientWidth || window.innerWidth;
    const h = canvas.clientHeight || window.innerHeight;
    renderer.setSize(w, h, false);
    composer.setSize(w, h);
    camera.aspect = w / h;
    // keep the network to the side of the copy on wide screens, centred on narrow ones
    const wide = w > 980;
    world.position.x = wide ? -3.2 : 0;
    world.position.y = wide ? 0 : -1.2;
    camera.position.z = wide ? 11 : 13.5;
    camera.updateProjectionMatrix();
  }
  resize();
  window.addEventListener("resize", resize);

  const clock = new THREE.Clock();
  const tmp = new THREE.Vector3();
  function frame() {
    const dt = Math.min(clock.getDelta(), 0.05);
    const t = clock.elapsedTime;
    state.mx += (state.tx - state.mx) * 0.04;
    state.my += (state.ty - state.my) * 0.04;
    world.rotation.y = t * 0.06 + state.mx * 0.35;
    world.rotation.x = 0.15 + state.my * 0.18;
    ico.rotation.y = t * 0.3;
    ico.rotation.x = t * 0.17;
    ico2.rotation.y = -t * 0.12;
    hubGlow.scale.setScalar(2.3 + Math.sin(t * 1.6) * 0.18);
    agentSprites.forEach((s) => s.scale.setScalar(s.userData.base * (1 + Math.sin(t * 2 + s.userData.phase) * 0.18)));
    pulses.forEach((p) => {
      p.t += p.v * dt;
      if (p.t >= 1) {
        p.t = 0;
        p.e = edges[(Math.random() * edges.length) | 0];
        p.dir = Math.random() > 0.5 ? 1 : -1;
      }
      const [a, b] = p.e;
      const k = p.dir > 0 ? p.t : 1 - p.t;
      tmp.copy(a).lerp(b, k);
      p.sp.position.copy(tmp);
      p.sp.material.opacity = Math.sin(p.t * Math.PI);
    });
    // scroll: the camera drifts back and the scene dims as the hero leaves
    camera.position.y = 0.2 - state.progress * 1.5;
    bloom.strength = 0.95 - state.progress * 0.5;
    composer.render();
  }

  let raf = 0;
  function loop() {
    raf = requestAnimationFrame(loop);
    if (state.running && state.visible) frame();
  }
  if (reduced) frame();
  else loop();

  const io = new IntersectionObserver(([e]) => (state.visible = e.isIntersecting), { threshold: 0 });
  io.observe(canvas);
  document.addEventListener("visibilitychange", () => (state.running = !document.hidden));

  return {
    setProgress(p) {
      state.progress = p;
      if (reduced) frame();
    },
    dispose() {
      cancelAnimationFrame(raf);
      io.disconnect();
      window.removeEventListener("resize", resize);
      window.removeEventListener("pointermove", onMove);
      renderer.dispose();
    },
  };
}
