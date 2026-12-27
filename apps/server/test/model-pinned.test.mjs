// A model the person picked in the chat's picker must survive a plan limit or a broken login on its
// own account: the run moves to the next account THAT RUNS THE SAME MODEL, never to whatever model
// another account happens to default to (owner 2026-11-28: «گزارش خیلی داشتیم که با اینکه مدل
// دیگه‌ای انتخاب شده ولی با یک مدل خیلی ضعیف‌تر کار پیش می‌ره»).
//
// And a model switched off on an engine account (Engines page) is neither in the picker nor in
// routing: not as a default, not as a fallback.
import test from "node:test";
import assert from "node:assert/strict";
import { pickRoute, scopeSwitch } from "../src/plan-fallback.mjs";
import { keepPinnedModel, modelOff, parseOffModels } from "../src/model-policy.mjs";
import { rankByState } from "../src/engine-state.mjs";

const ok = () => ({ state: "ok" });
const limited = () => ({ state: "limited", until: Date.now() + 3_600_000 });

// What rawModelCandidates builds for a chat pinned on gemini-4-hydrogen (account antigravity3),
// before keepPinnedModel: the pinned account, then every other account with ITS default model.
const raw = [
  { provider: "antigravity3", model: "gemini-4-hydrogen" },
  { provider: "antigravity", model: "gemini-3.1-pro" },
  { provider: "antigravity2", model: "gemini-4-argon" },
  { provider: "zai", model: "glm-5.3-flash" },
  { provider: "openrouter", model: "openai/gpt-4o-mini" },
  { provider: "antigravity4", model: "gemini-3-flash" },
];
const kind = (id) => (/^antigravity\d*$/.test(id) ? "plan-antigravity" : id);
const sharedPlan = { kind, samePool: (a, b) => kind(a) === kind(b) };
function route(list, stateOf) {
  const home = list[0];
  const scoped = scopeSwitch(list, { home, auto: () => true });
  const ranked = rankByState(scoped, stateOf);
  return pickRoute(ranked, { usable: (id) => stateOf(id).state === "ok", enabled: () => true, kindOf: kind, sameGroup: (a, b) => kind(a) === kind(b), homeProvider: home.provider, moveOn: true });
}

test("the list as built today: a limit on the pinned account runs the NEXT ACCOUNT'S DEFAULT MODEL", () => {
  const picked = route(raw, (id) => (id === "antigravity3" ? limited() : ok()));
  assert.equal(picked.provider, "antigravity");
  assert.equal(picked.model, "gemini-3.1-pro", "not gemini-4-hydrogen");
});

test("keepPinnedModel: the same model on the other accounts of its kind comes right behind, before any other model", () => {
  const out = keepPinnedModel(raw, sharedPlan);
  assert.deepEqual(out.slice(0, 5).map((c) => `${c.provider}:${c.model}`), [
    "antigravity3:gemini-4-hydrogen",
    "antigravity:gemini-4-hydrogen",
    "antigravity2:gemini-4-hydrogen",
    "antigravity4:gemini-4-hydrogen",
    "antigravity:gemini-3.1-pro",
  ], "the same model on every sibling account first, each account's own default only after them");
  assert.equal(out.length, raw.length + 3);
  const picked = route(out, (id) => (id === "antigravity3" ? limited() : ok()));
  assert.equal(picked.provider, "antigravity");
  assert.equal(picked.model, "gemini-4-hydrogen", "the model the person chose, on the next account of its kind");
});

