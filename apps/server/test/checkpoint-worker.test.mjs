// The WAL is copied into the database file by a worker, never inside the server's own commits.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { once } from "node:events";
import { DatabaseSync } from "node:sqlite";
import { Worker } from "node:worker_threads";
import { openStore } from "../src/db.mjs";
import { archivePathOf } from "../src/archive-db.mjs";

const until = async (check, ms = 15_000) => {
  const end = Date.now() + ms;
  while (!check()) {
    assert.ok(Date.now() < end, "timed out");
    await new Promise((r) => setTimeout(r, 20));
  }
};

test("the worker empties the WAL of both files while the server keeps writing, and the WAL starts over", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "griffin-ckpt-"));
  const file = path.join(dir, "griffin.sqlite");
  const store = openStore(file);
  store.setAutoCheckpoint(0);
  store.setKv("warm", "x");
  const worker = new Worker(new URL("../src/checkpoint-worker.mjs", import.meta.url), { workerData: { file, everyMs: 20 } });
  t.after(async () => {
    await worker.terminate();
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const [first] = await once(worker, "message");
  assert.deepEqual(first, { ready: true });
  const errors = [];
  worker.on("message", (m) => errors.push(m));

  // A copy of the main file alone (no WAL) shows only what was checkpointed.
  const inFile = (src, sql) => {
    const copy = path.join(dir, "copy.sqlite");
    fs.copyFileSync(src, copy);
    const db = new DatabaseSync(copy);
    try {
      return db.prepare(sql).get()?.v;
    } catch {
      return undefined; // copied in the middle of a checkpoint
    } finally {
      db.close();
      for (const end of ["", "-wal", "-shm"]) fs.rmSync(copy + end, { force: true });
    }
  };
  const body = "y".repeat(40_000);
  for (let i = 0; i < 300; i += 1) {
    store.setKv(`k${i % 10}`, `${i}:${body}`);
    if (i % 10 === 0) await new Promise((r) => setTimeout(r, 5));
  }
  await until(() => String(inFile(file, "SELECT value AS v FROM kv WHERE key = 'k9'") || "").includes("299:"));
  // 300 writes of 10 pages each would be a 12 MB WAL that never starts over.
  assert.ok(fs.statSync(`${file}-wal`).size < 9_000_000, `WAL ${fs.statSync(`${file}-wal`).size}`);

  const other = new DatabaseSync(archivePathOf(file));
  other.exec("PRAGMA wal_autocheckpoint = 0; INSERT INTO events (id, chat_id, type, data, at) VALUES (7, 'c', 'x', '{}', '2026')");
  await until(() => inFile(archivePathOf(file), "SELECT id AS v FROM events") === 7);
  other.close();
  assert.deepEqual(errors, []);
});
