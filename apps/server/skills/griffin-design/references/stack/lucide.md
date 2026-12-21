# Lucide icons

Checked against `lucide-react` and `@lucide/vue` **1.94.0** (Lucide 1.x), lucide.dev guides and
the published type definitions, 2026-12-21.

## What it is

A consistent open-source icon set (24 x 24 grid, 2 px stroke, round caps) shipped as
tree-shakeable components: `lucide-react`, `@lucide/vue` (renamed from `lucide-vue-next`),
`@lucide/svelte`, `@lucide/angular`, and the vanilla `lucide` package. Lucide 1 removed brand
logos, hides icons from assistive tech by default (`aria-hidden="true"`), dropped UMD builds and
added a context provider for defaults.

## When to use / not use

- Default icon set for new projects and the default in shadcn/ui.
- One icon set per product. If the project uses another set already, keep it.
- Brand logos (GitHub, Telegram, Google): not in Lucide 1 - use the brand's official SVG.
- Illustrations, spot graphics, empty-state art: not icons; use proper illustrations or none.

## Core idioms

```tsx
import { ChevronLeft, Plus, Trash } from "lucide-react";   // named imports tree-shake

<Button><Plus aria-hidden className="size-4" />افزودن</Button>
```

- **Size with the type scale,** not ad-hoc numbers: `size-4` (16 px) next to `text-sm`, `size-5`
  next to `text-base`, `size-6` for standalone toolbar icons. The `size` prop (default 24) also
  works; prefer the class so tokens control it.
- **Colour inherits** (`currentColor`): set `text-muted-foreground` on the icon or its parent.
  Never pass hex values to `color`.
- **Stroke:** keep the default 2 for UI. `strokeWidth={1.5}` only as a product-wide decision (set
  it once with the provider). `nonScalingStroke` keeps stroke width constant when icons are
  scaled (`absoluteStrokeWidth` is the deprecated name).
- **Global defaults** once at the root:

```tsx
import { LucideProvider } from "lucide-react";
<LucideProvider size={16} strokeWidth={2}>{app}</LucideProvider>
```

  Vue: `setLucideProps({ size: 16 })` from `@lucide/vue`.
- **Dynamic icon by name** (`lucide-react/dynamic`'s `DynamicIcon`) only when names come from
  data; it loads icons lazily and is heavier than static imports.

## Accessibility

- Decorative icon next to text: nothing to do (hidden by default).
- **Icon-only button:** put the accessible name on the button, not the icon:

```tsx
<button type="button" aria-label="حذف" className="grid size-10 place-items-center rounded-md">
  <Trash className="size-5" />
</button>
```

  Visually hidden text inside the button works too (and is often more robust). A tooltip is a
  bonus, not the name.
- Icon that carries meaning alone (a status icon in a table cell): give the icon or its wrapper
  an accessible label, or add visible text.
- Never use colour or an icon as the only signal of state; pair with text.

## RTL mirroring

Mirror only icons whose meaning is directional in reading order:

| Mirror in RTL | Do not mirror |
| --- | --- |
| back/forward arrows, chevrons used for next/previous or "go into" | media play/pause/skip (time direction is not reading direction) |
| `ArrowLeft/Right`, `ChevronLeft/Right`, `ChevronsLeft/Right` used for navigation | checkmarks, `X`, plus, minus |
| `Undo`/`Redo` (also swap meaning order), `Reply`, `Forward`/`Send` arrows | clocks, refresh/rotate, search magnifier |
| text-align / indent / list icons (`TextAlignStart`, `ListIndentIncrease`) | logos, charts' axes, phone, camera, user |
| `LogIn`/`LogOut`, `ExternalLink` arrow, sidebar open/close (`PanelLeft*`) | slashes in "no" icons, numbers, music notes |

```tsx
<ChevronLeft className="size-4 rtl:-scale-x-100" aria-hidden />   // points "back" in both directions
```

Better still, name by meaning: a `BackIcon` wrapper that picks the right glyph from the
direction context, so screens never think about it. `rtl:rotate-180` also works for symmetric
arrows but flips them vertically; prefer the mirror.

## Anti-patterns and fixes

| Seen | Fix |
| --- | --- |
| `import * as Icons from "lucide-react"` | Named imports (whole set ends up in the bundle otherwise) |
| `<Icon size={18} color="#64748b" />` scattered | `className="size-4 text-muted-foreground"` / provider |
| `<Trash aria-label="Delete icon" />` inside a button | Name on the button |
| Icons from two different sets mixed | One set; redraw or find the Lucide equivalent |
| Brand logos imported from Lucide (gone in v1) | Official brand SVGs |
| Every arrow mirrored, including play buttons | Mirror directional icons only |
| `lucide-vue-next` in a new Vue project | `@lucide/vue` |

## Bundle / perf

Each icon is a few hundred bytes; only imported icons ship. Per-icon deep imports
(`lucide-react/icons/camera`) skip the barrel for faster dev builds. The UMD bundle no longer
exists.

## Official docs read

- https://lucide.dev/guide/packages/lucide-react , https://lucide.dev/guide/react/getting-started
- https://lucide.dev/guide/version-1
- https://lucide.dev/guide/accessibility
- `lucide-react@1.94.0` `dist/lucide-react.d.ts` (props, `LucideProvider`, `nonScalingStroke`)
