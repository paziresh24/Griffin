# shadcn/ui

Checked against the `shadcn` CLI **4.24.1** and ui.shadcn.com docs, 2026-12-21.

## What it is

Not a dependency you import from `node_modules`: a CLI and registry that **copies component
source into your repo** (`components/ui/*.tsx`) styled with Tailwind 4 and your CSS-variable
tokens. Behaviour comes from a headless base chosen at `init`: `radix` (Radix Primitives via the
unified `radix-ui` package), `base` (Base UI) or `aria` (React Aria). Because you own the code,
it is the easiest way to get a token-true kit fast.

## When to use / not use

- Use: React projects (Vite, Next.js, React Router, Astro, TanStack Start, Laravel) that want a
  kit they can restyle completely.
- If the project already has `components/ui/*` from shadcn, **add to it with the CLI**; do not
  hand-write a parallel Button.
- Do not use alongside HeroUI or Radix Themes in the same screens - pick one look.
- Vue: use shadcn-vue (`nuxt.md`).

## Check before you add

1. Read `components.json`: `style`/base, `tailwind.css` path, `aliases` (`@/components/ui`),
   `iconLibrary`, `rtl`.
2. Which base does the project use? Component APIs differ slightly between bases; read the docs
   for that base: `npx shadcn@latest docs dialog --base radix`.
3. Is the component already there? `ls components/ui`.

## CLI

```bash
npx shadcn@latest init                      # existing project; prompts for base, preset
npx shadcn@latest init -t vite --base radix --rtl   # new Vite project, Radix base, RTL-aware
npx shadcn@latest add button dialog field sheet tabs tooltip skeleton empty
npx shadcn@latest add dialog --diff         # see what would change before overwriting
npx shadcn@latest view sidebar              # inspect a registry item before installing
npx shadcn@latest migrate rtl src/components/ui   # physical -> logical classes
npx shadcn@latest migrate radix             # @radix-ui/react-* -> unified radix-ui
```

Templates for `init -t`: `next`, `vite`, `start`, `react-router`, `laravel`, `astro`.
Other migrations: `icons` (switch icon library), `base-color`, `cn`.

## Tokens (theming)

Components use semantic pairs: `background/foreground`, `card`, `popover`,
`primary/primary-foreground`, `secondary`, `muted`, `accent`, `destructive`, `border`, `input`,
`ring`, `chart-1..5`, `sidebar-*`, and a base `--radius` from which `--radius-sm..xl` are
derived. Values live in `:root` and `.dark` (oklch) and are exposed with `@theme inline`
(`--color-primary: var(--primary)`), which is what makes `bg-primary` work.

Adding a role (example: warning):

```css
:root  { --warning: oklch(0.84 0.16 84);  --warning-foreground: oklch(0.28 0.07 46); }
.dark  { --warning: oklch(0.41 0.11 46);  --warning-foreground: oklch(0.96 0.03 84); }
@theme inline {
  --color-warning: var(--warning);
  --color-warning-foreground: var(--warning-foreground);
}
```

Brand the product by changing these variables (or `npx shadcn@latest apply <preset>`), never by
editing colours inside each component file.

## The kit it gives you

Map the SKILL.md kit to registry items: Button, Input, Textarea, Select / Native Select /
Combobox, Checkbox, Switch, Radio Group, Dialog, Alert Dialog (destructive confirms), Sheet and
Drawer, Popover, Dropdown Menu, Context Menu, Tabs, Toast, Tooltip, Card, Badge, Skeleton,
Empty (empty states), Spinner, Field (label + description + error wiring), Input Group, Button
Group, Item, Kbd, Table / Data Table, Sidebar, Command (palette), Calendar / Date Picker, Chart.

```tsx
import { Button } from "@/components/ui/button";
import { Field, FieldLabel, FieldDescription, FieldError } from "@/components/ui/field";
import { Input } from "@/components/ui/input";

<Field>
  <FieldLabel htmlFor="email">ایمیل</FieldLabel>
  <Input id="email" type="email" dir="ltr" aria-invalid={!!error} />
  <FieldDescription>برای بازیابی رمز استفاده می‌شود.</FieldDescription>
  {error && <FieldError>{error}</FieldError>}
</Field>
<Button>ذخیره</Button>
<Button variant="outline">انصراف</Button>
```

Toasts: if the project already uses `sonner`, keep it (`<Toaster />` once at the root,
`toast(...)` calls). The current registry Toast is a separate component - do not install both.

## Extending correctly

- New variant -> edit the component's variants (`cva`) in `components/ui/button.tsx`, keyed by a
  prop; do not override styles from the call site with `className="bg-..."`.
- New composite (StatCard, PageHeader) -> a new file in `components/` composed from ui
  components, not a copy of Card with new colours.
- After `add`, review the diff: the CLI may overwrite local changes with `--overwrite`.

## RTL

- `rtl: true` in `components.json` (or `--rtl` at init) makes the CLI write logical classes when
  adding components; `migrate rtl` converts existing files (Calendar, Pagination and Sidebar may
  need manual fixes).
- `npx shadcn@latest add direction` adds a direction provider; wrap the app in it.
- Directional icons inside components (chevrons, arrows) need `rtl:-scale-x-100` or
  `rtl:rotate-180`.
- Portalled content (popover, tooltip) may need `dir="rtl"` set on the content element.

## Anti-patterns and fixes

| Seen | Fix |
| --- | --- |
| Hand-written `Modal.tsx` when `components/ui/dialog.tsx` exists | Use Dialog / Alert Dialog / Sheet |
| `className="bg-blue-600 hover:bg-blue-700"` on `<Button>` | A variant, or change `--primary` |
| Copying components from a website instead of the CLI | `npx shadcn@latest add` |
| Mixing `@radix-ui/react-dialog` and `radix-ui` imports | `npx shadcn@latest migrate radix` |
| Labels as placeholder text only | `Field` + `FieldLabel` |
| Destructive delete inside a plain Dialog with a red button | Alert Dialog with explicit wording |

## Bundle / perf

You pay only for components you add and their headless dependency. The code is yours to
tree-shake and trim.

## Official docs read

- https://ui.shadcn.com/docs/cli
- https://ui.shadcn.com/docs/installation/vite
- https://ui.shadcn.com/docs/theming
- https://ui.shadcn.com/docs/rtl
- https://ui.shadcn.com/docs/components , .../components/field , .../components/toast
