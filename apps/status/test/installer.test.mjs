// docs/install.sh's side of the status page, as a dry run: the decisions as a table, then the minute
// watcher (--watch) against a fake docker — a hang restarts the app, a waiting update is finished (and
// forced past the cap), a daytime window takes a new release. Nothing real is touched.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const INSTALLER = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../docs/install.sh");
const lib = (cmd) => execFileSync("sh", ["-c", `. "${INSTALLER}"; ${cmd}`], { env: { ...process.env, GRIFFIN_INSTALL_LIB: "1" }, encoding: "utf8" }).trim();

test("idle_decision: install when no chat works, wait under the cap, force past it", () => {
  assert.equal(lib("idle_decision 0 100 200 7200"), "install");
  assert.equal(lib("idle_decision 3 100 200 7200"), "wait");
  assert.equal(lib("idle_decision 3 100 7300 7200"), "force");
});

test("watch_decide: hang first, then the waiting update, then the daytime window", () => {
  const d = (...a) => lib(`watch_decide ${a.join(" ")}`);
  //            HUNG HANDLED AUTO STATE WORKING SINCE NOW CAP WIN NEW TRIED
  assert.equal(d(1, 0, "off", "idle", 0, 0, 0, 7200, 0, 0, 0), "restart", "a hang is handled even with updates off");
  assert.equal(d(1, 1, "on", "idle", 0, 0, 0, 7200, 0, 0, 0), "none", "a hang already handled waits");
  assert.equal(d(1, 0, "on", "waiting", 2, 0, 60, 7200, 0, 0, 0), "force-install", "hung with an update waiting: take it now");
  assert.equal(d(0, 0, "on", "waiting", 2, 0, 600, 7200, 0, 0, 0), "none");
  assert.equal(d(0, 0, "on", "waiting", 0, 0, 600, 7200, 0, 0, 0), "install");
  assert.equal(d(0, 0, "on", "waiting", 2, 0, 7300, 7200, 0, 0, 0), "force-install", "the cap");
  assert.equal(d(0, 0, "on", "idle", 0, 0, 0, 7200, 1, 1, 0), "install", "the daytime window with a new release");
  assert.equal(d(0, 0, "on", "idle", 0, 0, 0, 7200, 1, 0, 0), "none", "nothing new");
  assert.equal(d(0, 0, "on", "idle", 0, 0, 0, 7200, 1, 1, 1), "none", "tried half an hour ago");
  assert.equal(d(0, 0, "off", "idle", 0, 0, 0, 7200, 1, 1, 0), "none", "updates off");
});

function rig({ auto = "on", healthz = { ok: true, commit: "0736eb8cc703", workingRuns: 0 } } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "griffin-watch-"));
  const bin = path.join(root, "bin");
  const sdir = path.join(root, "status");
  const etc = path.join(root, "etc");
  for (const d of [bin, sdir, etc]) fs.mkdirSync(d);
  const log = path.join(root, "calls");
  fs.writeFileSync(path.join(etc, "install.conf"), `NAME=griffin\nAUTO_UPDATE=${auto}\n`);
  fs.writeFileSync(path.join(root, "healthz.json"), JSON.stringify(healthz));
  fs.writeFileSync(path.join(bin, "docker"), `#!/bin/sh
echo "docker $*" >> "${log}"
case "$1 $2" in
  "container inspect") echo "running|healthy|2|2026-12-22T10:00:00Z" ;;
  exec*) cat "${root}/healthz.json" ;;
esac
exit 0
`);
  fs.writeFileSync(path.join(bin, "fake-install"), `#!/bin/sh\necho "install force=\${GRIFFIN_FORCE:-0}" >> "${log}"\n`);
  for (const f of ["docker", "fake-install"]) fs.chmodSync(path.join(bin, f), 0o755);
  const run = () => {
    const r = spawnSync("sh", [INSTALLER, "--watch"], {
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, GRIFFIN_STATUS_DIR: sdir, GRIFFIN_ETC: etc, GRIFFIN_LOCK: path.join(root, "lock"), GRIFFIN_WATCH_INSTALL: path.join(bin, "fake-install") },
      encoding: "utf8",
    });
    assert.equal(r.status, 0, r.stderr);
    const calls = fs.existsSync(log) ? fs.readFileSync(log, "utf8") : "";
    fs.rmSync(log, { force: true });
    return calls;
  };
  const write = (name, body) => fs.writeFileSync(path.join(sdir, name), typeof body === "string" ? body : JSON.stringify(body));
  const read = (name) => fs.readFileSync(path.join(sdir, name), "utf8");
  return { run, write, read, sdir, root };
}
const iso = (msAgo) => new Date(Date.now() - msAgo).toISOString().replace(/\.\d+Z$/, "Z");

test("--watch: a hang restarts the app once, and says so", () => {
  const r = rig({ auto: "off" });
  r.write("hung.json", { since: iso(6 * 60_000), at: iso(0), reason: "timeout" });
  const calls = r.run();
  assert.match(calls, /docker restart -t 10 griffin/);
  assert.match(r.read("updater.json"), /"state":"restarting"/);
  assert.match(r.read("updater.log"), /has not answered since .*; restarting it/);
  const host = JSON.parse(r.read("host.json"));
  assert.deepEqual(host.containers.map((c) => c.role), ["app", "broker", "proxy", "status"]);
  assert.equal(host.containers[0].restarts, 2);
  assert.doesNotMatch(r.run(), /docker restart/, "the same hang is not restarted again right away");
  // A hung.json the status page stopped refreshing (it is gone or old) is not believed.
  fs.utimesSync(path.join(r.sdir, "hung.json"), new Date(Date.now() - 600_000), new Date(Date.now() - 600_000));
  fs.rmSync(path.join(r.sdir, "hung.handled"));
  assert.doesNotMatch(r.run(), /docker restart/);
});

test("--watch: a waiting update is installed once no chat works, forced past the cap", () => {
  const r = rig({ healthz: { ok: true, commit: "0736eb8cc703", workingRuns: 2 } });
  r.write("updater.json", { state: "waiting", since: iso(10 * 60_000), working: 2 });
  assert.doesNotMatch(r.run(), /install force/, "chats still working, under the cap");
  r.write("updater.json", { state: "waiting", since: iso(3 * 3_600_000), working: 2 });
  assert.match(r.run(), /install force=1/, "past two hours: forced");
  fs.writeFileSync(path.join(r.root, "healthz.json"), JSON.stringify({ ok: true, workingRuns: 0 }));
  r.write("updater.json", { state: "waiting", since: iso(10 * 60_000), working: 0 });
  assert.match(r.run(), /install force=0/, "nobody working: installed normally");
});

test("--watch: the daytime window takes a new release, then waits half an hour before trying again", () => {
  const r = rig();
  r.write("window.json", { ok: true, available: "fedcba987654", at: iso(0) });
  assert.match(r.run(), /install force=0/);
  assert.match(r.read("updater.log"), /daytime window/);
  assert.doesNotMatch(r.run(), /install/, "tried recently");
  const same = rig();
  same.write("window.json", { ok: true, available: "0736eb8cc703", at: iso(0) });
  assert.doesNotMatch(same.run(), /install/, "the release it already runs");
  const shut = rig();
  shut.write("window.json", { ok: false, available: "fedcba987654", at: iso(0) });
  assert.doesNotMatch(shut.run(), /install/, "window shut");
  const off = rig({ auto: "off" });
  off.write("window.json", { ok: true, available: "fedcba987654", at: iso(0) });
  assert.doesNotMatch(off.run(), /install/, "auto-update off");
});
