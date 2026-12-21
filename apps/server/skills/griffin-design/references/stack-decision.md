# Stack decision

Checked against the current releases on 2026-12-21: React 19.3, Next.js 16.5, Nuxt 4.7 / Vue 3.5,
Astro 7.5, Vite 8.4, Tailwind CSS 4.3, shadcn CLI 4.24, radix-ui 1.9, Radix Themes 3.3,
HeroUI 3.2, Reka UI 2.12, shadcn-vue 2.9, Motion 15 (`motion`), motion-v 2.15, three r188,
@react-three/fiber 9.8, @react-three/drei 10.7, lucide-react / @lucide/vue 1.94.

## Rule 1 - an existing project follows what is installed

1. Read `package.json` and the lockfile. Write down framework, component layer, styling, icons,
   motion, and their major versions.
2. Build with those. A project with `radix-ui` + Tailwind gets Radix + Tailwind components, even
   if you would have picked HeroUI for a new one.
3. Add a library only with a written one-line reason that names the missing capability
   ("no date picker in the kit; adding react-day-picker, which the shadcn Calendar wraps").
   Never add a second component library, a second icon set or a second animation library.
4. If the project has no component kit yet but has the headless library installed, the first
   job is to create `components/ui/` on that library (see `SKILL.md` step 3), not to keep
   styling one-offs.

## Rule 2 - a new project picks from this table and writes the reason

| Project kind | Framework | Component layer | Styling | Icons | Motion | Notes |
| --- | --- | --- | --- | --- | --- | --- |
| Internal admin, dashboard, back-office SPA behind login | React + Vite | shadcn/ui (Radix base) | Tailwind 4 | lucide-react | motion (sparingly) | No SEO need, so no SSR cost. Data tables, forms, dialogs dominate: shadcn has them. |
| Product web app that also needs public, indexable pages | Next.js App Router | shadcn/ui | Tailwind 4 | lucide-react | motion | Server Components keep JS small on public pages; client islands for the app. |
| Marketing site, landing page | Astro (static) or Next.js | A few shadcn components, or plain HTML + Tailwind | Tailwind 4 | lucide | CSS transitions; motion only in islands | Mostly static content: ship almost no JS. Astro islands when only a form or a carousel is interactive. |
| Content site, blog, magazine | Astro | Minimal; typography first | Tailwind 4 (+ typography styles) | lucide | CSS only | Markdown/MDX collections, image optimisation, zero JS by default. |
| Documentation | Astro (Starlight) or Next.js + MDX | The docs theme's components | Tailwind 4 / theme | lucide | none | Search, sidebar, code blocks matter more than custom visuals. |
| E-commerce storefront | Next.js App Router | shadcn/ui or HeroUI | Tailwind 4 | lucide | motion for cart/sheet transitions | SSR for product pages and SEO; image optimisation; fast first paint on mobile. |
| Mobile-first web app / PWA | React + Vite (or Next.js if SEO) | HeroUI (touch-friendly React Aria behaviour) or shadcn/ui | Tailwind 4 | lucide-react | motion (gestures, sheets) | Tap targets 44 px, bottom sheets (Drawer), safe-area insets. |
| Vue team / Vue codebase | Nuxt 4 (SSR) or Vue + Vite (SPA) | shadcn-vue on Reka UI, or Reka UI directly | Tailwind 4 | @lucide/vue | motion-v | Same decision logic as React rows: SSR only if pages must be indexed. |
| 3D or interactive showcase | React + Vite or Next.js (client island) | shadcn/ui for the surrounding UI | Tailwind 4 | lucide-react | motion for UI, three for the scene | three.js via @react-three/fiber + drei. Justify 3D first (`stack/threejs.md`). |
| Quick prototype to test an idea | React + Vite | shadcn/ui | Tailwind 4 | lucide-react | none until needed | Still tokens + primitives: prototypes become products. |

## The layers, one by one

### Framework

- **React + Vite** - default for anything behind login. Fast dev server, no server runtime to
  host, static output. Not for pages that must rank in search or render before JS loads.
- **Next.js App Router** - when you need server rendering, SEO, streaming, server-side data
  access, or a backend-for-frontend in the same repo. Costs a Node (or adapter) runtime and the
  server/client component discipline (`stack/nextjs.md`). Not for a pure internal SPA.
- **Nuxt 4** - the Vue equivalent of Next.js. Choose it when the team writes Vue
  (`stack/nuxt.md`).
- **Astro** - content-first, ships zero JS by default, React/Vue islands for the interactive
  parts. Not for app-like UIs with lots of shared client state.

