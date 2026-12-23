// Reads of a very long chat stay as cheap as a short one's: the server has one thread, and a team chat
// of 467k events held it for 3.5 s per read at every run start (2026-12-23).
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { openStore } from "../src/db.mjs";

const SRC = new URL("../src/", import.meta.url).pathname;
const open = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griffin-long-"));
  const store = openStore(path.join(dir, "griffin.sqlite"));
  t.after(() => {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return store;
};

test("every read of chat_events in id order selects id, so the two files are merged and not sorted", (t) => {
  const bad = [];
  let seen = 0;
  for (const file of fs.readdirSync(SRC, { recursive: true }).filter((f) => f.endsWith(".mjs"))) {
    const text = fs.readFileSync(path.join(SRC, file), "utf8");
    for (const m of text.matchAll(/SELECT ((?:(?!SELECT|FROM)[\s\S])*?) FROM chat_events WHERE (?:(?!["`;]|SELECT)[\s\S])*?ORDER BY id/g)) {
      seen += 1;
      if (!/(^|, )id(,|$)/.test(m[1].trim())) bad.push(`${file}: ${m[0].slice(0, 90)}`);
    }
  }
  assert.ok(seen >= 12, `the scan still finds the reads (${seen})`);
  assert.deepEqual(bad, []);

  const store = open(t);
  const plan = (cols) => store.db.prepare(`EXPLAIN QUERY PLAN SELECT ${cols} FROM chat_events WHERE chat_id = ? ORDER BY id DESC LIMIT 600`).all("c").map((r) => r.detail).join(" | ");
  assert.doesNotMatch(plan("id, type, data"), /TEMP B-TREE/);
});

test("priorTurns read from the end says the same as the whole log", (t) => {
  const store = open(t);
  const chat = store.createChat({ title: "long" });
  const users = [];
  for (let i = 0; i < 60; i += 1) {
    store.appendEvent(chat.id, null, "user", { text: i % 13 === 5 ? "  " : `سؤال ${i}` });
    users.push(store.lastEventId(chat.id));
    if (i % 9 === 4) store.appendEvent(chat.id, null, "user.queue", { state: i % 2 ? "dropped" : "removed", userEventId: users.at(-1) });
    for (let k = 0; k < i % 7; k += 1) {
      store.appendEvent(chat.id, `r${i}`, "thinking", { text: "…" });
      store.appendEvent(chat.id, `r${i}`, "text", { text: k === 3 ? "" : `پاسخ ${i}.${k} ` });
      store.appendEvent(chat.id, `r${i}`, "tool.done", { name: "x" });
    }
  }
  for (const throughId of [null, users[31], users[2]]) {
    const whole = store.priorTurns(chat.id, { limit: 10_000, throughId, withData: true, pageSize: 100_000 });
    assert.ok(whole.length > 2);
    for (const limit of [1, 6, 40]) {
      for (const pageSize of [1, 3, 17, 2000]) {
        assert.deepEqual(store.priorTurns(chat.id, { limit, throughId, withData: true, pageSize }), whole.slice(-limit), `limit ${limit} page ${pageSize}`);
      }
    }
  }
  assert.deepEqual(store.priorTurns("no-such-chat"), []);
});

test("a kv write from another connection is seen by the next turn of the loop", async (t) => {
  const store = open(t);
  const { DatabaseSync } = await import("node:sqlite");
  const other = new DatabaseSync(store.db.location());
  store.setKv("probe", 1);
  assert.equal(store.getKv("probe"), 1);
  await null;
  other.prepare("UPDATE kv SET value = '2' WHERE key = 'probe'").run();
  assert.equal(store.getKv("probe"), 2);
  other.close();
});

test("the newest user lines are found without reading the text of the events between them", (t) => {
  const store = open(t);
  const chat = store.createChat({ title: "long" });
  const users = [];
  for (let i = 0; i < 5; i += 1) {
    store.appendEvent(chat.id, null, "user", { text: `سؤال ${i}` });
    users.push(store.lastEventId(chat.id));
    for (let k = 0; k < 20; k += 1) store.appendEvent(chat.id, "r", "tool.done", { result: "x".repeat(9000) });
  }
  const sql = [];
  const prepare = store.db.prepare;
  store.db.prepare = (text) => {
    sql.push(text);
    return prepare.call(store.db, text);
  };
  const last = store.lastUserEvents(chat.id, 3);
  delete store.db.prepare;
  assert.deepEqual(last.map((e) => [e.id, e.data.text]), [[users[4], "سؤال 4"], [users[3], "سؤال 3"], [users[2], "سؤال 2"]]);
  const scan = sql.filter((s) => /ORDER BY id DESC/.test(s));
  assert.equal(scan.length, 1);
  assert.doesNotMatch(scan[0], /data/);
  assert.deepEqual(store.lastUserEvents(chat.id, 3, 30).map((e) => e.id), [users[4]], "only within the last events");
  assert.deepEqual(store.lastUserEvents("no-such-chat"), []);
  store.appendEvent(chat.id, null, "user", { text: "بعدی" }); // the scan left no open read behind
  assert.equal(store.lastUserEvents(chat.id, 1)[0].data.text, "بعدی");
});
