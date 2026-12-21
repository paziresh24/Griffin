# Next.js (App Router)

Checked against Next.js **16.5.3** (blog: 16.0 on 2025-10-21, 16.5 on 2026-12-02; webpack
support to be removed in 17, Turbopack is the default bundler), docs pages updated 2026-11/12,
2026-12-21.

## What it is

A React framework with file-based routing in `app/`, React Server Components by default,
streaming, Server Functions (Actions), built-in image and font optimisation, and Proxy (the
request hook formerly called Middleware). Pairs with React 19.x.

## When to use / not use

- Use when pages must be server-rendered or indexed (marketing + app in one repo, storefronts,
  public profiles), or when the UI needs server-side data access without a separate API.
- Do not use for a pure internal SPA behind login; React + Vite is simpler to build and host.

## Core idioms

**Files:** `app/layout.tsx` (root layout, owns `<html>` and `<body>`), `app/page.tsx`,
`app/(group)/...` for route groups, `loading.tsx` (Suspense fallback), `error.tsx` (client
error boundary), `not-found.tsx`, `route.ts` (route handlers), `proxy.ts` at the project root
(or in `src/`).

**Server by default, client at the leaves.** Pages and layouts are Server Components. Add
`'use client'` only to the files that need state, effects, event handlers or browser APIs;
everything they import becomes client code, so keep them small.

```tsx
// app/projects/[id]/page.tsx  (Server Component)
import { getProject } from "@/lib/data";
import { StarButton } from "./star-button";

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;                    // params is a Promise
  const project = await getProject(id);
  return (
    <main className="mx-auto max-w-3xl p-6">
      <h1 className="text-2xl font-semibold">{project.name}</h1>
      <StarButton count={project.stars} />        {/* pass only the fields it needs */}
    </main>
  );
}
```

```tsx
// app/projects/[id]/star-button.tsx
"use client";
import { useState } from "react";
import { Button } from "@/components/ui/button";

export function StarButton({ count }: { count: number }) {
  const [n, setN] = useState(count);
  return <Button variant="secondary" onClick={() => setN(n + 1)}>{n}</Button>;
}
```

- Server Components can be passed into Client Components as `children` (a modal that renders a
  server-fetched cart).
- Context providers (theme, direction, toasts) are Client Components that wrap `{children}` -
  as deep in the tree as possible.
- A third-party component that uses hooks but lacks `'use client'` gets a one-line client
  wrapper file that re-exports it.
- `import "server-only"` in modules that hold secrets; only `NEXT_PUBLIC_*` env vars reach the
  browser.
- Props crossing the boundary must be serialisable.

**Fonts** - self-hosted, no layout shift; expose as a CSS variable and map it in Tailwind:

```tsx
// app/layout.tsx
import { Vazirmatn } from "next/font/google";
import "./globals.css";

const vazirmatn = Vazirmatn({ subsets: ["arabic", "latin"], variable: "--font-vazirmatn" });

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="fa" dir="rtl" className={vazirmatn.variable} suppressHydrationWarning>
      <body className="bg-background text-foreground antialiased">{children}</body>
    </html>
  );
}
```

```css
/* app/globals.css */
@import "tailwindcss";
@theme inline { --font-sans: var(--font-vazirmatn), ui-sans-serif, system-ui; }
```

`suppressHydrationWarning` on `<html>` is only needed when an inline script sets the theme
class before hydration.

**Images:** `next/image` with explicit `width`/`height` (or `fill` + a sized parent) and a
meaningful `alt`; `priority` only for the LCP image.

**Loading and errors:** a `loading.tsx` with a skeleton that matches the page layout; an
`error.tsx` with a retry button (`reset()`); `not-found.tsx` styled like the app.

**Data mutations:** Server Functions (`'use server'`) called from `<form action>` with
`useActionState` for pending/error state.

**Caching:** Next 16 has Cache Components (`'use cache'`, `cacheLife`, `cacheTag`). Read the
installed version's caching docs before relying on any caching behaviour; do not assume the
Next 14 `fetch` caching defaults.

**Proxy:** `proxy.ts` exporting `proxy(request)` (or a default export) and an optional
`config.matcher`. Use it for redirects, rewrites and headers - not for slow data fetching or as
the only authorisation check.

## Anti-patterns and fixes

| Seen | Fix |
| --- | --- |
| `'use client'` at the top of `layout.tsx` or a whole page | Push it down to the interactive leaf |
| `params.id` accessed synchronously | `const { id } = await params` |
| `middleware.ts` in a 16.x project | `proxy.ts` with `export function proxy` |
| `<img>` with no size for content images | `next/image` with dimensions |
| Google Fonts `<link>` in the head | `next/font` |
| Fetching in `useEffect` on a page that could be a Server Component | Fetch in the Server Component |
| Passing whole DB records to client components | Pass only the fields used |
| A provider wrapping `<html>` | Wrap `{children}` inside `<body>` |

## RTL / a11y

Set `lang` and `dir` on `<html>` in the root layout (per locale if the app is multilingual).
Portalled primitives inherit direction from a provider, not from the DOM position - add the
library's direction provider in a client component near the root (`rtl-persian.md`).

## Bundle / perf

Every `'use client'` file and its imports ship to the browser. Check the bundle analyzer
(16.1+) after adding client libraries; load heavy ones (charts, three.js, editors) with
`next/dynamic` inside a client component.

## Official docs read

- https://nextjs.org/docs/app/getting-started/server-and-client-components
- https://nextjs.org/docs/app/getting-started/fonts
- https://nextjs.org/docs/app/getting-started/proxy
- https://nextjs.org/blog (release list through 16.5)
- https://tailwindcss.com/docs/installation/framework-guides/nextjs
