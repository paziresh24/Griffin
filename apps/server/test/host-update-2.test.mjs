// deploy/host/griffin-update, part 2 of 4 (rig: host-update-rig.mjs).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { SCRIPT, GOOD, BAD, rig } from "./host-update-rig.mjs";

test("the timer does not retry a commit that failed, and takes the next one", async (t) => {
  const r = await rig();
  t.after(() => r.stop());
  fs.writeFileSync(r.d("home", "update.env"), "GRIFFIN_AUTO_UPDATE=on\n");
  const a = r.commit(GOOD, "a");
  assert.equal(r.run(["--auto"]).code, 0);
  r.commit(BAD, "bad");
  assert.equal(r.run(["--auto"]).code, 1);
  const res = r.run(["--auto"]);
  assert.equal(res.code, 0);
  assert.match(res.out, /skipping/);
  assert.equal((await r.health()).version, a.slice(0, 12));
  const c = r.commit(GOOD, "c");
  assert.equal(r.run(["--auto"]).code, 0);
  assert.equal((await r.health()).version, c.slice(0, 12));
});

// Reports a version that is not its commit.
const LIAR = GOOD.replace("version: process.env.GRIFFIN_VERSION", 'version: "not-this-commit"');

test("a new version that answers with the wrong version is rolled back", async (t) => {
  const r = await rig();
  t.after(() => r.stop());
  const a = r.commit(GOOD, "a");
  assert.equal(r.run().code, 0);
  r.commit(LIAR, "liar");
  assert.equal(r.run().code, 1);
  assert.equal((await r.health()).version, a.slice(0, 12));
});

test("a process that answers from another tree does not count as the new version", async (t) => {
  const r = await rig();
  t.after(() => r.stop());
  r.commit(GOOD, "a");
  assert.equal(r.run().code, 0);
  fs.cpSync(r.d("root", r.current()), r.d("frozen"), { recursive: true });
  r.commit(GOOD, "b");
  const res = r.run([], { FAKE_START_DIR: r.d("frozen") });
  assert.equal(res.code, 1, res.out);
  assert.notEqual(r.status().state, "installed");
});

test("a database copy that cannot be made changes nothing and the old version serves again", async (t) => {
  const r = await rig();
  t.after(() => r.stop());
  const a = r.commit(GOOD, "a");
  assert.equal(r.run().code, 0);
  const before = r.current();
  r.commit(GOOD, "b");
  fs.writeFileSync(r.d("data", "griffin.sqlite-shm"), "shm", { mode: 0 }); // unreadable: the copy fails
  const res = r.run();
  assert.equal(res.code, 1, res.out);
  assert.match(r.status().message, /cannot copy the database/);
  assert.equal(r.current(), before);
  assert.equal((await r.health()).version, a.slice(0, 12));
});
