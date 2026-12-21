# Radix Primitives (and Radix Themes)

Checked against `radix-ui` **1.9.1** (unified package) and `@radix-ui/themes` **3.3.0**,
radix-ui.com docs, 2026-12-21.

## What it is

Unstyled, accessible React components that handle the hard behaviour: focus trapping and
return, Escape and outside-click dismissal, scroll lock, portals, collision-aware positioning,
roving focus and arrow keys, typeahead, ARIA roles and states, RTL. You supply all styling.
Everything now ships in one package, `radix-ui`; the old per-component
`@radix-ui/react-*` packages still exist in older code.

**Radix Themes** is a separate, pre-styled library on top of the primitives with its own token
system. Do not confuse the two.

## When to use / not use

- Use the primitives under your own kit (`components/ui`), directly or through shadcn/ui.
- Use Themes for internal tools where its look is fine and you want zero styling work:
  `npm install @radix-ui/themes`, `import "@radix-ui/themes/styles.css"`, wrap the app in
  `<Theme accentColor="..." grayColor="..." radius="medium" scaling="100%">`. Then use its
  `Flex`, `Text`, `Button`... and do not also hand-style with Tailwind on the same screens.
- Not for Vue (use Reka UI).

## Imports

```tsx
import { Dialog, DropdownMenu, Popover, Tooltip, Tabs, Direction } from "radix-ui";
// or per primitive, which some bundlers tree-shake better:
import * as Dialog from "radix-ui/dialog";
```

## A token-styled Dialog (the pattern for every overlay)

```tsx
import { Dialog } from "radix-ui";
import { X } from "lucide-react";

export function ConfirmDialog({ trigger, title, description, children }: Props) {
  return (
    <Dialog.Root>
      <Dialog.Trigger asChild>{trigger}</Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 bg-black/40 data-[state=open]:animate-fade-in" />
        <Dialog.Content
          className="fixed inset-0 m-auto h-fit w-[min(92vw,28rem)] rounded-lg bg-background
                     p-6 shadow-lg focus-visible:outline-none data-[state=open]:animate-fade-in"
        >
          <Dialog.Title className="text-lg font-semibold">{title}</Dialog.Title>
          <Dialog.Description className="mt-2 text-sm text-muted-foreground">
            {description}
          </Dialog.Description>
          <div className="mt-6">{children}</div>
          <Dialog.Close
            aria-label="بستن"
            className="absolute inset-e-3 top-3 grid size-9 place-items-center rounded-md
                       hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
          >
            <X className="size-4" />
          </Dialog.Close>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
```

- **Title is the accessible name** - always render `Dialog.Title`; hide it visually with
  `<VisuallyHidden.Root asChild>` if the design has no visible heading. Description is optional; if you omit it,
  pass `aria-describedby={undefined}` to `Dialog.Content`.
- Keyboard comes free: Space/Enter on the trigger, Tab cycles inside, Escape closes and returns
  focus to the trigger.
- `fixed inset-0 m-auto h-fit` centres without any left/right maths, so it is direction-safe.

## Idioms

- **`asChild`** renders your element instead of the default one and merges behaviour onto it:
  `<Tooltip.Trigger asChild><Button size="icon" aria-label="...">...</Button></Tooltip.Trigger>`.
  The child must spread incoming props onto its DOM node and accept `ref` (in React 19 `ref` is a
  plain prop; `forwardRef` also works). `asChild` triggers can be nested (Tooltip around a Dialog
  trigger).
- **Style by state attributes:** `data-[state=open]:`, `data-[state=checked]:`,
  `data-[side=bottom]:`, `data-[highlighted]:` (menu items), `data-[disabled]:`, `aria-selected:`.
- **Animation:** CSS keyframes on `data-state` work, and Radix delays unmount until the exit
  animation ends. For a JS library (Motion), pass `forceMount` to Portal/Overlay/Content and
  control presence yourself with `AnimatePresence` (`motion.md`).
- **Positioning:** Popover/Tooltip/DropdownMenu `Content` take `side`, `align`, `sideOffset`,
  `collisionPadding`; use `sideOffset={6}`-style token values. Size popovers with the exposed CSS
  variables such as `--radix-popover-trigger-width` (Select/Combobox width = trigger width).
- **Controlled state:** `open` + `onOpenChange` when other code must open/close it (closing a
  dialog after a successful save).
- **Pick the right primitive:** Select for choosing one value from a list; DropdownMenu for
  actions; Popover for arbitrary interactive content; Tooltip only for short non-essential hints
  (never the only label, never on disabled controls); AlertDialog for destructive confirmation
  (it cannot be dismissed by outside click).

## RTL

```tsx
<Direction.Provider dir="rtl">{app}</Direction.Provider>
```

The provider changes behaviour (arrow-key direction in menus, tabs, radio groups, sliders;
submenu side). It does not flip your CSS - use logical utilities for that (`tailwind.md`).
Portalled content renders under `<body>`; it inherits `dir` from `<html>`, so set `dir` there too.

## Anti-patterns and fixes

| Seen | Fix |
| --- | --- |
| A `div` overlay with `onClick` to close | `Dialog` / `Sheet` with Overlay |
| Tooltip as the only accessible name of an icon button | `aria-label` on the button; tooltip is extra |
| DropdownMenu used as a form select | `Select` |
| `@radix-ui/react-*` and `radix-ui` both installed | Migrate to `radix-ui` |
| Removing the focus outline on Content and items | `focus-visible:` ring from tokens; `data-[highlighted]:bg-muted` on items |
| Hard-coded `left: 50%` centring that breaks in RTL | `inset-0 m-auto` or logical insets |

## Bundle / perf

Each primitive is small (a few KB); import only what you use. Portals and positioning engines
load with the primitives that need them.

## Official docs read

- https://www.radix-ui.com/primitives/docs/overview/getting-started
- https://www.radix-ui.com/primitives/docs/components/dialog
- https://www.radix-ui.com/primitives/docs/guides/composition
- https://www.radix-ui.com/primitives/docs/guides/animation
- https://www.radix-ui.com/primitives/docs/utilities/direction-provider
- https://www.radix-ui.com/themes/docs/overview/getting-started
