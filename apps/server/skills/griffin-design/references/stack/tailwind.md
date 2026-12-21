# Tailwind CSS 4

Checked against Tailwind CSS **4.3.5** (docs header "v4.3"), 2026-12-21.

## What it is

A utility-first CSS framework compiled from your source. Version 4 is configured **in CSS**:
`@import "tailwindcss"` plus `@theme` blocks. There is no `tailwind.config.js` by default and no
`content` array - sources are detected automatically. Every theme value is also emitted as a CSS
custom property, so tokens are usable from plain CSS and JS.

## When to use / not use

- Use: any React, Vue, Astro or plain-HTML project; it is the styling layer of shadcn/ui,
  shadcn-vue and HeroUI v3.
- Do not add it to a project that already styles everything with CSS Modules or a CSS-in-JS
  system unless asked; follow the installed approach.
- Do not mix a v3 `tailwind.config.js` mindset into a v4 project (no `theme.extend`, no
  `darkMode: "class"` - those are CSS directives now).

## Install

- Vite: `npm install tailwindcss @tailwindcss/vite`, add `tailwindcss()` to `plugins` in
  `vite.config.ts`, and put `@import "tailwindcss";` in the main CSS file.
- Next.js: `npm install tailwindcss @tailwindcss/postcss postcss`, a `postcss.config.mjs` with
  `plugins: { "@tailwindcss/postcss": {} }`, and `@import "tailwindcss";` in `app/globals.css`.
- Nuxt: `@tailwindcss/vite` under `vite.plugins` in `nuxt.config.ts`, CSS at
  `app/assets/css/main.css`, registered in `css: [...]`.

## Tokens with `@theme`

Each namespace generates utilities: `--color-*` (bg/text/border/fill...), `--font-*`, `--text-*`
(font size), `--font-weight-*`, `--leading-*`, `--tracking-*`, `--radius-*`, `--shadow-*`,
`--ease-*`, `--animate-*`, `--breakpoint-*`, `--container-*`. Spacing is one base value,
`--spacing` (0.25rem by default); `p-4` is `calc(var(--spacing) * 4)`.

Semantic tokens that switch with the theme live as plain variables and are mapped with
`@theme inline` (so the utility references the variable, not a frozen value):

```css
@import "tailwindcss";
@custom-variant dark (&:where(.dark, .dark *));

:root {
  --background: oklch(0.99 0 0);
  --foreground: oklch(0.21 0.01 260);
  --muted: oklch(0.96 0.005 260);
  --muted-foreground: oklch(0.52 0.01 260);
  --border: oklch(0.91 0.005 260);
  --primary: oklch(0.55 0.17 255);
  --primary-foreground: oklch(0.99 0 0);
  --ring: oklch(0.55 0.17 255);
  --radius: 0.625rem;
}
.dark {
  --background: oklch(0.17 0.01 260);
  --foreground: oklch(0.96 0 0);
  --muted: oklch(0.24 0.01 260);
  --muted-foreground: oklch(0.72 0.01 260);
  --border: oklch(0.3 0.01 260);
  --primary: oklch(0.68 0.15 255);
  --primary-foreground: oklch(0.17 0.01 260);
  --ring: oklch(0.68 0.15 255);
}

@theme inline {
  --color-background: var(--background);
  --color-foreground: var(--foreground);
  --color-muted: var(--muted);
  --color-muted-foreground: var(--muted-foreground);
  --color-border: var(--border);
  --color-primary: var(--primary);
  --color-primary-foreground: var(--primary-foreground);
  --color-ring: var(--ring);
  --radius-sm: calc(var(--radius) - 4px);
  --radius-md: calc(var(--radius) - 2px);
  --radius-lg: var(--radius);
}

@theme {
  --font-sans: "Vazirmatn Variable", ui-sans-serif, system-ui, sans-serif;
  --ease-out-soft: cubic-bezier(0.22, 1, 0.36, 1);
  --animate-fade-in: fade-in 200ms var(--ease-out-soft);
  @keyframes fade-in { from { opacity: 0 } to { opacity: 1 } }
}
```

- To forbid the default palette (so nobody can write `bg-blue-500`), reset the namespace:
  `@theme { --color-*: initial; ... }` and declare only your roles.
