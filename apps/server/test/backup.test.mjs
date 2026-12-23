import { DEFAULT_TZ } from "../src/jobs/cron.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import { DatabaseSync } from "node:sqlite";
import { openStore } from "../src/db.mjs";
import { createBackups, toPrune } from "../src/backup.mjs";

test("prune keeps the newest few and one per day for a week", () => {
  const names = [];
  for (let d = 1; d <= 12; d++) for (const h of ["00", "06", "12", "18"]) names.push(`griffin-202610${String(d).padStart(2, "0")}T${h}0000Z.sqlite.gz`);
  const gone = new Set(toPrune([...names, "other.txt"], { keep: 3, days: 7 }));
  const kept = names.filter((n) => !gone.has(n));
  assert.ok(kept.includes("griffin-20261012T180000Z.sqlite.gz"));
  assert.ok(kept.includes("griffin-20261012T120000Z.sqlite.gz"));
  assert.ok(kept.includes("griffin-20261006T180000Z.sqlite.gz"));
  assert.ok(!kept.includes("griffin-20261005T180000Z.sqlite.gz"));
  assert.equal(kept.length, 3 + 6);
  assert.ok(!gone.has("other.txt"));
});

test("a backup is a gzipped, checked copy that reopens with the chats", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griffin-backup-"));
  const dbFile = path.join(dir, "griffin.sqlite");
  const store = openStore(dbFile);
  store.db.prepare("INSERT INTO chats (id, title, created_at, updated_at) VALUES ('c1', 'hello', 'x', 'x')").run();
  store.db.prepare("INSERT INTO archive.events (id, chat_id, type, data, at) VALUES (1, 'c1', 'user', '{}', 'x')").run();
  const backups = createBackups({ store, dbFile, dataDir: dir, log: {} });
  assert.equal(backups.due(), true);
  const [a, b] = [backups.run(), backups.run()];
  assert.equal(a, b, "a second call joins the running one");
  const r = await a;
  assert.equal(r.ok, true, r.error);
  assert.equal(r.chats, 1);
  const files = backups.list();
  assert.equal(files.length, 1);
  assert.equal(backups.due(), false);
  assert.equal(backups.health(), null);
  const out = path.join(dir, "restored.sqlite");
  fs.writeFileSync(out, gunzipSync(fs.readFileSync(path.join(dir, "backups", files[0].name))));
  const copy = new DatabaseSync(out, { readOnly: true });
  assert.equal(copy.prepare("SELECT title FROM chats WHERE id = 'c1'").get().title, "hello");
  copy.close();
  // The archive file (archive-db.mjs) comes along, same stamp, and holds what was moved into it.
  const archived = files[0].name.replace(".sqlite.gz", ".archive.sqlite.gz");
  assert.deepEqual(fs.readdirSync(path.join(dir, "backups")).sort(), [archived, files[0].name].sort(), "both halves, no .part or temp left");
  assert.ok(r.archive?.bytes > 0);
  const outA = path.join(dir, "restored.archive.sqlite");
  fs.writeFileSync(outA, gunzipSync(fs.readFileSync(path.join(dir, "backups", archived))));
  const copyA = new DatabaseSync(outA, { readOnly: true });
  assert.equal(copyA.prepare("SELECT COUNT(*) AS n FROM events WHERE chat_id = 'c1'").get().n, 1);
  copyA.close();
});

test("a backup waits for the archive mover's batch in flight, and prunes both halves together", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griffin-backup-"));
  const dbFile = path.join(dir, "griffin.sqlite");
  const store = openStore(dbFile);
  let release;
  const held = new Promise((resolve) => (release = resolve));
  let waited = false;
  const backups = createBackups({ store, dbFile, dataDir: dir, config: () => ({ keep: 1 }), quiesce: () => held.then(() => (waited = true)), log: {} });
  const run = backups.run();
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(backups.status().running, true);
  assert.deepEqual(fs.readdirSync(path.join(dir, "backups")).filter((n) => !n.startsWith(".")), [], "no copy before the batch is done");
  release();
  assert.equal((await run).ok, true);
  assert.equal(waited, true);
  // Eight older nights: the oldest pair is pruned whole; an archive half without its main file goes too.
  for (let d = 1; d <= 8; d += 1) fs.writeFileSync(path.join(dir, "backups", `griffin-2020010${d}T000000Z.sqlite.gz`), "x");
  for (const n of ["griffin-20200101T000000Z.archive.sqlite.gz", "griffin-20191231T000000Z.archive.sqlite.gz"]) fs.writeFileSync(path.join(dir, "backups", n), "x");
  const again = createBackups({ store, dbFile, dataDir: dir, config: () => ({ keep: 1 }), log: {} });
  assert.equal((await again.run()).ok, true);
  const left = fs.readdirSync(path.join(dir, "backups"));
  assert.ok(!left.some((n) => n.startsWith("griffin-20200101") || n.startsWith("griffin-2019")), left.join());
  assert.ok(left.includes("griffin-20200108T000000Z.sqlite.gz"));
});

