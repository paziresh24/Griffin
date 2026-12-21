# Nuxt 4 and Vue 3 essentials

Checked against Nuxt **4.7.1**, Vue **3.5.48**, Reka UI 2.12, shadcn-vue 2.9, motion-v 2.15,
@lucide/vue 1.94 (docs at nuxt.com/docs/4.x), 2026-12-21.

## What it is

Nuxt is the full-stack Vue framework: file-based routing, server rendering by default,
auto-imported components and composables, a Nitro server (`server/`), and modules for fonts,
images and content. Nuxt 4 moved application code into an `app/` directory.

## When to use / not use

- Use when the team or codebase is Vue and pages need SSR/SEO, or you want server routes in the
  same project.
- For a Vue SPA behind login with no SEO need, Vue + Vite is enough.
- Do not introduce Vue into a React project or vice versa.

## Layout of a Nuxt 4 project

```
app/
  app.vue  app.config.ts  error.vue
  pages/  layouts/  components/  composables/  utils/  middleware/  plugins/  assets/
server/   api/  routes/  middleware/  plugins/  utils/
shared/   code used by both app and server
public/   static files served as-is
nuxt.config.ts
```

Components in `app/components/` and composables in `app/composables/` are auto-imported; do
not add manual imports for them.

## Vue 3 essentials for UI work

```vue
<script setup lang="ts">
const props = defineProps<{ title: string; count?: number }>();
const emit = defineEmits<{ select: [id: string] }>();
const open = defineModel<boolean>("open", { default: false });   // v-model:open
const label = computed(() => `${props.title} (${props.count ?? 0})`);
</script>

<template>
  <button type="button" class="inline-flex items-center gap-2 rounded-md px-3 h-10"
          @click="emit('select', props.title)">
    <slot name="icon" />{{ label }}
  </button>
</template>
```

- `ref`/`computed`/`watch` for state; derive with `computed` instead of copying props into refs.
- `defineModel` for two-way bindings on primitives (`v-model:open` on a dialog).
- Slots for composition; scoped slots for list item rendering.
- `useId()` (Vue 3.5) for SSR-stable ids linking labels and inputs.
- `useTemplateRef()` (Vue 3.5) to read element refs.

## Data and states

```vue
<script setup lang="ts">
const { data, status, error, refresh } = await useFetch("/api/projects");
</script>
<template>
  <ProjectsSkeleton v-if="status === 'pending'" />
  <ErrorState v-else-if="error" :message="error.message" @retry="refresh" />
  <EmptyState v-else-if="!data?.length" />
  <ProjectList v-else :items="data" />
</template>
```

`useFetch` / `useAsyncData` fetch once during SSR and hand the payload to the client (no double
request). Use `$fetch` for event-driven calls (form submit). Awaiting blocks client navigation
until data arrives; not awaiting (or `lazy: true`) navigates first and shows your loading state.

## Styling, fonts, components

- **Tailwind 4:** `npm install tailwindcss @tailwindcss/vite`, `vite: { plugins: [tailwindcss()] }`
  and `css: ['~/assets/css/main.css']` in `nuxt.config.ts`; tokens in `main.css` with `@theme`
  (`tailwind.md`).
- **Fonts:** `npx nuxt add fonts` (`@nuxt/fonts`) self-hosts whatever `font-family` your CSS
  names; or `@fontsource-variable/vazirmatn` imported in `main.css`.
- **Headless primitives:** Reka UI (`reka-ui`, formerly Radix Vue) - `DialogRoot`,
  `DialogTrigger`, `DialogPortal`, `DialogOverlay`, `DialogContent`, `DialogTitle`... Same
  anatomy and accessibility model as Radix.
- **Copy-in kit:** shadcn-vue (`npx shadcn-vue@latest init`, then `add button dialog ...`), which
  writes components into `components/ui/` on top of Reka UI and your tokens.
- **Nuxt UI** is a full styled kit (built on Reka UI and Tailwind); use it if already installed,
  do not mix it with shadcn-vue in one app.
- **Icons:** `@lucide/vue` (renamed from `lucide-vue-next` in Lucide 1).
- **Motion:** `motion-v` (`modules: ['motion-v/nuxt']` auto-imports `<motion.div>`,
  `<AnimatePresence>`), same concepts as `motion.md`. Page transitions: Nuxt's built-in
  `pageTransition` or View Transitions.

## RTL

```vue
<!-- app/app.vue -->
<script setup lang="ts">
import { ConfigProvider } from "reka-ui";
useHead({ htmlAttrs: { lang: "fa", dir: "rtl" } });
</script>
<template>
  <ConfigProvider dir="rtl" :use-id="() => useId()">
    <NuxtLayout><NuxtPage /></NuxtLayout>
  </ConfigProvider>
</template>
```

`ConfigProvider dir` makes Reka primitives (menus, sliders, arrow-key navigation) follow RTL;
`useHead` sets `dir` on `<html>` so CSS logical properties flip. Passing Nuxt's `useId` keeps ids
stable between server and client.

## Anti-patterns and fixes

| Seen | Fix |
| --- | --- |
| Folders at the root (`pages/`, `components/`) in a Nuxt 4 project | Under `app/` |
| `onMounted(async () => data = await $fetch(...))` for initial page data | `useFetch` / `useAsyncData` |
| Manual imports of auto-imported components/composables | Remove them |
| `window`/`document` used during setup | `onMounted`, `<ClientOnly>`, or `import.meta.client` guard |
| Hand-written dropdown with `v-if` + absolute div | Reka UI `DropdownMenu*` / shadcn-vue |
| `lucide-vue-next` in new code | `@lucide/vue` |

## Official docs read

- https://nuxt.com/llms.txt (Nuxt 4 docs index, directory structure)
- https://nuxt.com/docs/4.x/getting-started/styling , .../data-fetching , .../fonts
- https://tailwindcss.com/docs/installation/framework-guides/nuxt
- https://reka-ui.com/docs/overview/getting-started , https://reka-ui.com/docs/utilities/config-provider
- https://www.shadcn-vue.com/docs/installation/vite , https://motion.dev/docs/vue
- https://lucide.dev/guide/version-1
