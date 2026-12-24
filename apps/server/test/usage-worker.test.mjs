// The usage events of a window are read on the usage worker, never on the server's one thread: a month of
// them with a cold page cache held it for 26-45 s (2026-12-24).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { openStore } from "../src/db.mjs";
import { createApp } from "../src/app.mjs";
import { usageAnswers } from "../src/usage-read.mjs";
import { createUsageWorker } from "../src/usage-worker.mjs";
import { logSlowSql } from "../src/stall.mjs";

const quiet = { error() {} };
const setup = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griffin-usage-"));
  const file = path.join(dir, "griffin.sqlite");
  const store = openStore(file);
  t.after(() => {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const chats = ["one", "two"].map((title) => store.createChat({ title }));
  for (const [i, chat] of chats.entries()) {
    for (let n = 0; n < 5; n += 1) {
      const run = store.startRun(chat.id);
      store.appendEvent(chat.id, run, "run.started", { model: i ? "opus" : "sonnet", provider: "claude" });
      store.appendEvent(chat.id, run, "usage", { input_tokens: 100 + n, output_tokens: 10, cache_read_input_tokens: 1000 });
    }
  }
  // One chat's events sit in the archive file: the worker reads both.
  store.db.exec(`INSERT INTO archive.events SELECT * FROM main.events WHERE chat_id = '${chats[1].id}'; DELETE FROM main.events WHERE chat_id = '${chats[1].id}'`);
  return { file, store, chats };
};

test("the worker gives what the store gives, from both files", async (t) => {
  const { file, store } = setup(t);
  const here = usageAnswers(store);
  const worker = createUsageWorker({ file, fallback: Object.fromEntries(Object.keys(here).map((k) => [k, () => assert.fail("asked the server's own connection")])) });
  t.after(worker.stop);
  const since = new Date(Date.now() - 86_400_000).toISOString();
  assert.equal((await worker.rows(since)).length, 10);
  assert.deepEqual(await worker.rows(since), JSON.parse(JSON.stringify(here.rows(since))));
  const asked = { days: 7, timeZone: "UTC" };
  assert.deepEqual(await worker.tokens(asked), here.tokens(asked));
  assert.equal((await worker.tokens(asked)).totals.turns, 10);
  assert.deepEqual(await worker.totals(), here.totals());
  assert.deepEqual(await worker.byProvider(), here.byProvider());
  assert.equal((await worker.byProvider()).d7.claude.requests, 10);
});

test("GET /api/usage/tokens and the spend nudge never read usage events on the server's connection", async (t) => {
  const { file, store, chats } = setup(t);
  const worker = createUsageWorker({ file, fallback: usageAnswers(store) });
  t.after(worker.stop);
  let reads = 0;
  for (const name of ["usageRows", "usageSince", "usageByProviderSince"]) store[name] = () => ((reads += 1), []);
  const app = createApp({ store, runner: { isActive: () => false }, usageReads: worker });
  const [a, b] = await Promise.all([app.request("/api/usage/tokens?days=7"), app.request("/api/usage/tokens?days=7")]);
  assert.equal((await a.json()).totals.turns, 10);
  assert.equal((await b.json()).totals.turns, 10);
  assert.equal((await app.request(`/api/chats/${chats[0].id}/advice`)).status, 200);
  assert.equal(reads, 0);
});

test("no server code outside the shared module reads a usage window itself", () => {
  const src = new URL("../src/", import.meta.url).pathname;
  const files = fs.readdirSync(src, { recursive: true }).filter((f) => f.endsWith(".mjs") && !["usage-read.mjs", "db.mjs"].includes(f));
  const found = files.filter((f) => /\bstore\.usage(Rows|Since|ByProviderSince)\(/.test(fs.readFileSync(path.join(src, f), "utf8")));
  assert.deepEqual(found, []);
});

test("a dead worker's question is answered here; a slow one's fails instead of holding the server", async (t) => {
  const { file, store } = setup(t);
  const errors = [];
  const dead = createUsageWorker({ file: path.join(path.dirname(file), "missing.sqlite"), fallback: usageAnswers(store), log: { error: (m) => errors.push(m) } });
  t.after(dead.stop);
  assert.equal((await dead.tokens({ days: 7, timeZone: "UTC" })).totals.turns, 10);
  assert.equal(errors.length, 1);
  let here = 0;
  const slow = createUsageWorker({ file, waitMs: 0, fallback: { totals: () => (here += 1) }, log: quiet });
  t.after(slow.stop);
  await assert.rejects(slow.totals(), /no answer/);
  slow.stop();
  assert.equal(here, 0);
});

test("a slow statement is logged by its text and caller, without its values", () => {
  const lines = [];
  const undo = logSlowSql({ overMs: 0, log: { error: (m) => lines.push(m) } });
  try {
    const db = new DatabaseSync(":memory:");
    db.exec("CREATE TABLE t (a TEXT)");
    db.prepare("INSERT INTO t VALUES (?)").run("secret-value");
    assert.equal(db.prepare("SELECT a FROM t WHERE a = ?").get("secret-value").a, "secret-value");
  } finally {
    undo();
  }
  assert.equal(lines.length, 3);
  assert.match(lines[2], /^\[slow-sql\] \d+ms SELECT a FROM t WHERE a = \?/);
  assert.ok(!lines.join().includes("secret-value"));
  new DatabaseSync(":memory:").exec("SELECT 1");
  assert.equal(lines.length, 3, "undone");
});
