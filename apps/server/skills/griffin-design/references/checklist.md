# Design checklist

Used by the builder before reporting and by the independent critic when reviewing. Each item:
**what** to check, **why** it matters, **how** to verify it. Mark every item PASS, FAIL or N/A.
An objective FAIL is fixed, not asked about. Items marked (auto) are also measured by
`design_check`; still look, because a passing number can hide a visible problem.

Verify at 1440, 768 and 375 px wide, in light and dark if both exist, and in RTL if the product
supports it.

## 1. Scope

| What | Why | How |
| --- | --- | --- |
| Only the requested change was made | Unasked edits break trust and other people's work | Diff the files; compare before/after screenshots region by region |
| No existing element, copy or feature was removed or replaced without approval | Silent removals are regressions | List every element visible before; confirm each is still there |
| No meta text on the deliverable (measurements, "Option A", rationale, helper captions) | The screen must be shippable as-is | Read every visible string; anything addressed to the reviewer goes |
| When a reference was given, the result was compared side by side | "Looks similar" from memory is unreliable | Two screenshots at the same size next to each other; differences listed |

## 2. Tokens and consistency

| What | Why | How |
| --- | --- | --- |
| No raw colours in components (hex, rgb, named, arbitrary `[#...]`) (auto) | One change to the brand must change the whole product | `grep -nE '#[0-9a-fA-F]{3,8}\b|rgb\(|\[#' src/components` ignoring the token file |
| Spacing only from the scale; no arbitrary `p-[13px]` (auto) | Rhythm comes from a scale | grep for `-\[` arbitrary values; measure gaps in the screenshot |
| Font sizes and weights only from the type scale | Too many sizes flatten hierarchy | Count distinct sizes per screen (aim <= 5) |
| Radii, shadows, durations from tokens | Mixed radii look accidental | Inspect computed styles of cards, inputs, buttons |
| Dark mode works through tokens, not per-component overrides | Overrides drift | Toggle theme; look for unreadable text, white flashes, hard-coded surfaces |
| Same thing looks the same everywhere (buttons, inputs, cards) | Inconsistency reads as bugs | Compare instances of each primitive across screens |

## 3. Primitives and behaviour

| What | Why | How |
| --- | --- | --- |
| Overlays, menus, selects, tabs, tooltips, toasts come from the installed headless library | Hand-rolled widgets miss focus, Escape, scroll lock, ARIA | Read the imports of the changed files |
| Dialog: focus moves in, Tab stays inside, Escape closes, focus returns to the trigger | Keyboard and screen-reader users get lost otherwise | Operate it with the keyboard only |
| Menus/selects: arrow keys, typeahead, Enter/Space, Escape | Expected desktop behaviour | Keyboard-only run |
| Destructive actions confirm with explicit wording, or offer undo | Prevent data loss | Trigger each destructive action |
| Every interactive element is a real `button`/`a`/input (not a clickable `div`) | Keyboard and AT support | Inspect the DOM; Tab through the page |

## 4. Layout and composition

| What | Why | How |
| --- | --- | --- |
| One clear focal point and one primary action per region | Users must know where to start and what to do | Squint test on the screenshot; count solid primary buttons per card/section |
| Container insets equal on all sides (unless intentionally different) | Uneven padding reads as broken | Measure padding of cards, dialogs, sheets in devtools |
| Elements align to a grid or shared start edge; icons centred with text | Misalignment is the most visible sloppiness | Overlay guides or check `getBoundingClientRect` lefts/rights |
| Related items closer than unrelated ones | Proximity communicates grouping | Compare gaps inside vs between groups |
| No horizontal scroll at 375 px; nothing overflows its container (auto) | Mobile breakage | Resize; `document.documentElement.scrollWidth > innerWidth` |
| No clipped or overlapping text, no control covered by another (auto) | Unreadable or unclickable UI | Screenshots at each width; hover/tap each control |
| Line length 45-75 characters for body text | Readability | Measure the widest paragraph |
| Sticky/fixed elements do not cover content or each other | Hidden content and controls | Scroll each page fully at each width |

## 5. States

