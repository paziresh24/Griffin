# HeroUI v3

Checked against `@heroui/react` and `@heroui/styles` **3.2.9** (peers: React >= 19,
Tailwind >= 4, react-aria-components ^1.23, react-aria ^3.54, @internationalized/date),
heroui.com docs, 2026-12-21.

## What it is

A styled React component library built on **React Aria Components** (behaviour, focus,
keyboard, i18n) and **Tailwind CSS 4** (styling through CSS variables and BEM-style classes).
v3 is a rewrite of the earlier NextUI/HeroUI v2: compound components, no provider, no
`framer-motion` dependency, theme via CSS variables. Free under Apache-2.0.

## When to use / not use

- Use when the project already has it, or for mobile-first and touch-heavy React apps where React
  Aria's press/gesture handling and polished defaults save work.
- Do not mix with shadcn/ui or Radix Themes on the same screens.
- Code written for HeroUI v2 / NextUI (`@nextui-org/*`, `@heroui/system`, `<HeroUIProvider>`,
  `ModalContent`/`ModalHeader` named parts, `onClick` semantics) is the wrong API for v3 - check
  the installed major first.
- The package ships version-matched docs inside `@heroui/react` (3.2.8+); prefer them over
  memory when unsure.

## Install

```bash
npm i @heroui/styles @heroui/react
```

```css
/* main CSS - order matters: tailwindcss first */
@import "tailwindcss";
@import "@heroui/styles";
```

No provider is needed. React Aria peers (`react-aria-components`, `react-aria`,
`@internationalized/date`) must be installed alongside.

## Compound components

Every component is a root with dot-parts. `<X>`, `<X.Root>` and the named export `XRoot` are
equivalent; prefer the dot form.

```tsx
"use client";
import { Button, Modal } from "@heroui/react";

export function DeleteProject({ onConfirm }: { onConfirm: () => void }) {
  return (
    <Modal>
      <Button variant="danger">حذف پروژه</Button>
      <Modal.Backdrop>
        <Modal.Container size="sm">
          <Modal.Dialog>
            <Modal.CloseTrigger />
            <Modal.Header>
              <Modal.Heading>پروژه حذف شود؟</Modal.Heading>
            </Modal.Header>
            <Modal.Body>این کار برگشت‌پذیر نیست.</Modal.Body>
            <Modal.Footer>
              <Button variant="tertiary" slot="close">انصراف</Button>
              <Button variant="danger" onPress={onConfirm}>حذف</Button>
            </Modal.Footer>
          </Modal.Dialog>
        </Modal.Container>
      </Modal.Backdrop>
    </Modal>
  );
}
```

- The first child Button is the trigger; `slot="close"` closes the overlay.
- Use **`onPress`**, not `onClick` - React Aria normalises mouse, touch and keyboard.
- For destructive confirms prefer `AlertDialog`; side panels `Drawer`; swipeable mobile panels
  `Sheet`.
- Forms: `TextField` (label + input + description + `FieldError` composed), `Select`,
  `ComboBox`/`Autocomplete`, `NumberField` (locale-aware formatting), `DatePicker` (uses
  `@internationalized/date`, supports the Persian calendar via React Aria), `Form` for validation.
- Toasts: `toast("...", { description, variant })` and `toast.close(id)`; the `Toast.Provider`
  (or a `ToastQueue`) controls placement (`"top start"`, `"bottom end"`... logical values).

Kit mapping: Button, Input/TextField, TextArea, Select, Checkbox, Switch, Modal, Drawer/Sheet,
Popover, Dropdown, Tabs, Toast, Tooltip, Card, Badge/Chip, Skeleton, Spinner, Alert,
Table, Pagination, Breadcrumbs, Accordion, Avatar, Kbd, ScrollShadow, Surface.

## Theming (tokens)

Semantic CSS variables, background/foreground pairs: `--background`/`--foreground`,
`--surface`/`--surface-foreground`, `--overlay`, `--accent`/`--accent-foreground`, `--default`,
`--success`, `--warning`, `--danger`, `--border`, `--separator`, `--focus`, `--link`, `--fill`,
`--radius` (and derived `--field-radius`).

```css
@layer theme, base, components, utilities;
@import "tailwindcss";
@import "@heroui/styles";

:root { --accent: oklch(0.55 0.17 255); --radius: 0.625rem; }

/* a custom theme pair, applied with <html data-theme="brand"> / "brand-dark" */
[data-theme="brand"]      { color-scheme: light; --accent: oklch(0.55 0.17 255); }
[data-theme="brand-dark"] { color-scheme: dark;  --accent: oklch(0.72 0.13 255); }

/* expose an extra role to Tailwind utilities */
:root { --info: oklch(0.62 0.12 230); --info-foreground: oklch(0.99 0 0); }
@theme inline {
  --color-info: var(--info);
  --color-info-foreground: var(--info-foreground);
}
```

Light/dark: `<html class="dark" data-theme="dark">` (and `light`). Each component exports a
variants function (`buttonVariants`, `chipVariants`...) from `@heroui/styles`; extend with `tv`
for new variants instead of overriding classes at call sites. BEM classes (`button
button--primary`) let non-HeroUI elements (a link styled as a button) match.

## RTL and Persian

Direction comes from the React Aria locale. Wrap the app once:

```tsx
import { I18nProvider } from "react-aria-components";

<I18nProvider locale="fa-IR">{app}</I18nProvider>   // plus <html lang="fa" dir="rtl">
```

This flips keyboard navigation, overlay placement and number/date formatting (Persian digits in
`NumberField`, Persian calendar when the locale asks for it). HeroUI 3.2.x styles use logical
properties; your own layout must too (`tailwind.md`).

## Anti-patterns and fixes

| Seen | Fix |
| --- | --- |
| `import { HeroUIProvider } from "@heroui/react"` / v2 part names | v3 compound parts, no provider |
| `onClick` on HeroUI buttons | `onPress` |
| `className="bg-[#..]"` on HeroUI components | Override `--accent` etc., or a `tv` variant |
| `@import "@heroui/styles"` before Tailwind | Tailwind first |
| Hand-built date input for Persian dates | `DatePicker` with `I18nProvider locale="fa-IR"` |
| shadcn Dialog and HeroUI Modal on the same app | One library |

## Bundle / perf

Tree-shakeable per component (`sideEffects: false`, per-component entry points). React Aria is
the main weight; it is shared across components, so cost flattens as you use more.

## Official docs read

- https://heroui.com/docs/react/getting-started , .../quick-start , .../composition , .../theming
- https://heroui.com/react/llms.txt (component index, release notes 3.1-3.2.8)
- https://heroui.com/en/docs/react/components/modal , .../components/toast