test("keepPinnedModel: with every sibling limited too, the other models still come after them", () => {
  const out = keepPinnedModel(raw, sharedPlan);
  const down = new Set(["antigravity3", "antigravity", "antigravity2", "antigravity4"]);
  const stateOf = (id) => (down.has(id) ? limited() : ok());
  // Without moveOn (e.g. consult): waits on the chosen model on the account that frees first.
  const scoped = scopeSwitch(out, { home: out[0], auto: () => true });
  const waited = pickRoute(rankByState(scoped, stateOf), { usable: (id) => stateOf(id).state === "ok", enabled: () => true, kindOf: kind, sameGroup: (a, b) => kind(a) === kind(b), homeProvider: out[0].provider });
  assert.equal(waited.model, "gemini-4-hydrogen");
  // One sibling comes back: the chosen model runs there, not another vendor's default model.
  const back = (id) => (id === "antigravity4" ? ok() : limited());
  assert.equal(pickRoute(rankByState(scoped, back), { usable: (id) => back(id).state === "ok", enabled: () => true, kindOf: kind, sameGroup: (a, b) => kind(a) === kind(b), homeProvider: out[0].provider, moveOn: true }).model, "gemini-4-hydrogen");
  // With every sibling limited and moveOn: the next vendor's usable model is reached, after every sibling.
  assert.equal(pickRoute(rankByState(scoped, stateOf), { usable: (id) => stateOf(id).state === "ok", enabled: () => true, kindOf: kind, sameGroup: (a, b) => kind(a) === kind(b), homeProvider: out[0].provider, moveOn: true }).model, "glm-5.3-flash");
  const at = (m) => out.findIndex((c) => c.model === m);
  assert.ok(Math.max(at("gemini-4-hydrogen")) < Math.min(at("gemini-3.1-pro"), at("glm-5.3-flash")), "every copy of the chosen model precedes any other model");
});

test("keepPinnedModel: every account is listed once, and an account whose default IS the pinned model is not copied", () => {
  const list = [
    { provider: "a1", model: "m-x" },
    { provider: "a2", model: "m-x" },
    { provider: "a3", model: "m-y" },
  ];
  const out = keepPinnedModel(list, { kind: () => "k", samePool: () => true });
  assert.deepEqual(out.map((c) => `${c.provider}:${c.model}`), ["a1:m-x", "a3:m-x", "a2:m-x", "a3:m-y"]);
  const ids = out.map((c) => c.provider);
  assert.equal(new Set(out.map((c) => c.provider + c.model)).size, out.length, "no (account, model) twice");
  assert.ok(["a1", "a2", "a3"].every((id) => ids.includes(id)));
});

test("keepPinnedModel: no pinned model («auto»), a list of one, or a bare model nothing else carries: unchanged", () => {
  const auto = [{ provider: "a1", model: "auto" }, { provider: "a2", model: "m-y" }];
  assert.deepEqual(keepPinnedModel(auto, { kind: () => "k" }), auto);
  assert.deepEqual(keepPinnedModel([raw[0]], { kind }), [raw[0]]);
  // The Claude side already repeats the model over its accounts (the session carries over): no third copy.
  // On the Claude side the twins are of no use (the session carries only between logins) but harmless:
  // opus on claude-3 is tried before its own sonnet.
  const claude = [{ provider: "claude", model: "opus" }, { provider: "claude-2", model: "opus" }, { provider: "claude-3", model: "sonnet" }];
  assert.deepEqual(keepPinnedModel(claude, { kind: () => "claude", samePool: () => true }).map((c) => `${c.provider}:${c.model}`), ["claude:opus", "claude-3:opus", "claude-2:opus", "claude-3:sonnet"]);
});

test("keepPinnedModel: the effort a candidate carries is kept on its copies", () => {
  const out = keepPinnedModel([{ provider: "a1", model: "m-x", effort: "high" }, { provider: "a2", model: "m-y", effort: null }], { kind: () => "k", samePool: () => true });
  assert.equal(out[1].provider, "a2");
  assert.equal(out[1].model, "m-x");
  assert.equal(out[1].effort, "high");
});

test("a rejected SubQ login only carries its model to another OpenAI-compatible account that lists it", () => {
  const subq = { provider: "openai-subq", model: "subq-savant-1.4" };
  const xingchi = { provider: "openai-xingchi", model: "gpt-6.1-sol" };
  const candidates = [subq, xingchi];
  const routing = {
    enabled: () => true,
    usable: (id) => id === xingchi.provider,
    broken: (id) => id === subq.provider,
    pinnedModel: subq.model,
  };
  const pick = (catalog, allowed) => {
    const list = keepPinnedModel(candidates, { kind: () => "openai", lists: () => catalog, allowed });
    return pickRoute(rankByState(list, (id) => ({ state: routing.broken(id) ? "auth" : "ok" })), routing);
  };
  const supported = [{ id: "SUBQ-SAVANT-1.4" }];
  assert.deepEqual(pick([]), xingchi);
  assert.deepEqual(pick([{ id: xingchi.model }]), xingchi);
  assert.deepEqual(pick(supported, () => false), xingchi);
  assert.equal(pick(supported).model, subq.model);
});

