// deploy/host/griffin-update, part 4 of 4 (rig: host-update-rig.mjs).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { SCRIPT, GOOD, BAD, rig } from "./host-update-rig.mjs";

// Starts an update of a bad release, waits until it is in the health wait, and sends `sig` to the script.
async function interruptSwitch(r, sig) {
  const a = r.commit(GOOD, "a");
  assert.equal(r.run().code, 0);
  const before = r.current();
  const db = fs.readFileSync(r.d("data", "griffin.sqlite"), "utf8");
  r.commit(BAD, "bad");
  const p = spawn("bash", [SCRIPT], { env: { ...r.env, GRIFFIN_UPDATE_HEALTH_WAIT: "20" }, stdio: "ignore" });
  const exited = new Promise((ok) => p.on("exit", (code) => ok(code)));
  for (let i = 0; i < 300 && r.current() === before; i++) await new Promise((ok) => setTimeout(ok, 100));
  assert.notEqual(r.current(), before, "the update reached the switch");
  await new Promise((ok) => setTimeout(ok, 1500));
  p.kill(sig);
  const code = await exited;
  await new Promise((ok) => setTimeout(ok, 1500)); // a sleep child of a killed run may hold the lock for a second
  return { a, before, db, code };
}

test("a TERM during the switch does not stop it: the bad release is still rolled back", async (t) => {
  const r = await rig();
  t.after(() => r.stop());
  const { a, before, db, code } = await interruptSwitch(r, "SIGTERM");
  assert.equal(code, 1, "the run went on to its own outcome");
  assert.equal(r.current(), before);
  assert.equal((await r.health()).version, a.slice(0, 12));
  assert.equal(fs.readFileSync(r.d("data", "griffin.sqlite"), "utf8"), db + `boot ${a.slice(0, 12)}\n`);
  assert.ok(!fs.existsSync(r.d("root", "switching")));
});

for (const auto of ["on", "off"]) {
  test(`a run killed during the switch is undone by the next timer run (automatic update ${auto})`, async (t) => {
    const r = await rig();
    t.after(() => r.stop());
    const { a, before, db } = await interruptSwitch(r, "SIGKILL");
    const res = r.run(["--auto"], { GRIFFIN_AUTO_UPDATE: auto });
    assert.equal(res.code, 1, res.out);
    assert.equal(r.current(), before);
    assert.equal((await r.health()).version, a.slice(0, 12));
    assert.equal(fs.readFileSync(r.d("data", "griffin.sqlite"), "utf8"), db + `boot ${a.slice(0, 12)}\n`);
    assert.ok(!fs.existsSync(r.d("data", "griffin.sqlite-wal")), "the broken release's WAL is moved aside");
    assert.equal(r.status().state, "rolled_back");
    assert.ok(!fs.existsSync(r.d("root", "switching")));
    assert.deepEqual(r.versions(), [before.slice("versions/".length)], "the half-installed tree is removed");
    assert.deepEqual(fs.readdirSync(r.d("root")).filter((x) => x.startsWith("db-before-update.new")), []);
  });
}

test("'already on' is not a success while the unit is stopped", async (t) => {
  const r = await rig();
  t.after(() => r.stop());
  r.commit(GOOD, "a");
  assert.equal(r.run().code, 0);
  r.stop();
  const res = r.run();
  assert.equal(res.code, 1, res.out);
  assert.equal(r.status().state, "broken");
});

test("a busy lock exits 11, and a git child left running does not hold it", async (t) => {
  const r = await rig();
  t.after(() => r.stop());
  r.commit(GOOD, "a");
  assert.equal(r.run().code, 0);
  r.commit(GOOD, "b");
  const hold = spawn("flock", [r.d("root", "update.lock"), "sleep", "2"]);
  const held = new Promise((ok) => hold.on("exit", ok));
  await new Promise((ok) => setTimeout(ok, 300));
  const busy = r.run();
  assert.equal(busy.code, 11, busy.out);
  assert.match(busy.out, /another update is running/);
  await held;
  // A git that leaves a child behind, like a detached `git gc --auto` after a fetch.
  const real = execFileSync("bash", ["-c", "command -v git"], { encoding: "utf8" }).trim();
  fs.writeFileSync(r.d("bin", "git"), `#!/bin/bash\n"${real}" "$@"; s=$?; sleep 30 >/dev/null 2>&1 & exit $s\n`, { mode: 0o755 });
  const PATH = `${r.d("bin")}:${process.env.PATH}`;
  assert.equal(r.run([], { PATH }).code, 0); // installs b; its fetch leaves a child running for 30s
  const res = r.run([], { PATH });
  assert.equal(res.code, 0, res.out);
  assert.match(res.out, /already on/);
});

