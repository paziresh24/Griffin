import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { openStore } from "../src/db.mjs";
import { createSecretStore } from "../src/secrets.mjs";
import { KINDS } from "../src/providers/ids.mjs";
import { pickRoute } from "../src/plan-fallback.mjs";
import { compareModelDistance, equivalentModel, isBigStepDown, modelDistance, setScoreTable } from "../src/model-tier.mjs";
import { freePort } from "./host-update-rig.mjs";

const SRC = new URL("../src/index.mjs", import.meta.url).pathname;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function startServer(dir, extraEnv = {}) {
  const port = await freePort();
  const env = {
    ...process.env,
    GRIFFIN_DEMO: "",
    GRIFFIN_DATA: dir,
    GRIFFIN_WORKSPACE: path.join(dir, "workspace"),
    GRIFFIN_BROKER_SOCKET: path.join(dir, "broker.sock"),
    GRIFFIN_CLAUDE_CODE: "on",
    GRIFFIN_NETWORK: "off",
    GRIFFIN_ACCOUNTING: "off",
    GRIFFIN_TELEGRAM: "off",
    PORT: String(port),
    HOST: "127.0.0.1",
    GRIFFIN_HOST: "127.0.0.1",
    GRIFFIN_AUTH: "off",
    HOME: dir,
    TZ: "UTC",
    ...extraEnv,
  };
  const child = spawn(process.execPath, [SRC], { env, stdio: ["ignore", "pipe", "pipe"] });
  let stderr = "";
  child.stderr.on("data", (d) => (stderr += d.toString()));
  const base = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(`${base}/healthz`);
      if (r.ok) break;
    } catch {}
    if (child.exitCode !== null) throw new Error(`server exited ${child.exitCode}: ${stderr}`);
    await sleep(60);
  }
  const api = async (method, urlPath, body) => {
    const r = await fetch(`${base}${urlPath}`, {
      method,
      headers: body !== undefined ? { "content-type": "application/json" } : {},
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await r.text();
    let json = null;
    try { json = JSON.parse(text); } catch {}
    return { status: r.status, text, json };
  };
  const stop = async () => {
    if (child.exitCode !== null) return;
    child.kill("SIGTERM");
    await Promise.race([new Promise((r) => child.once("exit", r)), sleep(5_000)]);
    if (child.exitCode === null) child.kill("SIGKILL");
  };
  return { api, stop, base };
}

test("switch order: (a) same model on same provider first, else (b) nearest model by score, never auto-off", () => {
  setScoreTable([
    { slug: "claude-opus-5-5", name: "Claude Opus 5.5", creator: "Anthropic", score: 59, released: "2026-09-22" },
    { slug: "claude-sonnet-5-5", name: "Claude Sonnet 5.5", creator: "Anthropic", score: 55, released: "2026-09-28" },
    { slug: "gemini-4-hydrogen", name: "Gemini 4 Hydrogen", creator: "Google", score: 54, released: "2026-11-12" },
    { slug: "deepseek-flash", name: "DeepSeek Flash", creator: "DeepSeek", score: 24, released: "2026-10-01" },
  ]);
  const sameGroup = (a, b) => a.startsWith("claude") && b.startsWith("claude");
  const list = [
    { provider: "claude-2", model: "opus" },
    { provider: "claude", model: "opus" },
    { provider: "openai-kilofree", model: "deepseek-flash" },
    { provider: "openai-ag", model: "gemini-4-hydrogen" },
    { provider: "openai-subq", model: "sonnet" },
  ];
  const compareNearest = (a, b, target) => compareModelDistance(modelDistance(target, a.model), modelDistance(target, b.model));

  // (a) Same model on another account of the same provider wins first.
  let picked = pickRoute(list, {
    usable: (id) => id !== "claude-2",
    enabled: () => true,
    sameGroup,
    homeProvider: "claude-2",
    pinnedModel: "opus",
    equivalent: (c, t) => equivalentModel(t, c.model),
    compareNearest,
    moveOn: true,
  });
  assert.equal(picked.provider, "claude");
  assert.equal(picked.model, "opus");

  // (b) With all same-provider accounts down, nearest by score wins (sonnet 55 over hydrogen 54 over flash 24).
  picked = pickRoute(list, {
    usable: (id) => !id.startsWith("claude"),
    enabled: () => true,
    sameGroup,
    homeProvider: "claude-2",
    pinnedModel: "opus",
    equivalent: (c, t) => equivalentModel(t, c.model),
    compareNearest,
    moveOn: true,
  });
  assert.equal(picked.provider, "openai-subq");
  assert.equal(picked.model, "sonnet");

  // Never picks an account excluded from auto switch (filtered out beforehand), picks next nearest (hydrogen 54).
  const autoFiltered = list.filter((c) => c.provider !== "openai-subq");
  picked = pickRoute(autoFiltered, {
    usable: (id) => !id.startsWith("claude"),
    enabled: () => true,
    sameGroup,
    homeProvider: "claude-2",
    pinnedModel: "opus",
    equivalent: (c, t) => equivalentModel(t, c.model),
    compareNearest,
    moveOn: true,
  });
  assert.equal(picked.provider, "openai-ag");
  assert.equal(picked.model, "gemini-4-hydrogen");

  setScoreTable([]);
});

test("big step down (Opus -> DeepSeek Flash): restricts permissions to ask mode with one card; approve unlocks until Opus returns; wait holds", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griffin-stepdown-"));
  const ws = path.join(dir, "workspace");
  fs.mkdirSync(ws, { recursive: true });

  // Fake OpenAI server: if prompt contains "WRITE_TEST", tries to call Write tool; else replies normally.
  let writeAttempt = 0;
  const openaiServer = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (d) => (raw += d));
    req.on("end", async () => {
      if (req.url?.endsWith("/models")) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ data: [{ id: "deepseek-flash" }] }));
        return;
      }
      const body = JSON.parse(raw || "{}");
      const lastUser = [...(body.messages || [])].reverse().find((m) => m.role === "user")?.content || "";
      const hasToolResult = (body.messages || []).some((m) => m.role === "tool");
      res.writeHead(200, { "content-type": "text/event-stream" });
      const send = (obj) => res.write(`data: ${JSON.stringify(obj)}\n\n`);
      const msgs = body.messages || [];
      const lastUserAt = msgs.map((m) => m.role).lastIndexOf("user");
      const toolResults = msgs.slice(lastUserAt + 1).filter((m) => m.role === "tool").length;
      if (JSON.stringify(lastUser).includes("TWO_SHELLS") && toolResults < 2) {
        // One turn, two shell steps (the report: 93 «اجازه می‌دهید این دستور اجرا شود؟» after one «تأیید»).
        const command = toolResults === 0 ? "echo a > mid-a.txt" : "echo b > mid-b.txt";
        // The model thinks a while before its first step, as DeepSeek did: the owner approves the step-down
        // card before any command is asked about.
        if (toolResults === 0) await new Promise((r) => setTimeout(r, 1500));
        send({ id: "chatcmpl-3", choices: [{ index: 0, delta: { role: "assistant", tool_calls: [{ index: 0, id: `call_mid_${toolResults}`, type: "function", function: { name: "Bash", arguments: JSON.stringify({ command, description: `step ${toolResults}` }) } }] }, finish_reason: null }] });
        send({ id: "chatcmpl-3", choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] });
      } else if (JSON.stringify(lastUser).includes("WRITE_TEST") && !hasToolResult) {
        writeAttempt += 1;
        const target = `out-${writeAttempt}.txt`;
        send({
          id: "chatcmpl-1",
          choices: [{
            index: 0,
            delta: {
              role: "assistant",
              tool_calls: [{ index: 0, id: `call_${writeAttempt}`, type: "function", function: { name: "Write", arguments: JSON.stringify({ file_path: target, content: "ok" }) } }],
            },
            finish_reason: null,
          }],
        });
        send({ id: "chatcmpl-1", choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] });
      } else {
        send({ id: "chatcmpl-2", choices: [{ index: 0, delta: { role: "assistant", content: "انجام شد" }, finish_reason: null }] });
        send({ id: "chatcmpl-2", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] });
      }
      res.write("data: [DONE]\n\n");
      res.end();
    });
  });
  await new Promise((r) => openaiServer.listen(0, "127.0.0.1", r));
  const aiPort = openaiServer.address().port;

  const store = openStore(path.join(dir, "griffin.sqlite"));
  store.setKv("engines", JSON.stringify([
    ...KINDS.map((id) => ({ id, enabled: false, removed: true })),
    { id: "claude-2", kind: "claude", label: "کلاد ۲", enabled: true },
    { id: "openai-kilofree", kind: "openai", label: "کیلوفری", enabled: true },
  ]));
  store.setKv("provider:claude-2", JSON.stringify({ model: "opus" }));
  store.setKv("provider:openai-kilofree", JSON.stringify({ baseUrl: `http://127.0.0.1:${aiPort}/v1`, model: "deepseek-flash" }));
  store.setKv("engine-default", "claude-2");
  store.setKv("limited:claude-2", Date.now() + 3_600_000);
  store.setKv("model-scores", {
    at: Date.now(),
    from: "test",
    rows: [
      { slug: "claude-opus-5-5", name: "Claude Opus 5.5", creator: "Anthropic", score: 59, released: "2026-09-22" },
      { slug: "deepseek-flash", name: "DeepSeek Flash", creator: "DeepSeek", score: 24, released: "2026-10-01" },
    ],
  });
  const chat = store.createChat({ title: "آزمون پرش بزرگ", mode: "agent", model: "claude-2:opus" });
  store.setKv(`heavyok:${chat.id}`, { model: true });
  store.close();

  const secrets = createSecretStore({ dataDir: dir });
  secrets.set("engine/claude-2", "fixture-claude");
  secrets.set("engine/openai-kilofree", "fixture-kilo");

  const { api, stop } = await startServer(dir);
  t.after(async () => {
    await stop();
    await new Promise((r) => openaiServer.close(r));
    fs.rmSync(dir, { recursive: true, force: true });
  });

  // 1. Before approval: route points to deepseek-flash, access is restricted to ask mode ("held").
  const route1 = await api("GET", `/api/chats/${chat.id}/route`);
  assert.equal(route1.json.run.provider, "openai-kilofree");
  assert.equal(route1.json.run.model, "deepseek-flash");

  const acc1 = await api("GET", `/api/chats/${chat.id}/access`);
  assert.equal(acc1.json.mode, "ask");
  assert.equal(acc1.json.tier, "held");
  assert.ok(acc1.json.notes.some((n) => n.key === "step_down"));

  // 2. Run starts and completes on deepseek-flash while restricted, showing ONE step-down card.
  let r = await api("POST", `/api/chats/${chat.id}/messages`, { text: "سلام" });
  assert.equal(r.status, 202, r.text);
  for (let i = 0; i < 60; i++) {
    const ch = await api("GET", `/api/chats/${chat.id}`);
    if (!ch.json.active) break;
    await sleep(50);
  }
  let ev = await api("GET", `/api/chats/${chat.id}/events`);
  let stepCards = ev.json.events.filter((e) => e.type === "tool.started" && e.data?.args?.kind === "step-down");
  assert.equal(stepCards.length, 1, "one step-down card shown");
  const card = stepCards[0].data;
  assert.equal(card.args.options.length, 2);

  // Second message while still unapproved does NOT show a second card and still requires card for Write.
  r = await api("POST", `/api/chats/${chat.id}/messages`, { text: "WRITE_TEST" });
  assert.equal(r.status, 202, r.text);
  let writeAsk = null;
  for (let i = 0; i < 60; i++) {
    ev = await api("GET", `/api/chats/${chat.id}/events`);
    writeAsk = ev.json.events.find((e) => e.type === "tool.started" && e.data?.name === "ask_owner" && e.data?.args?.via !== undefined && !e.data?.args?.kind)
      || ev.json.events.find((e) => e.type === "tool.started" && e.data?.name === "ask_owner" && e.data?.callId !== card.callId);
    if (writeAsk) break;
    await sleep(50);
  }
  assert.ok(writeAsk, "Write must ask for approval card while in restricted ask mode");
  assert.equal(fs.readdirSync(ws, { recursive: true }).some((f) => String(f).endsWith("out-1.txt")), false, "file must not be written without approval");

  // Cancel that pending Write run, verify still only 1 step-down card.
  await api("POST", `/api/chats/${chat.id}/cancel`);
  for (let i = 0; i < 40; i++) {
    if (!(await api("GET", `/api/chats/${chat.id}`)).json.active) break;
    await sleep(50);
  }
  ev = await api("GET", `/api/chats/${chat.id}/events`);
  assert.equal(ev.json.events.filter((e) => e.type === "tool.started" && e.data?.args?.kind === "step-down").length, 1);

  // 3. Approve the weaker model -> mode restores to "agent" (tier: "full") and Write runs without card!
  const approveLabel = card.args.options[0].label;
  const ans = await api("POST", `/api/chats/${chat.id}/answer`, { askId: card.args.askId, selected: [approveLabel] });
  assert.equal(ans.status, 200, ans.text);

  const acc2 = await api("GET", `/api/chats/${chat.id}/access`);
  assert.equal(acc2.json.mode, "agent");
  assert.equal(acc2.json.tier, "full");

  r = await api("POST", `/api/chats/${chat.id}/messages`, { text: "WRITE_TEST" });
  assert.equal(r.status, 202, r.text);
  for (let i = 0; i < 60; i++) {
    const ch = await api("GET", `/api/chats/${chat.id}`);
    if (!ch.json.active) break;
    await sleep(50);
  }
  assert.equal(fs.readdirSync(ws, { recursive: true }).some((f) => String(f).endsWith("out-2.txt")), true, "approved weaker model writes without card in agent mode");

  // 3b. Approved while a run is going: a run that started held asks for its first shell step; the owner
  // approves the step-down card and that step, and the same run's next shell step runs without a card.
  await api("PATCH", "/api/providers/claude-2", { clearLimit: true });
  {
    const st = openStore(path.join(dir, "griffin.sqlite"));
    st.deleteKv(`stepdown-ok:${chat.id}`);
    st.setKv("limited:claude-2", Date.now() + 3_600_000);
    st.close();
  }
  r = await api("POST", `/api/chats/${chat.id}/messages`, { text: "TWO_SHELLS" });
  assert.equal(r.status, 202, r.text);
  let midCard = null;
  for (let i = 0; i < 100 && !midCard; i++) {
    ev = await api("GET", `/api/chats/${chat.id}/events`);
    midCard = ev.json.events.filter((e) => e.type === "tool.started" && e.data?.name === "ask_owner" && e.data?.args?.kind === "step-down" && e.data?.callId !== card.callId).at(-1)?.data || null;
    await sleep(30);
  }
  assert.ok(midCard, "a held run shows its step-down card");
  assert.equal((await api("POST", `/api/chats/${chat.id}/answer`, { askId: midCard.args.askId, selected: [midCard.args.options[0].label] })).status, 200);
  for (let i = 0; i < 150; i++) {
    ev = await api("GET", `/api/chats/${chat.id}/events`);
    const pending = ev.json.events.filter((e) => e.type === "tool.started" && e.data?.name === "ask_owner" && !e.data?.args?.kind && /mid-[ab]/.test(JSON.stringify(e.data?.args || {})));
    if (pending.length) break; // the bug: a command asks after the approval
    if (!(await api("GET", `/api/chats/${chat.id}`)).json.active) break;
    await sleep(50);
  }
  ev = await api("GET", `/api/chats/${chat.id}/events`);
  const asked = ev.json.events.filter((e) => e.type === "tool.started" && e.data?.name === "ask_owner" && !e.data?.args?.kind && /mid-[ab]/.test(JSON.stringify(e.data?.args || {})));
  assert.equal(asked.length, 0, "after the approval the same run asks about no command");
  assert.equal(fs.readdirSync(ws, { recursive: true }).some((f) => String(f).endsWith("mid-b.txt")), true, "both steps ran");

  // 4. Own model (claude-2:opus) returns -> route returns to claude-2:opus and clears approval.
  const cl = await api("PATCH", "/api/providers/claude-2", { clearLimit: true });
  assert.equal(cl.status, 200, cl.text);
  const route2 = await api("GET", `/api/chats/${chat.id}/route`);
  assert.equal(route2.json.run.provider, "claude-2");
  assert.equal(route2.json.run.model, "opus");
  const acc3 = await api("GET", `/api/chats/${chat.id}/access`);
  assert.equal(acc3.json.mode, "agent");
  assert.equal(acc3.json.tier, "full");
});

