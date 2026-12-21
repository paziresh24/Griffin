---
name: griffin-design
description: The fixed process for ANY user-interface or visual design work - a new screen or page, a restyle, a component, a landing page, a dashboard, a form, a prototype, a mockup, a theme, dark mode, RTL, motion or 3D on the web - and for reviewing or fixing how a UI looks. Use it before writing any JSX, Vue template, HTML or CSS that someone will see, even when the request never says "design". Triggers include "make it look better", "build a page", "redesign", "polish the UI", "fix the layout", "add a dashboard", "طراحی کن", "صفحه بساز", "ظاهرش رو درست کن", "UI رو بهتر کن", "ریدیزاین", "لندینگ", "داشبورد", "کامپوننت بساز", "راست‌چین کن", "دارک مود".
---

# Griffin design process

Designs made in one pass from memory come out careless: raw colours, eyeballed spacing,
hand-rolled dialogs next to an installed Radix, `left`/`right` in an RTL app, motion sprinkled
at random. This skill is the fixed route that prevents that. Follow the steps in order. Each
step names the reference file that holds the detail; read it when you reach that step.

References (all under `references/`):

- `stack-decision.md` - which framework and libraries, for a new or an existing project
- `stack/*.md` - one card per building block: `react`, `nextjs`, `nuxt`, `tailwind`, `shadcn`,
  `radix`, `heroui`, `motion`, `threejs`, `lucide`
- `checklist.md` - the manual checklist the builder and the critic both use
- `rtl-persian.md` - right-to-left layout, Persian text, digits, units and fonts

## Step 0 - Understand before touching anything

1. Restate the task in one sentence: what is being changed, for whom, and what "done" looks like.
   If the request is ambiguous in a way that changes the result, ask one short question; otherwise
   pick the reasonable reading and say which one you picked.
2. If the UI already exists, open it in the browser and look at it at **1440, 768 and 375** pixels
   wide, light and dark if both exist, before editing a line. Take screenshots; you will compare
   against them at the end.
3. Find what the product already decided: a brief, a design-tokens file, a theme CSS file, a
   `components/ui` folder, a Storybook, a Figma link in the task. Those decisions win over taste.
4. Note the language and direction of the product. A Persian product means RTL from the first
   line of code, not a retrofit (see `rtl-persian.md`).

## Step 1 - Decide the stack, in writing

- **Existing project:** read `package.json` (and the lockfile for exact versions). Use what is
  installed. If React + Radix + Tailwind are there, the answer is React + Radix + Tailwind, not a
  new library and not hand-written replacements. Add a dependency only with a one-line written
  reason that names what the installed stack cannot do.
- **New project:** pick from the table in `stack-decision.md` and write the choice and the reason
  in two or three lines before any code.
- **Read the docs of the installed major version** before using an API. Open the matching card in
  `stack/` first, then the official page it links. Library APIs move (Tailwind 4 has no
  `tailwind.config.js` by default, Motion imports from `motion/react`, Next.js 16 renamed
  middleware to proxy, Lucide 1 hides icons from screen readers by default). Do not write an API
  from memory when the version is not the one you remember.

## Step 2 - Tokens first

Before any component, define or locate the tokens, and use nothing else in components.

- **Colour:** semantic roles, not palette names - background, foreground, surface, muted,
  border, primary/accent and its foreground, destructive/danger, success, warning, focus ring.
  One accent colour. Values in `oklch()`. Light and dark values for every role.
- **Type scale:** 5-7 sizes with paired line heights; two weights for body, at most one more for
  headings. One font family per script (plus mono if code is shown).
