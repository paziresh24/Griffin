# React 19

Checked against React **19.3.1** (react.dev blog: 19.2 on 2025-10-01, 19.3 on 2026-09-09; React
Compiler 1.0 on 2025-10-07), 2026-12-21.

## What it is

The component library under Next.js, React Router, Vite SPAs, shadcn/ui, Radix, HeroUI and
@react-three/fiber. React 19 adds Actions and form hooks, `ref` as a normal prop, document
metadata in components, `use`, and (19.2/19.3) `<Activity>`, `useEffectEvent` and
`<ViewTransition>`.

## When to use / not use

- Use for app-like UIs with lots of state and interaction, or when the project already uses it.
- For content that never changes on the client, prefer server rendering (Next.js Server
  Components, Astro) so little or no React ships to the browser.

## Core idioms (React 19)

**`ref` is a prop.** New components do not need `forwardRef` (it still works):

```tsx
function Input({ ref, className, ...props }: React.ComponentProps<"input">) {
  return <input ref={ref} className={cn("h-10 rounded-md border px-3", className)} {...props} />;
}
```

**Forms with Actions.** `useActionState` gives state, a dispatcher and a pending flag; passing the
dispatcher to `<form action>` runs it in a transition. The reducer receives
`(previousState, formData)`:

```tsx
import { useActionState } from "react";

function RenameForm({ save }: { save: (name: string) => Promise<string | null> }) {
  const [error, formAction, isPending] = useActionState(
    async (_prev: string | null, data: FormData) => save(String(data.get("name") ?? "")),
    null,
  );
  return (
    <form action={formAction} className="flex gap-2">
      <Input name="name" aria-invalid={!!error} aria-describedby="name-error" />
      <Button type="submit" disabled={isPending}>{isPending ? "Saving…" : "Save"}</Button>
      {error && <p id="name-error" role="alert" className="text-sm text-destructive">{error}</p>}
    </form>
  );
}
```

- `useFormStatus()` (from `react-dom`) lets a nested submit button read the parent form's
  pending state.
- `useOptimistic(value)` shows the expected result while an Action runs; call its setter inside a
  transition.
- If you call a dispatcher outside a form, wrap it in `startTransition`.

**Other 19.x APIs worth knowing**

- `use(promise)` / `use(context)` - read a promise (with Suspense) or context, conditionally.
- `<title>`, `<meta>`, `<link>` rendered anywhere are hoisted to `<head>`.
- `<Activity mode="hidden">` keeps a subtree's state while hidden (tabs, off-screen panels)
  instead of unmounting it.
- `useEffectEvent(fn)` - read the latest props/state inside an Effect without re-running it.
- `<ViewTransition>` (19.3, from `react`) animates enter/exit/update/shared-element changes
  that happen inside a transition (`startTransition`, Suspense reveal, `useDeferredValue`).
  Props: `enter`, `exit`, `update`, `share`, `default`, `name` (unique per shared element).
- Fragment refs (19.3): `<Fragment ref={r}>` gives a handle to focus, observe or listen on a group
  of sibling nodes.
- `use(browser())` from `react-dom` (19.3) opts a component out of server rendering (it suspends
  on the server and shows the nearest Suspense fallback).
- `<Context value={...}>` can be rendered directly as a provider.
- React Compiler 1.0 memoises automatically; with it on, do not litter code with `useMemo` /
  `useCallback` for render performance.

## Component structure for design work

- Primitives in `components/ui/` (Button, Input, Dialog...). Feature components compose them.
  Screens contain layout and data, not styling decisions.
- Variants through a variants helper (`cva` / `tailwind-variants`) keyed by props, not through
  ad-hoc conditional class strings in screens.
- `className` is the last thing merged (`cn(base, variants, className)`) so callers can adjust
  layout (margin, width) but not re-theme.
- Every list has stable `key`s from data ids, never array indexes for reorderable lists.
- Derive, do not sync: compute values during render instead of copying props into state with an
  Effect.

## Anti-patterns and fixes

| Seen | Fix |
| --- | --- |
| `forwardRef` boilerplate in new components | `ref` as a prop |
| `useEffect` + `fetch` + three `useState`s for every form submit | `useActionState` / framework data APIs |
| `onClick` on a `div` acting as a button | `<button type="button">` (or the kit's Button) |
| Inline `style={{...}}` with literal colours/sizes | Tokens via utilities or CSS variables |
| Huge component files mixing data, layout and widget styling | Split into primitives + feature + screen |
| A spinner as the only loading state | Suspense boundary with a skeleton fallback in the final layout |
| Toggling visibility by unmounting heavy panels | `<Activity mode="hidden">` or CSS when state must survive |
| `useMemo` everywhere "for performance" with the compiler enabled | Remove; measure first |

## Accessibility notes

- Use native elements first (`button`, `a`, `label`, `input`, `dialog` via a primitive).
- Associate errors with `aria-describedby` and mark invalid inputs with `aria-invalid`.
- Manage focus on route change and after destructive actions (move focus to a heading or the
  next item).

## Bundle / perf

react + react-dom is ~60 KB gzipped. Lazy-load heavy screens with `lazy()` + Suspense; keep the
landing route small.

## Official docs read

- https://react.dev/blog (release list) and https://react.dev/blog/2026/09/09/react-19-3
- https://react.dev/reference/react/useActionState
