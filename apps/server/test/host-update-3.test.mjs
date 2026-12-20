// deploy/host/griffin-update, part 3 of 4 (rig: host-update-rig.mjs).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { SCRIPT, GOOD, BAD, rig } from "./host-update-rig.mjs";

test("--rollback --restore-db after a failed update uses the copy from the last good update, and keeps today's", async (t) => {
  const r = await rig();
  t.after(() => r.stop());
  const a = r.commit(GOOD, "a");
  assert.equal(r.run().code, 0);
  const preB = fs.readFileSync(r.d("data", "griffin.sqlite"), "utf8");
  r.commit(GOOD, "b");
  assert.equal(r.run().code, 0);
  fs.appendFileSync(r.d("data", "griffin.sqlite"), "after b\n");
  r.commit(BAD, "c");
  assert.equal(r.run().code, 1);
  const today = fs.readFileSync(r.d("data", "griffin.sqlite"), "utf8");
  const res = r.run(["--rollback", "--restore-db"]);
  assert.equal(res.code, 0, res.out);
  assert.equal((await r.health()).version, a.slice(0, 12));
  assert.equal(fs.readFileSync(r.d("data", "griffin.sqlite"), "utf8"), preB + `boot ${a.slice(0, 12)}\n`);
  const saved = fs.readdirSync(r.d("root")).find((x) => x.startsWith("db-at-rollback-"));
  assert.ok(saved, "today's database was saved first");
  assert.equal(fs.readFileSync(r.d("root", saved, "griffin.sqlite"), "utf8"), today);
});

test("a --rollback whose previous version does not start puts the current one back", async (t) => {
  const r = await rig();
  t.after(() => r.stop());
  r.commit(GOOD, "a");
  assert.equal(r.run().code, 0);
  const prev = r.current();
  const b = r.commit(GOOD, "b");
  assert.equal(r.run().code, 0);
  fs.writeFileSync(r.d("root", prev, "apps/server/src/index.mjs"), "process.exit(1);\n");
  const res = r.run(["--rollback"]);
  assert.equal(res.code, 1, res.out);
  assert.equal((await r.health()).version, b.slice(0, 12));
  assert.equal(r.status().state, "failed");
});

test("a version that answers once and then dies is rolled back (it must stay up for the settle time)", async (t) => {
  const r = await rig();
  t.after(() => r.stop());
  const a = r.commit(GOOD, "a");
  assert.equal(r.run().code, 0);
  r.commit(GOOD + "setTimeout(() => process.exit(1), 1500);\n", "dies");
  const res = r.run([], { GRIFFIN_UPDATE_SETTLE: "3", GRIFFIN_UPDATE_HEALTH_WAIT: "4" });
  assert.equal(res.code, 1, res.out);
  assert.equal((await r.health()).version, a.slice(0, 12));
});

test("a stopped install is not started by an update, and --check says when an update is running", async (t) => {
  const r = await rig();
  t.after(() => r.stop());
  r.commit(GOOD, "a");
  assert.equal(r.run().code, 0);
  r.commit(GOOD, "b");
  r.stop();
  const res = r.run();
  assert.equal(res.code, 1);
  assert.match(res.out, /is stopped/);
  const hold = spawn("flock", [r.d("root", "update.lock"), "sleep", "5"]);
  t.after(() => hold.kill());
  await new Promise((ok) => setTimeout(ok, 300));
  assert.equal(r.run(["--check"]).code, 11);
});
