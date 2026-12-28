// End to end, on the real server (index.mjs in demo mode, a temp data dir): a chat pinned on a model
// keeps it across a plan limit on its own account, and a model switched off on an engine account is
// neither routed to nor offered (owner 2026-11-28: «گزارش خیلی داشتیم که با اینکه مدل دیگه‌ای
// انتخاب شده ولی با یک مدل خیلی ضعیف‌تر کار پیش می‌ره»).
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { openStore } from "../src/db.mjs";
import { createSecretStore } from "../src/secrets.mjs";
import { KINDS } from "../src/providers/ids.mjs";
import { freePort } from "./host-update-rig.mjs";

const SRC = new URL("../src/index.mjs", import.meta.url).pathname;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Two Antigravity sign-in accounts as a sign-in leaves them: a plan account is an openai-* id whose
// settings carry the plan, and its default model is the plan's own light one (gemini-3-flash) until
// the owner picks another. The first is at its plan limit, as a run's plan_limit result records it.
function seed(dir) {
  const store = openStore(path.join(dir, "griffin.sqlite"));
  store.setKv("engines", JSON.stringify([
    { id: "openai-antigravity", kind: "openai", enabled: true },
    { id: "openai-antigravity2", kind: "openai", enabled: true },
  ]));
  store.setKv("provider:openai-antigravity", JSON.stringify({ plan: "antigravity" }));
  store.setKv("provider:openai-antigravity2", JSON.stringify({ plan: "antigravity" }));
  store.setKv("engine-default", "openai-antigravity2");
  store.setKv("limited:openai-antigravity", Date.now() + 3_600_000);
  store.close();
}

async function startServer(dir, extraEnv = {}) {
  // A port the OS just handed out, not a random guess in a fixed range another process may hold.
  const port = await freePort();
  // Everything the server would create outside its data dir (the agents' workspace, the broker
  // socket) goes into the temp dir too: CI runs this as the unprivileged `node` user, where the
  // default /workspace is not writable (pipeline 63966: EACCES mkdir '/workspace').
  const env = {
    ...process.env,
    GRIFFIN_DEMO: "1",
    GRIFFIN_DATA: dir,
    GRIFFIN_WORKSPACE: path.join(dir, "workspace"),
    GRIFFIN_BROKER_SOCKET: path.join(dir, "broker.sock"),
    GRIFFIN_CLAUDE_CODE: "off", // no Claude Code in CI or the sandbox
    PORT: String(port), // index.mjs reads the bare PORT
    HOST: "127.0.0.1",
    GRIFFIN_HOST: "127.0.0.1",
    GRIFFIN_AUTH: "off", // demo, loopback only: no owner token, as the dev server runs
    ...extraEnv, // a test may leave demo mode (GRIFFIN_DEMO: "")
    HOME: dir, // ~/.claude, ~/.griffin-previews … of the test, never the runner's
    TZ: "UTC",
  };
  for (const k of Object.keys(env)) if (/^GRIFFIN_(PLAN_FALLBACK|ACCOUNT_BALANCE|CLAUDE_BACKGROUND_OFF)/.test(k)) delete env[k];
  const log = fs.openSync(path.join(dir, "server.log"), "w");
  const child = spawn(process.execPath, [SRC], { env, stdio: ["ignore", log, log] });
  const base = `http://127.0.0.1:${port}`;
  const stop = async () => {
    if (child.exitCode === null && child.signalCode === null) {
      const exited = new Promise((r) => child.once("exit", r));
      child.kill("SIGTERM");
      // A server that ignores SIGTERM must not keep the test process (and the CI job) alive.
      const hard = setTimeout(() => child.kill("SIGKILL"), 3000);
      await exited;
      clearTimeout(hard);
    }
    fs.closeSync(log);
  };
  // Up to 25 s for /api/health. On failure the child is killed (the test gets no stop() to call, and
  // a live child kept the whole CI job hanging until it was cancelled) and its log tail is reported.
  const started = Date.now();
  let why = "";
  while (Date.now() - started < 25_000) {
    if (child.exitCode !== null || child.signalCode !== null) {
      why = `server exited ${child.exitCode ?? child.signalCode}`;
      break;
    }
    try {
      const r = await fetch(`${base}/api/health`, { signal: AbortSignal.timeout(5000) });
      if (r.ok) return { api: makeApi(base), stop, port };
      why = `/api/health answered ${r.status}`;
    } catch (error) {
      why = `/api/health: ${error.cause?.code || error.name}`;
    }
    await sleep(100);
  }
  const waited = Date.now() - started;
  await stop();
  throw new Error(`server on :${port} did not come up in ${waited} ms (${why}); server.log tail:\n${fs.readFileSync(path.join(dir, "server.log"), "utf8").slice(-2000)}`);
}

