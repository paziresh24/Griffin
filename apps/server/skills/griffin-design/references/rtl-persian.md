# RTL and Persian

Checked against the W3C Internationalization article on structural markup and direction, MDN
`Intl.NumberFormat`/`Intl.DateTimeFormat`, Tailwind CSS 4.3 logical utilities, and
`@fontsource-variable/vazirmatn` 5.3.1, 2026-12-21.

## 1. Direction is set in markup, once

```html
<html lang="fa" dir="rtl">
```

- Set `dir` on `<html>` (per locale in multilingual apps). Language does not imply direction;
  always declare it. Do not set the base direction with CSS `direction`.
- Change direction on an inner element only when its content really is in the other direction
  (an English code sample, an LTR data table of IDs).
- Headless libraries need to be told too, because their keyboard logic and portals do not read
  CSS: Radix `<Direction.Provider dir="rtl">`, Reka UI `<ConfigProvider dir="rtl">`, React
  Aria / HeroUI `<I18nProvider locale="fa-IR">`, shadcn `add direction`. Portalled content
  renders under `<body>` and inherits `dir` from `<html>`.

## 2. Logical properties everywhere

Write layout in terms of start/end so one stylesheet serves both directions.

| Instead of | Write (CSS) | Tailwind 4 |
| --- | --- | --- |
| `margin-left` | `margin-inline-start` | `ms-*` |
| `padding-right` | `padding-inline-end` | `pe-*` |
| `left: 0` | `inset-inline-start: 0` | `inset-s-0` |
| `text-align: left` | `text-align: start` | `text-start` |
| `border-left` | `border-inline-start` | `border-s` |
| `border-top-left-radius` | `border-start-start-radius` | `rounded-ss-*` |
| `float: left` | `float: inline-start` | `float-start` |

- Flexbox and grid already follow direction: `justify-start` is the right edge in RTL. Do not
  "fix" it with `flex-row-reverse`.
- `translate-x`, `x` in Motion, `background-position`, gradients `to right`, box-shadow offsets
  and `transform-origin: left` are physical. Flip them with `rtl:` variants or a direction
  factor, or use `to inline-end` style values where CSS supports them.
- Physical is correct for physical things: a progress bar's fill can follow reading direction
  (start to end), but a volume slider or a map does not mirror.

## 3. Mixed-direction text (bidi)

Persian UIs constantly embed Latin runs: emails, URLs, file names, code, product names,
phone numbers. The Unicode bidi algorithm reorders neutral characters (spaces, punctuation,
parentheses, `+`, `-`, `/`) at the edges of runs, which garbles them.

- **User-generated or unknown-direction text:** `dir="auto"` on the element (direction from the
  first strong character). On inputs, `dir="auto"` plus `dirname` when the server needs to know.
- **Inserting a value into a sentence:** wrap it in `<bdi>` so its direction does not leak:
  `<p>کاربر <bdi>{name}</bdi> فایل را حذف کرد.</p>`
- **Always-LTR values** (email, URL, code, IBAN, phone in international format, version numbers):
  `<span dir="ltr">` and an LTR-aligned input (`<input type="email" dir="ltr">`); keep the label
  RTL.
- **Strings built in code:** isolate with Unicode isolates FSI (U+2068) ... PDI (U+2069) when you
  cannot use markup (toasts, titles, `aria-label`).
- **Trailing punctuation** after a Latin run in an RTL sentence jumps to the wrong side - test
  strings like `فایل report.pdf.` and `(beta)`.
- Never insert LRM/RLM marks by hand into translations as a fix; isolate the variable instead.

## 4. Numbers, units, dates

- **Persian digits in Persian copy:** format, do not hard-code.

```ts
const fa = new Intl.NumberFormat("fa-IR");
fa.format(1234567.5);                  // "۱٬۲۳۴٬۵۶۷٫۵" (Persian digits and separators)
new Intl.NumberFormat("fa-IR", { style: "percent" }).format(0.42);
new Intl.DateTimeFormat("fa-IR", { dateStyle: "long" }).format(date);  // Solar Hijri calendar
new Intl.DateTimeFormat("fa-IR-u-ca-gregory").format(date);            // Gregorian, Persian digits
```

- Persian `fa-IR` formats use the Persian (Solar Hijri) calendar by default; say which calendar
  the product uses and be consistent.
