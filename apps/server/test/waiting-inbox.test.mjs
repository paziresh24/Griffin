// «منتظر شما» stops creating work (owner 2026-12-21: «یه سری کار منتظر من که من هیچکدومشون رو نمیفهمم…
// خیلی از بچه‌ها از این پیاما ۲۰۰ ۳۰۰ تا دارن»): an engine's limit is waited out (or another model
// takes over) by the system, a job's undelivered run is sent again with backoff, the board shows one
// row per kind of decision, old rows file under «older», and an existing backlog is cleaned once.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openStore } from "../src/db.mjs";
import { createRunner, KEPT_BACKOFF_MS } from "../src/runner.mjs";
import { buildInbox, INBOX_MAX_AGE_MS, migrateInbox } from "../src/inbox.mjs";
import { resetFromText } from "../src/plan-fallback.mjs";

const until = async (check, ms = 2000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (check()) return;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error("timeout");
};
function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griffin-waiting-"));
  const store = openStore(path.join(dir, "db.sqlite"));
  return { store, done: () => (store.close(), fs.rmSync(dir, { recursive: true, force: true })) };
}
function fakeSdk(script) {
  const sends = [];
  const agent = (agentId) => ({
    agentId,
    async send(message) {
      sends.push(typeof message === "string" ? message : message.text);
      const n = sends.length;
      return { id: `r${n}`, supports: () => true, async cancel() {}, wait: async () => script(n) };
    },
  });
  return { sends, sdk: { kind: "claude", create: async () => agent("a"), resume: async (id) => agent(id) } };
}
const runsDone = (store, chatId, n) => store.eventsAfter(chatId).filter((e) => e.type === "run.finished").length >= n;
const DAY = 86_400_000;

test("a Claude reset in the account's own time zone is read (Europe/Dublin, Asia/Tehran)", () => {
  const now = Date.UTC(2026, 11, 21, 12);
  // Dublin is on UTC in winter; Tehran is +03:30.
  assert.equal(new Date(resetFromText("You've hit your weekly limit · resets Dec 22, 9am (Europe/Dublin)", now)).toISOString(), "2026-12-22T09:00:00.000Z");
  assert.equal(new Date(resetFromText("resets Dec 22, 9:30am (Asia/Tehran)", now)).toISOString(), "2026-12-22T06:00:00.000Z");
  assert.equal(resetFromText("resets Dec 22, 9am (Nowhere/Land)", now), null);
});

test("a colleague's reply stopped by a weekly limit waits for the reset — one line on the board, no card — then goes as itself", async () => {
  const { store, done } = setup();
  const resetsAt = Date.now() + 3 * DAY;
  const { sdk, sends } = fakeSdk((n) => (n === 1 ? { status: "error", error: { message: "You've hit your weekly limit", code: "plan_limit", resetsAt } } : { status: "finished" }));
  const runner = createRunner({ store, sdk, agentOptions: () => ({}), log: {}, runLabel: () => ({ provider: "claude-2", model: "auto" }) });
  try {
    const mother = store.createChat({ title: "خانم الف", caller: "team" });
    await runner.send(mother.id, { text: "«خانم الف»: سرور کند است", from: { kind: "colleague", name: "خانم الف" } });
    await until(() => runsDone(store, mother.id, 1));
    assert.ok(runner.limitResumeAt(mother.id) > resetsAt, "a weekly reset is waited for (it was cut off at 6 hours)");
    const inbox = buildInbox({ store, asks: null, nameOf: (id) => (id === "claude-2" ? "Claude" : id) });
    assert.equal(inbox.items.length, 0, "nothing for him to decide");
    assert.equal(inbox.count, 0);
    assert.deepEqual([inbox.limit.count, inbox.limit.engines, inbox.limit.canSwitch], [1, ["Claude"], false]);
    assert.deepEqual(await runner.sweepLimitResumes(resetsAt + 2 * 60_000), [mother.id]);
    await until(() => runsDone(store, mother.id, 2));
    assert.equal(sends[1], "«خانم الف»: سرور کند است", "the colleague's message again, not «continue»");
    assert.equal(buildInbox({ store, asks: null }).limit, null);
  } finally {
    done();
  }
});