- **Spacing scale:** one base unit (Tailwind 4's `--spacing`, 0.25rem by default) and only its
  multiples. No `13px`, no `mt-[7px]`.
- **Radii, shadows/elevation, borders:** 3-4 radii derived from one base; 2-3 elevation levels.
- **Motion:** 2-3 durations (for example 120 / 200 / 320 ms) and 2 easings; a spring preset if
  Motion is used. All motion respects reduced-motion.
- **Where:** CSS custom properties exposed to Tailwind 4 with `@theme` / `@theme inline`
  (`stack/tailwind.md`), or the theme variables of the component library in use
  (`stack/shadcn.md`, `stack/heroui.md`). In plain CSS projects, `:root` variables.
- **RTL-ready:** logical properties everywhere (`ps-*`, `me-*`, `inset-s-*`, `text-start`,
  `border-e`), never physical left/right unless the thing is truly physical.

If the project has tokens, use them. If it has none and the task is small, add the few you need
in the project's existing theme file rather than inventing a parallel system.

## Step 3 - Primitives, never hand-rolled widgets

Build or reuse a small kit and compose screens only from it: **Button, Input, Textarea, Select,
Checkbox/Switch, Dialog, Sheet/Drawer, Popover, Dropdown Menu, Tabs, Toast, Tooltip, Card,
Badge, Skeleton, EmptyState.**

- Put it in one folder (`components/ui/` by convention). One component per file, variants via
  props (`variant`, `size`), styling from tokens only.
- Behaviour comes from the headless library that is present: Radix Primitives or shadcn/ui
  (React), HeroUI (React Aria under the hood), Headless UI, Reka UI or shadcn-vue (Vue). Read the
  matching card.
- **Never hand-roll** focus traps, dialogs, menus, popovers, comboboxes, tooltips, tabs or toasts.
  They need focus management, Escape handling, outside-click, scroll lock, portals, ARIA wiring
  and RTL keyboard behaviour that a `div` with `onClick` does not have.
- If a kit already exists, extend it (new variant, new component) instead of styling a one-off
  inside a screen.

## Step 4 - Compose the screen

- **Hierarchy:** one clear focal point per screen; the eye should know where to start.
- **One primary action per region.** Everything else is secondary, ghost or a menu item.
- **Spacing rhythm:** pick the inset of each container and keep it equal on all sides unless
  there is a reason; compute it (for example 16 = 4 x 4) rather than eyeballing. Related items
  sit closer than unrelated ones.
- **Alignment:** a grid or a shared start edge; text baselines and icon centres line up.
- **Type:** sizes and weights from the scale only. Long text at 60-75 characters per line.
- **Colour restraint:** neutrals carry the layout; the accent marks the primary action and the
  current selection, not decoration. Status colours only for status.
- **States, all of them:** empty, loading (skeleton matching the final layout), error with a
  way out, disabled, selected/active, hover/focus/pressed, very long text, zero / one / many
  items, slow network. A design that only works with three perfect items is not done.
- **RTL and Persian** (when the product is Persian): `dir="rtl"` on `<html>`, logical
  properties, Persian digits and number-unit order, mirrored directional icons only
  (`rtl-persian.md`).
- **Accessibility basics:** every control has a visible label or an accessible name; focus is
  visible (a ring from the `--ring`/focus token, never `outline: none` alone); text contrast at
  least 4.5:1 (3:1 for large text and UI boundaries); tap targets at least 44 x 44 px on touch
  layouts (24 x 24 minimum anywhere); motion honours `prefers-reduced-motion`.
- **Motion:** only where it explains a change (enter/exit, layout shift, shared element). Use
  the motion tokens and the library in `stack/motion.md`; animate `transform` and `opacity`.
- **Real content:** real copy and data from the primary source (the API, the database, the
  user's file). No lorem ipsum, no invented numbers presented as real.

## Step 5 - The gate

Do not report "done" from code alone. Render it and check.

1. Run **`design_check`** on the result. It measures the rendered page objectively: overflow,
   clipped text, controls covered by other elements, tap-target size, contrast, console errors,
   values that are not from the tokens, RTL hygiene (physical properties, unmirrored layout)
   and a static lint of the changed files. **Fix every FAIL.** A FAIL is never a question for
   the user.
2. Walk `checklist.md` yourself for what a machine cannot see.
3. Run **`design_critique`** - an independent reviewer that sees only the screenshots, the brief
   and the task, not your reasoning. Fix every objective finding (misalignment, inconsistent
   spacing, wrong hierarchy, missing state). Taste findings are input, not orders.
4. Repeat check -> fix -> critique **at most 3 rounds.** If something still fails after round 3,
   stop and say so.
5. **Report honestly**, short:
   - what was checked (viewports, themes, states, tools run);
   - what was fixed;
   - what is still unverified or still failing, plainly;
   - at most 1-3 taste questions, each with your recommendation.

If `design_check` or `design_critique` is not available in the current engine, say so in the
report, take the screenshots yourself, and walk `checklist.md` item by item instead. Never claim a
check you did not run.

## Process rules

- **2-3 options, with a recommendation.** Never eight variants. Options differ in an idea
  (layout, density, emphasis), not in shades of the same idea.
- **No meta text on the deliverable.** Measurements, "why this option", "Option B - recommended",
  helper captions and annotations belong in your message, not on the screen being designed.
- **Change only what was asked.** Do not remove, replace, rename or "tidy" existing elements,
  copy or features without approval. If something nearby is broken, mention it.
- **References are compared side by side.** When the user gives a reference (screenshot, site,
  Figma), put your render next to it at the same size and list the differences you left on
  purpose.
- **Real data from the primary source**, not from memory or a summary.
- **Never report an objective defect as a question.** "Should the text not overflow?" is not a
  question; fix it.
- **Keep the user's language** in UI copy and in your report.

## Anti-patterns we keep seeing (and the fix)

| Seen | Fix |
| --- | --- |
| `style={{ color: "#3b82f6" }}`, `bg-[#0f172a]`, `text-[13px]` in components | Add or use a token; write `bg-primary`, `text-sm` |
| A custom modal built from `div`s with a backdrop and `onClick` | The installed Dialog/Sheet primitive (`stack/radix.md`, `stack/shadcn.md`) |
| A dropdown made with `useState` + absolute `div` | Dropdown Menu / Popover / Select primitive |
| `ml-2`, `pl-4`, `left-0`, `text-left`, `rounded-l` in an RTL-capable app | `ms-2`, `ps-4`, `inset-s-0`, `text-start`, `rounded-s` |
| Chevron/arrow icons that point the wrong way in RTL | `rtl:-scale-x-100` on directional icons only (`stack/lucide.md`) |
| Several solid primary buttons in one card | One primary; the rest `secondary`/`ghost`/menu |
| Spacing values 10, 14, 18, 22 mixed on one screen | The spacing scale only; equal insets |
| Five font sizes inside one card | Two or three steps of the type scale |
| Animation on everything, different durations everywhere, `transition: all` | Motion tokens, animate only meaningful changes, `transform`/`opacity` only |
| Icon-only button with no name | `aria-label` or visually hidden text on the button |
| `outline: none` with no replacement | `focus-visible:ring-2 ring-ring ring-offset-2` (or the kit's focus style) |
| Loading = spinner in the middle of an empty page | Skeleton in the final layout shape |
| Empty state = blank area | EmptyState: what this is, why it is empty, one action |
| Latin digits and `12 GB` order in a Persian UI | `Intl.NumberFormat("fa-IR")`, Persian unit words (`rtl-persian.md`) |
| A new UI library added next to an installed one | Use the installed one; add only with a written reason |
| A 3D scene or WebGL background where a picture would do | Static image or CSS; 3D only when interaction needs depth (`stack/threejs.md`) |
| "Done" after editing code, without opening the page | Step 5: render, check, critique, then report |