- **Number then unit, with the unit in Persian:** `۱۲ گیگابایت`, `۳ دقیقه پیش`, `۲۵۰ هزار تومان`.
  Use `Intl.NumberFormat("fa-IR", { style: "unit", unit: "gigabyte", unitDisplay: "long" })` or
  `Intl.RelativeTimeFormat("fa")` where available; otherwise a translated template with a
  formatted number.
- **Currency:** most Persian products show toman in words after the number; Rial vs toman must be
  stated, never mixed.
- Keep Latin digits inside always-LTR values (code, IDs, phone numbers if the product prefers),
  but be consistent per field.
- **Parse input both ways:** users type Persian or Arabic-Indic digits; normalise to ASCII
  before validating (`۰-۹` U+06F0-06F9, `٠-٩` U+0660-0669).
- Tables of numbers: `tabular-nums` so columns align; numbers in RTL tables align to the end.

## 5. Typography

- **Font:** Vazirmatn (variable, weights 100-900, OFL) covers Persian and Latin in one family.
  Self-host it: `@fontsource-variable/vazirmatn` (family name `"Vazirmatn Variable"`), or
  `next/font/google` `Vazirmatn({ subsets: ["arabic", "latin"] })`, or `@nuxt/fonts`.

```css
@import "@fontsource-variable/vazirmatn";
@theme { --font-sans: "Vazirmatn Variable", ui-sans-serif, system-ui, sans-serif; }
```

- Persian script needs more line height than Latin: body `leading-7` / 1.75-1.9 for paragraphs,
  tighter only for single-line UI labels.
- No letter-spacing on Persian text (`tracking-*` breaks the joined script); no `uppercase`
  (meaningless) and no italics (Persian has no italic convention - use weight or colour).
- Avoid underlines through descenders for links in dense Persian text; use colour plus underline
  offset (`underline-offset-4`).
- ZWNJ (نیم‌فاصله, U+200C) is part of correct spelling (`می‌شود`, `فایل‌ها`); never strip it
  in sanitising, and do not replace it with a space.
- Use Persian characters, not Arabic look-alikes: `ی` (U+06CC) not `ي` (U+064A), `ک` (U+06A9)
  not `ك` (U+0643). Normalise user input and search queries.

## 6. Icons and imagery

Mirror only icons whose meaning follows reading direction (back/forward, next/previous chevrons,
reply/forward, undo/redo, text alignment and indentation, sidebar open/close, log in/out).
Never mirror media controls, clocks, checkmarks, close/plus, search, logos, charts, or images of
real objects. Details and code: `stack/lucide.md`.

Photos with a strong direction (a person looking or pointing toward the content) may need a
different crop in RTL; do not simply flip photos that contain text or logos.

## 7. Layout patterns that change in RTL

- Navigation drawer and sidebar open from the right (inline-start); back button on the right.
- Breadcrumb separators point left (`>` becomes `<` visually - use a mirrored chevron icon).
- Carousels and steppers progress right-to-left; "next" is on the left.
- Progress bars and sliders fill from the right in RTL UI contexts.
- Toasts in a corner: use logical placement (`bottom-end`, HeroUI `"bottom end"`).
- Charts: time axes usually stay left-to-right by convention; label them in Persian, keep the axis.

## 8. Testing

- Screenshot every changed screen in RTL at 375 and 1440 px; compare with LTR if the app is
  bidirectional.
- Pseudo-content: a long Persian string, a Persian string ending with an English word and a
  period, an email address, a number with a unit, a date.
- Keyboard: arrow keys in menus, tabs, sliders and radio groups move in the visual direction.
- grep the changed files for `left|right|ml-|mr-|pl-|pr-|text-left|text-right|rounded-l|rounded-r`.

## Official sources read

- https://www.w3.org/International/questions/qa-html-dir
- https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Intl/NumberFormat
- https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Intl/DateTimeFormat
- https://tailwindcss.com/docs/padding , https://tailwindcss.com/docs/top-right-bottom-left ,
  https://tailwindcss.com/blog/tailwindcss-v4-3
- https://www.radix-ui.com/primitives/docs/utilities/direction-provider ,
  https://reka-ui.com/docs/utilities/config-provider , https://ui.shadcn.com/docs/rtl
- `@fontsource-variable/vazirmatn@5.3.1/index.css` (family name, subsets)