- `@theme static` emits every variable even if unused (useful when JS reads them).
- Reference tokens in custom CSS with `var(--color-primary)`, in arbitrary values with
  `rounded-[calc(var(--radius-lg)-1px)]`, and in JS with the variable string.

## Dark mode

Default is `prefers-color-scheme`. For a toggle, override the variant once:
`@custom-variant dark (&:where(.dark, .dark *));` (class) or
`@custom-variant dark (&:where([data-theme=dark], [data-theme=dark] *));` (attribute). Set the
class in an inline `<head>` script before paint to avoid a flash. With semantic tokens most
components need no `dark:` utilities at all - that is the goal.

## RTL and logical utilities

| Physical (avoid) | Logical (use) |
| --- | --- |
| `ml-* mr-*` | `ms-* me-*` |
| `pl-* pr-*` | `ps-* pe-*` |
| `left-* right-*` | `inset-s-* inset-e-*` (4.2+; `start-*`/`end-*` are deprecated) |
| `text-left text-right` | `text-start text-end` |
| `border-l border-r` | `border-s border-e` |
| `rounded-l-* rounded-r-*` | `rounded-s-* rounded-e-*` (`rounded-ss/se/es/ee` for corners) |
| `float-left` | `float-start` |

4.2 also added block-axis forms: `pbs-* pbe-* mbs-* mbe-*`, `inset-bs-* inset-be-*`,
`inline-* block-*` sizes. `space-x-*` and `divide-x-*` follow direction in v4, but prefer `gap-*`.

`rtl:` and `ltr:` variants exist for the few things that cannot be logical - mirroring a
directional icon (`rtl:-scale-x-100`), a translate that should flip
(`ltr:translate-x-full rtl:-translate-x-full`). Use them only in bidirectional apps.

## Useful v4 idioms

- State variants: `aria-expanded:`, `data-[state=open]:`, `data-active:`, `group-hover:`,
  `peer-invalid:`, `has-checked:`, `not-disabled:`, `inert:`, `in-focus:`.
- `starting:` (`@starting-style`) for enter transitions without JS:
  `transition-opacity opacity-100 starting:opacity-0`.
- Container queries: `@container` on the parent, `@md:flex-row` on children - prefer them for
  components that live in panels of varying width.
- `motion-safe:` / `motion-reduce:` for any animation utility.
- `size-10` sets width and height; `tabular-nums` for numbers in tables; 4.3 adds
  `scrollbar-thin`, `scrollbar-thumb-*`, `scrollbar-gutter-stable`.
- `@variant dark { ... }` and stacked `@variant hover:focus { ... }` inside custom CSS.

## Anti-patterns and fixes

| Seen | Fix |
| --- | --- |
| `bg-[#1e293b]`, `text-[15px]`, `p-[13px]` | A token, or the nearest scale step |
| `bg-white dark:bg-slate-900` repeated in every component | One semantic token `bg-background` |
| A `tailwind.config.js` created in a v4 project | `@theme` in CSS |
| `@apply` chains recreating components in CSS | A React/Vue component with variants |
| `ml-2` / `left-0` / `text-left` | `ms-2` / `inset-s-0` / `text-start` |
| `transition-all duration-[250ms]` | `transition-[opacity,transform]` with a motion token |
| Long `className` strings duplicated across files | A primitive in `components/ui` with `cva`/`tv` variants |
| String-built class names (`"bg-" + color`) | Full class names in a lookup map (the scanner reads source text) |

## Bundle / perf

Output contains only the utilities found in source; typical apps ship 10-40 KB of CSS gzipped.
Dynamic class construction breaks detection and silently drops styles.

## Official docs read

- https://tailwindcss.com/docs/theme
- https://tailwindcss.com/docs/dark-mode
- https://tailwindcss.com/docs/hover-focus-and-other-states
- https://tailwindcss.com/docs/padding , https://tailwindcss.com/docs/top-right-bottom-left ,
  https://tailwindcss.com/docs/border-radius , https://tailwindcss.com/docs/scale
- https://tailwindcss.com/blog/tailwindcss-v4-3 (v4.2 and v4.3 changes)
- https://tailwindcss.com/docs/installation/using-vite , .../framework-guides/nextjs , .../nuxt
