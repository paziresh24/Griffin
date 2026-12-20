import test from "node:test";
import assert from "node:assert/strict";

const store = new Map();
globalThis.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k), clear: () => store.clear() };
globalThis.document = { documentElement: { dataset: {} } };
store.set("griffin.lang", "fa"); // i18n.js sees a document: keep the Persian keys (no Vite glob in node)
const ui = await import("../src/ui-prefs.js");

test("presets: every flag has its Griffin value; a skin-only look draws Griffin's flags", () => {
  for (const f of ui.FLAGS) {
    assert.equal(typeof f.griffin, "boolean", f.key);
    assert.ok(f.label && f.hint && f.area, f.key);
  }
  const g = ui.presetOf("griffin");
  assert.equal(g.look, "griffin");
  assert.equal(g.flags.homeBoard, true);
  assert.deepEqual(g.flags.navHidden, ["telegram", "jobs", "incidents", "workbench"], "Griffin: «ایجنت‌های همکاران» shows by default, the rest under «بیشتر»");
  assert.deepEqual(ui.presetOf("nova"), { ...g, look: "nova" });
  assert.equal(ui.presetOf("nope").look, "griffin");
  assert.deepEqual(ui.LOOK_IDS, ["griffin", "nova"]);
});

test("a look this build no longer has (a stored look id) falls back to the default, silently", () => {
  assert.deepEqual(ui.cleanPrefs({ look: "retired-look", flags: { oneList: true } }), { flags: { oneList: true } });
  assert.equal(ui.resolvePrefs({ look: "retired-look", rev: ui.PREFS_REV, flags: {} }, "griffin").look, "griffin");
  assert.equal(ui.resolvePrefs({ look: "retired-look", rev: ui.PREFS_REV, flags: {} }, "nova").look, "nova");
  assert.deepEqual(ui.resolvePrefs(null, "retired-look"), ui.presetOf("griffin"));
  assert.deepEqual(ui.migrationSnapshot({ savedSkin: "retired-look", installLook: "griffin" }), ui.presetOf("griffin"));
  assert.deepEqual(ui.migrationSnapshot({ savedSkin: null, installLook: "retired-look" }), ui.presetOf("griffin"));
});

test("precedence: the user's choice > the migration snapshot > the install's preset", () => {
  // Nothing stored: the install's preset.
  assert.deepEqual(ui.resolvePrefs(null, "nova"), ui.presetOf("nova"));
  // A snapshot of a Griffin browser on a «نوا» install stays Griffin.
  const snap = { ...ui.migrationSnapshot({ savedSkin: "griffin", installLook: "nova" }), rev: ui.PREFS_REV };
  assert.deepEqual(ui.resolvePrefs(snap, "nova"), ui.presetOf("griffin"));
  // The user's later switch wins over the snapshot.
  const mine = { ...snap, flags: { ...snap.flags, oneList: true } };
  assert.equal(ui.resolvePrefs(mine, "nova").flags.oneList, true);
  // A flag added after the snapshot falls back to the install's preset.
  const old = { look: "griffin", flags: { homeBoard: true } };
  assert.equal(ui.resolvePrefs(old, "nova").flags.workLogOpen, ui.presetOf("nova").flags.workLogOpen);
  // Junk never reaches the page.
  assert.deepEqual(ui.cleanPrefs({ look: "x", flags: { oneList: "yes", navHidden: ["jobs", "x"], bogus: true } }), { flags: { navHidden: ["jobs"] } });
});

test("a preset change reaches copies saved before it once; a choice made after it stays", () => {
  assert.equal(ui.presetOf("griffin").flags.laterButton, true, "«بعداً» in Griffin's preset too");
  const before = { look: "griffin", flags: { ...ui.presetOf("griffin").flags, laterButton: false } };
  assert.equal(ui.resolvePrefs(before, "griffin").flags.laterButton, true, "saved before rev 1: the new preset applies");
  const after = { ...before, rev: ui.PREFS_REV };
  assert.equal(ui.resolvePrefs(after, "griffin").flags.laterButton, false, "turned off after rev 1: his choice");
});

test("rev 2: the usage ring, run footer, model names and edit links reach Griffin's saved copies once", () => {
  const keys = ["composerStats", "runFooterDetailed", "modelLabels", "editLinks"];
  const g = ui.presetOf("griffin").flags;
  for (const key of keys) assert.equal(g[key], true, key);
  const off = Object.fromEntries(keys.map((k) => [k, false]));
  const before = { look: "griffin", rev: 1, flags: { ...g, ...off } };
  for (const key of keys) assert.equal(ui.resolvePrefs(before, "griffin").flags[key], true, `${key}: saved at rev 1, the new preset applies`);
  const after = { ...before, rev: ui.PREFS_REV };
  for (const key of keys) assert.equal(ui.resolvePrefs(after, "griffin").flags[key], false, `${key}: turned off after rev 2 stays off`);
});

test("rev 5: nonClaudeHint is off in the preset and clears older saved copies", () => {
  assert.equal(ui.presetOf("griffin").flags.nonClaudeHint, false);
  const before = { look: "griffin", rev: 4, flags: { ...ui.presetOf("griffin").flags, nonClaudeHint: true } };
  assert.equal(ui.resolvePrefs(before, "griffin").flags.nonClaudeHint, false);
});