test("big step down card: choosing Wait holds chat on own model instead of running weaker model", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griffin-stepdown-wait-"));
  const openaiServer = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (d) => (raw += d));
    req.on("end", () => {
      if (req.url?.endsWith("/models")) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ data: [{ id: "deepseek-flash" }] }));
        return;
      }
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(`data: ${JSON.stringify({ id: "c1", choices: [{ index: 0, delta: { role: "assistant", content: "سلام" }, finish_reason: "stop" }] })}\n\n`);
      res.write("data: [DONE]\n\n");
      res.end();
    });
  });
  await new Promise((r) => openaiServer.listen(0, "127.0.0.1", r));
  const aiPort = openaiServer.address().port;

  const store = openStore(path.join(dir, "griffin.sqlite"));
  store.setKv("engines", JSON.stringify([
    ...KINDS.map((id) => ({ id, enabled: false, removed: true })),
    { id: "claude-2", kind: "claude", label: "کلاد ۲", enabled: true },
    { id: "openai-kilofree", kind: "openai", label: "کیلوفری", enabled: true },
  ]));
  store.setKv("provider:claude-2", JSON.stringify({ model: "opus" }));
  store.setKv("provider:openai-kilofree", JSON.stringify({ baseUrl: `http://127.0.0.1:${aiPort}/v1`, model: "deepseek-flash" }));
  store.setKv("engine-default", "claude-2");
  store.setKv("limited:claude-2", Date.now() + 3_600_000);
  const chat = store.createChat({ title: "آزمون صبر", mode: "agent", model: "claude-2:opus" });
  store.setKv(`heavyok:${chat.id}`, { model: true });
  store.close();
  const secrets = createSecretStore({ dataDir: dir });
  secrets.set("engine/claude-2", "fixture-claude");
  secrets.set("engine/openai-kilofree", "fixture-kilo");

  const { api, stop } = await startServer(dir);
  t.after(async () => {
    await stop();
    await new Promise((r) => openaiServer.close(r));
    fs.rmSync(dir, { recursive: true, force: true });
  });

  await api("POST", `/api/chats/${chat.id}/messages`, { text: "تست" });
  for (let i = 0; i < 60; i++) {
    if (!(await api("GET", `/api/chats/${chat.id}`)).json.active) break;
    await sleep(50);
  }
  const ev = await api("GET", `/api/chats/${chat.id}/events`);
  const card = ev.json.events.find((e) => e.type === "tool.started" && e.data?.args?.kind === "step-down")?.data;
  assert.ok(card);
  const waitLabel = card.args.options[1].label;
  const ans = await api("POST", `/api/chats/${chat.id}/answer`, { askId: card.args.askId, selected: [waitLabel] });
  assert.equal(ans.status, 200, ans.text);

  const route = await api("GET", `/api/chats/${chat.id}/route`);
  assert.equal(route.json.run.provider, "claude-2");
  assert.equal(route.json.run.model, "opus");
  const acc = await api("GET", `/api/chats/${chat.id}/access`);
  assert.equal(acc.json.mode, "agent");
});