| What | Why | How |
| --- | --- | --- |
| Empty state explains what goes here and offers one action | Blank areas look broken | Render with zero items |
| Loading uses a skeleton in the final layout shape; no layout shift when data arrives | Perceived speed, no jumping | Throttle network; watch CLS |
| Error state says what happened and how to recover (retry) | Dead ends lose users | Force a failed request |
| Disabled, selected/active, hover, focus-visible, pressed states all exist and differ | Feedback for every interaction | Tab and hover through every control |
| Long text (long names, long translations, long numbers) wraps or truncates gracefully with a title/tooltip | Real data is messy | Replace content with 3x longer strings |
| One item, many items (100+), and very large numbers | Layout must hold at the extremes | Seed data at the extremes |
| Form validation: inline, next to the field, linked with `aria-describedby`, focus moves to the first error | Users fix errors faster | Submit an invalid form |

## 6. Accessibility

| What | Why | How |
| --- | --- | --- |
| Text contrast >= 4.5:1 (>= 3:1 for >= 24 px or bold >= 18.7 px); UI boundaries and icons >= 3:1 (auto) | WCAG 2.2 AA | Contrast checker on real colours in both themes |
| Visible focus indicator on every focusable element | Keyboard users must see where they are | Tab through; never `outline: none` without a replacement |
| Every control has an accessible name; icon-only buttons have `aria-label` | Screen readers announce "button" otherwise | Accessibility tree in devtools |
| Inputs have visible labels (placeholder is not a label) | Labels vanish when typing | Look at filled forms |
| Tap targets >= 44 x 44 px on touch layouts, >= 24 x 24 everywhere (auto) | Fat-finger errors | Measure at 375 px |
| Headings in order, landmarks (`header`, `nav`, `main`) present | Navigation by AT | Heading outline in devtools |
| Motion respects `prefers-reduced-motion`; nothing flashes > 3 times/second | Vestibular safety | Emulate reduced motion; everything still works |
| Colour is never the only carrier of meaning | Colour-blind users | Grayscale screenshot: is state still clear? |
| `lang` and `dir` set on `<html>`; mixed-language runs isolated | Pronunciation and bidi correctness | Inspect the root and mixed strings (`rtl-persian.md`) |

## 7. RTL and Persian (when the product is RTL)

| What | Why | How |
| --- | --- | --- |
| No physical left/right in layout code (`ml-`, `pl-`, `left-`, `text-left`, `rounded-l`) (auto) | Breaks when direction flips | grep the changed files |
| Layout mirrors: start edge on the right, back arrows point right | Natural reading order | Compare LTR and RTL screenshots |
| Only directional icons are mirrored | Mirrored play buttons and checkmarks are wrong | Review every icon against `stack/lucide.md` |
| Persian digits and number-unit order in Persian copy | Mixed digits look broken | Read every number on screen |
| Latin runs (emails, URLs, code, phone numbers) display correctly | Bidi reordering garbles them | Check strings ending in punctuation or starting with Latin |

## 8. Motion

| What | Why | How |
| --- | --- | --- |
| Motion explains a change (enter/exit/layout) and uses the motion tokens | Random motion is noise | List every animation and its purpose |
| Only `transform`/`opacity` animate | Jank on low-end devices | Performance panel: no layout/paint per frame |
| Durations short (100-350 ms for UI) and consistent | Slow UI feels broken | Read the values |

## 9. Content and data

| What | Why | How |
| --- | --- | --- |
| Real copy and data from the primary source; no lorem ipsum or invented figures | Fake data hides layout and trust problems | Trace each number to its source |
| Copy in the product's language and tone; consistent terms for the same thing | Confusion | Read all strings once |
| Numbers formatted for the locale (separators, currency, dates) | Readability | `Intl` formatting in code |

## 10. Technical

| What | Why | How |
| --- | --- | --- |
| No console errors or warnings from the change (auto) | Hidden failures | Browser console on load and during interaction |
| No hydration mismatch warnings (SSR apps) | Flicker and broken state | Console on first load |
| Images have dimensions and `alt`; LCP image prioritised | Layout shift, accessibility | Inspect `img` elements |
| No new dependency without a written reason; no second UI/icon/motion library | Bundle and consistency | Diff `package.json` |
| Heavy pieces (charts, 3D, editors) lazy-loaded | First-load performance | Network panel on first load |

## Report template (builder)

```
Checked: 1440/768/375, light+dark, RTL; design_check (2 rounds), design_critique (1 round), checklist.
Fixed: <list>.
Still open / unverified: <list, plainly>.
Questions (max 3, each with a recommendation): <list>.
```
