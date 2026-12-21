# three.js, react-three-fiber and drei

Checked against `three` **0.188.0** (r188), `@react-three/fiber` **9.8.2** (pairs with React 19;
v10 is alpha), `@react-three/drei` **10.7.9**, threejs.org docs/llms.txt and manual,
r3f.docs.pmnd.rs, 2026-12-21.

## When 3D is justified

3D costs hundreds of KB of JS, GPU time, battery, and accessibility work. Use it only when depth
or direct manipulation is the point:

- a product the user rotates, configures or inspects (furniture, hardware, packaging);
- spatial data (maps, buildings, molecules, point clouds);
- an interactive showcase where the 3D piece *is* the content.

Not justified: a decorative background blob, a spinning logo, "make the hero more premium". Use
an image, a video loop, SVG or CSS gradients instead. If in doubt, propose the static option with
the 3D one as the alternative, and say what the 3D costs.

## Which API

- **React 19 project:** `@react-three/fiber@9` + `@react-three/drei@10`. R3F renders three.js
  objects as JSX (`<mesh>` = `new THREE.Mesh()`), outside React's DOM reconciliation, with no
  per-frame React overhead if you mutate refs. R3F 8 is for React 18 - match the major.
- **Vanilla / non-React:** `three` directly. ES modules:
  `import * as THREE from "three"` and addons from `"three/addons/..."`
  (`three/addons/controls/OrbitControls.js`). No old global `<script>` builds.
- **Renderer:** `WebGLRenderer` is the default and most compatible. `WebGPURenderer`
  (`import * as THREE from "three/webgpu"`, `await renderer.init()`, falls back to WebGL 2) when you
  need TSL node materials, compute, or the new post-processing pipeline. With WebGPURenderer,
  write custom shading in TSL (`three/tsl`) with `Mesh*NodeMaterial`, not raw GLSL strings.

## Minimal scene (R3F)

```tsx
"use client";
import { Canvas } from "@react-three/fiber";
import { Environment, OrbitControls, useGLTF, ContactShadows } from "@react-three/drei";
import { Suspense } from "react";

function Model() {
  const { scene } = useGLTF("/models/chair.glb");     // cached; Draco/Meshopt-compressed asset
  return <primitive object={scene} />;
}
useGLTF.preload("/models/chair.glb");

export default function Viewer() {
  return (
    <div className="relative aspect-square w-full rounded-lg bg-muted">
      <Canvas frameloop="demand" dpr={[1, 2]} camera={{ position: [2, 1.5, 3], fov: 40 }}
              aria-label="مدل سه‌بعدی صندلی؛ برای چرخاندن بکشید">
        <Suspense fallback={null}>
          <Model />
          <Environment preset="studio" />
          <ContactShadows position={[0, -0.01, 0]} opacity={0.4} blur={2} />
        </Suspense>
        <OrbitControls enablePan={false} makeDefault />
      </Canvas>
    </div>
  );
}
```

Load it lazily so the page does not pay for three.js up front
(`const Viewer = lazy(() => import("./viewer"))`, or `next/dynamic` with `ssr: false` inside a client
component), and show a static poster image until it is ready.

## Vanilla basics

```js
import * as THREE from "three";
const renderer = new THREE.WebGLRenderer({ antialias: true, canvas });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
const camera = new THREE.PerspectiveCamera(40, 1, 0.1, 100);
function resize() {                                  // size from CSS, not window
  const { clientWidth: w, clientHeight: h } = renderer.domElement;
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
}
renderer.setAnimationLoop(() => renderer.render(scene, camera));  // or render on demand
```

## Performance budget (set before building)

- Draw calls: a few hundred at most; use instancing (`<instancedMesh>`, drei `<Instances>`) for
  repeated objects, merge static geometry.
- Pixel ratio capped at 2 (`dpr={[1, 2]}`); lower it while moving (R3F `performance` regress or
  drei `AdaptiveDpr`, `PerformanceMonitor`).
- `frameloop="demand"` for viewers that are still most of the time; call `invalidate()` after
  changes R3F cannot see.
- Assets: glTF/GLB only, compressed (Draco or Meshopt geometry, KTX2 textures), textures at the
  size they are displayed (1-2K, not 8K). Target a few MB total for a product viewer.
- Shadows are expensive: prefer baked shadows or `ContactShadows`; one shadow-casting light max.
- LOD for large scenes (drei `<Detailed distances={[0, 10, 20]}>`), nested Suspense to show a
  low-poly model first.

## R3F rules that prevent jank

- Never `setState` per frame or on pointer move. Mutate refs in `useFrame((state, delta) => ...)`
  and scale by `delta` so speed is frame-rate independent.
- Do not allocate in the loop (`new Vector3()` inside `useFrame`); create once and reuse.
- Share geometries and materials (`useMemo` or module scope); `useLoader`/`useGLTF`/`useTexture`
  cache assets.
- Keep objects mounted and toggle `visible` instead of mounting/unmounting (mount compiles
  shaders).
- Expensive React updates go in `startTransition`.

## Disposal (vanilla, and anything you create imperatively in R3F)

three.js does not free GPU memory when you remove an object. Call `dispose()` on geometries,
materials, textures (and `ImageBitmap.close()` for bitmap sources), render targets, controls,
post-processing passes and, on teardown, the renderer. Removing a mesh from the scene does not
dispose its geometry or material. Check `renderer.info.memory` / `renderer.info.render` for leaks
and draw calls. R3F disposes objects it created declaratively when they unmount.

## Design integration

- The canvas sits inside a normal tokenised layout: size it with CSS (aspect ratio, container),
  match the background to `--background`/`--muted`, overlay UI (buttons, labels) is regular
  HTML using the kit, not 3D text.
- Colour management: keep three's default sRGB output; set colour textures' `colorSpace` to
  `THREE.SRGBColorSpace` (glTF loaders do this) so brand colours match the CSS.
- Accessibility: a text alternative describing the object (`aria-label` on the canvas wrapper
  or adjacent text), keyboard alternatives for essential interactions (buttons to rotate/reset),
  and `prefers-reduced-motion` stops auto-rotation.
- Touch: `OrbitControls` must not trap page scroll on mobile - disable zoom on scroll or require
  a tap-to-interact overlay.

## Anti-patterns and fixes

| Seen | Fix |
| --- | --- |
| `<script src=".../three.min.js">` or `THREE.OrbitControls` globals | ES modules, `three/addons/...` |
| A 3D hero that only spins | A static image or video; 3D only with a reason |
| `setState` in `useFrame` | Ref mutation with `delta` |
| Uncompressed 30 MB GLB | Draco/Meshopt + KTX2, sized textures |
| Canvas imported into the main bundle | Lazy-load + poster |
| Leaking scenes on route change | `dispose()` everything you created; check `renderer.info` |
| GLSL `onBeforeCompile` hacks with WebGPURenderer | TSL node materials |

## Official docs read

- https://threejs.org/docs/llms.txt (r188 guidance: import maps, renderer choice, TSL)
- three.js manual: how-to-dispose-of-objects, responsive (https://threejs.org/manual/)
- https://r3f.docs.pmnd.rs/getting-started/introduction
- https://r3f.docs.pmnd.rs/advanced/pitfalls , https://r3f.docs.pmnd.rs/advanced/scaling-performance
- https://drei.docs.pmnd.rs/getting-started/introduction
