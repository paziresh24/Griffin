// The model picker tells the truth about what the chat runs on, and a model switched off on an
// engine account is visibly off (owner 2026-11-28: «گزارش خیلی داشتیم که با اینکه مدل دیگه‌ای
// انتخاب شده ولی با یک مدل خیلی ضعیف‌تر کار پیش می‌ره … اینکه نمی‌شه برای یک موتور یک سری از
// مدل‌ها رو خاموش یا روشن کرد هم بده»). Structural, like composer.test.mjs.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const read = (p) => fs.readFileSync(new URL(p, import.meta.url), "utf8");
const controls = read("../src/components/Controls.jsx");
const thread = read("../src/components/Thread.jsx");
const providers = read("../src/components/Providers.jsx");

test("the composer asks the server what the chat really runs on and hands it to both pickers", () => {
  const composer = thread.slice(thread.indexOf("function Composer("), thread.indexOf("function ComposerImage("));
  assert.match(composer, /\/api\/chats\/\$\{chatId\}\/route/, "the route of this chat is read");
  assert.match(composer, /chatId && String\(model \|\| ""\)\.includes\(":"\)/, "…only for a chat pinned on a model");
  assert.match(composer, /usePolling\(routePath, 60_000\)/, "…once a minute, not on every render");
  const pickers = composer.match(/<ModelPicker\b[^>]*>/g) || [];
  assert.equal(pickers.length, 2, "the docked and the nova composer each have one");
  for (const p of pickers) assert.match(p, /route=\{route\}/, "each picker gets the real run");
});

test("when the run is not the pinned model, the chip and the menu say which model runs and why", () => {
  const picker = controls.slice(controls.indexOf("export function ModelPicker("));
  assert.match(picker, /route = null \}\) \{/, "route is optional: other callers keep working");
  assert.match(picker, /const pin = pinnedOf\(model\);/, "the pin is read from the chat's own model");
  assert.match(picker, /const otherModel = moved && !keptModel(?: && !retired)?;/, "the same model on a sibling account is not a downgrade");
  assert.match(picker, /t\("فعلاً با"\)\}<\/span>\s*<b[^>]*>\{route\.run\.model\}<\/b>/, "the menu names the model that runs");
  assert.match(picker, /\{route\.why \? <span[^>]*>\{route\.why\}<\/span> : null\}/, "…and the server's reason (the plan limit, the refused login)");
  assert.match(picker, /same \? t\("هم‌رده"\) : t\("مدل دیگر"\)/, "a short tag says whether it is the same tier or a different model");
  assert.match(picker, /otherModel \? <span[^>]*bg-amber-500/, "the chip carries a dot only for a real downgrade");
  assert.match(picker, /const chipName = actualName && actualName !== name \? `\$\{name\} → \$\{actualName\}` : name;/, "the chip itself names the actual running/routed model when it differs from the pin");
});

test("the menu groups accounts by service behind one account button, lists every model of the service once, and routes each pick to an account that can run it", () => {
  const picker = controls.slice(controls.indexOf("export function ModelPicker("));
  assert.match(controls, /export function familyOf\(info, id\)/, "one rail entry per service");
  assert.match(picker, /const shown = families\.filter\(\(f\) => f\.ids\.some\(ready\) \|\| \(Boolean\(model\) && f\.ids\.includes\(current\)\)\);/, "a service with no account on is not offered, except this chat's");
  assert.match(picker, /if \(m\.off && !pinnedHere\) continue;/, "off models are hidden, except this chat's pin");
  assert.match(picker, /const target = e\.has\.includes\(sel\) && usable\(sel, e\.m\) \? sel : e\.has\.find\(\(id\) => usable\(id, e\.m\)\) \|\| null;/, "a model the chosen account lacks goes to one that has it and can run now");
  assert.match(picker, /onClick=\{\(\) => \{ if \(!off\) pick\(`\$\{e\.target\}:\$\{e\.id\}`\); \}\}/, "a model no account can run now is shown but not picked");
  assert.match(picker, /aria-expanded=\{acctOpen\}/, "accounts sit behind one button, not a row of chips");
  assert.match(picker, /return f\.ids\.find\(usable\) \|\| f\.ids\.find\(ready\) \|\| f\.ids\[0\];/, "the account shown is one that can run now");
  assert.doesNotMatch(picker, /line-through/);
});