test("«use another model now» moves every chat waiting for a reset that has another engine, and starts it", async () => {
  const { store, done } = setup();
  const { sdk, sends } = fakeSdk((n) => (n === 1 ? { status: "error", error: { message: "You've hit your limit", code: "plan_limit", resetsAt: Date.now() + DAY } } : { status: "finished" }));
  const runner = createRunner({
    store,
    sdk,
    agentOptions: () => ({}),
    log: {},
    runLabel: (chat) => ({ provider: String(chat.model || "").startsWith("b:") ? "b" : "a", model: "auto" }),
    fallbackFor: (chat) => (String(chat.model || "").startsWith("b:") ? null : { provider: "b", model: "m", name: "B", fromName: "A" }),
  });
  try {
    const chat = store.createChat({ title: "t" });
    await runner.send(chat.id, { text: "کار" });
    await until(() => runsDone(store, chat.id, 1));
    assert.equal(buildInbox({ store, asks: null, canSwitch: (id) => Boolean(runner.fallbackOf(id)) }).limit.canSwitch, true);
    assert.deepEqual(await runner.useFallbackNow(), [chat.id]);
    await until(() => runsDone(store, chat.id, 2));
    assert.equal(store.getChat(chat.id).model, "b:m");
    assert.match(sends[1], /^\(سیستم\) سقف پلن A پر شد و مالک گفت با B ادامه بدهیم[^]*\n\nکار$/, "the stopped message, with the note the new engine reads first");
    assert.equal(runner.limitResumeAt(chat.id), null);
  } finally {
    done();
  }
});

test("a job's undelivered run is sent again after 2m, 15m, 60m; then one group per job on the board; a later good run lets it go", async () => {
  const { store, done } = setup();
  const { sdk, sends } = fakeSdk(() => ({ status: "error", error: { message: "socket closed" } }));
  const runner = createRunner({ store, sdk, agentOptions: () => ({}), log: {} });
  try {
    const job = store.createJob({ name: "دیده‌بان دیسک", prompt: "دیسک را ببین", triggerType: "cron" });
    const runs = [];
    for (let i = 0; i < 2; i += 1) {
      const chat = store.createChat({ title: `دیده‌بان ${i}`, jobId: job.id, caller: "scheduler" });
      runs.push(chat.id);
      await runner.send(chat.id, { text: "[اجرای خودکار «دیده‌بان دیسک»] دیسک را ببین" });
      await until(() => runsDone(store, chat.id, 1));
    }
    assert.equal(buildInbox({ store, asks: null }).items.length, 0, "still being retried: not his yet");
    const start = Date.now();
    assert.deepEqual(runner.sweepKept(start + KEPT_BACKOFF_MS[0] - 5_000), [], "not before the first pause");
    for (let step = 0; step < 3; step += 1) {
      const started = runner.sweepKept(Date.now() + KEPT_BACKOFF_MS[step] + 1000);
      assert.deepEqual(started.sort(), [...runs].sort(), `retry ${step + 1}`);
      for (const id of runs) await until(() => runsDone(store, id, step + 2));
    }
    assert.equal(sends.length, 8, "two runs, each tried four times");
    assert.deepEqual(runner.sweepKept(Date.now() + 10 * DAY), [], "given up after three retries");

    const inbox = buildInbox({ store, asks: null });
    assert.deepEqual(inbox.groups.map((g) => [g.key, g.count, g.jobName]), [[`job:${job.id}`, 2, "دیده‌بان دیسک"]]);
    assert.equal(inbox.count, 1, "the badge counts the group, not its rows");

    // A fresh failure of an older run, behind a later run of the same job that went through: let go.
    const old = store.createChat({ title: "قدیمی", jobId: job.id, caller: "scheduler" });
    store.setKv(`kept:${old.id}`, [{ id: "k1", message: "x", fails: 0, at: Date.now() - 60 * 60_000 }]);
    const later = store.createChat({ title: "تازه", jobId: job.id, caller: "scheduler" });
    store.finishJobRun(store.startJobRun({ jobId: job.id, chatId: later.id, trigger: "cron" }), { status: "finished" });
    assert.deepEqual(runner.sweepKept(), []);
    assert.equal(store.getKv(`kept:${old.id}`), null, "a later run of the job got past it");
  } finally {
    done();
  }
});