test("off models: a list of ids, one per line; an unknown entry switches nothing off", () => {
  assert.deepEqual(parseOffModels(""), []);
  assert.deepEqual(parseOffModels(null), []);
  assert.deepEqual(parseOffModels(" gemini-3-flash \nGPT-4O-MINI\r\ngemini-3-flash"), ["gemini-3-flash", "gpt-4o-mini"]);
  assert.deepEqual(parseOffModels(["a", " B "]), ["a", "b"]);
  // A comma-separated list (what a page may send) and a mix of both.
  assert.deepEqual(parseOffModels("gemini-3-flash, gemini-4-hydrogen"), ["gemini-3-flash", "gemini-4-hydrogen"]);
  assert.deepEqual(parseOffModels(["x,y", "z\nw, x"]), ["x", "y", "z", "w"]);
  assert.deepEqual(parseOffModels([["nested"], 42, null, undefined]), ["nested", "42"]);
  assert.deepEqual(parseOffModels({ nope: true }), []);
});

test("off models: a switched-off model is off on that account only, whatever its letter case", () => {
  assert.equal(modelOff("a1", "gemini-3-flash", [{ id: "a1", off: ["gemini-3-flash"] }]), true);
  assert.equal(modelOff("a1", "GEMINI-3-FLASH", [{ id: "a1", off: ["gemini-3-flash"] }]), true);
  assert.equal(modelOff("a2", "gemini-3-flash", [{ id: "a1", off: ["gemini-3-flash"] }]), false, "another account");
  assert.equal(modelOff("a1", "gemini-4-hydrogen", [{ id: "a1", off: ["gemini-3-flash"] }]), false);
  assert.equal(modelOff("a1", "auto", [{ id: "a1", off: ["auto"] }]), false, "«auto» is no model: it stays routable");
  assert.equal(modelOff("a1", "gemini-3-flash", []), false);
  assert.equal(modelOff("a1", null, [{ id: "a1", off: ["x"] }]), false);
});

// dropMissingModels: an account whose DEFAULT model the vendor took off it is not a route (owner
// 2026-11-28: installs answered «مدل gemini-3.1-pro روی این حساب آنتی‌گریویتی نیست» all day: the
// candidate was picked as a healthy account, then the run died).
import { dropMissingModels } from "../src/model-policy.mjs";
const listsOf = {
  antigravity: ["gemini-4-hydrogen", "gemini-3.8-flash", "gemini-3-flash"], // gemini-3.1-pro is gone
  antigravity2: ["gemini-4-argon"],
  zai: ["glm-5.3-flash"],
};
const drop = (list, isPin) => dropMissingModels(list, { lists: (id) => listsOf[id], isPin });

test("dropMissingModels: a default model the account no longer lists is dropped, the others stay", () => {
  const out = drop(raw);
  assert.deepEqual(out.map((c) => `${c.provider}:${c.model}`), [
    "antigravity3:gemini-4-hydrogen", // no list read for antigravity3: never dropped
    "antigravity2:gemini-4-argon",
    "zai:glm-5.3-flash",
    "openrouter:openai/gpt-4o-mini", // no list for openrouter
    "antigravity4:gemini-3-flash",
  ], "antigravity:gemini-3.1-pro is gone");
});