test("migration: what this browser showed — its saved skin, else the install's — and its own sidebar sections", () => {
  // Followed the install's default (no saved skin): the install's preset, exactly.
  assert.deepEqual(ui.migrationSnapshot({ savedSkin: null, installLook: "nova" }), ui.presetOf("nova"));
  assert.deepEqual(ui.migrationSnapshot({ savedSkin: null, installLook: "griffin" }), ui.presetOf("griffin"));
  // Chose «نوا» on a Griffin install (or the reverse): the chosen one.
  assert.deepEqual(ui.migrationSnapshot({ savedSkin: "nova", installLook: "griffin" }), ui.presetOf("nova"));
  // Griffin's sidebar sections, as set on this browser (griffin.sidebar.nav.v2).
  const g = ui.migrationSnapshot({ installLook: "griffin", nav: { style: "icons", hidden: ["workbench", "nope"] } });
  assert.deepEqual(g.flags.navHidden, ["workbench"]);
  assert.equal(g.flags.navIcons, true);
  // Only Griffin's sidebar read them: ignored under another look.
  assert.deepEqual(ui.migrationSnapshot({ installLook: "nova", nav: { style: "icons", hidden: [] } }), ui.presetOf("nova"));
});

test("first load after the update: the snapshot paints at once and is saved once; later loads take the server's copy", async () => {
  store.clear();
  store.set("griffin.skin", "nova");
  store.set("griffin.sidebar.nav.v2", JSON.stringify({ style: "list", hidden: [] }));
  ui.setInstallLook("griffin");
  assert.equal(document.documentElement.dataset.look, "nova", "painted before the server answers");
  const calls = [];
  let server = null;
  const request = async (url, opts = {}) => {
    calls.push([opts.method || "GET", opts.body]);
    if (opts.method === "PUT") server = opts.body;
    return { stored: server };
  };
  await ui.loadUiPrefs({ request });
  assert.deepEqual(calls.map((c) => c[0]), ["GET", "PUT"]);
  assert.equal(server.migrated, true);
  assert.equal(server.look, "nova");
  assert.deepEqual(server.flags, ui.presetOf("nova").flags);
  // Another device (no saved skin, a Griffin install) gets the same.
  store.clear();
  ui.setInstallLook("griffin");
  calls.length = 0;
  await ui.loadUiPrefs({ request });
  assert.deepEqual(calls.map((c) => c[0]), ["GET"], "nothing saved again");
  assert.equal(document.documentElement.dataset.look, "nova");
  assert.equal(JSON.parse(store.get("griffin.ui")).look, "nova", "cached for the next first paint");
});

test("repoChipsAlways: on in Griffin's preset; a copy saved before rev 4 follows the preset, a later choice stays", () => {
  assert.equal(ui.presetOf("griffin").flags.repoChipsAlways, true);
  assert.equal(ui.resolvePrefs({ rev: 3, flags: { repoChipsAlways: false } }, "griffin").flags.repoChipsAlways, true);
  assert.equal(ui.resolvePrefs({ rev: ui.PREFS_REV, flags: { repoChipsAlways: false } }, "griffin").flags.repoChipsAlways, false);
  assert.equal(ui.resolvePrefs({ rev: ui.PREFS_REV, flags: { repoChipsAlways: true } }, "griffin").flags.repoChipsAlways, true);
});

test("every switch holds: a flag whose preset changed once is not sent back to the preset by the switch itself", async () => {
  const sent = [];
  globalThis.fetch = async (url, init) => {
    sent.push(JSON.parse(init?.body || "null"));
    return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
  };
  for (const { key } of ui.FLAGS) {
    const was = ui.uiFlag(key);
    await ui.setUiPrefs({ flags: { [key]: !was } });
    assert.equal(ui.uiFlag(key), !was, `${key} flipped`);
    assert.equal(sent.at(-1).flags[key], !was, `${key} saved`);
    assert.equal(sent.at(-1).rev, ui.PREFS_REV);
    assert.equal(JSON.parse(store.get("griffin.ui")).rev, ui.PREFS_REV, "the next load does not migrate this copy");
    assert.equal(ui.resolvePrefs(JSON.parse(store.get("griffin.ui")), "griffin").flags[key], !was, `${key} survives a reload`);
    await ui.setUiPrefs({ flags: { [key]: was } });
    assert.equal(ui.uiFlag(key), was, `${key} back`);
  }
});

test("a preset as the starting point arrives whole", async () => {
  const flipped = Object.fromEntries(ui.FLAGS.map(({ key, griffin }) => [key, !griffin]));
  await ui.setUiPrefs({ flags: flipped });
  for (const { key, griffin } of ui.FLAGS) assert.equal(Boolean(ui.uiFlag(key)), !griffin, key);
  await ui.setUiPrefs({ flags: ui.presetOf("griffin").flags });
  for (const { key, griffin } of ui.FLAGS) assert.equal(Boolean(ui.uiFlag(key)), griffin, key);
});