test("the owner's own chat keeps «ارسال دوباره» for him: never retried by itself", async () => {
  const { store, done } = setup();
  const { sdk } = fakeSdk(() => ({ status: "error", error: { message: "socket closed" } }));
  const runner = createRunner({ store, sdk, agentOptions: () => ({}), log: {} });
  try {
    const chat = store.createChat({ title: "گفتگوی من" });
    await runner.send(chat.id, { text: "سلام" });
    await until(() => runsDone(store, chat.id, 1));
    assert.deepEqual(runner.sweepKept(Date.now() + DAY), []);
    assert.equal(buildInbox({ store, asks: null }).items[0].kind, "kept");
  } finally {
    done();
  }
});

test("rows older than three days file under «older», never deleted", () => {
  const { store, done } = setup();
  try {
    const now = Date.now();
    store.setKv("tgwaiting", [
      { id: "w1", kind: "draft", reason: "paused", personId: "p", name: "آقای ب", chatId: "c", text: "قدیمی", at: new Date(now - INBOX_MAX_AGE_MS - 1000).toISOString() },
      { id: "w2", kind: "draft", reason: "paused", personId: "p", name: "آقای ب", chatId: "c", text: "تازه", at: new Date(now - 1000).toISOString() },
    ]);
    const inbox = buildInbox({ store, asks: null, now });
    assert.deepEqual(inbox.items.map((i) => i.text), ["تازه"]);
    assert.deepEqual(inbox.archived.map((i) => i.text), ["قدیمی"]);
    assert.equal(store.getKv("tgwaiting").length, 2);
  } finally {
    done();
  }
});

test("upgrade: a board of 300 rows collapses to a few decisions, once", () => {
  const { store, done } = setup();
  try {
    const now = Date.now();
    const at = (min) => new Date(now - min * 60_000).toISOString();
    const waiting = [];
    // 150 replies that failed on a weekly limit (each its own colleague's chat), 100 drafts the owner
    // had already answered himself, 20 held while the answers were paused.
    for (let i = 0; i < 150; i += 1) {
      const chat = store.createChat({ title: `همکار ${i}`, caller: "team" });
      store.setKv(`kept:${chat.id}`, [{ id: `k${i}`, message: { text: "سلام", from: { kind: "colleague" } }, fails: 0 }]);
      waiting.push({ id: `f${i}`, kind: "failed", personId: `p${i}`, name: `همکار ${i}`, chatId: chat.id, text: "خطا: You've hit your weekly limit · resets Dec 22, 9am (Europe/Dublin)", at: at(i) });
    }
    for (let i = 0; i < 100; i += 1) waiting.push({ id: `d${i}`, kind: "draft", reason: "owner_replied", personId: `p${i}`, name: `همکار ${i}`, chatId: "x", text: "پیش‌نویس", at: at(i) });
    for (let i = 0; i < 20; i += 1) waiting.push({ id: `h${i}`, kind: "draft", reason: "paused", personId: `q${i}`, name: `همکار ${i}`, chatId: "y", text: "نگه‌داشته", at: at(i) });
    store.setKv("tgwaiting", waiting);
    // And 30 runs of two jobs that the runner gave up on.
    for (const name of ["دیده‌بان دیسک", "گزارش روزانه"]) {
      const job = store.createJob({ name, prompt: "x", triggerType: "cron" });
      for (let i = 0; i < 15; i += 1) {
        const chat = store.createChat({ title: `${name} ${i}`, jobId: job.id, caller: "scheduler" });
        store.setKv(`kept:${chat.id}`, [{ id: "k", message: "x", fails: 3, at: now - i * 60_000 }]);
      }
    }
    assert.equal(waiting.length + 30, 300, "300 rows seeded");

    assert.deepEqual(migrateInbox(store, now), { dropped: 100, queued: 150 });
    const inbox = buildInbox({ store, asks: null, now });
    assert.deepEqual(inbox.groups.map((g) => [g.kind, g.count]), [["telegram", 20], ["kept", 15], ["kept", 15]]);
    assert.equal(inbox.count, 3, "three decisions instead of 300");
    assert.equal(inbox.limit.count, 150, "the limit's replies wait for the reset, as one line");
    const resume = Object.values(store.getKv("limit-resume"));
    assert.ok(resume.every((r) => r.at > now), "all after the reset");
    assert.equal(new Set(resume.map((r) => r.at)).size, 150, "spread out, not all at once");
    assert.equal(migrateInbox(store, now), null, "only once");
  } finally {
    done();
  }
});

