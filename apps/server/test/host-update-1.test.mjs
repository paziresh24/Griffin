// deploy/host/griffin-update, part 1 of 4 (rig: host-update-rig.mjs).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { SCRIPT, GOOD, BAD, rig } from "./host-update-rig.mjs";

test("griffin-update installs the branch head beside nothing, then the next commit beside the running one", async (t) => {
  const r = await rig();
  t.after(() => r.stop());
  const a = r.commit(GOOD, "a");
  let res = r.run();
  assert.equal(res.code, 0, res.out);
  assert.equal((await r.health()).version, a.slice(0, 12));
  assert.match(r.current(), new RegExp(`^versions/${a.slice(0, 12)}-`));
  assert.ok(fs.existsSync(r.d("root", r.current(), "built.txt")), "the build ran inside the new tree");

  const b = r.commit(GOOD, "b");
  res = r.run();
  assert.equal(res.code, 0, res.out);
  assert.equal((await r.health()).version, b.slice(0, 12));
  assert.equal(r.versions().length, 2, "the previous version is kept");
  assert.equal(r.status().state, "installed");

  res = r.run();
  assert.equal(res.code, 0);
  assert.match(res.out, /already on/);

  const c = r.commit(GOOD, "c");
  assert.equal(r.run().code, 0);
  assert.equal((await r.health()).version, c.slice(0, 12));
  assert.deepEqual(r.versions().map((v) => v.slice(0, 12)).sort(), [b.slice(0, 12), c.slice(0, 12)].sort(), "only the running and the previous version stay");
});

test("griffin-update rolls back to the previous tree and database when the new version does not answer", async (t) => {
  const r = await rig();
  t.after(() => r.stop());
  const a = r.commit(GOOD, "a");
  assert.equal(r.run().code, 0);
  const before = r.current();
  fs.writeFileSync(r.d("data", "griffin.sqlite-wal"), "old wal\n");
  const dbBefore = fs.readFileSync(r.d("data", "griffin.sqlite"), "utf8");
  r.commit(BAD, "bad");
  const res = r.run();
  assert.equal(res.code, 1, res.out);
  assert.equal(r.current(), before, "current points at the previous tree again");
  assert.equal((await r.health()).version, a.slice(0, 12), "the previous version serves");
  const dbAfter = fs.readFileSync(r.d("data", "griffin.sqlite"), "utf8");
  assert.equal(dbAfter, dbBefore + `boot ${a.slice(0, 12)}\n`, "the database copy was restored before the old version started");
  assert.equal(fs.readFileSync(r.d("data", "griffin.sqlite-wal"), "utf8"), "old wal\n", "the WAL went back with its main file");
  assert.equal(r.versions().length, 1, "the failed tree is removed");
  assert.equal(r.status().state, "failed");
  assert.match(r.status().message, /previous version and its database are back/);
});

test("griffin-update waits while a chat is running, then switches when it ends", async (t) => {
  const r = await rig();
  t.after(() => r.stop());
  const a = r.commit(GOOD, "a");
  assert.equal(r.run().code, 0);
  fs.writeFileSync(r.d("state", "active"), "1");
  const b = r.commit(GOOD, "b");
  setTimeout(() => fs.writeFileSync(r.d("state", "active"), "0"), 3000);
  let during;
  setTimeout(async () => (during = (await r.health()).version), 2200);
  const started = Date.now();
  const res = await new Promise((resolve) => {
    const p = spawn("bash", [SCRIPT], { env: r.env });
    let out = "";
    p.stdout.on("data", (x) => (out += x));
    p.stderr.on("data", (x) => (out += x));
    p.on("close", (code) => resolve({ code, out }));
  });
  assert.equal(res.code, 0, res.out);
  assert.ok(Date.now() - started >= 2500, "it waited for the running chat");
  assert.equal(during, a.slice(0, 12), "the old version still served while the chat ran");
  assert.match(res.out, /working chat/);
  assert.equal((await r.health()).version, b.slice(0, 12));
});

test("griffin-update stops waiting after GRIFFIN_UPDATE_WAIT_IDLE and updates anyway", async (t) => {
  const r = await rig();
  t.after(() => r.stop());
  r.commit(GOOD, "a");
  assert.equal(r.run().code, 0);
  fs.writeFileSync(r.d("state", "active"), "2");
  const b = r.commit(GOOD, "b");
  const res = r.run([], { GRIFFIN_UPDATE_WAIT_IDLE: "2" });
  assert.equal(res.code, 0, res.out);
  assert.match(res.out, /updating anyway/);
  assert.equal((await r.health()).version, b.slice(0, 12));
});

test("a failed build changes nothing", async (t) => {
  const r = await rig();
  t.after(() => r.stop());
  const a = r.commit(GOOD, "a");
  assert.equal(r.run().code, 0);
  const before = r.current();
  r.commit(GOOD, "b");
  const res = r.run([], { GRIFFIN_UPDATE_BUILD: "exit 3" });
  assert.equal(res.code, 1);
  assert.equal(r.current(), before);
  assert.equal((await r.health()).version, a.slice(0, 12));
  assert.equal(r.versions().length, 1);
  assert.match(r.status().message, /build .* failed; nothing was changed/);
});

test("--auto does nothing unless the install opted in, and then updates", async (t) => {
  const r = await rig();
  t.after(() => r.stop());
  r.commit(GOOD, "a");
  let res = r.run(["--auto"]);
  assert.equal(res.code, 0);
  assert.match(res.out, /automatic update is off/);
  assert.equal(fs.existsSync(r.d("root", "current")), false);
  fs.writeFileSync(r.d("home", "update.env"), "GRIFFIN_AUTO_UPDATE=on\n");
  res = r.run(["--auto"]);
  assert.equal(res.code, 0, res.out);
  assert.equal(r.status().state, "installed");
});

test("--check reports a waiting update; a unit that does not run from current is refused", async (t) => {
  const r = await rig();
  t.after(() => r.stop());
  r.commit(GOOD, "a");
  assert.equal(r.run(["--check"]).code, 10);
  assert.equal(r.run().code, 0);
  assert.equal(r.run(["--check"]).code, 0);
  r.commit(GOOD, "b");
  const res = r.run([], { FAKE_WD: r.d("elsewhere") });
  assert.equal(res.code, 1);
  assert.match(res.out, /not .*current/);
});

test("--rollback goes back to the previous version and keeps today's database unless asked", async (t) => {
  const r = await rig();
  t.after(() => r.stop());
  const a = r.commit(GOOD, "a");
  assert.equal(r.run().code, 0);
  r.commit(GOOD, "b");
  assert.equal(r.run().code, 0);
  fs.appendFileSync(r.d("data", "griffin.sqlite"), "written after the update\n");
  const res = r.run(["--rollback"]);
  assert.equal(res.code, 0, res.out);
  assert.equal((await r.health()).version, a.slice(0, 12));
  assert.match(fs.readFileSync(r.d("data", "griffin.sqlite"), "utf8"), /written after the update/);
});