function makeApi(base) {
  return async (method, url, body) => {
    const r = await fetch(base + url, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await r.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      /* html */
    }
    return { status: r.status, json, text };
  };
}

test("a pinned model survives a plan limit on its account; a switched-off model is neither run nor offered", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griffin-pinned-"));
  seed(dir);
  const { api, stop } = await startServer(dir);
  t.after(async () => {
    await stop();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  // A chat created on the strong model (as the picker's choice is sent with the first message).
  let r = await api("POST", "/api/chats", { title: "پین", text: "سلام", model: "openai-antigravity:gemini-4-hydrogen" });
  assert.equal(r.status, 201, r.text);
  const chatId = r.json.chat.id;
  assert.equal(r.json.chat.model, "openai-antigravity:gemini-4-hydrogen", r.text.slice(0, 300));

  r = await api("GET", `/api/chats/${chatId}/route`);
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(r.json.pinned, { provider: "openai-antigravity", model: "gemini-4-hydrogen" });
  assert.equal(r.json.run?.provider, "openai-antigravity2", "the next account of the same plan runs it");
  assert.equal(r.json.run?.model, "gemini-4-hydrogen", "…on the model the person chose, not the account's default gemini-3-flash");
  assert.equal(r.json.same, false);
  assert.match(r.json.why, /سقف/);
  assert.equal(r.json.retired, undefined, "a plan limit is a fallback the chip warns about");

  // The same chat once the limit is over: back on its own account.
  const store = openStore(path.join(dir, "griffin.sqlite"));
  store.setKv("limited:openai-antigravity", Date.now() - 1_000);
  store.close();
  r = await api("GET", `/api/chats/${chatId}/route`);
  assert.equal(r.json.run?.provider, "openai-antigravity");
  assert.equal(r.json.same, true);
  assert.equal(r.json.why, null);

  // The owner turns the chat's own account off: the chip names what runs, no «X → Y» (owner 2026-12-28).
  r = await api("PATCH", "/api/providers/openai-antigravity", { enabled: false });
  assert.equal(r.status, 200, r.text);
  r = await api("GET", `/api/chats/${chatId}/route`);
  assert.equal(r.json.run?.provider, "openai-antigravity2");
  assert.equal(r.json.retired, true);
});

test("a new chat is not pinned on a model no account can serve right now (owner 2026-12-12)", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griffin-pinned-"));
  seed(dir);
  // Both accounts of the plan are at their limit: nothing serves gemini-4-hydrogen now.
  const prep = openStore(path.join(dir, "griffin.sqlite"));
  prep.setKv("limited:openai-antigravity2", Date.now() + 3_600_000);
  prep.close();
  const { api, stop } = await startServer(dir);
  t.after(async () => {
    await stop();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  let r = await api("POST", "/api/chats", { title: "بی‌پین", text: "سلام", model: "openai-antigravity:gemini-4-hydrogen" });
  assert.equal(r.status, 201, r.text);
  assert.ok(!r.json.chat.model, `opens unpinned, got ${r.json.chat.model}`);
});

test("a model switched off on an engine account is not routed to there, and the page sees it off", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griffin-pinned-"));
  // The second account defaults to the STRONG model and the light one is only a fallback candidate:
  // switching the light one off must change where a chat pinned on it goes.
  seed(dir);
  const { api, stop } = await startServer(dir);
  const ro = openStore(path.join(dir, "griffin.sqlite"));
  t.after(async () => {
    ro.close();
    await stop();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const saved = () => JSON.parse(ro.getKv("provider:openai-antigravity2") || "{}");
  let r = await api("PATCH", "/api/providers/openai-antigravity2", { model: "gemini-4-hydrogen", offModels: "GEMINI-3-FLASH" });
  assert.equal(r.status, 200, r.text);
  const providers = await api("GET", "/api/providers");
  const a2 = (providers.json?.providers || []).find((p) => p.id === "openai-antigravity2");
  assert.deepEqual(a2.offModels, ["gemini-3-flash"], "kept lower-case, as stored");
  assert.equal(saved().model, "gemini-4-hydrogen", "the new default was saved with the switch-off");

  // A chat pinned on the light model, on the limited account: the second account has it switched
  // off, so the copy of the pinned model does NOT go there — it goes on with that account's own model.
  r = await api("POST", "/api/chats", { title: "سبک", text: "سلام", model: "openai-antigravity:gemini-3-flash" });
  assert.equal(r.status, 201, r.text);
  const light = r.json.chat.id;
  r = await api("GET", `/api/chats/${light}/route`);
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.run?.provider, "openai-antigravity2");
  assert.notEqual(r.json.run?.model, "gemini-3-flash", "it is off on the sibling: that account's default runs instead");
  assert.equal(r.json.pinned?.model, "gemini-3-flash", "the pin itself stays the person's choice");

  // A chat pinned on the strong model still moves to the second account (nothing off about that model).
  r = await api("POST", "/api/chats", { title: "قوی", text: "سلام", model: "openai-antigravity:gemini-4-hydrogen" });
  assert.equal(r.status, 201, r.text);
  const strong = r.json.chat.id;
  r = await api("GET", `/api/chats/${strong}/route`);
  assert.equal(r.json.run?.provider, "openai-antigravity2");
  assert.equal(r.json.run?.model, "gemini-4-hydrogen");

  // The account's default model cannot be switched off (400, in Persian, for the page)…
  r = await api("PATCH", "/api/providers/openai-antigravity2", { offModels: "gemini-3-flash, gemini-4-hydrogen" });
  assert.equal(r.status, 400);
  assert.match(r.json?.error || "", /پیش‌فرض/);
  // …and switching the default back to a switched-off model is refused too.
  r = await api("PATCH", "/api/providers/openai-antigravity2", { model: "gemini-3-flash" });
  assert.equal(r.status, 400, r.text);
  assert.equal(saved().model, "gemini-4-hydrogen", "the refused change left the default alone");
  assert.deepEqual(saved().offModels, ["gemini-3-flash"], "…and the switch-off list");
  // Both in one request is fine: the default changes away and the old one goes off.
  r = await api("PATCH", "/api/providers/openai-antigravity2", { model: "gemini-4-argon", offModels: "gemini-4-hydrogen" });
  assert.equal(r.status, 200, r.text);
  // Switched back on: routable again.
  r = await api("PATCH", "/api/providers/openai-antigravity2", { offModels: "" });
  assert.equal(r.status, 200, r.text);
  assert.deepEqual((await api("GET", "/api/providers")).json.providers.find((p) => p.id === "openai-antigravity2").offModels, []);
  r = await api("GET", `/api/chats/${light}/route`);
  assert.equal(r.json.run?.provider, "openai-antigravity2", "with gemini-3-flash back on, the sibling carries the pinned model again");
  assert.equal(r.json.run?.model, "gemini-3-flash");
});

// Demo mode lists one made-up model for every account, so the missing-default filter (index.mjs
// rawModelCandidates → dropMissingModels) is fed no trusted list there and must drop nothing: a chat
// without a pin still gets a route with a real model. Found the hard way on 2026-11-28 — the first
// version of the filter emptied the demo list.
test("demo: a chat without a pin still gets a route with a model", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griffin-route-demo-"));
  const { api, stop } = await startServer(dir); // no seed: no account is set up, as on a fresh install
  t.after(async () => {
    await stop();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  let r = await api("POST", "/api/chats", { title: "بدون پین", text: "سلام" });
  assert.equal(r.status, 201, JSON.stringify(r.json));
  r = await api("GET", `/api/chats/${r.json.chat.id}/route`);
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(r.json.pinned, null);
  assert.ok(r.json.run?.provider, JSON.stringify(r.json));
  assert.ok(r.json.run?.model && r.json.run.model !== "auto", `the route lost its model: ${JSON.stringify(r.json)}`);
});

test("server: a rejected SubQ account falls back to Xingchi with Xingchi's own model", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griffin-route-provider-"));
  const store = openStore(path.join(dir, "griffin.sqlite"));
  store.setKv("engines", JSON.stringify([
    ...KINDS.map((id) => ({ id, enabled: false })),
    { id: "openai-subq", kind: "openai", label: "SubQ", enabled: true },
    { id: "openai-xingchi", kind: "openai", enabled: true },
  ]));
  store.setKv("provider:openai-subq", JSON.stringify({ baseUrl: "http://127.0.0.1:1/v1", model: "subq-savant-1.4" }));
  store.setKv("provider:openai-xingchi", JSON.stringify({ baseUrl: "http://127.0.0.1:2/v1", model: "gpt-6.1-sol" }));
  store.setKv("engine-default", "openai-xingchi");
  store.setKv("auth:openai-subq", Date.now());
  const chat = store.createChat({ title: "SubQ", model: "openai-subq:subq-savant-1.4" });
  store.close();
  // Demo ignores configured OpenAI defaults. Use the real router with local URLs and fixture keys.
  const secrets = createSecretStore({ dataDir: dir });
  secrets.set("engine/openai-subq", "fixture-subq");
  secrets.set("engine/openai-xingchi", "fixture-xingchi");
  const { api, stop } = await startServer(dir, { GRIFFIN_DEMO: "", GRIFFIN_NETWORK: "off", GRIFFIN_ACCOUNTING: "off" });
  t.after(async () => {
    await stop();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const route = await api("GET", `/api/chats/${chat.id}/route`);
  assert.equal(route.status, 200, route.text);
  assert.deepEqual(route.json.pinned, { provider: "openai-subq", model: "subq-savant-1.4" });
  assert.equal(route.json.run.provider, "openai-xingchi");
  assert.equal(route.json.run.model, "gpt-6.1-sol");
  assert.match(route.json.why, /ورود SubQ رد شده/);
});

// A real (non-demo) install, fresh after boot: nobody opened the model picker. The route drops a
// retired account default only against the model cache (dropMissingModels), and until 2026-11-28
// that cache filled only when the picker was opened — so the first run of a fresh install fell on
// the retired model every time (owner: «مدل gemini-3.1-pro روی این حساب آنتی‌گریویتی نیست»,
// 21 of 30 runs). Now the server warms the cache 15 s after boot and after every change, and a
// candidate that only stood for "this account, its default" is re-pointed to a model the account
// serves — not dropped, which would send the chat to another engine.
test("a fresh install re-points a retired account default before anyone opens the model picker", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griffin-warm-"));
  const fake = fileURLToPath(new URL("./fixtures/fake-agy-acp.js", import.meta.url));
  const binary = path.join(dir, "agy");
  fs.writeFileSync(binary, `#!/bin/sh\nexec "${process.execPath}" "${fake}" "$@"\n`, { mode: 0o700 });
  const store = openStore(path.join(dir, "griffin.sqlite"));
  // Only the plan account is on: every base account (claude, cursor, …) is switched off, so the route
  // has nowhere else to go and must answer with what this account really serves.
  store.setKv("engines", JSON.stringify([...KINDS.map((id) => ({ id, enabled: false })), { id: "openai-antigravity", kind: "openai", enabled: true }]));
  store.setKv("provider:openai-antigravity", JSON.stringify({ plan: "antigravity", model: "gemini-3.1-pro" }));
  store.setKv("engine-default", "openai-antigravity");
  store.close();
  const { api, stop } = await startServer(dir, {
    GRIFFIN_DEMO: "", GRIFFIN_DEBUG_ROUTE: "1", GRIFFIN_AGY_BIN: binary, GRIFFIN_NETWORK: "off", GRIFFIN_ACCOUNTING: "off",
    FAKE_SIGNED_IN: "1", FAKE_LIVE_MODELS: "1",
    FAKE_MODEL_OPTIONS: JSON.stringify([
      { value: "gemini-3-flash", name: "Gemini 3 Flash" },
      { value: "gemini-4-hydrogen", name: "Gemini 4 Hydrogen" },
    ]),
  });
  t.after(async () => {
    await stop();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const chat = (await api("POST", "/api/chats", { title: "تازه", text: "سلام" })).json.chat;
  // Before the warm-up the cache is empty and the route keeps the retired default (it cannot know).
  let route = (await api("GET", `/api/chats/${chat.id}/route`)).json;
  assert.equal(route.run?.model, "gemini-3.1-pro", JSON.stringify(route));
  // The warm-up fires 15 s after boot. Wait past it WITHOUT opening the picker: /api/models fills
  // the cache itself, and would prove nothing.
  await new Promise((r) => setTimeout(r, 22_000));
  route = (await api("GET", `/api/chats/${chat.id}/route`)).json;
  const log = fs.readFileSync(path.join(dir, "server.log"), "utf8");
  assert.equal(route.run?.provider, "openai-antigravity", `the chat left its own account\nserver log:\n${log.slice(-1500)}`);
  assert.equal(route.run?.model, "gemini-4-hydrogen", `the retired default did not prefer the frontier model\nserver log:\n${log.slice(-1500)}`);
});

test("server: applyOffToGroup propagates offModels to sibling plan accounts and replaces a switched-off default", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griffin-group-off-"));
  seed(dir);
  const s0 = openStore(path.join(dir, "griffin.sqlite"));
  s0.setKv("provider:openai-antigravity2", JSON.stringify({ plan: "antigravity", model: "gemini-3-flash" }));
  s0.close();
  const { api, stop } = await startServer(dir);
  t.after(async () => {
    await stop();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const res = await api("PATCH", "/api/providers/openai-antigravity", {
    model: "gemini-4-hydrogen",
    offModels: ["gemini-3-flash", "gemini-3.8-flash"],
    applyOffToGroup: true,
  });
  assert.equal(res.status, 200, JSON.stringify(res.json));
  assert.deepEqual(res.json.appliedTo, ["openai-antigravity2"]);

  const store = openStore(path.join(dir, "griffin.sqlite"));
  try {
    const a2 = JSON.parse(store.getKv("provider:openai-antigravity2"));
    assert.deepEqual(a2.offModels, ["gemini-3-flash", "gemini-3.8-flash"]);
    assert.equal(a2.model, "gemini-4-hydrogen", "sibling account's switched-off default was moved to the open model");
  } finally {
    store.close();
  }
});

test("server: doctor engine probe on a plan account does not wipe active limited:<id> marks", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griffin-probe-limit-"));
  seed(dir);
  const { api, stop } = await startServer(dir);
  t.after(async () => {
    await stop();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const probe = await api("GET", "/api/doctor/engine/openai-antigravity");
  assert.equal(probe.status, 200);
  const store = openStore(path.join(dir, "griffin.sqlite"));
  try {
    assert.ok(Number(store.getKv("limited:openai-antigravity")) > Date.now(), "limited:<id> stayed intact after health probe");
  } finally {
    store.close();
  }
});

test("a bare model is stored as «account:model» by create and by change; an unknown one is refused", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griffin-pinned-"));
  seed(dir);
  const { api, stop } = await startServer(dir);
  t.after(async () => {
    await stop();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  let r = await api("POST", "/api/chats", { title: "ساخت", text: "سلام", model: "sonnet" });
  assert.equal(r.status, 201, r.text);
  assert.match(r.json.chat.model, /^claude[\w-]*:sonnet$/, r.json.chat.model);
  const chatId = r.json.chat.id;

  r = await api("PATCH", `/api/chats/${chatId}`, { model: "opus", confirm: true });
  assert.equal(r.status, 200, r.text);
  assert.match(r.json.chat.model, /^claude[\w-]*:opus$/);
  r = await api("GET", `/api/chats/${chatId}/route`);
  assert.equal(r.json.run?.model, "opus", r.text.slice(0, 400));
  assert.equal(r.json.pinned?.model, "opus");

  for (const [method, url, body] of [
    ["PATCH", `/api/chats/${chatId}`, { model: "gpt-nothing", confirm: true }],
    ["POST", "/api/chats", { title: "ناشناس", model: "gpt-nothing", confirm: true }],
  ]) {
    r = await api(method, url, body);
    assert.equal(r.status, 400, `${method}: ${r.text.slice(0, 200)}`);
  }
  r = await api("GET", `/api/chats/${chatId}`);
  assert.match((r.json.chat || r.json).model, /:opus$/, "a refused change leaves the chat as it was");

  r = await api("POST", "/api/notes", { text: "بعداً", options: { model: "gpt-nothing" } });
  assert.equal(r.status, 400, r.text);
  const job = { name: "گزارش", prompt: "سلام", triggerType: "schedule", trigger: { kind: "every", minutes: 60 } };
  r = await api("POST", "/api/jobs", { ...job, model: "sonnet" });
  assert.equal(r.status, 201, r.text);
  assert.match(r.json.job.model, /^claude[\w-]*:sonnet$/);
  r = await api("POST", "/api/jobs", { ...job, model: "gpt-nothing" });
  assert.equal(r.status, 400, r.text);
});

test("any other writer's bare model is resolved too, and one nobody serves is not stored", () => {
  const store = openStore(path.join(fs.mkdtempSync(path.join(os.tmpdir(), "griffin-pinned-")), "griffin.sqlite"));
  store.setModelResolver((model) => (model === "opus" ? "claude:opus" : model.includes(":") ? model : null));
  const chat = store.createChat({ title: "job", model: "opus" });
  assert.deepEqual([chat.model, chat.provider], ["claude:opus", "claude"]);
  assert.equal(store.updateChat(chat.id, { model: "gpt-nothing" }).model, null);
  assert.equal(store.updateChat(chat.id, { model: "claude:sonnet" }).model, "claude:sonnet");
  // A row from before: shown as what it runs.
  assert.equal(store.chatModel("opus"), "claude:opus");
  store.close();
});

test("a bare model already on a row from before is still its choice", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griffin-pinned-"));
  seed(dir);
  const prep = openStore(path.join(dir, "griffin.sqlite"));
  const old = prep.createChat({ title: "قدیمی", model: "opus", provider: "claude" });
  prep.setKv(`heavyok:${old.id}`, { model: true });
  prep.close();
  const { api, stop } = await startServer(dir);
  t.after(async () => {
    await stop();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const r = await api("GET", `/api/chats/${old.id}/route`);
  assert.equal(r.json.run?.model, "opus", r.text.slice(0, 400));
});

// Owner 2026-12-23, when the model he chose is spent on every account: «خودش ادامه بدهد».
test("a chat whose chosen model is spent everywhere goes on with the next engine, says so once, and comes back", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griffin-pinned-on-"));
  const file = path.join(dir, "griffin.sqlite");
  let store = openStore(file);
  store.setKv("engines", JSON.stringify([
    { id: "openai-antigravity", kind: "openai", enabled: true },
    { id: "claude", kind: "claude", enabled: true },
  ]));
  store.setKv("provider:openai-antigravity", JSON.stringify({ plan: "antigravity" }));
  store.close();
  const { api, stop } = await startServer(dir);
  t.after(async () => {
    await stop();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const limit = (until) => {
    store = openStore(file);
    store.setKv("limited:openai-antigravity", until);
    store.close();
  };
  const say = async (text) => {
    const r = await api("POST", `/api/chats/${id}/messages`, { text });
    assert.ok(r.status < 300, r.text);
  };
  const events = async (id) => (await api("GET", `/api/chats/${id}/events`)).json.events;
  const idle = async (id, runs) => {
    for (let i = 0; i < 200; i += 1) {
      const list = await events(id);
      if (list.filter((e) => e.type === "run.finished" || e.type === "run.error" || e.type === "status").length >= runs && !(await api("GET", `/api/chats/${id}`)).json?.chat?.running) return list;
      await sleep(50);
    }
    assert.fail(`no end: ${JSON.stringify((await events(id)).map((e) => e.type))}`);
  };

  const r = await api("POST", "/api/chats", { title: "پین", text: "سلام", model: "openai-antigravity:gemini-4-hydrogen" });
  assert.equal(r.status, 201, r.text);
  const id = r.json.chat.id;
  const moves = (all) => all.filter((e) => e.type === "note" && /gemini-4-hydrogen/.test(e.data?.text || ""));
  const starts = (all) => all.filter((e) => e.type === "run.started").map((e) => e.data.provider);
  const own = "openai-antigravity";
  let list = await idle(id, 1);
  assert.deepEqual([starts(list), moves(list).length], [[own], 0]);

  limit(Date.now() + 26 * 3_600_000);
  await say("ادامه");
  list = await idle(id, 2);
  assert.deepEqual(starts(list), [own, "claude"], "it does not wait for the reset");
  assert.equal(moves(list).length, 1);
  assert.match(moves(list)[0].data.text, /ادامه می‌دهد و بعد از آن به مدل خودش برمی‌گردد/);
  assert.ok(moves(list)[0].id < list.filter((e) => e.type === "run.started")[1].id, "said before the answer");
  assert.equal((await api("GET", `/api/chats/${id}`)).json.chat.model, `${own}:gemini-4-hydrogen`, "the choice itself stays");

  await say("باز هم");
  list = await idle(id, 3);
  assert.deepEqual(starts(list), [own, "claude", "claude"]);
  assert.equal(moves(list).length, 1, "not again every turn");

  limit(Date.now() - 1_000);
  await say("حالا");
  list = await idle(id, 4);
  assert.deepEqual(starts(list), [own, "claude", "claude", own], "open again: back on its own model");
  assert.equal(moves(list).length, 1);
});

// 2026-12-24, a colleague's install: every scheduled job failed for a week with «Invalid User API Key» on a Cursor
// account that was removed. Its default is a Claude login, «same kind only» is on and a keyed non-Claude engine
// exists: background work was kept off the subscription, the switch rule then dropped that other engine too, and
// the empty list ended on the built-in default (Cursor). Naming a model on the job or its chat changed nothing.
test("a job runs on a live non-subscription engine, ignores any leftover same-kind kv, and PUT /api/engine-switch is gone", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griffin-job-model-"));
  const store = openStore(path.join(dir, "griffin.sqlite"));
  store.setKv("engines", JSON.stringify([
    ...KINDS.map((id) => ({ id, enabled: false, removed: true })),
    { id: "claude-2", kind: "claude", enabled: true },
    { id: "openai-acme", kind: "openai", enabled: true },
  ]));
  store.setKv("provider:openai-acme", JSON.stringify({ baseUrl: "http://127.0.0.1:2/v1", model: "gpt-6.1-sol" }));
  store.setKv("engine-default", "claude-2");
  store.close();
  const secrets = createSecretStore({ dataDir: dir });
  secrets.set("engine/claude-2", "sk-ant-oat01-fixture");
  secrets.set("engine/openai-acme", "fixture-acme");
  const { api, stop } = await startServer(dir, { GRIFFIN_DEMO: "", GRIFFIN_NETWORK: "off", GRIFFIN_ACCOUNTING: "off", GRIFFIN_MODEL_HOLD: "on" });
  t.after(async () => {
    await stop();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const input = { name: "روزانه", prompt: "کار", agent: "griffin", triggerType: "manual" };
  const runsWith = async (id) => (await api("GET", "/api/jobs")).json.jobs.find((j) => j.id === id).runsWith;

  const providers = await api("GET", "/api/providers");
  assert.equal("switchSameKind" in providers.json, false);
  assert.equal((await api("PUT", "/api/engine-switch", { sameKind: true })).status, 404);

  let r = await api("POST", "/api/jobs", input);
  assert.equal(r.status, 201, r.text);
  const id = r.json.job.id;
  assert.equal((await runsWith(id)).provider, "openai-acme");
  // …unless the job names its model.
  r = await api("PATCH", `/api/jobs/${id}`, { model: "claude-2:sonnet" });
  assert.equal(r.status, 200, r.text);
  assert.deepEqual([(await runsWith(id)).provider, (await runsWith(id)).model], ["claude-2", "sonnet"]);
  r = await api("PATCH", `/api/jobs/${id}`, { model: "openai-acme:gpt-6.1-sol" });
  assert.equal((await runsWith(id)).provider, "openai-acme");

  // A stronger model is asked for twice, then holds across other edits and goes with the next model.
  r = await api("PATCH", `/api/jobs/${id}`, { model: "claude-2:opus" });
  assert.equal(r.status, 409, r.text);
  r = await api("PATCH", `/api/jobs/${id}`, { model: "claude-2:opus", options: { modelOk: true } });
  assert.equal(r.status, 409, "the confirmation is not something the job's options can carry in");
  r = await api("PATCH", `/api/jobs/${id}`, { model: "claude-2:opus", confirm: true });
  assert.equal(r.status, 200, r.text);
  assert.equal((await runsWith(id)).model, "opus");
  r = await api("PATCH", `/api/jobs/${id}`, { name: "نام تازه" });
  assert.equal(r.json.job.runsWith.model, "opus");
  r = await api("PATCH", `/api/jobs/${id}`, { model: null });
  assert.equal(r.json.job.model, null);
  assert.equal(r.json.job.options.modelOk, undefined);
});

test("unfinished interactive sign-ins stay out of Engines and expire", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griffin-signin-draft-"));
  const store = openStore(path.join(dir, "griffin.sqlite"));
  store.setKv("engines", JSON.stringify([
    { id: "openai-expired", enabled: true },
    { id: "openai-expiredcli", enabled: true },
    { id: "openai-existing", enabled: false },
  ]));
  store.setKv("provider:openai-expired", JSON.stringify({ pendingSigninAt: Date.now() - 25 * 60 * 60 * 1000 }));
  store.setKv("provider:openai-expiredcli", JSON.stringify({ plan: "codex", transport: "cli", pendingSigninAt: Date.now() - 25 * 60 * 60 * 1000 }));
  store.close();
  const fixture = new URL("./fixtures/fake-codex-app-server.js", import.meta.url).href;
  const fakeCodex = path.join(dir, "codex.mjs");
  fs.writeFileSync(fakeCodex, `#!${process.execPath}\nprocess.env.FAKE_CODEX_SIGNED_IN = "1";\nawait import(${JSON.stringify(fixture)});\n`, { mode: 0o700 });
  const { api, stop } = await startServer(dir, { GRIFFIN_CODEX_BIN: fakeCodex });
  t.after(async () => {
    await stop();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const body = { kind: "openai", baseUrl: "http://127.0.0.1:9/v1", model: "test-model", pendingSignin: true };
  const draft = await api("POST", "/api/providers", { ...body, slug: "freshdraft" });
  assert.equal(draft.status, 201, draft.text);
  const list = async () => {
    const response = await api("GET", "/api/providers");
    assert.equal(response.status, 200, response.text);
    return response.json.providers.map(({ id }) => id);
  };

  const initial = await list();
  assert.ok(!initial.includes(draft.json.id));
  assert.ok(!initial.includes("openai-expired"));
  assert.ok(initial.includes("openai-existing"));
  const replacement = await api("POST", "/api/providers", { ...body, slug: "expired" });
  assert.equal(replacement.json.id, "openai-expired");
  const cliReplacement = await api("POST", "/api/providers", { ...body, slug: "expiredcli" });
  assert.equal(cliReplacement.json.id, "openai-expiredcli2", "a cold CLI draft must never be deleted");
  let connected = initial;
  for (let attempt = 0; attempt < 20 && !connected.includes("openai-expiredcli"); attempt++) {
    await sleep(100);
    connected = await list();
  }
  assert.ok(connected.includes("openai-expiredcli"), "a signed-in CLI account is visible after the cold identity probe");

  const saved = await api("PATCH", `/api/providers/${draft.json.id}`, { apiKey: "test-key" });
  assert.ok(saved.status < 300, saved.text);
  assert.ok((await list()).includes(draft.json.id));
});