// The upgrade on a colleague's install: everything but the board's own two kv rows is left as it was, rows the
// runner would not continue (archived chat, AUTO_CONTINUE off) stay on the board, other kinds are untouched.
test("upgrade: the clean-up touches only answered drafts and limit failures it can retry", () => {
  const snapshot = (store) => {
    const tables = store.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all().map((r) => r.name);
    const counts = Object.fromEntries(tables.map((t) => [t, store.db.prepare(`SELECT count(*) AS n FROM "${t}"`).get().n]));
    const kv = store.db.prepare("SELECT key, value FROM kv WHERE key NOT IN ('tgwaiting', 'limit-resume') AND key NOT LIKE 'inbox-migrated:%' ORDER BY key").all();
    return { counts: { ...counts, kv: undefined }, kv };
  };
  for (const resume of [true, false]) {
    const { store, done } = setup();
    try {
      const now = Date.now();
      const at = (min) => new Date(now - min * 60_000).toISOString();
      const limit = "خطا: You've hit your weekly limit · resets Dec 22, 9am (Europe/Dublin)";
      const live = store.createChat({ title: "👤 بیگی", caller: "team" });
      const shut = store.createChat({ title: "👤 صدر", caller: "team" });
      store.updateChat(shut.id, { archived: true });
      store.appendEvent(live.id, null, "user", { text: "«بیگی» (#7): پایپ‌لاین فیله" });
      const job = store.createJob({ name: "دیده‌بان دیسک", prompt: "x", triggerType: "cron" });
      store.createNote({ text: "بعداً", chatId: live.id });
      store.setKv(`kept:${live.id}`, [{ id: "k", message: { text: "سلام", from: { kind: "colleague" } }, fails: 0 }]);
      store.setKv("tg:global", job.id);
      const waiting = [
        { id: "d1", kind: "draft", reason: "owner_replied", chatId: live.id, text: "جوابش را خودم دادم", at: at(5) },
        { id: "d2", kind: "draft", op: "edit", reason: "owner_replied", chatId: live.id, text: "ویرایش", at: at(5) },
        { id: "d3", kind: "draft", reason: "paused", chatId: live.id, text: "نگه‌داشته", at: at(5) },
        { id: "f1", kind: "failed", chatId: live.id, text: limit, at: at(10) },
        { id: "f2", kind: "failed", chatId: shut.id, text: limit, at: at(10) },
        { id: "f3", kind: "failed", chatId: live.id, text: "خطا: ECONNRESET", at: at(10) },
        { id: "f4", kind: "failed", chatId: live.id, text: limit, at: at(60 * 24 * 30) },
        { id: "b1", kind: "brake", chatId: live.id, text: "ترمز", at: at(1) },
      ];
      store.setKv("tgwaiting", waiting);
      const before = snapshot(store);
      const result = migrateInbox(store, now, { retry: resume });
      assert.deepEqual(snapshot(store), before, "no other row of the database changed");
      const left = store.getKv("tgwaiting").map((w) => w.id);
      assert.deepEqual(left, resume ? ["d3", "f2", "f3", "f4", "b1"] : ["d3", "f1", "f2", "f3", "f4", "b1"]);
      assert.deepEqual(result, { dropped: 2, queued: resume ? 1 : 0 });
      assert.deepEqual(Object.keys(store.getKv("limit-resume") || {}), resume ? [live.id] : []);
      assert.equal(migrateInbox(store, now, { retry: resume }), null, "only once");
    } finally {
      done();
    }
  }
});