test("the Engines page has a switch per model of an account, sends the list with the save, and shows the count on the card", () => {
  // The model rows (switch + context window per model) sit just above the editor that uses them.
  const editor = providers.slice(providers.indexOf("function ModelRows("));
  assert.match(editor, /new Set\(\(provider\.offModels \|\| \[\]\)/, "opens with what is stored");
  assert.match(editor, /\.\.\.\(provider\.models\?\.length \|\| provider\.offModels\?\.length \? \{ offModels: \[...off\], \.\.\.\(applyToGroup \? \{ applyOffToGroup: true \} : \{\}\) \} : \{\}\)/, "saves the list and optional group propagation");
  assert.match(editor, /groupSiblings > 0/, "offers applying off/on models across sibling accounts of the same provider");
  assert.match(editor, /setOff\(\(prev\) => \{ const next = new Set\(prev\); next\.delete\(v\.toLowerCase\(\)\); return next; \}\)/, "choosing a default model switches it back on");
  assert.match(editor, /const isDefault = Boolean\(model\) && id\.toLowerCase\(\) === model\.trim\(\)\.toLowerCase\(\);/, "the default is recognised whatever its letter case");
  assert.match(editor, /const isOff = isDefault \? false : off\.has\(id\.toLowerCase\(\)\);/, "…and is never shown off");
  // The one shared Switch (components/Switch.jsx); its `label` is the aria-label.
  assert.match(editor, /<UiSwitch[\s\S]{0,200}checked=\{!isOff\}/, "one switch per model");
  assert.match(editor, /label=\{t\("مدل \{name\}", \{ name: m\.name \|\| id \}\)\}/, "each switch is named after its model");
  assert.match(editor, /role="switch"|\{t\("پیش‌فرض"\)\}/, "the default is labelled, not switchable");
  assert.match(providers, /p\.offModels\?\.length \? \(/, "the card shows how many are off");
  assert.match(providers, /t\("\{n\} مدل خاموش", \{ n: p\.offModels\.length\.toLocaleString\(locale\) \}\)/);
});

test("unpinned non-frontier (more) models stay behind «قدیمی‌تر» and search reaches every service", () => {
  const picker = controls.slice(controls.indexOf("export function ModelPicker("));
  assert.match(picker, /const listed = entries\.filter\(\(e\) => !e\.more \|\| e\.favorite\);/);
  assert.match(picker, /const olderBrowsing = listed\.length \? entries\.filter\(\(e\) => e\.more && !e\.favorite\) : \[\];/);
  assert.match(picker, /shown\.map\(\(f\) => \(\{ f, own: entriesOf\(f\)\.filter\(matches\) \}\)\)/, "search reaches every service, older models included");
});

test("model names read as a person says them", async () => {
  const { humanModelName } = await import("../src/model-names.js");
  assert.equal(humanModelName({ id: "glm-5.4" }), "GLM 5.4");
  assert.equal(humanModelName({ id: "claude-sonnet-5-5" }), "Claude Sonnet 5.5");
  assert.equal(humanModelName({ id: "gemini-4-neon", name: "Gemini 4 Neon" }, "antigravity"), "Neon");
  assert.equal(humanModelName({ id: "gemini-3.8-flash", name: "Gemini 3.8 Flash" }, "antigravity"), "Gemini 3.8 Flash");
  assert.equal(humanModelName({ id: "opus", name: "opus", label: "Opus 5.5" }), "Opus 5.5");
  assert.equal(humanModelName({ id: "hf:moonshotai/Kimi-K3.1-Pro" }), "Kimi K3.1 Pro");
  // a bare id string (runs, usage rows), with or without its account prefix
  assert.equal(humanModelName("claude-sonnet-5-5"), "Claude Sonnet 5.5");
  assert.equal(humanModelName("openai-antigravity2:gemini-4-neon"), "Gemini 4 Neon");
  assert.equal(humanModelName(""), "");
});

test("every new Persian string has an English translation", () => {
  for (const [file, source] of [["Controls.json", controls], ["Providers.json", providers]]) {
    const en = JSON.parse(read(`../src/i18n/en/${file}`));
    // The strings this change added (the others were translated — or left — before it).
    const keys = [...new Set([...source.matchAll(/\bt\(\s*"((?:[^"\\]|\\.)*)"/g)].map((m) => m[1]))].filter((k) => /اجرا:|روی \{account\}|خاموش است|روشنش کنید|روی این موتور خاموش|مدل‌های این موتور|^مدل خاموش|^خاموش$|^مدل \{name\}$|مدل خاموش است$/.test(k));
    for (const k of keys) assert.ok(k in en, `${file} lacks: ${k}`);
  }
});

test("blocked, license-refused, auth-expired and credit-empty accounts show red in the model picker instead of green", () => {
  assert.match(controls, /\["bad_key", "blocked", "license"\]\.includes\(e\.cause\)/);
  assert.match(controls, /const brokenInfo = \(info\) => Boolean\(info\?\.blocked \|\| info\?\.licenseRequired \|\| info\?\.state === "auth" \|\| info\?\.state === "credit"\)/);
  assert.match(controls, /const usable = \(id, m = null\) => ready\(id\) && !isBroken\(id\) && !limitedNow\(infoOf\(id\), m\)/);
  assert.match(controls, /const dot = \(id\) => \(isBroken\(id\) \? "bg-red-500"/);
  assert.match(controls, /accountIssueTag\(info\)/);
});

test("model picker uses OrbitGlyph, groups «همه» by capability with heavy models in deep, offers a steady 2-icon provider view switch, and renders a dark-safe effort tooltip", () => {
  assert.match(controls, /function OrbitGlyph\(/);
  assert.match(controls, /function ModelScoreTooltip\(/);
  assert.match(controls, /if \(isDeepByName\(id\)\) return "deep";/, "Opus and other heavy models stay under deep work");
  assert.match(controls, /family: "__all__"/, "«همه» tab on the rail");
  assert.match(controls, /aria-label=\{t\("نحوهٔ نمایش"\)\}/, "steady 2-icon segmented toggle inside provider tabs");
  assert.match(controls, /bg-card p-2\.5 text-xs text-card-foreground shadow-xl/, "hover card uses theme-native dark/light surface");
  assert.match(controls, /EFFORT_SHORT_EN = \{ low: "Low", medium: "Medium", high: "High", xhigh: "Xhigh", max: "Max" \}/, "effort chips: Claude's English words in both languages (owner 2026-12-21)");
});

test("an account click keeps the current model when available and exposes the running account", () => {
  assert.match(controls, /m\.provider === id && m\.id === curId && !m\.off && usable\(id, m\)/);
  assert.match(controls, /if \(sameModel && model !== [^\n]+\)\s*\{\s*pick\(/);
  assert.match(controls, /activeAccountId = route\?\.run\?\.provider \|\| current/);
  assert.match(controls, /t\("حساب اجرا"\)/);
});


test("after choosing an account, its menu does not offer models from a sibling account", () => {
  assert.match(controls, /const explicit = picked\[f\.key\] === sel/);
  assert.match(controls, /const accountIds = explicit \? \[sel\] :/);
  assert.match(controls, /for \(const id of accountIds\)/);
  assert.match(controls, /activeAccountNumber\.toLocaleString\(locale\)/);
});

test("a chat whose own account the owner removed or turned off shows the model that runs, without «X → Y»", () => {
  const picker = controls.slice(controls.indexOf("export function ModelPicker("));
  assert.match(picker, /const retired = Boolean\(moved && route\?\.retired\)/);
  assert.match(picker, /const otherModel = moved && !keptModel && !retired/, "no amber dot and no arrow");
  assert.match(picker, /const name = retired \? nameOf\(route\.run\.provider, route\.run\.model\)/, "the chip names the running model");
  assert.match(picker, /\{moved && !retired \? \(\(\) => \{/, "no «runs on another model» line in the menu");
});