### Component layer (all are headless-behaviour + your tokens)

- **shadcn/ui** - copies component source into your repo (`components/ui`) built on a headless
  base (Radix, Base UI or React Aria - chosen at `init`). You own the code, so it follows your
  tokens exactly. Default for React. See `stack/shadcn.md`.
- **Radix Primitives** (`radix-ui`) - the unstyled behaviour layer. Use directly when the
  project already has its own styled kit or when shadcn's look is not wanted. `stack/radix.md`.
- **Radix Themes** (`@radix-ui/themes`) - a pre-styled library with its own token system
  (`<Theme accentColor radius scaling>`). Good for fast internal tools where its look is
  acceptable. Not when a custom brand look is required, and do not mix it with Tailwind-styled
  shadcn components on one screen.
- **HeroUI v3** (`@heroui/react` + `@heroui/styles`) - styled, compound components on React Aria
  and Tailwind 4, no provider needed. Good for mobile-first and touch-heavy UIs and when you want
  polished defaults without owning the source. `stack/heroui.md`.
- **Reka UI** (Vue, formerly Radix Vue) and **shadcn-vue** (copy-in components on Reka UI) - the
  Vue counterparts of Radix and shadcn/ui.

### Styling

- **Tailwind CSS 4** everywhere, CSS-first: `@import "tailwindcss"` and tokens in `@theme`. No
  `tailwind.config.js` unless an old plugin needs it. `stack/tailwind.md`.
- Plain CSS custom properties are the source of truth for tokens in any case; Tailwind only maps
  them to utilities.

### Icons

- **Lucide** (`lucide-react`, `@lucide/vue`) - one icon set per project. Brand logos are not in
  Lucide 1; use the brand's own SVG. `stack/lucide.md`.

### Motion

- **motion** (formerly Framer Motion), imported from `motion/react` - React UI motion: enter/exit,
  layout, shared elements, gestures. `stack/motion.md`.
- **motion-v** - the Vue port with the same model (`<motion.div>`, `AnimatePresence`, `layout`).
  `@vueuse/motion` still exists but sees little development; prefer motion-v for new Vue work.
- **CSS transitions** are enough for hover/focus/colour changes and simple reveals; use them
  first on static sites.
- **View Transitions** (React 19.3 `<ViewTransition>`, Astro, Nuxt) for page-level transitions.

### 3D

- **three.js** directly in vanilla or non-React projects; **@react-three/fiber 9 + drei 10** in
  React 19 projects. `stack/threejs.md`. Load the scene lazily, never in the main bundle of a
  page whose main job is not 3D.

## Cross-cutting considerations

- **Bundle:** a dashboard can afford ~200 KB of JS; a landing page should ship close to none.
  Motion's full `motion` component is ~33 KB; `LazyMotion` + `m` starts at ~5 KB. three.js is
  hundreds of KB before assets - always code-split it.
- **SSR:** headless libraries render on the server, but anything that measures the DOM, reads
  `window`, or animates must be a client component (Next.js `'use client'`, Nuxt
  `<ClientOnly>`). Keep those leaves small.
- **RTL:** Radix (`Direction.Provider`), Reka UI (`ConfigProvider dir`), React Aria/HeroUI
  (locale-driven) and shadcn (`--rtl`, `migrate rtl`) all support RTL; Tailwind 4 has logical
  utilities and `rtl:`/`ltr:` variants. Plan RTL at the start (`rtl-persian.md`).
- **Fonts:** self-host (`next/font`, `@nuxt/fonts`, Fontsource). For Persian, Vazirmatn variable.

## Write the decision like this

```
Stack: React 19 + Vite, shadcn/ui (radix base), Tailwind 4, lucide-react, motion.
Why: internal dashboard behind login - no SEO, so no SSR; shadcn gives Dialog/Table/Form
primitives we can theme with our tokens; motion only for sheet and list transitions.
```

## Official sources read

- https://nextjs.org/blog , https://react.dev/blog , https://tailwindcss.com/blog/tailwindcss-v4-3
- https://ui.shadcn.com/docs/cli , https://www.radix-ui.com/themes/docs/overview/getting-started
- https://heroui.com/docs/react/getting-started , https://reka-ui.com/docs/overview/getting-started
- https://motion.dev/docs/vue , https://motion.dev/docs/react-reduce-bundle-size
- https://r3f.docs.pmnd.rs/getting-started/introduction , https://threejs.org/docs/llms.txt
- https://lucide.dev/guide/version-1 , https://nuxt.com/llms.txt
