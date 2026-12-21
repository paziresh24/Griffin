# Motion (formerly Framer Motion)

Checked against `motion` **15.0.3** (React API from `motion/react`) and `motion-v` 2.15 for Vue,
motion.dev docs and upgrade guide, 2026-12-21.

## What it is

The animation library for React (and Vue via motion-v): declarative `motion.*` elements,
enter/exit with `AnimatePresence`, layout and shared-element animation, gestures, springs,
scroll-linked values. The package was renamed from `framer-motion` to `motion` at v12; the React
entry is `motion/react`. v15 (current) loads layout/drag code on demand and adds `inert` to
exiting children.

## When to use / not use

Motion should explain a change, never decorate. Use it for:

- elements entering/leaving (toasts, list items, panels, dialogs driven by your own state);
- layout changes (reordering, expanding cards, a moving tab indicator via `layoutId`);
- direct manipulation (drag, swipe-to-dismiss sheets).

Do not use it for: hover colour changes, focus rings, simple fades on static sites (CSS
transitions / Tailwind `transition-*` and `starting:` do it with no JS); page-wide parallax;
looping attention-seeking animations; anything on a 3D canvas (`threejs.md`).

## Tokens first

Keep motion values in one place and import them; never sprinkle literals.

```ts
// lib/motion.ts
export const duration = { fast: 0.12, base: 0.2, slow: 0.32 };          // seconds
export const ease = { out: [0.22, 1, 0.36, 1], inOut: [0.65, 0, 0.35, 1] } as const;
export const spring = { type: "spring", stiffness: 420, damping: 36 } as const;
```

Mirror the same values as CSS variables (`--duration-base: 200ms`) for CSS transitions so both
worlds match.

## Core idioms

```tsx
"use client";                                   // Next.js: motion needs the client
import { AnimatePresence, motion, MotionConfig } from "motion/react";
import { duration, ease, spring } from "@/lib/motion";

export function Providers({ children }: { children: React.ReactNode }) {
  // reducedMotion="user": transforms and layout animations are disabled when the OS asks;
  // opacity/colour still animate.
  return <MotionConfig reducedMotion="user" transition={{ duration: duration.base, ease: ease.out }}>
    {children}
  </MotionConfig>;
}

export function Notice({ show, children }: { show: boolean; children: React.ReactNode }) {
  return (
    <AnimatePresence initial={false}>
      {show && (
        <motion.div
          key="notice"                              // direct children of AnimatePresence need keys
          initial={{ opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: 8 }}
        >
          {children}
        </motion.div>
      )}
    </AnimatePresence>
  );
}

export function Tabs({ tabs, active, onChange }: TabsProps) {
  return (
    <div role="tablist" className="flex gap-1">
      {tabs.map((t) => (
        <button key={t.id} role="tab" aria-selected={t.id === active}
                onClick={() => onChange(t.id)} className="relative h-9 px-3">
          {t.id === active && (
            <motion.span layoutId="tab-indicator" transition={spring}
                         className="absolute inset-0 rounded-md bg-muted" />
          )}
          <span className="relative">{t.label}</span>
        </button>
      ))}
    </div>
  );
}
```

- **Variants** name states and orchestrate children:
  `variants={{ hidden: { opacity: 0 }, show: { opacity: 1, transition: { staggerChildren: 0.04 } } }}`
  with `initial="hidden" animate="show"` on the parent; children only declare `variants`.
- **Layout:** `layout` animates size/position changes driven by normal React re-renders (change
  `className`/`style`, not animate props). `layout="position"` for elements whose aspect changes
  (images, text). Put `layout` on children too to stop them stretching; set `borderRadius` and
  `boxShadow` via `style` so Motion can correct distortion. `LayoutGroup` syncs siblings that
  re-render separately; `layoutScroll` on scroll containers, `layoutRoot` on fixed ones.
- **AnimatePresence modes:** default (enter and exit overlap), `mode="wait"` (exit finishes
  before enter - for swapping one item), `mode="popLayout"` (exiting element leaves the flow so
  siblings reflow immediately; pair with `layout` on siblings).
- **Gestures:** `whileHover`, `whileTap`, `whileFocus`, `whileInView` (with
  `viewport={{ once: true }}` for reveal-on-scroll), `drag` with `dragConstraints`.
- **Springs** for physical things (drag release, indicators); **tweens with the ease tokens** for
  opacity and colour. Physical properties default to springs.
- **Radix/shadcn overlays:** either keep their CSS `data-state` animations, or pass `forceMount`
  to Portal/Overlay/Content and render them inside `AnimatePresence` with your controlled `open`
  state. Do not do both.

## Reduced motion

Always set `MotionConfig reducedMotion="user"` once near the root. For anything else that moves
(auto-playing carousels, parallax, number tickers), check `useReducedMotion()` and render the
static version. Never rely on motion alone to convey state.

## RTL

`x` is physical. A slide that should come from the reading-start side must flip in RTL:

```tsx
const dir = document.documentElement.dir === "rtl" ? -1 : 1;   // or from your direction context
<motion.div initial={{ x: 24 * dir, opacity: 0 }} animate={{ x: 0, opacity: 1 }} />
```

Drawers and sheets that open from the "end" edge need the same treatment.

## Performance

- Animate `transform` (x, y, scale, rotate) and `opacity`. Animating `width`, `height`, `top`,
  `left`, `box-shadow` or filters triggers layout or paint every frame - use `layout` or
  `scale` instead.
- Bundle: the full `motion` component is ~33 KB. For size-sensitive pages use `LazyMotion` with
  `m` components (~5 KB initial) and load `domAnimation` (or `domMax` for layout/drag) lazily:

```tsx
import { LazyMotion } from "motion/react";
import * as m from "motion/react-m";
const features = () => import("./motion-features").then((r) => r.default); // exports domAnimation
<LazyMotion features={features} strict><m.div animate={{ opacity: 1 }} /></LazyMotion>
```

- `motion/react-sync` is for single-file builds that cannot lazy-load features.
- Stagger lists only while they are short (< ~12 items); long lists animate as one block.
- Tests (v15): exiting elements get `inert`; call `await preloadFeatures()` before asserting
  layout/drag behaviour.

## Vue

`motion-v`: `<motion.div :initial :animate :exit>`, `<AnimatePresence>`, `layout`, `layoutId` -
the same concepts. In Nuxt, `modules: ['motion-v/nuxt']` auto-imports them.

## Anti-patterns and fixes

| Seen | Fix |
| --- | --- |
| `import { motion } from "framer-motion"` in new code | `from "motion/react"` |
| Different durations/eases in every component | Motion tokens in one file |
| Animating `height: "auto"` with JS on every accordion | The primitive's CSS (`--radix-accordion-content-height`) or `layout` |
| Every element fades/slides in on page load | Animate only what changed or what needs attention |
| `AnimatePresence` children without `key` | Stable keys |
| No reduced-motion handling | `MotionConfig reducedMotion="user"` + `useReducedMotion` |
| Slide-in from `x: -24` in an RTL UI | Flip by direction |

## Official docs read

- https://motion.dev/docs/react
- https://motion.dev/docs/react-upgrade-guide
- https://motion.dev/docs/react-layout-animations
- https://motion.dev/docs/react-accessibility
- https://motion.dev/docs/react-reduce-bundle-size
- https://motion.dev/docs/vue