test("only the newest three database copies from rollbacks and restores are kept, and the status lists them", async (t) => {
  const r = await rig();
  t.after(() => r.stop());
  r.commit(GOOD, "a");
  assert.equal(r.run().code, 0);
  r.commit(GOOD, "b");
  assert.equal(r.run().code, 0);
  for (const s of ["20200101000001", "20200101000002", "20200101000003", "20200101000004"]) {
    fs.mkdirSync(r.d("root", `db-at-rollback-${s}`));
    fs.mkdirSync(r.d("data", `.before-restore-${s}`));
  }
  const res = r.run(["--rollback", "--restore-db"]);
  assert.equal(res.code, 0, res.out);
  const rb = fs.readdirSync(r.d("root")).filter((x) => x.startsWith("db-at-rollback-")).sort();
  const br = fs.readdirSync(r.d("data")).filter((x) => x.startsWith(".before-restore-")).sort();
  assert.equal(rb.length, 3);
  assert.equal(br.length, 3);
  assert.ok(!rb.includes("db-at-rollback-20200101000002") && rb.includes("db-at-rollback-20200101000004"));
  assert.ok(rb.at(-1) > "db-at-rollback-2020", "the copy this rollback made is kept");
  assert.deepEqual(r.status().dbCopies.map((p) => path.basename(p)).sort(), [...rb, ...br].sort());
});

test("a run killed before its database copy is made never restores a copy left by an earlier switch", async (t) => {
  const r = await rig();
  t.after(() => r.stop());
  const a = r.commit(GOOD, "a");
  assert.equal(r.run().code, 0);
  const before = r.current();
  // A finished copy an earlier, broken switch left behind (the old fixed name, and a per-switch one).
  for (const x of ["db-before-update.new", "db-before-update.new-000000000000-20200101000000"]) {
    fs.mkdirSync(r.d("root", x));
    fs.writeFileSync(r.d("root", x, "griffin.sqlite"), "STALE copy\n");
    fs.writeFileSync(r.d("root", x, ".ok"), "");
  }
  fs.appendFileSync(r.d("data", "griffin.sqlite"), "weeks of data\n");
  const live = fs.readFileSync(r.d("data", "griffin.sqlite"), "utf8");
  r.commit(GOOD, "b");
  fs.writeFileSync(r.d("state", "stop-hang"), "");
  const p = spawn("bash", [SCRIPT], { env: r.env, stdio: "ignore" });
  const exited = new Promise((ok) => p.on("exit", ok));
  for (let i = 0; i < 300 && fs.existsSync(r.d("state", "stop-hang")); i++) await new Promise((ok) => setTimeout(ok, 100));
  p.kill("SIGKILL"); // inside the stop: the marker is written, this switch's copy is not
  await exited;
  await new Promise((ok) => setTimeout(ok, 4000)); // the stop it was waiting on finishes
  const res = r.run();
  assert.equal(res.code, 1, res.out);
  assert.equal(r.current(), before);
  assert.equal((await r.health()).version, a.slice(0, 12));
  assert.equal(fs.readFileSync(r.d("data", "griffin.sqlite"), "utf8"), live + `boot ${a.slice(0, 12)}\n`);
  assert.match(r.status().message, /database was not changed/);
});

test("pruning goes by age, not by commit: the copy a broken switch names is never removed", async (t) => {
  const r = await rig();
  t.after(() => { try { fs.chmodSync(r.d("data"), 0o755); } catch {} r.stop(); });
  r.commit(GOOD, "a");
  assert.equal(r.run().code, 0);
  // Three older copies whose commits sort after the new one.
  for (const s of ["fffffffffff1", "fffffffffff2", "fffffffffff3"]) {
    const x = r.d("root", `db-before-update.new-${s}-20200101000000`);
    fs.mkdirSync(x);
    fs.writeFileSync(x + "/.ok", "");
  }
  let b;
  for (let i = 0; ; i++) { b = r.commit(BAD, "bad" + i); if (b[0] < "f") break; }
  fs.chmodSync(r.d("data"), 0o555); // the restore cannot stage its files: the switch ends broken
  const res = r.run();
  fs.chmodSync(r.d("data"), 0o755);
  assert.equal(res.code, 1, res.out);
  assert.equal(r.status().state, "broken");
  const left = fs.readdirSync(r.d("root")).filter((x) => x.startsWith("db-before-update.new-"));
  const mine = left.find((x) => x.startsWith(`db-before-update.new-${b.slice(0, 12)}-`));
  assert.ok(mine, `the copy the broken message names is kept: ${left}`);
  assert.ok(fs.existsSync(r.d("root", mine, "griffin.sqlite")));
  assert.ok(r.status().dbCopies.some((x) => x.endsWith(mine)));
  assert.equal(left.length, 3, `${left}`); // the oldest one went
});

test("a copy whose files are gone is not restored over the live database", async (t) => {
  const r = await rig();
  t.after(() => r.stop());
  const a = r.commit(GOOD, "a");
  assert.equal(r.run().code, 0);
  const cur = r.current();
  // What a delete cut off after the database files but before .ok would leave.
  const copy = r.d("root", "db-before-update.new-bbbbbbbbbbbb-20991231000000");
  fs.mkdirSync(copy);
  fs.writeFileSync(copy + "/.ok", "griffin.sqlite\n");
  fs.writeFileSync(r.d("root", "switching"), `${cur} versions/bbbbbbbbbbbb-20991231000000 ${copy} ${"b".repeat(40)}\n`);
  const live = fs.readFileSync(r.d("data", "griffin.sqlite"), "utf8");
  const res = r.run();
  assert.equal(res.code, 1, res.out);
  assert.equal(r.status().state, "rolled_back");
  assert.match(r.status().message, /database was not changed/);
  assert.equal(fs.readFileSync(r.d("data", "griffin.sqlite"), "utf8"), live + `boot ${a.slice(0, 12)}\n`);
  assert.equal((await r.health()).version, a.slice(0, 12));
});