test("dropMissingModels: the chat's own pin is never dropped, even when its account no longer lists it", () => {
  const pinnedList = [{ provider: "antigravity", model: "gemini-3.1-pro" }, ...raw];
  const out = drop(pinnedList, (c) => c.provider === "antigravity" && c.model === "gemini-3.1-pro");
  assert.equal(out[0].provider, "antigravity");
  assert.equal(out[0].model, "gemini-3.1-pro");
  // The same account with the same model is the pin too and stays: the list has no entry to drop here.
  assert.deepEqual(out.map((c) => `${c.provider}:${c.model}`), ["antigravity:gemini-3.1-pro", "antigravity3:gemini-4-hydrogen", "antigravity:gemini-3.1-pro", "antigravity2:gemini-4-argon", "zai:glm-5.3-flash", "openrouter:openai/gpt-4o-mini", "antigravity4:gemini-3-flash"]);

  // The pin is recognised by account + model, never by position: a list whose FIRST entry is not the
  // pin still loses the missing default.
  // A pin on ANOTHER model of the same account does not save the missing default: the pin is kept,
  // the missing default goes.
  const pinnedOther = drop([{ provider: "antigravity", model: "gemini-3.8-flash" }, { provider: "antigravity", model: "gemini-3.1-pro" }, { provider: "zai", model: "glm-5.3-flash" }], (c) => c.provider === "antigravity" && c.model === "gemini-3.8-flash");
  assert.deepEqual(pinnedOther.map((c) => `${c.provider}:${c.model}`), ["antigravity:gemini-3.8-flash", "zai:glm-5.3-flash"]);
});

test("dropMissingModels: case and «auto» — an «auto» candidate or one with no model is never dropped", () => {
  const list = [
    { provider: "antigravity", model: "GEMINI-4-HYDROGEN" }, // same model, other case
    { provider: "zai", model: "auto" },
    { provider: "openrouter", model: null },
  ];
  assert.deepEqual(drop(list), list);
});

test("dropMissingModels: the whole list is kept when nothing can be dropped", () => {
  assert.equal(drop([]).length, 0);
  assert.equal(drop(raw).length, raw.length - 1);
});

// The caller trusts a list only for a plan account (the vendor's own catalog). A key account's list
// (whatever its baseUrl answered) and demo mode's made-up [{id:"demo"}] must never drop a candidate:
// the caller passes null for those, and null means «nothing says the model is missing».
test("dropMissingModels: no trusted list (null) keeps everything — demo mode and key accounts are safe", () => {
  const demo = [
    { provider: "openai-antigravity", model: "gemini-3.1-pro" },
    { provider: "openai-zai", model: "glm-5.3-flash" },
    { provider: "openrouter", model: "openai/gpt-4o-mini" },
  ];
  assert.deepEqual(dropMissingModels(demo, { lists: () => null }), demo);
  assert.deepEqual(dropMissingModels(demo, { lists: () => [] }), demo, "an empty list is not a verdict either");
});

// The filter may leave nothing (every candidate's default is gone). The caller then keeps the original
// list: a chat must always have a route, and the vendor's own error says what is wrong.
test("dropMissingModels: it may return an empty list — the caller keeps the original one then", () => {
  const alone = [{ provider: "antigravity", model: "gemini-3.1-pro" }];
  assert.deepEqual(drop(alone, () => false), []);
});

// The re-point: an inherited default (nobody chose that model — the run just took the account's
// default) moves to the first model the account still serves, so the run stays on its own account
// instead of dying or falling to the next engine. A model someone chose by name is dropped, not
// re-pointed: the picker shows what is gone.
test("dropMissingModels: an inherited default the account no longer serves re-points to its first model", () => {
  const inh = (c) => c.inherited === true;
  const out = dropMissingModels([
    { provider: "antigravity", model: "gemini-3.1-pro", inherited: true },
    { provider: "antigravity2", model: "gemini-4-argon", inherited: true },
    { provider: "zai", model: "glm-5.3-flash" },
  ], { lists: (id) => listsOf[id], inherited: inh });
  assert.deepEqual(out.map((c) => `${c.provider}:${c.model}`), ["antigravity:gemini-4-hydrogen", "antigravity2:gemini-4-argon", "zai:glm-5.3-flash"]);
  assert.equal(out[0].inherited, true, "still inherited: nobody chose it");
  // The chosen-by-name one in the same list is still dropped.
  assert.deepEqual(out.map((c) => c.provider), ["antigravity", "antigravity2", "zai"]);
  // An empty list is no verdict: the inherited candidate stays as it was.
  const kept = dropMissingModels([{ provider: "antigravity", model: "gemini-3.1-pro", inherited: true }], { lists: () => [], inherited: inh });
  assert.deepEqual(kept, [{ provider: "antigravity", model: "gemini-3.1-pro", inherited: true }]);
});
