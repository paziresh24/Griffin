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
import { SUMMARY_PROMPT } from "../src/compaction.mjs";
import { freePort } from "./host-update-rig.mjs";

// A long session on an engine that resends its whole context compacts before its next turn, the way
// Claude Code does: a model-written summary (the earliest rule kept), the last turns verbatim, and a
// fresh session seeded from them (owner 2026-12-28: «میخوام کیفیت رو فدا نکنیم»).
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

test("a session past its window compacts first: summary note, kept rule, fresh seeded session", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griffin-autocompact-"));
  fs.mkdirSync(path.join(dir, "workspace"), { recursive: true });
  const chatRequests = []; // the messages of each streamed (chat) request
  let summaryCalls = 0;
  const srv = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (d) => (raw += d));
    req.on("end", () => {
      if (req.url?.endsWith("/models")) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ data: [{ id: "deepseek-flash" }] }));
        return;
      }
      const body = JSON.parse(raw || "{}");
      const first = String(body.messages?.[0]?.content || "");
      if (!body.stream && first.startsWith(SUMMARY_PROMPT)) {
        summaryCalls += 1;
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ choices: [{ message: { role: "assistant", content: "## Owner's messages\n- RULE-ALPHA: never write to the production database\n## Current step and next step\n- continue" } }] }));
        return;
      }
      chatRequests.push(body.messages || []);
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(`data: ${JSON.stringify({ id: "c", choices: [{ index: 0, delta: { role: "assistant", content: "ok" }, finish_reason: null }] })}\n\n`);
      // Each turn reports a context far past the model's window: the next turn must compact first.
      res.write(`data: ${JSON.stringify({ id: "c", choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 400_000, completion_tokens: 2, total_tokens: 400_002 } })}\n\n`);
      res.write("data: [DONE]\n\n");
      res.end();
    });
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const aiPort = srv.address().port;

  const store = openStore(path.join(dir, "griffin.sqlite"));
  store.setKv("engines", JSON.stringify([...KINDS.map((id) => ({ id, enabled: false, removed: true })), { id: "openai-kilo", kind: "openai", label: "K", enabled: true }]));
  store.setKv("provider:openai-kilo", JSON.stringify({ baseUrl: `http://127.0.0.1:${aiPort}/v1`, model: "deepseek-flash" }));
  store.setKv("engine-default", "openai-kilo");
  const chat = store.createChat({ title: "long", mode: "agent", model: "openai-kilo:deepseek-flash" });
  // An old conversation whose first message is a standing rule.
  store.appendEvent(chat.id, null, "user", { text: "RULE-ALPHA: never write to the production database", images: 0 });
  for (let i = 0; i < 12; i += 1) {
    const runId = store.startRun(chat.id);
    store.appendEvent(chat.id, runId, "text", { text: `answer ${i}` });
    store.finishRun(chat.id, runId, "finished");
    store.appendEvent(chat.id, null, "user", { text: `question ${i + 1}`, images: 0 });
  }
  store.close();
  createSecretStore({ dataDir: dir }).set("engine/openai-kilo", "fixture");
  const { api, stop } = await startServer(dir);
  t.after(async () => {
    await stop();
    await new Promise((r) => srv.close(r));
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const settle = async () => {
    for (let i = 0; i < 200; i += 1) {
      if (!(await api("GET", `/api/chats/${chat.id}`)).json.active) return;
      await sleep(50);
    }
  };

  // Turn 1 runs on its own session and reports a 400k context.
  assert.equal((await api("POST", `/api/chats/${chat.id}/messages`, { text: "first" })).status, 202);
  await settle();
  assert.equal(summaryCalls, 0, "nothing to compact before a turn has measured its context");


  // Turn 2: compacted before it runs.
  assert.equal((await api("POST", `/api/chats/${chat.id}/messages`, { text: "second" })).status, 202);
  await settle();
  assert.equal(summaryCalls, 1, "one summary was written");
  // The chat's own request for «second» (not the next-message suggestion that follows it).
  const turn2 = chatRequests.filter((msgs) => !JSON.stringify(msgs).includes("Suggest ONE short")).at(-1);
  const seed = turn2.map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content))).join("\n");
  assert.match(seed, /This conversation was compacted/, "the fresh session starts from the summary");
  assert.match(seed, /RULE-ALPHA/, "the earliest rule survives");
  assert.doesNotMatch(seed, /answer 2\b/, "old turns are not resent verbatim");
  const ev = await api("GET", `/api/chats/${chat.id}/events`);
  const note = ev.json.events.find((e) => e.type === "note" && /خودکار فشرده شد/.test(e.data?.text || ""));
  assert.ok(note, "the chat shows the compaction and its summary");
  assert.match(note.data.text, /RULE-ALPHA/);
});