test("a step-down approval holds when the route hops to a sibling account of the same weak model (2026-12-28)", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griffin-hop-"));
  fs.mkdirSync(path.join(dir, "workspace"), { recursive: true });
  const srv = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (d) => (raw += d));
    req.on("end", () => {
      if (req.url?.endsWith("/models")) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ data: [{ id: "deepseek-flash" }] }));
        return;
      }
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(`data: ${JSON.stringify({ id: "x", choices: [{ index: 0, delta: { role: "assistant", content: "ok" }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`);
      res.end();
    });
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const aiPort = srv.address().port;
  const store = openStore(path.join(dir, "griffin.sqlite"));
  store.setKv("engines", JSON.stringify([
    ...KINDS.map((id) => ({ id, enabled: false, removed: true })),
    { id: "claude-2", kind: "claude", label: "C2", enabled: true },
    { id: "openai-a", kind: "openai", label: "A", enabled: true },
    { id: "openai-b", kind: "openai", label: "B", enabled: true },
  ]));
  store.setKv("provider:claude-2", JSON.stringify({ model: "opus" }));
  for (const id of ["openai-a", "openai-b"]) store.setKv(`provider:${id}`, JSON.stringify({ baseUrl: `http://127.0.0.1:${aiPort}/v1`, model: "deepseek-flash" }));
  store.setKv("engine-default", "claude-2");
  store.setKv("limited:claude-2", Date.now() + 3_600_000);
  store.setKv("model-scores", {
    at: Date.now(),
    from: "test",
    rows: [
      { slug: "claude-opus-5-5", name: "Claude Opus 5.5", creator: "Anthropic", score: 59, released: "2026-09-22" },
      { slug: "deepseek-flash", name: "DeepSeek Flash", creator: "DeepSeek", score: 24, released: "2026-10-01" },
    ],
  });
  const chat = store.createChat({ title: "hop", mode: "agent", model: "claude-2:opus" });
  store.setKv(`heavyok:${chat.id}`, { model: true });
  store.close();
  const secrets = createSecretStore({ dataDir: dir });
  for (const id of ["claude-2", "openai-a", "openai-b"]) secrets.set(`engine/${id}`, "fixture");
  const { api, stop } = await startServer(dir);
  t.after(async () => {
    await stop();
    await new Promise((r) => srv.close(r));
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const r1 = await api("GET", `/api/chats/${chat.id}/route`);
  await api("POST", `/api/chats/${chat.id}/messages`, { text: "hi" });
  for (let i = 0; i < 60; i++) {
    if (!(await api("GET", `/api/chats/${chat.id}`)).json.active) break;
    await sleep(50);
  }
  const ev = await api("GET", `/api/chats/${chat.id}/events`);
  const card = ev.json.events.find((e) => e.type === "tool.started" && e.data?.args?.kind === "step-down").data;
  assert.equal((await api("POST", `/api/chats/${chat.id}/answer`, { askId: card.args.askId, selected: [card.args.options[0].label] })).status, 200);
  assert.equal((await api("GET", `/api/chats/${chat.id}/access`)).json.mode, "agent");

  // The account it ran on reaches a limit: the route moves to the sibling with the same weak model.
  const st = openStore(path.join(dir, "griffin.sqlite"));
  st.setKv(`limited:${r1.json.run.provider}`, Date.now() + 3_600_000);
  st.close();
  const r2 = await api("GET", `/api/chats/${chat.id}/route`);
  assert.notEqual(r2.json.run.provider, r1.json.run.provider, "the route hopped");
  assert.equal(r2.json.run.model, "deepseek-flash");
  const acc = await api("GET", `/api/chats/${chat.id}/access`);
  assert.equal(acc.json.mode, "agent", "the approval still holds");
  assert.equal(acc.json.tier, "full");
  assert.ok(!acc.json.notes.some((n) => n.key === "step_down"));
});