const localTime = (ymd, hm) => {
  const [y, mo, d] = ymd.split("-").map(Number);
  const [h, m] = hm.split(":").map(Number);
  const guess = Date.UTC(y, mo - 1, d, h, m);
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: DEFAULT_TZ, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).formatToParts(guess).map((x) => [x.type, Number(x.value)]));
  const actual = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);
  return guess - (actual - guess);
};
test("a backup is due only in the night's hour, once a night", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griffin-backup-"));
  const dbFile = path.join(dir, "griffin.sqlite");
  const store = openStore(dbFile);
  let t = localTime("2026-11-04", "13:30");
  const backups = createBackups({ store, dbFile, dataDir: dir, now: () => t, log: {} });
  assert.equal(backups.due(), true, "a new install does not wait for its first night");
  assert.equal((await backups.run()).ok, true);
  t = localTime("2026-11-05", "04:50");
  assert.equal(backups.due(), false);
  t = localTime("2026-11-05", "05:10");
  assert.equal(backups.due(), true);
  assert.equal((await backups.run()).ok, true);
  t += 20 * 60_000;
  assert.equal(backups.due(), false, "once a night");
  t = localTime("2026-11-05", "13:30");
  assert.equal(backups.due(), false, "not in the day");
  store.setKv("backup:last", JSON.stringify({ at: new Date(t - 2 * 3600_000).toISOString(), ok: false, error: "x" }));
  assert.equal(backups.due(), false, "a recent backup is enough, even after a failed try");
  t = localTime("2026-11-06", "05:05"); // 05:05, the next night
  assert.equal(backups.due(), true);
  store.setKv("backup:last", JSON.stringify({ at: new Date(t).toISOString(), ok: false, error: "x" }));
  t = localTime("2026-11-06", "06:20");
  assert.equal(backups.due(), true, "a failed try is repeated the same night (06:20)");
  t = localTime("2026-11-06", "08:10");
  assert.equal(backups.due(), false, "not once the day starts (08:10)");
  t = localTime("2026-11-06", "13:30");
  assert.equal(backups.due(), false, "nor by day after a failed night");
  t = localTime("2026-11-07", "05:30");
  assert.equal(backups.due(), true, "the next night");
  t = localTime("2026-11-07", "13:30");
  assert.equal(backups.due(), true, "two nights without a good backup: at once, by day too");
  const other = createBackups({ store, dbFile, dataDir: dir, config: () => ({ hour: "3" }), now: () => localTime("2026-11-07", "03:10"), log: {} });
  store.deleteKv("backup:last");
  assert.equal(other.due(), true, "03:10 local");
});

test("a backup survives writes from another connection and clears what a restart left", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griffin-backup-"));
  const dbFile = path.join(dir, "griffin.sqlite");
  const store = openStore(dbFile);
  const insert = store.db.prepare("INSERT INTO chats (id, title, created_at, updated_at) VALUES (?, 't', 'x', 'x')");
  for (let i = 0; i < 2000; i++) insert.run(`old${i}`);
  fs.mkdirSync(path.join(dir, "backups"));
  const left = path.join(dir, "backups", ".griffin-20261104T085250Z.sqlite.gz.tmp");
  fs.writeFileSync(left, "x");
  const backups = createBackups({ store, dbFile, dataDir: dir, log: {} });
  let done = false;
  const running = backups.run().finally(() => (done = true));
  for (let i = 0; !done; i++) {
    insert.run(`new${i}`);
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
  const r = await running;
  assert.equal(r.ok, true, r.error);
  assert.ok(r.chats >= 2000);
  assert.deepEqual(fs.readdirSync(path.join(dir, "backups")).filter((n) => n.startsWith(".")), [], "no copy left behind");
});

test("a backup copies the file page for page instead of rebuilding it (VACUUM INTO stalled a busy server for an hour)", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griffin-backup-"));
  const dbFile = path.join(dir, "griffin.sqlite");
  const store = openStore(dbFile);
  const insert = store.db.prepare("INSERT INTO chats (id, title, created_at, updated_at) VALUES (?, ?, 'x', 'x')");
  for (let i = 0; i < 3000; i++) insert.run(`c${i}`, "t".repeat(500));
  store.db.exec("DELETE FROM chats WHERE id != 'c1'; PRAGMA wal_checkpoint(TRUNCATE)");
  const pages = store.db.prepare("PRAGMA page_count").get().page_count;
  assert.ok(store.db.prepare("PRAGMA freelist_count").get().freelist_count > 100);
  const r = await createBackups({ store, dbFile, dataDir: dir, log: {} }).run();
  assert.equal(r.ok, true, r.error);
  assert.equal(r.chats, 1);
  // A rebuild (VACUUM INTO) drops the free pages; a page copy keeps the file's size and order.
  assert.equal(r.rawBytes, pages * store.db.prepare("PRAGMA page_size").get().page_size);
});

test("off and failures show up in the doctor", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griffin-backup-"));
  const store = openStore(path.join(dir, "griffin.sqlite"));
  const off = createBackups({ store, dbFile: path.join(dir, "griffin.sqlite"), dataDir: dir, config: () => ({ hour: "off" }), log: {} });
  assert.equal(off.due(), false);
  assert.equal(off.health().level, "warn");
  const broken = createBackups({ store, dbFile: path.join(dir, "missing.sqlite"), dataDir: dir, log: {} });
  const r = await broken.run();
  assert.equal(r.ok, false);
  assert.equal(broken.health().level, "error");
  assert.equal(broken.due(), false, "a failed try waits before the next");
});

test("off-site: one restic snapshot per backup, repo made on first use, prune once a day, secrets kept out of errors", async () => {
  const { createOffsite } = await import("../src/backup-offsite.mjs");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griffin-backup-"));
  const dbFile = path.join(dir, "griffin.sqlite");
  const store = openStore(dbFile);
  store.db.prepare("INSERT INTO chats (id, title, created_at, updated_at) VALUES ('c1', 'hello', 'x', 'x')").run();
  let vals = {};
  let url = "";
  const calls = [];
  let inited = false;
  let fail = null;
  let t = Date.parse("2026-10-29T00:00:00Z");
  const run = async (bin, args, { env }) => {
    calls.push({ args, env });
    if (fail) throw new Error(fail);
    if (args[0] === "init") inited = true;
    if (args[0] === "backup") {
      if (!inited) throw new Error("Fatal: unable to open config file: Stat: The specified key does not exist.\nIs there a repository at the following location?");
      const copy = args.at(-1) === dir ? path.join(dir, "backups", ".offsite", "griffin.sqlite") : args.at(-1);
      assert.ok(fs.existsSync(copy), "the checked copy is there while restic reads it");
      return `{"message_type":"status"}\n{"message_type":"summary","snapshot_id":"abcdef123456","data_added":1048576,"total_bytes_processed":2097152}\n`;
    }
    return "";
  };
  const offsite = createOffsite({ store, dataDir: dir, dbFile, url: () => url, secret: (n) => vals[n], run, now: () => t, log: {} });
  const backups = createBackups({ store, dbFile, dataDir: dir, offsite, now: () => t, log: {} });

  assert.match(backups.offsiteHealth().title, /فقط روی دیسک همین سرور/);
  await backups.run();
  await backups.idle();
  assert.equal(calls.length, 0, "not set up = nothing sent");

  vals = { "backup/s3-access-key": "AKIAEXAMPLE", "backup/s3-secret-key": "s3cr3t-value", "backup/password": "restic-pass-123" };
  assert.match(backups.offsiteHealth().title, /نیمه‌کاره/, "keys without a bucket address");
  url = "https://s3.west.example.org/example-bucket/griffin-backup/";
  await backups.run();
  await backups.idle();
  const verbs = calls.map((c) => c.args[0]);
  assert.deepEqual(verbs, ["unlock", "backup", "init", "backup", "forget"]);
  const backup = calls.find((c) => c.args[0] === "backup");
  assert.equal(backup.env.RESTIC_REPOSITORY, "s3:https://s3.west.example.org/example-bucket/griffin-backup");
  assert.equal(backup.env.AWS_SECRET_ACCESS_KEY, "s3cr3t-value");
  assert.match(backup.env.NO_PROXY, /s3\.west\.example\.org/);
  assert.ok(backup.args.includes(dbFile) && backup.args[backup.args.indexOf(dbFile) - 1] === "--exclude", "the live database is never read by restic");
  assert.ok(backup.args.includes(path.join(dir, "home", ".npm")));
  assert.ok(!fs.existsSync(path.join(dir, "backups", ".offsite", "griffin.sqlite")), "the copy is dropped after sending");
  const st = backups.status().offsite;
  assert.equal(st.configured, true);
  assert.equal(st.last.snapshot, "abcdef123456");
  assert.equal(backups.offsiteHealth(), null);

  calls.length = 0;
  t += 6 * 3600_000;
  await backups.run();
  await backups.idle();
  assert.deepEqual(calls.map((c) => c.args[0]), ["unlock", "backup"], "prune waits a day");

  fail = "restic backup failed (1): bad key s3cr3t-value";
  t += 6 * 3600_000;
  await backups.run();
  await backups.idle();
  const h = backups.offsiteHealth();
  assert.equal(h.level, "error");
  assert.ok(!h.detail.includes("s3cr3t-value"), "the secret never shows in the doctor");

  vals["backup/password"] = "";
  assert.match(backups.offsiteHealth().title, /نیمه‌کاره/);
});
